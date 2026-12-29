/**
 * LibreOffice accept/reject oracle — a committed, reproducible reference voter.
 *
 * Drives LibreOffice headless as a track-changes accept/reject implementation so the
 * production engine's paragraph-collapse behavior (the G3/G4/G5 differential cases) can be
 * validated against a real word processor, not just implementation self-consistency. LibreOffice is
 * the native engine for the .uno:AcceptAllTrackedChanges / .uno:RejectAllTrackedChanges
 * dispatches, so its paragraph-structure output is authoritative ground truth for the
 * mark-based rule (an untracked paragraph mark is kept on accept/reject; a PPR-INS/PPR-DEL mark
 * is dropped).
 *
 * Mechanism (macOS-portable; also works on Linux): pyuno from a terminal is blocked on macOS by
 * Launch Constraints, so this injects a Basic macro into a throwaway user profile and invokes it
 * with a bare `macro:///` URL. The order matters — a fresh profile regenerates the Standard Basic
 * library on first launch, clobbering any hand-placed Module1.xba — so we (1) init the profile via
 * a throwaway convert, (2) THEN overwrite Module1.xba, (3) THEN run the macro. See
 * reference_libreoffice_macos_oracle.
 *
 * This module is gated by callers: when `resolveSoffice()` returns null the oracle is skipped.
 * CI does not install LibreOffice, so the oracle voter is a local developer check.
 *
 * Every soffice launch here runs under the cross-process lock in `soffice-lock.ts`, so parallel
 * Vitest workers and sibling processes never start concurrent headless LibreOffice instances of
 * the same binary (issue #1037).
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createZipBuffer, readZipText } from '../primitives/zip.js';
import { parseXml } from '../primitives/xml.js';
import { withSofficeLock } from './soffice-lock.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Stop a process and everything it started. */
function stopProcessTree(root: number): void {
  const tree = [root];
  try {
    const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 2_000, killSignal: 'SIGKILL' })
      .trim().split('\n').map((row) => row.trim().split(/\s+/).map(Number));
    // Children are appended while the list is walked, so their own children are found too.
    for (const parent of tree) for (const [pid, ppid] of rows) if (ppid === parent) tree.push(pid!);
  } catch { /* no process list, or it took too long: stop the root alone */ }
  for (const pid of tree) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
}

/**
 * Run LibreOffice once and say how it ended, how long it took and what it printed. Never rejects.
 *
 * On Linux `soffice` is a launcher and the work happens in a child process, `soffice.bin`. Stopping
 * only the launcher leaves that child running with the profile open, and it then swallows every
 * later launch with the same profile (issue #2123). So reaching the limit stops the child too.
 */
export function runSoffice(soffice: string, args: string[], timeoutMs: number): Promise<string> {
  const started = Date.now();
  return new Promise<string>((resolve) => {
    let stdout = '';
    let stderr = '';
    let limitReached = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (ending: string): void => {
      clearTimeout(timer);
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      resolve(`${ending} after ${seconds} s: ${(stderr || stdout || '(no output)').trim()}`);
    };
    const limitEnding = `stopped at the ${timeoutMs / 1000} s limit`;
    try {
      const child = spawn(soffice, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.on('data', (chunk) => { stdout += String(chunk); });
      child.stderr.on('data', (chunk) => { stderr += String(chunk); });
      child.on('error', (error) => finish(`did not start (${error.message})`));
      child.on('close', (code, signal) => finish(
        limitReached ? limitEnding : signal ? `signal ${signal}` : `exit code ${code}`,
      ));
      timer = setTimeout(() => {
        limitReached = true;
        // Once the launcher has exited, its process id may belong to an unrelated process.
        const launcherRunning = child.exitCode === null && child.signalCode === null;
        if (child.pid !== undefined && launcherRunning) stopProcessTree(child.pid);
        // 'close' waits for every holder of the output pipes; do not let a stray one extend the limit.
        timer = setTimeout(() => {
          child.stdout.destroy();
          child.stderr.destroy();
          finish(limitEnding);
        }, 2_000);
      }, timeoutMs);
    } catch (error) {
      // Some launch failures, such as a path through a file, are thrown rather than emitted.
      finish(`did not start (${error instanceof Error ? error.message : String(error)})`);
    }
  });
}

/**
 * LibreOffice's single-instance model forwards a new `soffice` invocation to an existing instance
 * that shares the same UserInstallation — so the init-convert process MUST be fully gone before the
 * macro launch, or the `macro:///` command is delivered to the dying init instance (which has no
 * Module1 yet) and never runs. The instance lock is `<profile>/.lock`. LibreOffice often leaves a
 * STALE lock after `--convert-to` exits, so we wait a short bounded window for it to self-clear and
 * then remove it unconditionally; the macro launch's own retry backstops a slow init exit.
 */
async function settleProfile(profile: string, timeoutMs = 1_500): Promise<void> {
  const lock = path.join(profile, '.lock');
  const deadline = Date.now() + timeoutMs;
  while (existsSync(lock) && Date.now() < deadline) await sleep(150);
  if (existsSync(lock)) {
    try { rmSync(lock, { force: true }); } catch { /* best effort — fresh launch will relock */ }
  }
}

/** Resolve a LibreOffice binary, or null if none is available (callers skip the oracle). */
export function resolveSoffice(): string | null {
  const candidates = [
    process.env.SAFE_DOCX_SOFFICE_BIN,
    process.env.ODF_SOFFICE_BIN,
    '/opt/homebrew/bin/soffice',
    '/usr/bin/soffice',
    '/usr/local/bin/soffice',
    '/Applications/LibreOffice.app/Contents/MacOS/soffice',
  ].filter(Boolean) as string[];
  return candidates.find((c) => existsSync(c)) ?? null;
}

const probeResults = new Map<string, Promise<boolean>>();

/**
 * Run-scoped probe sharing. A test runner sets `SAFE_DOCX_SOFFICE_RUN_ID` once per invocation
 * (the Vitest configs of the packages that drive the oracle do), and every worker inherits it.
 * The first worker to take the lock probes and records the verdict; the rest reuse it, so one
 * run performs at most one launchability probe per binary — in particular at most one FAILED
 * launch, instead of one SIGABRT crash report per worker. Outside a tagged run the verdict is
 * memoized per process only, so a stale verdict can never leak into a later run.
 */
const PROBE_RUN_ENV = 'SAFE_DOCX_SOFFICE_RUN_ID';

const PROBE_RECORD_MAX_AGE_MS = 24 * 60 * 60_000;

/** One verdict file per (run, binary) in a dedicated temp subdirectory (cheap to sweep even when
 *  the OS temp dir is huge), so concurrent runs never evict each other's verdicts. */
export function sofficeProbeRecordDir(): string {
  return path.join(os.tmpdir(), 'safe-docx-soffice-probes');
}

function probeRecordPath(soffice: string, runId: string): string {
  const key = createHash('sha256').update(`${runId}\0${soffice}`).digest('hex').slice(0, 16);
  return path.join(sofficeProbeRecordDir(), `probe-${key}.json`);
}

function readSharedProbe(soffice: string, runId: string): boolean | null {
  try {
    const rec = JSON.parse(readFileSync(probeRecordPath(soffice, runId), 'utf8')) as { runId?: unknown; soffice?: unknown; usable?: unknown };
    return rec.runId === runId && rec.soffice === soffice && typeof rec.usable === 'boolean' ? rec.usable : null;
  } catch {
    return null;
  }
}

function writeSharedProbe(soffice: string, runId: string, usable: boolean): void {
  const dir = sofficeProbeRecordDir();
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(probeRecordPath(soffice, runId), JSON.stringify({ runId, soffice, usable, at: new Date().toISOString() }));
  } catch { /* best effort — workers fall back to probing themselves */ }
  // Bounded cleanup: drop verdicts from runs older than a day.
  try {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (Date.now() - statSync(full).mtimeMs > PROBE_RECORD_MAX_AGE_MS) rmSync(full, { force: true });
    }
  } catch { /* best effort */ }
}

async function launchProbe(soffice: string): Promise<boolean> {
  const work = mkdtempSync(path.join(os.tmpdir(), 'lo-probe-'));
  try {
    const inPath = path.join(work, 'probe-input.txt');
    const outDir = path.join(work, 'out');
    writeFileSync(inPath, 'probe');
    await runSoffice(
      soffice,
      [
        '--headless',
        '--norestore',
        '--nologo',
        `-env:UserInstallation=${pathToFileURL(path.join(work, 'profile')).href}`,
        '--convert-to',
        'txt',
        '--outdir',
        outDir,
        inPath,
      ],
      30_000,
    );
    return existsSync(path.join(outDir, 'probe-input.txt'));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Preflight launchability probe. `resolveSoffice()` proves the binary EXISTS, not that it can
 * launch: under a restricted shell (observed: macOS Seatbelt, e.g. `codex exec --sandbox
 * workspace-write`) soffice dies with SIGABRT ("Abort trap: 6") during init, so a
 * present-but-unusable binary would FAIL the gated oracle tests instead of skipping them.
 * Callers check this after `resolveSoffice()` and skip-with-a-warning when it returns false;
 * the real oracle calls stay outside any try/catch so genuine regressions still fail loudly.
 *
 * The probe is the same throwaway headless `--convert-to txt` the oracle uses to initialize its
 * profile — the cheapest operation known to discriminate "can launch" from "aborts on init".
 * Memoized per binary path so a multi-test file pays for one launch, shared across the workers
 * of one tagged test run (see `SAFE_DOCX_SOFFICE_RUN_ID` above), and serialized with every other
 * soffice launch by the cross-process lock.
 */
export function probeSofficeUsable(soffice: string): Promise<boolean> {
  let result = probeResults.get(soffice);
  if (!result) {
    result = withSofficeLock(soffice, async () => {
      const runId = process.env[PROBE_RUN_ENV];
      const shared = runId ? readSharedProbe(soffice, runId) : null;
      if (shared !== null) return shared;
      const usable = await launchProbe(soffice);
      if (runId) writeSharedProbe(soffice, runId, usable);
      return usable;
    });
    probeResults.set(soffice, result);
  }
  return result;
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="xml" ContentType="application/xml"/>
 <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
const RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
const DOC_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`;

/** Pack a bare `word/document.xml` string into a minimal valid .docx package. */
export async function packMinimalDocx(documentXml: string): Promise<Buffer> {
  return createZipBuffer({
    '[Content_Types].xml': CONTENT_TYPES,
    '_rels/.rels': RELS,
    'word/_rels/document.xml.rels': DOC_RELS,
    'word/document.xml': documentXml,
  });
}

/** Read `word/document.xml` back out of a .docx package. */
export async function extractDocumentXml(docx: Buffer): Promise<string> {
  const xml = await readZipText(docx, 'word/document.xml');
  if (xml == null) throw new Error('word/document.xml not found in oracle output');
  return xml;
}

const SCRIPT_XLC = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE library:libraries PUBLIC "-//OpenOffice.org//DTD OfficeDocument 1.0//EN" "libraries.dtd">
<library:libraries xmlns:library="http://openoffice.org/2000/library" xmlns:xlink="http://www.w3.org/1999/xlink">
 <library:library library:name="Standard" xlink:href="$(USER)/basic/Standard/script.xlb/" xlink:type="simple" library:link="false"/>
</library:libraries>`;
const SCRIPT_XLB = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE library:library PUBLIC "-//OpenOffice.org//DTD OfficeDocument 1.0//EN" "library.dtd">
<library:library xmlns:library="http://openoffice.org/2000/library" library:name="Standard" library:readonly="false" library:passwordprotected="false">
 <library:element library:name="Module1"/>
</library:library>`;
const REGMOD = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
 <item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>0</value></prop></item>
 <item oor:path="/org.openoffice.Office.Common/Misc"><prop oor:name="FirstRun" oor:op="fuse"><value>false</value></prop></item>
</oor:items>`;

/** The Basic macro: load each doc Hidden, dispatch accept/reject-all (or, for `identity`,
 *  dispatch nothing at all), save with the job's filter. */
function module1Xba(jobsPath: string, markerPath: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE script:module PUBLIC "-//OpenOffice.org//DTD OfficeDocument 1.0//EN" "module.dtd">
<script:module xmlns:script="http://openoffice.org/2000/script" script:name="Module1" script:language="StarBasic">
Sub RunOracle
  Dim iFile As Integer, sLine As String, parts() As String, m As Integer
  m = FreeFile : Open "${markerPath}" For Output As #m : Print #m, "started" : Close #m
  iFile = FreeFile
  Open "${jobsPath}" For Input As #iFile
  Do While Not EOF(iFile)
    Line Input #iFile, sLine
    If Len(Trim(sLine)) &gt; 0 Then
      parts = Split(sLine, "|")
      ProcessOne(parts(0), ConvertToURL(parts(1)), ConvertToURL(parts(2)), parts(3))
    End If
  Loop
  Close #iFile
  StarDesktop.terminate()
End Sub

Sub ProcessOne(op As String, inUrl As String, outUrl As String, filterName As String)
  Dim oDoc As Object, oFrame As Object, oDisp As Object
  Dim loadArgs(0) As New com.sun.star.beans.PropertyValue
  loadArgs(0).Name = "Hidden" : loadArgs(0).Value = True
  oDoc = StarDesktop.loadComponentFromURL(inUrl, "_blank", 0, loadArgs())
  oFrame = oDoc.getCurrentController().getFrame()
  oDisp = createUnoService("com.sun.star.frame.DispatchHelper")
  Dim noArgs()
  If op = "accept" Then
    oDisp.executeDispatch(oFrame, ".uno:AcceptAllTrackedChanges", "", 0, noArgs())
  ElseIf op = "reject" Then
    oDisp.executeDispatch(oFrame, ".uno:RejectAllTrackedChanges", "", 0, noArgs())
  ElseIf op = "updateFields" Then
    oDoc.getTextFields().refresh()
    oDisp.executeDispatch(oFrame, ".uno:UpdateFields", "", 0, noArgs())
  End If
  ' op = "identity": no dispatch — a plain load-&gt;save, exposing LibreOffice's own DOCX
  ' import/export of UNRESOLVED tracked changes (the oracle trust-boundary check).
  Dim saveArgs(0) As New com.sun.star.beans.PropertyValue
  saveArgs(0).Name = "FilterName" : saveArgs(0).Value = filterName
  oDoc.storeToURL(outUrl, saveArgs())
  oDoc.close(False)
End Sub
</script:module>`;
}

/**
 * `accept` / `reject` dispatch the corresponding resolve-all command before saving — the oracle's
 * normal voting mode. `identity` loads and saves WITHOUT any dispatch, so unresolved tracked
 * changes flow through LibreOffice's import/export: it exists to characterize the oracle's
 * trust boundary (LibreOffice's save round-trip mangles some unresolved revision shapes — see
 * libreoffice-oracle-trust-boundary.test.ts), NOT to vote on engine behavior.
 *
 * DOCX jobs carry a bare `word/document.xml` (packed into a minimal package and read back out);
 * ODT jobs carry a complete `.odt` package buffer (ODF packaging — mimetype-first STORED — is
 * the caller's concern) and return its post-op `content.xml`.
 *
 * CONVERSION jobs (`docx` + `saveAs: 'odt'`) carry a complete `.docx` package buffer and save
 * through LibreOffice's `writer8` filter, returning the converted `content.xml` — the reference
 * path for differential-testing odf-core's native DOCX→ODT converter (issue #331).
 *
 * PACKAGE jobs (`docx` + `saveAs: 'docx'`) carry a complete `.docx` package (styles, footnotes
 * and all) and save it back as DOCX, returning its `word/document.xml`; `captureOutput` gets the
 * whole saved package. `updateFields` refreshes every text field and dispatches Tools > Update >
 * Fields before saving: the field-update oracle for created cross-references (issue #1713).
 */
type OracleOp = 'accept' | 'reject' | 'identity' | 'updateFields';
export type OracleJob =
  | { op: OracleOp; documentXml: string }
  | { op: OracleOp; odt: Buffer }
  | { op: OracleOp; docx: Buffer; saveAs: 'odt' | 'docx' };

function isOdtJob(job: OracleJob): job is { op: OracleOp; odt: Buffer } {
  return 'odt' in job;
}

function isConvertJob(job: OracleJob): job is { op: OracleOp; docx: Buffer; saveAs: 'odt' } {
  return 'docx' in job && job.saveAs === 'odt';
}


/**
 * Run LibreOffice over a batch of jobs in ONE headless launch and return each job's resulting
 * main XML part — `word/document.xml` for DOCX jobs, `content.xml` for ODT jobs. Throws if the
 * binary is missing or the macro did not run.
 * Optional evidence capture receives an isolated copy of that same saved
 * package, allowing tests to inspect styles without changing the returned XML.
 */
export async function runLibreOfficeOracle(
  jobs: OracleJob[],
  soffice = resolveSoffice(),
  captureOutput?: (index: number, packageBytes: Buffer) => void | Promise<void>,
): Promise<string[]> {
  if (!soffice) throw new Error('runLibreOfficeOracle: no soffice binary (call resolveSoffice() and skip)');
  if (jobs.length === 0) return [];

  const work = mkdtempSync(path.join(os.tmpdir(), 'lo-oracle-'));
  const profile = path.join(work, 'profile');
  const userDir = path.join(profile, 'user');
  const basicDir = path.join(userDir, 'basic', 'Standard');
  const inDir = path.join(work, 'in');
  const outDir = path.join(work, 'out');
  const marker = path.join(work, 'macro_ran.txt');
  const jobsPath = path.join(work, 'jobs.txt');
  const profileUrl = pathToFileURL(profile).href;
  let keepWork = false;

  try {
    for (const d of [userDir, basicDir, inDir, outDir]) mkdirSync(d, { recursive: true });

    // Write each job's input package and build the jobs file (op|inPath|outPath|filter).
    const outPaths: string[] = [];
    const jobLines: string[] = [];
    for (let i = 0; i < jobs.length; i++) {
      const job = jobs[i]!;
      const inExt = isOdtJob(job) ? 'odt' : 'docx';
      const outExt = isOdtJob(job) || isConvertJob(job) ? 'odt' : 'docx';
      const filter = isOdtJob(job) || isConvertJob(job) ? 'writer8' : 'MS Word 2007 XML';
      const inPath = path.join(inDir, `job${i}.${inExt}`);
      const outPath = path.join(outDir, `job${i}.${outExt}`);
      writeFileSync(
        inPath,
        isOdtJob(job)
          ? new Uint8Array(job.odt)
          : 'docx' in job
            ? new Uint8Array(job.docx)
            : new Uint8Array(await packMinimalDocx(job.documentXml)),
      );
      outPaths.push(outPath);
      jobLines.push(`${job.op}|${inPath}|${outPath}|${filter}`);
    }
    writeFileSync(jobsPath, jobLines.join('\n') + '\n');

    // Macro security level 0 so the Standard-library macro runs headless.
    writeFileSync(path.join(userDir, 'registrymodifications.xcu'), REGMOD);

    const baseArgs = ['--headless', '--norestore', '--nologo', `-env:UserInstallation=${profileUrl}`];
    const diag: string[] = [];

    // Hold the cross-process lock only around the launches themselves. Reading the outputs and
    // running `captureOutput` happen after release, so a callback that starts its own LibreOffice
    // work does not hold up other workers (and could not deadlock even if it ran inside: the lock
    // is re-entrant within an async context).
    await withSofficeLock(soffice, async () => {
      // (1) INIT the profile: a throwaway convert makes soffice populate user/basic/Standard
      // (which would otherwise clobber a pre-placed Module1.xba on first real launch). It reads a
      // plain text file, not a job's document, so a document LibreOffice cannot finish is reported
      // against the macro launch that opened it.
      const initInput = path.join(work, 'init.txt');
      writeFileSync(initInput, 'init');
      const init = await runSoffice(
        soffice,
        [...baseArgs, '--convert-to', 'txt', '--outdir', path.join(work, 'init'), initInput],
        20_000,
      );
      diag.push(`[init] ${init}`);

      // (2) Overwrite the Basic library with our macro.
      mkdirSync(basicDir, { recursive: true });
      writeFileSync(path.join(userDir, 'basic', 'script.xlc'), SCRIPT_XLC);
      writeFileSync(path.join(basicDir, 'script.xlb'), SCRIPT_XLB);
      writeFileSync(path.join(basicDir, 'Module1.xba'), module1Xba(jobsPath, marker));

      // (3) Run the macro via a bare macro:/// URL — but only once the init instance has fully
      // released the profile, so LibreOffice's single-instance model can't forward our macro command
      // to the dying init process. Retry once: the first macro launch can still race a slow init exit.
      for (let attempt = 1; attempt <= 2 && !existsSync(marker); attempt++) {
        await settleProfile(profile);
        const run = await runSoffice(soffice, [...baseArgs, 'macro:///Standard.Module1.RunOracle'], 45_000);
        diag.push(`[macro attempt ${attempt}] ${run}`);
        if (!existsSync(marker)) await sleep(400);
      }
    });

    if (!existsSync(marker)) {
      keepWork = Boolean(process.env.SAFE_DOCX_ORACLE_DEBUG);
      throw new Error(
        'LibreOffice oracle macro did not run (no marker file) after 2 attempts.\nsoffice output:\n' +
          diag.join('\n') +
          (keepWork ? `\n(profile kept for debugging at ${work})` : ' (set SAFE_DOCX_ORACLE_DEBUG=1 to keep the profile)'),
      );
    }
    return Promise.all(outPaths.map(async (p, i) => {
      if (!existsSync(p)) throw new Error(`LibreOffice oracle produced no output for ${path.basename(p)}`);
      const packageBytes = readFileSync(p);
      // Optional test evidence from the very same saved package. Give callers
      // a copy so collecting styles or renders cannot alter the default vote.
      await captureOutput?.(i, Buffer.from(packageBytes));
      if (isOdtJob(jobs[i]!) || isConvertJob(jobs[i]!)) {
        const contentXml = await readZipText(packageBytes, 'content.xml');
        if (contentXml == null) throw new Error(`content.xml not found in oracle output ${path.basename(p)}`);
        return contentXml;
      }
      return extractDocumentXml(packageBytes);
    }));
  } finally {
    if (!keepWork) rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Structural projection of a `word/document.xml`: one entry per top-level body paragraph,
 * recording whether it carries visible text (a non-whitespace `w:t` descendant). This captures
 * the paragraph-collapse claim the oracle is authoritative for — how many paragraphs survive and
 * which collapsed to empty — without depending on revision-markup or formatting details (which
 * LibreOffice rewrites). `[]`-length is the paragraph count.
 */
export function paragraphShape(documentXml: string): boolean[] {
  const doc = parseXml(documentXml);
  const body = doc.getElementsByTagNameNS(W_NS, 'body').item(0) ?? doc.documentElement;
  if (!body) return [];
  const shape: boolean[] = [];
  for (let i = 0; i < body.childNodes.length; i++) {
    const node = body.childNodes[i]!;
    if (node.nodeType !== 1) continue;
    const el = node as Element;
    if (el.namespaceURI !== W_NS || el.localName !== 'p') continue; // skip w:sectPr etc.
    const texts = el.getElementsByTagNameNS(W_NS, 't');
    let hasText = false;
    for (let j = 0; j < texts.length; j++) {
      if ((texts.item(j)!.textContent ?? '').trim().length > 0) { hasText = true; break; }
    }
    shape.push(hasText);
  }
  return shape;
}

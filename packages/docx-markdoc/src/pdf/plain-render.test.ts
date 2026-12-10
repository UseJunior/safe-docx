import { existsSync } from 'node:fs';
import JSZip from 'jszip';
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect } from 'vitest';
import { itAllure } from '../../../docx-core/src/testing/allure-test.js';
import { defaultPdfRenderTools, describeSofficeFailure } from './tools.js';
import { parseBboxPages, renderPlainPdf, splitPdfTextPages } from './plain-render.js';
import type { PdfRenderTools } from './tools.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function workspace(): Promise<{ docx: string; pdf: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'plain-render-test-'));
  dirs.push(dir);
  const docx = path.join(dir, 'doc.docx');
  await writeFile(docx, 'not inspected by the fake renderer');
  return { docx, pdf: path.join(dir, 'doc.pdf') };
}

type Call = { command: string; args: string[] };

/** Fake soffice writes `pdfBytes` beside the copied input; fake pdftotext returns `text`. Records every call. */
function fakeTools(text: string, pdfBytes = '%PDF-fake', calls: Call[] = []): PdfRenderTools {
  return {
    resolve: (name) => (name === 'soffice' || name === 'pdftotext' ? `/fake/${name}` : null),
    async run(command, args) {
      calls.push({ command, args: [...args] });
      if (command.endsWith('soffice')) {
        const outdir = args[args.indexOf('--outdir') + 1]!;
        await mkdir(outdir, { recursive: true });
        await writeFile(path.join(outdir, 'input.pdf'), pdfBytes);
        return { code: 0, stdout: '', stderr: '' };
      }
      return { code: 0, stdout: text, stderr: '' };
    },
  };
}

describe('plain PDF render for finished non-tracked documents', () => {
  itAllure('reports not_run, never a pass, when LibreOffice or pdftotext is missing', async () => {
    const { docx, pdf } = await workspace();
    const verdict = await renderPlainPdf({ docxPath: docx, outputPdfPath: pdf, requiredText: ['x'], tools: { resolve: () => null, run: async () => ({ code: 1, stdout: '', stderr: '' }) } });
    expect(verdict).toEqual({ status: 'not_run', reason: 'missing tools: soffice, pdftotext' });
    expect(existsSync(pdf)).toBe(false);
  });

  itAllure('passes when every required text appears, comparing with collapsed whitespace, and counts pages', async () => {
    const { docx, pdf } = await workspace();
    const verdict = await renderPlainPdf({
      docxPath: docx,
      outputPdfPath: pdf,
      requiredText: ['ACME WIDGETS INC.', '____\nJane Roe\tDate: __', '[Signature Page]'],
      tools: fakeTools('ACME   WIDGETS INC.\n body\f____\nJane Roe      Date: __\n[Signature Page]\n\f'),
    });
    expect(verdict).toMatchObject({ status: 'passed', pageCount: 2 });
    expect(verdict.pdfSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await readFile(pdf, 'utf8')).toBe('%PDF-fake');
  });

  itAllure('reads -layout text too, so required text on a line exported without spaces is still found', async () => {
    const { docx, pdf } = await workspace();
    const raw = 'Title\nanamountequalto(a)thePrice,\n\f';
    const layout = 'Title\n    an amount equal to (a) the Price,\n\f';
    const calls: Call[] = [];
    const tools = fakeTools(raw, '%PDF-fake', calls);
    const byMode: PdfRenderTools = { ...tools, run: async (command, args) => (args.includes('-layout') ? { code: 0, stdout: layout, stderr: '' } : tools.run(command, args)) };
    const verdict = await renderPlainPdf({ docxPath: docx, outputPdfPath: pdf, requiredText: ['Title', 'an amount equal to'], tools: byMode });
    expect(verdict).toMatchObject({ status: 'passed', pageCount: 1, pageTexts: ['Title\nanamountequalto(a)thePrice,\n'], layoutPageTexts: ['Title\n    an amount equal to (a) the Price,\n'] });
    // Text on neither reading of the page is still missing.
    const missing = await renderPlainPdf({ docxPath: docx, outputPdfPath: `${pdf}.b`, requiredText: ['an amount equal to (b)'], tools: byMode });
    expect(missing).toMatchObject({ status: 'failed', missingText: ['an amount equal to (b)'] });
    // A failed layout extraction is not a failure; the raw text alone decides.
    const noLayout: PdfRenderTools = { ...tools, run: async (command, args) => (args.includes('-layout') ? { code: 1, stdout: '', stderr: 'bad' } : tools.run(command, args)) };
    const rawOnly = await renderPlainPdf({ docxPath: docx, outputPdfPath: `${pdf}.c`, requiredText: ['Title'], tools: noLayout });
    expect(rawOnly.status).toBe('passed');
    expect(rawOnly.layoutPageTexts).toBeUndefined();
  });

  itAllure('reads word boxes from pdftotext -raw -bbox, page by page, and keeps them only when the extraction ran and has one entry per page', async () => {
    const { docx, pdf } = await workspace();
    const bbox = [
      '<doc>',
      '  <page width="612" height="792">',
      '    <word xMin="72.1" yMin="72" xMax="88.7" yMax="85.3">A&amp;B</word>',
      '    <word xMin="378.5" yMin="72.9" xMax="389.2" yMax="84.4">&#x2794;</word>',
      '  </page>',
      '  <page width="612" height="792">',
      '    <word xMin="72" yMin="90" xMax="80" yMax="100">&lt;x&gt;&#34;</word>',
      '  </page>',
      '</doc>',
    ].join('\n');
    expect(parseBboxPages(bbox)).toEqual([
      [{ word: 'A&B', xMin: 72.1, yMin: 72, xMax: 88.7, yMax: 85.3 }, { word: '\u2794', xMin: 378.5, yMin: 72.9, xMax: 389.2, yMax: 84.4 }],
      [{ word: '<x>"', xMin: 72, yMin: 90, xMax: 80, yMax: 100 }],
    ]);
    const tools = fakeTools('one\n\ftwo\n\f');
    const byMode = (stdout: string, code = 0): PdfRenderTools => ({ ...tools, run: async (command, args) => (args.includes('-bbox') ? { code, stdout, stderr: '' } : tools.run(command, args)) });
    const boxed = await renderPlainPdf({ docxPath: docx, outputPdfPath: pdf, requiredText: [], tools: byMode(bbox) });
    expect(boxed.wordBoxes).toHaveLength(2);
    // A failed extraction, or one with a different page count, is no evidence: the verdict carries no boxes.
    expect((await renderPlainPdf({ docxPath: docx, outputPdfPath: `${pdf}.b`, requiredText: [], tools: byMode(bbox, 1) })).wordBoxes).toBeUndefined();
    expect((await renderPlainPdf({ docxPath: docx, outputPdfPath: `${pdf}.c`, requiredText: [], tools: byMode('<doc><page></page></doc>') })).wordBoxes).toBeUndefined();
  });

  itAllure('renders a private copy in a fresh profile and removes the workspace afterwards', async () => {
    const { docx, pdf } = await workspace();
    const calls: Call[] = [];
    await Promise.all([
      renderPlainPdf({ docxPath: docx, outputPdfPath: pdf, requiredText: [], tools: fakeTools('x', '%PDF-fake', calls) }),
      renderPlainPdf({ docxPath: docx, outputPdfPath: `${pdf}.b`, requiredText: [], tools: fakeTools('x', '%PDF-fake', calls) }),
    ]);
    const renders = calls.filter((call) => call.command.endsWith('soffice'));
    const inputs = renders.map((call) => call.args.at(-1)!);
    const profiles = renders.map((call) => call.args.find((arg) => arg.startsWith('-env:UserInstallation=file://'))!);
    expect(inputs.every((input) => input !== docx && input.endsWith('input.docx'))).toBe(true);
    expect(new Set(inputs).size).toBe(2);
    expect(new Set(profiles).size).toBe(2);
    expect(inputs.some((input) => existsSync(path.dirname(input)))).toBe(false);
    const thrower: PdfRenderTools = { resolve: (name) => `/fake/${name}`, run: async (_command, args) => { calls.push({ command: 'throw', args }); throw new Error('boom'); } };
    await expect(renderPlainPdf({ docxPath: docx, outputPdfPath: `${pdf}.c`, requiredText: [], tools: thrower })).rejects.toThrow('boom');
    expect(existsSync(path.dirname(calls.at(-1)!.args.at(-1)!))).toBe(false);
  });

  itAllure('counts blank pages and refuses to match text across a page break', async () => {
    expect(splitPdfTextPages('Title\f\fSignature\f')).toEqual(['Title', '', 'Signature']);
    expect(splitPdfTextPages('Only page')).toEqual(['Only page']);
    const { docx, pdf } = await workspace();
    const blank = await renderPlainPdf({ docxPath: docx, outputPdfPath: pdf, requiredText: ['Signature'], tools: fakeTools('Title\f\fSignature\f') });
    expect(blank).toMatchObject({ status: 'passed', pageCount: 3 });
    const split = await renderPlainPdf({ docxPath: docx, outputPdfPath: `${pdf}.2`, requiredText: ['Approval granted'], tools: fakeTools('Approval\fgranted\f') });
    expect(split).toMatchObject({ status: 'failed', missingText: ['Approval granted'] });
  });

  itAllure('never writes the PDF on a failed check and refuses an output that aliases the input', async () => {
    const { docx, pdf } = await workspace();
    await renderPlainPdf({ docxPath: docx, outputPdfPath: pdf, requiredText: ['Absent'], tools: fakeTools('Present\f') });
    expect(existsSync(pdf)).toBe(false);
    await writeFile(pdf, 'previous');
    await renderPlainPdf({ docxPath: docx, outputPdfPath: pdf, requiredText: ['Absent'], tools: fakeTools('Present\f') });
    expect(await readFile(pdf, 'utf8')).toBe('previous');
    await expect(renderPlainPdf({ docxPath: docx, outputPdfPath: docx, requiredText: [], tools: fakeTools('x') })).rejects.toThrow(/alias/);
    const link = `${docx}.link.pdf`;
    await symlink(docx, link);
    await expect(renderPlainPdf({ docxPath: docx, outputPdfPath: link, requiredText: [], tools: fakeTools('x') })).rejects.toThrow(/alias/);
    expect(await readFile(docx, 'utf8')).toBe('not inspected by the fake renderer');
  });

  itAllure('never writes through an output alias that appears while rendering', async () => {
    for (const makeAlias of [symlink, link] as const) {
      const { docx, pdf } = await workspace();
      const before = await readFile(docx);
      // The destination does not exist when the call starts; it becomes an alias of the input mid-render.
      const racing = fakeTools('Present\f');
      const run = racing.run;
      racing.run = async (command, args) => {
        if (command.endsWith('soffice')) await makeAlias(docx, pdf);
        return run(command, args);
      };
      const verdict = await renderPlainPdf({ docxPath: docx, outputPdfPath: pdf, requiredText: ['Present'], tools: racing });
      expect(verdict.status, makeAlias.name).toBe('passed');
      expect(await readFile(docx), makeAlias.name).toEqual(before);
      expect(await readFile(pdf, 'utf8'), makeAlias.name).toBe('%PDF-fake');
      expect((await readdir(path.dirname(pdf))).filter((name) => name.endsWith('.tmp')), makeAlias.name).toEqual([]);
    }
  });

  itAllure('fails and names missing text, and fails an empty text layer', async () => {
    const { docx, pdf } = await workspace();
    const missing = await renderPlainPdf({ docxPath: docx, outputPdfPath: pdf, requiredText: ['Title', 'Footer text'], tools: fakeTools('Title only') });
    expect(missing).toMatchObject({ status: 'failed', missingText: ['Footer text'] });
    const empty = await renderPlainPdf({ docxPath: docx, outputPdfPath: `${pdf}.2`, requiredText: [], tools: fakeTools(' \f ') });
    expect(empty).toMatchObject({ status: 'failed', reason: 'PDF text layer is empty' });
    const zero = await renderPlainPdf({ docxPath: docx, outputPdfPath: `${pdf}.3`, requiredText: [], tools: fakeTools('text', '') });
    expect(zero).toMatchObject({ status: 'failed', reason: 'LibreOffice produced an empty PDF' });
  });

});

const realTools = defaultPdfRenderTools();
const describeWithLibreOffice = realTools.resolve('soffice') && realTools.resolve('pdftotext') ? describe : describe.skip;

describeWithLibreOffice('plain PDF render with a real LibreOffice', () => {
  itAllure('renders a real two-paragraph DOCX through LibreOffice and finds both paragraphs', async () => {
    const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>ACME WIDGETS INC.</w:t></w:r></w:p><w:p><w:r><w:t>The Board approves the plan.</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`);
    const { docx, pdf } = await workspace();
    await writeFile(docx, await zip.generateAsync({ type: 'nodebuffer' }));
    const verdict = await renderPlainPdf({ docxPath: docx, outputPdfPath: pdf, requiredText: ['ACME WIDGETS INC.', 'The Board approves the plan.'] });
    expect(verdict).toMatchObject({ status: 'passed', pageCount: 1 });
    expect(existsSync(pdf)).toBe(true);
    const missing = await renderPlainPdf({ docxPath: docx, outputPdfPath: `${pdf}.2`, requiredText: ['Not in the document'] });
    expect(missing).toMatchObject({ status: 'failed', missingText: ['Not in the document'] });
  }, 120_000);
});

describe('local PDF tool resolver', () => {
  itAllure('runs a tool and reports success, a non-zero exit and an unresolvable tool honestly', async () => {
    const previous = process.env.SAFE_DOCX_SOFFICE_BIN;
    process.env.SAFE_DOCX_SOFFICE_BIN = process.execPath;
    try {
      const tools = defaultPdfRenderTools();
      // The override wins over the usual install paths.
      expect(tools.resolve('soffice')).toBe(process.execPath);
      const ok = await tools.run(process.execPath, ['-e', "process.stdout.write('rendered')"]);
      expect(ok).toEqual({ code: 0, stdout: 'rendered', stderr: '' });
      const failed = await tools.run(process.execPath, ['-e', "process.stderr.write('bad input'); process.exit(3)"]);
      expect(failed).toMatchObject({ code: 3, stderr: 'bad input' });
      const missing = await tools.run('/definitely/not/a/tool', []);
      expect(missing.code).not.toBe(0);
      expect(missing.stderr).toMatch(/ENOENT|not found|spawn/);
    } finally {
      if (previous === undefined) delete process.env.SAFE_DOCX_SOFFICE_BIN;
      else process.env.SAFE_DOCX_SOFFICE_BIN = previous;
    }
  });

  itAllure('reports a failed LibreOffice render as failed with its message', async () => {
    const { docx, pdf } = await workspace();
    const failing: PdfRenderTools = {
      resolve: (name) => `/fake/${name}`,
      run: async (command) => (command.endsWith('soffice') ? { code: 1, stdout: '', stderr: 'source file could not be loaded' } : { code: 0, stdout: 'x', stderr: '' }),
    };
    const verdict = await renderPlainPdf({ docxPath: docx, outputPdfPath: pdf, requiredText: [], tools: failing });
    expect(verdict).toEqual({ status: 'failed', reason: 'LibreOffice render failed: exit 1, no input.pdf written (output: source file could not be loaded)' });
    expect(existsSync(pdf)).toBe(false);
  });
  const BENIGN_PERSISTENCE = '2026-11-16 10:00:00.000 soffice[123:456] ApplePersistenceIgnoreState: Existing state will not be touched. New state will be written to /tmp/org.libreoffice.script.savedState';
  const BENIGN_TASK_POLICY = 'soffice[123] Task policy set failed: 4 ((os/kern) invalid argument)';

  /** A soffice stub that returns `result` and writes input.pdf only when `writePdf` is set; pdftotext returns 'x'. */
  function sofficeStub(result: { code: number; stdout: string; stderr: string; signal?: string }, writePdf = false): PdfRenderTools {
    return {
      resolve: (name) => `/fake/${name}`,
      async run(command, args) {
        if (!command.endsWith('soffice')) return { code: 0, stdout: 'x', stderr: '' };
        if (writePdf) {
          const outdir = args[args.indexOf('--outdir') + 1]!;
          await mkdir(outdir, { recursive: true });
          await writeFile(path.join(outdir, 'input.pdf'), '%PDF-fake');
        }
        return result;
      },
    };
  }

  itAllure('names the exit code and drops benign macOS stderr when LibreOffice exits non-zero', async () => {
    const { docx, pdf } = await workspace();
    const verdict = await renderPlainPdf({ docxPath: docx, outputPdfPath: pdf, requiredText: [], tools: sofficeStub({ code: 1, stdout: '', stderr: `${BENIGN_PERSISTENCE}\n${BENIGN_TASK_POLICY}\n` }) });
    expect(verdict).toEqual({ status: 'failed', reason: 'LibreOffice render failed: exit 1, no input.pdf written (output: only known-benign macOS LibreOffice messages)' });
    expect(existsSync(pdf)).toBe(false);
  });

  itAllure('keeps meaningful stderr lines beside benign ones and reports a written PDF on a non-zero exit', async () => {
    const { docx, pdf } = await workspace();
    const verdict = await renderPlainPdf({ docxPath: docx, outputPdfPath: pdf, requiredText: [], tools: sofficeStub({ code: 81, stdout: '', stderr: `${BENIGN_PERSISTENCE}\nError: source file could not be loaded\n` }, true) });
    expect(verdict).toEqual({ status: 'failed', reason: 'LibreOffice render failed: exit 81, input.pdf written (output: Error: source file could not be loaded)' });
    expect(existsSync(pdf)).toBe(false);
  });

  itAllure('keeps a meaningful stdout line when stderr holds only benign lines', async () => {
    const { docx, pdf } = await workspace();
    const verdict = await renderPlainPdf({ docxPath: docx, outputPdfPath: pdf, requiredText: [], tools: sofficeStub({ code: 1, stdout: 'Error: PDF export failed\n', stderr: BENIGN_TASK_POLICY }) });
    expect(verdict).toEqual({ status: 'failed', reason: 'LibreOffice render failed: exit 1, no input.pdf written (output: Error: PDF export failed)' });
  });

  itAllure('reports exit 0 with no PDF written as the failed condition', async () => {
    const { docx, pdf } = await workspace();
    const verdict = await renderPlainPdf({ docxPath: docx, outputPdfPath: pdf, requiredText: [], tools: sofficeStub({ code: 0, stdout: '', stderr: BENIGN_PERSISTENCE }) });
    expect(verdict).toEqual({ status: 'failed', reason: 'LibreOffice render failed: exit 0, no input.pdf written (output: only known-benign macOS LibreOffice messages)' });
  });

  itAllure('reports the signal when LibreOffice is killed', async () => {
    const { docx, pdf } = await workspace();
    const verdict = await renderPlainPdf({ docxPath: docx, outputPdfPath: pdf, requiredText: [], tools: sofficeStub({ code: 1, stdout: '', stderr: '', signal: 'SIGKILL' }) });
    expect(verdict).toEqual({ status: 'failed', reason: 'LibreOffice render failed: killed by SIGKILL, no input.pdf written' });
  });

  itAllure('the default runner reports the signal that killed the process', async () => {
    const killed = await defaultPdfRenderTools().run(process.execPath, ['-e', "process.kill(process.pid, 'SIGTERM')"]);
    expect(killed.signal).toBe('SIGTERM');
    expect(describeSofficeFailure(killed, 'input.pdf', false)).toMatch(/^killed by SIGTERM, no input.pdf written/);
  });

  itAllure('a signal-killed run through the default runner reports the signal without the Command failed echo', async () => {
    const killed = await defaultPdfRenderTools().run(process.execPath, ['-e', "process.stderr.write('Error: render aborted\\n'); process.kill(process.pid, 'SIGKILL')"]);
    expect(killed.signal).toBe('SIGKILL');
    expect(killed.stderr).not.toContain('Command failed');
    expect(describeSofficeFailure(killed, 'input.pdf', false)).toBe('killed by SIGKILL, no input.pdf written (output: Error: render aborted)');
    const silent = await defaultPdfRenderTools().run(process.execPath, ['-e', "process.kill(process.pid, 'SIGKILL')"]);
    expect(describeSofficeFailure(silent, 'input.pdf', false)).toBe('killed by SIGKILL, no input.pdf written');
  });

  itAllure('a non-zero exit through the default runner keeps stderr, drops benign lines and has no Command failed echo', async () => {
    const script = `process.stderr.write(${JSON.stringify(`${BENIGN_TASK_POLICY}\nError: source file could not be loaded\n`)}); process.exit(81)`;
    const failed = await defaultPdfRenderTools().run(process.execPath, ['-e', script]);
    expect(describeSofficeFailure(failed, 'input.pdf', true)).toBe('exit 81, input.pdf written (output: Error: source file could not be loaded)');
    const silent = await defaultPdfRenderTools().run(process.execPath, ['-e', 'process.exit(2)']);
    expect(describeSofficeFailure(silent, 'input.pdf', false)).toBe('exit 2, no input.pdf written');
    expect(describeSofficeFailure({ code: 1, stdout: '', stderr: 'Command failed: /opt/soffice --headless /tmp/x/input.docx', signal: 'SIGKILL' }, 'input.pdf', false)).toBe('killed by SIGKILL, no input.pdf written');
  });
});

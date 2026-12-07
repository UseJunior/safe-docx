import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect } from 'vitest';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { runCli } from '../cli-run.js';
import type { PdfRenderTools } from '../pdf/tools.js';
import { runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc } from './create.js';
import { pullCreationEdits, readLineEndings, spliceLineEndings, writeLineEndings, type PullResult } from './pull.js';

const TEST_FEATURE = 'update-markdoc-pull-line-endings';
const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Issue 1742 pull keeps header and footer edits and the line endings of a CRLF or mixed source',
  severity: 'critical',
});

const noPdf: PdfRenderTools = { resolve: () => null, run: async () => ({ code: 1, stdout: '', stderr: '' }) };
const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');

/** A legal-headed agreement with a running header and a footer over page numbers, as LF lines. */
const LINES = [
  '---',
  'title: Services Agreement',
  'header: Acme Draft',
  'footer: Confidential',
  'page-numbers: true',
  'heading-numbers: legal',
  '---',
  '',
  '# SERVICES AGREEMENT',
  '',
  '## Services',
  '',
  'The Provider will perform the services.',
  '',
  '## Fees',
  '',
  'The Client will pay the fees.',
];
/** The lines joined with `ending(k)` after line k, the file ending with a line break. */
const joined = (lines: readonly string[], ending: (line: number) => string) => lines.map((line, k) => line + ending(k)).join('');
const LF = joined(LINES, () => '\n');
const CRLF = joined(LINES, () => '\r\n');

/** Replace text in every header or footer part that holds it, and optionally in word/document.xml. */
async function editDocx(docx: Buffer, edits: { header?: [string, string]; footer?: [string, string]; body?: [string, string] }): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  let touched = 0;
  for (const name of Object.keys(zip.files)) {
    const kind = /^word\/(header|footer)\d*\.xml$/u.exec(name)?.[1] as 'header' | 'footer' | undefined;
    const edit = (kind && edits[kind]) || (name === 'word/document.xml' ? edits.body : undefined);
    if (!edit) continue;
    const xml = await zip.file(name)!.async('string');
    if (!xml.includes(edit[0])) continue;
    zip.file(name, xml.replace(edit[0], edit[1]));
    touched += 1;
  }
  expect(touched).toBe(Object.values(edits).filter(Boolean).length);
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** Create `source`, apply `edits` to the build, and pull them back. */
async function pullEdits(source: string, edits: Parameters<typeof editDocx>[1]): Promise<PullResult> {
  const base = await createDocumentFromMarkdoc(source);
  expect(base.certificate.passed).toBe(true);
  return pullCreationEdits({ source, base, edited: await editDocx(base.docx, edits) });
}

/** The line endings of `text`, in order. */
const endingsOf = (text: string) => text.match(/\r\n|\r|\n/gu) ?? [];

/** A pull that applied every change and is complete, with no diagnostics. */
function expectComplete(result: PullResult): string {
  expect(result.diagnostics).toEqual([]);
  expect(result.changes.length).toBeGreaterThan(0);
  expect(result.changes.every((change) => change.applied)).toBe(true);
  expect(result.complete).toBe(true);
  return result.pulledSource!;
}

/** Pulling a pulled source against its own build reports nothing. */
async function expectSettled(pulled: string): Promise<void> {
  const rebuilt = await createDocumentFromMarkdoc(pulled);
  expect(rebuilt.certificate.passed).toBe(true);
  const again = await pullCreationEdits({ source: pulled, base: rebuilt, edited: rebuilt.docx });
  expect(again.changes).toEqual([]);
  expect(again.diagnostics).toEqual([]);
}

const HEADER_FOOTER = { header: ['Acme Draft', 'Acme Final'], footer: ['Confidential', 'Privileged'] } satisfies Parameters<typeof editDocx>[1];
const pulledText = (source: string) => source.replace('header: Acme Draft', 'header: Acme Final').replace('footer: Confidential', 'footer: Privileged');

const scratch: string[] = [];
afterEach(async () => {
  await Promise.all(scratch.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function cli(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const code = await runCli(argv, { stdout: (text) => { stdout += text; }, stderr: (text) => { stderr += text; } });
  return { code, stdout, stderr };
}

describe('Traceability: pull keeps header and footer edits and the source line endings', () => {
  test.openspec('[SDX-MDOC-PULLEOL-01] a CRLF source takes its header and footer edits and stays CRLF')(
    'Scenario: a CRLF source takes its header and footer edits and stays CRLF',
    async () => {
      const pulled = expectComplete(await pullEdits(CRLF, HEADER_FOOTER));
      expect(pulled).toBe(pulledText(CRLF));
      expect(endingsOf(pulled).every((ending) => ending === '\r\n')).toBe(true);
      // One frontmatter block, not a second one spliced above the first.
      expect(pulled.match(/^---$/gmu)).toHaveLength(2);
      await expectSettled(pulled);

      // Body edits beside them, an added paragraph included, are written in CRLF too.
      const withBody = expectComplete(await pullEdits(CRLF, { ...HEADER_FOOTER, body: ['perform the services', 'perform all of the services'] }));
      expect(withBody).toBe(pulledText(CRLF).replace('perform the services', 'perform all of the services'));
      const base = await createDocumentFromMarkdoc(CRLF);
      const zip = await JSZip.loadAsync(base.docx);
      const document = await zip.file('word/document.xml')!.async('string');
      const last = /<w:p\b(?:(?!<w:p\b).)*?The Client will pay the fees\.<\/w:t><\/w:r><\/w:p>/su.exec(document)![0];
      zip.file('word/document.xml', document.replace(last, last.replace('pay the fees.', 'pay the fees promptly.') + last));
      const added = expectComplete(await pullCreationEdits({ source: CRLF, base, edited: await zip.generateAsync({ type: 'nodebuffer' }) }));
      expect(added).toContain('The Client will pay the fees promptly.\r\n\r\nThe Client will pay the fees.\r\n');
      expect(endingsOf(added).every((ending) => ending === '\r\n')).toBe(true);
    },
    120_000,
  );

  test.openspec('[SDX-MDOC-PULLEOL-02] an LF source pulls exactly as before')(
    'Scenario: an LF source pulls exactly as before',
    async () => {
      const pulled = expectComplete(await pullEdits(LF, HEADER_FOOTER));
      expect(pulled).toBe(pulledText(LF));
      expect(pulled).not.toContain('\r');
      // The CRLF pull of the same edit is the same text, line endings aside.
      expect(expectComplete(await pullEdits(CRLF, HEADER_FOOTER)).replaceAll('\r\n', '\n')).toBe(pulled);
    },
    120_000,
  );

  test.openspec('[SDX-MDOC-PULLEOL-03] a mixed source keeps each line its own ending')(
    'Scenario: a mixed source keeps each line its own ending',
    async () => {
      // Alternating endings, the opening fence first in CRLF and then in LF.
      for (const odd of ['\n', '\r\n']) {
        const even = odd === '\n' ? '\r\n' : '\n';
        const source = joined(LINES, (k) => (k % 2 ? odd : even));
        const pulled = expectComplete(await pullEdits(source, HEADER_FOOTER));
        // The rewritten header and footer lines keep the endings of the lines they replace.
        expect(pulled).toBe(pulledText(source));
        expect(endingsOf(pulled)).toEqual(endingsOf(source));
        await expectSettled(pulled);
      }
      // Lone CR endings, which Markdoc reads as line breaks too, are kept.
      const cr = joined(LINES, () => '\r');
      expect(expectComplete(await pullEdits(cr, HEADER_FOOTER))).toBe(pulledText(cr));

      // A lone CR left before an empty LF line would read as one CRLF break: the empty line is written with CRLF.
      const merging = '---\r\nheader: Old\rfooter: Drop\n\n---\r\n\r\nBody.';
      const base = await createDocumentFromMarkdoc(merging);
      const zip = await JSZip.loadAsync(base.docx);
      const document = await zip.file('word/document.xml')!.async('string');
      expect(document).toMatch(/<w:footerReference [^>]*\/>/u);
      zip.file('word/document.xml', document.replace(/<w:footerReference [^>]*\/>/gu, ''));
      const dropped = expectComplete(await pullCreationEdits({ source: merging, base, edited: await zip.generateAsync({ type: 'nodebuffer' }) }));
      expect(dropped).toBe('---\r\nheader: Old\r\r\n---\r\n\r\nBody.');
      expect(readLineEndings(dropped).text).toBe('---\nheader: Old\n\n---\n\nBody.');
      await expectSettled(dropped);
    },
    180_000,
  );

  test.openspec('[SDX-MDOC-PULLEOL-07] untouched lines keep their endings however far apart the edits are')(
    'Scenario: untouched lines keep their endings however far apart the edits are',
    async () => {
      type Edit = { start: number; end: number; text: string };
      const applied = (text: string, edits: readonly Edit[]) => [...edits].sort((x, y) => y.start - x.start).reduce((out, edit) => out.slice(0, edit.start) + edit.text + out.slice(edit.end), text);
      const alternating = (count: number) => {
        const lines = Array.from({ length: count }, (_, k) => `line ${k}`);
        return readLineEndings(joined(lines, (k) => (k % 2 ? '\n' : '\r\n')));
      };
      // A line added at the top and the last line replaced, in 2,001 and in 50,000 alternating lines, with 1 and 1,999
      // added lines: every untouched line keeps its own ending.
      for (const [count, added] of [[2001, 1], [50_000, 1999]] as const) {
        const original = alternating(count);
        const last = original.text.lastIndexOf(`line ${count - 1}`);
        const edits = [
          { start: 0, end: 0, text: Array.from({ length: added }, (_, k) => `added ${k}\n`).join('') },
          { start: last, end: last + `line ${count - 1}`.length, text: 'replaced' },
        ];
        const pulled = applied(original.text, edits);
        const written = writeLineEndings(pulled, spliceLineEndings(original.text, original.endings, edits));
        expect(readLineEndings(written).text).toBe(pulled);
        const lines = written.split(/(?<=\r\n|\n)/u);
        for (let k = 0; k < added; k += 1) expect(lines[k]).toBe(`added ${k}\r\n`);
        const kept = lines.slice(added, -1);
        expect(kept).toEqual(Array.from({ length: count - 1 }, (_, k) => `line ${k}${k % 2 ? '\n' : '\r\n'}`));
        expect(lines.at(-1)).toBe(`replaced${(count - 1) % 2 ? '\n' : '\r\n'}`);
      }

      // A word changed into a copy of the next line keeps its own line's ending: the splice, not a diff of the
      // texts, says which line changed.
      const repeated = 'Alpha\r\nBravo\nCharlie\r\n';
      const base = await createDocumentFromMarkdoc(repeated);
      const edited = await JSZip.loadAsync(base.docx);
      const xml = await edited.file('word/document.xml')!.async('string');
      expect(xml).toContain('Alpha');
      edited.file('word/document.xml', xml.replace('Alpha', 'Bravo'));
      const pulledRepeat = expectComplete(await pullCreationEdits({ source: repeated, base, edited: await edited.generateAsync({ type: 'nodebuffer' }) }));
      expect(pulledRepeat).toBe('Bravo\r\nBravo\nCharlie\r\n');

      // Random sources in CRLF, CR and LF under random splices: the written text reads back as the pulled text, and
      // every newline outside the splices keeps its ending.
      let seed = 1742;
      const random = (bound: number) => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed % bound;
      };
      const pool = ['', 'a', 'b', '---', 'text', '\n', 'x\ny', '\n\n'];
      for (let round = 0; round < 500; round += 1) {
        const count = 1 + random(12);
        const raw = Array.from({ length: count }, (_, k) => ['', 'a', 'b', '---'][random(4)]! + (k < count - 1 || random(2) ? ['\r\n', '\r', '\n'][random(3)]! : '')).join('');
        const original = readLineEndings(raw);
        const cuts = Array.from({ length: 2 * random(4) }, () => random(original.text.length + 1)).sort((x, y) => x - y);
        const edits: Edit[] = [];
        for (let k = 0; k < cuts.length; k += 2) edits.push({ start: cuts[k]!, end: cuts[k + 1]!, text: pool[random(pool.length)]! });
        const disjoint = edits.filter((edit, k) => k === 0 || edit.start >= edits[k - 1]!.end);
        const pulled = applied(original.text, disjoint);
        const endings = spliceLineEndings(original.text, original.endings, disjoint);
        const written = writeLineEndings(pulled, endings);
        const where = JSON.stringify({ raw, disjoint });
        expect(readLineEndings(written).text, where).toBe(pulled);
        // The segments between splices map one to one: newline n of a segment keeps its original ending.
        let from = 0;
        let at = 0;
        let to = 0;
        for (const edit of [...disjoint, { start: original.text.length, end: original.text.length, text: '' }]) {
          const segment = original.text.slice(from, edit.start).split('\n').length - 1;
          expect(endings.slice(to, to + segment), where).toEqual(original.endings.slice(at, at + segment));
          at += segment + original.text.slice(edit.start, edit.end).split('\n').length - 1;
          to += segment + edit.text.split('\n').length - 1;
          from = edit.end;
        }
      }
      // Unchanged text comes back byte for byte.
      const original = alternating(7);
      expect(writeLineEndings(original.text, spliceLineEndings(original.text, original.endings, []))).toBe(joined(Array.from({ length: 7 }, (_, k) => `line ${k}`), (k) => (k % 2 ? '\n' : '\r\n')));
    },
    120_000,
  );

  test.openspec('[SDX-MDOC-PULLEOL-04] a CRLF source with no frontmatter gains one CRLF frontmatter block')(
    'Scenario: a CRLF source with no frontmatter gains one CRLF frontmatter block',
    async () => {
      const source = joined(LINES.slice(8), () => '\r\n');
      const base = await createDocumentFromMarkdoc(source);
      const zip = await JSZip.loadAsync(base.docx);
      const document = await zip.file('word/document.xml')!.async('string');
      zip.file('word/document.xml', document.replace('<w:sectPr>', '<w:sectPr><w:headerReference w:type="default" r:id="rIdPullHeader"/>'));
      zip.file('word/headerPull.xml', '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:pStyle w:val="Header"/><w:jc w:val="center"/></w:pPr><w:r><w:t>Acme Final</w:t></w:r></w:p></w:hdr>');
      const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
      zip.file('word/_rels/document.xml.rels', rels.replace('</Relationships>', '<Relationship Id="rIdPullHeader" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="headerPull.xml"/></Relationships>'));
      const types = await zip.file('[Content_Types].xml')!.async('string');
      zip.file('[Content_Types].xml', types.replace('</Types>', '<Override PartName="/word/headerPull.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>'));
      const pulled = expectComplete(await pullCreationEdits({ source, base, edited: await zip.generateAsync({ type: 'nodebuffer' }) }));
      expect(pulled).toBe(`---\r\nheader: Acme Final\r\n---\r\n\r\n${source}`);
      await expectSettled(pulled);
    },
    120_000,
  );

  test.openspec('[SDX-MDOC-PULLEOL-05] frontmatter is found where Markdoc finds it, so no second block is written')(
    'Scenario: frontmatter is found where Markdoc finds it, so no second block is written',
    async () => {
      // A byte-order mark before the opening fence, and fences with whitespace around them, are frontmatter to Markdoc.
      for (const source of [`﻿${CRLF}`, CRLF.replace('---\r\n', ' ---\r\n').replace('\r\n---\r\n', '\r\n---  \r\n')]) {
        const pulled = expectComplete(await pullEdits(source, HEADER_FOOTER));
        expect(pulled).toBe(pulledText(source));
      }
    },
    120_000,
  );

  test.openspec('[SDX-MDOC-PULLEOL-06] pull --apply writes the CRLF file the pull record names and create builds it unchanged')(
    'Scenario: pull --apply writes the CRLF file the pull record names and create builds it unchanged',
    async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'mdoc-pull-eol-'));
      scratch.push(dir);
      const source = path.join(dir, 'agreement.mdoc');
      await writeFile(source, CRLF);
      const out = path.join(dir, 'out');
      await runCreateCommand([source, out, '--no-pdf'], { renderTools: noPdf });
      const docx = path.join(out, 'agreement.docx');
      await writeFile(docx, await editDocx(await readFile(docx), HEADER_FOOTER));
      const pulled = await cli(['pull', docx, source, '--apply']);
      expect(pulled.stderr).toBe('');
      expect(pulled.code).toBe(2);
      expect(pulled.stdout).toMatch(/section 1 header: "Acme Draft" -> "Acme Final"\n/u);
      expect(pulled.stdout).not.toMatch(/DIAGNOSTIC/u);
      const written = await readFile(path.join(dir, 'agreement.pulled.mdoc'), 'utf8');
      expect(written).toBe(pulledText(CRLF));
      expect(await readFile(source, 'utf8')).toBe(CRLF);
      const record = JSON.parse(await readFile(path.join(out, 'agreement.pull.json'), 'utf8')) as { pulledSourceSha256: string };
      expect(record.pulledSourceSha256).toBe(sha256(written));
      // The pulled file builds, and pulling its own build reports no changes.
      const second = path.join(dir, 'second');
      await runCreateCommand([path.join(dir, 'agreement.pulled.mdoc'), second, '--no-pdf'], { renderTools: noPdf });
      const settled = await cli(['pull', path.join(second, 'agreement.pulled.docx'), path.join(dir, 'agreement.pulled.mdoc')]);
      expect(settled.stderr).toBe('');
      expect(settled.code).toBe(0);
      expect(settled.stdout).toMatch(/no changes/u);
    },
    120_000,
  );
});

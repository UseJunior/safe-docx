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

      // A running-text key rewritten while another is removed keeps its own line's ending, and so does every other
      // frontmatter line (x- metadata included), whatever the keys around it do.
      const keyed = '---\r\nheader: Old\r\nx-version: 3\nfooter: Drop\nx-owner: Legal\r\n---\r\n\r\nBody.';
      const keyedBase = await createDocumentFromMarkdoc(keyed);
      const keyedZip = await JSZip.loadAsync(keyedBase.docx);
      const keyedXml = await keyedZip.file('word/document.xml')!.async('string');
      expect(keyedXml).toMatch(/<w:headerReference [^>]*\/>/u);
      keyedZip.file('word/document.xml', keyedXml.replace(/<w:headerReference [^>]*\/>/gu, ''));
      for (const name of Object.keys(keyedZip.files).filter((part) => /^word\/footer\d*\.xml$/u.test(part))) {
        keyedZip.file(name, (await keyedZip.file(name)!.async('string')).replace('Drop', 'New'));
      }
      const rekeyed = expectComplete(await pullCreationEdits({ source: keyed, base: keyedBase, edited: await keyedZip.generateAsync({ type: 'nodebuffer' }) }));
      expect(rekeyed).toBe('---\r\nfooter: New\nx-version: 3\nx-owner: Legal\r\n---\r\n\r\nBody.');
      await expectSettled(rekeyed);

      // A key declared twice is rewritten on the declaration that sets it, the last one, and keeps that line's ending.
      const shadowed = '---\r\nheader: Shadow\r\nheader: Active\n---\r\n\r\nBody.';
      expect(expectComplete(await pullEdits(shadowed, { header: ['Active', 'Final'] }))).toBe('---\r\nheader: Final\n---\r\n\r\nBody.');
    },
    180_000,
  );

  test.openspec('[SDX-MDOC-PULLEOL-07] untouched lines keep their endings however far apart the edits are')(
    'Scenario: untouched lines keep their endings however far apart the edits are',
    async () => {
      type Edit = { start: number; end: number; text: string };
      const applied = (text: string, edits: readonly Edit[]) => [...edits].sort((x, y) => y.start - x.start || y.end - x.end).reduce((out, edit) => out.slice(0, edit.start) + edit.text + out.slice(edit.end), text);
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
        const written = writeLineEndings(pulled, spliceLineEndings(original.text, original.endings, [edits]));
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

      // Random sources in CRLF, CR and LF under random splices, insertions sharing a start included: the written text
      // reads back as the pulled text, and every newline outside the splices keeps its ending. The oracle marks each
      // original newline with its own character, applies the splices to the marked text in applySplices' order, and
      // reads which original newline each surviving break is.
      let state = 1742;
      const random = (bound: number) => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return (((t ^ (t >>> 14)) >>> 0) % bound);
      };
      const pool = ['', 'a', 'b', '---', 'text', '\n', 'x\ny', '\n\n'];
      const seen = { spliced: 0, equalStart: 0, insertions: 0, texts: new Set<string>() };
      for (let round = 0; round < 500; round += 1) {
        const count = 1 + random(12);
        const raw = Array.from({ length: count }, (_, k) => ['', 'a', 'b', '---'][random(4)]! + (k < count - 1 || random(2) ? ['\r\n', '\r', '\n'][random(3)]! : '')).join('');
        const original = readLineEndings(raw);
        const length = original.text.length;
        const candidates = Array.from({ length: random(5) }, (): Edit => {
          const start = random(length + 1);
          return { start, end: random(3) === 0 ? start : Math.min(length, start + random(4)), text: pool[random(pool.length)]! };
        }).sort((x, y) => x.start - y.start || x.end - y.end);
        const edits: Edit[] = [];
        for (const edit of candidates) {
          const last = edits.at(-1);
          const sharesStart = last !== undefined && edit.start === last.start && (edit.start === edit.end || last.start === last.end);
          if (last === undefined || edit.start >= Math.max(...edits.map((kept) => kept.end)) || sharesStart) {
            if (sharesStart) seen.equalStart += 1;
            edits.push(edit);
          }
        }
        if (edits.length > 0) seen.spliced += 1;
        seen.insertions += edits.filter((edit) => edit.start === edit.end).length;
        for (const edit of edits) seen.texts.add(edit.text);
        const pulled = applied(original.text, edits);
        // One batch, or each splice its own batch in applySplices' order (later batches then use the same offsets).
        const ordered = [...edits].sort((x, y) => y.start - x.start || y.end - x.end);
        const endings = spliceLineEndings(original.text, original.endings, random(2) ? [edits] : ordered.map((edit) => [edit]));
        const written = writeLineEndings(pulled, endings);
        const where = JSON.stringify({ raw, edits });
        expect(readLineEndings(written).text, where).toBe(pulled);
        let marker = 0;
        const marked = applied(original.text.replace(/\n/gu, () => String.fromCharCode(0xe000 + marker++)), edits);
        let line = 0;
        for (const character of marked) {
          if (character === '\n') line += 1;
          else if (character.charCodeAt(0) >= 0xe000) {
            expect(endings[line], where).toBe(original.endings[character.charCodeAt(0) - 0xe000]);
            line += 1;
          }
        }
        expect(line, where).toBe(endings.length);
      }
      // The generator reaches what it is meant to.
      expect(seen.spliced).toBeGreaterThan(300);
      expect(seen.equalStart).toBeGreaterThan(20);
      expect(seen.insertions).toBeGreaterThan(100);
      expect(seen.texts.size).toBe(pool.length);
      // A line deleted by one batch and written again in its place by a later one takes the deleted line's ending.
      const crossed = readLineEndings('a\r\nb\nc\r\n');
      expect(writeLineEndings('a\nB\nc\n', spliceLineEndings(crossed.text, crossed.endings, [[{ start: 2, end: 4, text: '' }], [{ start: 2, end: 2, text: 'B\n' }]]))).toBe('a\r\nB\nc\r\n');

      // A region starting mid-line compares whole lines: the copied start of the line counts.
      const midline = readLineEndings('lead\r\nprefix tail\nlast\r\n');
      const at = midline.text.indexOf('tail');
      expect(writeLineEndings('lead\nprefix different\ntail\nlast\n', spliceLineEndings(midline.text, midline.endings, [[{ start: at, end: at + 'tail\n'.length, text: 'different\ntail\n' }]]))).toBe('lead\r\nprefix different\ntail\nlast\r\n');

      // The written side's line start is the line as written: an earlier splice on the same line changed it.
      const prefixed = readLineEndings('lead\r\nOLD tail\nNEW different\r\nlast\n');
      expect(writeLineEndings('lead\nNEW different\nend\nlast\n', spliceLineEndings(prefixed.text, prefixed.endings, [[{ start: 5, end: 8, text: 'NEW' }, { start: 9, end: 28, text: 'different\nend\n' }]]))).toBe('lead\r\nNEW different\r\nend\r\nlast\n');

      // A region past the alignment bound still anchors on the unchanged line of text that ends it.
      for (const count of [20, 2002]) {
        const old = Array.from({ length: count }, (_, k) => `old ${k}\r\n`).join('');
        const raw = `Kept first\r\n${old}Trailing anchor\nKept last\r\n`;
        const bounded = readLineEndings(raw);
        const written = Array.from({ length: count - 2 }, (_, k) => `new ${k}\n`).join('') + 'Trailing anchor\n';
        const start = 'Kept first\n'.length;
        const end = bounded.text.indexOf('Kept last');
        const pulled = bounded.text.slice(0, start) + written + bounded.text.slice(end);
        const out = writeLineEndings(pulled, spliceLineEndings(bounded.text, bounded.endings, [[{ start, end, text: written }]]));
        expect(out.startsWith('Kept first\r\nnew 0\r\n')).toBe(true);
        expect(out.endsWith('Trailing anchor\nKept last\r\n')).toBe(true);
        expect(readLineEndings(out).text).toBe(pulled);
      }

      // A paragraph or list item retyped from scratch (written as a deletion and an insertion) keeps its line's ending.
      for (const [source, before, after, expected] of [
        ['First paragraph.\r\n\r\nOld wording here.\n\r\nLast paragraph.\r\n', 'Old wording here.', 'Entirely fresh sentence.', 'First paragraph.\r\n\r\nEntirely fresh sentence.\n\r\nLast paragraph.\r\n'],
        ['Intro.\r\n\r\n1. Apple\n1. Banana\r\n\nBody.\r\n', 'Apple', 'Entirely fresh sentence.', 'Intro.\r\n\r\n1. Entirely fresh sentence.\n1. Banana\r\n\nBody.\r\n'],
      ] as const) {
        const retypeBase = await createDocumentFromMarkdoc(source);
        const retypeZip = await JSZip.loadAsync(retypeBase.docx);
        const retypeXml = await retypeZip.file('word/document.xml')!.async('string');
        expect(retypeXml).toContain(before);
        retypeZip.file('word/document.xml', retypeXml.replace(before, after));
        expect(expectComplete(await pullCreationEdits({ source, base: retypeBase, edited: await retypeZip.generateAsync({ type: 'nodebuffer' }) }))).toBe(expected);
      }

      // A paragraph retyped right before a section tag, which pull writes with a blank separator line, keeps its ending:
      // the separator takes the blank line's, alone and with the section's header rewritten too.
      const tagged = 'Intro.\r\n\r\nOld wording here.\n{% section header="Second" /%}\r\n\nLater.\r\n';
      for (const header of [undefined, 'Changed']) {
        const taggedBase = await createDocumentFromMarkdoc(tagged);
        const taggedZip = await JSZip.loadAsync(taggedBase.docx);
        taggedZip.file('word/document.xml', (await taggedZip.file('word/document.xml')!.async('string')).replace('Old wording here.', 'Entirely fresh sentence.'));
        if (header) {
          const parts = Object.keys(taggedZip.files).filter((part) => /^word\/header\d*\.xml$/u.test(part));
          let edited = 0;
          for (const part of parts) {
            const partXml = await taggedZip.file(part)!.async('string');
            if (partXml.includes('Second')) {
              taggedZip.file(part, partXml.replace('Second', header));
              edited += 1;
            }
          }
          expect(edited).toBe(1);
        }
        const retagged = expectComplete(await pullCreationEdits({ source: tagged, base: taggedBase, edited: await taggedZip.generateAsync({ type: 'nodebuffer' }) }));
        expect(retagged).toBe(`Intro.\r\n\r\n\r\nEntirely fresh sentence.\n\n{% section header="${header ?? 'Second'}" /%}\r\n\nLater.\r\n`);
      }

      // Two adjacent paragraphs retyped before the tag keep their own endings, the blank line between them included.
      const pair = 'Intro.\r\n\r\nOld wording here.\n\r\nFollowing paragraph.\r\n{% section header="Second" /%}\r\n\nLater.\r\n';
      const pairBase = await createDocumentFromMarkdoc(pair);
      const pairZip = await JSZip.loadAsync(pairBase.docx);
      pairZip.file('word/document.xml', (await pairZip.file('word/document.xml')!.async('string')).replace('Old wording here.', 'Entirely fresh sentence.').replace('Following paragraph.', 'Another brand new line.'));
      const repaired = expectComplete(await pullCreationEdits({ source: pair, base: pairBase, edited: await pairZip.generateAsync({ type: 'nodebuffer' }) }));
      // Blank lines take the removed blank lines' endings in order: the separator written first takes the CRLF.
      expect(repaired).toBe('Intro.\r\n\r\n\r\nEntirely fresh sentence.\n\nAnother brand new line.\r\n\r\n{% section header="Second" /%}\r\n\nLater.\r\n');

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

import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { describe, expect } from 'vitest';
import { OOXML, parseXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { defaultPdfRenderTools, type PdfRenderTools } from '../pdf/tools.js';
import { runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc, tableOfContentsCheck } from './create.js';
import { comparePdfWords, projectSourceText } from './oracle.js';
import { pullCreationEdits } from './pull.js';
import { readCreatedDocx } from './readback.js';
import { TOC_PAGE_NUMBERS_WARNING, TOC_PAGE_ROUNDS, measuredTableOfContentsPages, samePages, tableOfContentsPagesCheck } from './toc-page-numbers.js';

const TEST_FEATURE = 'add-created-toc-page-numbers';
const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Issue 1781 page numbers in a created table of contents',
  severity: 'critical',
});

const W = OOXML.W_NS;

/** Three short articles with legal numbering: small enough to fake a render of. */
const SHORT = [
  '---',
  'heading-numbers: legal',
  '---',
  '',
  '# T',
  '',
  '{% toc page-numbers=true /%}',
  '',
  '## Alpha',
  '',
  'Body one.',
  '',
  '## Beta',
  '',
  'Also the {% tc level=2 %}Fee Schedule{% /tc %} applies.',
  '',
].join('\n');

const LONG_PARAGRAPH = 'The Provider shall perform the Services described in this Agreement with due care and skill, in accordance with good industry practice and all applicable laws, and shall keep the Customer informed of progress at reasonable intervals. '.repeat(3).trim();

/** A roman front-matter contents page, then a body restarting at 1 over several pages, with a {% tc %} in body text. */
const AGREEMENT = [
  '---',
  'heading-numbers: legal',
  'page-numbers: true',
  'page-number-format: lower-roman',
  '---',
  '',
  '# SERVICES AGREEMENT',
  '',
  '{% center %}TABLE OF CONTENTS{% /center %}',
  '',
  '{% toc page-numbers=true /%}',
  '',
  '{% section page-numbers=true page-number-start=1 /%}',
  '',
  ...[1, 2, 3].flatMap((article) => [
    `## Article Heading ${article}`,
    '',
    ...[1, 2, 3].flatMap((section) => [`### Section Heading ${article}.${section}`, '', LONG_PARAGRAPH, '', LONG_PARAGRAPH, '']),
  ]),
  'Also see the {% tc level=2 %}Schedule of Fees{% /tc %} attached.',
  '',
].join('\n');

async function documentXml(docx: Buffer): Promise<Document> {
  return parseXml(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'));
}

/** Rewrite word/document.xml of a DOCX. */
async function rewrite(docx: Buffer, change: (xml: string) => string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  zip.file('word/document.xml', change(await zip.file('word/document.xml')!.async('string')));
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** The cached result of each PAGEREF field in a DOCX, in order. */
async function cachedPages(docx: Buffer): Promise<string[]> {
  return ((await readCreatedDocx(docx)).tableOfContents?.entries ?? []).map((entry) => entry.pageReference?.result ?? '?');
}

/**
 * A fake LibreOffice and pdftotext for {@link SHORT}: the contents page shows the page numbers the rendered DOCX
 * caches, and `placeBeta` decides the page Beta's article starts on from Beta's cached number.
 */
function fakeRenderer(placeBeta: (cached: string) => number, renders: string[][] = []): PdfRenderTools {
  let pages: string[] = [];
  return {
    resolve: (name) => `/fake/${name}`,
    async run(command, args) {
      if (command.endsWith('soffice')) {
        const input = args.at(-1)!;
        const cached = await cachedPages(await readFile(input));
        renders.push(cached);
        const beta = placeBeta(cached[1] ?? '');
        pages = [`T\nARTICLE I Alpha.....${cached[0]}\nARTICLE II Beta.....${cached[1]}\nFee Schedule.....${cached[2]}\n`, 'ARTICLE I Alpha\nBody one.\n'];
        while (pages.length < beta - 1) pages.push('\n');
        pages.push('ARTICLE II Beta\nAlso the Fee Schedule applies.\n');
        const outdir = args[args.indexOf('--outdir') + 1]!;
        await mkdir(outdir, { recursive: true });
        await writeFile(path.join(outdir, 'input.pdf'), '%PDF-fake');
        return { code: 0, stdout: '', stderr: '' };
      }
      return { code: 0, stdout: `${pages.join('\f')}\f`, stderr: '' };
    },
  };
}

async function scratch(prefix: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

describe('Traceability: page numbers in a created table of contents', () => {
  test.openspec('[SDX-MDOC-TOCPAGE-01] a page-numbered toc writes dot-leader entries whose PAGEREF fields name each heading\'s bookmark')(
    'Scenario: a page-numbered toc writes dot-leader entries whose PAGEREF fields name each heading\'s bookmark',
    async () => {
      const created = await createDocumentFromMarkdoc(SHORT, { tableOfContentsPages: ['2', '3', '3'] });
      expect(created.certificate.passed).toBe(true);
      expect(created.certificate.tableOfContentsPages).toEqual(['2', '3', '3']);
      expect(created.certificate.checks.tableOfContents).toMatchObject({ passed: true, entries: 3, pageNumbers: 'measured', negativeControlDetected: true });
      const toc = created.readback.tableOfContents!;
      expect(toc.instruction).toBe(' TOC \\f \\l "1-3" ');
      expect(toc.entries).toEqual([
        { text: 'ARTICLE I Alpha\t2', style: 'TOC1', pageReference: { bookmark: '_Toc000000001', result: '2' } },
        { text: 'ARTICLE II Beta\t3', style: 'TOC1', pageReference: { bookmark: '_Toc000000002', result: '3' } },
        { text: 'Fee Schedule\t3', style: 'TOC2', pageReference: { bookmark: '_Toc000000003', result: '3' } },
      ]);
      expect(toc.tcEntries.map((entry) => entry.bookmark)).toEqual(['_Toc000000001', '_Toc000000002', '_Toc000000003']);
      // The round trip expects the page numbers too: the source oracle reads them from the build's own list.
      expect(created.certificate.checks.roundTrip.passed).toBe(true);
      // Every toc n style has a right tab with a dot leader at the right margin (8.5in less two 1in margins).
      const styles = parseXml(await (await JSZip.loadAsync(created.docx)).file('word/styles.xml')!.async('string'));
      const tabsOf = (styleId: string) => Array.from(styles.getElementsByTagNameNS(W, 'style')).find((style) => style.getAttributeNS(W, 'styleId') === styleId)!
        .getElementsByTagNameNS(W, 'tab');
      for (const level of [1, 2, 3]) {
        expect(Array.from(tabsOf(`TOC${level}`)).map((tab) => ['val', 'leader', 'pos'].map((name) => tab.getAttributeNS(W, name)))).toEqual([['right', 'dot', '9360']]);
      }
      // The bookmark sits on the paragraph holding the TC entry and encloses it from its start.
      const body = Array.from((await documentXml(created.docx)).getElementsByTagNameNS(W, 'p'));
      const holder = body.find((paragraph) => paragraph.textContent?.startsWith('Also the'))!;
      expect(Array.from(holder.getElementsByTagNameNS(W, '*')).find((node) => node.localName !== 'pPr' && node.parentNode === holder)?.getAttributeNS(W, 'name')).toBe('_Toc000000003');
      // The source oracle knows which body paragraph holds each entry.
      const projection = projectSourceText(SHORT, { tableOfContentsPages: ['2', '3', '3'] });
      expect(projection.tableOfContentsPageNumbers?.holders.map((index) => projection.body[index]!.text)).toEqual(['Alpha', 'Beta', 'Also the Fee Schedule applies.']);
      expect(projection.body.filter((entry) => entry.tableOfContents).map((entry) => entry.text)).toEqual(['ARTICLE I Alpha\t2', 'ARTICLE II Beta\t3', 'Fee Schedule\t3']);
      // A stale cached page, or a PAGEREF to another entry's bookmark, fails the table-of-contents check.
      const stale = await rewrite(created.docx, (xml) => xml.replace('<w:t xml:space="preserve">2</w:t>', '<w:t xml:space="preserve">9</w:t>'));
      expect(tableOfContentsCheck(await readCreatedDocx(stale), { pageNumbers: true, pages: ['2', '3', '3'] })).toMatchObject({ passed: false });
      const crossed = await rewrite(created.docx, (xml) => xml.replace(' PAGEREF _Toc000000002 \\h ', ' PAGEREF _Toc000000001 \\h '));
      expect(tableOfContentsCheck(await readCreatedDocx(crossed), { pageNumbers: true, pages: ['2', '3', '3'] })?.detail).toContain('entry 2');
      // The same DOCX checked as an unnumbered table fails on its instruction.
      expect(tableOfContentsCheck(created.readback)).toMatchObject({ passed: false });
      // Without page-numbers the table is unchanged: `\n`, no tab, no bookmark.
      const plain = await createDocumentFromMarkdoc(SHORT.replace(' page-numbers=true', ''));
      expect(plain.readback.tableOfContents?.instruction).toBe(' TOC \\f \\l "1-3" \\n ');
      expect(plain.readback.tableOfContents?.entries.map((entry) => entry.text)).toEqual(['ARTICLE I Alpha', 'ARTICLE II Beta', 'Fee Schedule']);
      expect(plain.certificate.tableOfContentsPages).toBeUndefined();
      // A contents entry kept with a signer right after the table: the keep is set aside, its tab count with it.
      const signed = await createDocumentFromMarkdoc('# T\n\n{% toc page-numbers=true /%}\n\n{% signer name="Jane Roe" /%}\n\nSee {% tc level=2 %}Index phrase{% /tc %} here.\n', { tableOfContentsPages: ['1'] });
      expect(signed.certificate.passed).toBe(true);
      // The wrong number of page numbers, or a malformed attribute, is refused.
      await expect(createDocumentFromMarkdoc(SHORT, { tableOfContentsPages: ['2'] })).rejects.toThrow(/3 entries but 1 page numbers/u);
      await expect(createDocumentFromMarkdoc(SHORT.replace('page-numbers=true', 'page-numbers="yes"'))).rejects.toMatchObject({ code: 'INVALID_TOC' });
    },
  );

  test.openspec('[SDX-MDOC-TOCPAGE-02] without a PDF render the page numbers are left empty and the build warns')(
    'Scenario: without a PDF render the page numbers are left empty and the build warns',
    async () => {
      const dir = await scratch('sdx-toc-pages-nopdf-');
      try {
        const file = path.join(dir, 'short.mdoc');
        await writeFile(file, SHORT);
        const result = await runCreateCommand([file, path.join(dir, 'out')]);
        expect(result.pdf).toEqual({ status: 'skipped' });
        expect(result.warnings).toEqual([expect.objectContaining({ code: TOC_PAGE_NUMBERS_WARNING, line: 7 })]);
        expect(result.warnings[0]!.message).toContain('--require-pdf');
        expect(result.created.certificate.tableOfContentsPages).toBeNull();
        expect(result.created.certificate.checks.tableOfContents).toMatchObject({ passed: true, pageNumbers: 'empty' });
        expect(await cachedPages(result.created.docx)).toEqual(['', '', '']);
        // Nothing asks Word to update fields on open: no dirty field, no w:updateFields.
        const zip = await JSZip.loadAsync(result.created.docx);
        expect(await zip.file('word/document.xml')!.async('string')).not.toContain('w:dirty');
        expect(await zip.file('word/settings.xml')!.async('string')).not.toContain('updateFields');
        // Missing PDF tools without --require-pdf build too, with the same warning; with --require-pdf they fail.
        const missing: PdfRenderTools = { resolve: () => null, run: async () => ({ code: 1, stdout: '', stderr: '' }) };
        const unrendered = await runCreateCommand([file, path.join(dir, 'out2'), '--pdf'], { renderTools: missing });
        expect(unrendered.warnings[0]).toMatchObject({ code: TOC_PAGE_NUMBERS_WARNING });
        expect(unrendered.warnings[0]!.message).toContain('missing tools');
        await expect(runCreateCommand([file, path.join(dir, 'out3'), '--require-pdf'], { renderTools: missing })).rejects.toMatchObject({ code: 'CREATION_PDF_FAILED' });
        // A render that runs once and then not again (the tools gone): the first build, with no numbers, is published, with the warning.
        let sofficeLookups = 0;
        const vanishing = fakeRenderer(() => 3);
        const flaky: PdfRenderTools = { resolve: (name) => ((name === 'soffice' ? (sofficeLookups += 1) : sofficeLookups) > 1 ? null : vanishing.resolve(name)), run: vanishing.run };
        const halfway = await runCreateCommand([file, path.join(dir, 'out5'), '--pdf'], { renderTools: flaky });
        expect(sofficeLookups).toBe(2);
        expect(halfway.pdf).toMatchObject({ status: 'not_run' });
        expect(await cachedPages(halfway.created.docx)).toEqual(['', '', '']);
        expect(await cachedPages(await readFile(halfway.outputs.docx))).toEqual(['', '', '']);
        expect(halfway.created.certificate.tableOfContentsPages).toBeNull();
        expect(halfway.warnings).toEqual([expect.objectContaining({ code: TOC_PAGE_NUMBERS_WARNING })]);
        // A source without page-numbers=true never warns.
        const plainFile = path.join(dir, 'plain.mdoc');
        await writeFile(plainFile, SHORT.replace(' page-numbers=true', ''));
        expect((await runCreateCommand([plainFile, path.join(dir, 'out4'), '--no-pdf'])).warnings).toEqual([]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  test.openspec('[SDX-MDOC-TOCPAGE-03] the cached page numbers come from the render and must match where each heading is printed')(
    'Scenario: the cached page numbers come from the render and must match where each heading is printed',
    async () => {
      const dir = await scratch('sdx-toc-pages-rounds-');
      try {
        const file = path.join(dir, 'short.mdoc');
        await writeFile(file, SHORT);
        // A stable layout: the first render (no numbers cached) gives the numbers, the second confirms them.
        const renders: string[][] = [];
        const stable = await runCreateCommand([file, path.join(dir, 'out'), '--require-pdf'], { renderTools: fakeRenderer(() => 3, renders) });
        expect(renders).toEqual([['', '', ''], ['2', '3', '3']]);
        expect(await cachedPages(stable.created.docx)).toEqual(['2', '3', '3']);
        expect(stable.created.certificate.tableOfContentsPages).toEqual(['2', '3', '3']);
        expect(stable.pdf).toMatchObject({ status: 'passed', words: { passed: true }, tableOfContentsPages: { passed: true, rounds: 2, negativeControlDetected: true } });
        expect(stable.summary).toContain('contents page numbers ok (3 entries on the pages their headings are printed on, 2 renders)');
        // The published DOCX is the last one rendered.
        expect(await cachedPages(await readFile(stable.outputs.docx))).toEqual(['2', '3', '3']);
        expect(JSON.parse(await readFile(stable.outputs.certificate, 'utf8'))).toMatchObject({ tableOfContentsPages: ['2', '3', '3'] });
        // A cached number that moves its own heading: the next build moves it back. After the last round the build fails.
        const moving: string[][] = [];
        const error = await runCreateCommand([file, path.join(dir, 'moving'), '--require-pdf'], { renderTools: fakeRenderer((cached) => (cached === '3' ? 4 : 3), moving) })
          .then(() => undefined, (caught: Error & { code?: string; cause?: { code?: string } }) => caught);
        expect(moving.length).toBe(TOC_PAGE_ROUNDS);
        expect(error).toMatchObject({ code: 'CREATION_PDF_TOC_PAGES_MISMATCH' });
        expect(error?.message).toContain('the page numbers kept moving');
        expect(error?.message).toContain('cached page "4", but the heading is printed on page 3');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
      // The check itself: a cached number off by one, or a heading the alignment cannot place, fails.
      const projection = projectSourceText(SHORT, { tableOfContentsPages: ['2', '3', '3'] });
      const pages = ['T\nARTICLE I Alpha.....2\nARTICLE II Beta.....3\nFee Schedule.....3\n', 'ARTICLE I Alpha\nBody one.\n', 'ARTICLE II Beta\nAlso the Fee Schedule applies.\n'];
      const words = comparePdfWords(projection, pages, undefined, { locate: projection.tableOfContentsPageNumbers!.holders });
      expect(words.passed).toBe(true);
      expect(words.located).toEqual([{ entry: 4, page: 2, printed: '2' }, { entry: 6, page: 3, printed: '3' }, { entry: 7, page: 3, printed: '3' }]);
      expect(measuredTableOfContentsPages(words)).toEqual(['2', '3', '3']);
      expect(tableOfContentsPagesCheck(projection, words, ['2', '3', '3'], 2)).toMatchObject({ passed: true });
      expect(tableOfContentsPagesCheck(projection, words, ['2', '4', '3'], 2).detail).toContain('entry 2 ("ARTICLE II Beta"): cached page "4", but the heading is printed on page 3');
      const lost = comparePdfWords(projection, pages.slice(0, 2), undefined, { locate: projection.tableOfContentsPageNumbers!.holders });
      expect(measuredTableOfContentsPages(lost)).toBeNull();
      expect(tableOfContentsPagesCheck(projection, lost, ['2', '3', '3'], 1).detail).toContain('was not found in the PDF');
      // One unnumbered heading: its entry's leader is glued to the word its heading repeats, with or without a number.
      const single = '# T\n\n{% toc page-numbers=true /%}\n\n## Alpha\n\nBody one.\n';
      const unmeasured = projectSourceText(single);
      const glued = comparePdfWords(unmeasured, ['T\nAlpha.............................\nAlpha\nBody one.\n'], undefined, { locate: unmeasured.tableOfContentsPageNumbers!.holders });
      expect(glued.passed).toBe(true);
      expect(glued.located).toEqual([{ entry: 2, page: 1, printed: '1' }]);
      const measuredSingle = projectSourceText(single, { tableOfContentsPages: ['1'] });
      expect(comparePdfWords(measuredSingle, ['T\nAlpha.......................1\nAlpha\nBody one.\n']).passed).toBe(true);
      // A block of such words: two one-word headings, or one heading that repeats its word.
      for (const [headings, entries, body] of [
        ['## Alpha\n\n## Beta\n', 'Alpha..........\nBeta..........', 'Alpha\nBeta'],
        ['## Alpha Alpha\n', 'Alpha Alpha..........', 'Alpha Alpha'],
      ] as const) {
        const block = projectSourceText(`# T\n\n{% toc page-numbers=true /%}\n\n${headings}`);
        expect(comparePdfWords(block, [`T\n${entries}\n${body}\n`]).passed, headings).toBe(true);
        expect(comparePdfWords(block, [`T\n${entries}\n${body.replace(/\n?Beta$|Alpha$/u, '')}\n`]).passed, headings).toBe(false);
      }
      // Headings spelled alike, and one spelled like its page number, with the page numbers cached.
      for (const [headings, pages, entries, body] of [
        ['## Alpha\n\n## Alpha\n', ['1', '1'], 'Alpha..........1\nAlpha..........1', 'Alpha\nAlpha'],
        ['## Alpha Alpha\n\n## Alpha\n', ['1', '1'], 'Alpha Alpha..........1\nAlpha..........1', 'Alpha Alpha\nAlpha'],
        ['## 1\n', ['1'], '1..........1', '1'],
      ] as const) {
        const alike = projectSourceText(`# T\n\n{% toc page-numbers=true /%}\n\n${headings}`, { tableOfContentsPages: [...pages] });
        expect(comparePdfWords(alike, [`T\n${entries}\n${body}\n`]).passed, headings).toBe(true);
        expect(comparePdfWords(alike, [`T\n${entries.replace(/1$/u, '2')}\n${body}\n`]).passed, headings).toBe(false);
        expect(comparePdfWords(alike, [`T\n${entries}\n${body.replace(/\n?[^\n]+$/u, '')}\n`]).passed, headings).toBe(false);
      }
      // pdftotext may print a page number glued to its leader or apart from it, entry by entry.
      const mixed = projectSourceText('# T\n\n{% toc page-numbers=true /%}\n\n## 1\n\n### Alpha\n\n## 1\n\n### Alpha 1\n', { tableOfContentsPages: ['1', '1', '1', '1'] });
      for (const entries of ['1..........1\nAlpha.......... 1\n1.......... 1\nAlpha 1..........1', '1 ..........1\nAlpha..........\n1\n1..........1\nAlpha 1 .......... 1']) {
        expect(comparePdfWords(mixed, [`T\n${entries}\n1\nAlpha\n1\nAlpha 1\n`]).passed, entries).toBe(true);
        expect(comparePdfWords(mixed, [`T\n${entries}\n1\nAlpha\n1\nAlpha\n`]).passed, entries).toBe(false);
      }
      // Headings holding the leader's own character ("1.1", "Alpha."), beside headings that differ from them only by it.
      const dotted = projectSourceText('# T\n\n{% toc page-numbers=true /%}\n\n## Alpha\n\n### Alpha Alpha\n\n## 1 1.1\n\n### Alpha.\n\nAlpha. body.\n', { tableOfContentsPages: ['1', '1', '1', '1'] });
      const dottedBody = 'Alpha\nAlpha Alpha\n1 1.1\nAlpha.\nAlpha. body.';
      expect(comparePdfWords(dotted, [`T\nAlpha..........1\nAlpha Alpha.........1\n1 1.1.........1\nAlpha.......1\n${dottedBody}\n`]).passed).toBe(true);
      expect(comparePdfWords(dotted, [`T\nAlpha.........\nAlpha Alpha.........1\n1 1.1.........1\nAlpha.......1\n${dottedBody}\n`]).passed).toBe(false);
      expect(comparePdfWords(dotted, [`T\nAlpha..........1\nAlpha Alpha.........1\n1 1.........1\nAlpha.......1\n${dottedBody}\n`]).passed).toBe(false);
      // Entries made only of the leader's character ("## ...") read the same as a leader: the check fails closed, so a
      // dropped heading is never read as a leader not drawn.
      const dots = projectSourceText('# T\n\n{% toc page-numbers=true /%}\n\n## ...\n\n## ...\n\nTail end.\n');
      expect(comparePdfWords(dots, ['T\n......\n... ...\n...\nTail end.\n']).passed).toBe(false);
      // A long leader costs no more than a short one to read.
      const started = Date.now();
      expect(comparePdfWords(measuredSingle, [`T\nAlpha${'.'.repeat(2000)}2\nAlpha\nBody one.\n`]).passed).toBe(false);
      expect(Date.now() - started).toBeLessThan(1000);
      // A leader is still accepted only at a TAB of the source: glued to a body word, it is extra text.
      expect(comparePdfWords(measuredSingle, ['T\nAlpha.......................1\nAlpha\nBody.....one.\n']).passed).toBe(false);
      expect(comparePdfWords(measuredSingle, ['T\nAlpha.......................1\nAlpha.....\nBody one.\n']).passed).toBe(false);
      expect(samePages(['1'], ['1'])).toBe(true);
      expect(samePages(['1'], null)).toBe(false);
      // Roman front matter and a body restarting at 1: each page is numbered as its section numbers it.
      const romanSource = '---\nheading-numbers: legal\npage-numbers: true\npage-number-format: lower-roman\n---\n\n# T\n\n{% toc page-numbers=true /%}\n\n{% section page-numbers=true page-number-start=1 /%}\n\n## Alpha\n\nBody one.\n';
      const roman = projectSourceText(romanSource, { reader: 'libreoffice', tableOfContentsPages: ['1'] });
      const romanWords = comparePdfWords(roman, ['i\nT\nARTICLE I Alpha.....1\n', '1\nARTICLE I Alpha\nBody one.\n'], undefined, { locate: roman.tableOfContentsPageNumbers!.holders });
      expect(romanWords.passed).toBe(true);
      expect(romanWords.located).toEqual([{ entry: 2, page: 2, printed: '1' }]);
      // The same layout with the front matter's own number cached is caught.
      expect(tableOfContentsPagesCheck(roman, romanWords, ['ii'], 2).passed).toBe(false);
    },
  );

  test.openspec('[SDX-MDOC-TOCPAGE-04] pull keeps a page-numbered toc and reads a changed page number as no edit')(
    'Scenario: pull keeps a page-numbered toc and reads a changed page number as no edit',
    async () => {
      const base = await createDocumentFromMarkdoc(SHORT, { tableOfContentsPages: ['2', '3', '3'] });
      // Word updated the page numbers (2, 4, 4) and the author edited a body paragraph.
      const edited = await rewrite(base.docx, (xml) => xml
        .replace('<w:t xml:space="preserve">Body one.</w:t>', '<w:t xml:space="preserve">Body one, edited.</w:t>')
        .replace(/(PAGEREF _Toc000000002 \\h <\/w:instrText><\/w:r><w:r><w:fldChar w:fldCharType="separate"\/><\/w:r><w:r><w:t xml:space="preserve">)3/u, '$14')
        .replace(/(PAGEREF _Toc000000003 \\h <\/w:instrText><\/w:r><w:r><w:fldChar w:fldCharType="separate"\/><\/w:r><w:r><w:t xml:space="preserve">)3/u, '$14'));
      expect(await cachedPages(edited)).toEqual(['2', '4', '4']);
      const result = await pullCreationEdits({ source: SHORT, base, edited });
      expect(result.diagnostics).toEqual([]);
      expect(result.changes).toHaveLength(1);
      expect(result.changes[0]).toMatchObject({ applied: true });
      expect(result.pulledSource).toContain('{% toc page-numbers=true /%}');
      expect(result.pulledSource).toContain('Body one, edited.');
      // Page numbers alone are no edit.
      const renumbered = await rewrite(base.docx, (xml) => xml.replace(/(PAGEREF _Toc000000001 \\h <\/w:instrText><\/w:r><w:r><w:fldChar w:fldCharType="separate"\/><\/w:r><w:r><w:t xml:space="preserve">)2/u, '$17'));
      const unchanged = await pullCreationEdits({ source: SHORT, base, edited: renumbered });
      expect(unchanged).toMatchObject({ changes: [], diagnostics: [], complete: true });
    },
  );
});

const realTools = defaultPdfRenderTools();
const describeWithLibreOffice = realTools.resolve('soffice') && realTools.resolve('pdftotext') ? describe : describe.skip;

describeWithLibreOffice('Traceability: page numbers in a created table of contents in a real LibreOffice PDF', () => {
  test.openspec('[SDX-MDOC-TOCPAGE-03] the cached page numbers come from the render and must match where each heading is printed')(
    'Scenario: a real LibreOffice PDF prints each heading on the page its contents entry caches, roman front matter and a restart included',
    async () => {
      const dir = await scratch('sdx-toc-pages-real-');
      try {
        const file = path.join(dir, 'agreement.mdoc');
        await writeFile(file, AGREEMENT);
        const result = await runCreateCommand([file, path.join(dir, 'out'), '--require-pdf']);
        expect(result.pdf).toMatchObject({ status: 'passed', words: { passed: true }, tableOfContentsPages: { passed: true } });
        const cached = await cachedPages(result.created.docx);
        expect(cached.length).toBe(13);
        // Independently of create's own check: each heading's page number, read off the page it is printed on.
        const pdftotext = realTools.resolve('pdftotext')!;
        const pages = execFileSync(pdftotext, ['-raw', path.join(dir, 'out', 'agreement.pdf'), '-'], { encoding: 'utf8' }).split('\f').filter((page) => page.trim());
        const headings = [1, 2, 3].flatMap((article) => [`ARTICLE ${['I', 'II', 'III'][article - 1]} Article Heading ${article}`, ...[1, 2, 3].map((section) => `Section ${article}.0${section} Section Heading ${article}.${section}`)]);
        const printedOn = (text: string) => {
          // Skip the contents page (the first): it lists every heading.
          const index = pages.findIndex((page, at) => at > 0 && page.split('\n').some((line) => line.trim() === text));
          return index === -1 ? null : pages[index]!.split('\n').find((line) => /^\d+$/u.test(line.trim()))?.trim() ?? null;
        };
        expect(headings.map(printedOn)).toEqual(cached.slice(0, 12));
        const fees = pages.findIndex((page, at) => at > 0 && page.includes('Schedule of Fees'));
        expect(pages[fees]!.split('\n').find((line) => /^\d+$/u.test(line.trim()))?.trim()).toBe(cached[12]);
        // The contents page shows each cached number after a dot leader.
        expect(pages[0]).toMatch(new RegExp(`Section 1\\.01 Section Heading 1\\.1\\.{3,}${cached[1]}`, 'u'));
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );

  test.openspec('[SDX-MDOC-TOCPAGE-03] the cached page numbers come from the render and must match where each heading is printed')(
    'Scenario: a real LibreOffice PDF of one unnumbered heading, whose entry repeats the heading word, passes the PDF word check',
    async () => {
      const dir = await scratch('sdx-toc-pages-single-');
      try {
        const file = path.join(dir, 'single.mdoc');
        for (const [headings, pages] of [['## Alpha\n\nBody one.\n', ['1']], ['## Alpha\n\n## Beta\n', ['1', '1']], ['## Alpha Alpha\n', ['1']], ['## Alpha\n\n## Alpha\n', ['1', '1']], ['## Alpha Alpha\n\n## Alpha\n', ['1', '1']], ['## 1\n\n### Alpha\n\n## 1\n\n### Alpha 1\n', ['1', '1', '1', '1']], ['## Alpha\n\n### Alpha Alpha\n\n## 1 1.1\n\n### Alpha.\n', ['1', '1', '1', '1']]] as const) {
          await writeFile(file, `# T\n\n{% toc page-numbers=true /%}\n\n${headings}`);
          const result = await runCreateCommand([file, path.join(dir, 'out'), '--require-pdf', '--replace']);
          expect(result.pdf, headings).toMatchObject({ status: 'passed', words: { passed: true }, tableOfContentsPages: { passed: true } });
          expect(await cachedPages(result.created.docx)).toEqual(pages);
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );
});

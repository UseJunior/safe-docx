import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { defaultPdfRenderTools, type PdfRenderTools } from '../pdf/tools.js';
import { parseCreateCliArgs, runCreateCommand } from './cli-create.js';
import { comparePdfWords, projectSourceText } from './oracle.js';
import { LISTED_PDF_WORD_MISMATCHES, PDF_WORDS_WARNING, pdfWordMismatches, pdfWordsWarning } from './pdf-words-warn.js';
import { readCreatedDocx } from './readback.js';
import { TOC_PAGE_ROUNDS } from './toc-page-numbers.js';

const TEST_FEATURE = 'add-created-pdf-words-warn';
const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Issue 1788 a PDF word mismatch reported as a warning',
  severity: 'critical',
});

/** Two legal articles and a page-numbered table of contents: small enough to fake a render of. */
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

/** The cached result of each PAGEREF field in a DOCX, in order. */
async function cachedPages(docx: Buffer): Promise<string[]> {
  return ((await readCreatedDocx(docx)).tableOfContents?.entries ?? []).map((entry) => entry.pageReference?.result ?? '?');
}

/**
 * A fake LibreOffice and pdftotext for {@link SHORT}: the contents page shows the page numbers the rendered DOCX
 * caches, Beta's article starts on the page `placeBeta` gives for Beta's cached number, and `alter` changes the text
 * layer (a word LibreOffice dropped or added).
 */
function fakeRenderer(options: { placeBeta?: (cached: string) => number; alter?: (pages: string[]) => string[]; renders?: string[][] } = {}): PdfRenderTools {
  const { placeBeta = () => 3, alter = (pages) => pages, renders = [] } = options;
  let pages: string[] = [];
  return {
    resolve: (name) => `/fake/${name}`,
    async run(command, args) {
      if (command.endsWith('soffice')) {
        const cached = await cachedPages(await readFile(args.at(-1)!));
        renders.push(cached);
        const beta = placeBeta(cached[1] ?? '');
        pages = [`T\nARTICLE I Alpha.....${cached[0]}\nARTICLE II Beta.....${cached[1]}\nFee Schedule.....${cached[2]}\n`, 'ARTICLE I Alpha\nBody one.\n'];
        while (pages.length < beta - 1) pages.push('\n');
        pages.push('ARTICLE II Beta\nAlso the Fee Schedule applies.\n');
        pages = alter(pages);
        const outdir = args[args.indexOf('--outdir') + 1]!;
        await mkdir(outdir, { recursive: true });
        await writeFile(path.join(outdir, 'input.pdf'), '%PDF-fake');
        return { code: 0, stdout: '', stderr: '' };
      }
      return { code: 0, stdout: `${pages.join('\f')}\f`, stderr: '' };
    },
  };
}

/** Page 2 of {@link SHORT} with an extra word, as if LibreOffice had added one. */
const extraWord = (pages: string[]) => pages.map((page) => page.replace('Body one.\n', 'Body one.\nstray\n'));

async function scratch(prefix: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

type Failure = Error & { code?: string; reportPath?: string | null };
const failureOf = (run: Promise<unknown>): Promise<Failure | undefined> => run.then(() => undefined, (caught: Failure) => caught);

describe('Traceability: a PDF word mismatch reported as a warning', () => {
  test.openspec('[SDX-MDOC-PDFWORDS-01] by default a PDF word mismatch refuses the build and --pdf-words warn publishes it as a listed warning')(
    'Scenario: by default a PDF word mismatch refuses the build and --pdf-words warn publishes it as a listed warning',
    async () => {
      const dir = await scratch('sdx-pdf-words-warn-');
      try {
        const file = path.join(dir, 'short.mdoc');
        await writeFile(file, SHORT);
        // Default, and --pdf-words fail: the mismatch refuses, publishes nothing and leaves the failure report.
        for (const flags of [[], ['--pdf-words', 'fail']]) {
          const out = path.join(dir, `refused${flags.length}`);
          const refused = await failureOf(runCreateCommand([file, out, '--require-pdf', ...flags], { renderTools: fakeRenderer({ alter: extraWord }) }));
          expect(refused, flags.join(' ')).toMatchObject({ code: 'CREATION_PDF_WORDS_MISMATCH', reportPath: path.join(await realOut(out), 'short.failed-verification.json') });
          expect(await readdir(out)).toEqual(['short.failed-verification.json']);
        }

        // --pdf-words warn: the build is published, the contents page numbers are measured and cached, and the
        // mismatch is listed in the warning, the summary and the certificate.
        const renders: string[][] = [];
        const out = path.join(dir, 'warned');
        const warned = await runCreateCommand([file, out, '--require-pdf', '--pdf-words', 'warn'], { renderTools: fakeRenderer({ alter: extraWord, renders }) });
        expect(renders).toEqual([['', '', ''], ['2', '3', '3']]);
        expect(await cachedPages(await readFile(warned.outputs.docx))).toEqual(['2', '3', '3']);
        expect((await readdir(out)).sort()).toEqual(['short.docx', 'short.pdf', 'short.txt', 'short.verification.json']);
        expect(warned.pdf).toMatchObject({ status: 'passed', words: { passed: false, unexplainedExtra: [{ words: 'stray' }] }, tableOfContentsPages: { passed: true, rounds: 2 } });
        expect(warned.warnings).toEqual([expect.objectContaining({ code: PDF_WORDS_WARNING })]);
        const [warning] = warned.warnings;
        expect(warning!.message).toContain('published unverified (--pdf-words warn)');
        expect(warning!.message).toContain('1 unexplained extra span(s)');
        expect(warning!.message).toContain('(1) extra in the PDF: "stray" after "I Alpha Body one."');
        expect(warned.summary).toContain('WARNING PDF_WORDS_MISMATCH: pdf words NOT verified (--pdf-words warn; 1 mismatch listed');
        expect(warned.summary).not.toContain('pdf words ok');
        expect(warned.summary).toContain('contents page numbers ok (3 entries');
        const certificate = JSON.parse(await readFile(warned.outputs.certificate, 'utf8'));
        expect(certificate).toMatchObject({ pdfWordsVerified: false, warnings: [{ code: PDF_WORDS_WARNING }], tableOfContentsPages: ['2', '3', '3'] });
        expect(certificate.pdf.wordCheck).toMatchObject({ mode: 'warn', verified: false, code: PDF_WORDS_WARNING, mismatches: ['extra in the PDF: "stray" after "I Alpha Body one."'] });
        expect(certificate.pdf.wordCheck.message).toMatch(/^PDF text layer does not match the source word for word/u);
        expect(certificate.pdf.words.passed).toBe(false);

        // A clean render under --pdf-words warn is an ordinary verified build: no warning, no marks.
        const clean = await runCreateCommand([file, path.join(dir, 'clean'), '--require-pdf', '--pdf-words=warn'], { renderTools: fakeRenderer() });
        expect(clean.warnings).toEqual([]);
        expect(clean.summary).toContain('pdf words ok');
        const cleanCertificate = JSON.parse(await readFile(clean.outputs.certificate, 'utf8'));
        expect(cleanCertificate).not.toHaveProperty('pdfWordsVerified');
        expect(cleanCertificate).not.toHaveProperty('warnings');
        expect(cleanCertificate.pdf).not.toHaveProperty('wordCheck');

        // A warned build still certifies its DOCX, so --replace rebuilds over it, and a verified rebuild drops the marks.
        const rebuilt = await runCreateCommand([file, out, '--replace', '--require-pdf'], { renderTools: fakeRenderer() });
        expect(JSON.parse(await readFile(rebuilt.outputs.certificate, 'utf8'))).not.toHaveProperty('pdfWordsVerified');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }

      // The listing: every kind of mismatch, one line each, the stderr warning capped and the rest left to the certificate.
      const projection = projectSourceText(SHORT, { tableOfContentsPages: ['2', '3', '3'] });
      const pages = ['T\nARTICLE I Alpha.....2\nARTICLE II Beta.....3\nFee Schedule.....3\n', 'ARTICLE I Alpha\nBody one.\n', 'ARTICLE II Beta\nAlso the Fee Schedule applies.\n'];
      expect(pdfWordMismatches(comparePdfWords(projection, pages))).toEqual([]);
      // A passing comparison records no uncertain placement, even for a heading split across a page break; a failing
      // one records it.
      const splitPages = [pages[0]!, `${pages[1]!}ARTICLE II\n`, pages[2]!.replace('ARTICLE II Beta', 'Beta')];
      const holders = { locate: projection.tableOfContentsPageNumbers!.holders };
      const splitPassing = comparePdfWords(projection, splitPages, undefined, holders);
      expect(splitPassing.passed).toBe(true);
      expect(splitPassing.located!.every((entry) => !('uncertain' in entry))).toBe(true);
      const splitFailing = comparePdfWords(projection, splitPages.map((page, index) => (index === 1 ? page.replace('Body one.\n', 'Body one.\nstray\n') : page)), undefined, holders);
      expect(splitFailing.passed).toBe(false);
      expect(splitFailing.located![1]).toMatchObject({ uncertain: 'its aligned words run across a page break' });
      const dropped = comparePdfWords(projection, [pages[0]!, 'ARTICLE I Alpha\nBody.\n', pages[2]!]);
      expect(pdfWordMismatches(dropped)).toEqual(['missing from the PDF: "Body one." after "3 ARTICLE I Alpha"', 'extra in the PDF: "Body." after "Schedule.....3 ARTICLE I Alpha"']);
      const many = { ...dropped, unexplainedExtra: [], missing: Array.from({ length: LISTED_PDF_WORD_MISMATCHES + 5 }, (_, index) => ({ words: `w${index}`, before: '', after: '' })) };
      const capped = pdfWordsWarning(many, 'PDF text layer does not match the source word for word.');
      expect(capped.record.mismatches).toHaveLength(LISTED_PDF_WORD_MISMATCHES + 5);
      expect(capped.warning.message).toContain(`(${LISTED_PDF_WORD_MISMATCHES}) missing from the PDF: "w${LISTED_PDF_WORD_MISMATCHES - 1}" at the start`);
      expect(capped.warning.message).not.toContain(`"w${LISTED_PDF_WORD_MISMATCHES}"`);
      expect(capped.warning.message).toContain('and 5 more in the certificate');
      const footers = pdfWordMismatches({
        ...dropped,
        missing: [],
        unexplainedExtra: [],
        alignment: 'over-budget',
        footerMismatches: [{ page: 2, section: 0, expected: 'Page 2', found: 'Page 3', reason: 'numbered from 1' }],
        unverifiedTableHeaders: [{ page: 4, words: 'Name Title', reason: 'no table continues here' }],
        footnoteMismatches: [{ note: 3, page: 5, reason: 'note text missing', words: 'the Closing' }, { note: 4, page: 6, reason: 'note starts on another page' }],
      });
      expect(footers).toEqual([
        'the PDF text is too different from the source to align, so every source word is reported missing',
        'page 2: footer "Page 3", expected "Page 2" (numbered from 1)',
        'page 4: unverified table header "Name Title" (no table continues here)',
        'note 3 (page 5): note text missing "the Closing"',
        'note 4 (page 6): note starts on another page',
      ]);
    },
  );

  test.openspec('[SDX-MDOC-PDFWORDS-02] --pdf-words warn still refuses a contents page mismatch, missing required text and a failed render')(
    'Scenario: --pdf-words warn still refuses a contents page mismatch, missing required text and a failed render',
    async () => {
      const dir = await scratch('sdx-pdf-words-warn-refuse-');
      try {
        const file = path.join(dir, 'short.mdoc');
        await writeFile(file, SHORT);
        const warn = ['--require-pdf', '--pdf-words', 'warn'];
        // Page numbers that keep moving: CREATION_PDF_TOC_PAGES_MISMATCH, with or without a word mismatch beside it.
        for (const alter of [undefined, extraWord]) {
          const out = path.join(dir, `moving${alter ? '-extra' : ''}`);
          const moving = await failureOf(runCreateCommand([file, out, ...warn], { renderTools: fakeRenderer({ placeBeta: (cached) => (cached === '3' ? 4 : 3), ...(alter ? { alter } : {}) }) }));
          expect(moving).toMatchObject({ code: 'CREATION_PDF_TOC_PAGES_MISMATCH' });
          expect(moving!.message).toContain('the page numbers kept moving');
          expect(await readdir(out)).toEqual(['short.failed-verification.json']);
        }
        // A heading the render lost: the contents check cannot place it and refuses, though the words are only warned.
        const lostHeading = await failureOf(runCreateCommand([file, path.join(dir, 'lost'), ...warn], { renderTools: fakeRenderer({ alter: (pages) => pages.map((page, index) => (index === 2 ? page.replace('ARTICLE II Beta\n', '') : page)) }) }));
        expect(lostHeading).toMatchObject({ code: 'CREATION_PDF_TOC_PAGES_MISMATCH' });
        expect(lostHeading!.message).toContain('0 cached page numbers for 3 entries');
        // A failed word check whose alignment placed a heading on a stray copy of some of its words (the label alone on
        // the page before), or beside a second printing of it: the placement is uncertain, so no page is cached.
        const strayLabel = (pages: string[]) => pages.map((page, index) => (index === 1 ? `${page}ARTICLE II\n` : page));
        const stray = await failureOf(runCreateCommand([file, path.join(dir, 'stray'), ...warn], { renderTools: fakeRenderer({ alter: strayLabel }) }));
        expect(stray).toMatchObject({ code: 'CREATION_PDF_TOC_PAGES_MISMATCH' });
        expect(stray!.message).toContain('entry 2 ("ARTICLE II Beta"): the PDF word check failed and its placement of the heading is uncertain (its aligned words are not printed together in the PDF)');
        // By default the same render refuses on its words.
        await expect(runCreateCommand([file, path.join(dir, 'stray-default'), '--require-pdf'], { renderTools: fakeRenderer({ alter: strayLabel }) })).rejects.toMatchObject({ code: 'CREATION_PDF_WORDS_MISMATCH' });
        // The label alone at the foot of a page and the heading text at the head of the next: consecutive PDF words, but
        // split by a page break, so the heading's page is not plain.
        const split = (pages: string[]) => pages.map((page, index) => (index === 1 ? `${page}ARTICLE II\n` : index === 2 ? page.replace('ARTICLE II Beta', 'Beta') : page));
        const splitError = await failureOf(runCreateCommand([file, path.join(dir, 'split'), ...warn], { renderTools: fakeRenderer({ alter: (pages) => extraWord(split(pages)) }) }));
        expect(splitError).toMatchObject({ code: 'CREATION_PDF_TOC_PAGES_MISMATCH' });
        expect(splitError!.message).toContain('(its aligned words run across a page break)');
        const doubled = await failureOf(runCreateCommand([file, path.join(dir, 'doubled'), ...warn], { renderTools: fakeRenderer({ alter: (pages) => pages.map((page, index) => (index === 1 ? `${page}ARTICLE II Beta\n` : page)) }) }));
        expect(doubled).toMatchObject({ code: 'CREATION_PDF_TOC_PAGES_MISMATCH' });
        expect(doubled!.message).toContain('placement of the heading is uncertain');
        // A refused build's report keeps the word comparison but carries no publication warning.
        const strayReport = JSON.parse(await readFile(stray!.reportPath!, 'utf8'));
        expect(strayReport).toMatchObject({ published: false, details: { words: { passed: false } } });
        expect(strayReport.details).not.toHaveProperty('wordCheck');
        // The last paragraph missing from the PDF: the required-text check refuses (CREATION_PDF_FAILED).
        const truncated = await failureOf(runCreateCommand([file, path.join(dir, 'truncated'), ...warn], { renderTools: fakeRenderer({ alter: (pages) => pages.map((page) => page.replace('Also the Fee Schedule applies.\n', '')) }) }));
        expect(truncated).toMatchObject({ code: 'CREATION_PDF_FAILED' });
        expect(truncated!.message).toContain('required text missing');
        // LibreOffice failing, and the PDF tools missing under --require-pdf, still refuse.
        const crashing: PdfRenderTools = { resolve: (name) => `/fake/${name}`, run: async () => ({ code: 1, stdout: '', stderr: 'crashed' }) };
        await expect(runCreateCommand([file, path.join(dir, 'crashed'), ...warn], { renderTools: crashing })).rejects.toMatchObject({ code: 'CREATION_PDF_FAILED' });
        const missing: PdfRenderTools = { resolve: () => null, run: async () => ({ code: 1, stdout: '', stderr: '' }) };
        await expect(runCreateCommand([file, path.join(dir, 'missing'), ...warn], { renderTools: missing })).rejects.toMatchObject({ code: 'CREATION_PDF_FAILED' });
        expect(TOC_PAGE_ROUNDS).toBe(3);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
      // The flag: fail (the default) or warn, once, and never with --no-pdf.
      expect(parseCreateCliArgs(['a.mdoc', 'out']).pdfWords).toBe('fail');
      expect(parseCreateCliArgs(['a.mdoc', 'out', '--pdf-words', 'warn']).pdfWords).toBe('warn');
      expect(parseCreateCliArgs(['a.mdoc', 'out', '--pdf-words=fail']).pdfWords).toBe('fail');
      expect(() => parseCreateCliArgs(['a.mdoc', 'out', '--pdf-words'])).toThrow(/--pdf-words requires fail or warn/u);
      expect(() => parseCreateCliArgs(['a.mdoc', 'out', '--pdf-words', 'ignore'])).toThrow(/--pdf-words requires fail or warn/u);
      expect(() => parseCreateCliArgs(['a.mdoc', 'out', '--pdf-words=', 'warn'])).toThrow(/--pdf-words requires fail or warn/u);
      expect(() => parseCreateCliArgs(['a.mdoc', 'out', '--pdf-words', 'warn', '--pdf-words', 'warn'])).toThrow(/only once/u);
      expect(() => parseCreateCliArgs(['a.mdoc', 'out', '--pdf-words', 'warn', '--no-pdf'])).toThrow(/cannot be combined with --no-pdf/u);
    },
  );

  test.openspec('[SDX-MDOC-PDFWORDS-01] by default a PDF word mismatch refuses the build and --pdf-words warn publishes it as a listed warning')(
    'Scenario: a run-in heading whose paragraph runs on across a page break is placed by its heading words when the word check fails',
    async () => {
      // Issue 1837: with run-in Section headings, a contents entry's paragraph is the heading and the body text after
      // it, which can cross a page break or lose a word of its own. Only the heading's words, label included, decide
      // whether its placement is certain.
      const source = ['---', 'heading-numbers: legal', '---', '', '{% toc page-numbers=true /%}', '', '## General', '', '### Notices', '', 'All notices go to the address on file.', '', '### Governing Law', '', 'The law of Delaware governs.', ''].join('\n');
      const projection = projectSourceText(source, { reader: 'libreoffice', profile: { headingFormats: { 2: { runIn: true } } }, tableOfContentsPages: ['2', '2', '3'] });
      const holders = { locate: projection.tableOfContentsPageNumbers!.holders };
      const contents = 'ARTICLE I General.....2\nSection 1.01 Notices.....2\nSection 1.02 Governing Law.....3\n';
      const placed = [{ entry: 3, page: 2, printed: '2' }, { entry: 4, page: 2, printed: '2' }, { entry: 5, page: 3, printed: '3' }];
      const runsOn = [contents, 'ARTICLE I General\nSection 1.01 Notices. All notices go to the\n', 'address on file.\nSection 1.02 Governing Law. The law of Delaware governs.\n'];
      expect(comparePdfWords(projection, runsOn, undefined, holders)).toMatchObject({ passed: true, located: placed });
      // A failed comparison: a stray word elsewhere, or a word of Notices' own body text lost.
      const stray = comparePdfWords(projection, runsOn.map((page, index) => (index === 2 ? `${page}stray\n` : page)), undefined, holders);
      expect(stray.passed).toBe(false);
      expect(stray.located).toEqual(placed);
      const bodyWordLost = comparePdfWords(projection, runsOn.map((page) => page.replace('address on file.', 'address file.')), undefined, holders);
      expect(bodyWordLost).toMatchObject({ passed: false, missing: [{ words: 'on' }] });
      expect(bodyWordLost.located).toEqual(placed);
      // Negative controls: the heading itself split across the break, or a word of it lost, is still uncertain.
      const headingSplit = comparePdfWords(projection, [contents, 'ARTICLE I General\nSection 1.01\n', 'Notices. All notices go to the address on file.\nSection 1.02 Governing Law. The law of Delaware governs.\nstray\n'], undefined, holders);
      expect(headingSplit.located![1]).toMatchObject({ uncertain: 'its aligned words run across a page break' });
      const headingWordLost = comparePdfWords(projection, runsOn.map((page) => page.replace('Section 1.01 Notices. All', 'Section 1.01 All')), undefined, holders);
      expect(headingWordLost.located![1]).toMatchObject({ uncertain: '1 of its 3 words did not align with the PDF' });
    },
  );
});

/** The canonical output directory, as create names it in the failure report path. */
async function realOut(out: string): Promise<string> {
  const { realpath } = await import('node:fs/promises');
  return realpath(out);
}

const realTools = defaultPdfRenderTools();
const describeWithLibreOffice = realTools.resolve('soffice') && realTools.resolve('pdftotext') ? describe : describe.skip;

describeWithLibreOffice('Traceability: a PDF word mismatch reported as a warning in a real LibreOffice PDF', () => {
  test.openspec('[SDX-MDOC-PDFWORDS-01] by default a PDF word mismatch refuses the build and --pdf-words warn publishes it as a listed warning')(
    'Scenario: a real LibreOffice PDF whose text layer lost a word refuses by default and is published with cached page numbers under --pdf-words warn',
    async () => {
      const dir = await scratch('sdx-pdf-words-warn-real-');
      try {
        const file = path.join(dir, 'agreement.mdoc');
        await writeFile(file, [
          '---', 'heading-numbers: legal', '---', '', '# SERVICES AGREEMENT', '', '{% toc page-numbers=true /%}', '',
          '## Services', '', 'The Provider shall perform the Services with due care.', '', '{% page-break /%}', '',
          '## Escrow', '', 'The Escrow Agent shall hold the Deposit in trust.', '', 'This Agreement ends on the Closing.', '',
        ].join('\n'));
        // The real render, with the word "Deposit" taken out of pdftotext's text layer (raw and layout alike).
        const lossy: PdfRenderTools = {
          resolve: (name) => realTools.resolve(name),
          async run(command, args) {
            const result = await realTools.run(command, args);
            return command.endsWith('pdftotext') ? { ...result, stdout: result.stdout.replace(/\bDeposit\b/gu, '') } : result;
          },
        };
        const refused = await failureOf(runCreateCommand([file, path.join(dir, 'refused'), '--require-pdf'], { renderTools: lossy }));
        expect(refused).toMatchObject({ code: 'CREATION_PDF_WORDS_MISMATCH' });
        const warned = await runCreateCommand([file, path.join(dir, 'warned'), '--require-pdf', '--pdf-words', 'warn'], { renderTools: lossy });
        expect(await cachedPages(await readFile(warned.outputs.docx))).toEqual(['1', '2']);
        expect(warned.pdf).toMatchObject({ status: 'passed', tableOfContentsPages: { passed: true }, wordCheck: { verified: false } });
        expect(warned.warnings).toEqual([expect.objectContaining({ code: PDF_WORDS_WARNING })]);
        expect(warned.warnings[0]!.message).toContain('missing from the PDF: "Deposit"');
        expect(warned.outputs.pdf).toBeDefined();
        // The same document without the loss is verified, with no warning.
        const verified = await runCreateCommand([file, path.join(dir, 'verified'), '--require-pdf', '--pdf-words', 'warn']);
        expect(verified.warnings).toEqual([]);
        expect(verified.pdf).toMatchObject({ words: { passed: true }, tableOfContentsPages: { passed: true } });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );
});

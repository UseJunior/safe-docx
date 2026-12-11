import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { describe, expect } from 'vitest';
import { DocxDocument, parseXml, type ParagraphSpec } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { compileMarkdoc } from '../compile.js';
import { importDocxToMarkdoc } from '../import.js';
import { defaultPdfRenderTools, type PdfRenderTools } from '../pdf/tools.js';
import { runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc, type CreationCertificate } from './create.js';
import { PAGE_NUMBER_FIELD, comparePdfWords, projectSourceText, type PdfWordComparison, type SourceProjection } from './oracle.js';

const TEST_FEATURE = 'add-generated-document-footnotes';
const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Issue 1237 footnotes in created documents',
  severity: 'critical',
});
const conforming = test
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.11.14' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.11.10' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const ANNOTATED_SOURCE = [
  '---',
  'footer: Annotated Draft',
  'page-numbers: true',
  '---',
  '',
  '# STOCK PURCHASE AGREEMENT',
  '',
  'This Agreement{% fnref id="intro" /%} is entered into by the parties named below.',
  '',
  '{% footnote id="intro" %}',
  'This form is annotated. The notes are **guidance** only.',
  '',
  'A second paragraph of the note, with {% u %}underlined{% /u %} and *italic* words.',
  '{% /footnote %}',
  '',
  '1. The Buyer shall pay the {% fill %}Purchase Price{% /fill %}{% fnref id="price" /%} at Closing.',
  '',
  '{% footnote id="price" %}See the {% fill %}Pricing Schedule{% /fill %} for adjustments.{% /footnote %}',
  '',
  '{% table %}',
  '* Term',
  '---',
  '* Escrow{% fnref id="escrow" /%}',
  '{% /table %}',
  '',
  '{% footnote id="escrow" %}Held for twelve months.{% /footnote %}',
].join('\n');

function wChildren(parent: Element, localName: string): Element[] {
  return Array.from(parent.childNodes).filter((node): node is Element => node.nodeType === 1 && (node as Element).namespaceURI === W && (node as Element).localName === localName);
}

async function part(docx: Buffer, name: string): Promise<Document> {
  return parseXml(await (await JSZip.loadAsync(docx)).file(name)!.async('string'));
}

/** Move the footnote reference out of `from` and into `to`, splitting `to`'s first text run at `offset`. */
function moveReference(from: ParagraphSpec, to: ParagraphSpec, offset: number): void {
  const reference = from.runs.find((run) => run.kind === 'footnote')!;
  from.runs = from.runs.filter((run) => run !== reference);
  const [first, ...rest] = to.runs;
  if (first?.kind !== 'text') throw new Error('expected a text run first');
  to.runs = [{ ...first, text: first.text.slice(0, offset) }, reference, { ...first, text: first.text.slice(offset) }, ...rest];
}

async function verificationFailure(promise: Promise<unknown>): Promise<CreationCertificate> {
  const error = await promise.then(() => undefined, (caught: unknown) => caught as { code?: string; details?: unknown });
  expect(error?.code).toBe('CREATION_VERIFICATION_FAILED');
  return error!.details as CreationCertificate;
}

async function failure(source: string): Promise<{ code?: string; message: string; details?: { line?: number } } | undefined> {
  return createDocumentFromMarkdoc(source).then(() => undefined, (error: { code?: string; message: string; details?: { line?: number } }) => error);
}

describe('Traceability: footnotes in created documents', () => {
  conforming.openspec('[SDX-MDOC-FOOTNOTE-01] a reference tag and a footnote block create a numbered footnote')(
    'Scenario: a reference tag and a footnote block create a numbered footnote',
    async () => {
      const created = await createDocumentFromMarkdoc(ANNOTATED_SOURCE);
      expect(created.certificate.passed).toBe(true);
      expect(created.certificate.checks.footnotes).toEqual({ passed: true, notes: 3, negativeControlDetected: true, references: { expected: 3, actual: 3, mismatches: [], negativeControlDetected: true } });
      expect(created.certificate.checks.roundTrip.footnotes).toMatchObject({ comparison: { passed: true }, notes: { expected: 3, actual: 3 }, negativeControlDetected: true });

      // Body references, in order, as FootnoteReference runs; the footnote blocks leave no body paragraph behind.
      const document = await part(created.docx, 'word/document.xml');
      const references = Array.from(document.getElementsByTagNameNS(W, 'footnoteReference'));
      expect(references.map((reference) => reference.getAttributeNS(W, 'id'))).toEqual(['1', '2', '3']);
      expect(created.readback.paragraphs).toEqual([
        'STOCK PURCHASE AGREEMENT',
        'This Agreement is entered into by the parties named below.',
        'The Buyer shall pay the [Purchase Price] at Closing.',
        'Term',
        'Escrow',
        // The empty paragraph Word needs after a document-ending table.
        '',
      ]);
      expect(created.readback.footnoteReferences).toEqual([{ paragraph: 1, offset: 14 }, { paragraph: 2, offset: 40 }, { paragraph: 4, offset: 6 }]);
      expect(created.readback.footnotes).toEqual([
        [' This form is annotated. The notes are guidance only.', 'A second paragraph of the note, with underlined and italic words.'],
        [' See the [Pricing Schedule] for adjustments.'],
        [' Held for twelve months.'],
      ]);

      // Note bodies carry their inline formatting, and the fill keeps its highlight.
      const notes = Array.from((await part(created.docx, 'word/footnotes.xml')).getElementsByTagNameNS(W, 'footnote')).filter((note) => !note.getAttributeNS(W, 'type'));
      const formatting = (run: Element) => {
        const rPr = wChildren(run, 'rPr')[0];
        return ['b', 'i', 'u', 'highlight'].filter((name) => rPr && wChildren(rPr, name).length > 0).join(',');
      };
      const runs = (note: Element, p: number) => wChildren(wChildren(note, 'p')[p]!, 'r')
        .map((run) => [wChildren(run, 't').map((t) => t.textContent).join(''), formatting(run)])
        .filter(([text]) => text);
      expect(runs(notes[0]!, 0)).toEqual([[' ', ''], ['This form is annotated. The notes are ', ''], ['guidance', 'b'], [' only.', '']]);
      expect(runs(notes[0]!, 1)).toEqual([['A second paragraph of the note, with ', ''], ['underlined', 'u'], [' and ', ''], ['italic', 'i'], [' words.', '']]);
      expect(runs(notes[1]!, 0)).toEqual([[' ', ''], ['See the ', ''], ['[Pricing Schedule]', 'highlight'], [' for adjustments.', '']]);
      for (const note of notes) {
        for (const paragraph of wChildren(note, 'p')) {
          expect(wChildren(wChildren(paragraph, 'pPr')[0]!, 'pStyle')[0]!.getAttributeNS(W, 'val')).toBe('FootnoteText');
        }
      }
      // The text mirror is built from the read-back, so the notes appear there too.
      expect(created.text.split('Footnotes:\n\n')[1]).toBe([
        '[1] This form is annotated. The notes are guidance only.\nA second paragraph of the note, with underlined and italic words.',
        '[2] See the [Pricing Schedule] for adjustments.',
        '[3] Held for twelve months.',
      ].join('\n\n') + '\n');
    },
  );

  test.openspec('[SDX-MDOC-FOOTNOTE-02] notes are numbered by reference order, wherever their bodies sit')(
    'Scenario: notes are numbered by reference order, wherever their bodies sit',
    async () => {
      const created = await createDocumentFromMarkdoc([
        '{% footnote id="z" %}Body declared first, referenced second.{% /footnote %}',
        '',
        'First{% fnref id="a" /%} then second{% fnref id="z" /%}.',
        '',
        '{% footnote id="a" %}Referenced first.{% /footnote %}',
      ].join('\n'));
      expect(created.certificate.passed).toBe(true);
      expect(created.readback.footnotes).toEqual([[' Referenced first.'], [' Body declared first, referenced second.']]);
      const loaded = await DocxDocument.load(created.docx);
      expect((await loaded.getFootnotes()).map((note) => [note.displayNumber, note.text])).toEqual([
        [1, ' Referenced first.'],
        [2, ' Body declared first, referenced second.'],
      ]);
      // The CLI summary reports the footnote check, and the text mirror lists the notes.
      const dir = await mkdtemp(path.join(os.tmpdir(), 'sdx-create-footnote-cli-'));
      try {
        const file = path.join(dir, 'notes.mdoc');
        await writeFile(file, 'Only{% fnref id="1" /%} one.\n\n{% footnote id="1" %}The note.{% /footnote %}\n');
        const result = await runCreateCommand([file, path.join(dir, 'out'), '--no-pdf']);
        expect(result.summary).toContain('footnotes ok (1 note, 1 reference; negative controls ok)');
        expect(await readFile(result.outputs.text, 'utf8')).toContain('Footnotes:\n\n[1] The note.\n');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
      // A footnote-free source certifies the footnote check as not applicable and adds no footnote part.
      const plain = await createDocumentFromMarkdoc('No notes.');
      expect(plain.certificate.checks.footnotes).toEqual({ passed: true, notes: 0, negativeControlDetected: 'not applicable', references: { expected: 0, actual: 0, mismatches: [], negativeControlDetected: 'not applicable' } });
      expect(plain.certificate.checks.roundTrip.footnotes).toBeUndefined();
      expect((await JSZip.loadAsync(plain.docx)).file('word/footnotes.xml')).toBeNull();
    },
  );

  test.openspec('[SDX-MDOC-FOOTNOTE-03] malformed footnotes fail closed with a code and a line')(
    'Scenario: malformed footnotes fail closed with a code and a line',
    async () => {
      const cases: Array<[string, string, number | undefined]> = [
        ['Text{% fnref /%}.\n\n{% footnote id="1" %}x{% /footnote %}', 'INVALID_FOOTNOTE', 1],
        ['Text{% fnref id="" /%}.', 'INVALID_FOOTNOTE', 1],
        ['Text{% fnref id="1" %}x{% /fnref %}.', 'INVALID_FOOTNOTE', 1],
        ['Text {% literal %}a{% fnref id="1" /%}{% /literal %}.\n\n{% footnote id="1" %}x{% /footnote %}', 'INVALID_FOOTNOTE', 1],
        ['Text {% fill %}a{% fnref id="1" /%}{% /fill %}.\n\n{% footnote id="1" %}x{% /footnote %}', 'INVALID_FOOTNOTE', 1],
        ['Text{% fnref id="1" /%}.\n\n{% footnote id="1" %}{% /footnote %}', 'INVALID_FOOTNOTE', 3],
        ['Text{% fnref id="1" /%}.\n\n{% footnote id="1" %}\nLine one\\\nline two.\n{% /footnote %}', 'INVALID_FOOTNOTE', 4],
        ['Text{% fnref id="1" /%}.\n\n{% footnote id="1" %}\n- a list item\n{% /footnote %}', 'INVALID_FOOTNOTE', 4],
        ['Text{% fnref id="1" /%}.\n\n{% footnote id="1" %}See{% fnref id="2" /%}.{% /footnote %}\n\n{% footnote id="2" %}x{% /footnote %}', 'NESTED_FOOTNOTE', 3],
        ['Text{% fnref id="1" /%}.\n\n{% footnote id="1" %}\n{% footnote id="2" %}x{% /footnote %}\n{% /footnote %}', 'NESTED_FOOTNOTE', 4],
        ['Text{% fnref id="1" /%}.\n\n{% footnote id="1" %}x{% /footnote %}\n\n{% footnote id="1" %}y{% /footnote %}', 'DUPLICATE_FOOTNOTE_ID', 5],
        ['A{% fnref id="1" /%} and B{% fnref id="1" /%}.\n\n{% footnote id="1" %}x{% /footnote %}', 'DUPLICATE_FOOTNOTE_REFERENCE', 1],
        ['Text{% fnref id="missing" /%}.', 'FOOTNOTE_REFERENCE_WITHOUT_BODY', 1],
        ['Text.\n\n{% footnote id="orphan" %}x{% /footnote %}', 'FOOTNOTE_BODY_WITHOUT_REFERENCE', 3],
        ['- Item\n  {% footnote id="1" %}x{% /footnote %}\n\nText{% fnref id="1" /%}.', 'UNSUPPORTED_CREATION_SYNTAX', undefined],
      ];
      for (const [source, code, line] of cases) {
        const error = await failure(source);
        expect(error?.code, source).toBe(code);
        if (line !== undefined) expect(error?.details?.line, source).toBe(line);
      }
    },
  );

  test.openspec('[SDX-MDOC-FOOTNOTE-04] the PDF word check reads each note at the foot of its reference page')(
    'Scenario: the PDF word check reads each note at the foot of its reference page',
    async () => {
      const source = projectSourceText([
        '---', 'footer: Draft', 'page-numbers: true', '---', '',
        'Alpha clause{% fnref id="a" /%} applies.', '',
        '{% footnote id="a" %}First note text continues across the page break.{% /footnote %}', '',
        '{% page-break /%}', '',
        'Beta clause{% fnref id="b" /%} applies.', '',
        '{% footnote id="b" %}Second note.{% /footnote %}',
      ].join('\n'));
      expect(source.footnotes).toEqual([
        { id: 'a', paragraphs: ['First note text continues across the page break.'] },
        { id: 'b', paragraphs: ['Second note.'] },
      ]);
      // LibreOffice: footer region, body (the number glued to the word before it), then the page's footnote area:
      // the rest of a note continued from the page before, then each note that starts on the page.
      const page1 = 'Draft\n1\nAlpha clause1\napplies.\n1\nFirst note text continues\n';
      const page2 = 'Draft\n2\nBeta clause2\napplies.\nacross the page break.\n2\nSecond note.\n';
      expect(comparePdfWords(source, [page1, page2])).toMatchObject({
        passed: true,
        missing: [],
        unexplainedExtra: [],
        footnoteMismatches: [],
        knownGenerated: { footnoteAreas: ['1 First note text continues', 'across the page break. 2 Second note.'] },
      });

      // Negative controls: a note word lost, a note set on the wrong page, notes out of order, a reference number lost.
      expect(comparePdfWords(source, [page1, page2.replace('Second note.', 'Second.')]).passed).toBe(false);
      // A note set whole on the page after its reference is a LibreOffice layout choice (SDX-MDOC-FOOTNOTE-09); one
      // that starts there and runs on past it is not.
      const moved = comparePdfWords(source, ['Draft\n1\nAlpha clause1\napplies.\n', 'Draft\n2\nBeta clause2\n1\nFirst note text continues\n', 'Draft\n3\napplies.\nacross the page break.\n2\nSecond note.\n']);
      expect(moved.passed).toBe(false);
      expect(moved.footnoteMismatches).toContainEqual(expect.objectContaining({ note: 1, page: 2, reason: 'the note starts on page 2 and runs on to page 3 but its reference is on page 1' }));
      const swapped = comparePdfWords(source, ['Draft\n1\nAlpha clause1\napplies.\n', 'Draft\n2\nBeta clause2\napplies.\n2\nSecond note.\n1\nFirst note text continues across the page break.\n']);
      expect(swapped.passed).toBe(false);
      expect(swapped.footnoteMismatches.length).toBeGreaterThan(0);
      expect(comparePdfWords(source, [page1.replace('clause1', 'clause'), page2]).passed).toBe(false);
    },
  );

  test.openspec('[SDX-MDOC-FOOTNOTE-04] footnote numbers in split table rows, repeated headers and pages holding only a continued note')(
    'Scenario: footnote numbers in split table rows, repeated headers and pages holding only a continued note',
    async () => {
      const note = [{ id: 'a', paragraphs: ['Note text.'] }];
      // A row whose cells split across two pages: "Alpha beta" and "Gamma delta", printed as "Alpha Gamma" then "beta delta".
      const row = (marks: Partial<Record<2 | 3, number[]>>): SourceProjection => ({
        footers: [null],
        footnotes: note,
        body: [
          { text: 'Left', table: { id: 0, row: 0 } },
          { text: 'Right', table: { id: 0, row: 0 } },
          { text: 'Alpha beta', table: { id: 0, row: 1 }, ...(marks[2] ? { footnoteMarks: marks[2] } : {}) },
          { text: 'Gamma delta', table: { id: 0, row: 1 }, ...(marks[3] ? { footnoteMarks: marks[3] } : {}) },
        ],
      });
      // The mark is printed in the second fragment, so the note starts on page 2; on page 1 it is a wrong page.
      const late = row({ 3: [11] });
      expect(comparePdfWords(late, ['Left Right Alpha Gamma', 'Left Right beta delta1 1 Note text.'])).toMatchObject({ passed: true, footnoteMismatches: [], knownGenerated: { splitRows: [{ table: 0, row: 1, pages: [1, 2] }] } });
      expect(comparePdfWords(late, ['Left Right Alpha Gamma 1 Note text.', 'Left Right beta delta1']).footnoteMismatches)
        .toEqual([expect.objectContaining({ note: 1, page: 1, reason: 'the note starts on page 1 but its reference is on page 2' })]);
      const early = row({ 2: [5] });
      expect(comparePdfWords(early, ['Left Right Alpha1 Gamma 1 Note text.', 'Left Right beta delta']).passed).toBe(true);
      // Set whole on the page after the mark, the note is a deferred note (SDX-MDOC-FOOTNOTE-09), not a mismatch.
      expect(comparePdfWords(early, ['Left Right Alpha1 Gamma', 'Left Right beta delta 1 Note text.'])).toMatchObject({
        passed: true,
        footnoteMismatches: [],
        knownGenerated: { deferredNotes: [{ note: 1, referencePage: 1, notePage: 2 }] },
      });

      // LibreOffice repeats a header row without its footnote number.
      const header: SourceProjection = {
        footers: [null],
        footnotes: note,
        body: [{ text: 'Term', footnoteMarks: [4], table: { id: 0, row: 0 } }, { text: 'First', table: { id: 0, row: 1 } }, { text: 'Second', table: { id: 0, row: 2 } }],
      };
      expect(comparePdfWords(header, ['Term1 First 1 Note text.', 'Term Second'])).toMatchObject({ passed: true, knownGenerated: { repeatedTableHeaders: [{ page: 2, table: 0 }] } });
      expect(comparePdfWords(header, ['Term1 First 1 Note text.', 'Term1 Second']).passed).toBe(false);

      // Pages that hold only the rest of a note: they keep the footer of the content before them.
      const anchored: SourceProjection = { body: [{ text: 'Anchor', footnoteMarks: [6] }], footers: [['Draft', PAGE_NUMBER_FIELD]], footnotes: [{ id: 'a', paragraphs: ['First second third fourth five six.'] }] };
      expect(comparePdfWords(anchored, ['Draft 1 Anchor1 1 First second', 'Draft 2 third fourth five six.'])).toMatchObject({ passed: true, knownGenerated: { footnoteAreas: ['1 First second', 'third fourth five six.'] } });
      expect(comparePdfWords(anchored, ['Draft 1 Anchor1 1 First second', 'Draft 2 third fourth', 'Draft 3 five six.']).passed).toBe(true);
      // Negative controls: an empty page, and a continuation page under another footer.
      expect(comparePdfWords(anchored, ['Draft 1 Anchor1 1 First second third fourth five six.', 'Draft 2']).passed).toBe(false);
      expect(comparePdfWords(anchored, ['Draft 1 Anchor1 1 First second', 'Other 2 third fourth five six.']).passed).toBe(false);
      const sections: SourceProjection = {
        body: [{ text: 'Anchor', footnoteMarks: [6], section: 0 }, { text: 'Next', section: 1 }],
        footers: [['A'], ['B']],
        footnotes: [{ id: 'a', paragraphs: ['First second third.'] }],
      };
      expect(comparePdfWords(sections, ['A Anchor1 1 First second', 'A third.', 'B Next']).passed).toBe(true);
      // The continuation belongs to the section before: under the next section's footer it fails.
      expect(comparePdfWords(sections, ['A Anchor1 1 First second', 'B third.', 'B Next']).passed).toBe(false);
    },
  );

  test.openspec('[SDX-MDOC-FOOTNOTE-09] the PDF word check accepts a note set whole on the page after its reference')(
    'Scenario: the PDF word check accepts a note set whole on the page after its reference',
    async () => {
      const source = projectSourceText([
        '---', 'footer: Draft', 'page-numbers: true', '---', '',
        'Alpha clause{% fnref id="a" /%} applies.', '',
        'Beta clause{% fnref id="b" /%} applies.', '',
        'Gamma clause{% fnref id="c" /%} applies.', '',
        'Delta clause ends.', '',
        '{% footnote id="a" %}First note.{% /footnote %}', '',
        '{% footnote id="b" %}Second note text.{% /footnote %}', '',
        '{% footnote id="c" %}Third note.{% /footnote %}',
      ].join('\n'));
      const page = (n: number, body: string, area = '') => `Draft\n${n}\n${body}\n${area}`;
      // LibreOffice set note 2 whole on page 2, though its reference is in the last line of page 1.
      const deferred = [page(1, 'Alpha clause1\napplies.\nBeta clause2', '1\nFirst note.\n'), page(2, 'applies.\nGamma clause3\napplies.\nDelta clause ends.', '2\nSecond note text.\n3\nThird note.\n')];
      expect(comparePdfWords(source, deferred)).toMatchObject({
        passed: true,
        missing: [],
        unexplainedExtra: [],
        footnoteMismatches: [],
        knownGenerated: { footnoteAreas: ['1 First note.', '2 Second note text. 3 Third note.'], deferredNotes: [{ note: 2, referencePage: 1, notePage: 2 }] },
      });
      // After the rest of a note continued onto that page, and before the notes referenced there.
      const continued = [page(1, 'Alpha clause1\napplies.\nBeta clause2', '1\nFirst\n'), page(2, 'applies.\nGamma clause3\napplies.\nDelta clause ends.', 'note.\n2\nSecond note text.\n3\nThird note.\n')];
      expect(comparePdfWords(source, continued)).toMatchObject({ passed: true, footnoteMismatches: [], knownGenerated: { deferredNotes: [{ note: 2, referencePage: 1, notePage: 2 }] } });
      // Each note at the foot of its reference's page lists none.
      expect(comparePdfWords(source, [page(1, 'Alpha clause1\napplies.\nBeta clause2', '1\nFirst note.\n2\nSecond note text.\n'), page(2, 'applies.\nGamma clause3\napplies.\nDelta clause ends.', '3\nThird note.\n')]))
        .toMatchObject({ passed: true, knownGenerated: { deferredNotes: [] } });

      // Negative controls. Two pages after its reference:
      const late = comparePdfWords(source, [page(1, 'Alpha clause1\napplies.\nBeta clause2', '1\nFirst note.\n'), page(2, 'applies.'), page(3, 'Gamma clause3\napplies.\nDelta clause ends.', '2\nSecond note text.\n3\nThird note.\n')]);
      expect(late).toMatchObject({ passed: false, missing: [], unexplainedExtra: [], knownGenerated: { deferredNotes: [] } });
      expect(late.footnoteMismatches).toEqual([{ note: 2, page: 3, reason: 'the note starts on page 3 but its reference is on page 1' }]);
      // On the next page with a changed word:
      const changed = comparePdfWords(source, [deferred[0]!, deferred[1]!.replace('Second note text.', 'Second note texts.')]);
      expect(changed.passed).toBe(false);
      expect(changed.footnoteMismatches).toEqual([
        { note: 2, page: 2, reason: 'these words of the note are not in the page foot areas', words: 'text.' },
        { note: 2, page: 2, reason: 'these words in the page foot area are not in the note', words: 'texts.' },
      ]);
      // After a note referenced on that page:
      const reordered = comparePdfWords(source, [deferred[0]!, page(2, 'applies.\nGamma clause3\napplies.\nDelta clause ends.', '3\nThird note.\n2\nSecond note text.\n')]);
      expect(reordered.passed).toBe(false);
      expect(reordered.footnoteMismatches.length).toBeGreaterThan(0);
      // On a page before its reference:
      const before = comparePdfWords(source, [page(1, 'Alpha clause1\napplies.\nBeta clause2\napplies.', '1\nFirst note.\n2\nSecond note text.\n3\nThird note.\n'), page(2, 'Gamma clause3\napplies.\nDelta clause ends.')]);
      expect(before.passed).toBe(false);
      expect(before.footnoteMismatches).toEqual([{ note: 3, page: 1, reason: 'the note starts on page 1 but its reference is on page 2' }]);
      // Starting on the next page and running on past it:
      const runsOn = comparePdfWords(source, [deferred[0]!, page(2, 'applies.\nGamma clause3\napplies.', '2\nSecond\n'), page(3, 'Delta clause ends.', 'note text.\n3\nThird note.\n')]);
      expect(runsOn.passed).toBe(false);
      expect(runsOn.footnoteMismatches).toContainEqual({ note: 2, page: 2, reason: 'the note starts on page 2 and runs on to page 3 but its reference is on page 1' });

      // A page holding nothing but a note set whole after the page with its reference, as at the end of a document,
      // belongs to the content before it: it passes under that content's footer and fails under another.
      const last: SourceProjection = { body: [{ text: 'Anchor', footnoteMarks: [6], section: 0 }, { text: 'Next', section: 1 }], footers: [['A'], ['B']], footnotes: [{ id: 'a', paragraphs: ['Note text.'] }] };
      const endOnly: SourceProjection = { body: [{ text: 'Anchor', footnoteMarks: [6] }], footers: [['A']], footnotes: [{ id: 'a', paragraphs: ['Note text.'] }] };
      expect(comparePdfWords(endOnly, ['A Anchor1', 'A 1 Note text.'])).toMatchObject({ passed: true, footnoteMismatches: [], knownGenerated: { deferredNotes: [{ note: 1, referencePage: 1, notePage: 2 }] } });
      expect(comparePdfWords(endOnly, ['A Anchor1', 'Other 1 Note text.']).passed).toBe(false);
      expect(comparePdfWords(last, ['A Anchor1', 'A 1 Note text.', 'B Next']).passed).toBe(true);
      expect(comparePdfWords(last, ['A Anchor1', 'B 1 Note text.', 'B Next']).passed).toBe(false);
      // Two pages after its reference on such a page, or with a changed word, it still fails.
      const twoLater = comparePdfWords(endOnly, ['A Anchor1', 'A', 'A 1 Note text.']);
      expect(twoLater.passed).toBe(false);
      expect(comparePdfWords(endOnly, ['A Anchor1', 'A 1 Note texts.']).passed).toBe(false);
      // A page holding only footnote text never starts the next section's page numbering, deferred or continued.
      const restart = (note: string) => projectSourceText(['---', 'footer: A', 'page-numbers: true', '---', '', 'Anchor{% fnref id="a" /%}', '', '{% section footer="A" page-numbers=true page-number-start=10 /%}', '', 'End', '', `{% footnote id="a" %}${note}{% /footnote %}`].join('\n'));
      expect(comparePdfWords(restart('Note text.'), ['A 1 Anchor1', 'A 2 1 Note text.', 'A 10 End'])).toMatchObject({ passed: true, knownGenerated: { deferredNotes: [{ note: 1, referencePage: 1, notePage: 2 }] } });
      expect(comparePdfWords(restart('Note text.'), ['A 1 Anchor1', 'A 10 1 Note text.', 'A 11 End']).footerMismatches.length).toBeGreaterThan(0);
      expect(comparePdfWords(restart('Note text continues.'), ['A 1 Anchor1 1 Note text', 'A 2 continues.', 'A 10 End']).passed).toBe(true);
      expect(comparePdfWords(restart('Note text continues.'), ['A 1 Anchor1 1 Note text', 'A 10 continues.', 'A 11 End']).footerMismatches.length).toBeGreaterThan(0);
      // A reference the page-break model finds at the top of a page (here spelled like a table header) is placed
      // on that page: its note may be set there or on the next page, not later.
      const headed: SourceProjection = {
        footers: [null],
        footnotes: [{ id: 'a', paragraphs: ['Note text.'] }],
        body: [{ text: 'Anchor1', table: { id: 0, row: 0 } }, { text: 'First', table: { id: 0, row: 1 } }, { text: 'Before' }, { text: 'Anchor', footnoteMarks: [6] }, { text: 'End' }],
      };
      expect(comparePdfWords(headed, ['Anchor1 First Before', 'Anchor1 1 Note text.', 'End'])).toMatchObject({ passed: true, knownGenerated: { deferredNotes: [] } });
      expect(comparePdfWords(headed, ['Anchor1 First Before', 'Anchor1', 'End 1 Note text.'])).toMatchObject({ passed: true, knownGenerated: { deferredNotes: [{ note: 1, referencePage: 2, notePage: 3 }] } });
      expect(comparePdfWords(headed, ['Anchor1 First Before', 'Anchor1', 'End', '1 Note text.']).footnoteMismatches).toEqual([{ note: 1, page: 4, reason: 'the note starts on page 4 but its reference is on page 2' }]);
      // A page whose only source words the page-break model found at its head is pinned to their section: here
      // the first page of a section that restarts at 10, so it cannot keep the section before's numbering.
      const sectioned: SourceProjection = {
        ...headed,
        footers: [['A', PAGE_NUMBER_FIELD], ['A', PAGE_NUMBER_FIELD]],
        pageNumbering: [{ numeral: 'decimal' }, { numeral: 'decimal', start: 10 }],
        body: headed.body.map((entry, index) => ({ ...entry, section: index < 3 ? 0 : 1 })),
      };
      expect(comparePdfWords(sectioned, ['A 1 Anchor1 First Before', 'A 10 Anchor1', 'A 11 1 Note text.', 'A 12 End'])).toMatchObject({ passed: true, knownGenerated: { deferredNotes: [{ note: 1, referencePage: 2, notePage: 3 }] } });
      expect(comparePdfWords(sectioned, ['A 1 Anchor1 First Before', 'A 2 Anchor1', 'A 3 1 Note text.', 'A 10 End']).footerMismatches.length).toBeGreaterThan(0);
    },
  );

  test.openspec('[SDX-MDOC-FOOTNOTE-09] create names each deferred note and reports a misplaced note under its own reason')(
    'Scenario: create names each deferred note and reports a misplaced note under its own reason',
    async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'sdx-create-deferred-note-'));
      // A stand-in for LibreOffice and pdftotext that prints the given pages.
      const printed = (pages: string[]): PdfRenderTools => ({
        resolve: (name) => `/fake/${name}`,
        async run(command, args) {
          if (command.endsWith('soffice')) {
            const outdir = args[args.indexOf('--outdir') + 1]!;
            await mkdir(outdir, { recursive: true });
            await writeFile(path.join(outdir, 'input.pdf'), '%PDF-fake');
            return { code: 0, stdout: '', stderr: '' };
          }
          return { code: 0, stdout: pages.map((text) => `${text}\f`).join(''), stderr: '' };
        },
      });
      try {
        const file = path.join(dir, 'notes.mdoc');
        await writeFile(file, [
          '---', 'footer: Draft', 'page-numbers: true', '---', '',
          'Alpha clause{% fnref id="a" /%} applies.', '',
          'Beta clause{% fnref id="b" /%} applies.', '',
          'Gamma ends.', '',
          'Delta ends.', '',
          '{% footnote id="a" %}First note.{% /footnote %}', '',
          '{% footnote id="b" %}Second note.{% /footnote %}',
        ].join('\n'));
        const deferred = await runCreateCommand([file, path.join(dir, 'out'), '--require-pdf'], { renderTools: printed(['Draft\n1\nAlpha clause1 applies.\nBeta clause2 applies.\n1\nFirst note.\n', 'Draft\n2\nGamma ends.\nDelta ends.\n2\nSecond note.\n']) });
        expect(deferred.pdf).toMatchObject({ status: 'passed', words: { passed: true, footnoteMismatches: [], knownGenerated: { deferredNotes: [{ note: 2, referencePage: 1, notePage: 2 }] } } });
        expect(deferred.summary).toContain('pdf words ok (10 source words; note 2 (reference page 1, note page 2) on the page after its reference)');
        const certificate = JSON.parse(await readFile(path.join(dir, 'out', 'notes.verification.json'), 'utf8'));
        expect(certificate.pdf.words.knownGenerated.deferredNotes).toEqual([{ note: 2, referencePage: 1, notePage: 2 }]);

        // Two pages after its reference, every word still matches: the failure names the note, not a word.
        const late = printed(['Draft\n1\nAlpha clause1 applies.\nBeta clause2 applies.\n1\nFirst note.\n', 'Draft\n2\nGamma ends.\n', 'Draft\n3\nDelta ends.\n2\nSecond note.\n']);
        const error = await runCreateCommand([file, path.join(dir, 'late'), '--require-pdf'], { renderTools: late }).then(() => undefined, (caught: Error & { code?: string }) => caught);
        expect(error).toMatchObject({ code: 'CREATION_PDF_WORDS_MISMATCH' });
        expect(error!.message).toContain('0 missing span(s), 0 unexplained extra span(s), 0 page(s) with the wrong footer, 0 unverified table header(s), 1 footnote(s) out of place; first: note 2: the note starts on page 3 but its reference is on page 1.');

        // A note cut short on the next page is one text mismatch, not also a note out of place.
        const cut = printed(['Draft\n1\nAlpha clause1 applies.\nBeta clause2 applies.\n1\nFirst note.\n', 'Draft\n2\nGamma ends.\nDelta ends.\n2\nSecond\n']);
        const truncated = await runCreateCommand([file, path.join(dir, 'cut'), '--require-pdf'], { renderTools: cut }).then(() => undefined, (caught: Error & { code?: string }) => caught);
        expect(truncated).toMatchObject({ code: 'CREATION_PDF_WORDS_MISMATCH' });
        expect(truncated!.message).toContain('0 footnote(s) out of place, 1 footnote text mismatch(es); first: note 2: these words of the note are not in the page foot areas.');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  test.openspec('[SDX-MDOC-FOOTNOTE-07] the PDF word check accepts punctuation that pdftotext splits from a footnote number')(
    'Scenario: the PDF word check accepts punctuation that pdftotext splits from a footnote number',
    async () => {
      const source = projectSourceText([
        '---', 'footer: Draft', '---', '',
        'The Closing{% fnref id="a" /%}. Costs{% fnref id="b" /%}, fees{% fnref id="c" /%}; taxes{% fnref id="d" /%}: (as defined{% fnref id="e" /%}) apply.', '',
        '1. The Price{% fnref id="f" /%}. {% #price %}', '',
        '{% footnote id="a" %}Closing note.{% /footnote %}', '',
        '{% footnote id="b" %}Costs note.{% /footnote %}', '',
        '{% footnote id="c" %}Fees as in Section {% xref to="price" /%}; nothing else.{% /footnote %}', '',
        '{% footnote id="d" %}Taxes note.{% /footnote %}', '',
        '{% footnote id="e" %}Defined note.{% /footnote %}', '',
        '{% footnote id="f" %}See Section {% xref to="price" /%}.{% /footnote %}',
      ].join('\n'), { reader: 'libreoffice' });
      const notes = '1\nClosing note.\n2\nCosts note.\n3\nFees as in Section 1; nothing else.\n4\nTaxes note.\n5\nDefined note.\n6\nSee Section 1.\n';
      const body = (clause: string, item = 'The Price6 .') => `Draft\n${clause}\n1.\n${item}\n${notes}`;
      // pdftotext -raw breaks the word after the superscript number when punctuation follows on the baseline.
      const split = 'The Closing1 . Costs2 , fees3 ; taxes4 : (as defined5 ) apply.';
      const result = comparePdfWords(source, [body(split)]);
      expect(result).toMatchObject({ passed: true, missing: [], unexplainedExtra: [], footnoteMismatches: [] });
      expect(result.knownGenerated.markSplits).toEqual(['Closing1 .', 'Costs2 ,', 'fees3 ;', 'taxes4 :', 'defined5 )', 'Price6 .'].map((words) => ({ page: 1, words })));
      // The word read whole still passes, and so does a mix of the two forms.
      expect(comparePdfWords(source, [body('The Closing1. Costs2, fees3; taxes4: (as defined5) apply.', 'The Price6.')])).toMatchObject({ passed: true, knownGenerated: { markSplits: [] } });
      expect(comparePdfWords(source, [body('The Closing1. Costs2 , fees3; taxes4 : (as defined5) apply.')]).passed).toBe(true);

      // Negative controls: punctuation dropped, changed, doubled, or moved before the number; a split that is not
      // right after a footnote number; the number lost with the punctuation kept.
      for (const wrong of [
        'The Closing1 Costs2 , fees3 ; taxes4 : (as defined5 ) apply.',
        'The Closing1 , Costs2 , fees3 ; taxes4 : (as defined5 ) apply.',
        'The Closing1 . Costs2 , fees3 : taxes4 : (as defined5 ) apply.',
        'The Closing1 . . Costs2 , fees3 ; taxes4 : (as defined5 ) apply.',
        'The Closing.1 Costs2 , fees3 ; taxes4 : (as defined5 ) apply.',
        'The Closing1 . Costs2 , fees3 ; taxes4 : (as defined5 apply.',
        'The Clos ing1. Costs2 , fees3 ; taxes4 : (as defined5 ) apply.',
        'The Closing . Costs2 , fees3 ; taxes4 : (as defined5 ) apply.',
      ]) {
        expect(comparePdfWords(source, [body(wrong)]).passed, wrong).toBe(false);
      }
      expect(comparePdfWords(source, [body(split, 'The Price6 ,')]).passed).toBe(false);
      expect(comparePdfWords(source, [body(split, 'The Price6')]).passed).toBe(false);
      // A footnote that holds a cross-reference followed by punctuation must keep it.
      expect(comparePdfWords(source, [body(split).replace('Section 1; nothing', 'Section 1 nothing')]).passed).toBe(false);

      // Only the occurrence the alignment places on the reference is joined: text that merely looks like a split
      // reference, in the body or the footer, is read as it is.
      const note = '{% footnote id="a" %}Note.{% /footnote %}';
      const literalSpaced = projectSourceText(['Closing1 . Closing{% fnref id="a" /%}.', '', note].join('\n'));
      expect(comparePdfWords(literalSpaced, ['Closing1 . Closing1. 1 Note.'])).toMatchObject({ passed: true, knownGenerated: { markSplits: [] } });
      expect(comparePdfWords(literalSpaced, ['Closing1 . Closing1 . 1 Note.'])).toMatchObject({ passed: true, knownGenerated: { markSplits: [{ page: 1, words: 'Closing1 .' }] } });
      const literalWhole = projectSourceText(['Closing1. Closing{% fnref id="a" /%}.', '', note].join('\n'));
      expect(comparePdfWords(literalWhole, ['Closing1. Closing1 . 1 Note.']).passed).toBe(true);
      expect(comparePdfWords(literalWhole, ['Closing1 . Closing1. 1 Note.']).passed).toBe(false);
      const footer = projectSourceText(['---', 'footer: Closing1 .', '---', '', 'The Closing{% fnref id="a" /%}.', '', note].join('\n'));
      expect(comparePdfWords(footer, ['Closing1 . The Closing1 . 1 Note.'])).toMatchObject({ passed: true, knownGenerated: { footerRegions: ['Closing1 .'] } });
      expect(comparePdfWords(footer, ['Closing1. The Closing1 . 1 Note.']).passed).toBe(false);

      // The reference may come first, and a standalone piece may match nearby source text.
      const referenceFirst = projectSourceText(['Closing{% fnref id="a" /%}. Closing1 .', '', note].join('\n'));
      expect(comparePdfWords(referenceFirst, ['Closing1 . Closing1 . 1 Note.'])).toMatchObject({ passed: true, knownGenerated: { markSplits: [{ page: 1, words: 'Closing1 .' }] } });
      expect(comparePdfWords(referenceFirst, ['Closing1. Closing1 . 1 Note.']).passed).toBe(true);
      expect(comparePdfWords(referenceFirst, ['Closing1 . Closing1. 1 Note.']).passed).toBe(false);
      const referenceThenWhole = projectSourceText(['Closing{% fnref id="a" /%}. Closing1.', '', note].join('\n'));
      expect(comparePdfWords(referenceThenWhole, ['Closing1 . Closing1. 1 Note.']).passed).toBe(true);
      expect(comparePdfWords(referenceThenWhole, ['Closing1 . Closing1 . 1 Note.']).passed).toBe(false);
      const parenthesis = projectSourceText(['((see Closing{% fnref id="a" /%}) ) applies.', '', note].join('\n'));
      expect(comparePdfWords(parenthesis, ['((see Closing1 ) ) applies. 1 Note.']).passed).toBe(true);
      expect(comparePdfWords(parenthesis, ['((see Closing1 ) applies. 1 Note.']).passed).toBe(false);
      // A list label spelled like a run of a reference word's pieces ("2." in "Escrow12.") is compared like any other word.
      const labels = projectSourceText(['Escrow{% fnref id="a" /%}{% fnref id="b" /%}.', '', '1. First', '2. Second', '', note, '', '{% footnote id="b" %}Other.{% /footnote %}'].join('\n'));
      expect(comparePdfWords(labels, ['Escrow12. 1. First 2. Second 1 Note. 2 Other.']).passed).toBe(true);
      expect(comparePdfWords(labels, ['Escrow12 . 1. First 2. Second 1 Note. 2 Other.']).passed).toBe(true);
      expect(comparePdfWords(labels, ['Escrow1 2. 1. First 2. Second 1 Note. 2 Other.']).passed).toBe(true);
      expect(comparePdfWords(labels, ['Escrow12. 1. First 2 . Second 1 Note. 2 Other.']).passed).toBe(false);
      // Literal text at the head of a page, taken first for a repeated table header, is compared the same way.
      const headed = projectSourceText(['Closing{% fnref id="a" /%}.', '', '{% table %}', '* Closing1.', '---', '* Row', '{% /table %}', '', 'After', '', 'Closing1. tail', '', note].join('\n'));
      expect(comparePdfWords(headed, ['Closing1 . Closing1. Row After 1 Note.', 'Closing1. tail']).passed).toBe(true);
      expect(comparePdfWords(headed, ['Closing1 . Closing1. Row After 1 Note.', 'Closing1 . tail']).passed).toBe(false);
      // The report shows a missing reference word as written and the tokens read as printed.
      expect(comparePdfWords(literalSpaced, ['Closing1 . Closing1 , 1 Note.'])).toMatchObject({ passed: false, missing: [{ words: 'Closing1.' }], unexplainedExtra: [{ words: 'Closing1 ,' }] });

      // A justified line exported without space glyphs can also end in a word broken after its footnote number;
      // the layout text supplies the spaces, and the number's break is joined as above.
      const justified = projectSourceText(['The Closing{% fnref id="a" /%}. applies.', '', note].join('\n'));
      expect(comparePdfWords(justified, ['TheClosing1 . applies. 1 Note.'], ['The Closing1. applies. 1 Note.'])).toMatchObject({
        passed: true,
        knownGenerated: { joinedLines: [{ page: 1, words: 'The Closing1' }], markSplits: [{ page: 1, words: 'Closing1 .' }] },
      });
      expect(comparePdfWords(justified, ['TheClosing1. applies. 1 Note.'], ['The Closing1. applies. 1 Note.']).passed).toBe(true);
      expect(comparePdfWords(justified, ['TheClosing1 , applies. 1 Note.'], ['The Closing1, applies. 1 Note.']).passed).toBe(false);
      expect(comparePdfWords(justified, ['TheClosing1 . applies. 1 Note.']).passed).toBe(false);
    },
  );

  test.openspec('[SDX-MDOC-FOOTNOTE-10] the PDF word check rejoins a note word LibreOffice wraps inside the foot area')(
    'Scenario: the PDF word check rejoins a note word LibreOffice wraps inside the foot area',
    async () => {
      // Issue 1779: "Fully-Diluted" wrapped right after its hyphen inside a note, and "8.01(a)(i)" right before its
      // second parenthesis. pdftotext -raw ends one line with "Fully-" and starts the next with "Diluted".
      const source = projectSourceText([
        '---', 'footer: Draft', 'page-numbers: true', '---', '',
        'Alpha clause{% fnref id="a" /%} applies.', '',
        '{% page-break /%}', '',
        'Beta clause{% fnref id="b" /%} applies.', '',
        '{% footnote id="a" %}For purposes of deriving the Fully-Diluted Common Share Number (see Sections 8.01(a)(i) and 8.02).{% /footnote %}', '',
        '{% footnote id="b" %}Second note.{% /footnote %}',
      ].join('\n'));
      const page1 = (area: string) => `Draft\n1\nAlpha clause1\napplies.\n1\n${area}\n`;
      const wrapped = 'For purposes of deriving the Fully-\nDiluted Common Share Number (see Sections 8.01(a)\n(i) and 8.02).';
      const page2 = 'Draft\n2\nBeta clause2\napplies.\n2\nSecond note.\n';
      expect(comparePdfWords(source, [page1(wrapped), page2])).toMatchObject({
        passed: true,
        missing: [],
        unexplainedExtra: [],
        footnoteMismatches: [],
        knownGenerated: {
          footnoteAreas: ['1 For purposes of deriving the Fully- Diluted Common Share Number (see Sections 8.01(a) (i) and 8.02).', '2 Second note.'],
          wrappedHyphens: [{ page: 1, words: 'Fully- Diluted' }, { page: 1, words: '8.01(a) (i)' }],
        },
      });
      // The note's words read unwrapped pass as before and list no join.
      expect(comparePdfWords(source, [page1(wrapped.replace('Fully-\n', 'Fully-').replace('8.01(a)\n', '8.01(a)')), page2])).toMatchObject({ passed: true, knownGenerated: { wrappedHyphens: [] } });
      // A note continued onto the next page still matches after the join, and the notes after it are still read
      // from their pages' foot areas.
      const continued = comparePdfWords(source, [page1('For purposes of deriving the Fully-\nDiluted Common Share'), 'Draft\n2\nBeta clause2\napplies.\nNumber (see Sections 8.01(a)(i) and 8.02).\n2\nSecond note.\n']);
      expect(continued).toMatchObject({ passed: true, footnoteMismatches: [], knownGenerated: { wrappedHyphens: [{ page: 1, words: 'Fully- Diluted' }] } });

      // Negative controls: a changed word after the wrap, a hyphen followed by a space before the line end, a hyphen
      // in the middle of a line, a wrap spelling a word the note does not hold, a stray hyphen where the note has a
      // space, a lost wrapped piece, and a note word wrapped from one page's foot area onto the next page's.
      const fails = (area: string, second = page2) => {
        const result = comparePdfWords(source, [page1(area), second]);
        expect(result.passed).toBe(false);
        expect(result.footnoteMismatches).toContainEqual(expect.objectContaining({ note: 1 }));
      };
      fails(wrapped.replace('Diluted', 'Dilluted'));
      fails(wrapped.replace('Fully-\n', 'Fully- \n'));
      fails(wrapped.replace('Fully-\n', 'Fully-\n '));
      fails(wrapped.replace('Fully-\n', 'Fully-\n\n'));
      fails(wrapped.replace('Fully-\n', 'Fully- '));
      fails(wrapped.replace('8.01(a)\n(i)', '8.01(a)\n(ii)'));
      fails(wrapped.replace('Fully-\nDiluted', 'Fully-\n\nDiluted').replace('Fully-', 'Fully'));
      fails(wrapped.replace('Fully-\nDiluted', 'Fully-\n'));
      const spaced = projectSourceText(['---', 'footer: Draft', 'page-numbers: true', '---', '', 'Alpha clause{% fnref id="a" /%} applies.', '', '{% footnote id="a" %}For purposes of deriving the Fully Diluted Common Share Number.{% /footnote %}'].join('\n'));
      expect(comparePdfWords(spaced, ['Draft\n1\nAlpha clause1\napplies.\n1\nFor purposes of deriving the Fully Diluted Common Share Number.\n']).passed).toBe(true);
      expect(comparePdfWords(spaced, ['Draft\n1\nAlpha clause1\napplies.\n1\nFor purposes of deriving the Fully-\nDiluted Common Share Number.\n']).passed).toBe(false);
      fails('For purposes of deriving the Fully-', 'Draft\n2\nBeta clause2\napplies.\nDiluted Common Share Number (see Sections 8.01(a)(i) and 8.02).\n2\nSecond note.\n');

      // A page's last body words can spell the words its continued area opens with, exactly or wrapped. The area
      // read first takes them; the comparison is then repeated with that page's area at a later start that also
      // spells to the page end, and passes.
      const continuation = (body: string, note: string) => projectSourceText(['Alpha{% fnref id="n" /%} ends.', '', '{% page-break /%}', '', body, '', '{% page-break /%}', '', 'Omega ends.', '', `{% footnote id="n" %}Start ${note} End.{% /footnote %}`].join('\n'));
      // [body source, note words after "Start", page 2 text, page 2 area, page 3 area before "End.", joins on page 2]
      const page2Cases: Array<[string, string, string, string, string, string[]]> = [
        ['Fully- Diluted', 'Fully-Diluted Fully-Diluted', 'Fully- Diluted\nFully-Diluted', 'Fully-Diluted', 'Fully-Diluted', []],
        ['Fully- Diluted', 'Fully-Diluted Fully-Diluted', 'Fully-\nDiluted\nFully-Diluted', 'Fully-Diluted', 'Fully-Diluted', []],
        ['Fully- Diluted', 'Fully-Diluted Fully-Diluted', 'Fully-\nDiluted\nFully-\nDiluted', 'Fully- Diluted', 'Fully-Diluted', ['Fully- Diluted']],
        ['Echo Fully- Diluted', 'Echo Fully-Diluted Echo Fully-Diluted', 'Echo Fully-\nDiluted\nEcho Fully-Diluted', 'Echo Fully-Diluted', 'Echo Fully-Diluted', []],
        ['Echo Fully-Diluted', 'Echo Fully-Diluted Echo Fully-Diluted', 'Echo Fully-Diluted\nEcho Fully-Diluted', 'Echo Fully-Diluted', 'Echo Fully-Diluted', []],
      ];
      for (const [body, note, page2, area2, rest, joins] of page2Cases) {
        expect(comparePdfWords(continuation(body, note), ['Alpha1 ends.\n1\nStart\n', `${page2}\n`, `Omega ends.\n${rest} End.\n`]), page2).toMatchObject({
          passed: true,
          missing: [],
          unexplainedExtra: [],
          knownGenerated: { footnoteAreas: ['1 Start', area2, `${rest} End.`], wrappedHyphens: joins.map((words) => ({ page: 2, words })) },
        });
      }
      // Every reading still needs every word: a changed body word, a lost note word, a changed later note word.
      const repeated = continuation('Fully- Diluted', 'Fully-Diluted Fully-Diluted');
      expect(comparePdfWords(repeated, ['Alpha1 ends.\n1\nStart\n', 'Fully-\nDilated\nFully-Diluted\n', 'Omega ends.\nFully-Diluted End.\n']).passed).toBe(false);
      expect(comparePdfWords(repeated, ['Alpha1 ends.\n1\nStart\n', 'Fully-\nDiluted\n', 'Omega ends.\nFully-Diluted End.\n']).passed).toBe(false);
      expect(comparePdfWords(repeated, ['Alpha1 ends.\n1\nStart\n', 'Fully-\nDiluted\nFully-Diluted\n', 'Omega ends.\nFully-Dilated End.\n']).passed).toBe(false);

      // A page holding only body words that a join lets spell the continuation passes as it did before footnote
      // joins (the reading with no join in any area), and so do two pages that each need a later area start.
      const pageBreak = '\n\n{% page-break /%}\n\n';
      const spread = (bodies: string[], note: string) => projectSourceText(`${['Alpha{% fnref id="n" /%} ends.', ...bodies].join(pageBreak)}\n\n{% footnote id="n" %}${note}{% /footnote %}`);
      const bodyOnly = comparePdfWords(spread(['Fully- Diluted', 'Omega ends.'], 'Start Fully-Diluted End.'), ['Alpha1 ends.\n1\nStart', 'Fully-\nDiluted', 'Omega ends.\nFully-Diluted End.']);
      expect(bodyOnly).toMatchObject({ passed: true, knownGenerated: { footnoteAreas: ['1 Start', '', 'Fully-Diluted End.'], wrappedHyphens: [] } });
      const twoPages = comparePdfWords(spread(['Fully- Diluted', 'Fully- Diluted', 'Omega ends.'], 'Start Fully-Diluted Fully-Diluted Fully-Diluted End.'), ['Alpha1 ends.\n1\nStart', 'Fully-\nDiluted\nFully-Diluted', 'Fully-\nDiluted\nFully-Diluted', 'Omega ends.\nFully-Diluted End.']);
      expect(twoPages).toMatchObject({ passed: true, knownGenerated: { footnoteAreas: ['1 Start', 'Fully-Diluted', 'Fully-Diluted', 'Fully-Diluted End.'] } });
      expect(comparePdfWords(spread(['Fully- Diluted', 'Fully- Diluted', 'Omega ends.'], 'Start Fully-Diluted Fully-Diluted Fully-Diluted End.'), ['Alpha1 ends.\n1\nStart', 'Fully-\nDiluted\nFully-Diluted', 'Fully-\nDilated\nFully-Diluted', 'Omega ends.\nFully-Diluted End.']).passed).toBe(false);

      // A page holding only such body words, with a real wrap in the continuation on the next page: the page is read
      // with an empty area while joins stay on elsewhere. A changed letter in the continuation still fails.
      const mixedSource = spread(['Fully- Diluted', 'Omega ends.'], 'Start Fully-Diluted End.');
      expect(comparePdfWords(mixedSource, ['Alpha1 ends.\n1\nStart', 'Fully-\nDiluted', 'Omega ends.\nFully-\nDiluted End.'])).toMatchObject({
        passed: true,
        knownGenerated: { footnoteAreas: ['1 Start', '', 'Fully- Diluted End.'], wrappedHyphens: [{ page: 3, words: 'Fully- Diluted' }] },
      });
      expect(comparePdfWords(mixedSource, ['Alpha1 ends.\n1\nStart', 'Fully-\nDiluted', 'Omega ends.\nFully-\nDilated End.']).passed).toBe(false);
      // Fifteen pages whose areas hold real joins come first, and only the page before the last needs another start:
      // the repeats start nearest the first page with unexplained extra words, so the budget reaches it.
      const decoys = Array.from({ length: 15 }, (_, index) => `Body${index}.`);
      const terms = decoys.map((_, index) => `Word${index}-Tail`);
      const lateSource = spread([...decoys, 'Fully- Diluted', 'Omega ends.'], `Start ${terms.map((term) => `${term} ${term}`).join(' ')} Fully-Diluted Fully-Diluted End.`);
      const latePages = ['Alpha1 ends.\n1\nStart', ...decoys.map((body, index) => `${body}\n${terms[index]!.replace('-', '-\n')}\n${terms[index]}`), 'Fully-\nDiluted\nFully-Diluted', 'Omega ends.\nFully-\nDiluted End.'];
      expect(comparePdfWords(lateSource, latePages)).toMatchObject({ passed: true, missing: [], unexplainedExtra: [] });
      expect(comparePdfWords(lateSource, latePages.map((page, index) => (index === 16 ? page.replace('Diluted\nFully', 'Dilated\nFully') : page))).passed).toBe(false);

      // Another start must open a raw line, as a real foot area does: a word the note lost, printed twice at the end
      // of the body on one line, fails, while the same words with the second one opening the next line pass.
      const twice = spread(['Beta Act', 'Omega ends.'], 'Start Act Act End.');
      expect(comparePdfWords(twice, ['Alpha1 ends.\n1\nStart', 'Beta Act\nAct', 'Omega ends.\nAct End.'])).toMatchObject({ passed: true, knownGenerated: { footnoteAreas: ['1 Start', 'Act', 'Act End.'] } });
      expect(comparePdfWords(twice, ['Alpha1 ends.\n1\nStart', 'Beta Act Act', 'Omega ends.\nAct End.']).passed).toBe(false);

      // A body word wrapped across a page break, with a note at the foot of the first page: what sets the note apart
      // from the body's last line does not matter, since the word goes on on the next page.
      const crossing = projectSourceText(['Alpha{% fnref id="a" /%} ends. The parties will re-evaluate the plan.', '', '{% footnote id="a" %}Separate note.{% /footnote %}'].join('\n'));
      for (const separator of ['\n', '\n\n', '\n ']) {
        expect(comparePdfWords(crossing, [`Alpha1 ends. The parties will re-${separator}1\nSeparate note.\n`, 'evaluate the plan.\n']), JSON.stringify(separator))
          .toMatchObject({ passed: true, knownGenerated: { wrappedHyphens: [{ page: 1, words: 're- evaluate' }] } });
      }
    },
  );

  test.openspec('[SDX-MDOC-FOOTNOTE-06] the round trip checks where each reference sits against the source')(
    'Scenario: the round trip checks where each reference sits against the source',
    async () => {
      const source = 'Alpha beta{% fnref id="a" /%} gamma.\n\n{% footnote id="a" %}Note words.{% /footnote %}';
      const clean = await createDocumentFromMarkdoc(source);
      expect(clean.certificate.checks.roundTrip.footnotes?.references).toEqual({ passed: true, mismatches: [], negativeControlDetected: true });

      // A lowering defect that moves the reference and projects the moved place consistently still fails.
      const moved = await verificationFailure(createDocumentFromMarkdoc(source, {
        transformLowering(lowering) {
          const paragraph = lowering.spec.sections[0]!.blocks[0] as ParagraphSpec;
          paragraph.runs = [...paragraph.runs.filter((run) => run.kind === 'footnote'), ...paragraph.runs.filter((run) => run.kind !== 'footnote')];
          lowering.projection.footnoteReferences[0]!.offset = 0;
          return lowering;
        },
      }));
      expect(moved.checks.readback.passed).toBe(true);
      expect(moved.checks.footnotes.passed).toBe(true);
      expect(moved.checks.roundTrip.footnotes?.references.mismatches).toEqual([{ note: 1, expected: 'paragraph 1: Alpha beta‸ gamma.', actual: 'paragraph 1: ‸Alpha beta gamma.' }]);

      // Two notes with the same text: swapping where they are referenced is still caught.
      const twins = 'One{% fnref id="a" /%} two{% fnref id="b" /%}.\n\n{% footnote id="a" %}Same.{% /footnote %}\n\n{% footnote id="b" %}Same.{% /footnote %}';
      expect((await createDocumentFromMarkdoc(twins)).certificate.passed).toBe(true);
      const bunched = await verificationFailure(createDocumentFromMarkdoc(twins, {
        transformLowering(lowering) {
          const paragraph = lowering.spec.sections[0]!.blocks[0] as ParagraphSpec;
          const notes = paragraph.runs.filter((run) => run.kind === 'footnote');
          const text = paragraph.runs.filter((run) => run.kind !== 'footnote');
          paragraph.runs = [text[0]!, ...notes, ...text.slice(1)];
          lowering.projection.footnoteReferences[1]!.offset = 3;
          return lowering;
        },
      }));
      expect(bunched.checks.roundTrip.footnotes?.references.mismatches).toEqual([{ note: 2, expected: 'paragraph 1: One two‸.', actual: 'paragraph 1: One‸ two.' }]);

      // Moving a reference into another paragraph with the same text, at the same offset, is caught: the
      // paragraph occurrence is part of the place. Likewise between table cells with the same text.
      const note = '\n\n{% footnote id="a" %}Note words.{% /footnote %}';
      const twinParagraphs = `Alpha{% fnref id="a" /%} beta.\n\nAlpha beta.${note}`;
      expect((await createDocumentFromMarkdoc(twinParagraphs)).certificate.passed).toBe(true);
      const elsewhere = await verificationFailure(createDocumentFromMarkdoc(twinParagraphs, {
        transformLowering(lowering) {
          const blocks = lowering.spec.sections[0]!.blocks as ParagraphSpec[];
          moveReference(blocks[0]!, blocks[1]!, 5);
          lowering.projection.footnoteReferences[0]!.paragraph = 1;
          return lowering;
        },
      }));
      expect(elsewhere.checks.readback.passed).toBe(true);
      expect(elsewhere.checks.roundTrip.footnotes?.references.mismatches).toEqual([{ note: 1, expected: 'paragraph 1: Alpha‸ beta.', actual: 'paragraph 2: Alpha‸ beta.' }]);
      const twinCells = `{% table %}\n* Heading\n---\n* Alpha{% fnref id="a" /%} beta.\n---\n* Alpha beta.\n{% /table %}${note}`;
      expect((await createDocumentFromMarkdoc(twinCells)).certificate.passed).toBe(true);
      const otherCell = await verificationFailure(createDocumentFromMarkdoc(twinCells, {
        transformLowering(lowering) {
          const table = lowering.spec.sections[0]!.blocks.find((block) => block.kind === 'table')!;
          const cell = (row: number) => table.rows[row]!.cells[0]!.blocks[0] as ParagraphSpec;
          moveReference(cell(1), cell(2), 5);
          lowering.projection.footnoteReferences[0]!.paragraph += 1;
          return lowering;
        },
      }));
      expect(otherCell.checks.readback.passed).toBe(true);
      expect(otherCell.checks.roundTrip.footnotes?.references.mismatches).toEqual([{ note: 1, expected: 'paragraph 2: Alpha‸ beta.', actual: 'paragraph 3: Alpha‸ beta.' }]);

      // A literal caret in the source does not let a moved reference compare equal: places are compared field by field.
      const caret = `Alpha‸{% fnref id="a" /%} beta.${note}`;
      expect((await createDocumentFromMarkdoc(caret)).certificate.passed).toBe(true);
      const acrossCaret = await verificationFailure(createDocumentFromMarkdoc(caret, {
        transformLowering(lowering) {
          const paragraph = lowering.spec.sections[0]!.blocks[0] as ParagraphSpec;
          moveReference(paragraph, paragraph, 5);
          lowering.projection.footnoteReferences[0]!.offset = 5;
          return lowering;
        },
      }));
      expect(acrossCaret.checks.roundTrip.footnotes?.references.passed).toBe(false);
    },
  );

  test.openspec('[SDX-MDOC-FOOTNOTE-08] every footnote reference in the source is placed in the DOCX')(
    'Scenario: every footnote reference in the source is placed in the DOCX',
    async () => {
      const source = 'Alpha{% fnref id="a" /%} beta{% fnref id="b" /%}.\n\n{% footnote id="a" %}First.{% /footnote %}\n\n{% footnote id="b" %}Second.{% /footnote %}';
      const clean = await createDocumentFromMarkdoc(source);
      expect(clean.certificate.checks.footnotes).toMatchObject({ passed: true, notes: 2, references: { expected: 2, actual: 2, mismatches: [], negativeControlDetected: true } });
      expect((await createDocumentFromMarkdoc('No notes.')).certificate.checks.footnotes.references).toEqual({ expected: 0, actual: 0, mismatches: [], negativeControlDetected: 'not applicable' });

      // A lowering that drops a reference and its note, and projects the loss consistently, passes the read-back
      // comparison with its own projection; the source's tag inventory still fails the build.
      const dropped = await verificationFailure(createDocumentFromMarkdoc(source, {
        transformLowering(lowering) {
          const paragraph = lowering.spec.sections[0]!.blocks[0] as ParagraphSpec;
          const last = paragraph.runs.map((run) => run.kind).lastIndexOf('footnote');
          paragraph.runs = paragraph.runs.filter((_, index) => index !== last);
          lowering.projection.footnoteReferences.pop();
          lowering.projection.footnotes.pop();
          return lowering;
        },
      }));
      expect(dropped.checks.readback.passed).toBe(true);
      expect(dropped.checks.footnotes).toMatchObject({
        passed: false,
        references: { expected: 2, actual: 1, mismatches: ['source tags 2 footnote reference(s); the DOCX places 1 w:footnoteReference element(s)'], negativeControlDetected: true },
      });
    },
  );

  conforming.openspec('[SDX-MDOC-FOOTNOTE-05] created footnotes survive import and compile')(
    'Scenario: created footnotes survive import and compile',
    async () => {
      const created = await createDocumentFromMarkdoc(ANNOTATED_SOURCE);
      const imported = await importDocxToMarkdoc(created.docx);
      const annotations = imported.markdoc.split('\n').filter((line) => line.includes('source-presentation="footnote"'));
      expect(annotations).toHaveLength(3);
      const compiled = await compileMarkdoc(imported.anchoredSource, imported.markdoc, { annotationPresentation: { unspecified: { as: 'preserve' } } });
      const view = async (docx: Buffer) => (await (await DocxDocument.load(docx)).getFootnotes())
        .map((note) => ({ number: note.displayNumber, paragraphs: note.paragraphs.map((paragraph) => [paragraph.style, paragraph.tagged_text]) }));
      const before = await view(created.docx);
      expect(before.map((note) => note.paragraphs.map(([style]) => style))).toEqual([['FootnoteText', 'FootnoteText'], ['FootnoteText'], ['FootnoteText']]);
      expect(await view(compiled.tracked)).toEqual(before);

      // Complex-script bold and italic twins are admitted only where they change nothing: on complex-script
      // text (Devanagari, Thai) import fails closed rather than dropping them.
      for (const [text, twin, admitted] of [['Hello', 'bCs', true], ['Hello', 'iCs', true], ['नमस्ते', 'bCs', false], ['สวัสดี', 'iCs', false], ['مرحبا', 'bCs', false]] as const) {
        const plain = await createDocumentFromMarkdoc(`Body{% fnref id="a" /%}.\n\n{% footnote id="a" %}${text}{% /footnote %}`);
        const zip = await JSZip.loadAsync(plain.docx);
        const xml = await zip.file('word/footnotes.xml')!.async('string');
        const run = `<w:t xml:space="preserve">${text}</w:t>`;
        expect(xml).toContain(run);
        zip.file('word/footnotes.xml', xml.replace(run, `<w:rPr><w:${twin}/></w:rPr>${run}`));
        const result = await importDocxToMarkdoc(await zip.generateAsync({ type: 'nodebuffer' })).then(() => 'imported', (error: { code?: string }) => error.code);
        expect(result, `${twin} on ${text}`).toBe(admitted ? 'imported' : 'ANNOTATION_IMPORT_UNSUPPORTED');
      }
    },
  );
  test.openspec('[SDX-MDOC-FOOTNOTE-11] the PDF word check reads the foot areas on after a note paragraph LibreOffice dropped')(
    'Scenario: the PDF word check reads the foot areas on after a note paragraph LibreOffice dropped',
    async () => {
      // Issue 1837: LibreOffice can leave one paragraph of a long note out of the PDF. The check must report that
      // paragraph as missing from its note and still read every later note from its page's foot area, so the body
      // words after it align.
      const note = (n: number, which: string) => `Note ${n} ${which} words of the note here`;
      const source = projectSourceText([
        '---', 'footer: Draft', 'page-numbers: true', '---', '',
        'Alpha clause{% fnref id="a" /%} applies.', '',
        'Beta clause{% fnref id="b" /%} applies.', '',
        '{% page-break /%}', '',
        'Gamma clause{% fnref id="c" /%} applies.', '',
        ...['a', 'b', 'c'].flatMap((id, index) => [`{% footnote id="${id}" %}`, note(index + 1, 'first'), '', note(index + 1, 'second'), '', note(index + 1, 'third'), '{% /footnote %}', '']),
      ].join('\n'));
      const PARAGRAPHS = ['first', 'second', 'third'];
      const area = (n: number, dropped: string[] = []) => [String(n), ...PARAGRAPHS.filter((which) => !dropped.includes(which)).map((which) => note(n, which))].join('\n');
      const page1 = (areas: string, body = 'Alpha clause1\napplies.\nBeta clause2\napplies.') => `Draft\n1\n${body}\n${areas}\n`;
      const page2 = (areas: string, body = 'Gamma clause3\napplies.') => `Draft\n2\n${body}\n${areas}\n`;
      const lost = (n: number, page: number, words: string) => ({ note: n, page, reason: 'these words of the note are not in the page foot areas', words });
      const fullAreas = [`${area(1)}\n${area(2)}`, area(3)].map((text) => text.replaceAll('\n', ' '));
      expect(comparePdfWords(source, [page1(`${area(1)}\n${area(2)}`), page2(area(3))])).toMatchObject({ passed: true, footnoteMismatches: [], knownGenerated: { footnoteAreas: fullAreas } });

      // A paragraph dropped in the middle, at the start or at the end of a note: only it is reported, by note and
      // page, and the later notes are read from their foot areas (the body aligns, with nothing missing or extra).
      const dropped = (pages: string[], mismatches: object[]) => {
        const result = comparePdfWords(source, pages);
        expect(result).toMatchObject({ passed: false, alignment: 'complete', missing: [], unexplainedExtra: [] });
        expect(result.footnoteMismatches).toEqual(mismatches);
        return result;
      };
      const middle = dropped([page1(`${area(1, ['second'])}\n${area(2)}`), page2(area(3))], [lost(1, 1, note(1, 'second'))]);
      expect(middle.knownGenerated.footnoteAreas[1]).toBe(fullAreas[1]);
      dropped([page1(`${area(1, ['first'])}\n${area(2)}`), page2(area(3))], [lost(1, 1, note(1, 'first'))]);
      dropped([page1(`${area(1, ['third'])}\n${area(2)}`), page2(area(3))], [lost(1, 1, note(1, 'third'))]);
      dropped([page1(`${area(1)}\n${area(2)}`), page2(area(3, ['third']))], [lost(3, 2, note(3, 'third'))]);
      // Note 2 runs on to page 2 and loses its middle paragraph at the break: the rest of it opens page 2's area.
      const split = [page1(`${area(1)}\n2\n${note(2, 'first')}`), page2(`${note(2, 'third')}\n${area(3)}`)];
      expect(dropped(split, [lost(2, 1, note(2, 'second'))]).knownGenerated.footnoteAreas).toEqual([`${area(1)} 2 ${note(2, 'first')}`.replaceAll('\n', ' '), `${note(2, 'third')} ${area(3)}`.replaceAll('\n', ' ')]);
      // Note 2 runs on to page 2, where its first paragraph ends and its second is lost.
      dropped([page1(`${area(1)}\n2\nNote 2`), page2(`first words of the note here\n${note(2, 'third')}\n${area(3)}`)], [lost(2, 2, note(2, 'second'))]);

      // Negative controls. A changed word in a later note is reported, as the word lost and the word in its place:
      const changed = comparePdfWords(source, [page1(`${area(1, ['second'])}\n${area(2)}`), page2(area(3).replace('Note 3 second words', 'Note 3 second wards'))]);
      expect(changed.footnoteMismatches).toEqual([
        lost(1, 1, note(1, 'second')),
        lost(3, 2, 'words'),
        { note: 3, page: 2, reason: 'these words in the page foot area are not in the note', words: 'wards' },
      ]);
      // A note dropped entirely, with no deferral to the next page, is reported whole, on the page it belongs to:
      dropped([page1(area(1)), page2(area(3))], [lost(2, 1, area(2).replaceAll('\n', ' '))]);
      // Body text is never read as a note: a stray body line stays an extra body word, outside the foot area.
      const stray = comparePdfWords(source, [page1(`${area(1, ['second'])}\n${area(2)}`, 'Alpha clause1\napplies.\nBeta clause2\napplies.\nstray body words'), page2(area(3))]);
      expect(stray).toMatchObject({ passed: false, missing: [], unexplainedExtra: [{ words: 'stray body words' }], footnoteMismatches: [lost(1, 1, note(1, 'second'))] });
      expect(stray.knownGenerated.footnoteAreas[0]).not.toContain('stray');
      // A body line that spells the opening words of the lost paragraph stays a body word: the words a run skips
      // with nothing in their place must open a paragraph, as LibreOffice drops whole ones.
      const opening = comparePdfWords(source, [split[0]!, page2(`${note(2, 'third')}\n${area(3)}`, 'Gamma clause3\napplies.\nNote 2 second words')]);
      expect(opening).toMatchObject({ passed: false, alignment: 'complete', missing: [], unexplainedExtra: [{ words: 'Note 2 second words' }] });
      expect(opening.footnoteMismatches).toEqual([lost(2, 1, note(2, 'second'))]);
      // A body too different to align is still over budget, also when a body line opening it spells a note's start.
      const junk = Array.from({ length: 2200 }, (_, index) => `junk${index}`).join(' ');
      expect(comparePdfWords(source, [page1(`${area(1, ['second'])}\n${area(2)}`), page2(area(3), junk)])).toMatchObject({ passed: false, alignment: 'over-budget' });
      const imitation = comparePdfWords(source, [page1(`${area(1, ['second'])}\n${area(2)}`), page2(area(3, ['second']), `Gamma clause3\napplies.\n3\nNote 3 first words\n${junk}`)]);
      expect(imitation).toMatchObject({ passed: false, alignment: 'over-budget' });
      expect(imitation.footnoteMismatches).toEqual([lost(1, 1, note(1, 'second')), lost(3, 2, note(3, 'second'))]);

      // A page holding nothing but the rest of a note that lost a paragraph is read as a foot area, and a note lost
      // whole is reported on the page of its reference.
      const short = projectSourceText(['Alpha{% fnref id="a" /%}.', '', 'Beta{% fnref id="b" /%}.', '', '{% footnote id="a" %}', 'first stable words', '', 'lost paragraph', '', 'tail words remain', '', 'final lines survive', '{% /footnote %}', '', '{% footnote id="b" %}red green blue{% /footnote %}'].join('\n'));
      const continued = comparePdfWords(short, ['Alpha1.\n1 first stable words\n', 'tail words remain\n', 'Beta2.\nfinal lines survive\n2 red green blue\n']);
      expect(continued).toMatchObject({ passed: false, missing: [], unexplainedExtra: [], knownGenerated: { footnoteAreas: ['1 first stable words', 'tail words remain', 'final lines survive 2 red green blue'] } });
      expect(continued.footnoteMismatches).toEqual([lost(1, 1, 'lost paragraph')]);
      const wholeLater = comparePdfWords(short, ['Alpha1.\n1 first stable words\nlost paragraph\ntail words remain\nfinal lines survive\n', 'Beta2.\n']);
      expect(wholeLater.footnoteMismatches).toEqual([lost(2, 2, '2 red green blue')]);
      // A note's opening printed in the body and again in the foot area: the area, below the body, opens at the later
      // one, so a lost paragraph longer than the body's edit budget cannot hide the body text after the first.
      const lostLong = Array.from({ length: 2206 }, (_, index) => `lost${index}`).join(' ');
      const repeated = projectSourceText(['Alpha{% fnref id="a" /%}.', '', 'Beta{% fnref id="b" /%}.', '', '1 first stable words', '', 'body sentinel', '', '{% footnote id="a" %}', 'first stable words', '', lostLong, '', 'tail words remain', '{% /footnote %}', '', '{% footnote id="b" %}red green blue{% /footnote %}'].join('\n'));
      const tail = '1 first stable words\ntail words remain\n2 red green blue\n';
      expect(comparePdfWords(repeated, [`Alpha1. Beta2.\n1 first stable words\nbody sentinel\n${tail}`])).toMatchObject({ passed: false, alignment: 'complete', missing: [], unexplainedExtra: [] });
      expect(comparePdfWords(repeated, [`Alpha1. Beta2.\n1 first stable words\nbody sentinel\n${junk}\n${tail}`])).toMatchObject({ passed: false, alignment: 'over-budget' });
      // A note whose own later paragraph repeats its number and opening words (raw text of a real LibreOffice render
      // with the second paragraph removed): that later printing is read as the note's own words, not as the opening.
      const ownRepeat = projectSourceText(['Alpha{% fnref id="a" /%} applies.', '', 'Beta{% fnref id="b" /%} applies.', '', '{% footnote id="a" %}', 'first stable words', '', 'unique omitted paragraph', '', '1 first stable words', '', 'tail words remain', '{% /footnote %}', '', '{% footnote id="b" %}red green blue{% /footnote %}'].join('\n'));
      const ownRepeatRead = comparePdfWords(ownRepeat, ['Alpha1\napplies.\nBeta2\napplies.\n1\nfirst stable words\n1 first stable words\ntail words remain\n2\nred green blue\n']);
      expect(ownRepeatRead).toMatchObject({ passed: false, alignment: 'complete', missing: [], unexplainedExtra: [] });
      expect(ownRepeatRead.footnoteMismatches).toEqual([lost(1, 1, 'unique omitted paragraph')]);
      // The same opening printed in the body, with the lost paragraph ending in it (raw text of a real render): the
      // reading that keeps the body whole and loses one paragraph explains more words than the one that takes the
      // body's printing as the note's opening, and so is kept; past the edit budget, the body is still over budget.
      const bodyOpening = (lostWords: string) => projectSourceText(['Alpha{% fnref id="a" /%} applies.', '', 'Beta{% fnref id="b" /%} applies.', '', '1 first stable words', '', 'body sentinel', '', '{% footnote id="a" %}', 'first stable words', '', `${lostWords} 1 first stable words`, '', 'tail words remain', '{% /footnote %}', '', '{% footnote id="b" %}red green blue{% /footnote %}'].join('\n'));
      const imitationPage = (inserted: string) => `Alpha1\napplies.\nBeta2\napplies.\n1 first stable words\nbody sentinel\n${inserted}1\nfirst stable words\ntail words remain\n2\nred green blue\n`;
      const imitated = comparePdfWords(bodyOpening('unique omitted paragraph'), [imitationPage('')]);
      expect(imitated).toMatchObject({ passed: false, alignment: 'complete', missing: [], unexplainedExtra: [] });
      expect(imitated.footnoteMismatches).toEqual([lost(1, 1, 'unique omitted paragraph 1 first stable words')]);
      expect(comparePdfWords(bodyOpening(lostLong), [imitationPage(`${junk}\n`)])).toMatchObject({ passed: false, alignment: 'over-budget' });
      // Body errors spread over pages, under the edit budget on each page but over it in all, with a body line
      // imitating the opening of a note that lost a long paragraph: still over budget.
      const spread = (imitate: boolean) => {
        const filler = (label: string, length: number) => Array.from({ length }, (_, index) => `${label}${index}`).join(' ');
        const bodyLines: string[] = [];
        const noteBlocks: string[] = [];
        const pages: string[] = [];
        for (let page = 0; page < 3; page += 1) {
          const n = page * 2 + 1;
          bodyLines.push(`Clause{% fnref id="a${page}" /%} applies. Schedule{% fnref id="b${page}" /%} follows.`);
          noteBlocks.push(`{% footnote id="a${page}" %}\nfirst stable words${page === 0 ? `\n\n${filler('omitted', 704)}` : ''}\n\ntail words remain\n{% /footnote %}`, `{% footnote id="b${page}" %}red green blue{% /footnote %}`);
          pages.push(`Clause${n} applies. Schedule${n + 1} follows.\n${imitate && page === 0 ? `${n} first stable words\n` : ''}${filler('junk', 700)}\n${n}\nfirst stable words\ntail words remain\n${n + 1}\nred green blue\n`);
        }
        return comparePdfWords(projectSourceText([...bodyLines, ...noteBlocks].join('\n\n')), pages);
      };
      expect(spread(true)).toMatchObject({ passed: false, alignment: 'over-budget' });
      expect(spread(false)).toMatchObject({ passed: false, alignment: 'over-budget' });
      // A short note with a changed word after a lost paragraph is still read from its foot area, and an extra token
      // after a note read whole is reported against that note.
      const three = projectSourceText(['Alpha{% fnref id="a" /%}.', '', 'Beta{% fnref id="b" /%}. Gamma{% fnref id="c" /%}.', '', '{% footnote id="a" %}', 'first stable words', '', 'lost paragraph', '{% /footnote %}', '', '{% footnote id="b" %}red green blue{% /footnote %}', '', '{% footnote id="c" %}gold silver bronze{% /footnote %}'].join('\n'));
      const teal = comparePdfWords(three, ['Alpha1.\n1 first stable words\n', 'Beta2. Gamma3.\n2 red green teal\n3 gold silver bronze\n']);
      expect(teal).toMatchObject({ passed: false, missing: [], unexplainedExtra: [] });
      expect(teal.footnoteMismatches).toEqual([lost(1, 1, 'lost paragraph'), lost(2, 2, 'blue'), { note: 2, page: 2, reason: 'these words in the page foot area are not in the note', words: 'teal' }]);
      const trailing = comparePdfWords(projectSourceText(['Alpha{% fnref id="a" /%}.', '', 'Beta{% fnref id="b" /%}.', '', '{% footnote id="a" %}first stable words{% /footnote %}', '', '{% footnote id="b" %}red green blue{% /footnote %}'].join('\n')), ['Alpha1.\n1 first stable words\nextra\n', 'Beta2.\n2 red green blue\n']);
      expect(trailing.footnoteMismatches).toEqual([{ note: 1, page: 1, reason: 'these words in the page foot area are not in the note', words: 'extra' }]);
    },
  );
});

const realTools = defaultPdfRenderTools();
const describeWithLibreOffice = realTools.resolve('soffice') && realTools.resolve('pdftotext') ? describe : describe.skip;

describeWithLibreOffice('Traceability: footnotes in a real LibreOffice PDF', () => {
  test.openspec('[SDX-MDOC-FOOTNOTE-04] a real LibreOffice PDF with a note spanning pages passes the word check')(
    'Scenario: a real LibreOffice PDF with a note spanning pages passes the word check',
    async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'sdx-create-footnotes-'));
      try {
        const guidance = Array.from({ length: 80 }, (_, index) => `Guidance sentence ${index + 1} explains how to adapt the clause.`).join(' ');
        const filler = Array.from({ length: 12 }, (_, index) => [`Filler paragraph ${index + 1} keeps the body text going.`, '']).flat();
        const file = path.join(dir, 'annotated.mdoc');
        await writeFile(file, [
          '---', 'footer: Annotated Draft', 'page-numbers: true', '---', '',
          '# ANNOTATED FORM', '',
          ...filler,
          'The Buyer shall pay{% fnref id="pay" /%} at Closing.', '',
          `{% footnote id="pay" %}${guidance}{% /footnote %}`, '',
          'The Seller shall deliver{% fnref id="deliver" /%} the Shares.', '',
          '{% footnote id="deliver" %}', 'A **short** note.', '', 'Its *second* paragraph.', '{% /footnote %}',
        ].join('\n'));
        const result = await runCreateCommand([file, path.join(dir, 'out'), '--require-pdf']);
        expect(result.summary).toContain('footnotes ok (2 notes, 2 references; negative controls ok)');
        expect(result.pdf).toMatchObject({ status: 'passed', words: { passed: true, missing: [], unexplainedExtra: [], footnoteMismatches: [] } });
        const areas = (result.pdf as { pageCount: number; words: { knownGenerated: { footnoteAreas: string[] } } });
        expect(areas.pageCount).toBeGreaterThanOrEqual(2);
        // The long note starts on page 1 and continues at the foot of page 2.
        expect(areas.words.knownGenerated.footnoteAreas[0]).toMatch(/^1 Guidance sentence 1 /u);
        expect(areas.words.knownGenerated.footnoteAreas[1]).toMatch(/^\S/u);
        expect(areas.words.knownGenerated.footnoteAreas[1]).not.toMatch(/^1 /u);

        // A note referenced from the last paragraph runs on to a page with no body text; a note in a repeated
        // header row (LibreOffice repeats the row without the number) and one in a row split across pages.
        const tail = path.join(dir, 'tail.mdoc');
        await writeFile(tail, [
          '---', 'footer: Draft', 'page-numbers: true', '---', '',
          ...filler.slice(0, 8),
          'The final clause{% fnref id="tail" /%} ends the body.', '',
          `{% footnote id="tail" %}${guidance} ${guidance}{% /footnote %}`,
        ].join('\n'));
        const continued = await runCreateCommand([tail, path.join(dir, 'out'), '--require-pdf']);
        expect(continued.pdf).toMatchObject({ status: 'passed', words: { passed: true, footnoteMismatches: [] } });
        const continuedAreas = (continued.pdf as { words: { knownGenerated: { footnoteAreas: string[] } } }).words.knownGenerated.footnoteAreas;
        expect(continuedAreas.length).toBeGreaterThanOrEqual(2);
        expect(continuedAreas.at(-1)).toMatch(/^[^1]/u);

        const rows = Array.from({ length: 70 }, (_, index) => ['---', `* Holder ${index + 1}`, `* Description ${index + 1} ordinary terms apply.`]).flat();
        const words = (prefix: string) => Array.from({ length: 150 }, (_, index) => `${prefix}${index}`).join(' ');
        const tables = path.join(dir, 'tables.mdoc');
        await writeFile(tables, [
          '---', 'footer: Draft', 'page-numbers: true', '---', '', '# TABLE', '',
          '{% table widths="30,70" %}', '* Holder{% fnref id="holder" /%}', '* Description', ...rows, '{% /table %}', '',
          '{% footnote id="holder" %}Holders as of the record date.{% /footnote %}', '',
          'A row split across pages:', '',
          '{% table %}', '* L', '* R', '---', `* ${words('left')}{% fnref id="split" /%}`, `* ${words('right')}`, '{% /table %}', '',
          '{% footnote id="split" %}Split row note.{% /footnote %}', '', 'After.',
        ].join('\n'));
        const table = await runCreateCommand([tables, path.join(dir, 'out'), '--require-pdf']);
        expect(table.pdf).toMatchObject({ status: 'passed', words: { passed: true, footnoteMismatches: [], knownGenerated: { repeatedTableHeaders: expect.arrayContaining([{ page: 2, table: 0 }]) } } });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );

  test.openspec('[SDX-MDOC-FOOTNOTE-09] a real LibreOffice PDF that sets notes on the page after their references passes the word check')(
    'Scenario: a real LibreOffice PDF that sets notes on the page after their references passes the word check',
    async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'sdx-create-deferred-notes-'));
      try {
        // The shape of issue 1778: sixty long paragraphs, each ending in a reference to a long note. LibreOffice 26.2
        // sets some notes (11 and 40 here) whole on the next page when the reference falls in a page's last lines.
        let seed = 1;
        const vocabulary = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda'.split(' ');
        const text = (count: number) => Array.from({ length: count }, () => vocabulary[(seed = (seed * 1103515245 + 12345) % 2147483648) % vocabulary.length]).join(' ');
        const body: string[] = [];
        const notes: string[] = [];
        for (let n = 1; n <= 60; n += 1) {
          body.push(`Paragraph ${n} ${text(120)}.{% fnref id="f${n}" /%}`, '');
          notes.push(`{% footnote id="f${n}" %}Note ${n} ${text(160)}.{% /footnote %}`, '');
        }
        const file = path.join(dir, 'notes.mdoc');
        await writeFile(file, ['---', 'title: Synthetic', 'page-numbers: true', '---', '', ...body, ...notes].join('\n'));
        const profile = path.join(dir, 'profile.json');
        await writeFile(profile, JSON.stringify({ font: 'Times New Roman', sizePt: 12, justify: true }));
        const result = await runCreateCommand([file, path.join(dir, 'out'), '--require-pdf', '--style-profile', profile]);
        expect(result.pdf).toMatchObject({ status: 'passed', words: { passed: true, missing: [], unexplainedExtra: [], footnoteMismatches: [] } });
        const { deferredNotes } = (result.pdf as { words: PdfWordComparison }).words.knownGenerated;
        expect(deferredNotes.length).toBeGreaterThan(0);
        for (const { referencePage, notePage } of deferredNotes) expect(notePage).toBe(referencePage + 1);
        expect(result.summary).toMatch(/on the page after (?:its|their) reference/u);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );

  test.openspec('[SDX-MDOC-FOOTNOTE-10] a real LibreOffice PDF of a note wrapped at its hyphen passes the word check')(
    'Scenario: a real LibreOffice PDF of a note wrapped at its hyphen passes the word check',
    async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'sdx-create-note-hyphen-'));
      try {
        // The issue 1779 repro: with twelve leading words the note wraps as "... deriving the Fully-" then "Diluted
        // Common Share Number." in LibreOffice 26.2. Controls: a space for the hyphen, and five more leading words so
        // the line does not break at the hyphen. Where LibreOffice breaks depends on its version, so the wrap itself
        // is asserted only when the raw text shows it.
        const profile = path.join(dir, 'p.json');
        await writeFile(profile, JSON.stringify({ font: 'Times New Roman', sizePt: 12, justify: true }));
        const sourceFor = (lead: number, term: string) => [
          '---', 'title: Synthetic', 'page-numbers: true', '---', '',
          'Paragraph 0 refers to the share number.{% fnref id="f0" /%}', '',
          `{% footnote id="f0" %}${Array.from({ length: lead }, () => 'lorem').join(' ')} for purposes of deriving the ${term} Common Share Number.{% /footnote %}`,
        ].join('\n');
        const pdftotext = realTools.resolve('pdftotext')!;
        const create = async (name: string, lead: number, term: string, tools?: PdfRenderTools) => {
          const file = path.join(dir, `${name}.mdoc`);
          await writeFile(file, sourceFor(lead, term));
          return runCreateCommand([file, path.join(dir, 'out'), '--require-pdf', '--style-profile', profile], tools ? { renderTools: tools } : {});
        };
        const wrapsAtHyphen = (name: string) => /Fully-\nDiluted/u.test(execFileSync(pdftotext, ['-raw', path.join(dir, 'out', `${name}.pdf`), '-'], { encoding: 'utf8' }));
        const wrapped = await create('wrapped', 12, 'Fully-Diluted');
        expect(wrapped.pdf).toMatchObject({ status: 'passed', words: { passed: true, missing: [], unexplainedExtra: [], footnoteMismatches: [] } });
        if (wrapsAtHyphen('wrapped')) expect(wrapped.pdf).toMatchObject({ words: { knownGenerated: { wrappedHyphens: [{ page: 1, words: 'Fully- Diluted' }] } } });
        expect((await create('spaced', 12, 'Fully Diluted')).pdf).toMatchObject({ status: 'passed', words: { passed: true, knownGenerated: { wrappedHyphens: [] } } });
        const unwrapped = await create('unwrapped', 17, 'Fully-Diluted');
        expect(unwrapped.pdf).toMatchObject({ status: 'passed', words: { passed: true } });
        if (!wrapsAtHyphen('unwrapped')) expect(unwrapped.pdf).toMatchObject({ words: { knownGenerated: { wrappedHyphens: [] } } });

        // Negative control on the real render: the wrapped word changed in its text layer fails.
        const changed: PdfRenderTools = {
          resolve: (name) => realTools.resolve(name),
          async run(command, args) {
            const ran = await realTools.run(command, args);
            return command === pdftotext ? { ...ran, stdout: ran.stdout.replaceAll('Diluted', 'Dilated') } : ran;
          },
        };
        await expect(create('changed', 12, 'Fully-Diluted', changed)).rejects.toMatchObject({ code: 'CREATION_PDF_WORDS_MISMATCH' });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );

  test.openspec('[SDX-MDOC-FOOTNOTE-07] a real LibreOffice PDF of references followed by punctuation passes the word check')(
    'Scenario: a real LibreOffice PDF of references followed by punctuation passes the word check',
    async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'sdx-create-fnref-punctuation-'));
      try {
        const file = path.join(dir, 'punctuation.mdoc');
        await writeFile(file, [
          '---', 'title: Footnote Punctuation', 'footer: Draft', 'page-numbers: true', '---', '',
          'The parties will complete the Closing{% fnref id="a" /%}. Each party bears its own costs{% fnref id="b" /%}, except as stated; the Buyer pays the fees{% fnref id="c" /%}; the Seller pays the taxes{% fnref id="d" /%}: transfer taxes only (as defined{% fnref id="e" /%}) apply.', '',
          '1. The Purchase Price{% fnref id="f" /%}. {% #price %}', '2. The Escrow{% fnref id="g" /%}, held by the agent.', '',
          '{% table %}', '* Term', '* Meaning', '---', '* Cap{% fnref id="h" /%}.', '* The limit (see note{% fnref id="i" /%}).', '{% /table %}', '',
          '{% footnote id="a" %}The Closing occurs on the Closing Date (see Section {% xref to="price" /%}).{% /footnote %}', '',
          '{% footnote id="b" %}Including counsel fees.{% /footnote %}', '',
          '{% footnote id="c" %}Fees as in Section {% xref to="price" /%}; nothing else.{% /footnote %}', '',
          '{% footnote id="d" %}Taxes: as in Section {% xref to="price" /%}: only these.{% /footnote %}', '',
          '{% footnote id="e" %}Defined below.{% /footnote %}', '',
          '{% footnote id="f" %}Subject to adjustment.{% /footnote %}', '',
          '{% footnote id="g" %}Escrow terms, see Section {% xref to="price" /%}, apply.{% /footnote %}', '',
          '{% footnote id="h" %}The cap.{% /footnote %}', '',
          '{% footnote id="i" %}The limit note.{% /footnote %}',
        ].join('\n'));
        const result = await runCreateCommand([file, path.join(dir, 'out'), '--require-pdf']);
        expect(result.pdf).toMatchObject({ status: 'passed', words: { passed: true, missing: [], unexplainedExtra: [], footnoteMismatches: [] } });
        // Whatever this LibreOffice and pdftotext split, every split joined back is a reference followed by punctuation.
        const splits = (result.pdf as { words: PdfWordComparison }).words.knownGenerated.markSplits;
        for (const { words } of splits) expect(words).toMatch(/^\S*\d [.,;:)]+$/u);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );
  test.openspec('[SDX-MDOC-FOOTNOTE-11] a real LibreOffice PDF that lost a note paragraph is reported precisely and publishes under --pdf-words warn')(
    'Scenario: a real LibreOffice PDF that lost a note paragraph is reported precisely and publishes under --pdf-words warn',
    async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'sdx-create-dropped-note-paragraph-'));
      try {
        // The issue 1837 repro, smaller: legal headings, a page-numbered table of contents, and paragraphs that each
        // reference a note of three paragraphs. A stand-in for LibreOffice removes the second paragraph of note 5
        // from word/footnotes.xml before the real LibreOffice renders, as LibreOffice did on its own in a long form.
        let seed = 7;
        const vocabulary = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda'.split(' ');
        const text = (count: number) => Array.from({ length: count }, () => vocabulary[(seed = (seed * 1103515245 + 12345) % 2147483648) % vocabulary.length]).join(' ');
        const lines = ['---', 'title: Synthetic', 'heading-numbers: legal', 'page-numbers: true', '---', '', '{% toc page-numbers=true /%}', ''];
        const notes: string[] = [];
        const lostParagraph = `Note 5 second ${text(50)}.`;
        for (let n = 1; n <= 9; n += 1) {
          if (n % 3 === 1) lines.push(`## Topic ${(n + 2) / 3}`, '');
          lines.push(`Paragraph ${n} ${text(60)}.{% fnref id="f${n}" /%}`, '');
          notes.push(`{% footnote id="f${n}" %}`, `Note ${n} first ${text(50)}.`, '', n === 5 ? lostParagraph : `Note ${n} second ${text(50)}.`, '', `Note ${n} third ${text(50)}.`, '{% /footnote %}', '');
        }
        const file = path.join(dir, 'notes.mdoc');
        await writeFile(file, [...lines, ...notes].join('\n'));
        const dropping: PdfRenderTools = {
          resolve: (name) => realTools.resolve(name),
          async run(command, args) {
            if (command === realTools.resolve('soffice')) {
              const docx = args.at(-1)!;
              const zip = await JSZip.loadAsync(await readFile(docx));
              const xml = await zip.file('word/footnotes.xml')!.async('string');
              const at = xml.indexOf('Note 5 second');
              const open = Math.max(xml.lastIndexOf('<w:p>', at), xml.lastIndexOf('<w:p ', at));
              const close = xml.indexOf('</w:p>', at) + '</w:p>'.length;
              zip.file('word/footnotes.xml', `${xml.slice(0, open)}${xml.slice(close)}`);
              await writeFile(docx, await zip.generateAsync({ type: 'nodebuffer' }));
            }
            return realTools.run(command, args);
          },
        };
        const lostReport = { note: 5, reason: 'these words of the note are not in the page foot areas', words: lostParagraph };

        // The control passes; by default the lost paragraph refuses the build, named as missing from note 5.
        const control = await runCreateCommand([file, path.join(dir, 'control'), '--require-pdf', '--pdf-words', 'warn']);
        expect(control.warnings).toEqual([]);
        expect(control.pdf).toMatchObject({ status: 'passed', words: { passed: true } });
        const refused = await runCreateCommand([file, path.join(dir, 'refused'), '--require-pdf'], { renderTools: dropping }).then(() => undefined, (caught: Error & { code?: string }) => caught);
        expect(refused).toMatchObject({ code: 'CREATION_PDF_WORDS_MISMATCH' });
        expect(refused!.message).toContain('1 footnote text mismatch(es); first: note 5: these words of the note are not in the page foot areas.');
        const report = JSON.parse(await readFile(path.join(dir, 'refused', 'notes.failed-verification.json'), 'utf8'));
        expect(report.details.words).toMatchObject({ alignment: 'complete', missing: [], unexplainedExtra: [], footnoteMismatches: [expect.objectContaining(lostReport)] });
        expect(report.details.words.footnoteMismatches).toHaveLength(1);

        // Under --pdf-words warn it publishes, lists the lost paragraph and caches every contents page number.
        const warned = await runCreateCommand([file, path.join(dir, 'warned'), '--require-pdf', '--pdf-words', 'warn'], { renderTools: dropping });
        expect(warned.warnings.map((warning) => warning.code)).toEqual(['PDF_WORDS_MISMATCH']);
        expect(warned.warnings[0]!.message).toContain(`these words of the note are not in the page foot areas "${lostParagraph}"`);
        const certificate = JSON.parse(await readFile(warned.outputs.certificate, 'utf8'));
        expect(certificate.pdf.words.footnoteMismatches).toEqual([expect.objectContaining(lostReport)]);
        expect(certificate.pdf.tableOfContentsPages.passed).toBe(true);
        expect(certificate.pdf.tableOfContentsPages.entries).toHaveLength(3);
        for (const entry of certificate.pdf.tableOfContentsPages.entries) expect(entry.cached).toBe(entry.printed);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    240_000,
  );
});

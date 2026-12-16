import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import type { PdfWordBox } from '../pdf/plain-render.js';
import { defaultPdfRenderTools, type PdfRenderTools } from '../pdf/tools.js';
import { runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc, type CreationCertificate } from './create.js';
import type { CreationLowering } from './lower.js';
import { PAGE_NUMBER_FIELD, comparePdfWords, compareParagraphs, listMarker, projectSourceText, type SourceBodyEntry, type SourceProjection } from './oracle.js';

const TEST_FEATURE = 'add-markdoc-document-creation';
const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Issue 1185 independent round-trip oracle',
  severity: 'critical',
});

/** Every construct in the grammar, synthetic text only. */
const FULL_SOURCE = [
  '---',
  'footer: Confidential Draft',
  'page-numbers: true',
  '---',
  '',
  '# WRITTEN CONSENT',
  '',
  '{% center %}**Board of Directors**{% /center %}',
  '',
  'The directors adopt these resolutions effective {% fill %}Effective Date{% /fill %}; "[t]he Plan" [sic] stays literal.',
  '',
  '## Approval',
  '',
  '1. RESOLVED, that the Plan is *approved*.',
  '   1. The Plan reserves {% fill %}Number{% /fill %} shares.',
  '',
  '{% table widths="50,50" %}',
  '* Holder',
  '* Shares',
  '---',
  '* Holder One',
  '* 1,000',
  '{% /table %}',
  '',
  '> Quoted resolution text.',
  '',
  'A line that breaks\\',
  'onto a second line.',
  '',
  '{% legend %}[Signature page follows.]{% /legend %}',
  '',
  '{% section footer="Signature Page" /%}',
  '',
  '{% signer name="Jane Roe, Director" date="Date: ________" /%}',
].join('\n');

async function verificationFailure(promise: Promise<unknown>): Promise<CreationCertificate> {
  const error = await promise.then(() => undefined, (caught: unknown) => caught as { code?: string; details?: unknown });
  expect(error?.code).toBe('CREATION_VERIFICATION_FAILED');
  return error!.details as CreationCertificate;
}

/**
 * A lowering bug simulated consistently: the same corruption is applied to the
 * DocumentSpec AND to its own projection, so the read-back check (which
 * compares the DOCX against that projection) cannot see it.
 */
function corrupt(edit: (json: string) => string): (lowering: CreationLowering) => CreationLowering {
  return (lowering) => ({
    ...lowering,
    spec: JSON.parse(edit(JSON.stringify(lowering.spec))),
    projection: JSON.parse(edit(JSON.stringify(lowering.projection))),
  });
}

/** Drop every body block (paragraph or table cell paragraph) whose text contains `needle`, from spec and projection alike. */
function dropParagraph(needle: string): (lowering: CreationLowering) => CreationLowering {
  const keep = (block: unknown) => !JSON.stringify(block).includes(needle);
  return (lowering) => ({
    ...lowering,
    spec: { ...lowering.spec, sections: lowering.spec.sections.map((section) => ({ ...section, blocks: section.blocks.filter(keep) })) },
    projection: {
      ...lowering.projection,
      paragraphs: lowering.projection.paragraphs.filter((paragraph) => !paragraph.includes(needle)),
      layouts: lowering.projection.layouts.filter((_, index) => !lowering.projection.paragraphs[index]!.includes(needle)),
    },
  });
}

describe('Traceability: independent round-trip oracle for created documents', () => {
  test.openspec('[SDX-MDOC-CREATE-11] the created DOCX re-imports to the source text, with negative controls')(
    'Scenario: the created DOCX re-imports to the source text, with negative controls',
    async () => {
      const { certificate } = await createDocumentFromMarkdoc(FULL_SOURCE);
      const roundTrip = certificate.checks.roundTrip;
      expect(roundTrip.passed).toBe(true);
      expect(roundTrip.body.mismatches).toEqual([]);
      expect(roundTrip.negativeControls).toEqual({ deletedWord: true, deletedParagraph: true, deletedTableCell: true, deletedFooterText: true });
      expect(roundTrip.footers.map((footer) => [footer.section, footer.passed])).toEqual([[0, true], [1, true]]);
      expect(roundTrip.footers[0]!.comparison!.knownGenerated).toEqual(['page number field rendered as "1"']);
      expect(roundTrip.normalization).toMatch(/NFC/);

      // The expected side comes from the Markdoc text alone.
      const projection = projectSourceText(FULL_SOURCE);
      expect(projection.body.map((entry) => entry.text)).toContain('The directors adopt these resolutions effective [Effective Date]; "[t]he Plan" [sic] stays literal.');
      expect(projection.body.filter((entry) => entry.cell).map((entry) => entry.text)).toEqual(['Holder', 'Shares', 'Holder One', '1,000']);
      expect(projection.footers).toEqual([['Confidential Draft', PAGE_NUMBER_FIELD], ['Signature Page']]);
      expect(projection.body.find((entry) => entry.text.includes('Holder One'))!.line).toBe(21);
    },
  );

  test.openspec('[SDX-MDOC-CREATE-11] a lowering that drops content from both the spec and its projection fails the round trip')(
    'Scenario: a lowering that drops content from both the spec and its projection fails the round trip',
    async () => {
      // Dropped paragraph: the old read-back passes, the round trip names the paragraph and its source line.
      let certificate = await verificationFailure(createDocumentFromMarkdoc(FULL_SOURCE, { transformLowering: dropParagraph('Quoted resolution text.') }));
      expect(certificate.checks.readback.passed).toBe(true);
      expect(certificate.checks.roundTrip.passed).toBe(false);
      expect(certificate.checks.roundTrip.body.mismatches).toEqual([{ kind: 'missing', expected: 'Quoted resolution text.', expectedIndex: 10, line: 25 }]);

      // Dropped word: reported as a changed paragraph with the missing word span and its context.
      certificate = await verificationFailure(createDocumentFromMarkdoc(FULL_SOURCE, { transformLowering: corrupt((json) => json.replaceAll('reserves ', '')) }));
      expect(certificate.checks.readback.passed).toBe(true);
      const changed = certificate.checks.roundTrip.body.mismatches[0]!;
      expect(changed).toMatchObject({ kind: 'changed', line: 15, missingWords: [{ words: 'reserves', before: 'The Plan', after: '[Number] shares.' }], extraWords: [] });

      // Dropped table cell.
      certificate = await verificationFailure(createDocumentFromMarkdoc(FULL_SOURCE, { transformLowering: corrupt((json) => json.replaceAll('Holder One', '')) }));
      expect(certificate.checks.readback.passed).toBe(true);
      expect(certificate.checks.roundTrip.body.mismatches).toEqual([{ kind: 'missing', expected: 'Holder One', expectedIndex: 8, line: 21 }]);

      // Dropped footer text.
      certificate = await verificationFailure(createDocumentFromMarkdoc(FULL_SOURCE, { transformLowering: corrupt((json) => json.replaceAll('Signature Page', 'Signature')) }));
      expect(certificate.checks.footers.passed).toBe(true);
      const footer = certificate.checks.roundTrip.footers[1]!;
      expect(footer).toMatchObject({ section: 1, expected: ['Signature Page'], actual: ['Signature'], passed: false });
      expect(footer.comparison!.mismatches[0]).toMatchObject({ kind: 'changed', missingWords: [{ words: 'Page', before: 'Signature', after: '' }] });
    },
  );

  test.openspec('[SDX-MDOC-CREATE-11] paragraph comparison reports missing, extra and changed paragraphs')(
    'Scenario: paragraph comparison reports missing, extra and changed paragraphs',
    async () => {
      const expected = [{ text: 'One two  three', line: 1 }, { text: 'Repeated.', line: 3 }, { text: 'Repeated.', line: 5 }];
      expect(compareParagraphs(expected, ['One two three', 'Repeated.', 'Repeated.']).passed).toBe(true);
      // A repeated paragraph dropped once is still missing.
      expect(compareParagraphs(expected, ['One two three', 'Repeated.']).mismatches).toEqual([{ kind: 'missing', expected: 'Repeated.', expectedIndex: 2, line: 5 }]);
      expect(compareParagraphs(expected, ['One two three', 'Repeated.', 'Repeated.', 'Surprise.']).mismatches).toEqual([{ kind: 'extra', actual: 'Surprise.', actualIndex: 3 }]);
      // Normalization is whitespace only: case and punctuation still differ.
      expect(compareParagraphs([{ text: 'Approved.' }], ['approved.']).passed).toBe(false);
      expect(compareParagraphs([{ text: 'Approved.' }], ['Approved']).passed).toBe(false);
      expect(compareParagraphs([{ text: PAGE_NUMBER_FIELD }], ['12']).passed).toBe(true);
      expect(compareParagraphs([{ text: PAGE_NUMBER_FIELD }], ['twelve']).passed).toBe(false);
    },
  );

  test.openspec('[SDX-MDOC-CREATE-12] the PDF text layer matches the source word for word')(
    'Scenario: the PDF text layer matches the source word for word',
    async () => {
      const source: SourceProjection = {
        body: [{ text: 'CONSENT' }, { text: 'Confidential terms apply.' }, { text: 'The the Board approves.', marker: '1.' }],
        footers: [['Confidential', PAGE_NUMBER_FIELD]],
      };
      const page1 = 'Confidential\n1\nCONSENT\nConfidential terms apply.\n';
      const page2 = 'Confidential\n2\n1. The the Board approves.\n';
      // Each page starts with its footer region (text, then its own page number); list labels are expected words.
      const clean = comparePdfWords(source, [page1, page2]);
      expect(clean).toMatchObject({ passed: true, alignment: 'complete', missing: [], unexplainedExtra: [], footerMismatches: [], knownGenerated: { footerRegions: ['Confidential 1', 'Confidential 2'], listMarkers: 1, repeatedTableHeaders: [] } });

      // A body word that also appears in the footer is still missing when the body drops it.
      expect(comparePdfWords(source, ['Confidential\n1\nCONSENT\nterms apply.\n', page2])).toMatchObject({ passed: false, missing: [{ words: 'Confidential', before: 'CONSENT', after: 'terms apply. 1. The' }], unexplainedExtra: [] });
      // A repeated word ("The the") dropped once is missing, though the same word survives next to it.
      expect(comparePdfWords(source, [page1, 'Confidential\n2\n1. The Board approves.\n']).missing.map((span) => span.words)).toEqual(['the']);
      // Extra text fails, including footer text duplicated in the body.
      expect(comparePdfWords(source, [page1.replace('apply.', 'apply. Unexpected words'), page2]).unexplainedExtra).toEqual([{ words: 'Unexpected words', before: 'CONSENT Confidential terms apply.', after: '1. The the Board' }]);
      expect(comparePdfWords(source, [page1.replace('CONSENT', 'Confidential CONSENT'), page2]).unexplainedExtra.map((span) => span.words)).toEqual(['Confidential']);
      // A footer missing from a later page, or showing the wrong page number, fails.
      expect(comparePdfWords(source, [page1, '1. The the Board approves.\n']).footerMismatches).toEqual([{ page: 2, section: 0, expected: 'Confidential 2', found: '' }]);
      expect(comparePdfWords(source, [page1, page2.replace('\n2\n', '\n1\n')]).passed).toBe(false);
      // A generated list label cannot stand in for a deleted literal "1." (review P1).
      const literal: SourceProjection = { body: [{ text: 'The number is 1.' }, { text: 'Approved.', marker: '1.' }], footers: [null] };
      expect(comparePdfWords(literal, ['The number is 1.\n1. Approved.\n']).passed).toBe(true);
      expect(comparePdfWords(literal, ['The number is\n1. Approved.\n'])).toMatchObject({ passed: false, missing: [{ words: '1.' }] });
      expect(comparePdfWords(literal, ['The number is 1.\nApproved.\n'])).toMatchObject({ passed: false, missing: [{ words: '1.' }] });
      // A numeric footer is footer text, not the page number, so the PAGE value cannot hide a lost body "1" (review P1).
      const numeric: SourceProjection = { body: [{ text: '1' }, { text: 'TITLE' }, { text: 'Body final.' }], footers: [['123', PAGE_NUMBER_FIELD]] };
      expect(comparePdfWords(numeric, ['123\n1\n1\nTITLE\nBody final.\n']).passed).toBe(true);
      expect(comparePdfWords(numeric, ['123\n1\nTITLE\nBody final.\n'])).toMatchObject({ passed: false, missing: [{ words: '1' }] });
      expect(comparePdfWords({ ...numeric, body: numeric.body.slice(1) }, ['123\n1\nTITLE\nBody final.\n']).passed).toBe(true);
      // The footer region is only ever the head of the page: body text equal to the footer stays body text.
      const edge: SourceProjection = { body: [{ text: 'Terms.' }, { text: 'Confidential' }], footers: [['Confidential', PAGE_NUMBER_FIELD]] };
      expect(comparePdfWords(edge, ['Confidential\n1\nTerms.\nConfidential\n']).passed).toBe(true);
      expect(comparePdfWords(edge, ['Confidential\n1\nTerms.\n'])).toMatchObject({ passed: false, missing: [{ words: 'Confidential' }] });
      expect(comparePdfWords(edge, ['Terms.\nConfidential\n1\n']).passed).toBe(false);

      // Ligatures fold under NFKC; nothing else is normalized.
      expect(comparePdfWords({ body: [{ text: 'final' }], footers: [null] }, ['ﬁnal\n']).passed).toBe(true);
      expect(comparePdfWords({ body: [{ text: 'Final' }], footers: [null] }, ['final\n']).passed).toBe(false);
    },
  );

  test.openspec('[SDX-MDOC-CREATE-12] a justified line exported without spaces still matches, and a real change on it still fails')(
    'Scenario: a justified line exported without spaces still matches, and a real change on it still fails',
    async () => {
      // LibreOffice exported this justified line of the #1239 purchase agreement without space glyphs: pdftotext
      // -raw reads it as one token, while -layout, which places words by glyph position, keeps the spaces (#1242).
      const source: SourceProjection = {
        body: [{ text: '"Purchase Price") shall be an amount equal to (a) the Base Purchase Price, plus (b) the Closing Cash, less (c) the Closing Debt Amount, less (d) the amount, if any.' }],
        footers: [null],
      };
      const page = (line: string) => `"Purchase Price") shall be\n${line}\nless (d) the amount, if any.\n`;
      const spaced = 'an amount equal to (a) the Base Purchase Price, plus (b) the Closing Cash, less (c) the Closing Debt Amount,';
      const joinedLine = spaced.replace(/ /gu, '');
      const joined = comparePdfWords(source, [page(joinedLine)], [page(spaced)]);
      expect(joined).toMatchObject({ passed: true, missing: [], unexplainedExtra: [] });
      expect(joined.knownGenerated.joinedLines).toEqual([{ page: 1, words: spaced }]);
      // Without layout text there is no evidence of the word boundaries, so nothing is split.
      expect(comparePdfWords(source, [page(joinedLine)])).toMatchObject({ passed: false, unexplainedExtra: [{ words: joinedLine }], knownGenerated: { joinedLines: [] } });
      // A spaced line is unchanged.
      expect(comparePdfWords(source, [page(spaced)], [page(spaced)])).toMatchObject({ passed: true, knownGenerated: { joinedLines: [] } });

      // A word really dropped from, added to or moved within the run-together line still fails: the layout text
      // shows the changed line, which is no run of source words, so the token stays whole.
      for (const changed of [
        spaced.replace('Debt ', ''),
        spaced.replace('the Closing Cash', 'the Net Closing Cash'),
        spaced.replace('Closing Debt', 'Debt Closing'),
      ]) {
        const result = comparePdfWords(source, [page(changed.replace(/ /gu, ''))], [page(changed)]);
        expect(result.passed).toBe(false);
        expect(result.knownGenerated.joinedLines).toEqual([]);
        expect(result.unexplainedExtra.map((span) => span.words)).toEqual([changed.replace(/ /gu, '')]);
      }
      // A run-together line that lost a whole word at its edge splits into what it does show, and the word is missing.
      const edge = spaced.replace(/^an /u, '');
      expect(comparePdfWords(source, [page(edge.replace(/ /gu, ''))], [page(edge)])).toMatchObject({ passed: false, missing: [{ words: 'an' }] });

      // Words reordered so that the run-together text is unchanged ("in to into" printed as "into in to") fail:
      // the layout text shows the reordered words, not the source reading.
      const reorder: SourceProjection = { body: [{ text: 'Put in to into place.' }], footers: [null] };
      expect(comparePdfWords(reorder, ['Put\nintointo\nplace.\n'], ['Put into in to place.\n'])).toMatchObject({ passed: false, knownGenerated: { joinedLines: [] } });
      expect(comparePdfWords(reorder, ['Put\nintointo\nplace.\n'], ['Put in to into place.\n'])).toMatchObject({ passed: true, knownGenerated: { joinedLines: [{ page: 1, words: 'in to into' }] } });

      // A token that is also a source word elsewhere is still split when the layout shows the source reading.
      const aside: SourceProjection = { body: [{ text: 'We set a side panel aside today.' }], footers: [null] };
      expect(comparePdfWords(aside, ['We set aside panel aside today.\n'], ['We set a side panel aside today.\n'])).toMatchObject({ passed: true, knownGenerated: { joinedLines: [{ page: 1, words: 'a side' }] } });
      expect(comparePdfWords(aside, ['We set aside panel aside today.\n'], ['We set aside panel aside today.\n'])).toMatchObject({ passed: false, missing: [{ words: 'a side' }] });

      // The reading comes from the token's own page, not its position: a table header set aside at the top of
      // page 2 does not make the paragraph on page 1 ("a bc") the reading of the cell on page 2 ("ab c").
      const header = 'H0 H1 H2 H3 H4 H5 H6 H7 H8 H9';
      const twoPage: SourceProjection = { body: [{ text: 'a bc gap' }, { text: header, cell: true, table: { id: 0, row: 0 } }, { text: 'ab c', cell: true, table: { id: 0, row: 1 } }], footers: [null] };
      expect(comparePdfWords(twoPage, ['a bc gap\n', `${header}\nab c\n`], ['a bc gap\n', `${header}\nab c\n`]).passed).toBe(true);
      expect(comparePdfWords(twoPage, ['a bc gap\n', `${header}\nabc\n`], ['a bc gap\n', `${header}\nab c\n`])).toMatchObject({ passed: true, knownGenerated: { joinedLines: [{ page: 2, words: 'ab c' }] } });
      // Two readings shown on the token's page leave it whole.
      expect(comparePdfWords(twoPage, ['a bc gap\n', `${header}\nabc\n`], ['a bc gap\n', `${header}\nab c a bc\n`]).knownGenerated.joinedLines).toEqual([]);

      // Evidence is counted, not just found: the source reading shown elsewhere on the page, where the raw text
      // shows it too, cannot vouch for a reordered run-together line.
      const twice: SourceProjection = { body: [{ text: 'Put in to into place. Copy in to into again.' }], footers: [null] };
      expect(comparePdfWords(twice, ['Put\nintointo\nplace. Copy in to into again.\n'], ['Put into in to place. Copy in to into again.\n'])).toMatchObject({ passed: false, knownGenerated: { joinedLines: [] } });
      expect(comparePdfWords(twice, ['Put\nintointo\nplace. Copy in to into again.\n'], ['Put in to into place. Copy in to into again.\n'])).toMatchObject({ passed: true, knownGenerated: { joinedLines: [{ page: 1, words: 'in to into' }] } });
      // Two run-together lines on one page need two surplus occurrences.
      expect(comparePdfWords(twice, ['Put\nintointo\nplace. Copy\nintointo\nagain.\n'], ['Put in to into place. Copy into in to again.\n']).passed).toBe(false);
      expect(comparePdfWords(twice, ['Put\nintointo\nplace. Copy\nintointo\nagain.\n'], ['Put in to into place. Copy in to into again.\n']).passed).toBe(true);
      // Layout text with a different page count is not evidence.
      expect(comparePdfWords(twice, ['Put\nintointo\nplace. Copy in to into again.\n'], ['Put in to into place. Copy in to into again.\n', 'extra\n']).passed).toBe(false);

      // A run-together line inside a table row split across pages: the row is rebuilt from the split words.
      const leftWords = Array.from({ length: 10 }, (_, index) => `l${index}`);
      const rightWords = Array.from({ length: 10 }, (_, index) => `r${index}`);
      const rowCell = (text: string, row: number): SourceBodyEntry => ({ text, cell: true, table: { id: 0, row } });
      const rowSource: SourceProjection = { body: [{ text: 'T' }, rowCell('LEFT', 0), rowCell('RIGHT', 0), rowCell(leftWords.join(' '), 1), rowCell(rightWords.join(' '), 1), { text: 'END' }], footers: [null] };
      const rowPages = (left: string) => [`T LEFT RIGHT ${left} ${rightWords.slice(0, 3).join(' ')}\n`, `LEFT RIGHT ${leftWords.slice(4).join(' ')} ${rightWords.slice(3).join(' ')} END\n`];
      expect(comparePdfWords(rowSource, rowPages('l0 l1l2 l3'), rowPages('l0 l1 l2 l3'))).toMatchObject({ passed: true, knownGenerated: { joinedLines: [{ page: 1, words: 'l1 l2' }], splitRows: [{ table: 0, row: 1, pages: [1, 2] }] } });
      expect(comparePdfWords(rowSource, rowPages('l0 l1l2'), rowPages('l0 l1 l2')).passed).toBe(false);

      // A long document whose run-together lines put the first alignment over budget is still recovered, and a
      // real change among them still fails.
      const long = Array.from({ length: 10000 }, (_, index) => `w${index}`);
      const joinedLong = (change: boolean) => long.map((word, index) => (index % 10 === 0 ? `${word}${change && index === 5000 ? 'x' : ''}` : index % 10 === 1 ? `\u0001${word}` : word)).join(' ').replace(/ \u0001/gu, '');
      const longSource: SourceProjection = { body: [{ text: long.join(' ') }], footers: [null] };
      const recovered = comparePdfWords(longSource, [`${joinedLong(false)}\n`], [`${long.join(' ')}\n`]);
      expect(recovered).toMatchObject({ passed: true, alignment: 'complete' });
      expect(recovered.knownGenerated.joinedLines).toHaveLength(1000);
      const changedLong = comparePdfWords(longSource, [`${joinedLong(true)}\n`], [`${long.join(' ').replace('w5000 ', 'w5000x ')}\n`]);
      expect(changedLong).toMatchObject({ passed: false, unexplainedExtra: [{ words: 'w5000xw5001' }] });
      // Over budget, a run-together token that is also a source word elsewhere is still recovered; the literal
      // word keeps its place, because only tokens whose neighbours stand around the reading in the layout split.
      const phrases = Array.from({ length: 700 }, (_, index) => `start${index} a side end${index}`).join(' ');
      const asideSource: SourceProjection = { body: [{ text: `${phrases} Literal aside tail.` }], footers: [null] };
      const asideRaw = (layout: string) => `${layout.replace(/ a side /gu, ' aside ')}\n`;
      const asideLayout = `${phrases} Literal aside tail.`;
      const asideRecovered = comparePdfWords(asideSource, [asideRaw(asideLayout)], [`${asideLayout}\n`]);
      expect(asideRecovered).toMatchObject({ passed: true, alignment: 'complete' });
      expect(asideRecovered.knownGenerated.joinedLines).toHaveLength(700);
      const asideChanged = asideLayout.replace('start350 a side end350', 'start350 a sided end350');
      const changedAside = comparePdfWords(asideSource, [asideRaw(asideLayout).replace('start350 aside end350', 'start350 asided end350')], [`${asideChanged}\n`]);
      expect(changedAside).toMatchObject({ passed: false, unexplainedExtra: [{ words: 'asided' }] });
      expect(changedAside.knownGenerated.joinedLines).toHaveLength(699);
      // A neighbour that is itself a run-together token counts as split once its own claim is certified.
      const adjacent = Array.from({ length: 700 }, (_, index) => `start${index} a side next word end${index}`).join(' ');
      const adjacentSource: SourceProjection = { body: [{ text: `${adjacent} Literal aside tail.` }], footers: [null] };
      const adjacentLayout = `${adjacent} Literal aside tail.`;
      const adjacentRaw = adjacentLayout.replace(/ a side next word /gu, ' aside nextword ');
      const adjacentRecovered = comparePdfWords(adjacentSource, [`${adjacentRaw}\n`], [`${adjacentLayout}\n`]);
      expect(adjacentRecovered).toMatchObject({ passed: true, alignment: 'complete' });
      expect(adjacentRecovered.knownGenerated.joinedLines).toHaveLength(1400);
      const adjacentChangedLayout = adjacentLayout.replace('start350 a side next word', 'start350 a side next wrd');
      const adjacentChanged = comparePdfWords(adjacentSource, [`${adjacentRaw.replace('start350 aside nextword', 'start350 aside nextwrd')}\n`], [`${adjacentChangedLayout}\n`]);
      expect(adjacentChanged.passed).toBe(false);

      // Stated limitation (pinned so the advertised guarantee is not strengthened by accident): evidence is counted
      // per page, so a source reading the layout shows where the raw text placed a single source word can vouch
      // for a reordered run-together line elsewhere on the page.
      const residual: SourceProjection = { body: [{ text: 'Put in to into place. Copy into into again.' }], footers: [null] };
      expect(comparePdfWords(residual, ['Put\nintointo\nplace. Copy into into again.\n'], ['Put into in to place. Copy in to into again.\n'])).toMatchObject({ passed: true, knownGenerated: { joinedLines: [{ page: 1, words: 'in to into' }] } });
    },
    // The coverage-instrumented release run on CI takes over vitest's default 5s here (run 45085600193).
    30_000,
  );

  test.openspec('[SDX-MDOC-CREATE-12] the first line of a justified paragraph that lost only some of its spaces still matches')(
    'Scenario: the first line of a justified paragraph that lost only some of its spaces still matches',
    async () => {
      // Captured from LibreOffice 25.8 and pdftotext 26.04 for the #1291 repro (Letter, default body style):
      // LibreOffice squeezed the gaps on the paragraph's first line, and -raw read some of them back as no space.
      const paragraph = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar iiiiii papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu, and so on to the end of the paragraph.';
      const source: SourceProjection = { body: [{ text: 'Repro' }, { text: paragraph }], footers: [null] };
      const tail = 'romeo sierra tango uniform victor whiskey xray yankee zulu, and so on to the end of the paragraph.';
      const raw = `Repro\nalpha bravo charliedelta echo foxtrot golfhotel india juliet kilolimamikenovemberoscariiiiiipapaquebec\n${tail}\n`;
      const layout = `${' '.repeat(51)}Repro\nalpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar iiiiii papa quebec\n${tail}\n`;
      const result = comparePdfWords(source, [raw], [layout]);
      expect(result).toMatchObject({ passed: true, missing: [], unexplainedExtra: [] });
      expect(result.knownGenerated.joinedLines).toEqual([
        { page: 1, words: 'charlie delta' },
        { page: 1, words: 'golf hotel' },
        { page: 1, words: 'kilo lima mike november oscar iiiiii papa quebec' },
      ]);
      // Without the layout text (v0.25.0 read only -raw) the same PDF fails.
      expect(comparePdfWords(source, [raw])).toMatchObject({ passed: false, knownGenerated: { joinedLines: [] } });
      // A word dropped from a partly run-together line still fails when the layout text shows the drop.
      const dropped = comparePdfWords(source, [raw.replace('golfhotel', 'golf')], [layout.replace('golf hotel', 'golf')]);
      expect(dropped).toMatchObject({ passed: false, missing: [{ words: 'hotel' }] });
    },
  );

  test.openspec('[SDX-MDOC-CREATE-12] a word wrapped after its own hyphen at a line end still matches, and a stray hyphen still fails')(
    'Scenario: a word wrapped after its own hyphen at a line end still matches, and a stray hyphen still fails',
    async () => {
      // Captured from LibreOffice 25.8 and pdftotext 26.04 for the #1289 repro: "re-evaluate" wrapped after its
      // hyphen, so -raw ends one line with "re-" and starts the next with "evaluate".
      const filler = 'Filler words to push the next word to the right margin, adjusted until it wraps there: aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii jjjj kkkk llll mmmm nnnn oooo pppp the committee xxxxxxxxxxxxx may';
      const paragraph = (middle: string) => `${filler} ${middle} the plan at any time.`;
      const source: SourceProjection = { body: [{ text: 'Repro' }, { text: paragraph('re-evaluate') }], footers: [null] };
      const raw = 'Repro\nFiller words to push the next word to the right margin, adjusted until it wraps there: aaaa bbbb cccc dddd\neeee ffff gggg hhhh iiii jjjj kkkk llll mmmm nnnn oooo pppp the committee xxxxxxxxxxxxx may re-\nevaluate the plan at any time.\n';
      const wrapped = comparePdfWords(source, [raw]);
      expect(wrapped).toMatchObject({ passed: true, missing: [], unexplainedExtra: [], knownGenerated: { wrappedHyphens: [{ page: 1, words: 're- evaluate' }] } });
      // The layout text changes nothing here.
      expect(comparePdfWords(source, [raw], [raw])).toMatchObject({ passed: true, knownGenerated: { wrappedHyphens: [{ page: 1, words: 're- evaluate' }], joinedLines: [] } });
      // An unwrapped line is unchanged.
      expect(comparePdfWords(source, [raw.replace('re-\nevaluate', 're-evaluate\n')])).toMatchObject({ passed: true, knownGenerated: { wrappedHyphens: [] } });

      // Negative controls. A stray "re-" with no source word holding it fails.
      const plainSource: SourceProjection = { body: [{ text: 'Repro' }, { text: paragraph('evaluate') }], footers: [null] };
      expect(comparePdfWords(plainSource, [raw])).toMatchObject({ passed: false, missing: [], unexplainedExtra: [{ words: 're-' }], knownGenerated: { wrappedHyphens: [] } });
      // A joined form that differs from the source word fails, whichever side changed.
      for (const changed of ['pre-\nevaluate', 're-\nevaluated', 're-\nvaluate']) {
        const result = comparePdfWords(source, [raw.replace('re-\nevaluate', changed)]);
        expect(result).toMatchObject({ passed: false, missing: [{ words: 're-evaluate' }], knownGenerated: { wrappedHyphens: [] } });
      }
      // A dash followed by a space on one line is a visible gap, not a wrap.
      expect(comparePdfWords(source, [raw.replace('re-\nevaluate the', 're- evaluate the\n')])).toMatchObject({ passed: false, knownGenerated: { wrappedHyphens: [] } });
      // A break without the dash ("re" then "evaluate") is not rejoined, even where the source word has no dash.
      const undashed: SourceProjection = { body: [{ text: 'Repro' }, { text: paragraph('reevaluate') }], footers: [null] };
      expect(comparePdfWords(undashed, [raw.replace('re-\nevaluate', 're\nevaluate')])).toMatchObject({ passed: false, knownGenerated: { wrappedHyphens: [] } });
      // The fragments printed twice: the source word is used once, so the second copy fails.
      expect(comparePdfWords(source, [raw.replace('re-\nevaluate', 're-\nevaluate re-\nevaluate')])).toMatchObject({ passed: false, unexplainedExtra: [{ words: 're- evaluate' }] });
      // A source that really has the two words "re- evaluate" matches them as they are, without a join.
      const twoWords: SourceProjection = { body: [{ text: 'Repro' }, { text: paragraph('re- evaluate') }], footers: [null] };
      expect(comparePdfWords(twoWords, [raw])).toMatchObject({ passed: true, knownGenerated: { wrappedHyphens: [] } });

      // Other dashes and repeated wraps: "state-of-the-art" in a narrow column, and an en dash range.
      const short: SourceProjection = { body: [{ text: 'A state-of-the-art plan for 1990–2000 only.' }], footers: [null] };
      expect(comparePdfWords(short, ['A state-\nof-\nthe-art plan for 1990–\n2000 only.\n'])).toMatchObject({
        passed: true,
        knownGenerated: { wrappedHyphens: [{ page: 1, words: 'state- of- the-art' }, { page: 1, words: '1990– 2000' }] },
      });
      // Every fragment but the last must end its line.
      expect(comparePdfWords(short, ['A state- of-\nthe-art plan for 1990–2000 only.\n']).passed).toBe(false);
      // A word wrapped across a page break is rejoined the same way (#1777), and a changed fragment there still fails.
      expect(comparePdfWords(short, ['A state-of-the-art plan for 1990–\n', '2000 only.\n'])).toMatchObject({ passed: true, knownGenerated: { wrappedHyphens: [{ page: 1, words: '1990– 2000' }] } });
      expect(comparePdfWords(short, ['A state-of-the-art plan for 1990–\n', '2001 only.\n']).passed).toBe(false);

      // A wrap next to a run-together justified line: both are recovered.
      const both: SourceProjection = { body: [{ text: 'alpha bravo charlie may re-evaluate it.' }], footers: [null] };
      expect(comparePdfWords(both, ['alphabravo charlie may re-\nevaluate it.\n'], ['alpha bravo charlie may re-\nevaluate it.\n'])).toMatchObject({
        passed: true,
        knownGenerated: { joinedLines: [{ page: 1, words: 'alpha bravo' }], wrappedHyphens: [{ page: 1, words: 're- evaluate' }] },
      });
      // A fragment that equals the word before it does not confuse the alignment.
      const echo: SourceProjection = { body: [{ text: 'We evaluate and re-evaluate it.' }, { text: 'Then evaluate re-evaluate evaluate.' }], footers: [null] };
      expect(comparePdfWords(echo, ['We evaluate and re-\nevaluate it.\nThen evaluate re-\nevaluate evaluate.\n']).passed).toBe(true);
      // Stated limitation (pinned so the guarantee is not widened by accident): only tokens the first alignment left
      // unplaced are rejoined, so a fragment it matched to the next source word, spelled the same, stays a false failure.
      const placed: SourceProjection = { body: [{ text: 're-evaluate evaluate' }], footers: [null] };
      expect(comparePdfWords(placed, ['re-\nevaluate evaluate\n'])).toMatchObject({ passed: false, missing: [{ words: 're-evaluate' }], knownGenerated: { wrappedHyphens: [] } });
    },
  );

  test.openspec('[SDX-MDOC-CREATE-12] adjacent bracketed alternatives wrapped between the brackets still match, and a changed alternative still fails')(
    'Scenario: adjacent bracketed alternatives wrapped between the brackets still match, and a changed alternative still fails',
    async () => {
      // Shape captured from LibreOffice 26.2 and pdftotext 26.04 for the #1757 repro: "[Sample Seller][the Company]."
      // wrapped between "]" and "[", so the raw text ends one line with "Seller]" and starts the next with "[the".
      const items = 'Item '.repeat(17).trim();
      const alternatives: SourceProjection = { body: [{ text: 'Start.' }, { text: `${items} [Sample Seller][the Company].` }, { text: 'End.' }], footers: [null] };
      const page = (line: string) => `Start.\n${line}\nEnd.\n`;
      const wrapped = comparePdfWords(alternatives, [page(`${items} [Sample Seller]\n[the Company].`)]);
      expect(wrapped).toMatchObject({ passed: true, missing: [], unexplainedExtra: [], knownGenerated: { wrappedHyphens: [{ page: 1, words: 'Seller] [the' }] } });
      // On one line the alternatives match as they are.
      expect(comparePdfWords(alternatives, [page(`${items} [Sample Seller][the Company].`)])).toMatchObject({ passed: true, knownGenerated: { wrappedHyphens: [] } });
      // A word deleted from either alternative still fails.
      expect(comparePdfWords(alternatives, [page(`${items} [Sample Seller]\n[Company].`)])).toMatchObject({ passed: false, knownGenerated: { wrappedHyphens: [] } });
      expect(comparePdfWords(alternatives, [page(`${items} [Seller]\n[the Company].`)])).toMatchObject({ passed: false, knownGenerated: { wrappedHyphens: [] } });
      // A changed alternative does not spell the source word, so it still fails.
      const changed = comparePdfWords(alternatives, [page(`${items} [Sample Buyer]\n[the Company].`)]);
      expect(changed).toMatchObject({ passed: false, missing: [{ words: 'Seller][the' }], knownGenerated: { wrappedHyphens: [] } });
      // The pieces apart by a space on one line are a visible gap, not a wrap.
      expect(comparePdfWords(alternatives, [page(`${items} [Sample Seller] [the Company].`)])).toMatchObject({ passed: false, missing: [{ words: 'Seller][the' }], unexplainedExtra: [{ words: 'Seller] [the' }], knownGenerated: { wrappedHyphens: [] } });
      // Control: alternatives the source spaces apart match on one line and wrapped, with nothing rejoined.
      const spaced: SourceProjection = { body: [{ text: 'Start.' }, { text: `${items} [Sample Seller] [the Company].` }, { text: 'End.' }], footers: [null] };
      expect(comparePdfWords(spaced, [page(`${items} [Sample Seller] [the Company].`)])).toMatchObject({ passed: true, knownGenerated: { wrappedHyphens: [] } });
      expect(comparePdfWords(spaced, [page(`${items} [Sample Seller]\n[the Company].`)])).toMatchObject({ passed: true, knownGenerated: { wrappedHyphens: [] } });
      // ...and the source's spaced form is not satisfied by the PDF joining them.
      expect(comparePdfWords(spaced, [page(`${items} [Sample Seller][the Company].`)]).passed).toBe(false);
    },
  );

  test.openspec('[SDX-MDOC-CREATE-12] a fallback-font glyph read at the end of its raw line matches where its box stands')(
    'Scenario: a fallback-font glyph read at the end of its raw line matches where its box stands',
    async () => {
      // Shape captured from LibreOffice 26.2 and pdftotext 26.04 for the #1806 repro: Times New Roman has no "➔", so
      // LibreOffice draws each arrow in a fallback font after the rest of its line, and -raw prints them there, while
      // -raw -bbox gives every word's box. `boxes` lays each raw line's words out in the order `shown` prints them, on
      // its own row: [raw line, as printed, row].
      const boxes = (lines: ReadonlyArray<readonly [string, string?, number?]>): PdfWordBox[] => lines.flatMap(([raw, shown = raw, row]) => {
        const printed = shown.split(' ');
        const used = new Set<number>();
        return raw.split(' ').filter(Boolean).map((word) => {
          const at = printed.findIndex((other, index) => other === word && !used.has(index));
          used.add(at);
          const y = (row ?? 0) * 20;
          return { word, xMin: at * 10, xMax: at * 10 + 8, yMin: y, yMax: y + 12 };
        });
      });
      const text = 'For more on this topic, see the material in folder 800000-PET ➔ Topics ➔ Misc. Specific Deal Terms ➔ Damages and Limitations.';
      const source: SourceProjection = { body: [{ text }], footers: [null] };
      const raw1 = 'For more on this topic, see the material in folder 800000-PET Topics Misc. Specific Deal ➔ ➔';
      const shown1 = 'For more on this topic, see the material in folder 800000-PET ➔ Topics ➔ Misc. Specific Deal';
      const raw2 = 'Terms Damages and Limitations. ➔';
      const shown2 = 'Terms ➔ Damages and Limitations.';
      const page = `${raw1}\n${raw2}\n`;
      const placedBoxes = boxes([[raw1, shown1, 0], [raw2, shown2, 1]]);
      expect(comparePdfWords(source, [page], undefined, { wordBoxes: [placedBoxes] })).toMatchObject({
        passed: true,
        missing: [],
        unexplainedExtra: [],
        knownGenerated: { movedGlyphs: [{ page: 1, words: raw1, placed: shown1 }, { page: 1, words: raw2, placed: shown2 }] },
      });
      // Read in place already, nothing moves; without boxes the raw order stands and fails.
      expect(comparePdfWords(source, [`${shown1}\n${shown2}\n`], undefined, { wordBoxes: [boxes([[shown1, shown1, 0], [shown2, shown2, 1]])] })).toMatchObject({ passed: true, knownGenerated: { movedGlyphs: [] } });
      expect(comparePdfWords(source, [page]).passed).toBe(false);
      // A glyph whose box stands elsewhere than the source puts it, a changed glyph, or boxes that are not the raw
      // words one for one, still fail.
      expect(comparePdfWords(source, [page], undefined, { wordBoxes: [boxes([[raw1, shown1.replace('800000-PET ➔ Topics', '800000-PET Topics ➔'), 0], [raw2, shown2, 1]])] }).passed).toBe(false);
      expect(comparePdfWords(source, [page.replace('Deal ➔ ➔', 'Deal → ➔')], undefined, { wordBoxes: [boxes([[raw1.replace('Deal ➔ ➔', 'Deal → ➔'), shown1.replace('800000-PET ➔', '800000-PET →'), 0], [raw2, shown2, 1]])] }).passed).toBe(false);
      expect(comparePdfWords(source, [page], undefined, { wordBoxes: [placedBoxes.slice(1)] })).toMatchObject({ passed: false, knownGenerated: { movedGlyphs: [] } });
      // A glyph on another line, one overlapping a word, and a line whose words do not run left to right are read as is.
      const lifted = placedBoxes.map((box, at) => (at === 15 ? { ...box, yMin: 40, yMax: 52 } : box));
      expect(comparePdfWords(source, [page], undefined, { wordBoxes: [lifted] }).knownGenerated.movedGlyphs).toEqual([{ page: 1, words: raw2, placed: shown2 }]);
      const overlapping = placedBoxes.map((box, at) => (at === 15 ? { ...box, xMin: placedBoxes[11]!.xMin + 2, xMax: placedBoxes[11]!.xMax + 2 } : box));
      expect(comparePdfWords(source, [page], undefined, { wordBoxes: [overlapping] }).knownGenerated.movedGlyphs).toEqual([{ page: 1, words: raw2, placed: shown2 }]);
      const lettered: SourceProjection = { body: [{ text: 'beta Alpha ➔ gamma.' }], footers: [null] };
      expect(comparePdfWords(lettered, ['Alpha beta gamma. ➔'], undefined, { wordBoxes: [boxes([['Alpha beta gamma. ➔', 'beta Alpha ➔ gamma.']])] })).toMatchObject({ passed: false, knownGenerated: { movedGlyphs: [] } });
      // The other words keep their order even where their boxes start out of order within the tolerance, and two
      // trailing glyphs whose boxes overlap are read as is (review shapes for #1819).
      const tight: SourceProjection = { body: [{ text: 'j i + Beta' }], footers: [null] };
      const tightBoxes = [['i', 100, 100.25], ['j', 99.9, 100.15], ['Beta', 200, 225], ['+', 150, 157]].map(([word, xMin, xMax]) => ({ word: word as string, xMin: xMin as number, xMax: xMax as number, yMin: 83, yMax: 94 }));
      expect(comparePdfWords(tight, ['i j Beta +'], undefined, { wordBoxes: [tightBoxes] })).toMatchObject({ passed: false, knownGenerated: { movedGlyphs: [] } });
      const stacked: SourceProjection = { body: [{ text: 'Alpha + * Beta' }], footers: [null] };
      const stackedBoxes = [['Alpha', 0, 30], ['Beta', 60, 90], ['+', 40, 50], ['*', 42, 48]].map(([word, xMin, xMax]) => ({ word: word as string, xMin: xMin as number, xMax: xMax as number, yMin: 0, yMax: 12 }));
      expect(comparePdfWords(stacked, ['Alpha Beta + *'], undefined, { wordBoxes: [stackedBoxes] })).toMatchObject({ passed: false, knownGenerated: { movedGlyphs: [] } });
      // A glyph token made of several boxes (here "+*" from two glyphs printed over each other, a real PDF built for
      // #1819) is never moved, and narrow boxes starting at one point overlap however thin they are.
      const overprinted: SourceProjection = { body: [{ text: 'Alpha +* Beta' }], footers: [null] };
      const overprintBoxes = [['Alpha', 72, 102.684], ['Beta', 160, 184.684], ['+', 120, 120.3504], ['*', 120, 120.2334]].map(([word, xMin, xMax]) => ({ word: word as string, xMin: xMin as number, xMax: xMax as number, yMin: 83.384, yMax: 94.484 }));
      expect(comparePdfWords(overprinted, ['Alpha Beta +*'], undefined, { wordBoxes: [overprintBoxes] })).toMatchObject({ passed: false, knownGenerated: { movedGlyphs: [] } });
      const thin: SourceProjection = { body: [{ text: 'Alpha + * Beta' }], footers: [null] };
      expect(comparePdfWords(thin, ['Alpha Beta + *'], undefined, { wordBoxes: [overprintBoxes] })).toMatchObject({ passed: false, knownGenerated: { movedGlyphs: [] } });
      // A glyph is placed by the centre of its box, however narrow the boxes: a "+" drawn just left of a tiny "i" goes
      // before it (a real PDF built for #1819).
      const tiny = (text: string) => ({ body: [{ text }], footers: [null] }) as SourceProjection;
      const tinyBoxes = [['Alpha', 72, 102.684, 83.384, 94.484], ['i', 120, 120.1776, 91.4256, 92.1656], ['Beta', 160, 184.684, 83.384, 94.484], ['+', 119.75, 119.8084, 91.9282, 92.0207]].map(([word, xMin, xMax, yMin, yMax]) => ({ word: word as string, xMin: xMin as number, xMax: xMax as number, yMin: yMin as number, yMax: yMax as number }));
      expect(comparePdfWords(tiny('Alpha i + Beta'), ['Alpha i Beta +'], undefined, { wordBoxes: [tinyBoxes] }).passed).toBe(false);
      // That shrunken "i" is not on the row of the other words either, so the line is read as is; a narrow "i" of the
      // row's height, a space after a "+", puts the "+" before it.
      expect(comparePdfWords(tiny('Alpha + i Beta'), ['Alpha i Beta +'], undefined, { wordBoxes: [tinyBoxes] }).passed).toBe(false);
      const narrowBoxes = tinyBoxes.map((box) => (box.word === 'i' ? { ...box, xMin: 121, xMax: 123, yMin: 83.384, yMax: 94.484 } : box.word === '+' ? { ...box, xMin: 110, xMax: 116 } : box));
      expect(comparePdfWords(tiny('Alpha + i Beta'), ['Alpha i Beta +'], undefined, { wordBoxes: [narrowBoxes] })).toMatchObject({ passed: true, knownGenerated: { movedGlyphs: [{ placed: 'Alpha + i Beta' }] } });
      // The row is the height every other word spans by its own box: a footnote number glued to a word does not
      // stretch it, so a glyph on another row is not moved, and nor is one beside words on two rows (review shapes for
      // #1819); a glyph on the row of a word with a raised number is.
      const at = (word: string, xMin: number, xMax: number, yMin = 0, yMax = 10) => ({ word, xMin, xMax, yMin, yMax });
      const rowSource = (text: string) => ({ body: [{ text }], footers: [null] }) as SourceProjection;
      expect(comparePdfWords(rowSource('Alpha1 + Beta Gamma'), ['Alpha1 Beta +\nGamma'], undefined, { wordBoxes: [[at('Alpha', 0, 30), at('1', 30, 32, 30, 40), at('Beta', 60, 90), at('+', 40, 50, 20, 26), at('Gamma', 60, 90, 20, 26)]] }).passed).toBe(false);
      expect(comparePdfWords(rowSource('Alpha + Beta'), ['Alpha Beta +'], undefined, { wordBoxes: [[at('Alpha', 0, 30, 0, 9), at('Beta', 60, 90, 30, 39), at('+', 40, 50, 15, 24)]] }).passed).toBe(false);
      expect(comparePdfWords(rowSource('Alpha1 + Beta'), ['Alpha1 Beta +'], undefined, { wordBoxes: [[at('Alpha', 0, 30), at('1', 30, 32, -3, 4), at('Beta', 60, 90), at('+', 40, 50)]] }).passed).toBe(true);
      // Words whose boxes overlap in height but whose middles do not share it stand on two rows: a glyph from the
      // second is not moved into the first (review shape for #1819).
      expect(comparePdfWords(rowSource('Alpha + Charlie Beta'), ['Alpha Charlie Beta +'], undefined, { wordBoxes: [[at('Alpha', 0, 10, 0, 12), at('Charlie', 30, 40, 0, 12), at('Beta', 50, 60, 7, 15), at('+', 15, 20, 7, 15)]] }).passed).toBe(false);
      // The other words must not overlap by the same rule, so a glyph inside an earlier word is not moved (review
      // shape for #1819); with clearance it is.
      expect(comparePdfWords(rowSource('Alpha i + Beta'), ['Alpha i Beta +'], undefined, { wordBoxes: [[at('Alpha', 0, 10), at('i', 9.5, 9.625), at('Beta', 20, 30), at('+', 9.75, 9.875)]] }).passed).toBe(false);
      expect(comparePdfWords(rowSource('Alpha i + Beta'), ['Alpha i Beta +'], undefined, { wordBoxes: [[at('Alpha', 0, 9), at('i', 10.5, 11), at('Beta', 20, 30), at('+', 13, 14)]] })).toMatchObject({ passed: true, knownGenerated: { movedGlyphs: [{ placed: 'Alpha i + Beta' }] } });
      // A glyph touching the word before it belongs to that word, which the raw text does not show, so the line is
      // read as is (review shape for #1819: "Alpha+" printed with the "+" drawn last); with a space's gap it moves.
      expect(comparePdfWords(rowSource('Alpha + Beta'), ['Alpha Beta +'], undefined, { wordBoxes: [[at('Alpha', 72, 102.684, 83.384, 94.484), at('Beta', 160, 184.684, 83.384, 94.484), at('+', 102.684, 109.692, 83.384, 94.484)]] }).passed).toBe(false);
      expect(comparePdfWords(rowSource('Alpha + Beta'), ['Alpha Beta +'], undefined, { wordBoxes: [[at('Alpha', 72, 102.684, 83.384, 94.484), at('Beta', 160, 184.684, 83.384, 94.484), at('+', 106, 113, 83.384, 94.484)]] })).toMatchObject({ passed: true, knownGenerated: { movedGlyphs: [{ placed: 'Alpha + Beta' }] } });
      // The gap is measured against the boxes beside it, so a smaller word elsewhere on the row does not lower it (review
      // shape for #1819: a 6 pt "Beta" after a 12 pt "Alpha+"); spaced, beside a smaller word still on the row, it moves.
      expect(comparePdfWords(rowSource('Alpha + Beta'), ['Alpha Beta +'], undefined, { wordBoxes: [[at('Alpha', 72, 102.684, 83.384, 94.484), at('Beta', 160, 172.342, 89.09, 94.49), at('+', 103.856, 110.864, 83.384, 94.484)]] }).passed).toBe(false);
      expect(comparePdfWords(rowSource('Alpha + Beta'), ['Alpha Beta +'], undefined, { wordBoxes: [[at('Alpha', 72, 102.684, 83.384, 94.484), at('Beta', 160, 172.342, 86, 94.49), at('+', 106, 113, 83.384, 94.484)]] }).passed).toBe(true);
      // A glyph its box shows before the line's last word but that cannot be placed (here touching "Alpha") fails as
      // unplaced, even against a source that has it where the raw text reads it (review shape for #1819).
      const attached = comparePdfWords(rowSource('Alpha Beta +'), ['Alpha Beta +'], undefined, { wordBoxes: [[at('Alpha', 72, 102.684, 83.384, 94.484), at('Beta', 160, 184.684, 83.384, 94.484), at('+', 102.684, 109.692, 83.384, 94.484)]] });
      expect(attached).toMatchObject({ passed: false, unplacedGlyphs: [{ page: 1, words: 'Alpha Beta +' }] });
      // So does one whose glyph, or any box of a glyph token, stands earlier, even beside a trailing token spanning two
      // boxes (review shapes for #1819).
      expect(comparePdfWords(rowSource('Alpha Beta + -*'), ['Alpha Beta + -*'], undefined, { wordBoxes: [[at('Alpha', 72, 102.684, 83.384, 94.484), at('Beta', 160, 184.684, 83.384, 94.484), at('+', 102.684, 109.692, 83.384, 94.484), at('-', 190, 194, 83.384, 94.484), at('*', 194, 199, 83.384, 94.484)]] })).toMatchObject({ passed: false, unplacedGlyphs: [{ words: 'Alpha Beta + -*' }] });
      expect(comparePdfWords(rowSource('Alpha Beta +*'), ['Alpha Beta +*'], undefined, { wordBoxes: [[at('Alpha', 72, 102.684, 83.384, 94.484), at('Beta', 160, 184.684, 83.384, 94.484), at('+', 120, 127, 83.384, 94.484), at('*', 127, 132, 83.384, 94.484)]] })).toMatchObject({ passed: false, unplacedGlyphs: [{ words: 'Alpha Beta +*' }] });
      // ...and one whose trailing glyphs the boxes show in the other order but too close to place (review shape for
      // #1819: raw "+ *", boxes "* +" 1 pt apart).
      expect(comparePdfWords(rowSource('Alpha Beta + *'), ['Alpha Beta + *'], undefined, { wordBoxes: [[at('Alpha', 72, 102.684, 83.384, 94.484), at('Beta', 160, 184.684, 83.384, 94.484), at('+', 208.2, 215.4, 83.384, 94.484), at('*', 200, 207.2, 83.384, 94.484)]] })).toMatchObject({ passed: false, unplacedGlyphs: [{ words: 'Alpha Beta + *' }] });
      // ...and one whose last glyph, already in the raw order, overlays or touches the last word (review shapes for
      // #1819); with a space's gap it passes as read.
      expect(comparePdfWords(rowSource('Alpha Beta +'), ['Alpha Beta +'], undefined, { wordBoxes: [[at('Alpha', 72, 102.684, 83.384, 94.484), at('Beta', 160, 184.684, 83.384, 94.484), at('+', 162, 194, 83.384, 94.484)]] })).toMatchObject({ passed: false, unplacedGlyphs: [{ words: 'Alpha Beta +' }] });
      expect(comparePdfWords(rowSource('Alpha Beta +'), ['Alpha Beta +'], undefined, { wordBoxes: [[at('Alpha', 72, 102.684, 83.384, 94.484), at('Beta', 160, 184.684, 83.384, 94.484), at('+', 184.684, 191, 83.384, 94.484)]] })).toMatchObject({ passed: false, unplacedGlyphs: [{ words: 'Alpha Beta +' }] });
      expect(comparePdfWords(rowSource('Alpha Beta +'), ['Alpha Beta +'], undefined, { wordBoxes: [[at('Alpha', 72, 102.684, 83.384, 94.484), at('Beta', 160, 184.684, 83.384, 94.484), at('+', 188, 194, 83.384, 94.484)]] })).toMatchObject({ passed: true, unplacedGlyphs: [], knownGenerated: { movedGlyphs: [] } });
      // ...and one whose glyph box is not on the line's row: on another printed row, even overlapping this one by a
      // point, or raised off it (review shapes for #1819), even with the raw text matching the source; a glyph whose
      // middle is on the row passes as read.
      const twoRows: SourceProjection = { body: [{ text: 'Start End' }, { text: 'Alpha Beta +' }], footers: [null] };
      expect(comparePdfWords(twoRows, ['Start End\nAlpha Beta +'], undefined, { wordBoxes: [[at('Start', 0, 30, 0, 10), at('End', 60, 80, 0, 10), at('Alpha', 0, 30, 20, 30), at('Beta', 40, 70, 20, 30), at('+', 40, 46, 0, 10)]] })).toMatchObject({ passed: false, unplacedGlyphs: [{ words: 'Alpha Beta +' }] });
      expect(comparePdfWords(twoRows, ['Start End\nAlpha Beta +'], undefined, { wordBoxes: [[at('Start', 0, 30, 11, 21), at('End', 60, 80, 11, 21), at('Alpha', 0, 30, 20, 30), at('Beta', 40, 70, 20, 30), at('+', 40, 46, 11, 21)]] })).toMatchObject({ passed: false, unplacedGlyphs: [{ words: 'Alpha Beta +' }] });
      expect(comparePdfWords(rowSource('Alpha Beta +'), ['Alpha Beta +'], undefined, { wordBoxes: [[at('Alpha', 0, 30, 20, 30), at('Beta', 40, 70, 20, 30), at('+', 75, 80, 14, 22)]] })).toMatchObject({ passed: false, unplacedGlyphs: [{ words: 'Alpha Beta +' }] });
      expect(comparePdfWords(rowSource('Alpha Beta +'), ['Alpha Beta +'], undefined, { wordBoxes: [[at('Alpha', 0, 30, 20, 30), at('Beta', 40, 70, 20, 30), at('+', 75, 80, 21, 29)]] })).toMatchObject({ passed: true, unplacedGlyphs: [] });
      // ...and one whose glyph box covers a word of another line, though its middle is on this line's row (review
      // shape for #1819); clear of the other line, it moves.
      const covered: SourceProjection = { body: [{ text: 'Start End' }, { text: 'Alpha + Beta' }], footers: [null] };
      expect(comparePdfWords(covered, ['Start End\nAlpha Beta +'], undefined, { wordBoxes: [[at('Start', 72, 102, 14.284, 25.384), at('End', 110, 130, 14.284, 25.384), at('Alpha', 72, 102.684, 25.384, 36.484), at('Beta', 160, 184.684, 25.384, 36.484), at('+', 113, 129.688, 15.2, 36.448)]] })).toMatchObject({ passed: false, unplacedGlyphs: [{ words: 'Alpha Beta +' }] });
      expect(comparePdfWords(covered, ['Start End\nAlpha Beta +'], undefined, { wordBoxes: [[at('Start', 72, 102, 14.284, 25.384), at('End', 110, 130, 14.284, 25.384), at('Alpha', 72, 102.684, 25.384, 36.484), at('Beta', 160, 184.684, 25.384, 36.484), at('+', 140, 147, 25.384, 36.484)]] })).toMatchObject({ passed: true, knownGenerated: { movedGlyphs: [{ placed: 'Alpha + Beta' }] } });
      // ...and one whose glyph is nearer another line's row than its own, sitting in that row's gap (review shape for
      // #1819), while a glyph on its own row moves.
      const closeRows: SourceProjection = { body: [{ text: 'Alpha ➔ Beta' }, { text: 'Gamma Delta' }], footers: [null] };
      expect(comparePdfWords(closeRows, ['Alpha Beta ➔\nGamma Delta'], undefined, { wordBoxes: [[at('Alpha', 0, 30, 10, 40), at('Beta', 60, 90, 10, 40), at('➔', 40, 50, 32, 44), at('Gamma', 0, 30, 32, 44), at('Delta', 60, 90, 32, 44)]] })).toMatchObject({ passed: false, unplacedGlyphs: [{ words: 'Alpha Beta ➔' }] });
      expect(comparePdfWords(closeRows, ['Alpha Beta ➔\nGamma Delta'], undefined, { wordBoxes: [[at('Alpha', 0, 30, 10, 40), at('Beta', 60, 90, 10, 40), at('➔', 40, 50, 15, 35), at('Gamma', 0, 30, 32, 44), at('Delta', 60, 90, 32, 44)]] })).toMatchObject({ passed: true, knownGenerated: { movedGlyphs: [{ placed: 'Alpha ➔ Beta' }] } });
      // A row of punctuation only counts as a row too, and a line's own row is never its competitor, punctuation
      // inside it included (review shapes for #1819).
      const starRow: SourceProjection = { body: [{ text: 'Alpha ➔ Beta' }, { text: '*** ***' }], footers: [null] };
      expect(comparePdfWords(starRow, ['Alpha Beta ➔\n*** ***'], undefined, { wordBoxes: [[at('Alpha', 0, 30, 10, 40), at('Beta', 60, 90, 10, 40), at('➔', 40, 50, 32, 44), at('***', 0, 30, 32, 44), at('***', 60, 90, 32, 44)]] })).toMatchObject({ passed: false, unplacedGlyphs: [{ words: 'Alpha Beta ➔' }] });
      expect(comparePdfWords(rowSource('Alpha ! ➔ Beta'), ['Alpha ! Beta ➔'], undefined, { wordBoxes: [[at('Alpha', 0, 30, 20, 30), at('!', 32, 34, 25, 35), at('Beta', 60, 90, 20, 30), at('➔', 40, 50, 20, 30)]] })).toMatchObject({ passed: true, knownGenerated: { movedGlyphs: [{ placed: 'Alpha ! ➔ Beta' }] } });
      // A glyph between the words of another column fails, as its slot holds that line's words; one between its own
      // line's words moves, a column elsewhere at the same height notwithstanding (review shapes for #1819).
      const columns = (glyphMin: number, text: string) => comparePdfWords(rowSource(text), ['Alpha Beta ➔\nGamma Delta'], undefined, { wordBoxes: [[at('Alpha', 0, 30, 10, 20), at('Beta', 60, 90, 10, 20), at('➔', glyphMin, glyphMin + 10, 10, 20), at('Gamma', 300, 330, 10, 20), at('Delta', 360, 390, 10, 20)]] });
      expect(columns(340, 'Alpha Beta ➔ Gamma Delta')).toMatchObject({ passed: false, unplacedGlyphs: [{ words: 'Alpha Beta ➔' }] });
      expect(columns(40, 'Alpha ➔ Beta Gamma Delta')).toMatchObject({ passed: true, knownGenerated: { movedGlyphs: [{ placed: 'Alpha ➔ Beta' }] } });
      // A glyph against the edge word of another column, with no space's gap, fails on either side (review shapes for
      // #1819).
      const edge = (boxes: PdfWordBox[], text: string, raw: string) => comparePdfWords(rowSource(text), [raw], undefined, { wordBoxes: [boxes] });
      expect(edge([at('Gamma', 0, 30, 10, 20), at('Delta', 40, 70, 10, 20), at('Alpha', 280, 310, 10, 20), at('Beta', 320, 350, 10, 20), at('➔', 70.1, 80, 10, 20)], 'Gamma Delta ➔ Alpha Beta', 'Gamma Delta\nAlpha Beta ➔')).toMatchObject({ passed: false, unplacedGlyphs: [{ words: 'Alpha Beta ➔' }] });
      expect(edge([at('Alpha', 0, 30, 10, 20), at('Beta', 40, 70, 10, 20), at('➔', 290, 299.9, 10, 20), at('Gamma', 300, 330, 10, 20), at('Delta', 340, 370, 10, 20)], 'Alpha Beta ➔ Gamma Delta', 'Alpha Beta ➔\nGamma Delta')).toMatchObject({ passed: false, unplacedGlyphs: [{ words: 'Alpha Beta ➔' }] });
      // ...judged by the glyph's own height against that word, not the line's row (mixed-height review shape).
      expect(edge([at('Gamma', 0, 30, 18, 22), at('Delta', 40, 70, 18, 22), at('Alpha', 280, 310, 10, 20), at('Beta', 320, 350, 10, 20), at('➔', 70.1, 80, 18, 21)], 'Gamma Delta ➔ Alpha Beta', 'Gamma Delta\nAlpha Beta ➔')).toMatchObject({ passed: false });
      // A raw word read whole over several boxes (a justified line exported without space glyphs, as in real
      // LibreOffice renders) stays one word: the glyph moves around it, and the word is compared as the raw text reads
      // it, as on main.
      expect(comparePdfWords(rowSource('AlphaBeta + Gamma'), ['AlphaBeta Gamma +'], undefined, { wordBoxes: [[at('Alpha', 0, 30), at('Beta', 33, 60), at('Gamma', 120, 150), at('+', 100, 106)]] })).toMatchObject({ passed: true, knownGenerated: { movedGlyphs: [{ placed: 'AlphaBeta + Gamma' }] } });
      // Many trailing glyphs are placed in time.
      const many = Array.from({ length: 4000 }, (_, at) => `w${at}`);
      const manyBoxes = [...many.map((word, at) => ({ word, xMin: at * 20, xMax: at * 20 + 8, yMin: 0, yMax: 12 })), ...many.map((_, at) => ({ word: '+', xMin: at * 20 + 10, xMax: at * 20 + 16, yMin: 0, yMax: 12 }))];
      expect(comparePdfWords({ body: [{ text: many.map((word) => `${word} +`).join(' ') }], footers: [null] }, [`${many.join(' ')} ${many.map(() => '+').join(' ')}`], undefined, { wordBoxes: [manyBoxes] }).passed).toBe(true);
      // Trailing glyphs reordered among themselves only are put in their boxes' order too.
      const suffix: SourceProjection = { body: [{ text: 'Alpha Beta + *' }], footers: [null] };
      expect(comparePdfWords(suffix, ['Alpha Beta * +'], undefined, { wordBoxes: [boxes([['Alpha Beta * +', 'Alpha Beta + *']])] })).toMatchObject({ passed: true, knownGenerated: { movedGlyphs: [{ placed: 'Alpha Beta + *' }] } });
      // A token holding a letter or digit is never moved.
      const digit: SourceProjection = { body: [{ text: 'Alpha 1 beta.' }], footers: [null] };
      expect(comparePdfWords(digit, ['Alpha beta. 1'], undefined, { wordBoxes: [boxes([['Alpha beta. 1', 'Alpha 1 beta.']])] })).toMatchObject({ passed: false, knownGenerated: { movedGlyphs: [] } });

      // In footnote text the same: the note matches its page's foot area once its arrows are in place.
      const noted = projectSourceText(['Alpha clause{% fnref id="a" /%} applies.', '', `{% footnote id="a" %}${text}{% /footnote %}`].join('\n'));
      const notePage = `Alpha clause1\napplies.\n1\n${page}`;
      const noteBoxes = boxes([['Alpha clause1', undefined, 0], ['applies.', undefined, 1], ['1', undefined, 2], [raw1, shown1, 3], [raw2, shown2, 4]]);
      expect(comparePdfWords(noted, [notePage], undefined, { wordBoxes: [noteBoxes] })).toMatchObject({ passed: true, footnoteMismatches: [], knownGenerated: { movedGlyphs: [{ page: 1 }, { page: 1 }] } });
      expect(comparePdfWords(noted, [notePage]).passed).toBe(false);

      // Each line is read from its own boxes, so two lines that read the same but print their arrows in different
      // places (a footer and a body line, or two body lines, in real LibreOffice 26.2 renders) each match the source
      // that prints them so, and fail one that does not.
      const line = 'For more on this topic, see the material in folder 800000-PET Topics Misc. ➔';
      const before = 'For more on this topic, see the material in folder 800000-PET ➔ Topics Misc.';
      const after = 'For more on this topic, see the material in folder 800000-PET Topics ➔ Misc.';
      const pair = boxes([[line, before, 0], [line, after, 1]]);
      expect(comparePdfWords({ body: [{ text: before }, { text: after }], footers: [null] }, [`${line}\n${line}`], undefined, { wordBoxes: [pair] })).toMatchObject({ passed: true, knownGenerated: { movedGlyphs: [{ placed: before }, { placed: after }] } });
      expect(comparePdfWords({ body: [{ text: after }, { text: before }], footers: [null] }, [`${line}\n${line}`], undefined, { wordBoxes: [pair] }).passed).toBe(false);
      expect(comparePdfWords({ body: [{ text: line }, { text: line }], footers: [null] }, [`${line}\n${line}`], undefined, { wordBoxes: [pair] }).passed).toBe(false);
      expect(comparePdfWords({ body: [{ text: after }], footers: [[...before.split(' ')]] }, [`${line}\n${line}`], undefined, { wordBoxes: [pair] }).passed).toBe(true);
      expect(comparePdfWords({ body: [{ text: before }], footers: [[...after.split(' ')]] }, [`${line}\n${line}`], undefined, { wordBoxes: [pair] }).passed).toBe(false);
      // A glyph drawn in place at the end, such as a closing dash, stays there while the arrow moves (real renders).
      const dashed = 'For more on this topic, see the material in folder 800000-PET Topics Misc. — ➔';
      const dashedShown = 'For more on this topic, see the material in folder 800000-PET ➔ Topics Misc. —';
      expect(comparePdfWords({ body: [{ text: dashedShown }], footers: [null] }, [dashed], undefined, { wordBoxes: [boxes([[dashed, dashedShown]])] })).toMatchObject({ passed: true, knownGenerated: { movedGlyphs: [{ placed: dashedShown }] } });
      // A rewritten line keeps the space at its start, which shows a break between words: "re-" then an indented
      // "evaluate" is two words, not "re-evaluate".
      const indented: SourceProjection = { body: [{ text: 're-evaluate Gamma ➔ Delta' }], footers: [null] };
      const wrapBoxes = boxes([['re-', undefined, 0], ['evaluate Gamma Delta ➔', 'evaluate Gamma ➔ Delta', 1]]);
      expect(comparePdfWords(indented, ['re-\n evaluate Gamma Delta ➔'], undefined, { wordBoxes: [wrapBoxes] })).toMatchObject({ passed: false, knownGenerated: { wrappedHyphens: [] } });
      expect(comparePdfWords(indented, ['re-\nevaluate Gamma Delta ➔'], undefined, { wordBoxes: [wrapBoxes] })).toMatchObject({ passed: true, knownGenerated: { wrappedHyphens: [{ page: 1, words: 're- evaluate' }] } });
      // A very long line is placed in time.
      const long = Array(12000).fill('A').join(' ');
      expect(comparePdfWords({ body: [{ text: `➔ ${long}` }], footers: [null] }, [`${long} ➔`], undefined, { wordBoxes: [boxes([[`${long} ➔`, `➔ ${long}`]])] }).passed).toBe(true);
    },
  );
  test.openspec('[SDX-MDOC-CREATE-12] a word wrapped across a page break still matches when the next page starts with its footer, and a changed word still fails')(
    'Scenario: a word wrapped across a page break still matches when the next page starts with its footer, and a changed word still fails',
    async () => {
      // Shape captured from LibreOffice 26.2 and pdftotext 26.04 for the #1777 repro: page 1 ends with "[Alpha]",
      // and page 2 starts with its footer, the page number "2", then "[the Beta Company],".
      const sentence = 'between the landlord and [Alpha][the Beta Company], as tenant.';
      const pair: SourceProjection = { body: [{ text: 'Start.' }, { text: sentence }, { text: 'End.' }], footers: [[PAGE_NUMBER_FIELD]] };
      const pages = (first: string, second: string, number = '2') => [`1\nStart.\n${first}`, `${number}\n${second}\nEnd.\n`];
      const broken = comparePdfWords(pair, pages('between the landlord and [Alpha]', '[the Beta Company], as tenant.'));
      expect(broken).toMatchObject({ passed: true, missing: [], unexplainedExtra: [], footerMismatches: [], knownGenerated: { footerRegions: ['1', '2'], wrappedHyphens: [{ page: 1, words: '[Alpha] [the' }] } });
      // The same pair wrapped on one page, and unwrapped, still match.
      expect(comparePdfWords(pair, [`1\nStart.\nbetween the landlord and [Alpha]\n[the Beta Company], as tenant.\nEnd.\n`])).toMatchObject({ passed: true, knownGenerated: { wrappedHyphens: [{ page: 1, words: '[Alpha] [the' }] } });
      // A changed alternative on either side of the break does not spell the source word, so it still fails.
      expect(comparePdfWords(pair, pages('between the landlord and [Alfa]', '[the Beta Company], as tenant.'))).toMatchObject({ passed: false, missing: [{ words: '[Alpha][the' }], knownGenerated: { wrappedHyphens: [] } });
      expect(comparePdfWords(pair, pages('between the landlord and [Alpha]', '[a Beta Company], as tenant.'))).toMatchObject({ passed: false, missing: [{ words: '[Alpha][the' }], knownGenerated: { wrappedHyphens: [] } });
      // A word dropped at the break still fails.
      expect(comparePdfWords(pair, pages('between the landlord and [Alpha]', 'Beta Company], as tenant.')).passed).toBe(false);
      expect(comparePdfWords(pair, pages('between the landlord and', '[the Beta Company], as tenant.')).passed).toBe(false);
      // The footer region is still checked: a wrong page number on the next page fails.
      expect(comparePdfWords(pair, pages('between the landlord and [Alpha]', '[the Beta Company], as tenant.', '3')).passed).toBe(false);
      // A word between the halves, after the footer, is not a wrap.
      expect(comparePdfWords(pair, pages('between the landlord and [Alpha]', 'stray [the Beta Company], as tenant.')).passed).toBe(false);
      // A dash wrap crosses a page break the same way, and a changed half still fails.
      const dashed: SourceProjection = { body: [{ text: 'Start.' }, { text: 'The parties will re-evaluate the plan.' }, { text: 'End.' }], footers: [[PAGE_NUMBER_FIELD]] };
      expect(comparePdfWords(dashed, pages('The parties will re-', 'evaluate the plan.'))).toMatchObject({ passed: true, knownGenerated: { wrappedHyphens: [{ page: 1, words: 're- evaluate' }] } });
      expect(comparePdfWords(dashed, pages('The parties will re-', 'examine the plan.')).passed).toBe(false);
      // The joined word counts on the page where it starts, so a heading starting with it is located there, and a page holding only its first piece passes.
      const heading: SourceProjection = { body: [{ text: 'Start.' }, { text: 're-evaluate this heading' }], footers: [[PAGE_NUMBER_FIELD]] };
      expect(comparePdfWords(heading, ['1\nStart. re-\n', '2\nevaluate this heading\n'], undefined, { locate: [1] })).toMatchObject({ passed: true, located: [{ entry: 1, page: 1, printed: '1' }] });
      const opening: SourceProjection = { body: [{ text: 'Start.' }, { text: 're-evaluate End.' }], footers: [[PAGE_NUMBER_FIELD]] };
      expect(comparePdfWords(opening, ['1\nStart.\n', '2\nre-\n', '3\nevaluate End.\n'])).toMatchObject({ passed: true, knownGenerated: { wrappedHyphens: [{ page: 2, words: 're- evaluate' }] } });
      // Stated limitations (false failures, never a guess): a page holding only the last piece of the word...
      const ending: SourceProjection = { body: [{ text: 'Start re-evaluate' }], footers: [[PAGE_NUMBER_FIELD]] };
      expect(comparePdfWords(ending, ['1\nStart re-\n', '2\nevaluate\n']).passed).toBe(false);
      // ...and a word holding a footnote number, which is printed on the next page, is not rejoined across the break, wherever its note starts.
      const noted: SourceProjection = { body: [{ text: 'Start re-evaluate now', footnoteMarks: [17] }], footers: [[PAGE_NUMBER_FIELD]], footnotes: [{ id: 'n', paragraphs: ['Note.'] }] };
      expect(comparePdfWords(noted, ['1\nStart re-evaluate1 now\n1 Note.\n'])).toMatchObject({ passed: true });
      expect(comparePdfWords(noted, ['1\nStart re-\n', '2\nevaluate1 now\n1 Note.\n'])).toMatchObject({ passed: false, knownGenerated: { wrappedHyphens: [] } });
      expect(comparePdfWords(noted, ['1\nStart re-\n1 Note.\n', '2\nevaluate1 now\n']).passed).toBe(false);
      // A word that ends or starts a section (or the text) is not rejoined across the break, so a section starting on the wrong page still fails.
      const sectioned: SourceProjection = { body: [{ text: 'Start re-evaluate', section: 0 }, { text: 'End.', section: 1 }], footers: [['A'], ['B']] };
      expect(comparePdfWords(sectioned, ['A\nStart re-evaluate\n', 'B\nEnd.\n']).passed).toBe(true);
      expect(comparePdfWords(sectioned, ['A\nStart re-\n', 'B\nevaluate End.\n']).passed).toBe(false);
      const opened: SourceProjection = { body: [{ text: 'Start', section: 0 }, { text: 're-evaluate End.', section: 1 }], footers: [['A'], ['B']] };
      expect(comparePdfWords(opened, ['A\nStart\n', 'B\nre-evaluate End.\n']).passed).toBe(true);
      expect(comparePdfWords(opened, ['A\nStart re-\n', 'B\nevaluate End.\n']).passed).toBe(false);
      // A page break right after an opening quotation mark, before the defined term (#1777, seen in a real agreement): page 1 ends with a lone '"', page 2 starts with its footer, then the term.
      const term: SourceProjection = { body: [{ text: 'Start.' }, { text: 'The period ending on the date (the "Lookback Date") applies.' }, { text: 'End.' }], footers: [[PAGE_NUMBER_FIELD]] };
      expect(comparePdfWords(term, pages('The period ending on the date (the "', 'Lookback Date") applies.'))).toMatchObject({ passed: true, missing: [], unexplainedExtra: [], footerMismatches: [], knownGenerated: { wrappedHyphens: [{ page: 1, words: '" Lookback' }] } });
      // The same wrap at a line end on one page, and curly quotation marks, match too.
      expect(comparePdfWords(term, ['1\nStart.\nThe period ending on the date (the "\nLookback Date") applies.\nEnd.\n'])).toMatchObject({ passed: true, knownGenerated: { wrappedHyphens: [{ page: 1, words: '" Lookback' }] } });
      const curly: SourceProjection = { body: [{ text: 'Start.' }, { text: 'The period (the “Lookback Date”) applies.' }, { text: 'End.' }], footers: [[PAGE_NUMBER_FIELD]] };
      expect(comparePdfWords(curly, pages('The period (the “', 'Lookback Date”) applies.'))).toMatchObject({ passed: true, knownGenerated: { wrappedHyphens: [{ page: 1, words: '“ Lookback' }] } });
      // Negative controls: a changed term, a dropped quotation mark, a stray quotation mark and a visible gap after the mark still fail.
      expect(comparePdfWords(term, pages('The period ending on the date (the "', 'Lookahead Date") applies.'))).toMatchObject({ passed: false, missing: [{ words: '"Lookback' }], knownGenerated: { wrappedHyphens: [] } });
      expect(comparePdfWords(term, pages('The period ending on the date (the', 'Lookback Date") applies.')).passed).toBe(false);
      const unquoted: SourceProjection = { body: [{ text: 'Start.' }, { text: 'The period ending on the date (the Lookback Date) applies.' }, { text: 'End.' }], footers: [[PAGE_NUMBER_FIELD]] };
      expect(comparePdfWords(unquoted, pages('The period ending on the date (the "', 'Lookback Date) applies.'))).toMatchObject({ passed: false, unexplainedExtra: [{ words: '"' }], knownGenerated: { wrappedHyphens: [] } });
      expect(comparePdfWords(term, ['1\nStart.\nThe period ending on the date (the " Lookback Date") applies.\nEnd.\n'])).toMatchObject({ passed: false, knownGenerated: { wrappedHyphens: [] } });
      // A space after the piece before the line ends is in the text layer, so the line breaks between words: not a wrap (peer review round 5), for a quotation mark or a dash, on one page or across a page break.
      expect(comparePdfWords(term, ['1\nStart.\nThe period ending on the date (the " \nLookback Date") applies.\nEnd.\n'])).toMatchObject({ passed: false, knownGenerated: { wrappedHyphens: [] } });
      expect(comparePdfWords(term, pages('The period ending on the date (the " ', 'Lookback Date") applies.'))).toMatchObject({ passed: false, knownGenerated: { wrappedHyphens: [] } });
      const apostrophe: SourceProjection = { body: [{ text: "Start 'tis End" }], footers: [null] };
      expect(comparePdfWords(apostrophe, ["Start '\ntis End\n"]).passed).toBe(true);
      expect(comparePdfWords(apostrophe, ["Start ' \ntis End\n"]).passed).toBe(false);
      expect(comparePdfWords(dashed, pages('The parties will re- ', 'evaluate the plan.')).passed).toBe(false);
      // Any space the words are split on counts, including one Unicode normalization keeps (U+1680, peer review round 6).
      expect(comparePdfWords(apostrophe, ["Start '\u1680\ntis End\n"]).passed).toBe(false);
      expect(comparePdfWords(pair, pages('between the landlord and [Alpha]\u1680', '[the Beta Company], as tenant.')).passed).toBe(false);
      // Control: a source that spaces the mark from the word matches it across the break with nothing rejoined.
      const spacedMark: SourceProjection = { body: [{ text: 'Start.' }, { text: 'The period ending on the date (the " Lookback Date") applies.' }, { text: 'End.' }], footers: [[PAGE_NUMBER_FIELD]] };
      expect(comparePdfWords(spacedMark, pages('The period ending on the date (the "', 'Lookback Date") applies.'))).toMatchObject({ passed: true, knownGenerated: { wrappedHyphens: [] } });
      // The word joined across the break must match a source word that may cross one, not another word spelled the same (peer review round 3).
      const twiceSectioned: SourceProjection = { body: [{ text: 'Start re-eval-uate', section: 0 }, { text: 'new-section re-eval-uate End', section: 1 }], footers: [['A'], ['B']] };
      expect(comparePdfWords(twiceSectioned, ['A\nStart re-\n', 'B\neval-uate new-\nsection re-eval-\nuate End\n']).passed).toBe(false);
      expect(comparePdfWords(twiceSectioned, ['A\nStart re-eval-\nuate\n', 'B\nnew-\nsection re-eval-\nuate End\n']).passed).toBe(true);
      const twiceNoted: SourceProjection = { body: [{ text: 'Start re-eval-uate re-eval-uate1 End', footnoteMarks: [18] }], footers: [[PAGE_NUMBER_FIELD]], footnotes: [{ id: 'n', paragraphs: ['Note.'] }] };
      expect(comparePdfWords(twiceNoted, ['1\nStart re-\n1 Note.\n', '2\neval-uate1 re-eval-\nuate1 End\n']).passed).toBe(false);
      // Control: the source's spaced pair matches across the break with nothing rejoined, and is not satisfied by a joined pair.
      const spaced: SourceProjection = { body: [{ text: 'Start.' }, { text: 'between the landlord and [Alpha] [the Beta Company], as tenant.' }, { text: 'End.' }], footers: [[PAGE_NUMBER_FIELD]] };
      expect(comparePdfWords(spaced, pages('between the landlord and [Alpha]', '[the Beta Company], as tenant.'))).toMatchObject({ passed: true, knownGenerated: { wrappedHyphens: [] } });
      expect(comparePdfWords(spaced, pages('between the landlord and', '[Alpha][the Beta Company], as tenant.')).passed).toBe(false);
    },
  );

  test.openspec('[SDX-MDOC-CREATE-12] each page carries the footer of its own section, and only a continuing table repeats its header')(
    'Scenario: each page carries the footer of its own section, and only a continuing table repeats its header',
    async () => {
      // Sections: A, then inherited A, then B. A wrong-section footer fails.
      const sections: SourceProjection = {
        body: [{ text: 'first', section: 0 }, { text: 'second', section: 1 }, { text: 'third', section: 2 }],
        footers: [['A'], null, ['B']],
      };
      expect(comparePdfWords(sections, ['A\nfirst\n', 'A\nsecond\n', 'B\nthird\n']).passed).toBe(true);
      expect(comparePdfWords(sections, ['A\nfirst\n', 'A\nsecond\n', 'A\nthird\n']).footerMismatches).toEqual([{ page: 3, section: 2, expected: 'B', found: 'A' }]);
      expect(comparePdfWords(sections, ['A\nfirst\n', 'B\nsecond\n', 'B\nthird\n']).footerMismatches).toEqual([{ page: 2, section: 1, expected: 'A', found: 'B' }]);

      const cell = (text: string, row: number, id = 0): SourceBodyEntry => ({ text, cell: true, table: { id, row } });
      const table: SourceProjection = {
        body: [cell('Holder', 0), cell('Shares', 0), cell('A', 1), cell('1', 1), cell('Holder', 2), cell('Shares', 2), cell('B', 3), cell('2', 3), { text: 'After.' }],
        footers: [null],
      };
      // The header repeats at the top of the continuation page.
      const split = comparePdfWords(table, ['Holder Shares\nA 1\n', 'Holder Shares\nHolder Shares\nB 2\nAfter.\n']);
      expect(split).toMatchObject({ passed: true, knownGenerated: { repeatedTableHeaders: [{ page: 2, table: 0 }] } });
      // A body row with the header's words, omitted on the continuation page, is still missing.
      expect(comparePdfWords(table, ['Holder Shares\nA 1\n', 'Holder Shares\nB 2\nAfter.\n'])).toMatchObject({ passed: false, missing: [{ words: 'Holder Shares' }] });
      // The header repeated where the table does not continue is an extra.
      // Right after the table's last row, a page starting with its header is the row's empty remainder spilling
      // over (LibreOffice does this); after ordinary text, no table continues and the header cannot be explained.
      expect(comparePdfWords(table, ['Holder Shares\nA 1\nHolder Shares\nB 2\n', 'Holder Shares\nAfter.\n'])).toMatchObject({ passed: true, knownGenerated: { repeatedTableHeaders: [{ page: 2, table: 0 }] } });
      const after: SourceProjection = { ...table, body: [...table.body, { text: 'More.' }] };
      expect(comparePdfWords(after, ['Holder Shares\nA 1\nHolder Shares\nB 2\nAfter.\n', 'Holder Shares\nMore.\n'])).toMatchObject({ passed: false, unverifiedTableHeaders: [{ page: 2, words: 'Holder Shares', reason: expect.stringMatching(/no page break fits/) }] });
      // A body row equal to the header, lost just before the page break, is not hidden by the continuation header.
      const equal: SourceProjection = { body: [{ text: 'TITLE' }, cell('Header', 0), cell('Header', 1), cell('Beta', 2), { text: 'END' }], footers: [null] };
      expect(comparePdfWords(equal, ['TITLE\nHeader\nHeader\n', 'Header\nBeta\nEND\n'])).toMatchObject({ passed: true, knownGenerated: { repeatedTableHeaders: [{ page: 2, table: 0 }] } });
      expect(comparePdfWords(equal, ['TITLE\nHeader\n', 'Header\nBeta\nEND\n'])).toMatchObject({ passed: false, missing: [{ words: 'Header' }] });
      // Tables with identical headers: the continuation is matched to the table that actually continues.
      const same: SourceProjection = { body: [cell('Holder', 0), cell('A', 1), cell('Holder', 0, 1), cell('B', 1, 1), cell('C', 2, 1)], footers: [null] };
      expect(comparePdfWords(same, ['Holder\nA\nHolder\nB\n', 'Holder\nC\n'])).toMatchObject({ passed: true, knownGenerated: { repeatedTableHeaders: [{ page: 2, table: 1 }] } });

      // One header a prefix of another ("H" and "H X"): the continuation removes the whole longer header, so its
      // second word cannot stand in for a body word lost before the break.
      const prefix: SourceProjection = {
        body: [{ text: 'TITLE' }, cell('H', 0), cell('a', 1), cell('foo', 1), { text: 'BETWEEN' }, cell('H', 0, 1), cell('X', 0, 1), cell('r0', 1, 1), cell('X', 1, 1), cell('r1', 2, 1), cell('X', 2, 1), { text: 'END' }],
        footers: [null],
      };
      expect(comparePdfWords(prefix, ['TITLE H a foo BETWEEN H X r0 X\n', 'H X r1 X END\n'])).toMatchObject({ passed: true, knownGenerated: { repeatedTableHeaders: [{ page: 2, table: 1 }] } });
      expect(comparePdfWords(prefix, ['TITLE H a foo BETWEEN H X r0\n', 'H X r1 X END\n'])).toMatchObject({ passed: false, missing: [{ words: 'X' }] });
      // No pages at all cannot satisfy any section.
      expect(comparePdfWords({ body: [], footers: [null] }, [])).toMatchObject({ passed: false, footerMismatches: [{ reason: 'the PDF has no pages' }] });

      // A section with no words (an empty table) still owns its page: the page cannot borrow a neighbour's footer.
      const blank: SourceProjection = {
        body: [{ text: 'FIRST', section: 0 }, { ...cell('', 0), section: 1 }, { ...cell('', 1), section: 1 }, { text: 'LAST', section: 2 }],
        footers: [['A'], ['B'], null],
      };
      expect(comparePdfWords(blank, ['A\nFIRST\n', 'B\n', 'B\nLAST\n']).passed).toBe(true);
      expect(comparePdfWords(blank, ['A\nFIRST\n', 'A\n', 'B\nLAST\n']).footerMismatches).toEqual([{ page: 2, section: 1, expected: 'B', found: 'A' }]);
      expect(comparePdfWords(blank, ['A\nFIRST\n', '', 'B\nLAST\n']).footerMismatches).toEqual([{ page: 2, section: 1, expected: 'B', found: '' }]);
      // With no page for the empty section, nothing is certified. Section 0 has nothing after FIRST, so a wordless
      // page after it must start the empty section and carry its footer.
      expect(comparePdfWords(blank, ['A\nFIRST\n', 'B\nLAST\n']).footerMismatches).toMatchObject([{ page: 2, reason: '1 section(s) have no page' }]);
      expect(comparePdfWords(blank, ['A\nFIRST\n', 'A\n', 'B\n', 'B\nLAST\n']).footerMismatches).toEqual([{ page: 2, section: 1, expected: 'B', found: 'A' }]);
      expect(comparePdfWords({ ...blank, body: blank.body.slice(0, 3) }, ['A\nFIRST\n', 'B\n']).footerMismatches).toMatchObject([{ reason: 'section 2 has no content to place on a page' }]);

      // A table whose trailing rows are empty, followed by a table with the same header (review P1/P2): the text
      // "H H b" fits only a repeated header plus the second table's own header; "H b" also fits a layout where
      // the second table's header was lost, so it cannot be certified.
      const empties = Array.from({ length: 6 }, (_, index) => cell('', 2 + index));
      const spill: SourceProjection = { body: [{ text: 'TITLE' }, cell('H', 0), cell('a', 1), ...empties, cell('H', 0, 1), cell('b', 1, 1), { text: 'END' }], footers: [null] };
      expect(comparePdfWords(spill, ['TITLE\nH\na\n', 'H\nH\nb\nEND\n'])).toMatchObject({ passed: true, knownGenerated: { repeatedTableHeaders: [{ page: 2, table: 0 }] } });
      expect(comparePdfWords(spill, ['TITLE\nH\na\n', 'H\nb\nEND\n'])).toMatchObject({ passed: false, unverifiedTableHeaders: [{ page: 2, words: 'H', reason: expect.stringMatching(/more than one page break/) }] });
      // The same with the second table in a new section: a changed footer and a lost header are not hidden.
      const spillSections: SourceProjection = {
        body: [{ text: 'TITLE', section: 0 }, { ...cell('H', 0), section: 0 }, { ...cell('a', 1), section: 0 }, ...empties.map((entry) => ({ ...entry, section: 0 })), { ...cell('H', 0, 1), section: 1 }, { ...cell('b', 1, 1), section: 1 }, { text: 'END', section: 1 }],
        footers: [['A'], ['B']],
      };
      expect(comparePdfWords(spillSections, ['A\nTITLE\nH\na\n', 'A\nH\n', 'B\nH\nb\nEND\n']).passed).toBe(true);
      expect(comparePdfWords(spillSections, ['A\nTITLE\nH\na\n', 'B\nH\n', 'B\nb\nEND\n']).passed).toBe(false);
      expect(comparePdfWords(spillSections, ['A\nTITLE\nH\na\n', 'A\nH\n', 'B\nb\nEND\n']).passed).toBe(false);
      // A spilled row remainder stays in its own section: a spill page wearing the next section's footer fails.
      expect(comparePdfWords(spillSections, ['A\nTITLE\nH\na\n', 'B\nH\n', 'B\nH\nb\nEND\n']).passed).toBe(false);

      // A wordless continuation page of section 0 cannot be relabelled as section 1 by inventing an empty start
      // page before LAST: every page must hold something (final review P1).
      const wordless: SourceProjection = {
        body: [{ text: 'FIRST', section: 0 }, { ...cell('', 0), section: 0 }, ...Array.from({ length: 6 }, (_, index) => ({ ...cell('', 1 + index), section: 0 })), { text: 'LAST', section: 1 }],
        footers: [['A'], ['B']],
      };
      expect(comparePdfWords(wordless, ['A\nFIRST\n', 'A\n', 'B\nLAST\n']).passed).toBe(true);
      expect(comparePdfWords(wordless, ['A\nFIRST\n', 'B\n', 'B\nLAST\n'])).toMatchObject({ passed: false, footerMismatches: [{ page: 2, expected: 'A', found: 'B' }] });

      // A row split across pages comes out cell fragment by cell fragment (final review P2): it is read back in
      // cell order only when every word of the row is there exactly once.
      const left = Array.from({ length: 10 }, (_, index) => `l${index}`);
      const right = Array.from({ length: 10 }, (_, index) => `r${index}`);
      const splitRow: SourceProjection = { body: [{ text: 'T' }, cell('LEFT', 0), cell('RIGHT', 0), cell(left.join(' '), 1), cell(right.join(' '), 1), { text: 'END' }], footers: [null] };
      const splitPages = (l: string[], r: string[]) => [`T LEFT RIGHT ${l.slice(0, 4).join(' ')} ${r.slice(0, 3).join(' ')}\n`, `LEFT RIGHT ${l.slice(4).join(' ')} ${r.slice(3).join(' ')} END\n`];
      expect(comparePdfWords(splitRow, splitPages(left, right))).toMatchObject({ passed: true, knownGenerated: { repeatedTableHeaders: [{ page: 2, table: 0 }], splitRows: [{ table: 0, row: 1, pages: [1, 2] }] } });
      expect(comparePdfWords(splitRow, splitPages(left.filter((word) => word !== 'l5'), right))).toMatchObject({ passed: false, missing: expect.arrayContaining([expect.objectContaining({ words: 'l5' })]) });
      expect(comparePdfWords(splitRow, splitPages(left, right.filter((word) => word !== 'r1'))).passed).toBe(false);
      expect(comparePdfWords(splitRow, splitPages(left, [...right.slice(0, 3), 'r2', ...right.slice(3)])).passed).toBe(false);
      expect(comparePdfWords(splitRow, splitPages(left, [...right.slice(0, 3), ...right.slice(4), 'r3'])).passed).toBe(false);

      // A split row's continuation page keeps the row's section and footer (final review 2, P1): with an empty
      // header there is no repeated header to identify the page, yet a footer from the next section still fails.
      const emptyHeaderSplit: SourceProjection = {
        body: [{ text: 'T', section: 0 }, { ...cell('', 0), section: 0 }, { ...cell('', 0), section: 0 }, { ...cell(left.join(' '), 1), section: 0 }, { ...cell(right.join(' '), 1), section: 0 },
          { ...cell('', 0, 1), section: 1 }, { ...cell('', 1, 1), section: 1 }, { text: 'END', section: 1 }],
        footers: [['A'], ['B']],
      };
      const emptyHeaderPages = (footer: string) => [`A\nT ${left.slice(0, 4).join(' ')} ${right.slice(0, 3).join(' ')}\n`, `${footer}\n${left.slice(4).join(' ')} ${right.slice(3).join(' ')}\n`, 'B\nEND\n'];
      expect(comparePdfWords(emptyHeaderSplit, emptyHeaderPages('A'))).toMatchObject({ passed: true, knownGenerated: { splitRows: [{ table: 0, row: 1, pages: [1, 2] }] } });
      expect(comparePdfWords(emptyHeaderSplit, emptyHeaderPages('B'))).toMatchObject({ passed: false, footerMismatches: [{ page: 2, expected: 'A', found: 'B' }] });

      // A continuation page cannot also start the next section (final review 3, P1): section 1's text on the
      // split row's continuation page fails even though the footer matches the row's section.
      const pinnedSections: SourceProjection = {
        body: [{ text: 'T', section: 0 }, { ...cell('L', 0), section: 0 }, { ...cell('R', 0), section: 0 }, { ...cell('l0 l1 l2 l3', 1), section: 0 }, { ...cell('r0 r1 r2 r3', 1), section: 0 }, { text: 'END', section: 1 }],
        footers: [['A'], ['B']],
      };
      expect(comparePdfWords(pinnedSections, ['A\nT L R l0 l1 r0 r1\n', 'A\nL R l2 l3 r2 r3\n', 'B\nEND\n']).passed).toBe(true);
      expect(comparePdfWords(pinnedSections, ['A\nT L R l0 l1 r0 r1\n', 'A\nL R l2 l3 r2 r3 END\n'])).toMatchObject({ passed: false, footerMismatches: expect.arrayContaining([expect.objectContaining({ page: 2, reason: expect.stringMatching(/also holds text from section 1/) })]) });
      expect(comparePdfWords({ ...pinnedSections, body: pinnedSections.body.map((entry) => ({ ...entry })) }, ['A\nT L R l0 l1 r0 r1\n', 'B\nL R l2 l3 r2 r3\n', 'B\nEND\n']).passed).toBe(false);
      // ...nor stand in for the start of a wordless section (an empty table) that then has no page of its own.
      const wordlessAfterSplit: SourceProjection = {
        body: [...pinnedSections.body.slice(0, 5), { ...cell('', 0, 1), section: 1 }, { ...cell('', 1, 1), section: 1 }, { text: 'END', section: 2 }],
        footers: [['A'], ['B'], ['C']],
      };
      expect(comparePdfWords(wordlessAfterSplit, ['A\nT L R l0 l1 r0 r1\n', 'A\nL R l2 l3 r2 r3\n', 'B\n', 'C\nEND\n']).passed).toBe(true);
      expect(comparePdfWords(wordlessAfterSplit, ['A\nT L R l0 l1 r0 r1\n', 'A\nL R l2 l3 r2 r3\n', 'C\nEND\n']).passed).toBe(false);

      // A header row that itself splits across pages is source content, read back in cell order (final review 2, P2).
      const hl = Array.from({ length: 10 }, (_, index) => `h${index}`);
      const hr = Array.from({ length: 10 }, (_, index) => `k${index}`);
      const headerSplit: SourceProjection = { body: [{ text: 'T' }, cell(hl.join(' '), 0), cell(hr.join(' '), 0), cell('x', 1), cell('y', 1), { text: 'END' }], footers: [null] };
      const headerPages = (l: string[], r: string[]) => [`T ${l.slice(0, 4).join(' ')} ${r.slice(0, 3).join(' ')}\n`, `${l.slice(4).join(' ')} ${r.slice(3).join(' ')} x y END\n`];
      expect(comparePdfWords(headerSplit, headerPages(hl, hr))).toMatchObject({ passed: true, knownGenerated: { splitRows: [{ table: 0, row: 0, pages: [1, 2] }] } });
      expect(comparePdfWords(headerSplit, headerPages(hl.filter((word) => word !== 'h5'), hr)).passed).toBe(false);
      expect(comparePdfWords(headerSplit, headerPages(hl, [...hr.slice(0, 3), 'k2', ...hr.slice(3)])).passed).toBe(false);

      // Repeated words in a split row do not make the search explode (final review 2, P2): 4 cells of 20 "a",
      // split 5/7/7/1 per cell over four pages, is read back at once; a lost "a" still fails.
      const repeated: SourceProjection = { body: [{ text: 'T' }, ...['H0', 'H1', 'H2', 'H3'].map((header) => cell(header, 0)), ...Array.from({ length: 4 }, () => cell(Array.from({ length: 20 }, () => 'a').join(' '), 1)), { text: 'END' }], footers: [null] };
      const fragment = (count: number) => Array.from({ length: 4 }, () => Array.from({ length: count }, () => 'a').join(' ')).join(' ');
      const repeatedPages = ['T H0 H1 H2 H3 ' + fragment(5), 'H0 H1 H2 H3 ' + fragment(7), 'H0 H1 H2 H3 ' + fragment(7), 'H0 H1 H2 H3 ' + fragment(1) + ' END'];
      const started = Date.now();
      expect(comparePdfWords(repeated, repeatedPages)).toMatchObject({ passed: true, knownGenerated: { splitRows: [{ table: 0, row: 1, pages: [1, 2, 3, 4] }] } });
      expect(comparePdfWords(repeated, [...repeatedPages.slice(0, 3), 'H0 H1 H2 H3 ' + fragment(1).replace(/^a /u, '') + ' END']).passed).toBe(false);
      expect(Date.now() - started).toBeLessThan(5_000);

      // Too many possible placements to check is a failure, even when the page heads are wordless (final review P3).
      const emptyTables: SourceBodyEntry[] = [{ text: 'START' }];
      for (let id = 0; id < 12; id += 1) for (let row = 0; row < 3; row += 1) emptyTables.push(cell('', row, id));
      emptyTables.push({ text: 'END' });
      expect(comparePdfWords({ body: emptyTables, footers: [null] }, ['START', ...Array.from({ length: 18 }, () => ''), 'END'])).toMatchObject({ passed: false, unverifiedTableHeaders: expect.arrayContaining([expect.objectContaining({ reason: expect.stringMatching(/too many possible placements/) })]) });

      // List labels follow the grammar's numbering definition.
      expect([listMarker(true, 0, 3), listMarker(true, 1, 2), listMarker(true, 1, 27), listMarker(true, 2, 4), listMarker(true, 2, 14), listMarker(false, 0, 1), listMarker(false, 2, 9)])
        .toEqual(['3.', '(b)', '(aa)', '(iv)', '(xiv)', '•', '▪']);
      // A second table with the same header starting the next page is ambiguous in text: it also fits table 0's last
      // row spilling onto the page (header repeated) with table 1's own header lost. That fails (a false failure).
      const two: SourceProjection = { body: [cell('Holder', 0), cell('Shares', 0), cell('A', 1), cell('1', 1), cell('Holder', 0, 1), cell('Shares', 0, 1), cell('C', 1, 1), cell('3', 1, 1)], footers: [null] };
      expect(comparePdfWords(two, ['Holder Shares\nA 1\n', 'Holder Shares\nC 3\n'])).toMatchObject({ passed: false, unverifiedTableHeaders: [{ page: 2, reason: expect.stringMatching(/more than one page break/) }] });
      // A table's last row spilling its empty remainder onto the next page repeats the header there (seen in LibreOffice).
      expect(comparePdfWords({ body: [cell('HA', 0), cell('HB', 0), cell('r6', 1), cell('x6', 1), { text: 'END' }], footers: [null] }, ['HA HB r6 x6\n', 'HA HB\nEND\n'])).toMatchObject({ passed: true, knownGenerated: { repeatedTableHeaders: [{ page: 2, table: 0 }] } });
    },
  );
  test.openspec('[SDX-MDOC-CREATE-12] texts too different to align fail rather than pass')(
    'Scenario: texts too different to align fail rather than pass',
    async () => {
      const words = Array.from({ length: 1200 }, (_, index) => `w${index}`);
      const other = Array.from({ length: 1200 }, (_, index) => `x${index}`);
      const result = comparePdfWords({ body: [{ text: words.join(' ') }], footers: [null] }, [other.join(' ')]);
      expect(result.alignment).toBe('over-budget');
      expect(result.passed).toBe(false);
      expect(result.missing[0]!.words.split(' ')).toHaveLength(1200);
    },
  );

  test.openspec('[SDX-MDOC-CREATE-13] a failed verification leaves a mismatch report and publishes nothing')(
    'Scenario: a failed verification leaves a mismatch report and publishes nothing',
    async () => {
      const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'sdx-create-report-')));
      /** Fake renderer whose text layer is whatever the test says. */
      const pdfText = (text: string): PdfRenderTools => ({
        resolve: (name) => `/fake/${name}`,
        async run(command, args) {
          if (command.endsWith('soffice')) {
            const outdir = args[args.indexOf('--outdir') + 1]!;
            await mkdir(outdir, { recursive: true });
            await writeFile(path.join(outdir, 'input.pdf'), '%PDF-fake');
            return { code: 0, stdout: '', stderr: '' };
          }
          return { code: 0, stdout: text, stderr: '' };
        },
      });
      try {
        const source = path.join(dir, 'consent.mdoc');
        await writeFile(source, '# CONSENT\n\nThe Board approves the plan.\n\nThe officers may act.');
        const out = path.join(dir, 'out');
        const first = await runCreateCommand([source, out, '--pdf'], { renderTools: pdfText('CONSENT\nThe Board approves the plan.\nThe officers may act.\n\f') });
        expect(first.pdf).toMatchObject({ status: 'passed', words: { passed: true, expectedWords: 10 } });
        expect(first.pdf).not.toHaveProperty('pageTexts');
        expect(first.summary).toContain('pdf words ok (10 source words)');
        const certificatePath = path.join(out, 'consent.verification.json');
        const certificate = await readFile(certificatePath, 'utf8');
        expect(JSON.parse(certificate).pdf.words.passed).toBe(true);
        const snapshot = async () => Object.fromEntries(await Promise.all((await readdir(out)).filter((name) => !name.endsWith('.failed-verification.json')).sort().map(async (name) => [name, (await readFile(path.join(out, name))).toString('base64')] as const)));
        const before = await snapshot();

        // The PDF passes the old first/last-paragraph check but drops a middle word.
        const dropped = pdfText('CONSENT\nThe Board approves plan.\nThe officers may act.\n\f');
        const error = await runCreateCommand([source, out, '--replace', '--pdf'], { renderTools: dropped }).then(() => undefined, (caught: Error & { code?: string; reportPath?: string }) => caught);
        const report = path.join(out, 'consent.failed-verification.json');
        expect(error).toMatchObject({ code: 'CREATION_PDF_WORDS_MISMATCH', reportPath: report });
        expect(error!.message).toContain(`Mismatch report: ${report}`);
        expect(error!.message).toContain('Nothing was published');
        const written = JSON.parse(await readFile(report, 'utf8'));
        expect(written).toMatchObject({ kind: 'markdoc-create-failure', code: 'CREATION_PDF_WORDS_MISMATCH', published: false, source: 'consent.mdoc' });
        expect(written.details.words.missing).toEqual([{ words: 'the', before: 'CONSENT The Board approves', after: 'plan. The officers may' }]);
        expect(written.details).not.toHaveProperty('pageTexts');
        // The successful certificate and every published output are untouched.
        expect(await snapshot()).toEqual(before);
        expect(await readFile(certificatePath, 'utf8')).toBe(certificate);
        expect((await readdir(out)).filter((name) => name.startsWith('.'))).toEqual([]);

        // The next failed build replaces the report.
        const extraWord = pdfText('CONSENT\nThe Board approves the whole plan.\nThe officers may act.\n\f');
        await expect(runCreateCommand([source, out, '--replace', '--pdf'], { renderTools: extraWord })).rejects.toMatchObject({ code: 'CREATION_PDF_WORDS_MISMATCH' });
        const replaced = JSON.parse(await readFile(report, 'utf8'));
        expect(replaced.details.words).toMatchObject({ missing: [], unexplainedExtra: [{ words: 'whole' }] });
        expect(await snapshot()).toEqual(before);

        // While another run holds the stem lock, nothing is written: not even the report.
        const reportBytes = await readFile(report, 'utf8');
        await writeFile(path.join(out, '.consent.create.lock'), '1\n');
        await expect(runCreateCommand([source, out, '--replace', '--pdf'], { renderTools: dropped })).rejects.toMatchObject({ code: 'CREATION_LOCKED' });
        await expect(runCreateCommand([source, out, '--replace', '--no-pdf'])).rejects.toMatchObject({ code: 'CREATION_LOCKED' });
        expect(await readFile(report, 'utf8')).toBe(reportBytes);
        await rm(path.join(out, '.consent.create.lock'));
        expect(await snapshot()).toEqual(before);

        // A verification failure in a new directory leaves only the report.
        const fresh = path.join(dir, 'fresh');
        await expect(runCreateCommand([source, fresh, '--pdf'], { renderTools: dropped })).rejects.toMatchObject({ code: 'CREATION_PDF_WORDS_MISMATCH' });
        expect(await readdir(fresh)).toEqual(['consent.failed-verification.json']);

        // The next successful build removes the stale report.
        await runCreateCommand([source, out, '--replace', '--no-pdf']);
        expect((await readdir(out)).sort()).toEqual(['consent.docx', 'consent.txt', 'consent.verification.json']);

        // A report path occupied by a directory: the failure is still reported, naming why no report was written.
        await mkdir(path.join(out, 'consent.failed-verification.json'));
        const blocked = await runCreateCommand([source, out, '--replace', '--pdf'], { renderTools: dropped }).then(() => undefined, (caught: Error & { reportPath?: string | null }) => caught);
        expect(blocked).toMatchObject({ code: 'CREATION_PDF_WORDS_MISMATCH', reportPath: null });
        expect(blocked!.message).toMatch(/could not be written \(.*not a file\)/);
        expect((await readdir(out)).filter((name) => name.startsWith('.'))).toEqual([]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

});

const realTools = defaultPdfRenderTools();
const describeWithLibreOffice = realTools.resolve('soffice') && realTools.resolve('pdftotext') ? describe : describe.skip;

describeWithLibreOffice('Traceability: PDF word check with a real LibreOffice', () => {
  test.openspec('[SDX-MDOC-CREATE-12] a real LibreOffice PDF of every construct matches the source word for word')(
    'Scenario: a real LibreOffice PDF of every construct matches the source word for word',
    async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'sdx-create-pdf-words-'));
      try {
        const source = path.join(dir, 'full.mdoc');
        await writeFile(source, FULL_SOURCE);
        const result = await runCreateCommand([source, path.join(dir, 'out'), '--require-pdf']);
        expect(result.pdf).toMatchObject({ status: 'passed', words: { passed: true, alignment: 'complete', missing: [], unexplainedExtra: [] } });
        const words = (result.pdf as { words: { knownGenerated: { footerRegions: string[]; listMarkers: number } } }).words;
        expect(words.knownGenerated).toMatchObject({ footerRegions: ['Confidential Draft 1', 'Signature Page'], listMarkers: 2 });

        // Table cells that wrap onto several lines still read in document order.
        const wrapped = path.join(dir, 'wrapped.mdoc');
        await writeFile(wrapped, [
          '---', 'footer: Draft', 'page-numbers: true', '---', '', '# TABLE', '',
          '{% table widths="30,70" %}', '* Name', '* Description', '---',
          '* Holder One With A Rather Long Name That Wraps',
          '* This description is long enough that it will certainly wrap across several lines inside its narrow cell of the table.',
          '---', '* Two', '* Short.', '{% /table %}', '', 'After the table.',
        ].join('\n'));
        const table = await runCreateCommand([wrapped, path.join(dir, 'out'), '--require-pdf']);
        expect(table.pdf).toMatchObject({ status: 'passed', words: { passed: true, missing: [], unexplainedExtra: [], footerMismatches: [], knownGenerated: { footerRegions: ['Draft 1'] } } });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );
  test.openspec('[SDX-MDOC-CREATE-12] a real LibreOffice PDF with fallback-font arrows matches, and an arrow whose box moves fails')(
    'Scenario: a real LibreOffice PDF with fallback-font arrows matches, and an arrow whose box moves fails',
    async () => {
      // The #1806 repro: Times New Roman has no "➔", so LibreOffice draws the arrows in a fallback font.
      const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'sdx-create-pdf-arrows-')));
      try {
        const profile = path.join(dir, 'p.json');
        await writeFile(profile, JSON.stringify({ font: 'Times New Roman', sizePt: 12, justify: true }));
        const text = 'For more on this topic, see the material in folder 800000-PET ➔ Topics ➔ Misc. Specific Deal Terms ➔ Damages and Limitations.';
        const sources = {
          body: ['---', 'title: Synthetic', 'page-numbers: true', '---', '', text, ''],
          note: ['---', 'title: Synthetic', 'page-numbers: true', '---', '', 'Paragraph 0 refers to the share number.{% fnref id="f0" /%}', '', `{% footnote id="f0" %}${text}{% /footnote %}`, ''],
        };
        const pdftotext = realTools.resolve('pdftotext')!;
        for (const [name, lines] of Object.entries(sources)) {
          const file = path.join(dir, `${name}.mdoc`);
          await writeFile(file, lines.join('\n'));
          const result = await runCreateCommand([file, path.join(dir, 'out'), '--require-pdf', '--style-profile', profile]);
          expect(result.pdf, name).toMatchObject({ status: 'passed', words: { passed: true, missing: [], unexplainedExtra: [], footnoteMismatches: [] } });
          // Where this LibreOffice and pdftotext read the arrows at a line end, the certificate says so.
          const rawText = execFileSync(pdftotext, ['-raw', path.join(dir, 'out', `${name}.pdf`), '-'], { encoding: 'utf8' });
          if (!rawText.includes('800000-PET ➔')) {
            expect((result.pdf as { words: { knownGenerated: { movedGlyphs: unknown[] } } }).words.knownGenerated.movedGlyphs.length, name).toBeGreaterThan(0);
          }
          // Negative control on the real render: the first arrow's box moved to the right edge of the page, so the word
          // check reads it at the end of its line, where the source does not put it.
          const changed: PdfRenderTools = {
            resolve: (tool) => realTools.resolve(tool),
            async run(command, args) {
              const ran = await realTools.run(command, args);
              return command === pdftotext && args.includes('-bbox') ? { ...ran, stdout: ran.stdout.replace(/xMin="[\d.]+"( yMin="[\d.]+") xMax="[\d.]+"(.*?>➔<)/u, 'xMin="590"$1 xMax="600"$2') } : ran;
            },
          };
          await expect(runCreateCommand([file, path.join(dir, 'changed'), '--require-pdf', '--style-profile', profile], { renderTools: changed }), name).rejects.toMatchObject({ code: 'CREATION_PDF_WORDS_MISMATCH' });
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );
  test.openspec('[SDX-MDOC-CREATE-12] a real LibreOffice PDF that breaks a page between bracketed alternatives matches, and a changed alternative fails')(
    'Scenario: a real LibreOffice PDF that breaks a page between bracketed alternatives matches, and a changed alternative fails',
    async () => {
      // The #1777 repro: slide "[Alpha][the Beta Company]" along the last lines of page 1. Where LibreOffice breaks
      // depends on its version, so every position must pass and at least one must break the page at the pair.
      const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'sdx-create-pdf-page-pair-')));
      try {
        const profile = path.join(dir, 'p.json');
        await writeFile(profile, JSON.stringify({ font: 'Times New Roman', sizePt: 12, justify: true }));
        const filler = Array.from({ length: 12 }, () => 'Filler text for spacing only.').join(' ');
        const sourceFor = (pad: number) => ['---', 'title: Synthetic', 'page-numbers: true', '---', '', ...Array.from({ length: 8 }, () => [filler, '']).flat(),
          `${Array.from({ length: pad }, () => 'lorem').join(' ')} between the landlord and [Alpha][the Beta Company], as tenant, of the premises and the remaining words of this sentence continue for a while to fill out the line and more.`, ''].join('\n');
        const pdftotext = realTools.resolve('pdftotext')!;
        const brokenAt: number[] = [];
        for (let pad = 45; pad <= 65; pad += 1) {
          const file = path.join(dir, `pair-${pad}.mdoc`);
          await writeFile(file, sourceFor(pad));
          const result = await runCreateCommand([file, path.join(dir, 'out'), '--require-pdf', '--style-profile', profile]);
          expect(result.pdf, `pad ${pad}`).toMatchObject({ status: 'passed', words: { passed: true, missing: [], unexplainedExtra: [] } });
          // Independently of the check: page 1 of the PDF ends with the first alternative.
          const pages = execFileSync(pdftotext, ['-raw', path.join(dir, 'out', `pair-${pad}.pdf`), '-'], { encoding: 'utf8' }).split('\f');
          if (pages[0]!.trim().split(/\s+/u).at(-1) === '[Alpha]') {
            brokenAt.push(pad);
            expect(result.pdf, `pad ${pad}`).toMatchObject({ words: { knownGenerated: { wrappedHyphens: [{ page: 1, words: '[Alpha] [the' }] } } });
          }
        }
        expect(brokenAt.length).toBeGreaterThan(0);

        // Negative control on a real render: the same PDF with an alternative changed in its text layer fails.
        const pad = brokenAt[0]!;
        const changed: PdfRenderTools = {
          resolve: (name) => realTools.resolve(name),
          async run(command, args) {
            const ran = await realTools.run(command, args);
            return command === pdftotext ? { ...ran, stdout: ran.stdout.replaceAll('[the Beta', '[a Beta') } : ran;
          },
        };
        const file = path.join(dir, 'changed.mdoc');
        await writeFile(file, sourceFor(pad));
        await expect(runCreateCommand([file, path.join(dir, 'out'), '--require-pdf', '--style-profile', profile], { renderTools: changed })).rejects.toMatchObject({ code: 'CREATION_PDF_WORDS_MISMATCH' });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    300_000,
  );
  test.openspec('[SDX-MDOC-CREATE-12] real multi-page PDFs: repeated table headers, section footers and numeric footers')(
    'Scenario: real multi-page PDFs: repeated table headers, section footers and numeric footers',
    async () => {
      const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'sdx-create-pdf-pages-')));
      try {
        const build = async (name: string, lines: string[], profile?: object) => {
          const file = path.join(dir, `${name}.mdoc`);
          await writeFile(file, lines.join('\n'));
          const profileArgs: string[] = [];
          if (profile) {
            await writeFile(path.join(dir, `${name}.json`), JSON.stringify(profile));
            profileArgs.push('--style-profile', path.join(dir, `${name}.json`));
          }
          return runCreateCommand([file, path.join(dir, 'out'), '--require-pdf', ...profileArgs]);
        };
        const rows = Array.from({ length: 65 }, (_, index) => [`* Holder ${index + 1}`, `* Description ${index + 1} ordinary terms apply.`, '---']).flat().slice(0, -1);
        const longTable = await build('long-table', ['---', 'footer: Draft', 'page-numbers: true', '---', '', '# TABLE', '', '{% table widths="30,70" %}', '* Holder', '* Description', '---', ...rows, '{% /table %}', '', 'After the table.']);
        expect(longTable.pdf).toMatchObject({ status: 'passed', pageCount: 2, words: { passed: true, footerMismatches: [], knownGenerated: { footerRegions: ['Draft 1', 'Draft 2'], repeatedTableHeaders: [{ page: 2, table: 0 }] } } });

        const numeric = await build('numeric', ['---', 'footer: 123', 'page-numbers: true', '---', '', '# TITLE', '', 'Body final.']);
        expect(numeric.pdf).toMatchObject({ status: 'passed', words: { passed: true, knownGenerated: { footerRegions: ['123 1'] } } });

        const sections = await build('sections', [
          '---', 'footer: First Footer', 'page-numbers: true', '---', '', '# SECTIONS', '', 'First body.', '', '{% page-break /%}', '', 'Still first section.', '',
          '{% section /%}', '', 'Inherited footer.', '', '{% section footer="Last Footer" /%}', '', 'Last body.', '', '{% section page-numbers=false /%}', '', 'No footer here.',
        ]);
        const identical = await build('identical', [
          '# TABLES', '', '{% table %}', '* Holder', '* Description', '---', '* First', '* Short.', '{% /table %}', '',
          'Between the tables.', '', '{% table widths="30,70" %}', '* Holder', '* Description', '---', ...rows, '{% /table %}',
        ]);
        expect(identical.pdf).toMatchObject({ status: 'passed', pageCount: 2, words: { passed: true, knownGenerated: { repeatedTableHeaders: [{ page: 2, table: 1 }] } } });

        const prefixRows = Array.from({ length: 65 }, (_, index) => ['---', `* r${index}`, '* X']).flat();
        const prefixTables = await build('prefix', ['# TITLE', '', '{% table %}', '* H', '* ', '---', '* a', '* foo', '{% /table %}', '', 'BETWEEN', '', '{% table %}', '* H', '* X', ...prefixRows, '{% /table %}', '', 'END']);
        expect(prefixTables.pdf).toMatchObject({ status: 'passed', pageCount: 2, words: { passed: true, unverifiedTableHeaders: [], knownGenerated: { repeatedTableHeaders: [{ page: 2, table: 1 }] } } });

        const emptyRows = Array.from({ length: 75 }, () => ['---', '* ']).flat();
        const spill = await build('spill', ['# TITLE', '', '{% table %}', '* H', '---', '* a', ...emptyRows, '{% /table %}', '', '{% table %}', '* H', '---', '* b', '{% /table %}', '', 'END']);
        expect(spill.pdf).toMatchObject({ status: 'passed', pageCount: 2, words: { passed: true, knownGenerated: { repeatedTableHeaders: [{ page: 2, table: 0 }] } } });

        // Slide a table across the page bottom: every page break LibreOffice actually makes must be explained,
        // including a header kept with its first row and a last row whose empty remainder spills onto the next page.
        for (let lines = 22; lines <= 28; lines += 1) {
          const filler = Array.from({ length: lines }, (_, index) => [`Line ${index + 1}.`, '']).flat();
          const tableRows = Array.from({ length: 6 }, (_, index) => ['---', `* r${index + 1}`, `* x${index + 1}`]).flat();
          const slid = await build(`slide-${lines}`, ['# T', '', ...filler, '{% table %}', '* HA', '* HB', ...tableRows, '{% /table %}', '', 'END']);
          expect(slid.pdf, `${lines} lines`).toMatchObject({ status: 'passed', words: { passed: true } });
        }

        // A row whose two cells split across pages (final review P2).
        const leftWords = Array.from({ length: 100 }, (_, index) => `left${index}`).join(' ');
        const rightWords = Array.from({ length: 100 }, (_, index) => `right${index}`).join(' ');
        const fillerLines = Array.from({ length: 22 }, (_, index) => [`Filler ${index + 1}.`, '']).flat();
        const splitRow = await build('split-row', ['# T', '', ...fillerLines, '{% table %}', '* LEFT', '* RIGHT', '---', `* ${leftWords}`, `* ${rightWords}`, '{% /table %}', '', 'END']);
        expect(splitRow.pdf).toMatchObject({ status: 'passed', words: { passed: true, knownGenerated: { splitRows: [{ table: 0, row: 1 }] } } });

        // An empty-header table whose row splits before a new section (final review 2, P1, clean render).
        const emptyHeaderRow = await build('empty-header-split', ['---', 'footer: A', '---', '', '# TITLE', '', ...fillerLines, '{% table %}', '* ', '* ', '---', `* ${leftWords}`, `* ${rightWords}`, '{% /table %}', '', '{% section footer="B" /%}', '', '{% table %}', '* ', '---', '* ', '{% /table %}', '', 'END']);
        expect(emptyHeaderRow.pdf).toMatchObject({ status: 'passed', words: { passed: true, knownGenerated: { footerRegions: ['A', 'A', 'B'] } } });

        // A header row that itself spans pages (final review 2, P2).
        const headerLeft = Array.from({ length: 300 }, (_, index) => `hleft${index}`).join(' ');
        const headerRight = Array.from({ length: 300 }, (_, index) => `hright${index}`).join(' ');
        const longHeader = await build('long-header', ['# T', '', '{% table %}', `* ${headerLeft}`, `* ${headerRight}`, '---', '* x', '* y', '{% /table %}', '', 'END']);
        expect(longHeader.pdf).toMatchObject({ status: 'passed', words: { passed: true, knownGenerated: { splitRows: [expect.objectContaining({ table: 0, row: 0 })] } } });

        // Repeated words in a row split over four pages (final review 2, P2 performance).
        const repeatedCell = Array.from({ length: 20 }, (_, index) => (index < 19 ? 'a\\' : 'a')).map((line, index) => (index === 0 ? `* ${line}` : `  ${line}`));
        const started = Date.now();
        const repeatedRow = await build('repeated-row', ['# T', '', '{% table %}', '* H0', '* H1', '* H2', '* H3', '---', ...repeatedCell, ...repeatedCell, ...repeatedCell, ...repeatedCell, '{% /table %}', '', 'END'], { lineSpacing: 7 });
        expect(repeatedRow.pdf).toMatchObject({ status: 'passed', words: { passed: true } });
        expect(Date.now() - started).toBeLessThan(60_000);

        // A wordless table continuation in section 0 before a new section (final review P1, clean render).
        const emptyBody = Array.from({ length: 75 }, () => ['---', '* ']).flat();
        const wordlessPage = await build('wordless-page', ['---', 'footer: A', '---', '', 'FIRST', '', '{% table %}', '* ', ...emptyBody, '{% /table %}', '', '{% section footer="B" /%}', '', 'LAST']);
        expect(wordlessPage.pdf).toMatchObject({ status: 'passed', words: { passed: true, footerMismatches: [] } });

        const blankSection = await build('blank-section', ['---', 'footer: A', '---', '', 'FIRST', '', '{% section footer="B" /%}', '', '{% table %}', '* ', '* ', '---', '* ', '* ', '{% /table %}', '', '{% section /%}', '', 'LAST']);
        expect(blankSection.pdf).toMatchObject({ status: 'passed', pageCount: 3, words: { passed: true, footerMismatches: [], knownGenerated: { footerRegions: ['A', 'B', 'B'] } } });

        expect(sections.pdf).toMatchObject({ status: 'passed', words: { passed: true, knownGenerated: { footerRegions: ['First Footer 1', 'First Footer 2', 'First Footer 3', 'Last Footer', ''] } } });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );
});

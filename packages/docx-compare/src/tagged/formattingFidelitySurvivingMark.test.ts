/**
 * Formatting fidelity reads a paragraph merge with the mark that survives it
 * (#1664).
 *
 * When a projection removes a paragraph mark, the paragraph's content joins
 * the following paragraph and takes the surviving mark's properties: the spec,
 * Aspose.Words and Word (`scripts/oracle/word/evidence/issue-873-word-16.114.json`)
 * agree, and the paragraph-property check (#1493) already reads merges that
 * way. The tagged acceptor keeps the leading paragraph's properties, as
 * LibreOffice does, and the fidelity check used to measure with it, refusing a
 * redline whose rejected inserted paragraph ran into an empty original
 * paragraph. These cases pin the new reading, the terminal-residue excuse it
 * shares with the topology check (#1027), and a real divergence that must
 * still fail.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @see https://github.com/UseJunior/safe-docx/issues/1664
 */

import { describe, expect } from 'vitest';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { testAllure, type AllureBddContext } from '../testing/allure-test.js';
import { compareDocumentsAtomizer } from './pipeline.js';
import { compareSourceProjectedFormattingFidelity, type ProjectedFormattingFidelity } from './formattingFidelity.js';
import { projectWithSurvivingMarkProperties, TERMINAL_RESIDUE_NAMESPACE } from './paragraphPropertyParity.js';
import { parseDocumentXml } from './xmlToWmlElement.js';

const TEST_FEATURE = 'read-formatting-fidelity-with-surviving-marks';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Formatting Fidelity Merge Reading',
    severity: 'critical',
  })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.13.5.15' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REVISION = 'w:author="Comparison" w:date="2026-12-06T00:00:00Z"';
const documentXmlFromBodyXml = (body: string): string =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`;
const paragraph = (text: string, pPr = ''): string =>
  `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${text ? `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>` : ''}</w:p>`;
/** The empty paragraph the original already has: centred, spaced above, small mark font. */
const EMPTY_PROPERTIES = '<w:spacing w:before="240" w:after="0"/><w:jc w:val="center"/><w:rPr><w:sz w:val="16"/></w:rPr>';
/** The inserted paragraph: right-aligned, spaced below, large bold mark font. */
const INSERTED_PROPERTIES = '<w:spacing w:before="0" w:after="480"/><w:jc w:val="right"/><w:rPr><w:b/><w:sz w:val="40"/></w:rPr>';

/** The alignment and mark font size of the body's empty paragraph in `xml`. */
function emptyParagraphFormatting(xml: string): { alignment: string | null; markSize: string | null } {
  const empty = Array.from(parseDocumentXml(xml).getElementsByTagNameNS(W, 'p'))
    .find((element) => (element.textContent ?? '') === '')!;
  const alignment = empty.getElementsByTagNameNS(W, 'jc')[0]?.getAttributeNS(W, 'val') ?? null;
  const markSize = empty.getElementsByTagNameNS(W, 'sz')[0]?.getAttributeNS(W, 'val') ?? null;
  return { alignment, markSize };
}

describe('formatting fidelity reads paragraph merges with the surviving mark (#1664)', () => {
  test.openspec('[SDX-CMP-FIDMARK-01] An inserted paragraph before an empty original paragraph publishes')(
    'publishes an inserted paragraph that runs into an empty original paragraph on Reject All',
    async ({ given, when, then }: AllureBddContext) => {
      const original = await given('an original with a formatted empty paragraph between two paragraphs', () =>
        buildDocxFromBodyXml(paragraph('One') + paragraph('', EMPTY_PROPERTIES) + paragraph('Two')));
      const revised = await given('a revision that inserts a differently formatted paragraph before it', () =>
        buildDocxFromBodyXml(paragraph('One') + paragraph('New paragraph text', INSERTED_PROPERTIES) +
          paragraph('', EMPTY_PROPERTIES) + paragraph('Two')));
      let measured: { fidelity: ProjectedFormattingFidelity; candidateXml: string } | undefined;
      await when('the pair is compared', () =>
        compareDocumentsAtomizer(original, revised, {
          author: 'Comparison',
          date: new Date('2026-12-06T00:00:00Z'),
          taggedTreeFormattingFidelityEvaluator: (originalXml, revisedXml, candidateXml) => {
            const fidelity = compareSourceProjectedFormattingFidelity(originalXml, revisedXml, candidateXml);
            measured = { fidelity, candidateXml };
            return fidelity;
          },
        }));
      await then('the comparison publishes with both formatting-fidelity scores exactly 1', () => {
        expect(measured!.fidelity.reject.score).toBe(1);
        expect(measured!.fidelity.accept.score).toBe(1);
      });
      await then('Reject All read with the surviving mark keeps the empty paragraph\'s own formatting', () => {
        expect(emptyParagraphFormatting(projectWithSurvivingMarkProperties(measured!.candidateXml, 'reject')))
          .toEqual({ alignment: 'center', markSize: '16' });
      });
    },
  );

  test.openspec('[SDX-CMP-FIDMARK-02] Terminal paragraph-mark residue is not counted against fidelity')(
    'leaves out the empty final paragraph a rejected final paragraph mark leaves, and only that one',
    async ({ given, when, then }: AllureBddContext) => {
      // Content inside a hyperlink keeps the tracked revision on the final
      // paragraph's own mark (#891), so Reject All leaves that paragraph empty.
      const originalXml = documentXmlFromBodyXml(paragraph('One'));
      const revisedXml = documentXmlFromBodyXml(paragraph('One') +
        '<w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:hyperlink w:anchor="One"><w:r><w:t>Two</w:t></w:r></w:hyperlink></w:p>');
      const tracked = await given('a candidate whose final paragraph and its mark are inserted', () => documentXmlFromBodyXml(
        paragraph('One') +
        `<w:p><w:pPr><w:jc w:val="right"/><w:rPr><w:ins w:id="1" ${REVISION}/></w:rPr></w:pPr>` +
        `<w:hyperlink w:anchor="One"><w:ins w:id="2" ${REVISION}><w:r><w:t>Two</w:t></w:r></w:ins></w:hyperlink></w:p>`));
      const untracked = await given('the same empty trailing paragraph without a mark revision', () =>
        documentXmlFromBodyXml(paragraph('One') + '<w:p><w:pPr><w:jc w:val="right"/></w:pPr></w:p>'));
      const residue = await when('Reject All fidelity is measured for the tracked candidate', () =>
        compareSourceProjectedFormattingFidelity(originalXml, revisedXml, tracked).reject);
      const extra = await when('Reject All fidelity is measured for the untracked one', () =>
        compareSourceProjectedFormattingFidelity(originalXml, revisedXml, untracked).reject);
      await then('the residue is left out', () => {
        expect(residue.unalignedActualParagraphs).toBe(0);
        expect(residue.score).toBe(1);
      });
      await then('an untracked trailing paragraph still counts', () => {
        expect(extra.unalignedActualParagraphs).toBe(1);
        expect(extra.score).toBeLessThan(1);
      });
    },
  );

  test.openspec('[SDX-CMP-FIDMARK-03] A formatting difference on a surviving paragraph still fails')(
    'still reports an alignment or mark font change on a paragraph whose mark survives',
    async ({ given, when, then }: AllureBddContext) => {
      const originalXml = documentXmlFromBodyXml(paragraph('One') + paragraph('', EMPTY_PROPERTIES) + paragraph('Two'));
      const inserted = `<w:p><w:pPr>${INSERTED_PROPERTIES.replace('<w:rPr>', `<w:rPr><w:ins w:id="1" ${REVISION}/>`)}</w:pPr>` +
        `<w:ins w:id="2" ${REVISION}><w:r><w:t>New paragraph text</w:t></w:r></w:ins></w:p>`;
      const altered = '<w:spacing w:before="240" w:after="0"/><w:jc w:val="left"/><w:rPr><w:sz w:val="28"/></w:rPr>';
      const candidate = await given('a candidate whose surviving empty paragraph lost its alignment and mark font untracked', () =>
        documentXmlFromBodyXml(paragraph('One') + inserted + paragraph('', altered) + paragraph('Two')));
      const report = await when('Reject All fidelity is measured against the original', () =>
        compareSourceProjectedFormattingFidelity(originalXml, originalXml, candidate).reject);
      await then('the divergence is reported', () => {
        expect(report.score).toBeLessThan(1);
        expect(report.divergences.map((divergence) => divergence.property)).toEqual(
          expect.arrayContaining(['alignment', 'w:rPr']));
      });
    },
  );
  test.openspec('[SDX-CMP-FIDMARK-04] A deleted paragraph after a differently formatted mark keeps its own mark')(
    'publishes a whole-paragraph deletion whose predecessor mark formats differently, deleting its own mark',
    async ({ given, when, then }: AllureBddContext) => {
      const heading = paragraph('Preliminary Notes', '<w:jc w:val="both"/><w:rPr><w:b/><w:i/></w:rPr>');
      const body = (text: string) => paragraph(text, '<w:jc w:val="both"/><w:rPr><w:i/></w:rPr>');
      const original = await given('an original whose heading mark is bold and italic and whose next paragraph mark is italic', () =>
        buildDocxFromBodyXml(heading + body('A paragraph that the revision deletes.') + body('The paragraph that stays.')));
      const revised = await given('a revision that deletes the second paragraph whole', () =>
        buildDocxFromBodyXml(heading + body('The paragraph that stays.')));
      let measured: { fidelity: ProjectedFormattingFidelity; candidateXml: string } | undefined;
      await when('the pair is compared', () =>
        compareDocumentsAtomizer(original, revised, {
          author: 'Comparison',
          date: new Date('2026-12-06T00:00:00Z'),
          taggedTreeFormattingFidelityEvaluator: (originalXml, revisedXml, candidateXml) => {
            const fidelity = compareSourceProjectedFormattingFidelity(originalXml, revisedXml, candidateXml);
            measured = { fidelity, candidateXml };
            return fidelity;
          },
        }));
      await then('the comparison publishes with an Accept All score of exactly 1', () => {
        expect(measured!.fidelity.accept.score).toBe(1);
      });
      await then('the deleted paragraph mark is the deleted paragraph\'s own, not the heading\'s', () => {
        const paragraphs = Array.from(parseDocumentXml(measured!.candidateXml).getElementsByTagNameNS(W, 'p'));
        const markDeletions = paragraphs.map((element) =>
          element.getElementsByTagNameNS(W, 'pPr')[0]?.getElementsByTagNameNS(W, 'del').length ?? 0);
        expect(markDeletions).toEqual([0, 1, 0]);
      });
    },
  );
  test.openspec('[SDX-CMP-FIDMARK-05] Only the removed final mark own paragraph is excused as residue')(
    'still counts an untracked extra paragraph that a removed final paragraph leaves last',
    async ({ given, when, then }: AllureBddContext) => {
      const originalXml = documentXmlFromBodyXml(paragraph('One'));
      const inserted = `<w:p><w:pPr><w:rPr><w:ins w:id="1" ${REVISION}/></w:rPr></w:pPr>` +
        `<w:ins w:id="2" ${REVISION}><w:r><w:t>Inserted last</w:t></w:r></w:ins></w:p>`;
      const candidate = await given('a candidate with an untracked empty paragraph before a tracked final paragraph', () =>
        documentXmlFromBodyXml(paragraph('One') + paragraph('', '<w:jc w:val="right"/>') + inserted));
      const report = await when('Reject All fidelity is measured against the original', () =>
        compareSourceProjectedFormattingFidelity(originalXml, originalXml, candidate).reject);
      await then('the untracked paragraph is counted as unaligned', () => {
        expect(report.unalignedActualParagraphs).toBe(1);
        expect(report.score).toBeLessThan(1);
      });
      await then('it is still counted when the input already carries the residue marker on it', () => {
        const spoofed = candidate.replace('<w:p><w:pPr><w:jc w:val="right"/>',
          `<w:p xmlns:sdxResidue="${TERMINAL_RESIDUE_NAMESPACE}" sdxResidue:candidate="1"><w:pPr><w:jc w:val="right"/>`);
        expect(spoofed).not.toBe(candidate);
        expect(compareSourceProjectedFormattingFidelity(originalXml, originalXml, spoofed).reject.unalignedActualParagraphs).toBe(1);
      });
    },
  );

  test.openspec('[SDX-CMP-FIDMARK-06] A merge driven by a pending mark snapshot reads the surviving mark')(
    'reads a Reject All merge driven by an inserted mark recorded in a w:rPrChange snapshot with the surviving mark',
    async ({ given, when, then }: AllureBddContext) => {
      const markParagraph = (text: string, markProperties: string): string =>
        `<w:p><w:pPr><w:rPr>${markProperties}</w:rPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
      const snapshot = `<w:rPrChange w:id="2" ${REVISION}><w:rPr><w:ins w:id="1" ${REVISION}/><w:b/></w:rPr></w:rPrChange>`;
      const candidate = await given('a bold inserted mark recorded in a pending snapshot before an italic surviving mark', () =>
        documentXmlFromBodyXml(markParagraph('A', snapshot) + markParagraph('B', '<w:i/>')));
      const scores = await when('Reject All fidelity is measured against an italic and a bold merged paragraph', () => ({
        italic: compareSourceProjectedFormattingFidelity(
          documentXmlFromBodyXml(markParagraph('AB', '<w:i/>')), candidate, candidate).reject.score,
        bold: compareSourceProjectedFormattingFidelity(
          documentXmlFromBodyXml(markParagraph('AB', '<w:b/>')), candidate, candidate).reject.score,
      }));
      await then('the merged paragraph carries the surviving italic mark', () => {
        expect(scores.italic).toBe(1);
        expect(scores.bold).toBeLessThan(1);
      });
    },
  );
});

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

import { describe, expect, test } from 'vitest';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { compareDocumentsAtomizer } from './pipeline.js';
import { compareSourceProjectedFormattingFidelity, type ProjectedFormattingFidelity } from './formattingFidelity.js';
import { projectWithSurvivingMarkProperties, TERMINAL_RESIDUE_NAMESPACE } from './paragraphPropertyParity.js';
import { parseDocumentXml } from './xmlToWmlElement.js';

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
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test(
    'publishes an inserted paragraph that runs into an empty original paragraph on Reject All',
    async () => {
      const original = await buildDocxFromBodyXml(paragraph('One') + paragraph('', EMPTY_PROPERTIES) + paragraph('Two'));
      const revised = await buildDocxFromBodyXml(paragraph('One') + paragraph('New paragraph text', INSERTED_PROPERTIES) +
          paragraph('', EMPTY_PROPERTIES) + paragraph('Two'));
      let measured: { fidelity: ProjectedFormattingFidelity; candidateXml: string } | undefined;
      await compareDocumentsAtomizer(original, revised, {
          author: 'Comparison',
          date: new Date('2026-12-06T00:00:00Z'),
          taggedTreeFormattingFidelityEvaluator: (originalXml, revisedXml, candidateXml) => {
            const fidelity = compareSourceProjectedFormattingFidelity(originalXml, revisedXml, candidateXml);
            measured = { fidelity, candidateXml };
            return fidelity;
          },
        });
      expect(measured!.fidelity.reject.score).toBe(1);
      expect(measured!.fidelity.accept.score).toBe(1);
      expect(emptyParagraphFormatting(projectWithSurvivingMarkProperties(measured!.candidateXml, 'reject')))
        .toEqual({ alignment: 'center', markSize: '16' });
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test(
    'leaves out the empty final paragraph a rejected final paragraph mark leaves, and only that one',
    async () => {
      // Content inside a hyperlink keeps the tracked revision on the final
      // paragraph's own mark (#891), so Reject All leaves that paragraph empty.
      const originalXml = documentXmlFromBodyXml(paragraph('One'));
      const revisedXml = documentXmlFromBodyXml(paragraph('One') +
        '<w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:hyperlink w:anchor="One"><w:r><w:t>Two</w:t></w:r></w:hyperlink></w:p>');
      const tracked = await documentXmlFromBodyXml(
        paragraph('One') +
        `<w:p><w:pPr><w:jc w:val="right"/><w:rPr><w:ins w:id="1" ${REVISION}/></w:rPr></w:pPr>` +
        `<w:hyperlink w:anchor="One"><w:ins w:id="2" ${REVISION}><w:r><w:t>Two</w:t></w:r></w:ins></w:hyperlink></w:p>`);
      const untracked = await documentXmlFromBodyXml(paragraph('One') + '<w:p><w:pPr><w:jc w:val="right"/></w:pPr></w:p>');
      const residue = await compareSourceProjectedFormattingFidelity(originalXml, revisedXml, tracked).reject;
      const extra = await compareSourceProjectedFormattingFidelity(originalXml, revisedXml, untracked).reject;
      expect(residue.unalignedActualParagraphs).toBe(0);
      expect(residue.score).toBe(1);
      expect(extra.unalignedActualParagraphs).toBe(1);
      expect(extra.score).toBeLessThan(1);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test(
    'still reports an alignment or mark font change on a paragraph whose mark survives',
    async () => {
      const originalXml = documentXmlFromBodyXml(paragraph('One') + paragraph('', EMPTY_PROPERTIES) + paragraph('Two'));
      const inserted = `<w:p><w:pPr>${INSERTED_PROPERTIES.replace('<w:rPr>', `<w:rPr><w:ins w:id="1" ${REVISION}/>`)}</w:pPr>` +
        `<w:ins w:id="2" ${REVISION}><w:r><w:t>New paragraph text</w:t></w:r></w:ins></w:p>`;
      const altered = '<w:spacing w:before="240" w:after="0"/><w:jc w:val="left"/><w:rPr><w:sz w:val="28"/></w:rPr>';
      const candidate = await documentXmlFromBodyXml(paragraph('One') + inserted + paragraph('', altered) + paragraph('Two'));
      const report = await compareSourceProjectedFormattingFidelity(originalXml, originalXml, candidate).reject;
      expect(report.score).toBeLessThan(1);
      expect(report.divergences.map((divergence) => divergence.property)).toEqual(
        expect.arrayContaining(['alignment', 'w:rPr']));
    },
  );
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test(
    'publishes a whole-paragraph deletion whose predecessor mark formats differently, deleting its own mark',
    async () => {
      const heading = paragraph('Preliminary Notes', '<w:jc w:val="both"/><w:rPr><w:b/><w:i/></w:rPr>');
      const body = (text: string) => paragraph(text, '<w:jc w:val="both"/><w:rPr><w:i/></w:rPr>');
      const original = await buildDocxFromBodyXml(heading + body('A paragraph that the revision deletes.') + body('The paragraph that stays.'));
      const revised = await buildDocxFromBodyXml(heading + body('The paragraph that stays.'));
      let measured: { fidelity: ProjectedFormattingFidelity; candidateXml: string } | undefined;
      await compareDocumentsAtomizer(original, revised, {
          author: 'Comparison',
          date: new Date('2026-12-06T00:00:00Z'),
          taggedTreeFormattingFidelityEvaluator: (originalXml, revisedXml, candidateXml) => {
            const fidelity = compareSourceProjectedFormattingFidelity(originalXml, revisedXml, candidateXml);
            measured = { fidelity, candidateXml };
            return fidelity;
          },
        });
      expect(measured!.fidelity.accept.score).toBe(1);
      {
        const paragraphs = Array.from(parseDocumentXml(measured!.candidateXml).getElementsByTagNameNS(W, 'p'));
        const markDeletions = paragraphs.map((element) =>
          element.getElementsByTagNameNS(W, 'pPr')[0]?.getElementsByTagNameNS(W, 'del').length ?? 0);
        expect(markDeletions).toEqual([0, 1, 0]);
      }
    },
  );
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test.each([
    ['One', 'its mark font alone', '', '<w:rPr><w:b/></w:rPr>', '', 1],
    ['', 'its mark font alone', '', '<w:rPr><w:b/></w:rPr>', '', 1],
    ['One', 'its alignment', '', '<w:jc w:val="right"/>', '', 0],
    ['', 'its alignment', '', '<w:jc w:val="right"/>', '', 0],
    ['One', 'the mark font of another blank line', '', '', '<w:rPr><w:b/></w:rPr>', 0],
    ['', 'the mark font of another blank line', '', '', '<w:rPr><w:b/></w:rPr>', 0],
  ])('after a deleted run that ends the story, %j merged into a last paragraph that differs in %s', (kept, _name, own, last, other, passes) => {
    const deleted = (text: string, pPr: string, mark: string) =>
      `<w:p><w:pPr>${pPr}${mark}</w:pPr><w:del w:id="3" ${REVISION}><w:r><w:delText>${text}</w:delText></w:r></w:del></w:p>`;
    const mark = (id: number) => `<w:rPr><w:del w:id="${id}" ${REVISION}/></w:rPr>`;
    const lines = (blank: string) => paragraph('Zero') + paragraph('', blank) + paragraph('Half');
    const revisedXml = documentXmlFromBodyXml(lines('') + paragraph(kept, own));
    const originalXml = documentXmlFromBodyXml(lines('') + paragraph(kept, own) + paragraph('Two') + paragraph('Three', last));
    const candidate = documentXmlFromBodyXml(
      lines(other) + paragraph(kept, own + mark(1)) + deleted('Two', '', mark(2)) + deleted('Three', last, ''));
    const { accept } = compareSourceProjectedFormattingFidelity(originalXml, revisedXml, candidate);
    expect(accept.score === 1).toBe(passes === 1);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  describe('the last mark of a story is excused for the merged paragraph only', () => {
    const BOLD = '<w:rPr><w:b/></w:rPr>';
    const ITALIC = '<w:rPr><w:i/></w:rPr>';
    const removedMark = (id: number, kind = 'del') => `<w:rPr><w:${kind} w:id="${id}" ${REVISION}/></w:rPr>`;
    const deleted = (text: string, pPr = '') =>
      `<w:p><w:pPr>${pPr}</w:pPr><w:del w:id="9" ${REVISION}><w:r><w:delText>${text}</w:delText></w:r></w:del></w:p>`;
    const control = (content: string) =>
      `<w:sdt><w:sdtPr><w:id w:val="9"/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
    const blankMerge = paragraph('', removedMark(1)) + deleted('Two');
    const score = (originalBody: string, revisedBody: string, candidateBody: string) => {
      const { accept, reject } = compareSourceProjectedFormattingFidelity(
        documentXmlFromBodyXml(originalBody), documentXmlFromBodyXml(revisedBody), documentXmlFromBodyXml(candidateBody));
      return { accept: accept.score, reject: reject.score };
    };

    test('a blank merge does not hide the mark of a blank line in another story', () => {
      const body = (mark: string) => control(paragraph('X') + paragraph('', mark)) + paragraph('One');
      expect(score(body(ITALIC) + paragraph('') + paragraph('Two'), body(BOLD) + paragraph(''), body(ITALIC) + blankMerge).accept)
        .toBeLessThan(1);
      const inner = control(paragraph('X') + blankMerge) + paragraph('One');
      expect(score(control(paragraph('X') + paragraph('') + paragraph('Two')) + paragraph('One') + paragraph(''),
        control(paragraph('X') + paragraph('')) + paragraph('One') + paragraph('', BOLD), inner + paragraph('')).accept).toBeLessThan(1);
    });

    test('Reject All of an inserted last blank line stays measured', () => {
      expect(score(paragraph('One'), paragraph('One') + paragraph('', BOLD),
        paragraph('One', removedMark(1, 'ins')) + paragraph('', BOLD)).reject).toBeLessThan(1);
    });

    test('text that stays in the run or in the last paragraph keeps the mark measured', () => {
      const original = paragraph('One') + paragraph('Two') + paragraph('Three', BOLD);
      expect(score(original, paragraph('OneTwo'),
        paragraph('One', removedMark(1)) + paragraph('Two', removedMark(2)) + deleted('Three', BOLD)).accept).toBe(1);
      expect(score(original, paragraph('OneThree'),
        paragraph('One', removedMark(1)) + deleted('Two', removedMark(2)) + paragraph('Three', BOLD)).accept).toBeLessThan(1);
    });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test(
    'still counts an untracked extra paragraph that a removed final paragraph leaves last',
    async () => {
      const originalXml = documentXmlFromBodyXml(paragraph('One'));
      const inserted = `<w:p><w:pPr><w:rPr><w:ins w:id="1" ${REVISION}/></w:rPr></w:pPr>` +
        `<w:ins w:id="2" ${REVISION}><w:r><w:t>Inserted last</w:t></w:r></w:ins></w:p>`;
      const candidate = await documentXmlFromBodyXml(paragraph('One') + paragraph('', '<w:jc w:val="right"/>') + inserted);
      const report = await compareSourceProjectedFormattingFidelity(originalXml, originalXml, candidate).reject;
      expect(report.unalignedActualParagraphs).toBe(1);
      expect(report.score).toBeLessThan(1);
      {
        const spoofed = candidate.replace('<w:p><w:pPr><w:jc w:val="right"/>',
          `<w:p xmlns:sdxResidue="${TERMINAL_RESIDUE_NAMESPACE}" sdxResidue:candidate="1"><w:pPr><w:jc w:val="right"/>`);
        expect(spoofed).not.toBe(candidate);
        expect(compareSourceProjectedFormattingFidelity(originalXml, originalXml, spoofed).reject.unalignedActualParagraphs).toBe(1);
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test(
    'reads a Reject All merge driven by an inserted mark recorded in a w:rPrChange snapshot with the surviving mark',
    async () => {
      const markParagraph = (text: string, markProperties: string): string =>
        `<w:p><w:pPr><w:rPr>${markProperties}</w:rPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
      const snapshot = `<w:rPrChange w:id="2" ${REVISION}><w:rPr><w:ins w:id="1" ${REVISION}/><w:b/></w:rPr></w:rPrChange>`;
      const candidate = await documentXmlFromBodyXml(markParagraph('A', snapshot) + markParagraph('B', '<w:i/>'));
      const scores = await ({
        italic: compareSourceProjectedFormattingFidelity(
          documentXmlFromBodyXml(markParagraph('AB', '<w:i/>')), candidate, candidate).reject.score,
        bold: compareSourceProjectedFormattingFidelity(
          documentXmlFromBodyXml(markParagraph('AB', '<w:b/>')), candidate, candidate).reject.score,
      });
      expect(scores.italic).toBe(1);
      expect(scores.bold).toBeLessThan(1);
    },
  );
});

const HEADING_MARK = '<w:b/><w:i/><w:sz w:val="36"/>';
const justified = (text: string, mark: string): string =>
  `<w:p><w:pPr><w:jc w:val="both"/><w:rPr>${mark}</w:rPr></w:pPr><w:r><w:rPr>${mark}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const TABLE = '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>Table text</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';

/** Each body paragraph's paragraph-mark revision children (`w:del`, `w:rPrChange`). */
function markRevisionNames(xml: string): string[][] {
  const body = parseDocumentXml(xml).getElementsByTagNameNS(W, 'body')[0]!;
  return Array.from(body.childNodes)
    .filter((child) => child.nodeType === 1 && (child as Element).localName === 'p')
    .map((paragraph) => {
      const mark = (paragraph as Element).getElementsByTagNameNS(W, 'pPr')[0]?.getElementsByTagNameNS(W, 'rPr')[0];
      return Array.from(mark?.childNodes ?? []).filter((child) => child.nodeType === 1)
        .map((child) => (child as Element).localName).filter((name) => name === 'del' || name === 'rPrChange');
    });
}

/** Compare `original` with `revised` and capture the measured fidelity and the candidate. */
async function compareMeasured(original: Buffer, revised: Buffer) {
  let measured: { fidelity: ProjectedFormattingFidelity; candidateXml: string } | undefined;
  await compareDocumentsAtomizer(original, revised, {
    author: 'Comparison',
    date: new Date('2026-12-06T00:00:00Z'),
    taggedTreeFormattingFidelityEvaluator: (originalXml, revisedXml, candidateXml) => {
      const fidelity = compareSourceProjectedFormattingFidelity(originalXml, revisedXml, candidateXml);
      measured = { fidelity, candidateXml };
      return fidelity;
    },
  });
  return measured!;
}

describe('formatting fidelity at the story\'s last paragraph mark', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test(
    'relocates a final whole-paragraph deletion onto a differently formatted predecessor mark without a revision on the last mark',
    async () => {
      const original = await buildDocxFromBodyXml(justified('HEADING', HEADING_MARK) + justified('The final paragraph the revision deletes.', '<w:i/>'));
      const revised = await buildDocxFromBodyXml(justified('HEADING', HEADING_MARK));
      const measured = await compareMeasured(original, revised);
      expect(measured.fidelity.accept.score).toBe(1);
      expect(measured.fidelity.reject.score).toBe(1);
      expect(markRevisionNames(measured.candidateXml)).toEqual([['del'], []]);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test(
    'relocates a whole-paragraph deletion followed by a table and records its own mark formatting in a w:rPrChange',
    async () => {
      const original = await buildDocxFromBodyXml(justified('HEADING', HEADING_MARK) + justified('The paragraph the revision deletes.', '<w:i/>') + TABLE);
      const revised = await buildDocxFromBodyXml(justified('HEADING', HEADING_MARK) + TABLE);
      const measured = await compareMeasured(original, revised);
      expect(measured.fidelity.accept.score).toBe(1);
      expect(measured.fidelity.reject.score).toBe(1);
      {
        expect(markRevisionNames(measured.candidateXml)).toEqual([['del'], ['rPrChange']]);
        const change = parseDocumentXml(measured.candidateXml).getElementsByTagNameNS(W, 'rPrChange')[0]!;
        const snapshot = Array.from(change.getElementsByTagNameNS(W, 'rPr')[0]!.childNodes)
          .filter((child) => child.nodeType === 1).map((child) => (child as Element).localName);
        expect(snapshot).toEqual(['i']);
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test(
    'excuses only the paragraph-mark run properties of the paragraph merged into the story\'s last mark',
    async () => {
      const deletedHeading = `<w:p><w:pPr><w:jc w:val="both"/><w:rPr><w:del w:id="1" ${REVISION}/><w:b/></w:rPr></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>HEADING</w:t></w:r></w:p>`;
      const deletedLast = `<w:p><w:pPr><w:jc w:val="both"/><w:rPr><w:i/></w:rPr></w:pPr><w:del w:id="2" ${REVISION}><w:r><w:delText>GONE</w:delText></w:r></w:del></w:p>`;
      const boldHeading = (alignment: string) =>
        `<w:p><w:pPr><w:jc w:val="${alignment}"/><w:rPr><w:b/></w:rPr></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>HEADING</w:t></w:r></w:p>`;
      const intro = (mark: string, attributes = '') =>
        `<w:p${attributes}><w:pPr><w:rPr>${mark}</w:rPr></w:pPr><w:r><w:t>INTRO</w:t></w:r></w:p>`;
      const accept = (expected: string, candidate: string) =>
        compareSourceProjectedFormattingFidelity(documentXmlFromBodyXml(expected), documentXmlFromBodyXml(expected),
          documentXmlFromBodyXml(candidate)).accept;
      const reports = await ({
        merge: accept(boldHeading('both'), deletedHeading + deletedLast),
        otherParagraph: accept(intro('<w:b/>') + boldHeading('both'), intro('<w:i/>') + deletedHeading + deletedLast),
        paragraphProperties: accept(boldHeading('center'), deletedHeading + deletedLast),
        presetMarker: accept(intro('<w:b/>'), intro('<w:i/>',
          ` xmlns:sdxResidue="${TERMINAL_RESIDUE_NAMESPACE}" sdxResidue:finalMarkMerge="1"`)),
        pendingLastMark: accept(boldHeading('both'), deletedHeading + deletedLast.replace('<w:rPr><w:i/></w:rPr>',
          `<w:rPr><w:sz w:val="48"/><w:rPrChange w:id="3" ${REVISION}><w:rPr><w:i/></w:rPr></w:rPrChange></w:rPr>`)),
      });
      expect(reports.merge.score).toBe(1);
      expect(reports.otherParagraph.divergences.map((divergence) => divergence.textSample)).toEqual(['INTRO']);
      expect(reports.paragraphProperties.divergences.map((divergence) => divergence.property)).toEqual(['alignment']);
      expect(reports.presetMarker.divergences.map((divergence) => divergence.property)).toEqual(['w:rPr']);
      expect(reports.pendingLastMark.divergences.map((divergence) => divergence.property)).toEqual(['w:rPr']);
    },
  );
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test(
    'skips range markers when deciding whether a deleted paragraph is followed by a paragraph or ends its story',
    async () => {
      const bookmarkedHeading = justified('HEADING', HEADING_MARK).replace('<w:r>', '<w:bookmarkStart w:id="90" w:name="mark"/><w:r>');
      const pairs = await ({
        bookmarkEndThenParagraph: [
          await buildDocxFromBodyXml(bookmarkedHeading + justified('The paragraph the revision deletes.', '<w:i/>') +
            '<w:bookmarkEnd w:id="90"/>' + justified('The paragraph that stays.', '<w:i/>')),
          await buildDocxFromBodyXml(bookmarkedHeading + '<w:bookmarkEnd w:id="90"/>' + justified('The paragraph that stays.', '<w:i/>')),
        ] as const,
        permEndAtStoryEnd: [
          await buildDocxFromBodyXml(justified('HEADING', HEADING_MARK) + justified('The final paragraph the revision deletes.', '<w:i/>') +
            '<w:permEnd w:id="7"/>'),
          await buildDocxFromBodyXml(justified('HEADING', HEADING_MARK) + '<w:permEnd w:id="7"/>'),
        ] as const,
      });
      const results = await ({
        bookmarkEndThenParagraph: await compareMeasured(...pairs.bookmarkEndThenParagraph),
        permEndAtStoryEnd: await compareMeasured(...pairs.permEndAtStoryEnd),
      });
      expect(markRevisionNames(results.bookmarkEndThenParagraph.candidateXml)).toEqual([[], ['del'], []]);
      expect(markRevisionNames(results.permEndAtStoryEnd.candidateXml)).toEqual([['del'], []]);
      expect(results.permEndAtStoryEnd.fidelity.accept.score).toBe(1);
      expect(results.permEndAtStoryEnd.fidelity.reject.score).toBe(1);
    },
  );
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test(
    'relocates a whole-paragraph deletion followed by a w:sdt with a mark w:rPrChange and keeps it on its own mark before a w:customXml block',
    async () => {
      const followers = {
        contentControl: '<w:sdt><w:sdtPr><w:id w:val="5"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>Control text</w:t></w:r></w:p></w:sdtContent></w:sdt>',
        customXml: '<w:customXml w:uri="urn:example" w:element="clause"><w:p><w:r><w:t>Custom XML text</w:t></w:r></w:p></w:customXml>',
      };
      const pairs = await Object.fromEntries(await Promise.all(Object.entries(followers).map(async ([kind, block]) => [kind, [
          await buildDocxFromBodyXml(justified('HEADING', HEADING_MARK) + justified('BODYGONE', '<w:i/>') + block),
          await buildDocxFromBodyXml(justified('HEADING', HEADING_MARK) + block),
        ]] as [string, [Buffer, Buffer]])));
      const results = await Object.fromEntries(await Promise.all(
        Object.entries(pairs).map(async ([kind, [original, revised]]) => [kind, await compareMeasured(original, revised)])));
      /** Text and paragraph-mark glyph names of each body-level paragraph in `xml`. */
      const bodyMarks = (xml: string): Array<[string, string[]]> => {
        const body = parseDocumentXml(xml).getElementsByTagNameNS(W, 'body')[0]!;
        return Array.from(body.childNodes)
          .filter((child) => child.nodeType === 1 && (child as Element).localName === 'p')
          .map((paragraph) => {
            const mark = (paragraph as Element).getElementsByTagNameNS(W, 'pPr')[0]?.getElementsByTagNameNS(W, 'rPr')[0];
            const glyphs = Array.from(mark?.childNodes ?? []).filter((child) => child.nodeType === 1)
              .map((child) => (child as Element).localName);
            return [(paragraph as Element).textContent ?? '', glyphs];
          });
      };
      expect(markRevisionNames(results.contentControl!.candidateXml)).toEqual([['del'], ['rPrChange']]);
      expect(results.contentControl!.fidelity.accept.score).toBe(1);
      expect(results.contentControl!.fidelity.reject.score).toBe(1);
      expect(bodyMarks(projectWithSurvivingMarkProperties(results.contentControl!.candidateXml, 'accept')))
        .toEqual([['HEADING', ['b', 'i', 'sz']]]);
      expect(bodyMarks(projectWithSurvivingMarkProperties(results.contentControl!.candidateXml, 'reject')))
        .toEqual([['HEADING', ['b', 'i', 'sz']], ['BODYGONE', ['i']]]);
      expect(markRevisionNames(results.customXml!.candidateXml)).toEqual([[], ['del']]);
      expect(results.customXml!.fidelity.accept.score).toBe(1);
      expect(results.customXml!.fidelity.reject.score).toBe(1);
      expect(bodyMarks(projectWithSurvivingMarkProperties(results.customXml!.candidateXml, 'accept')))
        .toEqual([['HEADING', ['b', 'i', 'sz']]]);
      expect(bodyMarks(projectWithSurvivingMarkProperties(results.customXml!.candidateXml, 'reject')))
        .toEqual([['HEADING', ['b', 'i', 'sz']], ['BODYGONE', ['i']]]);
    },
  );
});

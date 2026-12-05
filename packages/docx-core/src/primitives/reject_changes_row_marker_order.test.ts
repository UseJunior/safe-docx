/**
 * Selective reject of a row's w:trPrChange keeps a foreign row insertion or
 * deletion marker, and must put it back where the schema allows it.
 *
 * CT_TrPr extends CT_TrPrBase (the row properties) with the sequence
 * ins?, del?, trPrChange?, so the row markers come after every restored
 * property. Rejecting one author's property history replaces the live w:trPr
 * with the snapshot; the other author's surviving marker must follow the
 * restored properties, not precede them.
 */
import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { parseXml } from './xml.js';
import { rejectChanges } from './reject_changes.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const test = testAllure.epic('Document Comparison').withLabels({ feature: 'Row marker schema order on reject' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.13.5.37' });

const DT = 'w:date="2026-12-05T00:00:00Z"';
const wrap = (trPr: string) =>
  `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="100"/></w:tblGrid>` +
  `<w:tr>${trPr}<w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:sectPr/></w:body></w:document>`;
const byAuthor = (author: string) => (e: Element) => e.getAttributeNS(W, 'author') === author;
const trPrChildren = (doc: Document) => {
  const trPr = doc.getElementsByTagNameNS(W, 'trPr')[0]!;
  return Array.from(trPr.childNodes).filter((n): n is Element => n.nodeType === 1).map((n) => n.localName);
};

describe('selective reject of a row trPrChange beside a foreign row marker', () => {
  for (const markers of [['ins'], ['del'], ['ins', 'del']]) {
    test(`the surviving ${markers.join('+')} marker follows the restored row properties`, () => {
      const live = markers.map((name, i) => `<w:${name} w:id="${10 + i}" w:author="Human" ${DT}/>`).join('');
      const doc = parseXml(wrap(
        `<w:trPr><w:tblHeader/>${live}` +
        `<w:trPrChange w:id="1" w:author="AI" ${DT}><w:trPr><w:cantSplit/><w:jc w:val="center"/></w:trPr></w:trPrChange></w:trPr>`,
      ));

      const result = rejectChanges(doc, { filter: byAuthor('AI') });

      expect(result.propertyChangesReverted).toBe(1);
      expect(trPrChildren(doc)).toEqual(['cantSplit', 'jc', ...markers]);
    });
  }

  test('a snapshot with no properties leaves only the surviving marker', () => {
    const doc = parseXml(wrap(
      `<w:trPr><w:tblHeader/><w:ins w:id="10" w:author="Human" ${DT}/>` +
      `<w:trPrChange w:id="1" w:author="AI" ${DT}><w:trPr/></w:trPrChange></w:trPr>`,
    ));

    rejectChanges(doc, { filter: byAuthor('AI') });

    expect(trPrChildren(doc)).toEqual(['ins']);
  });
});

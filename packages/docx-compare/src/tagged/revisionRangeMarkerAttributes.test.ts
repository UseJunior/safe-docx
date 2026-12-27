/**
 * The range markers and the table grid record a comparison writes carry
 * exactly the attributes their schema types admit, in the namespace and
 * order docx-core's revision builders write them (#1911).
 *
 * A move range start (`CT_MoveBookmark`) carries `w:id`, `w:name`,
 * `w:author` and `w:date`; a custom XML insertion or deletion range start
 * (`CT_TrackChange`) carries `w:id`, `w:author` and `w:date`; a range end
 * (`CT_Markup`, as written here) and `w:tblGridChange` (`CT_TblGridChange`,
 * based on `CT_Markup`) carry `w:id` only. Each marker's identifier is a
 * non-negative integer (`ST_DecimalNumber`), and a range end repeats its
 * start's identifier.
 *
 * The checks read the attribute list of each element through the DOM, so an
 * extra attribute, a missing one, an attribute outside the `w` namespace or a
 * change of order fails here, where byte-level comparisons elsewhere in the
 * suite only see a change of compressed size.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.4
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.6
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.7
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.33
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { buildSyntheticDocx } from '@usejunior/docx-core/testing';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { compareDocuments } from '../index.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const AUTHOR = 'Range Marker Author';
const DATE = new Date('2026-12-19T08:09:10Z');
const STAMP = '2026-12-19T08:09:10Z';
const LOAD_SENSITIVE_TIMEOUT_MS = 60_000;

const paragraph = (text: string): string => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const wrapControl = (content: string): string => `<w:sdt><w:sdtPr/><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const wrapCustomXml = (content: string): string => `<w:customXml w:element="sample">${content}</w:customXml>`;
const table = (widths: number[], text: string): string =>
  `<w:tbl><w:tblPr><w:tblW w:w="${widths.reduce((a, b) => a + b, 0)}" w:type="dxa"/></w:tblPr><w:tblGrid>` +
  widths.map((width) => `<w:gridCol w:w="${width}"/>`).join('') + '</w:tblGrid><w:tr>' +
  widths.map((width, column) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>` +
    paragraph(column === 0 ? text : `Column ${column}`) + '</w:tc>').join('') + '</w:tr></w:tbl>';

/** The attribute list of `element` as `{namespace}localName`, in document order. */
function attributeNames(element: Element): string[] {
  return Array.from(element.attributes).map((attribute) => `{${attribute.namespaceURI}}${attribute.localName}`);
}

const w = (...names: string[]): string[] => names.map((name) => `{${W_NS}}${name}`);

/** A canonical non-negative integer, as `ST_DecimalNumber` admits and the comparison writes. */
function isCanonicalNonNegativeInteger(value: string | null): boolean {
  if (value === null || value === '') return false;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 && String(number) === value;
}

async function comparedBody(original: Buffer, revised: Buffer, detectMoves = false): Promise<Document> {
  const result = await compareDocuments(original, revised, { author: AUTHOR, date: DATE, detectMoves });
  return parseXml(await (await DocxArchive.load(result.document)).getDocumentXml());
}

const markers = (document: Document, localName: string): Element[] =>
  Array.from(document.getElementsByTagNameNS(W_NS, localName));

/**
 * Every start of `startName` carries exactly `startAttributes`, in order,
 * with the comparison's author and date; every end of `endName` carries
 * `w:id` only; the ends pair one to one with the starts by identifier.
 */
function expectRangeShape(document: Document, startName: string, endName: string, startAttributes: string[]): void {
  const starts = markers(document, startName);
  const ends = markers(document, endName);
  expect(starts.length, `${startName} present`).toBeGreaterThan(0);
  expect(ends.length, `${endName} count`).toBe(starts.length);
  for (const start of starts) {
    expect(attributeNames(start), `${startName} attributes`).toEqual(w(...startAttributes));
    expect(isCanonicalNonNegativeInteger(start.getAttributeNS(W_NS, 'id')), `${startName} w:id`).toBe(true);
    expect(start.getAttributeNS(W_NS, 'author')).toBe(AUTHOR);
    expect(start.getAttributeNS(W_NS, 'date')).toBe(STAMP);
    expect(start.childNodes.length, `${startName} has no children`).toBe(0);
  }
  for (const end of ends) {
    expect(attributeNames(end), `${endName} attributes`).toEqual(w('id'));
    expect(isCanonicalNonNegativeInteger(end.getAttributeNS(W_NS, 'id')), `${endName} w:id`).toBe(true);
    expect(end.childNodes.length, `${endName} has no children`).toBe(0);
  }
  const ids = (elements: Element[]) => elements.map((element) => element.getAttributeNS(W_NS, 'id')).sort();
  expect(ids(ends), `${endName} identifiers repeat the ${startName} identifiers`).toEqual(ids(starts));
}

describe('range markers and the grid record carry exactly their schema attributes (#1911)', { timeout: LOAD_SENSITIVE_TIMEOUT_MS }, () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  test('writes move range starts as id, name, author, date and move range ends as id only', async () => {
    const moving = 'the complete movable paragraph changes its position in the document';
    const anchored = 'the long stable anchor paragraph remains unchanged in its position';
    const finish = 'the second stable anchor paragraph remains unchanged throughout';
    const document = await comparedBody(
      await buildSyntheticDocx({ paragraphs: [moving, anchored, finish] }),
      await buildSyntheticDocx({ paragraphs: [anchored, finish, moving] }),
      true,
    );
    expectRangeShape(document, 'moveFromRangeStart', 'moveFromRangeEnd', ['id', 'name', 'author', 'date']);
    expectRangeShape(document, 'moveToRangeStart', 'moveToRangeEnd', ['id', 'name', 'author', 'date']);
    for (const start of [...markers(document, 'moveFromRangeStart'), ...markers(document, 'moveToRangeStart')]) {
      expect(start.getAttributeNS(W_NS, 'name'), 'w:name pairs the source and destination').not.toBe('');
    }
  });

  for (const [shape, container] of [
    ['content control', wrapControl(paragraph('Inside the control'))],
    ['custom XML element', wrapCustomXml(paragraph('Inside the element'))],
  ] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.4
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.6
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.7
    test(`writes custom XML range starts around a whole ${shape} as id, author, date and ends as id only`, async () => {
      const plain = await buildDocxFromBodyXml(paragraph('Outside') + paragraph('After'));
      const withContainer = await buildDocxFromBodyXml(paragraph('Outside') + container + paragraph('After'));
      const inserted = await comparedBody(plain, withContainer);
      expectRangeShape(inserted, 'customXmlInsRangeStart', 'customXmlInsRangeEnd', ['id', 'author', 'date']);
      const deleted = await comparedBody(withContainer, plain);
      expectRangeShape(deleted, 'customXmlDelRangeStart', 'customXmlDelRangeEnd', ['id', 'author', 'date']);
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.33
  test('writes w:tblGridChange with w:id only', async () => {
    const document = await comparedBody(
      await buildDocxFromBodyXml(table([3000, 3000], 'Alpha') + '<w:p/>'),
      await buildDocxFromBodyXml(table([4000, 2000], 'Alpha') + '<w:p/>'),
    );
    const records = markers(document, 'tblGridChange');
    expect(records).toHaveLength(1);
    expect(attributeNames(records[0]!)).toEqual(w('id'));
    expect(isCanonicalNonNegativeInteger(records[0]!.getAttributeNS(W_NS, 'id'))).toBe(true);
  });
});

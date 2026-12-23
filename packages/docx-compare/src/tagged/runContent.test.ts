import { describe, expect, test } from 'vitest';
import { childElements, OOXML, parseXml, type WmlElement } from '@usejunior/docx-core';
import { XMLSerializer } from '@xmldom/xmldom';
import {
  canonicalizeRuns,
  contentPieces,
  contentString,
  contentTokens,
  holdsOnlySelfContained,
  readingSignature,
  runFormatting,
  textParts,
} from './runContent.js';

const W14 = 'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"';
const paragraph = (content: string, attributes = ''): WmlElement =>
  parseXml(`<w:p xmlns:w="${OOXML.W_NS}" ${W14} ${attributes}>${content}</w:p>`).documentElement as WmlElement;
const run = (content: string): WmlElement => childElements(paragraph(`<w:r>${content}</w:r>`))[0]!;
const reads = (left: string, right: string): boolean => readingSignature(paragraph(left)) === readingSignature(paragraph(right));

const JOINED = '<w:r><w:t>Alpha</w:t><w:tab/><w:t>beta</w:t></w:r>';

describe('content read without run divisions (#1979)', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
  test('a paragraph reads the same however its runs are divided, and whatever Word wrote on save', () => {
    expect(reads(JOINED, '<w:r><w:t>Al</w:t></w:r><w:r><w:t>pha</w:t></w:r><w:r><w:tab/></w:r><w:r/><w:r><w:t>beta</w:t></w:r>')).toBe(true);
    expect(reads(JOINED, '<w:proofErr w:type="spellStart"/><w:r w:rsidR="00AA00AA"><w:rPr/><w:t>Alpha</w:t><w:lastRenderedPageBreak/><w:tab/><w:t>beta</w:t></w:r>')).toBe(true);
    expect(readingSignature(paragraph(JOINED, 'w14:paraId="11111111" w:rsidR="00BB00BB"'))).toBe(readingSignature(paragraph(JOINED)));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
  test('a tab elsewhere, other formatting, another break and other text read differently', () => {
    expect(reads(JOINED, '<w:r><w:t>Alphabeta</w:t><w:tab/></w:r>')).toBe(false);
    expect(reads(JOINED, '<w:r><w:t>Alpha</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:tab/></w:r><w:r><w:t>beta</w:t></w:r>')).toBe(false);
    expect(reads('<w:r><w:br/></w:r>', '<w:r><w:br w:type="page"/></w:r>')).toBe(false);
    expect(reads(JOINED, '<w:r><w:t>Alpha</w:t><w:tab/><w:t>gamma</w:t></w:r>')).toBe(false);
    expect(reads('<w:r><w:t>a</w:t></w:r>', '<w:r><w:delText>a</w:delText></w:r>')).toBe(false);
    expect(reads('<w:r><w:t xml:space="preserve">a </w:t></w:r>', '<w:r><w:t>a </w:t></w:r>')).toBe(false);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
  test('field characters, comment references and text boxes are not content that stands on its own', () => {
    for (const content of ['<w:t>a</w:t>', '<w:tab/><w:br/>', '<w:footnoteReference w:id="1"/>', '<w:rPr><w:b/></w:rPr>']) {
      expect(holdsOnlySelfContained(run(content)), content).toBe(true);
    }
    for (const content of ['<w:fldChar w:fldCharType="begin"/>', '<w:instrText>PAGE</w:instrText>', '<w:commentReference w:id="1"/>',
      '<w:t>a</w:t><w:unknown/>', '<w:pict><w:txbxContent><w:p/></w:txbxContent></w:pict>']) {
      expect(holdsOnlySelfContained(run(content)), content).toBe(false);
    }
    expect(holdsOnlySelfContained(paragraph('<w:r><w:t>a</w:t></w:r>'))).toBe(false);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
  test('pieces and words are placed by what comes before them, not by their run', () => {
    const joined = [run('<w:t xml:space="preserve">one two</w:t><w:tab/><w:t>three</w:t>')];
    const divided = [run('<w:t>one t</w:t>'), run('<w:t>wo</w:t>'), run('<w:tab/>'), run('<w:t>three</w:t>')];
    const words = (runs: WmlElement[]): Array<[string, number, number]> =>
      contentTokens(contentPieces(runs)).map(({ value, start, length, piece }) => [piece.isText ? value : 'tab', start, length]);
    expect(words(joined)).toEqual([['one', 0, 3], [' ', 3, 1], ['two', 4, 3], ['tab', 7, 1], ['three', 8, 5]]);
    expect(words(divided)).toEqual(words(joined));
    expect(contentString(divided)).toBe(contentString(joined));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
  test('empty run properties are no formatting', () => {
    expect(runFormatting(run('<w:rPr/><w:t>a</w:t>'))).toBe(runFormatting(run('<w:t>a</w:t>')));
    expect(runFormatting(run('<w:rPr><w:b/></w:rPr><w:t>a</w:t>'))).not.toBe(runFormatting(run('<w:t>a</w:t>')));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
  test('white space Word does not show is a kind of its own in every reader', () => {
    const text = (xml: string): Element => childElements(run(xml))[0]!;
    expect(textParts(text('<w:t> a b </w:t>'))).toEqual([
      { text: ' ', shown: false }, { text: 'a b', shown: true }, { text: ' ', shown: false }]);
    expect(textParts(text('<w:t xml:space="preserve"> a </w:t>'))).toEqual([{ text: ' a ', shown: true }]);
    expect(textParts(text('<w:t>  </w:t>'))).toEqual([{ text: '  ', shown: false }]);

    const UNSHOWN = '<w:r><w:t>Alpha </w:t></w:r>';
    const UNSHOWN_DIVIDED = '<w:r><w:t>Alpha</w:t></w:r><w:r><w:t> </w:t></w:r>';
    const SHOWN = '<w:r><w:t xml:space="preserve">Alpha </w:t></w:r>';
    const canonical = (content: string): string => {
      const element = paragraph(content);
      canonicalizeRuns(element);
      return new XMLSerializer().serializeToString(element);
    };
    const pieces = (content: string): string => contentString(childElements(paragraph(content)) as WmlElement[]);
    for (const read of [canonical, pieces, (content: string) => readingSignature(paragraph(content))]) {
      expect(read(UNSHOWN_DIVIDED)).toBe(read(UNSHOWN));
      expect(read(SHOWN)).not.toBe(read(UNSHOWN));
    }
  });

  // Issue #2041. A table 14 deep exhausted the memory when each level was a string inside the next.
  // @conformance ECMA-376 edition 5, Part 1 § 17.4.37
  test('the signature of nested tables grows with their content, not with their depth', () => {
    const nested = (depth: number, innermost: string): string => {
      const cell = depth === 0 ? innermost : nested(depth - 1, innermost);
      return `<w:tbl><w:tr><w:tc>${cell}<w:p/></w:tc></w:tr></w:tbl>`;
    };
    const signature = (depth: number, innermost = '<w:p/>'): string =>
      readingSignature(parseXml(`<w:body xmlns:w="${OOXML.W_NS}">${nested(depth, innermost)}</w:body>`).documentElement as WmlElement);
    const perLevel = signature(2).length - signature(1).length;
    expect(signature(10).length - signature(9).length).toBe(perLevel);
    expect(signature(10, '<w:p><w:r><w:tab/></w:r></w:p>')).not.toBe(signature(10));
  });
});

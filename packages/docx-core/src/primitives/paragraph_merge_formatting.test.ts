import { describe, expect, test } from 'vitest';
import { parseXml } from './xml.js';
import { acceptChanges } from './accept_changes.js';
import { rejectChanges } from './reject_changes.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const wrap = (body: string) => `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`;

/**
 * When a paragraph mark is removed, its text joins the next paragraph, and the
 * mark that is left decides the formatting (measured in Word 16.118).
 * @see https://github.com/UseJunior/safe-docx/issues/2059
 */
describe('paragraph merge formatting', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('preserves following property history during selective-author accept and reject', () => {
    for (const [tag, resolve] of [['del', acceptChanges], ['ins', rejectChanges]] as const) {
      const doc = parseXml(wrap(`<w:p><w:pPr><w:jc w:val="right"/><w:rPr><w:${tag} w:id="1" w:author="T"/></w:rPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:pPr><w:jc w:val="center"/><w:rPr><w:b/><w:rPrChange w:id="7" w:author="Other"><w:rPr><w:i/></w:rPr></w:rPrChange></w:rPr><w:pPrChange w:id="8" w:author="Other"><w:pPr><w:jc w:val="left"/></w:pPr></w:pPrChange></w:pPr><w:r><w:t>B</w:t></w:r></w:p>`));
      resolve(doc, { filter: element => element.getAttributeNS(W, 'author') === 'T' });
      expect(doc.getElementsByTagNameNS(W, 'p')).toHaveLength(1);
      for (const name of ['pPrChange', 'rPrChange']) {
        const records = doc.getElementsByTagNameNS(W, name);
        expect(records).toHaveLength(1);
        expect(records[0]!.getAttributeNS(W, 'author')).toBe('Other');
      }
      expect(doc.getElementsByTagNameNS(W, 'jc')[0]!.getAttributeNS(W, 'val')).toBe('center');
    }
  });
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('gives the joined paragraph the formatting of the following one on both projections', () => {
    for (const [tag, resolve] of [['del', acceptChanges], ['ins', rejectChanges]] as const) {
      const doc = parseXml(wrap(`<w:p><w:pPr><w:jc w:val="right"/><w:rPr><w:${tag} w:id="1" w:author="T"/></w:rPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>B</w:t></w:r></w:p>`));
      resolve(doc);
      expect(doc.getElementsByTagNameNS(W, 'p')).toHaveLength(1);
      expect(doc.getElementsByTagNameNS(W, 'p')[0]!.textContent).toBe('AB');
      expect(doc.getElementsByTagNameNS(W, 'jc')[0]!.getAttributeNS(W, 'val')).toBe('center');
    }
  });
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('never removes an untracked paragraph when run content disappears', () => {
    for (const [tag, resolve] of [['del', acceptChanges], ['ins', rejectChanges]] as const) {
      const doc = parseXml(wrap(`<w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:${tag} w:id="1" w:author="T"><w:r><w:${tag === 'del' ? 'delText' : 't'}>A</w:${tag === 'del' ? 'delText' : 't'}></w:r></w:${tag}></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p>`));
      resolve(doc);
      expect(doc.getElementsByTagNameNS(W, 'p')).toHaveLength(2);
      expect(doc.getElementsByTagNameNS(W, 'p')[0]!.textContent).toBe('');
      expect(doc.getElementsByTagNameNS(W, 'jc')[0]!.getAttributeNS(W, 'val')).toBe('right');
    }
  });

  /**
   * XML that was indented has white space before w:pPr.
   * @see https://github.com/UseJunior/safe-docx/issues/2190
   */
  describe('keeps the paragraph properties first', () => {
    const gone = (tag: string, inner = '') => `<w:p><w:pPr><w:rPr><w:${tag} w:id="1" w:author="T"/></w:rPr></w:pPr>${inner}</w:p>`;
    const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
    const next = (space: string, more = '') => `<w:p>${space}<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${space}${run('Two')}${more}</w:p>`;
    const table = (space: string) => `<w:tbl><w:tr><w:tc>${next(space)}</w:tc></w:tr></w:tbl><w:p><w:bookmarkEnd w:id="5"/>${run('End')}</w:p>`;
    const start = '<w:bookmarkStart w:id="5" w:name="B"/>';
    const cases: Array<[string, (tag: string, space: string) => string]> = [
      ['before joined text', (tag, space) => gone(tag, run('One')) + next(space)],
      ['before a bookmark around the removed paragraph', (tag, space) => start + gone(tag) + '<w:bookmarkEnd w:id="5"/>' + next(space)],
      ['before a bookmark that starts in a removed paragraph', (tag, space) => gone(tag, start) + table(space)],
    ];
    for (const [name, body] of cases) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.3.1.26
      test(name, () => {
        for (const [tag, resolve] of [['del', acceptChanges], ['ins', rejectChanges]] as const) {
          const order = (space: string) => {
            const doc = parseXml(wrap(body(tag, space)));
            resolve(doc);
            const paragraph = doc.getElementsByTagNameNS(W, 'pStyle')[0]!.parentNode!.parentNode!;
            return Array.from(paragraph.childNodes).filter((node) => node.nodeType === 1).map((node) => node.nodeName);
          };
          expect(order('\n  ')[0], tag).toBe('w:pPr');
          expect(order('\n  '), tag).toEqual(order(''));
        }
      });
    }
  });
});

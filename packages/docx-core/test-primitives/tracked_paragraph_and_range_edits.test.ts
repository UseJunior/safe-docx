/**
 * Tracked deletion of a whole paragraph and tracked formatting of kept text,
 * each checked against the same edit made without tracking.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1957
 */
import { describe, expect, test } from 'vitest';
import { DocxDocument, OOXML, applyCheckedEdit, createRevisionContext, getParagraphBookmarkId, type RevisionContext } from '../src/index.js';
import { XMLSerializer } from '@xmldom/xmldom';
import { buildDocxFromBodyXml } from '../src/testing/entry.js';

const context = (): RevisionContext => createRevisionContext({ author: 'Reviewer', date: '2026-12-28T00:00:00Z' });

async function load(bodyXml: string): Promise<{ doc: DocxDocument; ids: string[] }> {
  const doc = await DocxDocument.load(await buildDocxFromBodyXml(bodyXml));
  doc.insertParagraphBookmarks('tracked-edits');
  return { doc, ids: doc.getParagraphs().map((paragraph) => getParagraphBookmarkId(paragraph)!) };
}
const all = (doc: DocxDocument, name: string): Element[] =>
  Array.from(doc.getDocumentXmlClone().getElementsByTagNameNS(OOXML.W_NS, name)) as Element[];
const p = (content: string, pPr = '') => `<w:p>${pPr}${content}</w:p>`;
const r = (text: string, rPr = '') => `<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const MATH = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const equation = `<m:oMath xmlns:m="${MATH}"><m:r><m:t>x+1</m:t></m:r></m:oMath>`;
/** Equations that no tracked deletion covers. */
const liveEquations = (doc: DocxDocument): number =>
  (Array.from(doc.getDocumentXmlClone().getElementsByTagNameNS(MATH, 'oMath')) as Element[])
    .filter((math) => (math.parentNode as Element).localName !== 'del').length;

describe('deleteParagraph', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test.each<[string, string, 'removed' | 'emptied']>([
    ['plain text', p(r('Gone')) + p(r('B')), 'removed'],
    ['a link', p(`<w:hyperlink w:anchor="x">${r('Gone')}</w:hyperlink>${r(' too')}`) + p(r('B')), 'removed'],
    ['an inline content control', p(`${r('a ')}<w:sdt><w:sdtPr/><w:sdtContent>${r('Gone')}</w:sdtContent></w:sdt>${r(' z')}`) + p(r('B')), 'removed'],
    ['an equation', p(`${r('Gone')}${equation}${r(' too')}`) + p(r('B')), 'removed'],
    ['a smart tag', p(`<w:smartTag w:uri="u" w:element="place">${r('Gone')}</w:smartTag>${r(' too')}`) + p(r('B')), 'removed'],
    ['a bookmark that ends later', p(`<w:bookmarkStart w:id="900" w:name="span"/>${r('Gone')}`) + p(`${r('B')}<w:bookmarkEnd w:id="900"/>`), 'removed'],
    ['a bookmark that starts earlier', p(`${r('Gone')}<w:bookmarkEnd w:id="900"/>`).replace('<w:p>', '<w:bookmarkStart w:id="900" w:name="span"/><w:p>') + p(r('B')), 'removed'],
    ['a bookmark that ends after the table that follows', p(`<w:bookmarkStart w:id="900" w:name="span"/>${r('Gone')}`)
      + `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol/></w:tblGrid><w:tr><w:tc>${p(r('Cell'))}</w:tc></w:tr></w:tbl>` + p(`${r('B')}<w:bookmarkEnd w:id="900"/>`), 'removed'],
    ['an equation, in a paragraph that stays', p(`${r('Gone')}${equation}`), 'emptied'],
    ['the end of a section', p(r('Gone'), '<w:pPr><w:sectPr/></w:pPr>') + p(r('B')), 'emptied'],
    ['the only paragraph of a cell', `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol/></w:tblGrid><w:tr><w:tc>${p(r('Gone'))}</w:tc></w:tr></w:tbl>${p(r('B'))}`, 'emptied'],
    ['the only paragraph of the body', p(r('Gone')), 'emptied'],
  ])('%s', async (_name, body, outcome) => {
    const { doc, ids } = await load(body);
    const { doc: tracked, result } = await applyCheckedEdit(doc, context(), (target, ctx) => target.deleteParagraph({ targetParagraphId: ids[0]! }, ctx));
    expect(result).toBe(outcome);
    // Everything deleted is in one piece per container, and nothing live is left.
    expect(all(tracked, 'delText').map((text) => text.textContent).join('')).toContain('Gone');
    expect(all(tracked, 't').map((text) => text.textContent).join('')).not.toContain('Gone');
    expect(liveEquations(tracked)).toBe(0);
    const plain = doc.fork();
    expect(plain.deleteParagraph({ targetParagraphId: ids[0]! })).toBe(outcome);
    expect(liveEquations(plain)).toBe(0);
    if (body.includes('w:name="span"')) {
      expect(all(plain, 'bookmarkStart').filter((start) => start.getAttribute('w:name') === 'span')).toHaveLength(1);
      expect(all(plain, 'bookmarkEnd').filter((end) => end.getAttribute('w:id') === '900')).toHaveLength(1);
    }
    expect(plain.getParagraphs()).toHaveLength(ids.length - (outcome === 'removed' ? 1 : 0));
  });

  test('refuses an unknown paragraph', async () => {
    const { doc } = await load(p(r('A')));
    expect(() => doc.deleteParagraph({ targetParagraphId: 'missing' })).toThrow('Paragraph not found: missing');
  });
});

describe('deleteParagraphs (#2138)', () => {
  const start = '<w:bookmarkStart w:id="900" w:name="span"/>';
  const end = '<w:bookmarkEnd w:id="900"/>';
  const permission = (name: 'Start' | 'End') => `<w:perm${name} w:id="7"${name === 'Start' ? ' w:edGrp="everyone"' : ''}/>`;
  const table = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol/></w:tblGrid><w:tr><w:tc>${p(r('Cell'))}</w:tc></w:tr></w:tbl>`;
  const names = (doc: DocxDocument) => all(doc, 'bookmarkStart').map((mark) => mark.getAttribute('w:name')).filter((name) => name === 'span');
  /** The body without the ids SafeDocx gives paragraphs. */
  const reading = (doc: DocxDocument) => {
    const clone = doc.getDocumentXmlClone();
    const own = (Array.from(clone.getElementsByTagNameNS(OOXML.W_NS, 'bookmarkStart')) as Element[]).filter((mark) => mark.getAttribute('w:name') !== 'span');
    const ids = new Set(own.map((mark) => mark.getAttribute('w:id')));
    for (const mark of Array.from(clone.getElementsByTagNameNS(OOXML.W_NS, 'bookmarkEnd')) as Element[]) if (ids.has(mark.getAttribute('w:id'))) own.push(mark);
    for (const mark of own) mark.parentNode!.removeChild(mark);
    return new XMLSerializer().serializeToString(clone.getElementsByTagNameNS(OOXML.W_NS, 'body').item(0)!);
  };

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  test.each<[string, string, number[], number]>([
    ['both paragraphs of a bookmark', p(start + r('One')) + p(r('Two') + end) + p(r('Kept')), [0, 1], 1],
    ['every paragraph of a bookmark over three', p(start + r('One')) + p(r('Two')) + p(r('Three') + end) + p(r('Kept')), [0, 1, 2], 1],
    ['the last paragraphs of the body', p(r('Kept')) + p(start + r('One')) + p(r('Two') + end), [1, 2], 1],
    ['a bookmark in one paragraph', p(start + r('One') + end) + p(r('Two')) + p(r('Kept')), [0, 1], 0],
    ['a bookmark over an empty paragraph', p(start + r('One')) + p('') + p(r('Two') + end) + p(r('Kept')), [0, 1, 2], 1],
    ['a paragraph before one that stays between two tables', table + p(r('One')) + p(start + r('Two') + end) + table + p(r('Kept')), [1, 2], 0],
    ['a permission in one paragraph', p(permission('Start') + r('One') + permission('End')) + p(r('Kept')), [0], 0],
    ['a permission over two paragraphs', p(permission('Start') + r('One')) + p(r('Two') + permission('End')) + p(r('Kept')), [0, 1], 0],
    ['the start of a permission', p(permission('Start') + r('One')) + p(r('Kept') + permission('End')), [0], 0],
    ['the end of a permission, last in the body', p(permission('Start') + r('Kept')) + p(r('One') + permission('End')), [1], 0],
    ['the end of a comment range, last in the body', p('<w:commentRangeStart w:id="3"/>' + r('Kept')) + p(r('One') + '<w:commentRangeEnd w:id="3"/>'), [1], 0],
    ['a bookmark that ends between the paragraphs', p(start + r('One')) + end + p(r('Kept')), [0], 1],
    ['a comment range in the last paragraph', p(r('Kept')) + p('<w:commentRangeStart w:id="3"/>' + r('One') + '<w:commentRangeEnd w:id="3"/>'), [1], 0],
    ['a permission whose id a kept paragraph uses again', p(permission('Start') + r('One') + permission('End')) + p(permission('Start') + r('Kept') + permission('End')), [0], 0],
    ['a proofing mark', p('<w:proofErr w:type="spellStart"/>' + r('One') + '<w:proofErr w:type="spellEnd"/>') + p(r('Kept')), [0], 0],
    ["another author's pending changes", p(`${r('One')}<w:ins w:id="50" w:author="B">${r('Two')}</w:ins><w:del w:id="51" w:author="B"><w:r><w:delText>Three</w:delText></w:r></w:del>`) + p(r('Kept')), [0], 0],
  ])('%s: the same as Accept All, in any order', async (_name, body, targets, bookmarks) => {
    const { doc, ids } = await load(body);
    const targetParagraphIds = targets.map((index) => ids[index]!);
    const tracked = doc.fork();
    tracked.deleteParagraphs({ targetParagraphIds }, context());
    await tracked.acceptChanges();
    for (const order of [targetParagraphIds, [...targetParagraphIds].reverse()]) {
      const plain = doc.fork();
      plain.deleteParagraphs({ targetParagraphIds: order });
      expect(reading(plain)).toBe(reading(tracked));
    }
    expect(names(tracked)).toHaveLength(bookmarks);
    expect(reading(tracked)).not.toContain('</w:tbl><w:tbl>');
    expect(reading(tracked)).not.toContain('proofErr');
    if (bookmarks) expect(reading(tracked).indexOf('w:name="span"')).toBeLessThan(reading(tracked).indexOf('<w:bookmarkEnd w:id="900"'));
    for (const kind of ['Start', 'End']) {
      expect(all(tracked, `commentRange${kind}`)).toHaveLength(all(tracked, 'commentRangeStart').length);
      expect(all(tracked, `perm${kind}`)).toHaveLength(all(tracked, 'permStart').length);
      expect(all(tracked, `bookmark${kind}`)).toHaveLength(all(tracked, 'bookmarkStart').length);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  test('a comment on a deleted paragraph does not keep its bookmark on Accept All', async () => {
    const { doc } = await load(`<w:p><w:pPr><w:rPr><w:del w:id="60" w:author="A"/></w:rPr></w:pPr>${start}<w:commentRangeStart w:id="3"/>`
      + `<w:del w:id="61" w:author="A"><w:r><w:delText>One</w:delText></w:r></w:del><w:commentRangeEnd w:id="3"/><w:r><w:commentReference w:id="3"/></w:r>${end}</w:p>` + p(r('Kept')));
    await doc.acceptChanges();
    expect(names(doc)).toHaveLength(0);
  });

  test.each([
    ['a permission', p(permission('Start') + r('One') + permission('End')) + p(r('Kept'))],
    ['a comment range', p('<w:commentRangeStart w:id="3"/>' + r('One') + '<w:commentRangeEnd w:id="3"/><w:r><w:commentReference w:id="3"/></w:r>') + p(r('Kept'))],
  ])('%s in a deleted paragraph goes with it', async (_name, body) => {
    const { doc, ids } = await load(body);
    doc.deleteParagraph({ targetParagraphId: ids[0]! });
    expect(reading(doc)).not.toMatch(/perm(?:Start|End)|comment/u);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  test.each([
    ['starts in a content control', p(`${r('One')}<w:sdt><w:sdtPr/><w:sdtContent>${start}${r('Two')}</w:sdtContent></w:sdt>`) + p(r('Kept') + end), 0],
    ['ends in a content control', p(start + r('Kept')) + p(`<w:sdt><w:sdtPr/><w:sdtContent>${r('Two')}${end}</w:sdtContent></w:sdt>`) + p(r('Also')), 1],
  ])('an untracked deletion keeps a bookmark that %s and reaches kept text', async (_name, body, target) => {
    const { doc, ids } = await load(body);
    doc.deleteParagraph({ targetParagraphId: ids[target]! });
    expect(names(doc)).toHaveLength(1);
    expect(reading(doc).indexOf('w:name="span"')).toBeLessThan(reading(doc).indexOf('<w:bookmarkEnd w:id="900"'));
  });

  test('a damaged file that uses a range id twice loses only the range in the deleted paragraph', async () => {
    const both = permission('Start') + start;
    const ends = end + permission('End');
    const { doc, ids } = await load(p(both + r('One') + ends) + p(both + r('Kept') + ends));
    doc.deleteParagraph({ targetParagraphId: ids[0]! });
    expect(names(doc)).toHaveLength(1);
    expect(all(doc, 'permStart')).toHaveLength(1);
    expect(all(doc, 'permEnd')).toHaveLength(1);
  });

  test('when every paragraph goes, the one that stays is reported and keeps its id', async () => {
    const { doc, ids } = await load(p(r('One')) + p(r('Two')));
    expect(doc.deleteParagraphs({ targetParagraphIds: ids })).toEqual(['removed', 'emptied']);
    expect(doc.getParagraphs().map((paragraph) => getParagraphBookmarkId(paragraph))).toEqual([ids[1]]);
    expect(doc.deleteParagraphs({ targetParagraphIds: [] })).toEqual([]);
  });

  test('two single deletions give the same with and without a fork, or a save and load, in between', async () => {
    const { doc, ids } = await load(p(start + r('One')) + p(r('Two') + end) + p(r('Kept')));
    const straight = doc.fork();
    straight.deleteParagraph({ targetParagraphId: ids[0]! });
    const forked = straight.fork();
    straight.deleteParagraph({ targetParagraphId: ids[1]! });
    const reloaded = await DocxDocument.load((await forked.toBuffer({ cleanBookmarks: false })).buffer);
    for (const other of [forked, reloaded]) {
      other.deleteParagraph({ targetParagraphId: ids[1]! });
      expect(reading(other)).toBe(reading(straight));
    }
  });

  test('a refused paragraph leaves the others as they were', async () => {
    const { doc, ids } = await load(p(r('One')) + p(r('Two')) + p(r('Kept')));
    const before = reading(doc);
    expect(() => doc.deleteParagraphs({ targetParagraphIds: [ids[0]!, 'missing'] })).toThrow('Paragraph not found: missing');
    expect(reading(doc)).toBe(before);
    const field = await load(p(r('One')) + p(`<w:fldSimple w:instr="PAGE">${r('1')}</w:fldSimple>`) + p(r('Kept')));
    const unchanged = reading(field.doc);
    expect(() => field.doc.deleteParagraphs({ targetParagraphIds: field.ids.slice(0, 2) })).toThrow('w:fldSimple that cannot be deleted');
    expect(reading(field.doc)).toBe(unchanged);
  });
});

describe('formatTextAtRange with a revision context', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('keeps the text in place and records the old formatting of each run that changes', async () => {
    const { doc, ids } = await load(p(r('Plain and ') + r('bold', '<w:rPr><w:b/></w:rPr>') + r(' text')));
    const { doc: tracked } = await applyCheckedEdit(doc, context(), (target, ctx) =>
      target.formatTextAtRange({ targetParagraphId: ids[0]!, start: 6, end: 14, format: { underline: 'single' } }, ctx));
    expect(all(tracked, 'del')).toHaveLength(0);
    expect(all(tracked, 'ins')).toHaveLength(0);
    const changes = all(tracked, 'rPrChange');
    expect(changes.map((change) => (change.parentNode!.parentNode as Element).textContent)).toEqual(['and ', 'bold']);
    expect(changes.map((change) => change.getElementsByTagNameNS(OOXML.W_NS, 'b').length)).toEqual([0, 1]);
    expect(changes.map((change) => change.getElementsByTagNameNS(OOXML.W_NS, 'u').length)).toEqual([0, 0]);
  });
});

describe('replaceTextAtRange with partFormatting', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test.each<['new' | undefined, number]>([[undefined, 1], ['new', 0]])('%s records %i formatting changes on the insertion', async (partFormatting, count) => {
    const { doc, ids } = await load(p(r('Pay soon.')));
    const { doc: tracked } = await applyCheckedEdit(doc, context(), (target, ctx) => target.replaceTextAtRange({
      targetParagraphId: ids[0]!, start: 4, end: 8, partFormatting, replaceText: [{ text: 'now', addRunProps: { highlight: 'yellow' } }],
    }, ctx));
    expect(all(tracked, 'rPrChange')).toHaveLength(count);
    expect(all(tracked, 'ins').map((insertion) => insertion.textContent)).toEqual(['now']);
  });
});

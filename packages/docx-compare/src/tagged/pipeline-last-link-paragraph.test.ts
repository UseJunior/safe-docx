/**
 * A story's last paragraph mark cannot be removed. So when the last paragraph
 * is deleted, the redline marks the paragraph break before it instead. That
 * did not happen when the paragraph's text sat in a hyperlink: the deletion is
 * then inside the link, and the paragraph did not count as deleted. Accept All
 * left an empty paragraph, and with a content control beside it the comparison
 * refused (#2074).
 *
 * The check on paragraphs excused that empty paragraph, but also any other
 * empty one at the end. It now excuses only the one that carried the removed
 * mark (#2076).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 */
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '@usejunior/docx-core/testing';
import { describe, expect, test } from 'vitest';
import { compareDocumentsAtomizer, evaluateSafetyChecks, TaggedPublicationSafetyError } from './pipeline.js';
import { isMarkedFinalMarkMerge, projectWithSurvivingMarkProperties } from './paragraphPropertyParity.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const RIGHT = '<w:pPr><w:jc w:val="right"/></w:pPr>';
const MARK = (properties: string) => `<w:pPr><w:rPr>${properties}</w:rPr></w:pPr>`;
const DELETED = '<w:del w:id="900" w:author="Another author" w:date="2026-01-01T00:00:00Z"/>';
const plain = (text: string, pPr = '') => `<w:p>${pPr}${run(text)}</w:p>`;
const link = (text: string, pPr = '', before = '') =>
  `<w:p>${pPr}${before}<w:hyperlink w:anchor="top">${run(text)}</w:hyperlink></w:p>`;
const control = (content: string) =>
  `<w:sdt><w:sdtPr><w:id w:val="7"/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const table = (content: string) =>
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>'
  + `${content}</w:tc></w:tr></w:tbl>`;
const TOP = `<w:p><w:bookmarkStart w:id="1" w:name="top"/>${run('One')}<w:bookmarkEnd w:id="1"/></w:p>`;

type Evaluator = typeof evaluateSafetyChecks;
async function redlineOf(before: string, after: string, evaluator?: Evaluator): Promise<string> {
  const [original, revised] = await Promise.all([before, after].map((body) => buildDocxFromBodyXml(body)));
  const { document } = await compareDocumentsAtomizer(original!, revised!, {
    author: 'Reviewer', date: new Date('2026-12-24T00:00:00Z'),
    ...(evaluator ? { taggedTreePublicationSafetyEvaluator: evaluator } : {}),
  });
  return (await DocxArchive.load(document)).getDocumentXml();
}

/** Each block of a story with its alignment and text, and `[…]` for the content of a control or cell. */
function outline(xml: string): string[] {
  const W = OOXML.W_NS;
  const read = (parent: Element): string[] => Array.from(parent.childNodes).flatMap((node) => {
    const element = node as Element;
    if (element.namespaceURI !== W) return [];
    if (element.localName === 'p') {
      const align = element.getElementsByTagNameNS(W, 'jc')[0]?.getAttributeNS(W, 'val') ?? '';
      return [`${align}${align && ': '}${Array.from(element.getElementsByTagNameNS(W, 't')).map((text) => text.textContent).join('')}`];
    }
    if (element.localName === 'sdt' || element.localName === 'tbl') {
      const content = element.getElementsByTagNameNS(W, element.localName === 'sdt' ? 'sdtContent' : 'tc')[0]!;
      return ['[', ...read(content), ']'];
    }
    return [];
  });
  return read(parseXml(xml).getElementsByTagNameNS(W, 'body')[0]!);
}

describe('a deleted last paragraph whose text is a link', () => {
  const pairs: Record<string, [before: string, after: string]> = {
    'at the end of the document': [TOP + link('Two'), TOP],
    'with other formatting': [TOP + link('Two', RIGHT), TOP],
    'with text beside the link': [TOP + link('Two', '', run('See ')), TOP],
    'after another deleted link paragraph': [TOP + link('Two') + link('Three'), TOP],
    'before a new control': [TOP + link('Two'), TOP + control(plain('New.'))],
    'with other formatting, before a new control': [TOP + link('Two', RIGHT), TOP + control(plain('New.'))],
    'after a control that is emptied': [TOP + control(plain('Kept.')) + link('Two'), TOP + control('')],
    'after a control that stays': [TOP + control(plain('Kept.')) + link('Two', RIGHT), TOP + control(plain('Kept.'))],
    'when it was added instead, after a control': [TOP + control(plain('Kept.')), TOP + control(plain('Kept.')) + link('Two')],
    'with a bold paragraph mark': [TOP + link('Two', MARK('<w:b/>')), TOP],
    'with a paragraph mark in the link style': [TOP + link('Two', MARK('<w:rStyle w:val="Hyperlink"/>')), TOP],
    'with a bold paragraph mark and text beside the link': [TOP + link('Two', MARK('<w:b/>'), run('See ')), TOP],
    'with a bold paragraph mark, after another one': [TOP + link('Two', MARK('<w:b/>')) + link('Three', MARK('<w:b/>')), TOP],
    'with a bold paragraph mark, in a table cell': [
      TOP + table(plain('Cell') + link('Two', MARK('<w:b/>'))) + plain('End'), TOP + table(plain('Cell')) + plain('End')],
    'after a link paragraph whose break another author had deleted': [
      TOP + plain('Mid') + link('Two', MARK(DELETED)) + link('Three'), TOP + plain('Mid')],
    'at the end of a table cell': [TOP + table(plain('Cell') + link('Two')) + plain('End'), TOP + table(plain('Cell')) + plain('End')],
  };
  for (const [name, [before, after]] of Object.entries(pairs)) {
    test(`leaves no empty paragraph ${name}`, async () => {
      const redline = await redlineOf(before, after);
      expect(outline(acceptAllChanges(redline))).toEqual(outline(await documentXml(after)));
      expect(outline(rejectAllChanges(redline))).toEqual(outline(await documentXml(before)));
    });
  }

  // Word cannot remove the last break of a cell: with it marked as deleted,
  // Word moved the text before it out of the table (#2052).
  for (const name of ['at the end of the document', 'with text beside the link', 'after another deleted link paragraph', 'at the end of a table cell',
    'with a bold paragraph mark', 'after a link paragraph whose break another author had deleted']) {
    test(`marks the break before it as deleted, not its own, ${name}`, async () => {
      const paragraphs = Array.from(parseXml(await redlineOf(...pairs[name]!)).getElementsByTagNameNS(OOXML.W_NS, 'p'));
      const last = paragraphs.map((paragraph) => paragraph.getElementsByTagNameNS(OOXML.W_NS, 'hyperlink').length > 0).lastIndexOf(true);
      const breakIsDeleted = (paragraph: Element): boolean =>
        Array.from(paragraph.getElementsByTagNameNS(OOXML.W_NS, 'del')).some((deletion) => deletion.parentElement!.localName === 'rPr');
      expect([breakIsDeleted(paragraphs[last - 1]!), breakIsDeleted(paragraphs[last]!)]).toEqual([true, false]);
    });
  }

  test('keeps the paragraph, empty, after a table, where one has to stand', async () => {
    const before = TOP + table(plain('Cell')) + link('Two');
    const redline = await redlineOf(before, TOP + table(plain('Cell')));
    expect(outline(acceptAllChanges(redline))).toEqual(['One', '[', 'Cell', ']', '']);
    expect(outline(rejectAllChanges(redline))).toEqual(outline(await documentXml(before)));
  });

  test('leaves the break of a paragraph alone when text beside the deleted link stays', async () => {
    const redline = await redlineOf(TOP + link('Two', '', run('See ')), TOP + plain('See '));
    expect(outline(acceptAllChanges(redline))).toEqual(['One', 'See ']);
    expect(redline).not.toMatch(/<w:rPr><w:del /);
  });

  test('keeps a link of which some text stays', async () => {
    const redline = await redlineOf(TOP + link('Two words'), TOP + link('Two'));
    expect(outline(acceptAllChanges(redline))).toEqual(['One', 'Two']);
    expect(outline(rejectAllChanges(redline))).toEqual(['One', 'Two words']);
  });

  test('joins a paragraph whose link was shortened to the next one, not to the one before', async () => {
    const joined = `<w:p><w:hyperlink w:anchor="top">${run('Two')}</w:hyperlink>${run('Three and more text')}</w:p>`;
    const before = TOP + `<w:p><w:hyperlink w:anchor="top">${run('Two')}${run(' words')}</w:hyperlink></w:p>` + plain('Three and more text');
    const redline = await redlineOf(before, TOP + joined);
    expect(outline(acceptAllChanges(redline))).toEqual(outline(await documentXml(TOP + joined)));
    expect(outline(rejectAllChanges(redline))).toEqual(outline(await documentXml(before)));
  });
});

async function documentXml(body: string): Promise<string> {
  return (await DocxArchive.load(await buildDocxFromBodyXml(body))).getDocumentXml();
}

// The last mark keeps its formatting, which the check on formatting allows
// only if the paragraph loses all its content.
describe('the check on the formatting of the last paragraph mark', () => {
  const gone = '<w:del w:id="901" w:author="A" w:date="2026-01-01T00:00:00Z"><w:r><w:delText>Two</w:delText></w:r></w:del>';
  for (const [name, content, merges] of [
    ['a deleted link', gone, true], ['a link that keeps some text', gone + run('kept'), false],
    ['a link that keeps its text', run('Two'), false], ['a link that was empty', '', false],
  ] as const) {
    test(`${merges ? 'allows' : 'does not allow'} it for ${name}`, async () => {
      const last = `<w:p><w:hyperlink w:anchor="top">${content}</w:hyperlink></w:p>`;
      const xml = await documentXml(plain('One', MARK('<w:del w:id="902" w:author="A" w:date="2026-01-01T00:00:00Z"/>')) + last);
      const projected = parseXml(projectWithSurvivingMarkProperties(xml, 'accept', { markFinalMarkMerges: true }));
      expect(Array.from(projected.getElementsByTagNameNS(OOXML.W_NS, 'p')).some(isMarkedFinalMarkMerge)).toBe(merges);
    });
  }
});

describe('the check on an empty paragraph at the end', () => {
  const mark = (kind: 'ins' | 'del') => `<w:pPr><w:rPr><w:${kind} w:id="901" w:author="A" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr>`;
  const planted = (kind: 'ins' | 'del') => `<w:p>${mark(kind)}</w:p>`;
  const beforeLast = (paragraph: string) => (xml: string) => {
    const at = xml.lastIndexOf('<w:p>');
    return xml.slice(0, at) + paragraph + xml.slice(at);
  };

  for (const [name, before, after, fault, check] of [
    ['before a new last paragraph', plain('One.') + plain('Two.'), plain('One.') + plain('Two.') + plain('Three.'), planted('del'), 'rejectParagraphTopology'],
    ['before a deleted last paragraph', TOP + control(plain('Kept.')) + link('Two'), TOP + control(plain('Kept.')), planted('ins'), 'acceptParagraphTopology'],
  ] as const) {
    test(`refuses an added empty paragraph ${name}`, async () => {
      await expect(redlineOf(before, after)).resolves.toBeDefined();
      const failure = await redlineOf(before, after, (...input) => {
        const faulty = beforeLast(fault)(input[4]);
        expect(faulty).not.toBe(input[4]);
        input[4] = faulty;
        return evaluateSafetyChecks(...input);
      }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(TaggedPublicationSafetyError);
      expect((failure as TaggedPublicationSafetyError).failedChecks).toContain(check);
    });
  }
});

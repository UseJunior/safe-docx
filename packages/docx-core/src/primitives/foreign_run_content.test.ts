import { describe, expect, test } from 'vitest';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { getParagraphBookmarkId } from './bookmarks.js';
import { DocxDocument } from './document.js';
import { getFootnoteMarkersForParagraph } from './document_view.js';
import { getParagraphText, replaceParagraphTextRange } from './text.js';

const NAMESPACES = { mc: 'http://schemas.openxmlformats.org/markup-compatibility/2006', v: 'urn:schemas-microsoft-com:vml' };
const text = (value: string) => `<w:t xml:space="preserve">${value}</w:t>`;
const TEXT_BOX = '<mc:AlternateContent>\n<mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent>'
  + `<w:p><w:r>${text('Words in the box')}</w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent>`;
const EMOJI = `<mc:AlternateContent>\n<mc:Fallback>${text('\u{1F60A}')}</mc:Fallback></mc:AlternateContent>`;

async function load(body: string) {
  const doc = await DocxDocument.load(await buildDocxFromBodyXml(`<w:p>${body}</w:p>`, [], { namespaces: NAMESPACES }));
  doc.insertParagraphBookmarks('test');
  const p = doc.getParagraphs()[0]!;
  return { doc, p, paragraphId: getParagraphBookmarkId(p)! };
}
const count = (p: Element, name: string) => p.getElementsByTagName(name).length;

// @conformance ECMA-376 edition 5, Part 1 § 17.11.14
// @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
describe('notes and comments in a run that also holds a text box or an emoji', () => {
  test('a footnote marker is placed by the text of the paragraph, not of the box or the field code', async () => {
    const field = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r>'
      + `<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r>${text('12')}</w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
    const { doc, p, paragraphId } = await load(`<w:r>${text('Page ')}</w:r>${field}<w:r>${TEXT_BOX}${text(' of the ')}${EMOJI}${text(' list')}</w:r>`);
    await doc.addFootnote({ paragraphId, afterText: '\u{1F60A}', text: 'Note' });
    const markers = getFootnoteMarkersForParagraph(p, new Map([[1, 1]]));
    expect(markers.map(({ offset }) => offset)).toEqual(['Page 12 of the \u{1F60A}'.length]);
  });

  test('a footnote placed inside an emoji leaves the emoji whole and no empty run', async () => {
    const { doc, p, paragraphId } = await load(`<w:r>${EMOJI}</w:r>`);
    await doc.addFootnote({ paragraphId, visibleOffset: 1, text: 'Note' });
    expect([count(p, 'mc:AlternateContent'), count(p, 'w:footnoteReference'), count(p, 'w:r')]).toEqual([1, 1, 2]);
  });

  test.each([['a text box', TEXT_BOX, 1], ['nothing else', '', 0]])('deleting a note or comment whose run holds %s', async (_name, content, runs) => {
    for (const kind of ['footnote', 'comment'] as const) {
      const { doc, p, paragraphId } = await load(`<w:r>${text('Words')}</w:r>`);
      if (kind === 'footnote') await doc.addFootnote({ paragraphId, text: 'Note' });
      else await doc.addComment({ paragraphId, author: 'Ed', text: 'Check' });
      const run = p.getElementsByTagName(`w:${kind}Reference`)[0]!.parentNode as Element;
      if (content) run.appendChild((await load(`<w:r>${content}</w:r>`)).p.getElementsByTagName('mc:AlternateContent')[0]!.cloneNode(true));
      if (kind === 'footnote') await doc.deleteFootnote({ noteId: 1 });
      else await doc.deleteComment({ commentId: 0 });
      expect(count(p, `w:${kind}Reference`)).toBe(0);
      expect(count(p, 'mc:AlternateContent')).toBe(runs);
      expect(Array.from(p.childNodes).filter((node) => (node as Element).tagName === 'w:r')).toHaveLength(1 + runs);
    }
  });
});

// @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
test('a replacement keeps a text box in a run with line breaks between its elements', async () => {
  const { p } = await load(`<w:r>\n${text('The Buy')}\n${TEXT_BOX}\n${text('er pays.')}\n</w:r>`);
  replaceParagraphTextRange(p, 4, 9, 'Seller');
  expect(getParagraphText(p)).toBe('The Seller pays.');
  expect(count(p, 'mc:AlternateContent')).toBe(1);
});

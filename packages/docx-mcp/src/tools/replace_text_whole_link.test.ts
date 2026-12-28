import { describe, expect, test } from 'vitest';
import { OOXML } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '@usejunior/docx-core/testing';
import { SessionManager } from '../session/manager.js';
import { replaceText } from './replace_text.js';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const link = (content: string) => `<w:hyperlink w:anchor="a">${content}</w:hyperlink>`;
const cell = (content: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc><w:tcPr/>${content}</w:tc></w:tr></w:tbl>`;

/**
 * With tracking on, the tool compares the accepted result with a direct edit.
 * Accepting removes a link that lost its whole text, so a direct edit must too,
 * or the tool refuses the edit (#2094).
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 */
describe.each(['Reviewer', undefined])('replace_text on the whole text of a link, author %s', (defaultAiAuthor) => {
  const edit = async (body: string, ...edits: Array<[old: string, replacement: string]>) => {
    const manager = new SessionManager({ defaultAiAuthor });
    const file = '/virtual/link.docx';
    const session = await manager.createSession(await buildDocxFromBodyXml(body), 'link.docx', file);
    for (const [old_string, new_string] of edits) {
      const { id } = session.doc.readParagraphs().paragraphs.find(({ text }) => text.includes(old_string))!;
      expect(await replaceText(manager, { file_path: file, target_paragraph_id: id, old_string, new_string, instruction: 'Edit' }))
        .toMatchObject({ success: true });
    }
    await session.doc.acceptChanges();
    const xml = session.doc.getDocumentXmlClone();
    await manager.clearAllSessions();
    return {
      texts: Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'p')).map((paragraph) =>
        Array.from(paragraph.getElementsByTagNameNS(OOXML.W_NS, 't')).map((text) => text.textContent).join('')),
      links: Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'hyperlink')).map((element) => element.textContent),
      bookmarks: Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'bookmarkStart')).filter((mark) => mark.getAttributeNS(OOXML.W_NS, 'name') === 'b').length,
    };
  };
  const around = (content: string) => `<w:p>${run('See Section ')}${link(content)}${run(' for details.')}</w:p>`;

  test('removes the link with its text', async () => {
    const gone = { texts: ['See Section  for details.'], links: [] };
    expect(await edit(around(run('4.2(b)')), ['4.2(b)', ''])).toMatchObject(gone);
    expect(await edit(around(run('4.2') + run('(b)')), ['4.2(b)', ''])).toMatchObject(gone);
  });

  test('keeps a bookmark that was in the link', async () => {
    const marked = `<w:bookmarkStart w:id="70" w:name="b"/>${run('4.2(b)')}<w:bookmarkEnd w:id="70"/>`;
    expect(await edit(around(marked), ['4.2(b)', ''])).toEqual({ texts: ['See Section  for details.'], links: [], bookmarks: 1 });
  });

  test('works when the link is all that a table cell holds', async () => {
    expect(await edit(cell(`<w:p>${link(run('4.2(b)'))}</w:p>`) + `<w:p>${run('Next')}</w:p>`, ['4.2(b)', '']))
      .toMatchObject({ texts: ['', 'Next'], links: [] });
  });

  test('allows another edit in the same place afterwards', async () => {
    expect(await edit(around(run('4.2(b)')), ['4.2(b)', ''], ['Section  for', 'Section 5 for']))
      .toMatchObject({ texts: ['See Section 5 for details.'] });
  });

  test('keeps the link when it gets new text, or keeps some', async () => {
    expect(await edit(around(run('4.2(b)')), ['4.2(b)', '5'])).toMatchObject({ texts: ['See Section 5 for details.'], links: ['5'] });
    expect(await edit(around(run('4.2(b)')), ['(b)', ''])).toMatchObject({ texts: ['See Section 4.2 for details.'], links: ['4.2'] });
    expect(await edit(around(run('4.2(b)')), ['4.2(b)', '5'], ['5', ''])).toMatchObject({ texts: ['See Section  for details.'], links: [] });
  });
});

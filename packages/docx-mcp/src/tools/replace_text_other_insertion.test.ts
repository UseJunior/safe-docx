import { describe, expect, test } from 'vitest';
import { OOXML, getParagraphText } from '@usejunior/docx-core';
import { acceptChanges, buildDocxFromBodyXml, rejectChanges } from '@usejunior/docx-core/testing';
import { SessionManager } from '../session/manager.js';
import { replaceText } from './replace_text.js';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const by = 'w:author="Other" w:date="2026-01-01T00:00:00Z"';
/** A paragraph that another author inserted whole: its text and its mark. */
const theirs = (content: string) =>
  `<w:p><w:pPr><w:rPr><w:ins w:id="1" ${by}/></w:rPr></w:pPr><w:ins w:id="2" ${by}>${content}</w:ins></w:p>`;
const plain = (text: string) => `<w:p>${run(text)}</w:p>`;
const cell = (content: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc><w:tcPr/>${content}</w:tc></w:tr></w:tbl>`;

/**
 * Emptying a paragraph that is another author's pending insertion removes the
 * paragraph, as Word does. Without tracking an empty `w:ins` used to stay and
 * keep it, so with tracking the two results differed and the edit was refused.
 * With tracking, the edit is accepted here on its own: the insertion is still pending.
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @see https://github.com/UseJunior/safe-docx/issues/2066
 */
describe.each(['Reviewer', undefined])('replace_text on text that another author inserted, author %s', (defaultAiAuthor) => {
  const read = (xml: Document) => ({
    texts: Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'p')).map(getParagraphText),
    // The mark of a paragraph is inserted by an empty w:ins in its properties: that one is right.
    insertions: Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'ins'))
      .filter((element) => (element.parentNode as Element).localName !== 'rPr').map((element) => element.textContent),
  });
  const edit = async (body: string, old_string: string, new_string: string) => {
    const manager = new SessionManager({ defaultAiAuthor });
    const file = '/virtual/insertion.docx';
    const session = await manager.createSession(await buildDocxFromBodyXml(body), 'insertion.docx', file);
    const source = read(session.doc.getDocumentXmlClone());
    const { id } = session.doc.readParagraphs().paragraphs.find(({ text }) => text.includes(old_string))!;
    expect(await replaceText(manager, { file_path: file, target_paragraph_id: id, old_string, new_string, instruction: 'Edit' }))
      .toMatchObject({ success: true });
    const xml = session.doc.getDocumentXmlClone();
    if (defaultAiAuthor) {
      const mine = { filter: (revision: Element) => revision.getAttributeNS(OOXML.W_NS, 'author') === defaultAiAuthor };
      const undone = session.doc.getDocumentXmlClone();
      rejectChanges(undone, mine);
      expect(read(undone)).toEqual(source);
      acceptChanges(xml, mine);
    }
    await manager.clearAllSessions();
    return read(xml);
  };

  test('removes the paragraph with its whole text', async () => {
    expect(await edit(plain('Before') + theirs(run('Theirs')) + plain('After'), 'Theirs', ''))
      .toEqual({ texts: ['Before', 'After'], insertions: [] });
  });

  test('keeps the only paragraph of a table cell, without an empty insertion', async () => {
    expect(await edit(cell(theirs(run('Theirs'))) + plain('After'), 'Theirs', '')).toEqual({ texts: ['', 'After'], insertions: [] });
  });

  test('removes only the insertion when the paragraph holds other text', async () => {
    expect(await edit(`<w:p>${run('Kept ')}<w:ins w:id="2" ${by}>${run('theirs')}</w:ins></w:p>${plain('After')}`, 'theirs', ''))
      .toEqual({ texts: ['Kept ', 'After'], insertions: [] });
  });

  test('keeps an insertion that still holds text', async () => {
    expect(await edit(plain('Before') + theirs(run('Theirs')) + plain('After'), 'irs', ''))
      .toEqual({ texts: ['Before', 'The', 'After'], insertions: ['The'] });
  });
});

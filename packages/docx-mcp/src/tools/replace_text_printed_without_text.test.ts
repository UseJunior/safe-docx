import { describe, expect, test } from 'vitest';
import { OOXML } from '@usejunior/docx-core';
import { acceptChanges, buildDocxFromBodyXml, rejectChanges } from '@usejunior/docx-core/testing';
import { SessionManager } from '../session/manager.js';
import { replaceText } from './replace_text.js';

const run = (color: string, content: string) => `<w:r><w:rPr><w:color w:val="${color}"/></w:rPr>${content}</w:r>`;
const text = (value: string) => run('333333', `<w:t xml:space="preserve">${value}</w:t>`);
/** The live content of each paragraph in order: text joined, any other element as its name and color. */
const read = (xml: Document) => Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'p')).map((paragraph) =>
  Array.from(paragraph.getElementsByTagNameNS(OOXML.W_NS, 'r')).flatMap((element) =>
    Array.from(element.childNodes).filter((child): child is Element => child.nodeType === 1 && (child as Element).localName !== 'rPr')
      .map((child) => child.localName === 't' ? child.textContent
        : `<${child.localName} ${element.getElementsByTagNameNS(OOXML.W_NS, 'color')[0]?.getAttributeNS(OOXML.W_NS, 'val')}>`)).join(''));

/**
 * A hyphen, an alignment tab, a page number or a date part is printed, but has
 * no character in the paragraph text. Alone in a run, because its formatting
 * differs from the text around it, it was removed without a record.
 * @see https://github.com/UseJunior/safe-docx/issues/2064
 */
describe.each([
  '<w:softHyphen/>', '<w:noBreakHyphen/>', '<w:cr/>', '<w:ptab w:relativeTo="margin" w:alignment="center" w:leader="none"/>', '<w:pgNum/>', '<w:yearLong/>',
])('replace_text over %s in a run of its own', (element) => {
  const shown = `<${/w:(\w+)/u.exec(element)![1]} FF0000>`;
  const inner = `${text('a liv')}${run('FF0000', element)}${text('ing b')}`;
  const bodies = [
    inner,
    // The bookmark splits the tracked deletion, and keeps the paragraph when all its text goes.
    `${text('a l')}<w:bookmarkStart w:id="1" w:name="Here"/>${text('iv')}<w:bookmarkEnd w:id="1"/>${run('FF0000', element)}${text('ing b')}`,
    `<w:hyperlink w:anchor="Top">${inner}</w:hyperlink>`,
  ].map((content) => `<w:p>${text('Before')}</w:p><w:p>${content}</w:p>`);
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.29
  test.each([
    ['the whole paragraph', 'a living b', '', ['Before']],
    ['one word, with text left on each side', 'living', 'sleepy', ['Before', 'a sleepy b']],
    ['text on one side of it only', 'ing b', 'er b', ['Before', `a liv${shown}er b`]],
  ])('%s', async (_name, old_string, new_string, accepted) => {
    for (const [body, defaultAiAuthor] of bodies.flatMap((xml) => [[xml, 'Editor'], [xml, undefined]] as const)) {
      const manager = new SessionManager({ defaultAiAuthor });
      const expected = new_string === '' && body.includes('w:bookmarkStart') ? [...accepted, ''] : accepted;
      const file_path = '/virtual/hyphen.docx';
      const { doc } = await manager.createSession(await buildDocxFromBodyXml(body), 'hyphen.docx', file_path);
      const { id } = doc.readParagraphs().paragraphs[1]!;
      expect(await replaceText(manager, { file_path, target_paragraph_id: id, old_string, new_string, instruction: 'Edit' }))
        .toMatchObject({ success: true });
      const session = await manager.getSessionByFilePath(file_path) as { doc: typeof doc };
      const rejected = session.doc.getDocumentXmlClone();
      const result = session.doc.getDocumentXmlClone();
      acceptChanges(result);
      expect(read(result)).toEqual(expected);
      rejectChanges(rejected);
      expect(read(rejected)).toEqual(defaultAiAuthor ? ['Before', `a liv${shown}ing b`] : expected);
      await manager.clearAllSessions();
    }
  });
});

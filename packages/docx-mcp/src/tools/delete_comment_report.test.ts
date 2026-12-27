import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts } from '@usejunior/docx-core/testing';
import { SessionManager } from '../session/manager.js';
import { deleteComment } from './delete_comment.js';

const W15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';

/** A thread whose reply (id 1) has, or does not have, a reference of its own. It never has a range. */
async function thread(replyMark: boolean): Promise<Buffer> {
  const mark = (id: number) => `<w:r><w:commentReference w:id="${id}"/></w:r>`;
  const comment = (id: number, paraId: string) => `<w:comment w:id="${id}" w:author="Other"><w:p w14:paraId="${paraId}"><w:r><w:t>note ${id}</w:t></w:r></w:p></w:comment>`;
  return buildDocxWithAncillaryParts({
    bodyXml: `<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>Text</w:t></w:r><w:commentRangeEnd w:id="0"/>${mark(0)}${replyMark ? mark(1) : ''}</w:p>`,
    sectPrXml: '<w:sectPr/>',
    relationships: [
      { id: 'rIdC', type: `${OOXML.R_NS}/comments`, target: 'comments.xml' },
      { id: 'rIdE', type: 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended', target: 'commentsExtended.xml' },
    ],
    parts: [{
      path: 'word/comments.xml',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml',
      xml: `<w:comments xmlns:w="${OOXML.W_NS}" xmlns:w14="${W14}">${comment(0, '00000001')}${comment(1, '00000002')}</w:comments>`,
    }, {
      path: 'word/commentsExtended.xml',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml',
      xml: `<w15:commentsEx xmlns:w15="${W15}"><w15:commentEx w15:paraId="00000001" w15:done="0"/>`
        + '<w15:commentEx w15:paraId="00000002" w15:paraIdParent="00000001" w15:done="0"/></w15:commentsEx>',
    }],
  });
}

/**
 * The deletion of a comment is not a tracked change (#2085), so the tool's
 * answer and the save report are the only places that tell the user about it.
 */
describe('what delete_comment reports', () => {
  for (const replyMark of [true, false]) {
    test(`a reply ${replyMark ? 'with a mark but no range: the main document is named as changed' : 'without a mark: the main document is named as unchanged'}`, async () => {
      const manager = new SessionManager({ defaultAiAuthor: 'Reviewer' });
      const file = `/virtual/report-${replyMark}.docx`;
      const session = await manager.createSession(await thread(replyMark), 'report.docx', file);
      const before = session.doc.getDocumentXmlClone().toString();
      const result = await deleteComment(manager, { file_path: file, comment_id: 1 });
      expect(result).toMatchObject({ success: true, message: expect.stringContaining('rejecting changes does not restore them') });
      const entry = session.nonRevisionManifest.at(-1)!;
      expect(session.doc.getDocumentXmlClone().toString() !== before).toBe(replyMark);
      expect(entry.parts.includes('word/document.xml')).toBe(replyMark);
      expect(entry.description).toContain(replyMark ? 'and their marks from word/document.xml. This is not a tracked change.' : 'They had no marks in word/document.xml, which is unchanged.');
      await manager.clearAllSessions();
    });
  }

  test('a comment on footnote text: its marks go, and the footnotes part is named (#2087)', async () => {
    const manager = new SessionManager({ defaultAiAuthor: 'Reviewer' });
    const file = '/virtual/report-footnote.docx';
    const content = (type: string) => `application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml`;
    const session = await manager.createSession(await buildDocxWithAncillaryParts({
      bodyXml: '<w:p><w:r><w:t>Text</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r></w:p>',
      sectPrXml: '<w:sectPr/>',
      relationships: ['comments', 'footnotes'].map((type) => ({ id: `rId${type}`, type: `${OOXML.R_NS}/${type}`, target: `${type}.xml` })),
      parts: [
        { path: 'word/comments.xml', contentType: content('comments'), xml: `<w:comments xmlns:w="${OOXML.W_NS}"><w:comment w:id="0" w:author="Other"><w:p><w:r><w:t>note</w:t></w:r></w:p></w:comment></w:comments>` },
        { path: 'word/footnotes.xml', contentType: content('footnotes'), xml: `<w:footnotes xmlns:w="${OOXML.W_NS}"><w:footnote w:id="2"><w:p><w:r><w:footnoteRef/></w:r><w:commentRangeStart w:id="0"/><w:r><w:t>Foot</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p></w:footnote></w:footnotes>` },
      ],
    }), 'report.docx', file);

    expect(await deleteComment(manager, { file_path: file, comment_id: 0 })).toMatchObject({ success: true });

    const entry = session.nonRevisionManifest.at(-1)!;
    expect(entry.parts).toEqual(['word/footnotes.xml', 'word/comments.xml', 'word/commentsExtended.xml']);
    expect(entry.description).toContain('and their marks from word/footnotes.xml. This is not a tracked change.');
    const saved = await DocxArchive.load((await session.doc.toBuffer()).buffer);
    const footnotes = parseXml(await saved.getFile('word/footnotes.xml') ?? '');
    expect(['commentRangeStart', 'commentRangeEnd', 'commentReference']
      .flatMap((name) => Array.from(footnotes.getElementsByTagNameNS(OOXML.W_NS, name)))).toEqual([]);
    await manager.clearAllSessions();
  });
});

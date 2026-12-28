import { describe, expect, test } from 'vitest';
import { OOXML } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts } from '@usejunior/docx-core/testing';
import { SessionManager } from '../session/manager.js';
import { deleteComment } from './delete_comment.js';

describe('delete_comment beside text with the same formatting', () => {
  /** The edit check refused this deletion, because it would have deleted the text too (#2067). */
  test('is not refused and leaves the text alone', async () => {
    for (const format of ['', '<w:rPr><w:b/></w:rPr>']) {
      const run = (content: string) => `<w:r>${format}${content}</w:r>`;
      const manager = new SessionManager({ defaultAiAuthor: 'Reviewer' });
      const source = await buildDocxWithAncillaryParts({
        bodyXml: `<w:p><w:commentRangeStart w:id="0"/>${run('<w:t>First</w:t>')}<w:commentRangeEnd w:id="0"/>`
          + `${run('<w:commentReference w:id="0"/>')}${run('<w:t xml:space="preserve"> words here</w:t>')}</w:p>`,
        sectPrXml: '<w:sectPr/>',
        relationships: [{ id: 'rIdC', type: `${OOXML.R_NS}/comments`, target: 'comments.xml' }],
        parts: [{
          path: 'word/comments.xml',
          contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml',
          xml: `<w:comments xmlns:w="${OOXML.W_NS}"><w:comment w:id="0" w:author="Other"><w:p><w:r><w:t>note</w:t></w:r></w:p></w:comment></w:comments>`,
        }],
      });
      const file = `/virtual/beside-text-${format ? 'bold' : 'plain'}.docx`;
      const session = await manager.createSession(source, 'beside-text.docx', file);
      expect(await deleteComment(manager, { file_path: file, comment_id: 0 })).toMatchObject({ success: true });
      expect(session.doc.readParagraphs().paragraphs[0]!.text).toBe('First words here');
      await manager.clearAllSessions();
    }
  });
});

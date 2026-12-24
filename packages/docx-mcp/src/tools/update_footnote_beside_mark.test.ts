import { describe, expect, test } from 'vitest';
import { OOXML } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts } from '@usejunior/docx-core/testing';
import { SessionManager } from '../session/manager.js';
import { getFootnotes } from './get_footnotes.js';
import { updateFootnote } from './update_footnote.js';

describe('update_footnote when the number mark and the text share a run', () => {
  /** The tool reported success, and the note held the old text and the new (#2080). */
  test('replaces the old text, with tracking on and off', async () => {
    const note = (attributes: string, content: string) => `<w:footnote ${attributes}><w:p><w:r>${content}</w:r></w:p></w:footnote>`;
    const source = await buildDocxWithAncillaryParts({
      bodyXml: '<w:p><w:r><w:t>Body</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r></w:p>',
      sectPrXml: '<w:sectPr/>',
      relationships: [{ id: 'rIdF', type: `${OOXML.R_NS}/footnotes`, target: 'footnotes.xml' }],
      parts: [{
        path: 'word/footnotes.xml',
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml',
        xml: `<w:footnotes xmlns:w="${OOXML.W_NS}">${note('w:type="separator" w:id="0"', '<w:separator/>')}`
          + `${note('w:type="continuationSeparator" w:id="1"', '<w:continuationSeparator/>')}`
          + `${note('w:id="2"', '<w:footnoteRef/><w:t xml:space="preserve"> Old text.</w:t>')}</w:footnotes>`,
      }],
    });
    for (const defaultAiAuthor of ['Reviewer', undefined]) {
      const manager = new SessionManager({ defaultAiAuthor });
      const file = `/virtual/note-${defaultAiAuthor ?? 'untracked'}.docx`;
      await manager.createSession(source, 'note.docx', file);
      const notes = async () => (await getFootnotes(manager, { file_path: file })) as { footnotes?: { text: string }[] };
      expect((await notes()).footnotes?.map((entry) => entry.text.trim())).toEqual(['Old text.']);
      expect(await updateFootnote(manager, { file_path: file, note_id: 2, new_text: 'New text.' })).toMatchObject({ success: true });
      expect((await notes()).footnotes?.map((entry) => entry.text.trim())).toEqual(['New text.']);
      await manager.clearAllSessions();
    }
  });
});

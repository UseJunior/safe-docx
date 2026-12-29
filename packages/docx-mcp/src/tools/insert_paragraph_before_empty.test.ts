import { expect, test } from 'vitest';
import { assertSuccess, createTestSessionManager, openSession, registerCleanup } from '../testing/session-test-utils.js';
import type { DocxSession } from '../session/manager.js';
import { insertParagraph } from './insert_paragraph.js';

registerCleanup();

const XML = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
  + '<w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:t>First</w:t></w:r></w:p>'
  + '<w:p><w:pPr><w:jc w:val="center"/></w:pPr></w:p>'
  + '<w:p><w:r><w:t>Last</w:t></w:r></w:p><w:sectPr/></w:body></w:document>';

// The new paragraph copies the formatting of its anchor. Reject All must leave
// the empty paragraph after it centred, or the edit check refuses the edit.
// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
// @see https://github.com/UseJunior/safe-docx/issues/2058
test('a tracked insert_paragraph before an empty paragraph with other formatting is accepted', async () => {
  const { mgr, inputPath: file_path, paraIds } = await openSession([], {
    mgr: createTestSessionManager({ defaultAiAuthor: 'Editor' }), xml: XML,
  });
  assertSuccess(await insertParagraph(mgr, {
    file_path, positional_anchor_node_id: paraIds[0]!, position: 'AFTER', new_string: 'New', instruction: 'add',
  }));
  const { doc } = (await mgr.getSessionByFilePath(file_path)) as DocxSession;
  // readParagraphs leaves the empty paragraph out.
  expect(doc.readParagraphs().paragraphs.map((paragraph) => paragraph.text)).toEqual(['First', 'New', 'Last']);
});

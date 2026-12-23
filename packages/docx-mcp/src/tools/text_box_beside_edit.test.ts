import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { DocxArchive, DocxDocument, getParagraphText } from '@usejunior/docx-core';
import { assertSuccess, createTestSessionManager, openSession, registerCleanup } from '../testing/session-test-utils.js';
import { addComment } from './add_comment.js';
import { addFootnote } from './add_footnote.js';
import { replaceText } from './replace_text.js';
import { save } from './save.js';

const box = (word: string) =>
  '<mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="Text Box 1"/>'
  + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">'
  + `<wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>${word}</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp>`
  + '</a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice>'
  + `<mc:Fallback><w:pict><v:shape id="_x0000_s1" style="width:72pt;height:72pt"><v:textbox><w:txbxContent><w:p><w:r><w:t>${word}</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent>`;
const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const documentXml = (runs: string) =>
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"'
  + ' xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:v="urn:schemas-microsoft-com:vml">'
  + `<w:body><w:p>${runs}</w:p><w:sectPr/></w:body></w:document>`;

const PLACES = [
  ['before the text', `<w:r>${box('Box')}</w:r>${text('The Buyer shall pay the Price.')}`],
  ['after the text', `${text('The Buyer shall pay the Price.')}<w:r>${box('Box')}</w:r>`],
  ['between two words that are edited', `${text('The Buyer ')}<w:r>${box('Box')}</w:r>${text('shall pay the Price.')}`],
] as const;

registerCleanup();

/**
 * Opening a file merges neighbouring runs with the same formatting, so the
 * text box ends up in the same run as the text and every split has to put it
 * on one side.
 *
 * @see #2000
 */
describe.each([['no author', null], ['a tracked author', 'Editor']])('edits beside a text box with %s', (_name, defaultAiAuthor) => {
  test.each(PLACES)('replace_text, add_comment and add_footnote keep one text box %s', async (_place, runs) => {
    for (const [edit, expected] of [
      [replace, 'The Seller must pay the Price.'],
      [comment, 'The Buyer shall pay the Price.'],
      [footnote, 'The Buyer shall pay the Price.'],
    ] as const) {
      const mgr = createTestSessionManager({ defaultAiAuthor });
      const { inputPath, paraIds, tmpDir } = await openSession([], { mgr, xml: documentXml(runs) });
      assertSuccess(await edit(mgr, inputPath, paraIds[0]!), edit.name);
      const outPath = path.join(tmpDir, `${edit.name}.docx`);
      assertSuccess(await save(mgr, { file_path: inputPath, save_to_local_path: outPath, save_format: 'tracked' }), 'save');

      const saved = await fs.readFile(outPath);
      const xml = (await (await DocxArchive.load(saved)).getFile('word/document.xml'))!;
      expect(xml.match(/<mc:AlternateContent/g), edit.name).toHaveLength(1);
      expect(xml.match(/<w:t>Box<\/w:t>/g), edit.name).toHaveLength(2);

      const accepted = await DocxDocument.load(saved);
      accepted.acceptChanges();
      expect(getParagraphText(accepted.getParagraphs()[0]!), edit.name).toBe(expected);
      if (defaultAiAuthor) {
        const rejected = await DocxDocument.load(saved);
        rejected.rejectChanges();
        expect(getParagraphText(rejected.getParagraphs()[0]!), edit.name).toBe('The Buyer shall pay the Price.');
      }
    }
  });
});

type Manager = ReturnType<typeof createTestSessionManager>;

function replace(mgr: Manager, file_path: string, target_paragraph_id: string) {
  return replaceText(mgr, { file_path, target_paragraph_id, old_string: 'Buyer shall', new_string: 'Seller must', instruction: 'test' });
}

function comment(mgr: Manager, file_path: string, target_paragraph_id: string) {
  return addComment(mgr, { file_path, target_paragraph_id, anchor_text: 'Buyer', author: 'Editor', text: 'Who?' });
}

function footnote(mgr: Manager, file_path: string, target_paragraph_id: string) {
  return addFootnote(mgr, { file_path, target_paragraph_id, after_text: 'Buyer', text: 'A note' });
}

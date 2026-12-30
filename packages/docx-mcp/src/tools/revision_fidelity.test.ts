import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { buildDocxWithAncillaryParts, buildSyntheticDocx } from '@usejunior/docx-core/testing';
import { SessionManager, getRevisionContextForSession } from '../session/manager.js';
import { addComment } from './add_comment.js';
import { applySessionEdit } from './ai_revision_guard.js';
import { compareDocuments_tool } from './compare_documents.js';
import { insertParagraph } from './insert_paragraph.js';
import { replaceText } from './replace_text.js';
import { ok } from './types.js';
import { fileURLToPath } from 'node:url';
test('discards a non-reversible edit before session publication', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'fidelity-edit-'));
  const manager = new SessionManager({defaultAiAuthor:'Guard'});
  try {
    const source = await buildSyntheticDocx({paragraphs:['Before']});
    const input = path.join(dir,'input.docx'); await fs.writeFile(input,source);
    const session = await manager.createSession(source,'input.docx',input);
    const doc = session.doc, ids = session.revisionIdState;
    const id = doc.readParagraphs().paragraphs[0]!.id;
    const response = await manager.mutateSession(session,async candidate => {
      const ctx = await getRevisionContextForSession(candidate);
      const checked = await applySessionEdit(candidate,ctx,copy => {
        // Deliberately broken emitter: changes text without a reversible revision wrapper.
        copy.replaceText({targetParagraphId:id,findText:'Before',replaceText:'After'});
      });
      return checked.blocked ?? ok();
    });
    expect(response).toMatchObject({success:false,error:{code:'REVISION_FIDELITY_VIOLATION'},diagnostics:expect.arrayContaining([expect.objectContaining({side:'reject'})])});
    expect(session.doc).toBe(doc); expect(session.revisionIdState).toBe(ids); expect(session.editRevision).toBe(0);
    expect(session.doc.readParagraphs().paragraphs[0]!.text).toBe('Before');
    expect(await fs.readFile(input)).toEqual(source);
  } finally { await manager.clearAllSessions(); await fs.rm(dir,{recursive:true,force:true}); }
});

/** @see https://github.com/UseJunior/safe-docx/issues/1956 */
test('publishes the tracked copy that passed the check, after two runs of the edit', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'fidelity-publish-'));
  const manager = new SessionManager({defaultAiAuthor:'Guard'});
  try {
    const source = await buildSyntheticDocx({paragraphs:['Before']});
    const input = path.join(dir,'input.docx'); await fs.writeFile(input,source);
    const session = await manager.createSession(source,'input.docx',input);
    const id = session.doc.readParagraphs().paragraphs[0]!.id;
    const runs: Array<{ doc: unknown; tracked: boolean }> = [];
    const response = await manager.mutateSession(session,async candidate => {
      const ctx = await getRevisionContextForSession(candidate);
      const checked = await applySessionEdit(candidate,ctx,(copy,activeCtx) => {
        runs.push({ doc: copy, tracked: !!activeCtx });
        copy.replaceText({targetParagraphId:id,findText:'Before',replaceText:'After'},activeCtx);
        return runs.length;
      });
      if (checked.blocked) return checked.blocked;
      return ok({ run: checked.result });
    });
    expect(response).toMatchObject({success:true,run:1});
    expect(runs.map(run => run.tracked)).toEqual([true,false]);
    expect(session.doc).toBe(runs[0]!.doc);
  } finally { await manager.clearAllSessions(); await fs.rm(dir,{recursive:true,force:true}); }
});

const FOOTER_RELATIONSHIP = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer';

/** No tracked change records a row's `w:tblPrEx`, so the footer stays untracked and its old words are lost. */
test('preserves structured guard diagnostics and creates no output file', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'fidelity-compare-'));
  const manager = new SessionManager();
  try {
    const original = path.join(dir, 'original.docx');
    const revised = path.join(dir, 'revised.docx');
    const output = path.join(dir, 'out.docx');
    const withFooter = (width: number, text: string) => buildDocxWithAncillaryParts({
      bodyXml: '<w:p><w:r><w:t>Body.</w:t></w:r></w:p>',
      sectPrXml: '<w:sectPr><w:footerReference w:type="default" r:id="rIdFooter"/></w:sectPr>',
      relationships: [{ id: 'rIdFooter', type: FOOTER_RELATIONSHIP, target: 'footer1.xml' }],
      parts: [{
        path: 'word/footer1.xml',
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml',
        xml: '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:tbl><w:tblPr/><w:tblGrid><w:gridCol/></w:tblGrid>'
          + `<w:tr><w:tblPrEx><w:tblW w:w="${width}" w:type="dxa"/></w:tblPrEx><w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/></w:ftr>`,
      }],
    });
    await fs.writeFile(original, await withFooter(4000, 'Old footer'));
    await fs.writeFile(revised, await withFooter(5000, 'New footer'));
    const response = await compareDocuments_tool(manager,{
      original_file_path: original, revised_file_path: revised, save_to_local_path: output,
    });
    expect(response).toMatchObject({
      success: false,
      error: { code: 'REVISION_FIDELITY_VIOLATION' },
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ side: 'reject', part: expect.stringContaining('/footer/') }),
      ]),
    });
    await expect(fs.stat(output)).rejects.toMatchObject({code:'ENOENT'});
  } finally { await manager.clearAllSessions(); await fs.rm(dir,{recursive:true,force:true}); }
});

/** The check refused this pair because its footers were left untracked (#2124). */
test('compares two public fund agreements whose footers differ in more than text', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'fidelity-ilpa-'));
  const manager = new SessionManager();
  try {
    const fixtures = fileURLToPath(new URL('../../../../tests/test_documents/redline/', import.meta.url));
    const output = path.join(dir, 'out.docx');
    const response = await compareDocuments_tool(manager,{
      original_file_path: path.join(fixtures, 'ILPA-Model-Limited-Partnership-Agreement-WOF_v2.docx'),
      revised_file_path: path.join(fixtures, 'ILPA-Model-Limited-Parnership-Agreement-Deal-By-Deal_v1.docx'),
      save_to_local_path: output,
    });
    expect(response).toMatchObject({ success: true });
    expect((await fs.stat(output)).size).toBeGreaterThan(0);
  } finally { await manager.clearAllSessions(); await fs.rm(dir,{recursive:true,force:true}); }
}, 180_000);

/** Every tracked edit was refused in such a document, wherever the edit was (#2062). */
test('edits a document that has a link to a bookmark stored as a relationship', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fidelity-link-'));
  const manager = new SessionManager({ defaultAiAuthor: 'Guard' });
  const run = '<w:r><w:t>see there</w:t></w:r>';
  const links = {
    text: `<w:hyperlink r:id="rIdLink">${run}</w:hyperlink>`,
    picture: '<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">'
      + '<wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name="Picture 1">'
      + '<a:hlinkClick xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:id="rIdLink"/></wp:docPr></wp:inline></w:drawing></w:r>',
  };
  try {
    for (const [name, link] of Object.entries(links)) {
      const input = path.join(dir, `${name}.docx`);
      await fs.writeFile(input, await buildDocxWithAncillaryParts({
        bodyXml: `<w:p><w:r><w:t>First</w:t></w:r></w:p><w:p>${link}</w:p>`
          + '<w:p><w:bookmarkStart w:id="7" w:name="bmk1"/><w:r><w:t>Target</w:t></w:r><w:bookmarkEnd w:id="7"/></w:p>',
        sectPrXml: '<w:sectPr/>',
        relationships: [{
          id: 'rIdLink', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink', target: '#bmk1',
        }],
      }));
      const session = await manager.createSession(await fs.readFile(input), `${name}.docx`, input);
      const id = session.doc.readParagraphs().paragraphs[0]!.id;
      expect(await insertParagraph(manager, {
        file_path: input, positional_anchor_node_id: id, new_string: 'New.', position: 'AFTER', instruction: 'add a line',
      }), name).toMatchObject({ success: true });
      expect(await addComment(manager, {
        file_path: input, target_paragraph_id: id, anchor_text: 'First', author: 'Guard', text: 'Note',
      }), name).toMatchObject({ success: true });
      expect(await replaceText(manager, {
        file_path: input, target_paragraph_id: id, old_string: 'First', new_string: 'One', instruction: 'change a word',
      }), name).toMatchObject({ success: true });
    }
  } finally { await manager.clearAllSessions(); await fs.rm(dir, { recursive: true, force: true }); }
});

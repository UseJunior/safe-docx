import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { buildSyntheticDocx } from '@usejunior/docx-core/testing';
import { SessionManager, getRevisionContextForSession } from '../session/manager.js';
import { applySessionEdit } from './ai_revision_guard.js';
import { compareDocuments_tool } from './compare_documents.js';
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

test('preserves structured guard diagnostics and creates no output file', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'fidelity-compare-'));
  const manager = new SessionManager();
  try {
    const fixtures = fileURLToPath(new URL('../../../../tests/test_documents/redline/', import.meta.url));
    const original = path.join(fixtures, 'ILPA-Model-Limited-Partnership-Agreement-WOF_v2.docx');
    const revised = path.join(fixtures, 'ILPA-Model-Limited-Parnership-Agreement-Deal-By-Deal_v1.docx');
    const output = path.join(dir, 'out.docx');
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
}, 180_000);

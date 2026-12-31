import path from 'node:path';
import fs from 'node:fs/promises';
import { describe, expect, test } from 'vitest';
import { readZipText } from '@usejunior/docx-core/testing';
import { assertSuccess, createTestSessionManager, openSession, registerCleanup } from '../testing/session-test-utils.js';
import { batchEdit } from './batch_edit.js';
import { replaceText } from './replace_text.js';
import { save } from './save.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

/**
 * The clean copy is the file people send. Word shows no note without its
 * reference, so only the package shows whether the text of a deleted note is
 * still in it.
 */
describe.each(['footnote', 'endnote'] as const)('the clean copy of the save tool holds no deleted %s (#2173, #2185)', (kind) => {
  registerCleanup();

  const ref = (id: number) => `<w:r><w:${kind}Reference w:id="${id}"/></w:r>`;
  const note = (id: number, text: string) => `<w:${kind} w:id="${id}"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:${kind}>`;
  const xml = `${HEAD}<w:document xmlns:w="${W_NS}"><w:body>` +
    `<w:p><w:r><w:t>Kept words</w:t></w:r>${ref(1)}</w:p>` +
    `<w:p><w:r><w:t>Doomed</w:t></w:r>${ref(2)}<w:r><w:t xml:space="preserve"> words</w:t></w:r></w:p></w:body></w:document>`;
  const part = `word/${kind}s.xml`;
  const notes = `${HEAD}<w:${kind}s xmlns:w="${W_NS}">${note(1, 'kept note')}${note(2, 'secret note')}</w:${kind}s>`;

  // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
  test.each([
    ['tracked replace_text', 'AI Author', replaceText],
    ['untracked replace_text', null, replaceText],
    ['tracked batch_edit', 'AI Author', batchEdit],
    ['untracked batch_edit', null, batchEdit],
  ])('after %s', async (_name, defaultAiAuthor, tool) => {
    const mgr = createTestSessionManager({ defaultAiAuthor });
    const session = await openSession([], { mgr, xml, extraFiles: { [part]: notes } });
    const edit = { target_paragraph_id: session.paraIds[1]!, old_string: 'Doomed words', new_string: 'New', instruction: 'edit' };
    assertSuccess(tool === batchEdit
      ? await batchEdit(mgr, { file_path: session.inputPath, steps: [{ step_id: 'a', operation: 'replace_text', ...edit }] })
      : await replaceText(mgr, { file_path: session.inputPath, ...edit }), 'edit');
    const out = path.join(session.tmpDir, 'clean.docx');
    assertSuccess(await save(mgr, { file_path: session.inputPath, save_to_local_path: out, save_format: 'clean' }), 'save');
    const text = await readZipText(await fs.readFile(out), part);
    expect(text).toContain('kept note');
    expect(text).not.toContain('secret note');
  });
});

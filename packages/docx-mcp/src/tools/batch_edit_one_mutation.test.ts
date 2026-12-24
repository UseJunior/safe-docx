import { describe, expect, test } from 'vitest';
import { SessionManager } from '../session/manager.js';
import { assertFailure, assertSuccess, openSession, registerCleanup } from '../testing/session-test-utils.js';
import { batchEdit } from './batch_edit.js';
import { replaceText } from './replace_text.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
/** "Alpha Beta" with a resultless REF field between the words. */
const FIELD_BODY =
  '<w:p><w:r><w:t xml:space="preserve">Alpha </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  '<w:r><w:instrText xml:space="preserve"> REF Target </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>' +
  '<w:r><w:t>Beta</w:t></w:r></w:p>';

const attributed = () => new SessionManager({ defaultAiAuthor: 'SafeDocX AI' });
const replaceStep = (step_id: string, id: string, old_string: string, new_string: string) => ({
  step_id, operation: 'replace_text', target_paragraph_id: id, old_string, new_string, instruction: step_id,
});

/** @see https://github.com/UseJunior/safe-docx/issues/1956 */
describe('batch_edit applies a batch in one mutation', () => {
  registerCleanup();

  test.each([['with an AI author', attributed], ['without one', () => new SessionManager()]])(
    'counts one edit for each step, %s', async (_label, manager) => {
      const opened = await openSession(['One', 'Two'], { mgr: manager() });
      const result = await batchEdit(opened.mgr, {
        file_path: opened.filePath,
        steps: [replaceStep('a', opened.paraIds[0]!, 'One', 'First'), replaceStep('b', opened.paraIds[1]!, 'Two', 'Second')],
      });
      assertSuccess(result);
      const steps = result.step_results as Array<{ result: Record<string, unknown> }>;
      expect(steps.map((step) => step.result.edit_count)).toEqual([1, 2]);
      expect(steps.map((step) => step.result.after_text)).toEqual(['First', 'Second']);
      expect(steps.map((step) => step.result.reused_session_context)).toMatchObject([
        { edit_count: 0, edit_revision: 0 }, { edit_count: 1, edit_revision: 1 },
      ]);
      expect(result.edit_count).toBe(2);
      expect((await opened.mgr.getSessionByFilePath(opened.filePath))!.editCount).toBe(2);
    });

  test('reports what the tracked run did, not the plain run that follows it', async () => {
    const tracked = expect.stringContaining('as a tracked change');
    const body = `<w:document xmlns:w="${W_NS}"><w:body>${FIELD_BODY}</w:body></w:document>`;
    const edit = { old_string: 'Alpha Beta', new_string: 'Gamma', instruction: 'replace' };

    const single = await openSession([], { mgr: attributed(), xml: body });
    const alone = await replaceText(single.mgr, { file_path: single.filePath, target_paragraph_id: single.firstParaId, ...edit });
    assertSuccess(alone);
    expect(alone.warnings).toEqual([tracked]);

    const batch = await openSession([], { mgr: attributed(), xml: body });
    const batched = await batchEdit(batch.mgr, {
      file_path: batch.filePath, steps: [replaceStep('a', batch.firstParaId, edit.old_string, edit.new_string)],
    });
    assertSuccess(batched);
    expect(batched.warnings).toEqual([{ step_id: 'a', warning: tracked }]);
  });

  test('an edit from another call waits until every step has run', async () => {
    const opened = await openSession(['One', 'Two'], { mgr: new SessionManager() });
    const { mgr, filePath, paraIds } = opened;
    const original = mgr.mutateSession.bind(mgr);
    let queued!: () => void;
    const otherQueued = new Promise<void>((resolve) => { queued = resolve; });
    let calls = 0;
    // Hold the batch's first mutation until the other call is in the queue.
    mgr.mutateSession = ((active, execute, editsMade) => {
      calls += 1;
      if (calls === 1) return original(active, async (candidate) => { await otherQueued; return execute(candidate); }, editsMade);
      const result = original(active, execute, editsMade);
      queued();
      return result;
    }) as typeof mgr.mutateSession;

    const batch = batchEdit(mgr, {
      file_path: filePath, steps: [replaceStep('a', paraIds[0]!, 'One', 'First'), replaceStep('b', paraIds[1]!, 'Two', 'Second')],
    });
    while (calls === 0) await new Promise((resolve) => setImmediate(resolve));
    const other = replaceText(mgr, { file_path: filePath, target_paragraph_id: paraIds[1]!, old_string: 'Two', new_string: 'Other', instruction: 'other' });

    assertSuccess(await batch);
    assertFailure(await other, 'TEXT_NOT_FOUND');
    expect((await mgr.getSessionByFilePath(filePath))!.doc.getParagraphTextById(paraIds[1]!)).toBe('Second');
  });
});

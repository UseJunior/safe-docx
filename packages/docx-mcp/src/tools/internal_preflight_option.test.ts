import { beforeEach, describe, expect, test, vi } from 'vitest';
import { handleCallTool } from '../server.js';
import { SessionManager } from '../session/manager.js';
import { assertSuccess, openSession, registerCleanup } from '../testing/session-test-utils.js';
import { preflightAiRevisionMutation } from './ai_revision_guard.js';
import { batchEdit } from './batch_edit.js';

// Counts calls; the real check still runs.
vi.mock('./ai_revision_guard.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ai_revision_guard.js')>();
  return { ...actual, preflightAiRevisionMutation: vi.fn(actual.preflightAiRevisionMutation) };
});

/**
 * batch_edit checks a whole batch once, so it tells replace_text and
 * insert_paragraph not to check each step. That instruction is internal: an MCP
 * tool call must not be able to give it (issue #1955).
 */

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const AI = 'SafeDocX AI';

function documentXml(body: string): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${W_NS}"><w:body>${body}</w:body></w:document>`
  );
}

/** The AI insertion has no w:date, so the check refuses any further edit. */
const REFUSED_BODY =
  `<w:p><w:r><w:t>Alpha Beta</w:t></w:r>` +
  `<w:ins w:id="21" w:author="${AI}"><w:r><w:t>Bad</w:t></w:r></w:ins></w:p>`;

function open(body: string) {
  return openSession([], { mgr: new SessionManager({ defaultAiAuthor: AI }), xml: documentXml(body) });
}

describe('internal preflight option', () => {
  registerCleanup();
  beforeEach(() => { vi.mocked(preflightAiRevisionMutation).mockClear(); });

  // Both spellings: the parameter this replaced, and the internal option's name.
  const smuggled = { skip_ai_revision_preflight: true, checkedByBatch: true };

  test.each([
    ['replace_text', (id: string) => ({
      target_paragraph_id: id, old_string: 'Beta', new_string: 'Gamma', instruction: 'replace Beta',
    })],
    ['insert_paragraph', (id: string) => ({
      positional_anchor_node_id: id, new_string: 'Inserted.', instruction: 'insert', position: 'AFTER',
    })],
  ])('a %s tool call cannot switch the check off', async (tool, editFor) => {
    const opened = await open(REFUSED_BODY);
    const session = await opened.mgr.getSessionByFilePath(opened.filePath);
    if (!session || session.provider !== 'docx') throw new Error('Expected DOCX session');
    const editCount = session.editCount;

    const result = await handleCallTool(opened.mgr, tool, {
      file_path: opened.filePath, ...editFor(opened.firstParaId), ...smuggled,
    });

    expect(result.isError).toBe(true);
    const [content] = result.content;
    if (content?.type !== 'text') throw new Error('Expected text content');
    expect(JSON.parse(content.text)).toMatchObject({
      success: false, error: { code: 'AI_REVISION_VALIDATION_FAILED' },
    });
    expect(session.editCount).toBe(editCount);
  });

  test('batch_edit checks the batch once, not once per step', async () => {
    const opened = await open(`<w:p><w:r><w:t>Alpha Beta</w:t></w:r></w:p>`);

    assertSuccess(await batchEdit(opened.mgr, {
      file_path: opened.filePath,
      steps: [
        {
          step_id: 's1', operation: 'replace_text', target_paragraph_id: opened.firstParaId,
          old_string: 'Beta', new_string: 'Gamma', instruction: 'replace Beta',
        },
        {
          step_id: 's2', operation: 'insert_paragraph', positional_anchor_node_id: opened.firstParaId,
          new_string: 'Inserted.', instruction: 'insert', position: 'AFTER',
        },
      ],
    }));

    expect(preflightAiRevisionMutation).toHaveBeenCalledTimes(1);
  });
});

import { describe, expect, afterEach, test } from 'vitest';
import { dispatchToolCall } from './server.js';
import { SessionManager } from './session/manager.js';
import { makeMinimalDocx } from './testing/docx_test_utils.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';


// ── Helpers ─────────────────────────────────────────────────────────

const tmpDirs: string[] = [];

afterEach(async () => {
  for (const dir of tmpDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

async function setupSessionWithFile(): Promise<{
  mgr: SessionManager;
  filePath: string;
}> {
  const mgr = new SessionManager();
  const buf = await makeMinimalDocx(['Hello world']);
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'server-test-'));
  tmpDirs.push(tmpDir);
  const filePath = path.join(tmpDir, 'test.docx');
  await fs.writeFile(filePath, new Uint8Array(buf));

  // Open the document through read_file (which creates a session)
  await dispatchToolCall(mgr, 'read_file', { file_path: filePath });

  return { mgr, filePath };
}

// ── Unknown tool ────────────────────────────────────────────────────

describe('dispatchToolCall', () => {
  test('returns UNKNOWN_TOOL error for unknown tool name', async () => {
    let mgr: SessionManager;
    let result: Awaited<ReturnType<typeof dispatchToolCall>>;

    mgr = new SessionManager();
    result = await dispatchToolCall(mgr, 'nonexistent_tool', {});
    {
      expect(result.success).toBe(false);
      const error = result.error as { code: string; message: string };
      expect(error.code).toBe('UNKNOWN_TOOL');
      expect(error.message).toContain('nonexistent_tool');
    }
  });

  // ── Known tools route correctly ────────────────────────────────

  test('routes read_file to the correct handler', async () => {
    let mgr: SessionManager;
    let filePath: string;
    let result: Awaited<ReturnType<typeof dispatchToolCall>>;

    ({ mgr, filePath } = await setupSessionWithFile());
    result = await dispatchToolCall(mgr, 'read_file', { file_path: filePath });
    expect(result.success).toBe(true);
  });

  test('routes get_file_status to the correct handler', async () => {
    let mgr: SessionManager;
    let filePath: string;
    let result: Awaited<ReturnType<typeof dispatchToolCall>>;

    ({ mgr, filePath } = await setupSessionWithFile());
    result = await dispatchToolCall(mgr, 'get_file_status', { file_path: filePath });
    expect(result.success).toBe(true);
  });

  test('routes get_comments to the correct handler', async () => {
    let mgr: SessionManager;
    let filePath: string;
    let result: Awaited<ReturnType<typeof dispatchToolCall>>;

    ({ mgr, filePath } = await setupSessionWithFile());
    result = await dispatchToolCall(mgr, 'get_comments', { file_path: filePath });
    expect(result.success).toBe(true);
  });

  test('routes get_footnotes to the correct handler', async () => {
    let mgr: SessionManager;
    let filePath: string;
    let result: Awaited<ReturnType<typeof dispatchToolCall>>;

    ({ mgr, filePath } = await setupSessionWithFile());
    result = await dispatchToolCall(mgr, 'get_footnotes', { file_path: filePath });
    expect(result.success).toBe(true);
  });

  test('routes has_tracked_changes to the correct handler', async () => {
    let mgr: SessionManager;
    let filePath: string;
    let result: Awaited<ReturnType<typeof dispatchToolCall>>;

    ({ mgr, filePath } = await setupSessionWithFile());
    result = await dispatchToolCall(mgr, 'has_tracked_changes', { file_path: filePath });
    expect(result.success).toBe(true);
  });

  // ── File-based tools fail gracefully ────────────────────────

  test('returns error for file-based tool with non-existent file', async () => {
    let mgr: SessionManager;
    let result: Awaited<ReturnType<typeof dispatchToolCall>>;

    mgr = new SessionManager();
    result = await dispatchToolCall(mgr, 'get_file_status', { file_path: '/tmp/nonexistent.docx' });
    expect(result.success).toBe(false);
  });

  test('returns error for file-based tool with no file_path', async () => {
    let mgr: SessionManager;
    let result: Awaited<ReturnType<typeof dispatchToolCall>>;

    mgr = new SessionManager();
    result = await dispatchToolCall(mgr, 'get_file_status', {});
    expect(result.success).toBe(false);
  });
});

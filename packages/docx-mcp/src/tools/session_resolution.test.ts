import { describe, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';

import { resolveSessionForTool, validateAndLoadDocxFromPath } from './session_resolution.js';
import { createTestSessionManager, createTrackedTempDir, registerCleanup } from '../testing/session-test-utils.js';
import { makeMinimalDocx } from '../testing/docx_test_utils.js';


async function createDoc(paragraphs: string[], name = 'input.docx'): Promise<string> {
  const dir = await createTrackedTempDir('safe-docx-session-resolution-');
  const filePath = path.join(dir, name);
  await fs.writeFile(filePath, new Uint8Array(await makeMinimalDocx(paragraphs)));
  return filePath;
}

function getErrorCode(value: { ok: boolean; response?: unknown }): string | undefined {
  const payload = value.response as { error?: { code?: string } } | undefined;
  return payload?.error?.code;
}

describe('session resolution helpers', () => {
  registerCleanup();

  test('validates loading errors for missing file, invalid type, and oversized docx', async () => {
    let mgr: ReturnType<typeof createTestSessionManager>;
    let missing: Awaited<ReturnType<typeof validateAndLoadDocxFromPath>>;
    let invalidType: Awaited<ReturnType<typeof validateAndLoadDocxFromPath>>;
    let tooLarge: Awaited<ReturnType<typeof validateAndLoadDocxFromPath>>;
    let dir: string;

    mgr = createTestSessionManager();
    dir = await createTrackedTempDir('safe-docx-session-resolution-');
    missing = await validateAndLoadDocxFromPath(mgr, '/definitely/missing/file.docx');
    {
      expect(missing.ok).toBe(false);
      if (!missing.ok) expect(getErrorCode(missing)).toBe('FILE_NOT_FOUND');
    }
    {
      const txtPath = path.join(dir, 'bad.txt');
      await fs.writeFile(txtPath, 'not a docx');
      invalidType = await validateAndLoadDocxFromPath(mgr, txtPath);
    }
    {
      expect(invalidType.ok).toBe(false);
      if (!invalidType.ok) expect(getErrorCode(invalidType)).toBe('INVALID_FILE_TYPE');
    }
    {
      const largePath = path.join(dir, 'large.docx');
      const fd = await fs.open(largePath, 'w');
      await fd.truncate(51 * 1024 * 1024);
      await fd.close();
      tooLarge = await validateAndLoadDocxFromPath(mgr, largePath);
    }
    {
      expect(tooLarge.ok).toBe(false);
      if (!tooLarge.ok) expect(getErrorCode(tooLarge)).toBe('VALIDATION_ERROR');
    }
  });

  test('handles open/reuse session resolution modes', async () => {
    let mgr: ReturnType<typeof createTestSessionManager>;
    let docPath: string;
    let opened: Awaited<ReturnType<typeof resolveSessionForTool>>;
    let reused: Awaited<ReturnType<typeof resolveSessionForTool>>;

    mgr = createTestSessionManager();
    docPath = await createDoc(['Alpha']);
    {
      const missingContext = await resolveSessionForTool(mgr, {}, { toolName: 'read_file' });
      expect(missingContext.ok).toBe(false);
      if (!missingContext.ok) expect(getErrorCode(missingContext)).toBe('MISSING_FILE_PATH');
    }
    opened = await resolveSessionForTool(mgr, { file_path: docPath }, { toolName: 'read_file' });
    await (() => {
      expect(opened.ok).toBe(true);
      if (!opened.ok) return;
      expect(opened.metadata.session_resolution).toBe('opened');
    })();
    reused = await resolveSessionForTool(mgr, { file_path: docPath }, { toolName: 'read_file' });
    await (() => {
      expect(reused.ok).toBe(true);
      if (!reused.ok) return;
      expect(reused.metadata.session_resolution).toBe('reused');
    })();
  });
});

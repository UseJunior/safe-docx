import { describe, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';

import { openDocument } from './open_document.js';
import { closeFile } from './close_file.js';
import { getFileStatus } from './get_file_status.js';
import { createTestSessionManager, createTrackedTempDir, registerCleanup } from '../testing/session-test-utils.js';
import { makeMinimalDocx } from '../testing/docx_test_utils.js';


async function createDoc(paragraphs: string[], name: string): Promise<string> {
  const dir = await createTrackedTempDir('safe-docx-clear-session-');
  const filePath = path.join(dir, name);
  await fs.writeFile(filePath, new Uint8Array(await makeMinimalDocx(paragraphs)));
  return filePath;
}

describe('close_file tool', () => {
  registerCleanup();

  test('rejects invalid target combinations and missing targets', async () => {
    let mgr: ReturnType<typeof createTestSessionManager>;
    let missing: Awaited<ReturnType<typeof closeFile>>;
    let invalidAll: Awaited<ReturnType<typeof closeFile>>;

    mgr = createTestSessionManager();
    missing = await closeFile(mgr, {});
    {
      expect(missing.success).toBe(false);
      if (!missing.success) expect(missing.error.code).toBe('INVALID_CLEAR_TARGET');
    }
    invalidAll = await closeFile(mgr, {
      clear_all: true,
      confirm: true,
      file_path: '/some/path.docx',
    });
    {
      expect(invalidAll.success).toBe(false);
      if (!invalidAll.success) expect(invalidAll.error.code).toBe('INVALID_CLEAR_TARGET');
    }
  });

  test('closes sessions by file_path and via clear_all', async () => {
    let mgr: ReturnType<typeof createTestSessionManager>;
    let docA: string;
    let docB: string;

    {
      mgr = createTestSessionManager();
      docA = await createDoc(['Alpha'], 'a.docx');
      docB = await createDoc(['Beta'], 'b.docx');

      const a1 = await openDocument(mgr, { file_path: docA });
      const b1 = await openDocument(mgr, { file_path: docB });
      expect(a1.success && b1.success).toBe(true);
    }
    {
      const clearedByPath = await closeFile(mgr, { file_path: docA });
      expect(clearedByPath.success).toBe(true);
      if (clearedByPath.success) {
        expect(clearedByPath.clear_mode).toBe('file_path');
        expect(clearedByPath.cleared_count).toBe(1);
        expect(clearedByPath.cleared_file_paths).toHaveLength(1);
      }
    }
    {
      const stillThere = await getFileStatus(mgr, { file_path: docB });
      expect(stillThere.success).toBe(true);
    }
    {
      const clearAllNoConfirm = await closeFile(mgr, { clear_all: true });
      expect(clearAllNoConfirm.success).toBe(false);
      if (!clearAllNoConfirm.success) expect(clearAllNoConfirm.error.code).toBe('CONFIRMATION_REQUIRED');
    }
    {
      const clearAll = await closeFile(mgr, { clear_all: true, confirm: true });
      expect(clearAll.success).toBe(true);
      if (clearAll.success) {
        expect(clearAll.clear_mode).toBe('all');
      }
    }
  });
});

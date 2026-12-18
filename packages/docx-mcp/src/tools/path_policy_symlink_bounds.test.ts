import { describe, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';

import { openDocument } from './open_document.js';
import { save } from './save.js';
import { createTestSessionManager, createTrackedTempDir, registerCleanup } from '../testing/session-test-utils.js';
import { makeMinimalDocx } from '../testing/docx_test_utils.js';

describe.sequential('path policy: symlink and root bounds', () => {
  registerCleanup();

  test('read/write paths are constrained to allowed roots and symlink escapes are blocked', async () => {
    if (process.platform === 'win32') {
      // Symlink creation on Windows often requires extra privileges in CI/developer mode.
      return;
    }

    let allowedRoot: string;
    let outsideRoot: string;
    let previousRoots: string | undefined;
    let mgr: ReturnType<typeof createTestSessionManager>;
    let goodDocPath: string;
    let outsideDocPath: string;
    let allowedOpen: Awaited<ReturnType<typeof openDocument>>;
    let disallowedWrite: Awaited<ReturnType<typeof save>>;
    let blockedOpen: Awaited<ReturnType<typeof openDocument>>;

    previousRoots = process.env.SAFE_DOCX_ALLOWED_ROOTS;
    allowedRoot = await createTrackedTempDir('safe-docx-path-policy-allowed-root-');
    outsideRoot = await createTrackedTempDir('safe-docx-path-policy-outside-root-');
    process.env.SAFE_DOCX_ALLOWED_ROOTS = allowedRoot;

    mgr = createTestSessionManager();
    goodDocPath = path.join(allowedRoot, 'good.docx');
    outsideDocPath = path.join(outsideRoot, 'outside.docx');
    await fs.writeFile(goodDocPath, new Uint8Array(await makeMinimalDocx(['Allowed path content'])));
    await fs.writeFile(outsideDocPath, new Uint8Array(await makeMinimalDocx(['Outside path content'])));

    try {
      allowedOpen = await openDocument(mgr, { file_path: goodDocPath });
      expect(allowedOpen.success).toBe(true);
      if (!allowedOpen.success) return;

      disallowedWrite = await save(mgr, {
        file_path: goodDocPath,
        save_to_local_path: path.join(outsideRoot, 'should-block.docx'),
        save_format: 'clean',
        clean_bookmarks: true,
      });

      const symlinkPath = path.join(allowedRoot, 'outside-link.docx');
      await fs.symlink(outsideDocPath, symlinkPath);
      blockedOpen = await openDocument(mgr, { file_path: symlinkPath });

      expect(allowedOpen.success).toBe(true);
      {
        expect(disallowedWrite.success).toBe(false);
        if (!disallowedWrite.success) {
          expect(disallowedWrite.error).toMatchObject({ code: 'PATH_NOT_ALLOWED' });
        }
      }
      {
        expect(blockedOpen.success).toBe(false);
        if (!blockedOpen.success) {
          expect(blockedOpen.error).toMatchObject({ code: 'PATH_NOT_ALLOWED' });
        }
      }
    } finally {
      if (previousRoots === undefined) delete process.env.SAFE_DOCX_ALLOWED_ROOTS;
      else process.env.SAFE_DOCX_ALLOWED_ROOTS = previousRoots;
    }
  });
});

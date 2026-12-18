import { describe, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';

import { readFile } from './read_file.js';
import { replaceText } from './replace_text.js';
import {
  createTestSessionManager,
  createTrackedTempDir,
  registerCleanup,
} from '../testing/session-test-utils.js';
import { makeMinimalDocx } from '../testing/docx_test_utils.js';

const FEATURE = 'Session Resolution Concurrency';

async function createDoc(paragraphs: string[], name = 'input.docx'): Promise<string> {
  const dir = await createTrackedTempDir('safe-docx-concurrency-');
  const filePath = path.join(dir, name);
  await fs.writeFile(filePath, new Uint8Array(await makeMinimalDocx(paragraphs)));
  return filePath;
}

function getErrorCode(result: Record<string, unknown>): string | undefined {
  const err = result.error as { code?: string } | undefined;
  return err?.code;
}

describe(FEATURE, () => {
  registerCleanup();

  test('concurrent auto-opens converge to one session', async () => {
    let docPath: string;
    let mgr: ReturnType<typeof createTestSessionManager>;
    let r1: Awaited<ReturnType<typeof readFile>>;
    let r2: Awaited<ReturnType<typeof readFile>>;
    let r3: Awaited<ReturnType<typeof readFile>>;

    docPath = await createDoc(['Hello world']);
    mgr = createTestSessionManager();

    [r1, r2, r3] = await Promise.all([
      readFile(mgr, { file_path: docPath }),
      readFile(mgr, { file_path: docPath }),
      readFile(mgr, { file_path: docPath }),
    ]);

    {
      expect(r1.success).toBe(true);
      expect(r2.success).toBe(true);
      expect(r3.success).toBe(true);
      const fp1 = r1.resolved_file_path as string;
      expect(fp1).toBeTruthy();
      expect((r2.resolved_file_path as string)).toBe(fp1);
      expect((r3.resolved_file_path as string)).toBe(fp1);
    }
  });

  test('concurrent replaceText via file_path converge to same session', async () => {
    let docPath: string;
    let mgr: ReturnType<typeof createTestSessionManager>;
    let resolvedPath: string;
    let paraId: string;
    let e1: Awaited<ReturnType<typeof replaceText>>;
    let e2: Awaited<ReturnType<typeof replaceText>>;

    {
      docPath = await createDoc(['Alpha Beta']);
      mgr = createTestSessionManager();
      const read = await readFile(mgr, { file_path: docPath });
      expect(read.success).toBe(true);
      resolvedPath = read.resolved_file_path as string;
      const content = String(read.content);
      paraId = content
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.startsWith('_bk_'))
        ?.split('|')[0]
        ?.trim() ?? '';
      expect(paraId).toBeTruthy();
    }

    [e1, e2] = await Promise.all([
      replaceText(mgr, {
        file_path: docPath,
        target_paragraph_id: paraId,
        old_string: 'Alpha',
        new_string: 'ALPHA',
        instruction: 'uppercase Alpha',
      }),
      replaceText(mgr, {
        file_path: docPath,
        target_paragraph_id: paraId,
        old_string: 'Beta',
        new_string: 'BETA',
        instruction: 'uppercase Beta',
      }),
    ]);

    expect(e1.success).toBe(true);
    expect(e2.success).toBe(true);
    expect(e1.resolved_file_path).toBe(resolvedPath);
    expect(e2.resolved_file_path).toBe(resolvedPath);
  });

  test('failed auto-open propagates structured error to all waiters', async () => {
    let mgr: ReturnType<typeof createTestSessionManager>;
    const missingPath = '/tmp/safe-docx-definitely-missing-file.docx';
    let r1: Awaited<ReturnType<typeof readFile>>;
    let r2: Awaited<ReturnType<typeof readFile>>;
    let r3: Awaited<ReturnType<typeof readFile>>;

    mgr = createTestSessionManager();

    [r1, r2, r3] = await Promise.all([
      readFile(mgr, { file_path: missingPath }),
      readFile(mgr, { file_path: missingPath }),
      readFile(mgr, { file_path: missingPath }),
    ]);

    expect(r1.success).toBe(false);
    expect(r2.success).toBe(false);
    expect(r3.success).toBe(false);
    expect(getErrorCode(r1)).toBe('FILE_NOT_FOUND');
    expect(getErrorCode(r2)).toBe('FILE_NOT_FOUND');
    expect(getErrorCode(r3)).toBe('FILE_NOT_FOUND');
  });

  test('single missing-file call produces no unhandledRejection', async () => {
    let mgr: ReturnType<typeof createTestSessionManager>;
    const missingPath = '/tmp/safe-docx-no-rejection-test.docx';
    let result: Awaited<ReturnType<typeof readFile>>;
    let rejectionFired = false;
    let handler: () => void;

    {
      mgr = createTestSessionManager();
      handler = () => { rejectionFired = true; };
      process.on('unhandledRejection', handler);
    }

    try {
      result = await readFile(mgr, { file_path: missingPath });
      // Give the event loop a tick to surface any unhandled rejection
      await new Promise((r) => setTimeout(r, 50));

      expect(result.success).toBe(false);
      expect(rejectionFired).toBe(false);
    } finally {
      process.off('unhandledRejection', handler!);
    }
  });

  test('sequential calls still reuse via getMRU', async () => {
    let docPath: string;
    let mgr: ReturnType<typeof createTestSessionManager>;
    let r1: Awaited<ReturnType<typeof readFile>>;
    let r2: Awaited<ReturnType<typeof readFile>>;

    docPath = await createDoc(['Sequential test']);
    mgr = createTestSessionManager();

    r1 = await readFile(mgr, { file_path: docPath });
    expect(r1.success).toBe(true);
    r2 = await readFile(mgr, { file_path: docPath });
    expect(r2.success).toBe(true);

    expect(r2.resolved_file_path).toBe(r1.resolved_file_path);
    expect(r2.session_resolution).toBe('reused');
  });

  test('different paths are independent', async () => {
    let doc1: string;
    let doc2: string;
    let mgr: ReturnType<typeof createTestSessionManager>;
    let r1: Awaited<ReturnType<typeof readFile>>;
    let r2: Awaited<ReturnType<typeof readFile>>;

    doc1 = await createDoc(['Doc one'], 'one.docx');
    doc2 = await createDoc(['Doc two'], 'two.docx');
    mgr = createTestSessionManager();

    [r1, r2] = await Promise.all([
      readFile(mgr, { file_path: doc1 }),
      readFile(mgr, { file_path: doc2 }),
    ]);

    expect(r1.success).toBe(true);
    expect(r2.success).toBe(true);
    expect(r1.resolved_file_path).not.toBe(r2.resolved_file_path);
  });

  test('cross-manager isolation prevents shared pending sessions', async () => {
    let docPath: string;
    let mgr1: ReturnType<typeof createTestSessionManager>;
    let mgr2: ReturnType<typeof createTestSessionManager>;
    let r1: Awaited<ReturnType<typeof readFile>>;
    let r2: Awaited<ReturnType<typeof readFile>>;

    docPath = await createDoc(['Isolation test']);
    mgr1 = createTestSessionManager();
    mgr2 = createTestSessionManager();

    [r1, r2] = await Promise.all([
      readFile(mgr1, { file_path: docPath }),
      readFile(mgr2, { file_path: docPath }),
    ]);

    expect(r1.success).toBe(true);
    expect(r2.success).toBe(true);
    // Both managers resolve the same canonical path but maintain separate sessions
    expect(r1.resolved_file_path).toBeTruthy();
    expect(r2.resolved_file_path).toBeTruthy();
  });
});

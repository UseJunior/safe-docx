import { describe, expect, test } from 'vitest';
import { openDocument } from './open_document.js';
import {
  assertSuccess,
  assertFailure,
  registerCleanup,
  createTestSessionManager,
  createTrackedTempDir,
} from '../testing/session-test-utils.js';
import { makeMinimalDocx } from '../testing/docx_test_utils.js';
import fs from 'node:fs/promises';
import path from 'node:path';


describe('open_document', () => {
  registerCleanup();

  test('opens a valid .docx file successfully', async () => {
    let mgr: ReturnType<typeof createTestSessionManager>;
    let filePath: string;
    let result: Awaited<ReturnType<typeof openDocument>>;

    {
      mgr = createTestSessionManager();
      const tmpDir = await createTrackedTempDir('open-test-');
      const buf = await makeMinimalDocx(['Hello World']);
      filePath = path.join(tmpDir, 'test.docx');
      await fs.writeFile(filePath, new Uint8Array(buf));
    }
    result = await openDocument(mgr, { file_path: filePath });
    assertSuccess(result, 'open_document');
    expect(result.file_path).toBeTruthy();
    expect((result.document as Record<string, unknown>).filename).toBe('test.docx');
    expect((result.document as Record<string, unknown>).paragraphs).toBeGreaterThan(0);
  });

  test('returns file_path and expiration info', async () => {
    let mgr: ReturnType<typeof createTestSessionManager>;
    let filePath: string;
    let result: Awaited<ReturnType<typeof openDocument>>;

    {
      mgr = createTestSessionManager();
      const tmpDir = await createTrackedTempDir('open-test-');
      const buf = await makeMinimalDocx(['Test content']);
      filePath = path.join(tmpDir, 'doc.docx');
      await fs.writeFile(filePath, new Uint8Array(buf));
    }
    result = await openDocument(mgr, { file_path: filePath });
    assertSuccess(result, 'open_document');
    expect(result.file_path).toBeTruthy();
    expect(result.expires_at).toBeTruthy();
  });

  test('rejects non-.docx file with INVALID_FILE_TYPE', async () => {
    let mgr: ReturnType<typeof createTestSessionManager>;
    let filePath: string;
    let result: Awaited<ReturnType<typeof openDocument>>;

    {
      mgr = createTestSessionManager();
      const tmpDir = await createTrackedTempDir('open-test-');
      filePath = path.join(tmpDir, 'test.txt');
      await fs.writeFile(filePath, 'not a docx');
    }
    result = await openDocument(mgr, { file_path: filePath });
    assertFailure(result, 'INVALID_FILE_TYPE', 'non-docx file');
  });

  test('rejects .dotx template files with explicit conversion guidance', async () => {
    let mgr: ReturnType<typeof createTestSessionManager>;
    let filePath: string;
    let result: Awaited<ReturnType<typeof openDocument>>;

    {
      mgr = createTestSessionManager();
      const tmpDir = await createTrackedTempDir('open-test-');
      filePath = path.join(tmpDir, 'template.dotx');
      await fs.writeFile(filePath, 'not a docx template');
    }
    result = await openDocument(mgr, { file_path: filePath });
    assertFailure(result, 'INVALID_FILE_TYPE', '.dotx template file');
    {
      expect(result.success).toBe(false);
      if (result.success) throw new Error('expected .dotx template file to fail');
      expect(result.error.hint).toContain('Convert the .dotx template to .docx before opening it.');
    }
  });

  test('rejects non-existent path with FILE_NOT_FOUND', async () => {
    let mgr: ReturnType<typeof createTestSessionManager>;
    let filePath: string;
    let result: Awaited<ReturnType<typeof openDocument>>;

    {
      mgr = createTestSessionManager();
      const tmpDir = await createTrackedTempDir('open-test-');
      filePath = path.join(tmpDir, 'nonexistent.docx');
    }
    result = await openDocument(mgr, { file_path: filePath });
    assertFailure(result, 'FILE_NOT_FOUND', 'missing file');
  });

  test('reuses session for same file opened twice', async () => {
    let mgr: ReturnType<typeof createTestSessionManager>;
    let filePath: string;
    let r1: Awaited<ReturnType<typeof openDocument>>;
    let r2: Awaited<ReturnType<typeof openDocument>>;

    {
      mgr = createTestSessionManager();
      const tmpDir = await createTrackedTempDir('open-test-');
      const buf = await makeMinimalDocx(['Hello']);
      filePath = path.join(tmpDir, 'shared.docx');
      await fs.writeFile(filePath, new Uint8Array(buf));
    }
    r1 = await openDocument(mgr, { file_path: filePath });
    r2 = await openDocument(mgr, { file_path: filePath });
    assertSuccess(r1, 'first open');
    assertSuccess(r2, 'second open');
    expect(r1.file_path).toBe(r2.file_path);
  });

  test('includes normalization stats when normalization is not skipped', async () => {
    let mgr: ReturnType<typeof createTestSessionManager>;
    let filePath: string;
    let result: Awaited<ReturnType<typeof openDocument>>;

    {
      mgr = createTestSessionManager();
      const tmpDir = await createTrackedTempDir('open-test-');
      const buf = await makeMinimalDocx(['Hello World']);
      filePath = path.join(tmpDir, 'test.docx');
      await fs.writeFile(filePath, new Uint8Array(buf));
    }
    result = await openDocument(mgr, { file_path: filePath });
    {
      assertSuccess(result, 'open_document');
      const norm = result.normalization as Record<string, unknown>;
      expect(norm.normalization_skipped).toBe(false);
      expect(typeof norm.runs_merged).toBe('number');
    }
  });

  test('skips normalization when skip_normalization is true', async () => {
    let mgr: ReturnType<typeof createTestSessionManager>;
    let filePath: string;
    let result: Awaited<ReturnType<typeof openDocument>>;

    {
      mgr = createTestSessionManager();
      const tmpDir = await createTrackedTempDir('open-test-');
      const buf = await makeMinimalDocx(['Hello World']);
      filePath = path.join(tmpDir, 'test.docx');
      await fs.writeFile(filePath, new Uint8Array(buf));
    }
    result = await openDocument(mgr, { file_path: filePath, skip_normalization: true });
    {
      assertSuccess(result, 'open_document');
      const norm = result.normalization as Record<string, unknown>;
      expect(norm.normalization_skipped).toBe(true);
    }
  });

  test('includes tools schema in response', async () => {
    let mgr: ReturnType<typeof createTestSessionManager>;
    let filePath: string;
    let result: Awaited<ReturnType<typeof openDocument>>;

    {
      mgr = createTestSessionManager();
      const tmpDir = await createTrackedTempDir('open-test-');
      const buf = await makeMinimalDocx(['Hello']);
      filePath = path.join(tmpDir, 'test.docx');
      await fs.writeFile(filePath, new Uint8Array(buf));
    }
    result = await openDocument(mgr, { file_path: filePath });
    {
      assertSuccess(result, 'open_document');
      const tools = result.tools as Array<{ name: string }>;
      expect(tools.length).toBeGreaterThan(0);
      expect(tools.some((t) => t.name === 'read_file')).toBe(true);
    }
  });

  test('rejects directory path with FILE_NOT_FOUND', async () => {
    let mgr: ReturnType<typeof createTestSessionManager>;
    let tmpDir: string;
    let result: Awaited<ReturnType<typeof openDocument>>;

    mgr = createTestSessionManager();
    tmpDir = await createTrackedTempDir('open-test-');
    result = await openDocument(mgr, { file_path: tmpDir });
    assertFailure(result, 'FILE_NOT_FOUND', 'directory path');
  });
});

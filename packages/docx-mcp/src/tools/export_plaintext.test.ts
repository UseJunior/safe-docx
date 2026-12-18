import { describe, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { assertFailure, assertSuccess, openSession, registerCleanup } from '../testing/session-test-utils.js';
import { exportDocument } from './export.js';

// A separate test file (not export.test.ts) on purpose: the spec-coverage validator maps one
// TEST_FEATURE per file, so the new feature's scenarios must live in their own file.

function txtPathFor(inputPath: string): string {
  const parsed = path.parse(inputPath);
  return path.join(parsed.dir, `${parsed.name}.txt`);
}

describe('OpenSpec traceability: add-text-export (export tool)', () => {
  registerCleanup();

  test(
    'plaintext export writes a .txt file and returns its content',
    async () => {
      const opened = await openSession(['Hello world.']);
      const result = await exportDocument(opened.mgr, { file_path: opened.inputPath, format: 'plaintext' });
      {
        assertSuccess(result, 'export');
        expect(result.format).toBe('plaintext');
        expect(typeof result.content).toBe('string');
        expect(result.bytes_written).toBeGreaterThan(0);
        const onDisk = await fs.readFile(String(result.output_path), 'utf8');
        expect(onDisk).toBe(result.content);
        expect(onDisk).toContain('Hello world.');
      }
    },
  );

  test(
    'plaintext export does not return a markdown field',
    async () => {
      const opened = await openSession(['Body text.']);
      const result = await exportDocument(opened.mgr, { file_path: opened.inputPath, format: 'plaintext' });
      assertSuccess(result, 'export');
      expect(result.content).toBeTruthy();
      expect(result.markdown).toBeUndefined();
    },
  );

  test(
    'plaintext default output path swaps the extension for .txt',
    async () => {
      const opened = await openSession(['Body text.']);
      const result = await exportDocument(opened.mgr, { file_path: opened.inputPath, format: 'plaintext' });
      {
        assertSuccess(result, 'export');
        const expected = txtPathFor(opened.inputPath);
        const exists = await fs.access(expected).then(() => true).catch(() => false);
        expect(exists).toBe(true);
        expect(path.resolve(String(result.output_path))).toBe(path.resolve(expected));
      }
    },
  );

  test(
    'plaintext export strips inline formatting',
    async () => {
      const opened = await openSession(['Plain body paragraph.']);
      const result = await exportDocument(opened.mgr, { file_path: opened.inputPath, format: 'plaintext' });
      assertSuccess(result, 'export');
      expect(String(result.content)).not.toMatch(/<[^>]+>/);
      expect(String(result.content)).toContain('Plain body paragraph.');
    },
  );

  test(
    'plaintext overwrite is blocked by default',
    async () => {
      const opened = await openSession(['Body text.']);
      const target = path.join(opened.tmpDir, 'taken.txt');
      await fs.writeFile(target, 'PRE-EXISTING');
      const result = await exportDocument(opened.mgr, {
        file_path: opened.inputPath,
        format: 'plaintext',
        output_path: target,
      });
      assertFailure(result, 'OVERWRITE_BLOCKED', 'export');
      expect(await fs.readFile(target, 'utf8')).toBe('PRE-EXISTING');
    },
  );
});

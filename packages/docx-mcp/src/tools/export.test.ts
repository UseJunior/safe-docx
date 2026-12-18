import { describe, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { assertFailure, assertSuccess, openSession, registerCleanup } from '../testing/session-test-utils.js';
import { exportDocument } from './export.js';

function mdPathFor(inputPath: string): string {
  const parsed = path.parse(inputPath);
  return path.join(parsed.dir, `${parsed.name}.md`);
}

describe('OpenSpec traceability: add-markdown-export (export tool)', () => {
  registerCleanup();

  test(
    'markdown export writes a file and returns its path and content',
    async () => {
      const opened = await openSession(['Hello world.']);
      const result = await exportDocument(opened.mgr, { file_path: opened.inputPath });
      {
        assertSuccess(result, 'export');
        expect(result.format).toBe('markdown');
        expect(typeof result.markdown).toBe('string');
        expect(result.bytes_written).toBeGreaterThan(0);
        const onDisk = await fs.readFile(String(result.output_path), 'utf8');
        expect(onDisk).toBe(result.markdown);
        expect(onDisk).toContain('Hello world.');
      }
    },
  );

  test(
    'default output path derives from the source path',
    async () => {
      const opened = await openSession(['Body text.']);
      const result = await exportDocument(opened.mgr, { file_path: opened.inputPath });
      {
        assertSuccess(result, 'export');
        const expected = mdPathFor(opened.inputPath);
        const exists = await fs.access(expected).then(() => true).catch(() => false);
        expect(exists).toBe(true);
        expect(path.resolve(String(result.output_path))).toBe(path.resolve(expected));
      }
    },
  );

  test(
    'explicit output_path is honored',
    async () => {
      const opened = await openSession(['Body text.']);
      const target = path.join(opened.tmpDir, 'custom-name.md');
      const result = await exportDocument(opened.mgr, { file_path: opened.inputPath, output_path: target });
      {
        assertSuccess(result, 'export');
        const exists = await fs.access(target).then(() => true).catch(() => false);
        expect(exists).toBe(true);
        expect(path.resolve(String(result.output_path))).toBe(path.resolve(target));
      }
    },
  );

  test(
    'overwrite of an existing output file is blocked by default',
    async () => {
      const opened = await openSession(['Body text.']);
      const target = path.join(opened.tmpDir, 'taken.md');
      await fs.writeFile(target, 'PRE-EXISTING');
      const result = await exportDocument(opened.mgr, { file_path: opened.inputPath, output_path: target });
      assertFailure(result, 'OVERWRITE_BLOCKED', 'export');
      expect(await fs.readFile(target, 'utf8')).toBe('PRE-EXISTING');
    },
  );

  test(
    'allow_overwrite permits replacing an existing output file',
    async () => {
      const opened = await openSession(['Fresh body.']);
      const target = path.join(opened.tmpDir, 'taken.md');
      await fs.writeFile(target, 'PRE-EXISTING');
      const result = await exportDocument(opened.mgr, {
        file_path: opened.inputPath,
        output_path: target,
        allow_overwrite: true,
      });
      {
        assertSuccess(result, 'export');
        const onDisk = await fs.readFile(target, 'utf8');
        expect(onDisk).not.toBe('PRE-EXISTING');
        expect(onDisk).toContain('Fresh body.');
      }
    },
  );

  test(
    'unknown export format is rejected',
    async () => {
      const opened = await openSession(['Body text.']);
      const result = await exportDocument(opened.mgr, {
        file_path: opened.inputPath,
        format: 'pdf',
      });
      assertFailure(result, 'INVALID_FORMAT', 'export');
    },
  );

  test(
    'include_markdown false omits the rendered content',
    async () => {
      const opened = await openSession(['Body text.']);
      const result = await exportDocument(opened.mgr, {
        file_path: opened.inputPath,
        include_markdown: false,
      });
      assertSuccess(result, 'export');
      expect(result.output_path).toBeTruthy();
      expect(result.bytes_written).toBeGreaterThan(0);
      expect(result.markdown).toBeUndefined();
    },
  );

  test(
    'export resolves a session from file_path',
    async () => {
      const opened = await openSession(['Resolvable.']);
      // Call with file_path only (no session_id); resolution should still find the session.
      const result = await exportDocument(opened.mgr, { file_path: opened.inputPath });
      assertSuccess(result, 'export');
      expect(String(result.markdown)).toContain('Resolvable.');
    },
  );

  test(
    'export rejects a Google Docs source',
    async () => {
      const opened = await openSession(['Body text.']);
      const result = await exportDocument(opened.mgr, { google_doc_id: 'some-google-doc-id' });
      assertFailure(result, 'UNSUPPORTED_FOR_PROVIDER', 'export');
    },
  );

  // Bonus (security regression, no spec scenario): the source-clobber guard must canonicalize
  // both paths so a symlink output (`link.md` -> the source .docx) cannot slip past a purely
  // lexical comparison and destroy the source document through the link.
  test(
    'a symlink output_path pointing back at the source is refused',
    async () => {
      const opened = await openSession(['Original document body.']);
      const sourceBefore = await fs.readFile(opened.inputPath);
      const linkPath = path.join(opened.tmpDir, 'link.md');
      await fs.symlink(opened.inputPath, linkPath);
      const result = await exportDocument(opened.mgr, {
        file_path: opened.inputPath,
        output_path: linkPath,
        allow_overwrite: true,
      });
      assertFailure(result, 'OVERWRITE_BLOCKED', 'export');
      expect(Buffer.compare(await fs.readFile(opened.inputPath), sourceBefore)).toBe(0);
    },
  );
});

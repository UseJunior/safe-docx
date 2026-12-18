import { describe, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';

import { openDocument } from './open_document.js';
import { readFile } from './read_file.js';
import { getFileStatus } from './get_file_status.js';
import { extractParaIdsFromToon, makeDocxWithDocumentXml } from '../testing/docx_test_utils.js';
import {
  assertSuccess,
  registerCleanup,
  createTestSessionManager,
  createTrackedTempDir,
} from '../testing/session-test-utils.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

type NormalizationSummary = {
  runs_merged?: number;
  redlines_simplified?: number;
  normalization_skipped?: boolean;
};

type ReusedSessionContext = {
  edit_revision?: number;
  edit_count?: number;
  created_at?: string;
  last_used_at?: string;
};

type SessionResolutionMetadata = {
  session_resolution?: string;
  resolved_file_path?: string;
  reused_existing_session?: boolean;
  warning?: string;
  reused_session_context?: ReusedSessionContext;
  normalization?: NormalizationSummary;
};

function sessionMetadata(value: unknown): SessionResolutionMetadata {
  return value as SessionResolutionMetadata;
}

function normalizationSummary(value: unknown): NormalizationSummary {
  return sessionMetadata(value).normalization ?? {};
}

/** XML with two mergeable same-format runs in a paragraph. */
const MERGEABLE_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<w:document xmlns:w="${W_NS}">` +
  `<w:body>` +
  `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Hello </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>World</w:t></w:r></w:p>` +
  `<w:p><w:r><w:t>Second paragraph</w:t></w:r></w:p>` +
  `</w:body></w:document>`;

async function writeTestDocx(tmpDir: string, xml: string, filename = 'input.docx'): Promise<string> {
  const inputPath = path.join(tmpDir, filename);
  const buf = await makeDocxWithDocumentXml(xml);
  await fs.writeFile(inputPath, new Uint8Array(buf));
  return inputPath;
}

describe('Traceability: Auto-Normalization on Open', () => {
      registerCleanup();

  // ── ADDED: Automatic Document Normalization ─────────────────────────

  test('Scenario: document is normalized on open by default', async () => {
    const mgr = createTestSessionManager();
    const tmpDir = await createTrackedTempDir('normalize-default-');
    const inputPath = await writeTestDocx(tmpDir, MERGEABLE_XML);

    const opened = await (async () => {
      const r = await openDocument(mgr, { file_path: inputPath });
      assertSuccess(r, 'open_document');
            return r;
    })();

    {
      const norm = normalizationSummary(opened);
      expect(norm.runs_merged).toBeGreaterThanOrEqual(1);
      expect(norm.normalization_skipped).toBe(false);
    }
  });

  test('Scenario: skip_normalization bypasses preprocessing', async () => {
    const mgr = createTestSessionManager();
    const tmpDir = await createTrackedTempDir('normalize-skip-');
    const inputPath = await writeTestDocx(tmpDir, MERGEABLE_XML);

    const opened = await (async () => {
      const r = await openDocument(mgr, { file_path: inputPath, skip_normalization: true });
      assertSuccess(r, 'open_document');
            return r;
    })();

    {
      const norm = normalizationSummary(opened);
      expect(norm.normalization_skipped).toBe(true);
    }
  });

  test('Scenario: normalization stats in session metadata', async () => {
    const mgr = createTestSessionManager();
    const tmpDir = await createTrackedTempDir('normalize-stats-');
    const inputPath = await writeTestDocx(tmpDir, MERGEABLE_XML);

    const opened = await (async () => {
      const r = await openDocument(mgr, { file_path: inputPath });
      assertSuccess(r, 'open_document');
      return r;
    })();

    const status = await (async () => {
      const r = await getFileStatus(mgr, { file_path: inputPath });
      assertSuccess(r, 'get_file_status');
            return r;
    })();

    {
      const norm = normalizationSummary(status);
      expect(norm).toBeTruthy();
      expect(typeof norm.runs_merged).toBe('number');
      expect(typeof norm.redlines_simplified).toBe('number');
      expect(typeof norm.normalization_skipped).toBe('boolean');
      expect(norm.normalization_skipped).toBe(false);
    }
  });

  test('Scenario: _bk_* IDs stable across normalization', async () => {
    const xml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:document xmlns:w="${W_NS}">` +
      `<w:body>` +
      `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Hello </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>World</w:t></w:r></w:p>` +
      `<w:p><w:r><w:t>Second paragraph</w:t></w:r></w:p>` +
      `<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Third </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>italic</w:t></w:r></w:p>` +
      `</w:body></w:document>`;

    const normalizedIds = await (async () => {
      const mgr1 = createTestSessionManager();
      const tmpDir1 = await createTrackedTempDir('normalize-ids-on-');
      const inputPath1 = await writeTestDocx(tmpDir1, xml);
      const opened1 = await openDocument(mgr1, { file_path: inputPath1 });
      assertSuccess(opened1, 'open with normalization');
      const read1 = await readFile(mgr1, { file_path: inputPath1 });
      assertSuccess(read1, 'read with normalization');
      return extractParaIdsFromToon(String(read1.content));
    })();

    const skippedIds = await (async () => {
      const mgr2 = createTestSessionManager();
      const tmpDir2 = await createTrackedTempDir('normalize-ids-off-');
      const inputPath2 = await writeTestDocx(tmpDir2, xml);
      const opened2 = await openDocument(mgr2, { file_path: inputPath2, skip_normalization: true });
      assertSuccess(opened2, 'open without normalization');
      const read2 = await readFile(mgr2, { file_path: inputPath2 });
      assertSuccess(read2, 'read without normalization');
      return extractParaIdsFromToon(String(read2.content));
    })();

    expect(normalizedIds.length).toBe(3);
expect(skippedIds.length).toBe(3);
expect(normalizedIds).toEqual(skippedIds);
  });

  // ── MODIFIED: Tool Session Entry ────────────────────────────────────

  test('Scenario: document tools accept file-first entry without pre-open', async () => {
    const mgr = createTestSessionManager();
    const tmpDir = await createTrackedTempDir('normalize-filefirst-');
    const inputPath = await writeTestDocx(tmpDir, MERGEABLE_XML);

    const result = await (async () => {
      const r = await readFile(mgr, { file_path: inputPath });
      assertSuccess(r, 'readFile file-first');
            return r;
    })();

    {
      const meta = sessionMetadata(result);
      expect(meta.session_resolution).toBe('opened');
      expect(meta.resolved_file_path).toBeTruthy();
    }
  });

  test('Scenario: reuse policy selects most-recently-used session', async () => {
    const mgr = createTestSessionManager();
    const tmpDir = await createTrackedTempDir('normalize-reuse-');
    const inputPath = await writeTestDocx(tmpDir, MERGEABLE_XML);

    const first = await (async () => {
      const r = await readFile(mgr, { file_path: inputPath });
      assertSuccess(r, 'first read');
      return r;
    })();

    const second = await (async () => {
      const r = await readFile(mgr, { file_path: inputPath });
      assertSuccess(r, 'second read');
            return r;
    })();

    {
      const firstMeta = sessionMetadata(first);
      const secondMeta = sessionMetadata(second);
      expect(secondMeta.resolved_file_path).toBe(firstMeta.resolved_file_path);
      expect(secondMeta.session_resolution).toBe('reused');
    }
  });

  test('Scenario: existing session reuse is non-blocking and warns via metadata', async () => {
    const mgr = createTestSessionManager();
    const tmpDir = await createTrackedTempDir('normalize-warn-');
    const inputPath = await writeTestDocx(tmpDir, MERGEABLE_XML);

    {
      const r = await readFile(mgr, { file_path: inputPath });
      assertSuccess(r, 'initial open');
    }

    const reused = await (async () => {
      const r = await readFile(mgr, { file_path: inputPath });
      assertSuccess(r, 'reuse read');
            return r;
    })();

    {
      const meta = sessionMetadata(reused);
      expect(meta.session_resolution).toBe('reused');
    }

    {
      const ctx = sessionMetadata(reused).reused_session_context;
      expect(ctx).toBeTruthy();
      if (!ctx) throw new Error('expected reused_session_context');
      expect(typeof ctx.edit_revision).toBe('number');
      expect(typeof ctx.edit_count).toBe('number');
      expect(ctx.created_at).toBeTruthy();
      expect(ctx.last_used_at).toBeTruthy();
    }
  });

  test('Scenario: missing file_path is rejected', async () => {
    const mgr = createTestSessionManager();
    const result = await readFile(mgr, {} as any);
    expect(result.success).toBe(false);
    expect((result as any).error?.code).toBe('MISSING_FILE_PATH');
  });

  test('Scenario: new session creation includes normalization', async () => {
    const mgr = createTestSessionManager();
    const tmpDir = await createTrackedTempDir('normalize-newsession-');
    const inputPath = await writeTestDocx(tmpDir, MERGEABLE_XML);

    const read = await (async () => {
      const r = await readFile(mgr, { file_path: inputPath });
      assertSuccess(r, 'readFile file-first');
      return r;
    })();

    const status = await (async () => {
      const resolvedFilePath = sessionMetadata(read).resolved_file_path;
      expect(resolvedFilePath).toBeTruthy();
      const r = await getFileStatus(mgr, { file_path: resolvedFilePath as string });
      assertSuccess(r, 'get_file_status');
            return r;
    })();

    {
      const norm = normalizationSummary(status);
      expect(norm).toBeTruthy();
      expect(norm.normalization_skipped).toBe(false);
      expect(norm.runs_merged).toBeGreaterThanOrEqual(1);
      expect(typeof norm.redlines_simplified).toBe('number');
    }
  });
});

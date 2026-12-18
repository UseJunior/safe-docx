import { describe, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';

import { getDocumentOutline } from './get_document_outline.js';
import { makeDocxWithDocumentXml } from '../testing/docx_test_utils.js';
import {
  assertSuccess,
  registerCleanup,
  createTestSessionManager,
  createTrackedTempDir,
} from '../testing/session-test-utils.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

type OutlineEntry = {
  paragraph_id: string;
  text: string;
  level: number | null;
  source: string;
};

function outlineEntries(value: unknown): OutlineEntry[] {
  return ((value as { outline?: OutlineEntry[] }).outline ?? []);
}

/** A long lowercase body sentence that triggers no heuristic heading detection. */
const BODY_PROSE =
  'This agreement sets forth the terms and conditions governing the relationship between the parties hereto.';

/** Document with two Word HeadingN-styled paragraphs and one body paragraph. */
const STYLED_HEADINGS_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<w:document xmlns:w="${W_NS}">` +
  `<w:body>` +
  `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Introduction</w:t></w:r></w:p>` +
  `<w:p><w:r><w:t>${BODY_PROSE}</w:t></w:r></w:p>` +
  `<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Scope of Services</w:t></w:r></w:p>` +
  `</w:body></w:document>`;

/** Document whose only heading is heuristic (a short bare title, no Word style). */
const HEURISTIC_HEADING_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<w:document xmlns:w="${W_NS}">` +
  `<w:body>` +
  `<w:p><w:r><w:t>Indemnification</w:t></w:r></w:p>` +
  `<w:p><w:r><w:t>${BODY_PROSE}</w:t></w:r></w:p>` +
  `</w:body></w:document>`;

async function writeTestDocx(tmpDir: string, xml: string, filename = 'input.docx'): Promise<string> {
  const inputPath = path.join(tmpDir, filename);
  const buf = await makeDocxWithDocumentXml(xml);
  await fs.writeFile(inputPath, new Uint8Array(buf));
  return inputPath;
}

describe('Traceability: Document Outline Tool', () => {
      registerCleanup();

  // ── ADDED: Document Outline Tool ────────────────────────────────────

  test('Scenario: word-style headings are projected with level and paragraph id', async () => {
    const mgr = createTestSessionManager();
    const tmpDir = await createTrackedTempDir('outline-styled-');
    let inputPath = '';
    inputPath = await writeTestDocx(tmpDir, STYLED_HEADINGS_XML);

    const result = await (async () => {
      const r = await getDocumentOutline(mgr, { file_path: inputPath });
      assertSuccess(r, 'get_document_outline');
            return r;
    })();

    {
      const outline = outlineEntries(result);
      expect(outline).toHaveLength(2);
      const [first, second] = outline;
      expect(first!.text).toBe('Introduction');
      expect(first!.level).toBe(1);
      expect(first!.source).toBe('word_style');
      expect(first!.paragraph_id.startsWith('_bk_')).toBe(true);
      expect(second!.text).toBe('Scope of Services');
      expect(second!.level).toBe(2);
    }
  });

  test('Scenario: heuristic headings are excluded by default and included on opt-in', async () => {
    const mgr = createTestSessionManager();
    const tmpDir = await createTrackedTempDir('outline-heuristic-');
    let inputPath = '';
    inputPath = await writeTestDocx(tmpDir, HEURISTIC_HEADING_XML);

    const byDefault = await (async () => {
      const r = await getDocumentOutline(mgr, { file_path: inputPath });
      assertSuccess(r, 'get_document_outline');
            return r;
    })();

    const optedIn = await (async () => {
      const r = await getDocumentOutline(mgr, { file_path: inputPath, include_heuristic_headings: true });
      assertSuccess(r, 'get_document_outline');
            return r;
    })();

    {
      expect(outlineEntries(byDefault)).toHaveLength(0);
      const optedInOutline = outlineEntries(optedIn);
      expect(optedInOutline).toHaveLength(1);
      expect(optedInOutline[0]!.text).toBe('Indemnification');
      expect(optedInOutline[0]!.source).not.toBe('word_style');
    }
  });

  test('Scenario: markdown format renders an indented outline', async () => {
    const mgr = createTestSessionManager();
    const tmpDir = await createTrackedTempDir('outline-markdown-');
    let inputPath = '';
    inputPath = await writeTestDocx(tmpDir, STYLED_HEADINGS_XML);

    const result = await (async () => {
      const r = await getDocumentOutline(mgr, { file_path: inputPath, format: 'markdown' });
      assertSuccess(r, 'get_document_outline');
            return r;
    })();

    {
      const content = (result as { content?: string }).content ?? '';
      const lines = content.split('\n');
      // Exact lines: Heading1 renders at depth 1, Heading2 at depth 2, and the
      // body prose paragraph (not a heading) contributes no line.
      expect(lines).toEqual(['# Introduction', '## Scope of Services']);
    }
  });
});

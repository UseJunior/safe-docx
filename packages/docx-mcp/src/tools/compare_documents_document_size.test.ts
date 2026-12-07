/**
 * A document over the comparison's paragraph limit is a typed refusal on both
 * safe-docx compare surfaces, with a remedy each surface can act on (#1725):
 * the MCP tool takes the limit from the operator's
 * SAFE_DOCX_COMPARE_MAX_PARAGRAPHS, the CLI from --max-paragraphs (or the
 * same variable), and neither collapses the refusal into a generic error or
 * a stack trace.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1725
 */

import { afterEach, describe, expect } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { testAllure } from '../testing/allure-test.js';
import { createTestSessionManager, createTrackedTempDir, registerCleanup } from '../testing/session-test-utils.js';
import { compareDocuments_tool } from './compare_documents.js';
import { COMPARE_MAX_PARAGRAPHS_ENV } from './document_size_refusal.js';
import { createProgram } from '../cli/index.js';

// Core's test fixtures are not part of the published build MCP depends on.
const { buildDocxFromBodyXml }: {
  buildDocxFromBodyXml(body: string): Promise<Buffer>;
} = await import(new URL('../../../docx-core/src/testing/ooxml-fixtures.ts', import.meta.url).href);

const test = testAllure.epic('Document Comparison').withLabels({ feature: 'Compare Document Size Limit' });

registerCleanup();

afterEach(() => {
  delete process.env[COMPARE_MAX_PARAGRAPHS_ENV];
});

async function writePair(originalParagraphs: number, revisedParagraphs: number) {
  const dir = await createTrackedTempDir();
  const body = (count: number, word: string) =>
    Array.from({ length: count }, (_, index) => `<w:p><w:r><w:t>${word} ${index}.</w:t></w:r></w:p>`).join('');
  const originalPath = path.join(dir, 'original.docx');
  const revisedPath = path.join(dir, 'revised.docx');
  await fs.writeFile(originalPath, new Uint8Array(await buildDocxFromBodyXml(body(originalParagraphs, 'Original'))));
  await fs.writeFile(revisedPath, new Uint8Array(await buildDocxFromBodyXml(body(revisedParagraphs, 'Revised'))));
  return { dir, originalPath, revisedPath, output: path.join(dir, 'redline.docx') };
}

function runTool(pair: Awaited<ReturnType<typeof writePair>>) {
  return compareDocuments_tool(createTestSessionManager(), {
    original_file_path: pair.originalPath,
    revised_file_path: pair.revisedPath,
    save_to_local_path: pair.output,
  });
}

describe('compare_documents tool: document size limit', () => {
  test('refuses past the default limit with DOCUMENT_TOO_LARGE, both counts and a server remedy', async () => {
    const dir = await createTrackedTempDir();
    const originalPath = path.join(dir, 'original.docx');
    const revisedPath = path.join(dir, 'revised.docx');
    await fs.writeFile(originalPath, new Uint8Array(await buildDocxFromBodyXml('<w:p/>'.repeat(5_001))));
    await fs.writeFile(revisedPath, new Uint8Array(await buildDocxFromBodyXml('<w:p><w:r><w:t>One.</w:t></w:r></w:p>')));
    const result = await runTool({ dir, originalPath, revisedPath, output: path.join(dir, 'redline.docx') });
    expect(result).toMatchObject({
      success: false,
      error: { code: 'DOCUMENT_TOO_LARGE', hint: expect.stringContaining(`${COMPARE_MAX_PARAGRAPHS_ENV}=<n>`) },
      paragraphs: { original: 5_001, revised: 1 },
      limit: 5_000,
    });
    await expect(fs.access(path.join(dir, 'redline.docx'))).rejects.toThrow();
  }, 60_000);

  test(`takes the limit from ${COMPARE_MAX_PARAGRAPHS_ENV}`, async () => {
    const pair = await writePair(3, 4);
    process.env[COMPARE_MAX_PARAGRAPHS_ENV] = '3';
    expect(await runTool(pair)).toMatchObject({
      success: false,
      error: { code: 'DOCUMENT_TOO_LARGE' },
      paragraphs: { original: 3, revised: 4 },
      limit: 3,
    });
    process.env[COMPARE_MAX_PARAGRAPHS_ENV] = '4';
    expect(await runTool(pair)).toMatchObject({ success: true });
  }, 60_000);

  test(`refuses a malformed ${COMPARE_MAX_PARAGRAPHS_ENV} before comparing`, async () => {
    const pair = await writePair(1, 1);
    for (const bad of ['0', '-3', '2.5', 'lots']) {
      process.env[COMPARE_MAX_PARAGRAPHS_ENV] = bad;
      expect(await runTool(pair), bad).toMatchObject({ success: false, error: { code: 'INVALID_CONFIGURATION' } });
    }
  }, 60_000);
});

describe('safe-docx compare: document size limit', () => {
  function program() {
    const out: string[] = [];
    const errors: string[] = [];
    return {
      out,
      errors,
      run: (argv: string[]) => createProgram({ write: (line) => out.push(line), writeError: (line) => errors.push(line) })
        .parseAsync(['node', 'safe-docx', 'compare', ...argv]),
    };
  }

  test('--max-paragraphs refuses with structured JSON and a flag remedy, and a higher value compares', async () => {
    const pair = await writePair(2, 1);
    const refused = program();
    await expect(refused.run([pair.originalPath, pair.revisedPath, pair.output, '--max-paragraphs', '1']))
      .rejects.toMatchObject({ name: 'CliCommandFailure' });
    expect(JSON.parse(refused.errors.join('\n'))).toMatchObject({
      success: false,
      error: { code: 'DOCUMENT_TOO_LARGE', hint: expect.stringContaining('--max-paragraphs <n>') },
      paragraphs: { original: 2, revised: 1 },
      limit: 1,
    });
    const admitted = program();
    await admitted.run([pair.originalPath, pair.revisedPath, pair.output, '--max-paragraphs', '2']);
    expect(JSON.parse(admitted.out[0]!)).toMatchObject({ output: pair.output });
  }, 60_000);

  test(`defaults to ${COMPARE_MAX_PARAGRAPHS_ENV}, and the flag wins over it`, async () => {
    const pair = await writePair(2, 1);
    process.env[COMPARE_MAX_PARAGRAPHS_ENV] = '1';
    await expect(program().run([pair.originalPath, pair.revisedPath, pair.output]))
      .rejects.toMatchObject({ name: 'CliCommandFailure' });
    await program().run([pair.originalPath, pair.revisedPath, pair.output, '--max-paragraphs', '2']);
  }, 60_000);

  test('a malformed --max-paragraphs or variable is a usage error', async () => {
    const pair = await writePair(1, 1);
    for (const bad of ['0', '1.5', 'many']) {
      await expect(program().run([pair.originalPath, pair.revisedPath, pair.output, '--max-paragraphs', bad]), bad)
        .rejects.toMatchObject({ name: 'CliCommandFailure', message: `--max-paragraphs expects a positive whole number, got ${bad}.` });
    }
    process.env[COMPARE_MAX_PARAGRAPHS_ENV] = 'lots';
    await expect(program().run([pair.originalPath, pair.revisedPath, pair.output]))
      .rejects.toMatchObject({ name: 'CliCommandFailure', message: expect.stringContaining(COMPARE_MAX_PARAGRAPHS_ENV) });
  }, 60_000);
});

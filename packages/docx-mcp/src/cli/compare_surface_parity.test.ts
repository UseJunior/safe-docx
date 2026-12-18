/**
 * One revision-grouping default across compare surfaces (#1494).
 *
 * The library `compareDocuments`, the `docx-comparison` CLI, the
 * `safe-docx compare` CLI and the MCP `compare_documents` tool must give the
 * same redline for the same pair, and both CLIs must expose `--grouping` and
 * `--no-moves`. Date is frozen so the generated `w:date` values match and the
 * outputs can be compared byte for byte.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1494
 */

import { afterEach, beforeEach, describe, expect, vi, test } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { compareDocuments, type CompareOptions } from '@usejunior/docx-compare';
import {
  assertSuccess,
  createTestSessionManager,
  createTrackedTempDir,
  registerCleanup,
} from '../testing/session-test-utils.js';
import { compareDocuments_tool } from '../tools/compare_documents.js';
import { createProgram } from './index.js';

// Core's test fixtures and the docx-comparison CLI module are not part of the
// published builds MCP depends on; load their sources at test runtime.
const { buildDocxFromBodyXml }: {
  buildDocxFromBodyXml(body: string): Promise<Buffer>;
} = await import(new URL('../../../docx-core/src/testing/ooxml-fixtures.ts', import.meta.url).href);
const { runCompareCli }: {
  runCompareCli(argv: string[]): Promise<{ help?: boolean; output?: string }>;
} = await import(new URL('../../../docx-compare/src/cli/compare-two.ts', import.meta.url).href);

const W_NS = OOXML.W_NS;
const FROZEN_NOW = new Date('2026-11-16T00:00:00.000Z');

registerCleanup();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: FROZEN_NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

function paragraph(text: string): string {
  return `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

// A three-word phrase replaced by four words (the issue's synthetic repro).
const PHRASE_ORIGINAL = paragraph('The buyer is Alpha Holdings LLC under this agreement.');
const PHRASE_REVISED = paragraph('The buyer is Gamma Fund Limited Partnership under this agreement.');

const MOVED_A = 'The Seller shall deliver all closing certificates, consents and releases to the Buyer at the Closing.';
const MOVED_B = 'Each party shall bear its own legal, accounting and advisory expenses incurred in connection with this Agreement.';
const MOVED_C = 'This Agreement shall be governed by the laws of the State of Delaware without regard to conflict principles.';
const REORDER_ORIGINAL = [MOVED_A, MOVED_B, MOVED_C].map(paragraph).join('');
const REORDER_REVISED = [MOVED_B, MOVED_C, MOVED_A].map(paragraph).join('');

interface Pair {
  dir: string;
  originalPath: string;
  revisedPath: string;
  original: Buffer;
  revised: Buffer;
}

async function writePair(originalBody: string, revisedBody: string): Promise<Pair> {
  const dir = await createTrackedTempDir();
  const originalPath = path.join(dir, 'original.docx');
  const revisedPath = path.join(dir, 'revised.docx');
  const original = await buildDocxFromBodyXml(originalBody);
  const revised = await buildDocxFromBodyXml(revisedBody);
  await fs.writeFile(originalPath, new Uint8Array(original));
  await fs.writeFile(revisedPath, new Uint8Array(revised));
  return { dir, originalPath, revisedPath, original, revised };
}

async function documentXml(docx: Buffer): Promise<string> {
  return (await DocxArchive.load(docx)).getDocumentXml();
}

async function libraryXml(pair: Pair, options: CompareOptions = {}): Promise<string> {
  return documentXml((await compareDocuments(pair.original, pair.revised, options)).document);
}

async function docxComparisonCliXml(pair: Pair, name: string, flags: string[] = []): Promise<string> {
  const output = path.join(pair.dir, `${name}.docx-comparison.docx`);
  await runCompareCli([pair.originalPath, pair.revisedPath, output, ...flags]);
  return documentXml(await fs.readFile(output));
}

async function safeDocxCliXml(pair: Pair, name: string, flags: string[] = []): Promise<string> {
  const output = path.join(pair.dir, `${name}.safe-docx.docx`);
  await createProgram({ write: () => undefined, writeError: () => undefined })
    .parseAsync(['node', 'safe-docx', 'compare', pair.originalPath, pair.revisedPath, output, ...flags]);
  return documentXml(await fs.readFile(output));
}

async function mcpXml(pair: Pair, name: string): Promise<string> {
  const output = path.join(pair.dir, `${name}.mcp.docx`);
  const result = await compareDocuments_tool(createTestSessionManager(), {
    original_file_path: pair.originalPath,
    revised_file_path: pair.revisedPath,
    save_to_local_path: output,
  });
  assertSuccess(result, 'compare_documents');
  return documentXml(await fs.readFile(output));
}

function revisionWrappers(xml: string): string[] {
  const body = parseXml(xml).getElementsByTagNameNS(W_NS, 'body')[0]!;
  const paragraph = Array.from(body.getElementsByTagNameNS(W_NS, 'p'))[0]!;
  return Array.from(paragraph.childNodes)
    .filter((node): node is Element => node.nodeType === 1)
    .map((node) => node.localName)
    .filter((name) => name === 'ins' || name === 'del');
}

function hasMoveMarkup(xml: string): boolean {
  const doc = parseXml(xml);
  return ['moveFrom', 'moveTo', 'moveFromRangeStart', 'moveToRangeStart']
    .some((name) => doc.getElementsByTagNameNS(W_NS, name).length > 0);
}

describe('compare surfaces share one revision-grouping default', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'library, both CLIs and the MCP tool give byte-identical readable-semantic redlines by default',
    async () => {
      const pair = await writePair(PHRASE_ORIGINAL, PHRASE_REVISED);
      const outputs = await ({
        library: await libraryXml(pair),
        docxComparison: await docxComparisonCliXml(pair, 'default'),
        safeDocx: await safeDocxCliXml(pair, 'default'),
        mcp: await mcpXml(pair, 'default'),
      });

      expect(outputs.docxComparison).toBe(outputs.library);
      expect(outputs.safeDocx).toBe(outputs.library);
      expect(outputs.mcp).toBe(outputs.library);
      expect(outputs.library).toBe(await libraryXml(pair, { revisionGrouping: 'readable-semantic' }));
      expect(revisionWrappers(outputs.library)).toEqual(['del', 'ins']);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'both CLIs honour --grouping token-minimal',
    async () => {
      const pair = await writePair(PHRASE_ORIGINAL, PHRASE_REVISED);
      const outputs = await ({
        expected: await libraryXml(pair, { revisionGrouping: 'token-minimal' }),
        docxComparison: await docxComparisonCliXml(pair, 'minimal', ['--grouping', 'token-minimal']),
        safeDocx: await safeDocxCliXml(pair, 'minimal', ['--grouping', 'token-minimal']),
        readable: await libraryXml(pair),
      });

      expect(outputs.docxComparison).toBe(outputs.expected);
      expect(outputs.safeDocx).toBe(outputs.expected);
      expect(outputs.expected).not.toBe(outputs.readable);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'both CLIs reject an unsupported --grouping value without writing output',
    async () => {
      const pair = await writePair(PHRASE_ORIGINAL, PHRASE_REVISED);
      const output = path.join(pair.dir, 'never.docx');
      await expect(runCompareCli([pair.originalPath, pair.revisedPath, output, '--grouping', 'readable-whitespace']))
        .rejects.toThrow('Expected one of: token-minimal, readable-semantic');
      await expect(createProgram({ write: () => undefined, writeError: () => undefined }).parseAsync([
        'node', 'safe-docx', 'compare', pair.originalPath, pair.revisedPath, output, '--grouping', 'readable-whitespace',
      ])).rejects.toMatchObject({
        name: 'CliCommandFailure',
        message: expect.stringContaining('Invalid value for --grouping: "readable-whitespace"'),
      });
      await expect(fs.access(output)).rejects.toThrow();
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'both CLIs emit no move markup with --no-moves on a reordered pair',
    async () => {
      const pair = await writePair(REORDER_ORIGINAL, REORDER_REVISED);
      const outputs = await ({
        defaultRun: await docxComparisonCliXml(pair, 'moves'),
        docxComparison: await docxComparisonCliXml(pair, 'nomoves', ['--no-moves']),
        safeDocx: await safeDocxCliXml(pair, 'nomoves', ['--no-moves']),
        expected: await libraryXml(pair, { detectMoves: false }),
      });

      expect(hasMoveMarkup(outputs.defaultRun)).toBe(true);
      expect(hasMoveMarkup(outputs.docxComparison)).toBe(false);
      expect(hasMoveMarkup(outputs.safeDocx)).toBe(false);
      expect(outputs.docxComparison).toBe(outputs.expected);
      expect(outputs.safeDocx).toBe(outputs.expected);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test('both CLIs forward --ignore-formatting and --revision-fidelity to the library', async () => {
    const pair = await writePair(
      '<w:p><w:r><w:t>Plain word</w:t></w:r></w:p>',
      '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Plain word</w:t></w:r></w:p>');
    const flags = ['--ignore-formatting', '--revision-fidelity'];
    const outputs = await ({
      expected: await libraryXml(pair, { ignoreFormatting: true, revisionFidelity: true }),
      tracked: await libraryXml(pair),
      docxComparison: await docxComparisonCliXml(pair, 'ignore-formatting', flags),
      safeDocx: await safeDocxCliXml(pair, 'ignore-formatting', flags),
    });
    expect(outputs.docxComparison).toBe(outputs.expected);
    expect(outputs.safeDocx).toBe(outputs.expected);
    expect(outputs.expected).not.toContain('rPrChange');
    expect(outputs.tracked).toContain('rPrChange');
  });
});

/**
 * The `@usejunior/docx-compare/markdoc` subpath (production-hardening plan
 * Step 7, OpenSpec task 4.2): docx-markdoc's attribution comparison, without
 * the deprecated `compareDocumentsAtomizer` or its private options. It must
 * produce exactly what that call produced with `readable-whitespace`
 * grouping, and must be reachable through the package's export map.
 */

import { readFileSync } from 'node:fs';
import { DocxDocument, buildSyntheticDocx } from '@usejunior/docx-core';
import { describe, expect } from 'vitest';
import { compareDocumentsAtomizer } from '../tagged/pipeline.js';
import { compareWithRevisionAttribution, type RevisionAttributionRange } from '../markdoc.js';
import { testAllure } from '../testing/allure-test.js';

const TEST_FEATURE = 'Markdoc Comparison Subpath';
const test = testAllure.epic('Document Comparison').withLabels({ feature: TEST_FEATURE });

async function pair(): Promise<{ original: Buffer; revised: Buffer; ranges: RevisionAttributionRange[] }> {
  const anchored = await DocxDocument.load(await buildSyntheticDocx({
    paragraphs: ['Alpha old term remains bounded.', 'Beta old cadence remains separate.'],
  }));
  anchored.insertParagraphBookmarks('markdoc-subpath');
  const original = (await anchored.toBuffer({ cleanBookmarks: false })).buffer;
  const ids = anchored.buildDocumentView().nodes.map((node) => node.id);
  const edited = await DocxDocument.load(original);
  edited.replaceTextAtRange({ targetParagraphId: ids[0]!, start: 6, end: 9, replaceText: 'new' });
  edited.replaceTextAtRange({ targetParagraphId: ids[1]!, start: 5, end: 8, replaceText: 'new' });
  const revised = (await edited.toBuffer({ cleanBookmarks: false })).buffer;
  const range = (operationId: string, id: string, start: number, end: number): RevisionAttributionRange =>
    ({ operationId, side: 'revised', startParagraphId: id, start, endParagraphId: id, end });
  return { original, revised, ranges: [range('alpha', ids[0]!, 6, 9), range('beta', ids[1]!, 5, 8)] };
}

describe('markdoc comparison subpath', () => {
  test('produces the same redline and attributions as the readable-whitespace atomizer call', async () => {
    const { original, revised, ranges } = await pair();
    const options = { author: 'Subpath', date: new Date('2026-08-17T12:00:00.000Z'), revisionAttributionRanges: ranges };
    const viaSubpath = await compareWithRevisionAttribution(original, revised, options);
    const viaAtomizer = await compareDocumentsAtomizer(original, revised, { ...options, revisionGrouping: 'readable-whitespace' });
    expect(viaSubpath.engine).toBe('tagged-tree');
    expect(viaSubpath.revisionAttributions.map((entry) => entry.operationId)).toEqual(['alpha', 'beta']);
    expect(viaSubpath.revisionAttributions).toEqual(viaAtomizer.revisionAttributions);
    expect(Buffer.from(viaSubpath.document).equals(Buffer.from(viaAtomizer.document))).toBe(true);
  });

  test('a range whose edit emitted no revision is a typed UnsupportedContent refusal', async () => {
    const { original, revised, ranges } = await pair();
    const unchanged: RevisionAttributionRange = { ...ranges[0]!, operationId: 'unchanged', start: 0, end: 5 };
    await expect(compareWithRevisionAttribution(original, revised, {
      date: new Date('2026-08-17T12:00:00.000Z'),
      revisionAttributionRanges: [unchanged],
      errorDetail: 'full',
    })).rejects.toMatchObject({
      code: 'REVISION_ATTRIBUTION_UNAVAILABLE',
      family: 'UnsupportedContent',
      message: 'operation unchanged has no emitted attributed revision',
    });
  });

  test('the package export map names the subpath and its built files', () => {
    const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
      exports: Record<string, unknown>;
    };
    expect(manifest.exports['./markdoc']).toEqual({ types: './dist/markdoc.d.ts', default: './dist/markdoc.js' });
  });
});

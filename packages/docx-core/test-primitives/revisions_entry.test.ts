import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import * as root from '../src/index.js';
import * as revisions from '../src/revisions/entry.js';

/**
 * Runtime names the `@usejunior/docx-core/revisions` entry exports. Adding a
 * name to the entry means adding it here and regenerating API_REPORT.md
 * (`npm run generate:api-report -w @usejunior/docx-core`); type-only names
 * are covered by the API report alone.
 */
const ALLOWED_RUNTIME_NAMES = [
  'NUMBERED_HEADER_FOOTER_RE',
  'REVISION_ANNOTATION_ELEMENT_NAMES',
  'REVISION_ID_ELEMENT_NAMES',
  'REVISION_ID_ELEMENT_NAME_SET',
  'REVISION_RANGE_ELEMENT_NAMES',
  'REVISION_SIDE_PART_PATHS',
  'REVISION_STORY_PART_PATHS',
  'REVISION_WRAPPER_ELEMENT_NAMES',
  'REVISION_WRAPPER_ELEMENT_NAME_SET',
  'RevisionIdAllocator',
  'TRACKED_CHANGE_ELEMENT_NAMES',
  'TRACKED_CHANGE_ELEMENT_NAME_SET',
  'allocateRevisionId',
  'buildPPrChangeElement',
  'buildRPrChangeElement',
  'buildSectPrBaseSnapshot',
  'buildTcPrChangeElement',
  'buildTrPrBaseSnapshot',
  'buildTrPrChangeElement',
  'convertSerializedDeletionContent',
  'createRevisionContainer',
  'createRevisionContext',
  'createRevisionIdState',
  'enumerateRevisionStoryPartPaths',
  'enumerateSelectedHeaderFooterPartPaths',
  'enumerateSelectedRevisionStoryPartPaths',
  'escapeXmlAttr',
  'formatDate',
  'getSidePartRevisionSeedDocs',
  'inferStartingRevisionIdState',
  'isRevisionHeaderFooterPart',
  'prepareElementForDeletion',
  'revisionStoryPartPathsFor',
  'wrapElementWithDel',
  'wrapElementWithIns',
  'wrapSerializedContentWithDel',
  'wrapSerializedContentWithIns',
];

describe('@usejunior/docx-core/revisions entry', () => {
  test('exports exactly the allow-listed runtime names', () => {
    expect(Object.keys(revisions).sort()).toEqual([...ALLOWED_RUNTIME_NAMES].sort());
  });

  test('each name the root entry also exports is the same binding', () => {
    const rootExports = root as Record<string, unknown>;
    for (const [name, value] of Object.entries(revisions)) {
      if (name in rootExports) expect(rootExports[name], name).toBe(value);
    }
  });

  test('package.json maps ./revisions to the built entry module', () => {
    const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, '../package.json'), 'utf8'));
    expect(manifest.exports['./revisions']).toEqual({
      types: './dist/revisions/entry.d.ts',
      default: './dist/revisions/entry.js',
    });
  });
});

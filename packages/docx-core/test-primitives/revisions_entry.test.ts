import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import * as revisions from '@usejunior/docx-core/revisions';
import * as root from '../src/index.js';

/**
 * Rule for the `@usejunior/docx-core/revisions` entry: revision names are exported from
 * this entry only. The root exports two of its runtime names, because an outside caller
 * imports them from there (#1912).
 *
 * SHARED_WITH_ROOT lists entry names the root also exports; each must be the
 * same binding. ENTRY_ONLY lists names that must not be exported from the
 * root. Together they must equal the entry's runtime names. Adding a name to
 * the entry means adding it to ENTRY_ONLY and regenerating API_REPORT.md
 * (`npm run generate:api-report -w @usejunior/docx-core`); type-only names are
 * covered by the API report alone.
 *
 * The entry is imported by its package subpath so the test also exercises the
 * subpath alias in vitest.config.ts.
 */
const SHARED_WITH_ROOT = ['createRevisionContext', 'inferStartingRevisionIdState'];

const ENTRY_ONLY: string[] = [
  'REVISION_ANNOTATION_ELEMENT_NAMES',
  'REVISION_ID_ELEMENT_NAMES',
  'REVISION_ID_ELEMENT_NAME_SET',
  'REVISION_RANGE_ELEMENT_NAMES',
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
  'canonicalRevisionId',
  'convertSerializedDeletionContent',
  'createCustomXmlRangeStart',
  'createMoveRangeStart',
  'createPropertyChangeRecord',
  'createRevisionContainer',
  'createRevisionIdState',
  'createRevisionRangeEnd',
  'createTableGridChangeRecord',
  'enumerateSelectedHeaderFooterPartPaths',
  'enumerateSelectedRevisionStoryPartPaths',
  'formatDate',
  'getSidePartRevisionSeedDocs',
  'prepareElementForDeletion',
  'reserveRevisionId',
  'reserveRevisionIds',
  'revisionStoryPartPathsFor',
  'wrapElementWithDel',
  'wrapElementWithIns',
  'wrapSerializedContentWithDel',
  'wrapSerializedContentWithIns',
];

describe('@usejunior/docx-core/revisions entry', () => {
  test('exports exactly the listed runtime names', () => {
    expect(Object.keys(revisions).sort()).toEqual([...SHARED_WITH_ROOT, ...ENTRY_ONLY].sort());
  });

  test('each shared name is the same binding as the root export', () => {
    const rootExports = root as Record<string, unknown>;
    const entryExports = revisions as Record<string, unknown>;
    for (const name of SHARED_WITH_ROOT) {
      expect(Object.hasOwn(rootExports, name), name).toBe(true);
      expect(entryExports[name], name).toBe(rootExports[name]);
    }
  });

  test('entry-only names are not exported from the root', () => {
    for (const name of ENTRY_ONLY) expect(Object.hasOwn(root, name), name).toBe(false);
  });

  test('package.json maps ./revisions to the built entry module', () => {
    const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, '../package.json'), 'utf8'));
    expect(manifest.exports['./revisions']).toEqual({
      types: './dist/revisions/entry.d.ts',
      default: './dist/revisions/entry.js',
    });
  });
});

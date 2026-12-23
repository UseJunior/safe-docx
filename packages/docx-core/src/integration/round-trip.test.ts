/**
 * Round-Trip Tests for Document Comparison
 *
 * These tests verify that the comparison algorithm produces correct results:
 *
 * 1. Accept all changes → should match revised document
 * 2. Reject all changes → should match original document
 *
 * This is the gold standard for comparison correctness.
 */

import { describe, expect, beforeAll, test } from 'vitest';

import { readFile } from 'fs/promises';
import { join, dirname } from 'path';
import { DocxArchive } from '../shared/docx/DocxArchive.js';
// Use AST-based implementation for better reliability with nested structures
import { compareDocuments, acceptAllChanges, rejectAllChanges } from '@usejunior/docx-compare';
import { extractRoundTripComparisonText, compareTexts } from '@usejunior/docx-compare/testing';
import {
  FIXTURE_STABLE_DATE,
  writeIntegrationArtifact,
} from './output-artifacts.js';

// Path to test documents
const projectRoot = join(dirname(import.meta.url.replace('file://', '')), '../../../..');
const ORIGINAL_DOC = join(
  projectRoot,
  'tests/test_documents/redline/ILPA-Model-Limited-Partnership-Agreement-WOF_v2.docx'
);
const REVISED_DOC = join(
  projectRoot,
  'tests/test_documents/redline/ILPA-Model-Limited-Parnership-Agreement-Deal-By-Deal_v1.docx'
);

describe('Round-Trip Tests - Large Documents (ILPA)', () => {
  let original: Buffer;
  let revised: Buffer;
  let resultXml: string;

  // V8 coverage and bookmark-collision repair can push this comparison past 180s.
  beforeAll(async () => {
    [original, revised] = await Promise.all([readFile(ORIGINAL_DOC), readFile(REVISED_DOC)]);
    const result = await compareDocuments(original, revised, { date: FIXTURE_STABLE_DATE });
    resultXml = await (await DocxArchive.load(result.document)).getDocumentXml();
  }, 300_000);

  async function checkProjection(
    expected: Buffer,
    expectedName: string,
    projectedXml: string,
    projectionName: string,
  ) {
    const archive = await DocxArchive.load(expected);
    const expectedText = extractRoundTripComparisonText(await archive.getDocumentXml());
    const actualText = extractRoundTripComparisonText(projectedXml);
    await writeIntegrationArtifact(`${projectionName}_text.txt`, actualText);
    await writeIntegrationArtifact(`${expectedName}_text.txt`, expectedText);

    const comparison = compareTexts(expectedText, actualText);
    expect(comparison.normalizedIdentical, comparison.differences.slice(0, 3).join('\n')).toBe(true);
  }

  test('accept all changes should produce text matching revised document', async () => {
    await checkProjection(revised, 'revised', acceptAllChanges(resultXml), 'accepted');
  });

  test('reject all changes should produce text matching original document', async () => {
    await writeIntegrationArtifact('comparison_result.xml', resultXml);
    const rejectedXml = rejectAllChanges(resultXml);
    await writeIntegrationArtifact('rejected.xml', rejectedXml);
    await checkProjection(original, 'original', rejectedXml, 'rejected');
  });
});

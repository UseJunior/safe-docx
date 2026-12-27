/**
 * Round-Trip Tests (Inplace Reconstruction)
 *
 * These tests ensure the inplace reconstructor preserves Word's accept/reject semantics:
 * 1. Accept all changes -> matches revised
 * 2. Reject all changes -> matches original
 */

import { describe, expect, test } from 'vitest';
import { readFile } from 'fs/promises';
import { join, dirname } from 'path';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { DocxArchive } from '../shared/docx/DocxArchive.js';
import { compareDocuments, acceptAllChanges, rejectAllChanges } from '@usejunior/docx-compare';
import { extractTextWithParagraphs, compareTexts } from '@usejunior/docx-compare/testing';

const fixturesPath = join(dirname(import.meta.url.replace('file://', '')), '../../../docx-compare/src/testing/fixtures');

async function documentXml(buffer: Buffer): Promise<string> {
  return (await DocxArchive.load(buffer)).getDocumentXml();
}

async function compareFixture(name: string) {
  const [original, revised] = await Promise.all([
    readFile(join(fixturesPath, name, 'original.docx')),
    readFile(join(fixturesPath, name, 'revised.docx')),
  ]);
  const result = await compareDocuments(original, revised, {});
  return { original, revised, xml: await documentXml(result.document), stats: result.stats };
}

async function expectRoundTrip(expected: Buffer, projectedXml: string) {
  const comparison = compareTexts(
    extractTextWithParagraphs(await documentXml(expected)),
    extractTextWithParagraphs(projectedXml),
  );
  expect(comparison.normalizedIdentical, comparison.differences.slice(0, 3).join('\n')).toBe(true);
}

describe('Round-Trip Tests - Inplace Reconstruction', () => {
  for (const name of ['simple-word-change', 'paragraph-insert', 'paragraph-delete', 'no-change']) {
    test(`${name}: accept changes should match revised`, async () => {
      const { revised, xml } = await compareFixture(name);
      await expectRoundTrip(revised, acceptAllChanges(xml));
    });

    test(`${name}: reject changes should match original`, async () => {
      const { original, xml } = await compareFixture(name);
      await expectRoundTrip(original, rejectAllChanges(xml));
    });
  }
});

test('multiple-changes inplace: deleted text preserves xml:space on whitespace fragments', async () => {
  const { xml: resultXml } = await compareFixture('multiple-changes');

  {
    // Parse the result XML and check every w:delText element
    const { DOMParser } = require('@xmldom/xmldom');
    const doc = new DOMParser().parseFromString(resultXml, 'application/xml');
    const delTexts = doc.getElementsByTagName('w:delText');
    for (let i = 0; i < delTexts.length; i++) {
      const el = delTexts[i]!;
      const text = el.textContent ?? '';
      if (/\s/.test(text)) {
        expect(
          el.getAttribute('xml:space'),
          `w:delText with whitespace "${text}" must have xml:space="preserve"`,
        ).toBe('preserve');
      }
    }
    // Sanity check: there should be at least one deleted whitespace fragment
    expect(delTexts.length).toBeGreaterThan(0);
  }
});

test('multiple-changes inplace: produces word-level inline changes, not full paragraph replacement', async () => {
  const { original, revised, xml, stats } = await compareFixture('multiple-changes');
  expect(stats.insertions).toBeLessThanOrEqual(6);
  expect(stats.deletions).toBeLessThanOrEqual(6);
  await expectRoundTrip(revised, acceptAllChanges(xml));
  await expectRoundTrip(original, rejectAllChanges(xml));
});

test('split-run-boundary-change: reject changes should match original', async () => {
  const makeDocxWithRuns = (runs: string[]) => buildDocxFromBodyXml(
    `<w:p>${runs.map(t => `<w:r><w:t>${t.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</w:t></w:r>`).join('')}</w:p>`,
  );

  const original = await makeDocxWithRuns([
    'THIS CONFIDENTIALITY AGREEMENT ("Agreement") is made as of t',
    'he ______ day of _________, 201_',
    ' by and between the parties.',
  ]);
  const revised = await makeDocxWithRuns([
    'THIS CONFIDENTIALITY AGREEMENT ("Agreement") is made as of ',
    'January 15, 2025',
    ' by and between the parties.',
  ]);

  const result = await compareDocuments(original, revised, {});
  await expectRoundTrip(original, rejectAllChanges(await documentXml(result.document)));
});

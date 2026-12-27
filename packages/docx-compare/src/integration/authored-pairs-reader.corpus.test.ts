/**
 * Reader Accept/Reject over the authored corpus pairs (production-hardening
 * plan Step 6). The comparison's own proofs check Accept All and Reject All
 * with this package's engine; this suite asks LibreOffice instead. For each
 * pair pinned to `success`, LibreOffice accepts and rejects every revision in
 * the redline, and the body paragraph text of each result must equal
 * LibreOffice's own reading of the revised and the original document. Both
 * sides go through the same reader, so reader-specific rendering (field
 * results, numbering) cancels out.
 *
 * Body only: LibreOffice saves headers and footers to styles.xml, which the
 * oracle does not return. Runs only with SAFE_DOCX_CORPUS_READER_REQUIRED=1
 * (the on-demand oracles workflow), and then fails, not skips, if LibreOffice
 * is missing.
 *
 * Pairs in KNOWN_READER_DIVERGENCES are pinned the other way: the test
 * asserts LibreOffice still disagrees, so a fix fails it on purpose and the
 * pair moves to the agreeing set. Each entry records what was observed; none
 * is yet attributed to the engine or to LibreOffice.
 */

import { readFileSync } from 'node:fs';
import { parseXml } from '@usejunior/docx-core';
import { describe, expect, test } from 'vitest';
import { compareDocuments } from '../index.js';
import { authoredPairPaths, authoredPairs, CORPUS_COMPARISON_LIMITS, missingAuthoredPairs, type AuthoredPair } from '../testing/authoredPairs.js';
import { REAL_CORPUS_ENV } from './real-corpus-fixtures.js';

const CORPUS_ROOT = process.env[REAL_CORPUS_ENV] ?? '';
const reader = process.env.SAFE_DOCX_CORPUS_READER_REQUIRED === '1' ? describe : describe.skip;
const TIMEOUT_MS = 1_200_000;
const ODF_TEXT = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';

/** Observed on LibreOffice 26.2.5.2 (macOS), 2026-12-05 and 2026-12-07 (#1669); CI installs the Ubuntu package, which may differ. */
const KNOWN_READER_DIVERGENCES: Readonly<Record<string, string>> = {
  'nvca-rofra-2024-to-2026':
    'Accept All keeps a "[" deleted at the start of two headings, though the redline holds it in its own w:del',
  'nvca-indemnification-2020-to-2021':
    'Reject All shows "1" for a hidden SEQ CHAPTER \\h field that LibreOffice hides when reading the original',
  'cp-csa-full-v1-to-v2.1':
    'Accept All leaves the six paragraphs of a deleted table row (w:trPr/w:del, marks not deleted) as empty paragraphs',
  'bonterms-nda-playbook-2025-02-to-2025-10':
    'Accept All keeps one extra empty paragraph where a cell paragraph with a deleted mark precedes the cell\'s last empty paragraph',
  // Added 2026-12-07; Word's Accept All matches the revised document on all three, and its Reject All
  // matches ours except where noted.
  'seriesseedfi-sha-small-investors-2020-to-2021':
    'Accept All reads a defined term anchored by a comment into the comment body',
  'seriesseedfi-sha-vc-lead-2020-to-2021':
    'Accept All reads a defined term anchored by a comment into the comment body',
  // Added 2026-12-23; Word's Accept All matches the revised document.
  'nvca-ira-2020-to-2021':
    'Accept All shows zero-width joiners in an inserted table that neither input nor the redline holds, and keeps one empty paragraph beside the deleted table',
  'ukgov-msc-schedules-ew-v2.2-to-v2.2A':
    'Reject All recomputes REF cross-reference numbers that Word keeps as the original shows; Word also drops one of two leading tabs on five paragraphs that ours keeps',
  // Observed 2026-12-23 on macOS, once LibreOffice no longer crashed on these three redlines (#2035).
  // Word's Accept All and Reject All give the source text on each.
  'nvca-coi-2024-to-2025':
    'Accept All and Reject All mix deleted and inserted words in footnotes with several edits ("the companyCion")',
  'nvca-spa-2024-to-2025':
    'Accept All repeats two headings and Reject All shows other cross-reference numbers than the original',
  'yc-safe-cap-us-to-cayman':
    'Reject All joins the "Options" and "Proceeds" definitions into one paragraph; Accept All agrees',
};

/** Body paragraph and heading text, in document order, from an ODT content.xml. */
function bodyParagraphs(contentXml: string): string[] {
  return Array.from(parseXml(contentXml).getElementsByTagName('*'))
    .filter((node) => node.namespaceURI === ODF_TEXT && (node.localName === 'p' || node.localName === 'h'))
    .map((node) => node.textContent ?? '');
}

reader('authored corpus pairs read back by LibreOffice', () => {
  test('every pinned pair is present in the corpus cache', () => {
    expect(CORPUS_ROOT, `${REAL_CORPUS_ENV} must name the prepared corpus cache`).not.toBe('');
    expect(missingAuthoredPairs(CORPUS_ROOT)).toEqual([]);
  });

  for (const pair of authoredPairs().filter((entry) => entry.expected === 'success')) {
    const divergence = KNOWN_READER_DIVERGENCES[pair.id];
    if (divergence) {
      test(`${pair.id}: LibreOffice still disagrees (${divergence})`, async () => {
        // Not caught: LibreOffice crashing or saving nothing is a failure, not a known misreading.
        const agrees = await readerAgrees(pair);
        expect(agrees, 'LibreOffice now agrees: remove the pair from KNOWN_READER_DIVERGENCES').toBe(false);
      }, TIMEOUT_MS);
      continue;
    }
    test(`${pair.id}: LibreOffice Accept All reads as revised, Reject All as original`, async () => {
      const { accepted, rejected, originalRead, revisedRead } = await readBack(pair);
      expect(accepted, 'Accept All').toEqual(revisedRead);
      expect(rejected, 'Reject All').toEqual(originalRead);
    }, TIMEOUT_MS);
  }
});

async function readerAgrees(pair: AuthoredPair): Promise<boolean> {
  const { accepted, rejected, originalRead, revisedRead } = await readBack(pair);
  return JSON.stringify(accepted) === JSON.stringify(revisedRead) && JSON.stringify(rejected) === JSON.stringify(originalRead);
}

/** Compare the pair, then have LibreOffice read both inputs and accept and reject the redline. */
async function readBack(pair: AuthoredPair) {
  const paths = authoredPairPaths(CORPUS_ROOT, pair);
  const original = readFileSync(paths.original);
  const revised = readFileSync(paths.revised);
  const { document } = await compareDocuments(original, revised, {
    author: 'Corpus',
    date: new Date('2026-01-02T03:04:05Z'),
    limits: CORPUS_COMPARISON_LIMITS,
  });
  const { runLibreOfficeOracle } = await import('@usejunior/docx-core/testing');
  const [originalRead, revisedRead, accepted, rejected] = (await runLibreOfficeOracle([
    { op: 'identity', docx: original, saveAs: 'odt' },
    { op: 'identity', docx: revised, saveAs: 'odt' },
    { op: 'accept', docx: document, saveAs: 'odt' },
    { op: 'reject', docx: document, saveAs: 'odt' },
  ])).map(bodyParagraphs);
  return { originalRead: originalRead!, revisedRead: revisedRead!, accepted: accepted!, rejected: rejected! };
}

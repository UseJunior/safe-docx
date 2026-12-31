/**
 * Reader Accept/Reject over the authored corpus pairs (production-hardening
 * plan Step 6). The comparison's own proofs check Accept All and Reject All
 * with this package's engine; this suite asks LibreOffice instead. For each
 * pair pinned to `success`, LibreOffice accepts and rejects every revision in
 * the redline, and the body paragraph text of each result is compared with
 * LibreOffice's own reading of the revised and the original document. Both
 * sides go through the same reader, so reader-specific rendering (field
 * results, numbering) cancels out.
 *
 * Body only: LibreOffice saves headers and footers to styles.xml, which the
 * oracle does not return. Runs only with SAFE_DOCX_CORPUS_READER_REQUIRED=1
 * (the on-demand oracles workflow), and then fails, not skips, if LibreOffice
 * is missing.
 *
 * What LibreOffice still reads differently is recorded exactly, for Accept All
 * and Reject All apart, with the causes known so far: see
 * ../testing/readerDifferences.ts. Anything else fails, an improvement too.
 */

import { readFileSync } from 'node:fs';
import { parseXml } from '@usejunior/docx-core';
import { describe, expect, test } from 'vitest';
import { compareDocuments } from '../index.js';
import { authoredPairPaths, authoredPairs, CORPUS_COMPARISON_LIMITS, missingAuthoredPairs, type AuthoredPair } from '../testing/authoredPairs.js';
import {
  readerDifferences,
  readerDifferencesVerdict,
  recordedReaderDifferences,
  recordReaderDifferences,
  UPDATE_READER_DIFFERENCES,
} from '../testing/readerDifferences.js';
import { REAL_CORPUS_ENV } from './real-corpus-fixtures.js';

const CORPUS_ROOT = process.env[REAL_CORPUS_ENV] ?? '';
const reader = process.env.SAFE_DOCX_CORPUS_READER_REQUIRED === '1' ? describe : describe.skip;
const TIMEOUT_MS = 1_200_000;
const ODF_TEXT = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';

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
    test(`${pair.id}: LibreOffice reads Accept All and Reject All as recorded`, async () => {
      const { accepted, rejected, originalRead, revisedRead } = await readBack(pair);
      const acceptAll = readerDifferences(revisedRead, accepted);
      const rejectAll = readerDifferences(originalRead, rejected);
      if (UPDATE_READER_DIFFERENCES) {
        recordReaderDifferences(pair.id, { acceptAll, rejectAll });
        return;
      }
      const recorded = recordedReaderDifferences()[pair.id];
      const verdicts = {
        acceptAll: readerDifferencesVerdict(recorded?.acceptAll.differences ?? [], acceptAll),
        rejectAll: readerDifferencesVerdict(recorded?.rejectAll.differences ?? [], rejectAll),
      };
      expect(verdicts).toEqual({ acceptAll: undefined, rejectAll: undefined });
    }, TIMEOUT_MS);
  }
});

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

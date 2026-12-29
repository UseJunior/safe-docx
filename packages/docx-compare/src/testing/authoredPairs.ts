/**
 * Authored before/after pairs (real documents whose publishers revised them)
 * and the exact outcome each one is pinned to. Production-hardening plan 0.3.
 *
 * The manifest (src/integration/real-corpus-pairs-manifest.json) records each
 * pair's mirrors, SHA-256s, licence and structure; scripts/
 * prepare_real_comparison_corpus.mjs fetches them into
 * `<SAFE_DOCX_REAL_CORPUS_DIR>/pairs/<id>/{original,revised}.docx`.
 *
 * Outcome strings:
 * - `success`: the comparison published and the final-package proof holds;
 * - `published-with-gaps:<checks>`: published, but the proof reports gaps on
 *   the returned bytes (a characterization of a known defect);
 * - `proofFailure:<checks>`: the publication gate refused (fail closed);
 * - `error:<name>`: any other error.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RevisionFidelityViolation } from '@usejunior/docx-core';
import { comparisonErrorInfo } from '../errors.js';
import { alignEvenAndOddHeaders } from '../tagged/evenAndOddHeadersAlignment.js';
import { assertComparisonRevisionFidelity } from '../tagged/revisionFidelity.js';
import { TaggedPublicationSafetyError } from '../tagged/pipeline.js';
import { compareForProof, finalPackageProofFailures } from './finalPackageProof.js';

export interface AuthoredPairSide {
  urls: string[];
  sha256: string;
}

export interface AuthoredPair {
  id: string;
  licence: string;
  structure: string;
  original: AuthoredPairSide;
  revised: AuthoredPairSide;
  expected: string;
}

export const AUTHORED_PAIRS_MANIFEST = fileURLToPath(
  new URL('../integration/real-corpus-pairs-manifest.json', import.meta.url),
);

export function authoredPairs(): AuthoredPair[] {
  return JSON.parse(readFileSync(AUTHORED_PAIRS_MANIFEST, 'utf8')) as AuthoredPair[];
}

export function authoredPairPaths(corpusRoot: string, pair: AuthoredPair): { original: string; revised: string } {
  return {
    original: join(corpusRoot, 'pairs', pair.id, 'original.docx'),
    revised: join(corpusRoot, 'pairs', pair.id, 'revised.docx'),
  };
}

export function missingAuthoredPairs(corpusRoot: string): string[] {
  return authoredPairs().flatMap((pair) => {
    const paths = authoredPairPaths(corpusRoot, pair);
    return [paths.original, paths.revised].filter((path) => !existsSync(path)).map(() => pair.id);
  });
}

const AUTHOR = 'Corpus';
const DATE = new Date('2026-01-02T03:04:05Z');

/**
 * The corpus jobs run with `--max-old-space-size=8192`, so they raise the
 * paragraph limit above the GOV.UK MSC schedules pair (12,640 paragraphs),
 * which the default limit refuses as DOCUMENT_TOO_LARGE.
 */
export const CORPUS_COMPARISON_LIMITS = Object.freeze({ maxParagraphs: 20_000 });

/**
 * Compare one pair (forward) and classify the result as a pinnable string:
 * `success`, `published-with-gaps:<checks>`, `proofFailure:<checks>`, or
 * `error:<family>:<code>` for a coded comparison error. `serverRefuses` says
 * whether the check the MCP server runs by default (`revisionFidelity`)
 * refuses the redline that was published.
 */
export async function authoredPairOutcome(
  original: Uint8Array,
  revised: Uint8Array,
): Promise<{ outcome: string; serverRefuses?: boolean }> {
  let compared: Awaited<ReturnType<typeof compareForProof>>;
  try {
    compared = await compareForProof(original, revised, { author: AUTHOR, date: DATE, limits: CORPUS_COMPARISON_LIMITS });
  } catch (error) {
    if (error instanceof TaggedPublicationSafetyError) {
      return { outcome: `proofFailure:${[...error.failedChecks].sort().join(',')}` };
    }
    const info = comparisonErrorInfo(error);
    return { outcome: info ? `error:${info.family}:${info.code}` : `error:${error instanceof Error ? error.name : typeof error}` };
  }
  const failures = await finalPackageProofFailures(original, revised, compared.result.document, {
    bookmarkRenames: compared.bookmarkRenames,
    unrepresentedChanges: compared.result.unrepresentedChanges,
  });
  const serverRefuses = await serverCheckRefuses(original, revised, compared);
  if (failures.length === 0) return { outcome: 'success', serverRefuses };
  return {
    outcome: `published-with-gaps:${[...new Set(failures.map((failure) => failure.check))].sort().join(',')}`,
    serverRefuses,
  };
}

/** Run the `revisionFidelity` check as `compareDocuments` does, on a redline already made. */
async function serverCheckRefuses(
  original: Uint8Array,
  revised: Uint8Array,
  { result, bookmarkRenames }: Awaited<ReturnType<typeof compareForProof>>,
): Promise<boolean> {
  const aligned = await alignEvenAndOddHeaders(Buffer.from(original), Buffer.from(revised));
  try {
    await assertComparisonRevisionFidelity(aligned.original, aligned.revised, result.document, bookmarkRenames, result.keptLinkAddresses);
    return false;
  } catch (error) {
    if (error instanceof RevisionFidelityViolation) return true;
    throw error;
  }
}

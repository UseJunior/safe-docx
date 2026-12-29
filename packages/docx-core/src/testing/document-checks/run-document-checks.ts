/** Runs every check on one document. Never throws. */
import { type CheckOutcome, type DocumentCheckRecord, outcomeFromThrow, sameOutcomeRecord } from './types.js';
import { type DocumentFormat, sha256Hex } from './document-set.js';
import { flatOpcToZip, looksLikeFlatOpc } from './flat-opc.js';
import { runRoundTripCheck } from './round-trip-check.js';
import { runAcceptAllCheck } from './accept-all-check.js';
import { runRejectAllCheck } from './reject-all-check.js';
import { runSessionEditCheck, runSessionRoundTripCheck } from './session-path-check.js';

/** Formats the DOCX checks do not target. */
const NOT_TARGETED_FORMATS: ReadonlySet<string> = new Set(['odt']);

async function guarded(run: () => Promise<CheckOutcome>): Promise<CheckOutcome> {
  try {
    return await run();
  } catch (error) {
    return outcomeFromThrow(error);
  }
}

/**
 * The bytes checked must be the bytes the record is filed under: a set
 * directory whose file was replaced behind an intact manifest would otherwise
 * report another document's results under the pinned SHA-256. Returns a
 * harness-failure record on a mismatch, null when the hash matches.
 */
export function hashMismatchRecord(sha256: string, bytes: Uint8Array): DocumentCheckRecord | null {
  const actual = sha256Hex(bytes);
  if (actual === sha256) return null;
  const outcome: CheckOutcome = { status: 'error', errorName: 'HarnessRead:HashMismatch', message: `bytes hash to ${actual}` };
  return sameOutcomeRecord(sha256, outcome);
}

export async function runDocumentChecks(
  sha256: string,
  bytes: Uint8Array,
  format: DocumentFormat | string = 'docx',
): Promise<DocumentCheckRecord> {
  if (NOT_TARGETED_FORMATS.has(format)) {
    const na: CheckOutcome = { status: 'not-applicable', reason: `format-${format}` };
    return sameOutcomeRecord(sha256, na);
  }
  // Flat OPC (by manifest format, or by a pkg:package root) is unpacked into
  // a ZIP package first; the checks then run on that package.
  if (format === 'flat-opc' || looksLikeFlatOpc(bytes)) {
    try {
      bytes = await flatOpcToZip(bytes);
    } catch (error) {
      const outcome: CheckOutcome = {
        status: 'error',
        errorName: 'HarnessRead:FlatOpc',
        message: error instanceof Error ? error.message : String(error),
      };
      return sameOutcomeRecord(sha256, outcome);
    }
  }
  // Non-ZIP containers (OLE, other) are still attempted: a clean refusal is a
  // result worth recording.
  return {
    sha256,
    checks: {
      roundTrip: await guarded(() => runRoundTripCheck(bytes)),
      acceptAll: await guarded(() => runAcceptAllCheck(bytes)),
      rejectAll: await guarded(() => runRejectAllCheck(bytes)),
      sessionRoundTrip: await guarded(() => runSessionRoundTripCheck(bytes)),
      sessionEdit: await guarded(() => runSessionEditCheck(bytes)),
    },
  };
}

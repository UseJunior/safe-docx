/** Runs the three checks on one document. Never throws. */
import { type CheckOutcome, type DocumentCheckRecord, outcomeFromThrow } from './types.js';
import type { DocumentFormat } from './document-set.js';
import { runRoundTripCheck } from './round-trip-check.js';
import { runAcceptAllCheck } from './accept-all-check.js';
import { runRejectAllCheck } from './reject-all-check.js';

/** Formats the DOCX checks do not target. */
const NOT_TARGETED_FORMATS: ReadonlySet<string> = new Set(['odt']);

async function guarded(run: () => Promise<CheckOutcome>): Promise<CheckOutcome> {
  try {
    return await run();
  } catch (error) {
    return outcomeFromThrow(error);
  }
}

export async function runDocumentChecks(
  sha256: string,
  bytes: Uint8Array,
  format: DocumentFormat | string = 'docx',
): Promise<DocumentCheckRecord> {
  if (NOT_TARGETED_FORMATS.has(format)) {
    const na: CheckOutcome = { status: 'not-applicable', reason: `format-${format}` };
    return { sha256, checks: { roundTrip: na, acceptAll: na, rejectAll: na } };
  }
  // Non-ZIP containers (OLE, other) are still attempted: a clean refusal is a
  // result worth recording.
  return {
    sha256,
    checks: {
      roundTrip: await guarded(() => runRoundTripCheck(bytes)),
      acceptAll: await guarded(() => runAcceptAllCheck(bytes)),
      rejectAll: await guarded(() => runRejectAllCheck(bytes)),
    },
  };
}

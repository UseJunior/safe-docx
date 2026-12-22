/**
 * Outcome vocabulary for the document checks (see CHECK_NAMES). See README.md in this folder.
 *
 * Only `status`, `reason`, `code` and `errorName` are stable: they are stored
 * and compared across runs. `detail` and `message` are for people and are
 * left out of the stable projection.
 */

export type CheckName = 'roundTrip' | 'acceptAll' | 'rejectAll' | 'sessionRoundTrip' | 'sessionEdit';

export const CHECK_NAMES: readonly CheckName[] = ['roundTrip', 'acceptAll', 'rejectAll', 'sessionRoundTrip', 'sessionEdit'];

export type RoundTripFailReason =
  | 'parts-added'
  | 'parts-removed'
  | 'binary-part-changed'
  | 'xml-part-changed'
  | 'reload-failed';

export type RevisionFailReason =
  | 'text-differs'
  | 'paragraph-boundaries-differ'
  | 'story-set-differs'
  | 'section-bindings-differ'
  | 'note-bindings-differ'
  | 'empty-table-remains'
  | 'revision-markup-remains';

/** The session edit check also uses the round-trip and revision reasons. */
export type SessionFailReason = 'edited-block-differs';

export type FailReason = RoundTripFailReason | RevisionFailReason | SessionFailReason;

export type CheckOutcome =
  | { status: 'pass' }
  | { status: 'fail'; reason: FailReason; detail?: string }
  | { status: 'refused'; code: string; message?: string }
  | { status: 'error'; errorName: string; message?: string }
  | { status: 'not-applicable'; reason: string }
  | { status: 'timeout' };

/**
 * `not-applicable` reason of the session edit check when the document body
 * holds no word to edit. The harness confirms it from the source alone, so a
 * product that stops seeing a document's words gives `no-editable-paragraph`
 * instead, and the baseline does not record this one.
 */
export const NO_TEXT = 'no-text';

export type CheckStatus = CheckOutcome['status'];

export const CHECK_STATUSES: readonly CheckStatus[] = ['pass', 'fail', 'refused', 'error', 'not-applicable', 'timeout'];

/** One document's results for every check. */
export interface DocumentCheckRecord {
  sha256: string;
  checks: Record<CheckName, CheckOutcome>;
}

/** The stored, run-to-run comparable part of an outcome. */
export type StableOutcome =
  | { status: 'pass' }
  | { status: 'fail'; reason: string }
  | { status: 'refused'; code: string }
  | { status: 'error'; errorName: string }
  | { status: 'not-applicable'; reason: string }
  | { status: 'timeout' };

export function stableOutcome(outcome: CheckOutcome): StableOutcome {
  switch (outcome.status) {
    case 'pass': return { status: 'pass' };
    case 'fail': return { status: 'fail', reason: outcome.reason };
    case 'refused': return { status: 'refused', code: outcome.code };
    case 'error': return { status: 'error', errorName: outcome.errorName };
    case 'not-applicable': return { status: 'not-applicable', reason: outcome.reason };
    case 'timeout': return { status: 'timeout' };
  }
}

const MAX_HUMAN_TEXT = 300;

export function shortText(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_HUMAN_TEXT ? `${flat.slice(0, MAX_HUMAN_TEXT)}…` : flat;
}

/**
 * Typed docx-core error classes that carry no `code` property but still mean
 * "the product declined this input". Matched by constructor name so the
 * harness need not import them.
 */
export const TYPED_REFUSAL_ERROR_NAMES: ReadonlySet<string> = new Set([
  'XmlPartParseError',
  'XmlNamespaceRedeclarationError',
  'XmlParseLimitError',
  'OpcRelationshipTargetError',
  'HeaderFooterError',
  'TableOccupancyError',
  'RevisionFidelityViolation',
  'AmbiguousRevisionOverlapError',
  'SectionMutationError',
]);

/** Map a throw from product code to `refused` (coded or typed) or `error`. */
export function outcomeFromThrow(error: unknown): CheckOutcome {
  if (error && typeof error === 'object') {
    const err = error as { code?: unknown; name?: unknown; message?: unknown; constructor?: { name?: string } };
    const message = typeof err.message === 'string' ? shortText(err.message) : undefined;
    if (typeof err.code === 'string' && err.code.length > 0) {
      return { status: 'refused', code: err.code, ...(message ? { message } : {}) };
    }
    const ctorName = err.constructor?.name ?? (typeof err.name === 'string' ? err.name : 'Error');
    if (TYPED_REFUSAL_ERROR_NAMES.has(ctorName)) {
      return { status: 'refused', code: ctorName, ...(message ? { message } : {}) };
    }
    return { status: 'error', errorName: ctorName || 'Error', ...(message ? { message } : {}) };
  }
  return { status: 'error', errorName: typeof error, message: shortText(String(error)) };
}

/** A record with the same outcome for every check, for a document that could not be checked. */
export function sameOutcomeRecord(sha256: string, outcome: CheckOutcome): DocumentCheckRecord {
  return { sha256, checks: Object.fromEntries(CHECK_NAMES.map((name) => [name, outcome])) as Record<CheckName, CheckOutcome> };
}

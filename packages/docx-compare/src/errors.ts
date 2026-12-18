/**
 * Comparison error families (1.0 contract, openspec change
 * add-docx-compare-v1-contract).
 *
 * Every error the public comparison entry points raise, other than a
 * `TypeError` for option misuse, carries a string `code` and a `family`:
 *
 * - `UnsupportedContent`: the input holds content the engine does not support
 *   (a revision in a text box it cannot represent, ISO Strict markup, ...).
 *   A supported-content refusal: the caller can tell the user why.
 * - `ComparisonProofFailure`: the engine's own Accept/Reject proof refused its
 *   result, so nothing was published. Never an acceptable refusal: each one
 *   is a defect to fix.
 * - `ComparisonInputError`: malformed or over-limit input.
 * - `ComparisonTimeout`: the caller's time budget ran out.
 * - `ComparisonInternalError`: anything else, wrapped once at the public
 *   boundary with the original as `cause`.
 *
 * Discriminate on `code` (or `family`), not `instanceof`: two installed
 * copies of the package have different classes.
 */

export type ComparisonErrorFamily =
  | 'UnsupportedContent'
  | 'ComparisonProofFailure'
  | 'ComparisonInputError'
  | 'ComparisonTimeout'
  | 'ComparisonInternalError';

export const COMPARISON_ERROR_FAMILIES: readonly ComparisonErrorFamily[] = [
  'UnsupportedContent',
  'ComparisonProofFailure',
  'ComparisonInputError',
  'ComparisonTimeout',
  'ComparisonInternalError',
];

export interface ComparisonErrorOptions {
  code: string;
  family: ComparisonErrorFamily;
  hint?: string;
  detail?: unknown;
  cause?: unknown;
}

/** Base class of every error the comparison raises itself. */
export class ComparisonError extends Error {
  readonly code: string;
  readonly family: ComparisonErrorFamily;
  readonly hint?: string;
  readonly detail?: unknown;

  constructor(message: string, options: ComparisonErrorOptions) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ComparisonError';
    this.code = options.code;
    this.family = options.family;
    if (options.hint !== undefined) this.hint = options.hint;
    if (options.detail !== undefined) this.detail = options.detail;
  }
}

/** Malformed or over-limit input. */
export class ComparisonInputError extends ComparisonError {
  constructor(code: string, message: string, options: { hint?: string; detail?: unknown; cause?: unknown } = {}) {
    super(message, { ...options, code, family: 'ComparisonInputError' });
    this.name = 'ComparisonInputError';
  }
}

/** The paragraph counts of both inputs' main document parts. */
export interface ComparisonParagraphCounts {
  original: number;
  revised: number;
}

/**
 * An input would compare more paragraphs than `limits.maxParagraphs` (code
 * `DOCUMENT_TOO_LARGE`, family `ComparisonInputError`). Raised before any
 * comparison work, so a document far too large for the heap is a typed
 * refusal rather than a process that dies with `Reached heap limit`. The
 * count is a heuristic, not a memory bound (see `maxParagraphs`).
 *
 * Runs of unchanged paragraphs set aside before comparing do not count
 * (#1740), so `paragraphs` is what each side would still compare and
 * `documentParagraphs` what each document holds; they are equal when
 * nothing was set aside. `limit` is the limit applied. `detail` repeats all
 * three, so they survive redaction.
 */
export class DocumentTooLargeError extends ComparisonInputError {
  readonly paragraphs: ComparisonParagraphCounts;
  readonly documentParagraphs: ComparisonParagraphCounts;
  readonly limit: number;

  constructor(paragraphs: ComparisonParagraphCounts, limit: number, documentParagraphs: ComparisonParagraphCounts = paragraphs) {
    const side = paragraphs.original > limit ? 'original' : 'revised';
    const reduced = documentParagraphs.original !== paragraphs.original || documentParagraphs.revised !== paragraphs.revised;
    super('DOCUMENT_TOO_LARGE',
      reduced
        ? `The ${side} document has ${documentParagraphs[side]} paragraphs, and ${paragraphs[side]} still need ` +
          `comparing after unchanged runs are set aside, over the ${limit}-paragraph limit ` +
          `(compared: original ${paragraphs.original}, revised ${paragraphs.revised}).`
        : `The ${side} document has ${paragraphs[side]} paragraphs, over the ${limit}-paragraph limit ` +
          `(original ${paragraphs.original}, revised ${paragraphs.revised}).`,
      {
        hint: 'Raise limits.maxParagraphs together with Node\'s heap limit (--max-old-space-size) ' +
          'to compare larger documents; the README gives the heap each size needs.',
        detail: { side, paragraphs: { ...paragraphs }, documentParagraphs: { ...documentParagraphs }, limit },
      });
    this.name = 'DocumentTooLargeError';
    this.paragraphs = { ...paragraphs };
    this.documentParagraphs = { ...documentParagraphs };
    this.limit = limit;
  }
}

/** The caller's `timeBudgetMs` ran out. */
export class ComparisonTimeoutError extends ComparisonError {
  constructor(message: string, options: { detail?: unknown } = {}) {
    super(message, { ...options, code: 'COMPARISON_TIME_BUDGET_EXCEEDED', family: 'ComparisonTimeout' });
    this.name = 'ComparisonTimeoutError';
  }
}

/** An error the comparison did not anticipate, wrapped once with its cause. */
export class ComparisonInternalError extends ComparisonError {
  constructor(cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    super(`Comparison failed unexpectedly: ${message}`, {
      code: 'COMPARISON_INTERNAL_ERROR',
      family: 'ComparisonInternalError',
      cause,
    });
    this.name = 'ComparisonInternalError';
  }
}

/** docx-core's coded errors that may reach the comparison boundary, by `code`. */
const CORE_CODE_FAMILIES: Readonly<Record<string, ComparisonErrorFamily>> = {
  UNSUPPORTED_CONFORMANCE_CLASS: 'UnsupportedContent',
  REVISION_FIDELITY_VIOLATION: 'ComparisonProofFailure',
};

/** docx-core's uncoded errors that may reach the comparison boundary, by `name`. */
const CORE_NAMED_ERRORS: Readonly<Record<string, { code: string | ((error: Error) => string); family: ComparisonErrorFamily }>> = {
  XmlPartParseError: { code: 'XML_PART_UNPARSEABLE', family: 'ComparisonInputError' },
  XmlNamespaceRedeclarationError: { code: 'XML_NAMESPACE_REDECLARED', family: 'ComparisonInputError' },
  XmlParseLimitError: {
    code: (error) => ((error as { reason?: unknown }).reason === 'doctype' ? 'XML_DOCTYPE_REFUSED' : 'XML_DEPTH_EXCEEDED'),
    family: 'ComparisonInputError',
  },
};

/** The `code` and `family` of a comparison error, read structurally. */
export function comparisonErrorInfo(error: unknown): { code: string; family: ComparisonErrorFamily } | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { code, family } = error as { code?: unknown; family?: unknown };
  if (typeof code !== 'string' || typeof family !== 'string') return undefined;
  if (!(COMPARISON_ERROR_FAMILIES as readonly string[]).includes(family)) return undefined;
  return { code, family: family as ComparisonErrorFamily };
}

function annotate(error: Error, code: string | undefined, family: ComparisonErrorFamily): Error {
  if (code !== undefined) {
    Object.defineProperty(error, 'code', { value: code, enumerable: false, configurable: true, writable: true });
  }
  Object.defineProperty(error, 'family', { value: family, enumerable: false, configurable: true, writable: true });
  return error;
}

/**
 * Rethrow an error that must end the comparison even inside a best-effort
 * `catch`: a time-budget expiry, and an XML refusal (DOCTYPE, nesting depth)
 * from the hardened parser. Without this, a catch-all that reads "part
 * unreadable" turns a refusal into a fallback and keeps working past the
 * deadline.
 */
export function rethrowIfAborting(error: unknown): void {
  if (error instanceof ComparisonTimeoutError) throw error;
  if (error instanceof Error && error.name === 'XmlParseLimitError') throw error;
}

const OPTION_ERROR = Symbol.for('@usejunior/docx-compare.optionError');

/**
 * A `TypeError` for option misuse (an unknown value, a non-positive limit).
 * It is branded so the boundary can tell it from a `TypeError` an internal
 * defect raises (`Cannot read properties of undefined`), which is wrapped as
 * a `ComparisonInternalError` instead of passing through uncoded. The brand
 * is a registered symbol, so it is recognized across installed copies.
 */
export function comparisonOptionError(message: string): TypeError {
  const error = new TypeError(message);
  Object.defineProperty(error, OPTION_ERROR, { value: true, enumerable: false });
  return error;
}

/** True for a `TypeError` raised by option validation (see comparisonOptionError). */
export function isComparisonOptionError(error: unknown): boolean {
  return error instanceof TypeError && (error as unknown as Record<symbol, unknown>)[OPTION_ERROR] === true;
}

/**
 * Normalize an error leaving a public entry point:
 * - an option-misuse `TypeError` and a comparison error pass through;
 * - a known docx-core error passes through as the same object, given a
 *   non-enumerable `family` (and `code`, if it had none), so identity,
 *   `instanceof` and its own fields, such as a fidelity violation's
 *   `failures` or a parse error's `partName`, are kept;
 * - anything else is wrapped once as a `ComparisonInternalError`.
 */
export function toComparisonError(error: unknown): unknown {
  if (isComparisonOptionError(error)) return error;
  if (comparisonErrorInfo(error)) return error;
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    const coded = typeof code === 'string' ? CORE_CODE_FAMILIES[code] : undefined;
    if (coded) return annotate(error, undefined, coded);
    const named = Object.hasOwn(CORE_NAMED_ERRORS, error.name) ? CORE_NAMED_ERRORS[error.name] : undefined;
    if (named && code === undefined) {
      return annotate(error, typeof named.code === 'function' ? named.code(error) : named.code, named.family);
    }
  }
  return new ComparisonInternalError(error);
}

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
 * Normalize an error leaving a public entry point:
 * - a `TypeError` (option misuse) and a comparison error pass through;
 * - a known docx-core error passes through as the same object, given a
 *   non-enumerable `family` (and `code`, if it had none), so identity,
 *   `instanceof` and its own fields, such as a fidelity violation's
 *   `failures` or a parse error's `partName`, are kept;
 * - anything else is wrapped once as a `ComparisonInternalError`.
 */
export function toComparisonError(error: unknown): unknown {
  if (error instanceof TypeError) return error;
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

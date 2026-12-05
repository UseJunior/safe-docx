/**
 * Error redaction (openspec change add-docx-compare-v1-contract, "Comparison
 * Error Detail Can Be Redacted").
 *
 * A comparison error can carry document text: a failed proof's first
 * difference, the paragraph text in its failure details, the text sample of
 * a formatting divergence, the message of a wrapped cause. A service that
 * logs errors would leak the document. With `errorDetail: 'redacted'` the
 * error that leaves the public boundary keeps its class (so `instanceof`
 * still works), name, code, family and hint, plus an allowlist of structural
 * fields per error, and nothing else: no cause, and a message and stack
 * rebuilt from those fields.
 *
 * It is an allowlist, not a denylist, so a field added later is dropped until
 * someone decides it is safe.
 */

export type ComparisonErrorDetail = 'redacted' | 'full';

export const COMPARISON_ERROR_DETAILS: readonly ComparisonErrorDetail[] = ['redacted', 'full'];

type Fields = Record<string, unknown>;
type Projector = (error: Fields) => Fields;

const pick = (source: unknown, keys: readonly string[]): Fields => {
  const out: Fields = {};
  if (typeof source !== 'object' || source === null) return out;
  for (const key of keys) {
    const value = (source as Fields)[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
};

const fidelityReport = (report: unknown): Fields => ({
  ...pick(report, ['score', 'runFormatting', 'paragraphFormatting', 'tableFormatting', 'sectionFormatting',
    'unalignedExpectedParagraphs', 'unalignedActualParagraphs']),
  divergences: Array.isArray((report as Fields | undefined)?.divergences)
    ? ((report as Fields).divergences as unknown[]).map((divergence) => pick(divergence, ['scope', 'property', 'kind', 'paragraphIndex']))
    : [],
});

/** The structural fields each error keeps, keyed by its `name`. */
const PROJECTORS: Readonly<Record<string, Projector>> = {
  TaggedPublicationSafetyError: (error) => ({
    ...pick(error, ['failedChecks', 'checks']),
    ...(error.formattingFidelity === undefined ? {} : {
      formattingFidelity: {
        score: (error.formattingFidelity as Fields).score,
        accept: fidelityReport((error.formattingFidelity as Fields).accept),
        reject: fidelityReport((error.formattingFidelity as Fields).reject),
      },
    }),
  }),
  UnsupportedTableTopologyComparisonError: (error) => ({
    ...pick(error, ['feature', 'tableIndex', 'rowIndex', 'cellIndex', 'columnIndex', 'partPath']),
    ...(error.projectionMismatch === undefined ? {} : { projectionMismatch: pick(error.projectionMismatch, ['projection']) }),
  }),
  UnsupportedTextBoxRevisionError: (error) => ({
    changes: Array.isArray(error.changes)
      ? error.changes.map((change) => pick(change, ['index', 'partPath', 'container', 'originalParagraphId', 'revisedParagraphId']))
      : [],
  }),
  AncillaryStorySafetyError: (error) => ({
    issues: Array.isArray(error.issues) ? error.issues.map((issue) => pick(issue, ['category', 'code'])) : [],
  }),
  UnsupportedBlockContainerRevisionError: (error) => pick(error, ['change', 'container', 'partPath']),
  ProjectionContractError: (error) => ({
    violationCount: Array.isArray(error.violations) ? error.violations.length : 0,
  }),
  ComparisonInputError: (error) => pick(error, ['detail']),
  ComparisonTimeoutError: (error) => pick(error, ['detail']),
  ComparisonInternalError: (error) => ({
    detail: { causeName: error.cause instanceof Error ? error.cause.name : typeof error.cause },
  }),
  XmlPartParseError: (error) => pick(error, ['partName', 'source']),
  XmlNamespaceRedeclarationError: (error) => pick(error, ['attributeName']),
  XmlParseLimitError: (error) => pick(error, ['reason', 'limit', 'partName']),
};

/** Copy `key` from `source` to `target` with its own enumerability, if present. */
function copyOwn(target: object, source: object, key: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(source, key);
  if (descriptor) Object.defineProperty(target, key, { ...descriptor, value: (source as Fields)[key] });
}

/**
 * The redacted form of an error leaving the public boundary. A `TypeError`
 * (option misuse; its message names only options) and a non-Error pass
 * through.
 */
export function redactComparisonError(error: unknown): unknown {
  if (!(error instanceof Error) || error instanceof TypeError) return error;
  const fields = error as unknown as Fields;
  const name = error.name;
  const code = typeof fields.code === 'string' ? fields.code : 'COMPARISON_ERROR';
  const projector: Projector = PROJECTORS[name] ?? (() => ({}));
  const projected: Fields = projector(fields);

  const redacted = Object.create(Object.getPrototypeOf(error)) as Error;
  for (const key of ['name', 'code', 'family', 'hint']) copyOwn(redacted, error, key);
  Object.assign(redacted, projected);

  const checks = Array.isArray(projected.failedChecks) ? ` (failed checks: ${(projected.failedChecks as string[]).join(', ')})` : '';
  const message = `${name} ${code}${checks}; detail redacted`;
  const frames = (error.stack ?? '').split('\n').filter((line) => /^\s+at /u.test(line));
  Object.defineProperty(redacted, 'message', { value: message, writable: true, configurable: true, enumerable: false });
  Object.defineProperty(redacted, 'stack', {
    value: [`${name}: ${message}`, ...frames].join('\n'),
    writable: true,
    configurable: true,
    enumerable: false,
  });
  return redacted;
}

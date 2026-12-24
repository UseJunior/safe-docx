/**
 * `@usejunior/docx-compare/markdoc`: the comparison docx-markdoc needs and no
 * other caller does. It compares with `readable-whitespace` grouping and
 * carries a set of source ranges through to the tracked revisions they
 * produced, so each Markdoc operation can name the exact revisions that
 * express it.
 *
 * This subpath replaces docx-markdoc's use of the deprecated
 * `compareDocumentsAtomizer` and its private options. Callers other than
 * docx-markdoc should use `compareDocuments` from the package root.
 */

import type { ComparisonLimits, RevisionAttribution, RevisionAttributionRange } from './compare-types.js';
import { compareDocumentsAtomizer, type TaggedCompareResult } from './tagged/pipeline.js';

export type { RevisionAttribution, RevisionAttributionRange } from './compare-types.js';

/** Options for {@link compareWithRevisionAttribution}. */
export interface RevisionAttributionOptions {
  /**
   * Source ranges whose generated revisions must be reported. They name
   * paragraphs of the document body; a range cannot name a paragraph of a
   * header, footer, note or text box.
   */
  revisionAttributionRanges: RevisionAttributionRange[];
  /** Author name for the tracked changes. Default: "Comparison". */
  author?: string;
  /** Timestamp for the tracked changes. Default: the current time. */
  date?: Date;
  /** Input admission limits, checked once per input before parsing. */
  limits?: Partial<ComparisonLimits>;
  /** Milliseconds the comparison may take; past it a ComparisonTimeoutError. */
  timeBudgetMs?: number;
  /** `'redacted'` strips document text from any error this call raises. Default `'redacted'`. */
  errorDetail?: 'redacted' | 'full';
}

/** The parts of a comparison result docx-markdoc reads. */
export type RevisionAttributionResult = Pick<
  TaggedCompareResult,
  'document' | 'engine' | 'stats' | 'unrepresentedChanges' | 'diagnostics'
> & {
  /** For each requested range, the first and last tracked revision that express it. */
  revisionAttributions: RevisionAttribution[];
};

/**
 * Compare two DOCX buffers with `readable-whitespace` grouping and report,
 * for each requested source range, the tracked revisions it produced.
 * Errors are the package's coded comparison errors, as from
 * `compareDocuments`.
 */
export async function compareWithRevisionAttribution(
  original: Buffer,
  revised: Buffer,
  options: RevisionAttributionOptions,
): Promise<RevisionAttributionResult> {
  const result = await compareDocumentsAtomizer(original, revised, {
    ...options,
    revisionGrouping: 'readable-whitespace',
  });
  return {
    document: result.document,
    engine: result.engine,
    stats: result.stats,
    unrepresentedChanges: result.unrepresentedChanges,
    diagnostics: result.diagnostics,
    revisionAttributions: result.revisionAttributions ?? [],
  };
}

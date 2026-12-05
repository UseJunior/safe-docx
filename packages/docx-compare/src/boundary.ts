/**
 * What every public comparison entry point does around its work:
 * - parse diagnostics never reach the console (the caller's stderr is not
 *   ours to write to, and malformed input must not be noisy);
 * - every XML part parsed is hardened: a DOCTYPE is refused, and so is
 *   nesting past `limits.maxXmlDepth` (on Node; where there is no async
 *   context, as in a browser, parses run without these refusals);
 * - the whole comparison, admission included, runs within `timeBudgetMs`;
 * - every error leaves normalized to a comparison error family, redacted
 *   when the caller asked.
 */

import { withProjectionCache } from './projectionCache.js';
import { IGNORE_XML_DIAGNOSTICS, withXmlDiagnosticSink, withXmlParseHardening } from '@usejunior/docx-core';
import { resolveComparisonLimits } from './admission.js';
import type { ComparisonLimits } from './compare-types.js';
import { toComparisonError } from './errors.js';
import { redactComparisonError, type ComparisonErrorDetail } from './redaction.js';
import { validateTimeBudget, withTimeBudget } from './timeBudget.js';

/** What the boundary needs from the caller's options. */
export interface ComparisonBoundaryOptions {
  errorDetail?: ComparisonErrorDetail;
  limits?: Partial<ComparisonLimits>;
  timeBudgetMs?: number;
}

export async function atComparisonBoundary<T>(
  run: () => Promise<T>,
  { errorDetail = 'full', limits, timeBudgetMs }: ComparisonBoundaryOptions = {},
): Promise<T> {
  try {
    validateTimeBudget(timeBudgetMs);
    const { maxXmlDepth } = resolveComparisonLimits(limits);
    return await withTimeBudget(timeBudgetMs, () =>
      withXmlDiagnosticSink(IGNORE_XML_DIAGNOSTICS, () =>
        withXmlParseHardening({ refuseDoctype: true, maxElementDepth: maxXmlDepth }, () => withProjectionCache(run))));
  } catch (error) {
    const normalized = toComparisonError(error);
    throw errorDetail === 'redacted' ? redactComparisonError(normalized) : normalized;
  }
}

/**
 * What every public comparison entry point does around its work: parse
 * diagnostics never reach the console (the caller's stderr is not ours to
 * write to, and malformed input must not be noisy), and every error leaves
 * normalized to a comparison error family, redacted when the caller asked.
 */

import { IGNORE_XML_DIAGNOSTICS, withXmlDiagnosticSink } from '@usejunior/docx-core';
import { toComparisonError } from './errors.js';
import { redactComparisonError, type ComparisonErrorDetail } from './redaction.js';

export async function atComparisonBoundary<T>(
  run: () => Promise<T>,
  errorDetail: ComparisonErrorDetail | undefined = 'full',
): Promise<T> {
  try {
    return await withXmlDiagnosticSink(IGNORE_XML_DIAGNOSTICS, run);
  } catch (error) {
    const normalized = toComparisonError(error);
    throw errorDetail === 'redacted' ? redactComparisonError(normalized) : normalized;
  }
}

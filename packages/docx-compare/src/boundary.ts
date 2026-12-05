/**
 * What every public comparison entry point does around its work: parse
 * diagnostics never reach the console (the caller's stderr is not ours to
 * write to, and malformed input must not be noisy), and every error leaves
 * normalized to a comparison error family.
 */

import { IGNORE_XML_DIAGNOSTICS, withXmlDiagnosticSink } from '@usejunior/docx-core';
import { withComparisonErrors } from './errors.js';

export function atComparisonBoundary<T>(run: () => Promise<T>): Promise<T> {
  return withComparisonErrors(() => withXmlDiagnosticSink(IGNORE_XML_DIAGNOSTICS, run));
}

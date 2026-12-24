/**
 * `@usejunior/docx-compare/testing`: the library code that the package root does not export and
 * that tests in other workspace packages exercise directly (#1912). It is built but left out of
 * the published package, so an outside caller cannot import it, and
 * `npm run check:package-subpath-imports` keeps it out of production code.
 *
 * Export only names that another package uses. docx-compare's own tests import the modules directly.
 */
export { extractRoundTripComparisonText } from '../fieldComparisonSemantics.js';
export { AncillaryStorySafetyError } from '../tagged/ancillaryFieldSafety.js';
export {
  compareTexts,
  extractTextWithParagraphs,
  normalizeText,
} from '../tagged/trackChangesAcceptorAst.js';
export { parseDocumentXml } from '../tagged/xmlToWmlElement.js';

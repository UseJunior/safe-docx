/**
 * `@usejunior/docx-core/testing`: the test support that tests and scripts in other workspace
 * packages use. It is built but left out of the published package, so an outside caller cannot
 * import it (#1912), and `npm run check:package-subpath-imports` keeps it out of production code.
 *
 * Export only names that another package uses. docx-core's own tests import the modules directly.
 * Importing this entry must have no side effects: LibreOffice, Word and their locks start only
 * when a function is called. A new module behind it also goes into `files` in tsconfig.build.json.
 */
export {
  buildDocxFromBodyXml,
  buildDocxWithAncillaryParts,
  COMPLETE_PAGE_FIELD,
  completeField,
  fldChar,
  delInstrText,
  instrText,
  paragraphWithText,
  resultText,
} from './ooxml-fixtures.js';
export { buildDocxFromParts, buildSyntheticDocx } from '../integration/synthetic-docx-fixture.js';
export {
  probeSofficeUsable,
  resolveSoffice,
  runLibreOfficeOracle,
  type OracleJob,
} from '../integration/libreoffice-oracle.js';
// Library code that the package root does not export and that tests, scripts or benchmarks of
// other packages exercise directly (#1912).
export { FootnoteNumberingTracker, findReferencesInOrder } from '../footnotes.js';
export {
  createNumberingState,
  detectContinuationPattern,
  processNumberedParagraph,
} from '../numbering.js';
export type { ListLevelInfo } from '../core-types.js';
export { acceptChanges } from '../primitives/accept_changes.js';
export { rejectChanges } from '../primitives/reject_changes.js';
export { getComments } from '../primitives/comments.js';
export { WML_STRICT_NS } from '../primitives/conformance.js';
export { getFootnoteMarkersForParagraph } from '../primitives/document_view.js';
export { addFootnote, bootstrapFootnoteParts } from '../primitives/footnotes.js';
export { computeListLabelForParagraph } from '../primitives/numbering.js';
export { validateStructuralInsertion } from '../primitives/structural_validation.js';
export { getDirectContentElements, visibleLengthForEl } from '../primitives/text.js';
export { removeRepeatedNamespaceDeclarations } from '../primitives/xml.js';
export { createZipBuffer, readZipText } from '../primitives/zip.js';
export { escapeXmlAttr } from '../revisions/emit.js';
export { hash } from '../runtime/hash.js';
export {
  startOperationCounting,
  stopOperationCounting,
} from '../shared/diagnostics/operationCounters.js';
export { collectFieldStructureIssues, validateStrictFieldStructure } from '../shared/field-structure.js';
// Used by scripts/oracle/word/accept-reject.
export {
  applyToStoryParts,
  classifyOsascriptFailure,
  FIXED_ZIP_DATE,
  formatOracleReport,
  formatUnitLine,
  ORACLE_MODES,
  oracleExitCode,
  packageContentHash,
  projectDocx,
  runAcceptRejectOracle,
  withWordLock,
  WordAutomationError,
  wordContainerDataDir,
  wordOracleLockPath,
} from '../integration/word-accept-reject-oracle.js';

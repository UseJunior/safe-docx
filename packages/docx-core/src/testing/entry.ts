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

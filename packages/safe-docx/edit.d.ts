/**
 * Editing from code for callers who install only `@usejunior/safe-docx`: the
 * document, the tracked and checked edit, its errors, and the types that these
 * need (#1982). Every name is listed, so a new export of `@usejunior/docx-core`
 * does not become public here by accident. Keep the values in step with edit.js.
 */
export {
  DocxDocument,
  RevisionFidelityViolation,
  SafeDocxError,
  applyCheckedEdit,
  createRevisionContext,
  inferStartingRevisionIdState,
} from '@usejunior/docx-core';

export type {
  BodyPart,
  CheckedEdit,
  DocumentEdit,
  DocumentPart,
  FormatTextAtRangeParams,
  InsertParagraphParams,
  InsertParagraphResult,
  ParagraphRef,
  ReplaceTextAtRangeParams,
  ReplaceTextParams,
  ReplacementControls,
  ReplacementPart,
  RevisionContext,
  RevisionContextOptions,
  RevisionFidelityFailure,
  RevisionFidelityOptions,
  RevisionFidelitySide,
  RevisionIdState,
  SafeDocxErrorCode,
  StoredPart,
} from '@usejunior/docx-core';

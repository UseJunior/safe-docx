/**
 * touched_parts — the package part names a comment or footnote tool reports
 * as touched, to the AI-revision preflight and to the non-revision manifest.
 *
 * OPC names a part by its relationship from a source, not by its location:
 * the main document is whatever the package's officeDocument relationship
 * targets (Part 1 §11.3.10), and the comments and footnotes parts are
 * whatever the main document's relationships of those types target (Part 1
 * §11.3.2, §11.3.7).
 * Word writes `word/document.xml`, `word/comments.xml` and so on, but a
 * package may use any part names. A list of fixed names points the
 * preflight's relationship and content-type checks at parts that do not
 * exist in such a package (so the real parts go unchecked) and records the
 * wrong names in the save report. The names here come from the document's
 * resolved part paths instead; in a conventional package they are exactly
 * the fixed names the tools used before.
 *
 * Read them after the edit: a tool that creates the comments or footnotes
 * part learns its name only once the part exists.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 11.3.10
 * @see https://github.com/UseJunior/safe-docx/issues/1704
 */

import type { AiRevisionValidationTouchedContext, DocxDocument } from '@usejunior/docx-core';

/** The package content-types part, which has a fixed name at the package root. */
export const CONTENT_TYPES_PART_PATH = '[Content_Types].xml';

/**
 * Short names of `parts` for a manifest description: the last path segment,
 * which for a conventional package is the familiar `comments.xml` and so on.
 */
export function partFileNames(...parts: string[]): string {
  return parts.map((part) => part.slice(part.lastIndexOf('/') + 1)).join(', ');
}

/** Preflight context for an edit to the comment side parts. */
export function commentTouchedContext(doc: DocxDocument): AiRevisionValidationTouchedContext {
  const paths = doc.getPartPaths();
  return {
    relationshipParts: [paths.documentRels],
    sideParts: [paths.comments, paths.commentsExtended, paths.people],
  };
}

/** Preflight context for an edit to the footnotes part. */
export function footnoteTouchedContext(doc: DocxDocument): AiRevisionValidationTouchedContext {
  const paths = doc.getPartPaths();
  return {
    relationshipParts: [paths.documentRels],
    sideParts: [paths.footnotes],
  };
}

/**
 * Non-revision parts a root comment can change: the comment range
 * milestones in the main document, the comment side parts, and the
 * content-types and relationship registration made when comment parts are
 * created (listed whether or not they were, so the manifest never
 * under-reports a package mutation).
 */
export function rootCommentNonRevisionParts(doc: DocxDocument): string[] {
  const paths = doc.getPartPaths();
  return [paths.document, paths.comments, paths.commentsExtended, paths.people, CONTENT_TYPES_PART_PATH, paths.documentRels];
}

/**
 * Non-revision parts a threaded reply changes: the comment side parts, and
 * the main document when the reply's reference is written without tracking.
 */
export function replyCommentNonRevisionParts(doc: DocxDocument, untrackedReference: boolean): string[] {
  const paths = doc.getPartPaths();
  const sideParts = [paths.comments, paths.commentsExtended, paths.people];
  return untrackedReference ? [paths.document, ...sideParts] : sideParts;
}

/**
 * Non-revision parts a comment deletion changes: the comment side parts,
 * and the main document when range milestones, or references without
 * tracking, were removed from it.
 */
export function deleteCommentNonRevisionParts(doc: DocxDocument, bodyChanged: boolean): string[] {
  const paths = doc.getPartPaths();
  const sideParts = [paths.comments, paths.commentsExtended];
  return bodyChanged ? [paths.document, ...sideParts] : sideParts;
}

/**
 * Non-revision parts add_footnote can change: the footnotes part, and the
 * content-types and relationship registration made when it is created.
 */
export function footnoteNonRevisionParts(doc: DocxDocument): string[] {
  const paths = doc.getPartPaths();
  return [paths.footnotes, CONTENT_TYPES_PART_PATH, paths.documentRels];
}

import { SessionManager, getRevisionContextForSession } from '../session/manager.js';
import { errorCode, errorMessage } from "../error_utils.js";
import { resolveSessionForTool, mergeSessionResolutionMetadata } from './session_resolution.js';
import { ok, err, type ToolResponse } from './types.js';
import { DocxDocument, findUniqueSubstringMatch, SafeDocxError } from '@usejunior/docx-core';
import type { RevisionContext } from '@usejunior/docx-core/revisions';
import { preflightAiRevisionMutation } from './ai_revision_guard.js';
import { commentTouchedContext, partFileNames, replyCommentNonRevisionParts, rootCommentNonRevisionParts } from './touched_parts.js';

// Part lists come from the document's resolved part names (#1704), read
// after the edit so a comments part the edit created is named as created.
//
// Non-revision parts a *root* comment can mutate without a tracked-change
// wrapper. Unlike the body-story w:commentReference run (which is wrapped in
// w:ins, Table A), the w:commentRangeStart/End milestones are written to the
// main document part as structural markers and are NOT revision-wrapped
// (Word's own behavior; see SUPPORT.md Table A note), so the main document
// belongs in the list. The content-types and relationship parts are touched
// only when comment infrastructure is bootstrapped; they are declared
// conservatively so the manifest never under-reports a package mutation.
//
// A threaded reply has no range milestones. With tracking on, its
// w:commentReference run is wrapped in w:ins like a root comment's, so its
// non-revision writes are the side parts only (comments text +
// commentsExtended graph + people). Without tracking, that run is a
// non-revision write too, to the part that refers to the thread: the main
// document, or the notes part for a comment in a footnote or endnote.

export async function addComment(
  manager: SessionManager,
  params: {
    file_path?: string;
    target_paragraph_id?: string;
    anchor_text?: string;
    parent_comment_id?: number;
    author: string;
    text: string;
    initials?: string;
  },
): Promise<ToolResponse> {
  const resolved = await resolveSessionForTool(manager, params, { toolName: 'add_comment' });
  if (!resolved.ok) return resolved.response;
  const { session, metadata } = resolved;
  return await manager.mutateSession(session, async (session) => {
    const ctx = await getRevisionContextForSession(session);

    try {
      // Reply mode: parent_comment_id provided
      if (params.parent_comment_id != null) {
        const parentCommentId = params.parent_comment_id;
        const mutate = (doc: DocxDocument, activeCtx: RevisionContext | undefined) => doc.addCommentReply({
          parentCommentId,
          author: params.author,
          text: params.text,
          initials: params.initials,
        }, activeCtx);

        const revisionPreflight = await preflightAiRevisionMutation(
          session,
          ctx,
          async (doc, activeCtx) => { await mutate(doc, activeCtx); },
          commentTouchedContext,
        );
        if (revisionPreflight.blocked) return revisionPreflight.blocked;

        const result = await mutate(session.doc, ctx);
        manager.markEdited(session);
        // The reply's reference is tracked as w:ins when tracking is on.
        // Its text, author and thread link are side-part metadata (#122).
        const { referencePart } = result;
        const referenceNote = referencePart === null
          ? 'No part of the document has a reference to this thread, so the reply got none.'
          : ctx
            ? 'The w:commentReference run that Word needs for the reply is tracked separately as a w:ins revision.'
            : `The w:commentReference run that Word needs for the reply was written to ${referencePart} without tracking.`;
        const warnings = [
          ...revisionPreflight.warnings,
          ...(referencePart === null
            ? ['Word will not show this reply. The document has no reference to the comment it answers.']
            : []),
        ];
        manager.recordNonRevisionChange(session, {
          tool: 'add_comment',
          parts: replyCommentNonRevisionParts(session.doc, ctx ? null : referencePart),
          description: `Threaded reply to comment ${parentCommentId} written to comment side-story parts (${partFileNames(session.doc.getPartPaths().comments, session.doc.getPartPaths().commentsExtended, session.doc.getPartPaths().people)}). ${referenceNote}`,
        });
        return ok(mergeSessionResolutionMetadata({
          comment_id: result.commentId,
          parent_comment_id: result.parentCommentId,
          mode: 'reply',
          file_path: manager.normalizePath(session.originalPath),
          ...(warnings.length > 0 ? { warnings } : {}),
        }, metadata));
      }

      // Root comment mode: target_paragraph_id required
      if (!params.target_paragraph_id) {
        return err(
          'MISSING_PARAMETER',
          'Either target_paragraph_id (for root comments) or parent_comment_id (for replies) is required.',
          'Provide target_paragraph_id + optional anchor_text for root comments, or parent_comment_id for threaded replies.',
        );
      }

      const pid = params.target_paragraph_id;
      const pEl = session.doc.getParagraphElementById(pid);
      if (!pEl) {
        return err(
          'ANCHOR_NOT_FOUND',
          `Paragraph ID ${pid} not found in document`,
          'Use grep or read_file to find valid paragraph IDs.',
        );
      }

      let start = 0;
      let end: number;

      if (params.anchor_text) {
        // Find anchor_text within the paragraph
        const paraText = session.doc.getParagraphTextById(pid) ?? '';
        const match = findUniqueSubstringMatch(paraText, params.anchor_text);

        if (match.status === 'not_found') {
          return err(
            'TEXT_NOT_FOUND',
            `anchor_text '${params.anchor_text}' not found in paragraph ${pid}`,
            'Verify anchor_text is present in the target paragraph.',
          );
        }
        if (match.status === 'multiple') {
          return err(
            'MULTIPLE_MATCHES',
            `Found ${match.matchCount} matches for anchor_text in paragraph ${pid}`,
            'Provide more specific anchor_text for a unique match.',
          );
        }

        start = match.start;
        end = match.end;
      } else {
        // Anchor to entire paragraph
        const paraText = session.doc.getParagraphTextById(pid) ?? '';
        end = paraText.length;
      }

      const mutate = (doc: DocxDocument, activeCtx: RevisionContext | undefined) => doc.addComment({
        paragraphId: pid,
        start,
        end,
        author: params.author,
        text: params.text,
        initials: params.initials,
      }, activeCtx);

      const revisionPreflight = await preflightAiRevisionMutation(
        session,
        ctx,
        async (doc, activeCtx) => { await mutate(doc, activeCtx); },
        commentTouchedContext,
      );
      if (revisionPreflight.blocked) return revisionPreflight.blocked;

      const result = await mutate(session.doc, ctx);
      const warnings = [
        ...revisionPreflight.warnings,
        ...(result.widenedToContentControl
          ? ['The comment covers the whole content control, not only the requested text. The control holds only text, and Word accepts a comment only around it.']
          : []),
      ];

      manager.markEdited(session);
      // With tracking on, the body-story w:commentReference run is wrapped in w:ins (Table A), but
      // the comment body text, author metadata, and any comment-infrastructure
      // bootstrap are package-mutation side-part writes with no revision wrapper
      // (#122): record them in the non-revision manifest.
      manager.recordNonRevisionChange(session, {
        tool: 'add_comment',
        parts: rootCommentNonRevisionParts(session.doc),
        description: `Comment ${result.commentId}: body text and author metadata written to comment side parts (${partFileNames(session.doc.getPartPaths().comments, session.doc.getPartPaths().people)}), and w:commentRangeStart/End milestones written to ${session.doc.getPartPaths().document} as structural markers (not revision-wrapped). Comment infrastructure and its content-type/relationship registration are created when the package lacked them. ${ctx ? 'The body-story w:commentReference run is tracked separately as a w:ins revision.' : 'The body-story w:commentReference run was written without tracking.'}`,
      });
      return ok(mergeSessionResolutionMetadata({
        comment_id: result.commentId,
        anchor_paragraph_id: pid,
        anchor_text: params.anchor_text ?? null,
        mode: 'root',
        file_path: manager.normalizePath(session.originalPath),
        ...(warnings.length > 0 ? { warnings } : {}),
      }, metadata));
    } catch (e: unknown) {
      if (e instanceof SafeDocxError) return err(e.code, e.message, e.hint);
      return err('COMMENT_ERROR', errorMessage(e));
    }
  });
}

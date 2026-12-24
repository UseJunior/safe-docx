import { SessionManager, getRevisionContextForSession } from '../session/manager.js';
import { errorCode, errorMessage } from "../error_utils.js";
import { resolveSessionForTool, mergeSessionResolutionMetadata } from './session_resolution.js';
import { ok, err, type ToolResponse } from './types.js';
import { DocxDocument, OOXML } from '@usejunior/docx-core';
import type { RevisionContext } from '@usejunior/docx-core/revisions';
import { preflightAiRevisionMutation } from './ai_revision_guard.js';
import { commentTouchedContext, deleteCommentNonRevisionParts, partFileNames } from './touched_parts.js';

// A comment deletion is never a tracked change: the comment goes from the side
// parts, and its reference and range marks from the main document. Word cannot
// open a document that keeps the reference of a deleted comment in a w:del
// (#2085). The save report names the parts that changed (#1704). The main
// document is among them only when something was removed from it, which is
// counted rather than inferred: a reply can have no mark there (#1353).

function countCommentMarks(doc: DocxDocument): number {
  const documentXml = doc.getDocumentXmlClone();
  return ['commentRangeStart', 'commentRangeEnd', 'commentReference']
    .reduce((sum, name) => sum + documentXml.getElementsByTagNameNS(OOXML.W_NS, name).length, 0);
}

export async function deleteComment(
  manager: SessionManager,
  params: {
    file_path?: string;
    comment_id?: number;
  },
): Promise<ToolResponse> {
  const resolved = await resolveSessionForTool(manager, params, { toolName: 'delete_comment' });
  if (!resolved.ok) return resolved.response;
  const { session, metadata } = resolved;
  return await manager.mutateSession(session, async (session) => {
    const ctx = await getRevisionContextForSession(session);

    if (params.comment_id == null) {
      return err('MISSING_PARAMETER', 'comment_id is required.', 'Provide the comment ID to delete.');
    }

    try {
      const mutate = (doc: DocxDocument, activeCtx: RevisionContext | undefined) =>
        doc.deleteComment({ commentId: params.comment_id! }, activeCtx);

      const revisionPreflight = await preflightAiRevisionMutation(session, ctx, mutate, commentTouchedContext);
      if (revisionPreflight.blocked) return revisionPreflight.blocked;

      const marksBefore = countCommentMarks(session.doc);

      await mutate(session.doc, ctx);

      const marked = countCommentMarks(session.doc) < marksBefore;
      const paths = session.doc.getPartPaths();

      manager.markEdited(session);
      manager.recordNonRevisionChange(session, {
        tool: 'delete_comment',
        parts: deleteCommentNonRevisionParts(session.doc, marked),
        description: `Comment ${params.comment_id} and its threaded replies removed from comment side parts (${partFileNames(paths.comments, paths.commentsExtended)})${marked
          ? `, and their marks from ${paths.document}. This is not a tracked change.`
          : `. They had no marks in ${paths.document}, which is unchanged.`}`,
      });
      return ok(mergeSessionResolutionMetadata({
        comment_id: params.comment_id,
        file_path: manager.normalizePath(session.originalPath),
        message: 'The comment and its replies are deleted. This is not a tracked change: rejecting changes does not restore them.',
      }, metadata));
    } catch (e: unknown) {
      const msg = errorMessage(e);
      if (msg.includes('not found')) {
        return err('COMMENT_NOT_FOUND', msg, 'Use get_comments to list available comments.');
      }
      return err('COMMENT_ERROR', msg);
    }
  });
}

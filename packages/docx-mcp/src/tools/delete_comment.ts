import { SessionManager, getRevisionContextForSession } from '../session/manager.js';
import { errorCode, errorMessage } from "../error_utils.js";
import { resolveSessionForTool, mergeSessionResolutionMetadata } from './session_resolution.js';
import { ok, err, type ToolResponse } from './types.js';
import { DocxDocument, OOXML } from '@usejunior/docx-core';
import type { RevisionContext } from '@usejunior/docx-core/revisions';
import { preflightAiRevisionMutation } from './ai_revision_guard.js';
import { commentTouchedContext, deleteCommentNonRevisionParts, partFileNames } from './touched_parts.js';

// Non-revision parts a comment deletion mutates without a tracked-change
// wrapper, named from the document's resolved part names (#1704). Every
// deletion touches the comment side parts. When the deleted comments carried
// w:commentRangeStart/End milestones in the main document part
// (always for an anchored root; also for Word-authored replies and for an
// orphaned reply that kept its own markers), those milestones are removed as
// structural markers. The reference-run removal is tracked separately as
// w:del, or changes the main document directly when tracking is off. Both are
// measured from what was actually removed rather than inferred from tree
// position, so the manifest neither under-reports nor over-reports the main
// document (#1353: an orphaned reply can have nothing in the body to remove).

function countCommentBodyMarks(doc: DocxDocument): { milestones: number; references: number } {
  const documentXml = doc.getDocumentXmlClone();
  const count = (name: string) => documentXml.getElementsByTagNameNS(OOXML.W_NS, name).length;
  return { milestones: count('commentRangeStart') + count('commentRangeEnd'), references: count('commentReference') };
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

      const before = countCommentBodyMarks(session.doc);

      await mutate(session.doc, ctx);

      const after = countCommentBodyMarks(session.doc);
      const milestonesRemoved = after.milestones < before.milestones;
      // A tracked deletion keeps the reference inside w:del, so the count drops only without tracking.
      const untrackedReferenceRemoved = after.references < before.references;
      const paths = session.doc.getPartPaths();

      manager.markEdited(session);
      // The removed body-story w:commentReference run is wrapped in w:del (Table
      // A). Removing the comment/reply body text from the comments part and the reply
      // graph from commentsExtended.xml — and, for a root comment, the structural
      // w:commentRangeStart/End milestones from document.xml — is package-mutation
      // cleanup with no revision wrapper (#122): record it.
      manager.recordNonRevisionChange(session, {
        tool: 'delete_comment',
        parts: deleteCommentNonRevisionParts(session.doc, milestonesRemoved || untrackedReferenceRemoved),
        description: [
          `Comment ${params.comment_id} and its threaded replies removed from comment side parts (${partFileNames(paths.comments, paths.commentsExtended)}).`,
          milestonesRemoved
            ? `Their w:commentRangeStart/End milestones were removed from ${paths.document} as structural markers.`
            : 'The deleted comments had no body range markers.',
          untrackedReferenceRemoved
            ? `Their references were removed from ${paths.document} without tracking.`
            : 'The removal of any body-story reference is tracked separately as a w:del revision.',
        ].join(' '),
      });
      return ok(mergeSessionResolutionMetadata({
        comment_id: params.comment_id,
        file_path: manager.normalizePath(session.originalPath),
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

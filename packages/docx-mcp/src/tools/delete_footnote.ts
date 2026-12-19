import { SessionManager, getRevisionContextForSession } from '../session/manager.js';
import { errorCode, errorMessage } from "../error_utils.js";
import { resolveSessionForTool, mergeSessionResolutionMetadata } from './session_resolution.js';
import { ok, err, type ToolResponse } from './types.js';
import { DocxDocument } from '@usejunior/docx-core';
import type { RevisionContext } from '@usejunior/docx-core/revisions';
import { preflightAiRevisionMutation } from './ai_revision_guard.js';
import { footnoteTouchedContext } from './touched_parts.js';

export async function deleteFootnote(
  manager: SessionManager,
  params: {
    file_path?: string;
    note_id?: number;
  },
): Promise<ToolResponse> {
  const resolved = await resolveSessionForTool(manager, params, { toolName: 'delete_footnote' });
  if (!resolved.ok) return resolved.response;
  const { session, metadata } = resolved;
  return await manager.mutateSession(session, async (session) => {
    const ctx = await getRevisionContextForSession(session);

    if (params.note_id == null) {
      return err('MISSING_PARAMETER', 'note_id is required.', 'Provide the footnote ID to delete.');
    }

    try {
      const mutate = (doc: DocxDocument, activeCtx: RevisionContext | undefined) =>
        doc.deleteFootnote({ noteId: params.note_id! }, activeCtx);

      const revisionPreflight = await preflightAiRevisionMutation(session, ctx, mutate, footnoteTouchedContext);
      if (revisionPreflight.blocked) return revisionPreflight.blocked;

      await mutate(session.doc, ctx);

      manager.markEdited(session);
      return ok(mergeSessionResolutionMetadata({
        note_id: params.note_id,
        file_path: manager.normalizePath(session.originalPath),
      }, metadata));
    } catch (e: unknown) {
      const msg = errorMessage(e);
      if (msg.includes('reserved')) {
        return err('RESERVED_TYPE', msg, 'Reserved footnotes (separator, continuationSeparator) cannot be deleted.');
      }
      // A package with no footnotes part has no footnote to delete; the part
      // is wherever the main document's footnotes relationship points (#1704).
      if (msg.includes(`Missing file in .docx: ${session.doc.getPartPaths().footnotes}`)) {
        return err('NOTE_NOT_FOUND', `Footnote ID ${params.note_id} not found`, 'Use get_footnotes to list available footnotes.');
      }
      if (msg.includes('not found')) {
        return err('NOTE_NOT_FOUND', msg, 'Use get_footnotes to list available footnotes.');
      }
      return err('FOOTNOTE_ERROR', msg);
    }
  });
}

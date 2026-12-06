import { extractDefinitionRevisions, extractRevisions, type ParagraphRevision } from '@usejunior/docx-core';
import { errorMessage } from "../error_utils.js";
import { SessionManager } from '../session/manager.js';
import { resolveSessionForTool, mergeSessionResolutionMetadata } from './session_resolution.js';
import { ok, err, type ToolResponse } from './types.js';
import {
  collectRevisionScope,
  reportRevisionScope,
  summarizeRevisionScope,
  type RevisionScopeSummary,
} from './revision_scope.js';

export async function extractRevisions_tool(
  manager: SessionManager,
  params: {
    file_path?: string;
    offset?: number;
    limit?: number;
    include_definition_changes?: boolean;
  },
): Promise<ToolResponse> {
  const resolved = await resolveSessionForTool(manager, params, { toolName: 'extract_revisions' });
  if (!resolved.ok) return resolved.response;
  const { session, metadata } = resolved;

  // Validate limit
  const limit = params.limit ?? 50;
  if (typeof limit !== 'number' || limit < 1 || limit > 500) {
    return err('INVALID_LIMIT', `limit must be between 1 and 500, got ${limit}`, 'Provide a limit in the range 1–500.');
  }

  // Validate offset
  const offset = params.offset ?? 0;
  if (typeof offset !== 'number' || offset < 0) {
    return err('INVALID_OFFSET', `offset must be >= 0, got ${offset}`, 'Provide a non-negative offset.');
  }

  try {
    const includeDefinitions = params.include_definition_changes === true;

    // Check extraction cache (an entry without scope predates #1643: recompute)
    const cached = manager.getExtractionCache(session);
    let storyChanges: ParagraphRevision[];
    let definitionChanges: ParagraphRevision[];
    let scope: RevisionScopeSummary;

    if (cached?.scope && cached.definitionChanges) {
      storyChanges = cached.changes;
      definitionChanges = cached.definitionChanges;
      scope = cached.scope;
    } else {
      // Compute extraction from DOM clones of every story accept/reject sweep
      const revisionScope = await collectRevisionScope(session.doc);
      const comments = await session.doc.getComments();
      storyChanges = revisionScope.stories.flatMap((story) =>
        extractRevisions(story.doc, comments, { part: story.part, story: story.story ?? undefined }).changes,
      );
      const styles = revisionScope.definitions.find((d) => d.story === 'style_definitions');
      const numbering = revisionScope.definitions.find((d) => d.story === 'numbering_definitions');
      definitionChanges = extractDefinitionRevisions({ styles, numbering });
      scope = summarizeRevisionScope(revisionScope);
      // Cache the full result (definitions included) for pagination
      manager.setExtractionCache(session, storyChanges, { definitionChanges, scope });
    }
    const allChanges = includeDefinitions ? [...storyChanges, ...definitionChanges] : storyChanges;

    // Apply pagination
    const totalChanges = allChanges.length;
    const page = allChanges.slice(offset, offset + limit);
    const hasMore = offset + limit < totalChanges;

    return ok(mergeSessionResolutionMetadata({
      changes: page,
      total_changes: totalChanges,
      has_more: hasMore,
      ...reportRevisionScope(scope, includeDefinitions),
      edit_revision: session.editRevision,
      file_path: manager.normalizePath(session.originalPath),
    }, metadata));
  } catch (e: unknown) {
    return err('EXTRACTION_ERROR', errorMessage(e));
  }
}

import { listNumberingPropertyChanges, listStylePropertyChanges } from '@usejunior/docx-core';

import { SessionManager } from '../session/manager.js';
import { errorMessage } from "../error_utils.js";
import { collectRevisionScope, reportRevisionScope } from './revision_scope.js';
import { mergeSessionResolutionMetadata, resolveSessionForTool } from './session_resolution.js';
import { err, ok, type ToolResponse } from './types.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const TRACKED_CHANGE_LOCALS = ['ins', 'del', 'moveFrom', 'moveTo'] as const;
const PROPERTY_CHANGE_LOCALS = [
  'rPrChange', 'pPrChange', 'sectPrChange',
  'tblPrChange', 'trPrChange', 'tcPrChange',
] as const;

type TrackedChangeMarkerStats = {
  total_markers: number;
  content_markers: number;
  property_markers: number;
  insertions: number;
  deletions: number;
  move_from: number;
  move_to: number;
  rpr_changes: number;
  ppr_changes: number;
  sectpr_changes: number;
  tblpr_changes: number;
  trpr_changes: number;
  tcpr_changes: number;
};

function emptyStats(): TrackedChangeMarkerStats {
  return {
    total_markers: 0,
    content_markers: 0,
    property_markers: 0,
    insertions: 0,
    deletions: 0,
    move_from: 0,
    move_to: 0,
    rpr_changes: 0,
    ppr_changes: 0,
    sectpr_changes: 0,
    tblpr_changes: 0,
    trpr_changes: 0,
    tcpr_changes: 0,
  };
}

/**
 * Count the revision markers of one story: under `w:body` for the main
 * document, under the root element for a header, footer, notes, comments or
 * glossary part.
 */
function countMarkers(doc: Document): TrackedChangeMarkerStats {
  const isMainDocument = doc.documentElement?.namespaceURI === W_NS && doc.documentElement.localName === 'document';
  const root = isMainDocument
    ? doc.getElementsByTagNameNS(W_NS, 'body').item(0) as Element | null
    : doc.documentElement;
  if (!root) return emptyStats();

  const countByLocal = (localName: string): number => root.getElementsByTagNameNS(W_NS, localName).length;

  const contentCounts = {
    insertions: countByLocal(TRACKED_CHANGE_LOCALS[0]),
    deletions: countByLocal(TRACKED_CHANGE_LOCALS[1]),
    move_from: countByLocal(TRACKED_CHANGE_LOCALS[2]),
    move_to: countByLocal(TRACKED_CHANGE_LOCALS[3]),
  };

  const propertyCounts = {
    rpr_changes: countByLocal(PROPERTY_CHANGE_LOCALS[0]),
    ppr_changes: countByLocal(PROPERTY_CHANGE_LOCALS[1]),
    sectpr_changes: countByLocal(PROPERTY_CHANGE_LOCALS[2]),
    tblpr_changes: countByLocal(PROPERTY_CHANGE_LOCALS[3]),
    trpr_changes: countByLocal(PROPERTY_CHANGE_LOCALS[4]),
    tcpr_changes: countByLocal(PROPERTY_CHANGE_LOCALS[5]),
  };

  const content_markers = Object.values(contentCounts).reduce((sum, value) => sum + value, 0);
  const property_markers = Object.values(propertyCounts).reduce((sum, value) => sum + value, 0);

  return {
    total_markers: content_markers + property_markers,
    content_markers,
    property_markers,
    ...contentCounts,
    ...propertyCounts,
  };
}

/**
 * Count the property-change records of a definition part that accept/reject
 * resolve. They are all property markers, keyed by the container they revise.
 */
function countDefinitionMarkers(containers: ReadonlyArray<'pPr' | 'rPr' | 'trPr' | 'tcPr'>): TrackedChangeMarkerStats {
  const stats = emptyStats();
  for (const container of containers) {
    if (container === 'pPr') stats.ppr_changes++;
    else if (container === 'rPr') stats.rpr_changes++;
    else if (container === 'trPr') stats.trpr_changes++;
    else stats.tcpr_changes++;
  }
  stats.property_markers = containers.length;
  stats.total_markers = containers.length;
  return stats;
}

function addStats(total: TrackedChangeMarkerStats, part: TrackedChangeMarkerStats): void {
  for (const key of Object.keys(total) as Array<keyof TrackedChangeMarkerStats>) {
    total[key] += part[key];
  }
}

export async function hasTrackedChanges_tool(
  manager: SessionManager,
  params: { file_path?: string; include_definition_changes?: boolean },
): Promise<ToolResponse> {
  try {
    const resolved = await resolveSessionForTool(manager, params, { toolName: 'has_tracked_changes' });
    if (!resolved.ok) return resolved.response;
    const { session, metadata } = resolved;

    const includeDefinitions = params.include_definition_changes === true;
    const revisionScope = await collectRevisionScope(session.doc);
    const marker_stats = emptyStats();
    const parts_with_changes: Array<{ part: string; story: string | null; total_markers: number }> = [];
    const record = (part: string, story: string | null, stats: TrackedChangeMarkerStats): void => {
      addStats(marker_stats, stats);
      if (stats.total_markers > 0) parts_with_changes.push({ part, story, total_markers: stats.total_markers });
    };

    for (const story of revisionScope.stories) {
      record(story.part, story.story, countMarkers(story.doc));
    }
    if (includeDefinitions) {
      for (const definition of revisionScope.definitions) {
        const containers = definition.story === 'style_definitions'
          ? listStylePropertyChanges(definition.doc).map((c) => c.containerName)
          : listNumberingPropertyChanges(definition.doc).map((c) => c.containerName);
        record(definition.part, definition.story, countDefinitionMarkers(containers));
      }
    }

    return ok(mergeSessionResolutionMetadata({
      file_path: manager.normalizePath(session.originalPath),
      edit_revision: session.editRevision,
      has_tracked_changes: marker_stats.total_markers > 0,
      ...reportRevisionScope(revisionScope, includeDefinitions),
      parts_with_changes,
      marker_stats,
    }, metadata));
  } catch (e: unknown) {
    return err('TRACKED_CHANGES_CHECK_ERROR', errorMessage(e));
  }
}

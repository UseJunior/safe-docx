import { listNumberingPropertyChanges, listStylePropertyChanges } from '@usejunior/docx-core';

import { SessionManager } from '../session/manager.js';
import { errorMessage } from "../error_utils.js";
import { collectRevisionScope, reportRevisionScope } from './revision_scope.js';
import { mergeSessionResolutionMetadata, resolveSessionForTool } from './session_resolution.js';
import { err, ok, type ToolResponse } from './types.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/**
 * Revision markers counted in a content story, keyed by the stat each one
 * feeds: the element kinds the accept/reject sweeps resolve (#1643), so a
 * story is never reported clean while accept_changes would still change it.
 * `w:numberingChange` is left out because accept/reject do not resolve it.
 */
const CONTENT_MARKERS = [
  ['ins', 'insertions'],
  ['del', 'deletions'],
  ['moveFrom', 'move_from'],
  ['moveTo', 'move_to'],
  ['cellIns', 'cell_insertions'],
  ['cellDel', 'cell_deletions'],
  ['customXmlInsRangeStart', 'custom_xml_range_revisions'],
  ['customXmlDelRangeStart', 'custom_xml_range_revisions'],
  ['customXmlMoveFromRangeStart', 'custom_xml_range_revisions'],
  ['customXmlMoveToRangeStart', 'custom_xml_range_revisions'],
] as const;
const PROPERTY_MARKERS = [
  ['rPrChange', 'rpr_changes'],
  ['pPrChange', 'ppr_changes'],
  ['sectPrChange', 'sectpr_changes'],
  ['tblPrChange', 'tblpr_changes'],
  ['trPrChange', 'trpr_changes'],
  ['tcPrChange', 'tcpr_changes'],
  ['tblGridChange', 'tblgrid_changes'],
  ['tblPrExChange', 'tblprex_changes'],
  ['cellMerge', 'cell_merges'],
] as const;

type ContentStat = typeof CONTENT_MARKERS[number][1];
type PropertyStat = typeof PROPERTY_MARKERS[number][1];
type TrackedChangeMarkerStats = {
  total_markers: number;
  content_markers: number;
  property_markers: number;
} & Record<ContentStat | PropertyStat, number>;

function emptyStats(): TrackedChangeMarkerStats {
  const stats = { total_markers: 0, content_markers: 0, property_markers: 0 } as TrackedChangeMarkerStats;
  for (const [, key] of [...CONTENT_MARKERS, ...PROPERTY_MARKERS]) stats[key] = 0;
  return stats;
}

/**
 * Count the revision markers of one story: under `w:body` for the main
 * document, under the root element for a header, footer, notes, comments or
 * glossary part.
 */
function countMarkers(doc: Document): TrackedChangeMarkerStats {
  const stats = emptyStats();
  const isMainDocument = doc.documentElement?.namespaceURI === W_NS && doc.documentElement.localName === 'document';
  const root = isMainDocument
    ? doc.getElementsByTagNameNS(W_NS, 'body').item(0) as Element | null
    : doc.documentElement;
  if (!root) return stats;

  const countByLocal = (localName: string): number => root.getElementsByTagNameNS(W_NS, localName).length;
  for (const [local, key] of CONTENT_MARKERS) {
    const n = countByLocal(local);
    stats[key] += n;
    stats.content_markers += n;
  }
  for (const [local, key] of PROPERTY_MARKERS) {
    const n = countByLocal(local);
    stats[key] += n;
    stats.property_markers += n;
  }
  stats.total_markers = stats.content_markers + stats.property_markers;
  return stats;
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
    // The snapshot spans awaits: retake it until the edit revision holds
    // still across it, and report the revision it was taken at.
    let revision: number;
    let revisionScope: Awaited<ReturnType<typeof collectRevisionScope>>;
    let attempts = 0;
    do {
      revision = session.editRevision;
      revisionScope = await collectRevisionScope(session.doc);
    } while (session.editRevision !== revision && ++attempts < 3);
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
      edit_revision: revision,
      has_tracked_changes: marker_stats.total_markers > 0,
      ...reportRevisionScope(revisionScope, includeDefinitions),
      parts_with_changes,
      marker_stats,
    }, metadata));
  } catch (e: unknown) {
    return err('TRACKED_CHANGES_CHECK_ERROR', errorMessage(e));
  }
}

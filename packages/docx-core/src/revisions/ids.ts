import { OOXML } from '../primitives/namespaces.js';
import { REVISION_ID_ELEMENT_NAME_SET } from './vocabulary.js';

/**
 * State for allocating monotonically increasing revision IDs.
 *
 * `moveRangeIds` exists so comparison-time emitters can reserve paired source
 * and destination IDs for move ranges while sharing the same counter.
 */
export interface RevisionIdState {
  nextId: number;
  moveRangeIds: Map<string, { sourceRangeId: number; destRangeId: number }>;
}

/**
 * Create a revision ID allocator.
 *
 * @param startId - First ID to allocate. Defaults to `1`.
 */
export function createRevisionIdState(startId: number = 1): RevisionIdState {
  return {
    nextId: startId,
    moveRangeIds: new Map(),
  };
}

/**
 * Allocate the next revision ID from a shared state object.
 */
export function allocateRevisionId(state: RevisionIdState): number {
  return state.nextId++;
}

/**
 * Seed above revision-bearing IDs across the supplied stories. Other w:id
 * spaces (comments, notes, bookmarks) do not reserve revision identifiers.
 * This does not rewrite or split logical revisions; see the #926 policy.
 */
export function inferStartingRevisionIdState(...docs: Document[]): RevisionIdState {
  let maxId = 0;
  for (const doc of docs) {
    for (const node of Array.from(doc.getElementsByTagName('*'))) {
      if (!REVISION_ID_ELEMENT_NAME_SET.has(node.localName ?? '')) continue;
      if (node.namespaceURI && node.namespaceURI !== OOXML.W_NS) continue;
      const raw = node.getAttributeNS(OOXML.W_NS, 'id')
        ?? node.getAttribute('w:id') ?? node.getAttribute('id');
      const value = raw === null ? NaN : Number.parseInt(raw, 10);
      if (Number.isFinite(value) && value > maxId) maxId = value;
    }
  }
  return createRevisionIdState(maxId + 1);
}

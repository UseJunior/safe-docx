/**
 * reject_changes — reject all tracked changes in a OOXML document body.
 *
 * Restores the document for the supported revision subset by:
 * - Removing w:ins elements AND their content (insertions undone)
 * - Unwrapping w:del elements and converting w:delText → w:t (deletions restored)
 * - Unwrapping w:moveFrom (keep at original position), removing w:moveTo and content
 * - Restoring original properties from *PrChange records
 * - Preserving cross-paragraph bookmark boundaries when resolving inserted paragraph marks
 * - Stripping paragraph-level revision markers, merging a paragraph whose
 *   mark was a tracked insertion into the following paragraph
 * - Stripping rsidDel attributes
 *
 * Numbering, custom XML, and extension
 * conflict records are not semantically resolved here; see the advanced
 * revision classification manifest.
 *
 * Operates on the W3C DOM (`@xmldom/xmldom`).
 */

import { resolveTableCellRevisions } from './table_cell_revisions.js';
import { OOXML } from './namespaces.js';
import { hyperlinksWithContent, removeEmptiedHyperlinks } from './emptied_hyperlinks.js';
import { resolveCustomXmlRangeRevisions } from './custom_xml_range_revisions.js';
import { removeResolvedRowMarker, removeTableRowAndEmptyTable } from './table_rows.js';
import { RANGE_MARKUP_BLOCK_SIBLING_LOCALS, canSafelyRemoveEmptyParagraph } from './paragraph_structure.js';
import { carryHeaderFooterRefsFromRemovedBoundary } from './section_boundary_references.js';
import { retainLeadingParagraphFormatting, isEmptyParagraphFormattingRun, removeEmptyParagraphMarkProperties } from './paragraph_merge_formatting.js';
import type { RevisionFilter } from './accept_changes.js';

const W_NS = OOXML.W_NS;

const ACCEPT_ALL: RevisionFilter = () => true;

/** True iff `el` has an ancestor element with the given WordprocessingML local name. */
function hasWAncestor(el: Node, localName: string): boolean {
  let cur: Node | null = el.parentNode;
  while (cur) {
    if (
      cur.nodeType === 1 &&
      (cur as Element).namespaceURI === W_NS &&
      (cur as Element).localName === localName
    ) {
      return true;
    }
    cur = cur.parentNode;
  }
  return false;
}

export type RejectChangesResult = {
  insertionsRemoved: number;
  deletionsRestored: number;
  movesReverted: number;
  propertyChangesReverted: number;
  /**
   * Compatibility field. Supported row-level markers are resolved and report 0.
   */
  unresolvedRowRevisions: number;
};

/**
 * Rename each `w:delInstrText` whose `w:del` wrapper was just unwrapped back to
 * `w:instrText`, with the same selection rule as the `w:delText` → `w:t`
 * rename. A deleted complex field (begin, instruction, end) comes back with
 * its instruction: left as `w:delInstrText` outside a `w:del`, the restored
 * field would be an empty shell with no instruction (issue #1082).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.13
 * @see https://github.com/UseJunior/safe-docx/issues/1082
 */
function restoreDeletedInstructionText(doc: Document, root: Element, selective: boolean): void {
  const deletedInstructions = collectByLocalName(root, 'delInstrText').filter(
    (el) => !hasWAncestor(el, 'del') && (!selective || !hasWAncestor(el, 'moveFrom')),
  );
  for (const deleted of deletedInstructions) {
    const parent = deleted.parentNode;
    if (!parent) continue;
    const instr = doc.createElementNS(W_NS, 'w:instrText');
    for (const child of Array.from(deleted.childNodes)) instr.appendChild(child);
    const xmlSpace = deleted.getAttributeNS('http://www.w3.org/XML/1998/namespace', 'space')
      ?? deleted.getAttribute('xml:space');
    if (xmlSpace) {
      instr.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', xmlSpace);
    }
    parent.replaceChild(instr, deleted);
  }
}

// ── DOM helpers (internal) ──────────────────────────────────────────

function isW(node: Node, localName: string): node is Element {
  return (
    node.nodeType === 1 &&
    (node as Element).namespaceURI === W_NS &&
    (node as Element).localName === localName
  );
}

function getDepth(node: Node): number {
  let depth = 0;
  let cur: Node | null = node.parentNode;
  while (cur) {
    depth++;
    cur = cur.parentNode;
  }
  return depth;
}

function collectByLocalName(container: Document | Element, localName: string): Element[] {
  return Array.from(container.getElementsByTagNameNS(W_NS, localName));
}

/**
 * True iff this element is a row-level revision marker — a `w:ins`/`w:del`
 * whose direct parent is `w:trPr`.
 *
 * These describe the ROW rather than wrapping a span of content:
 * `w:tr > w:trPr > w:ins` marks the row itself as inserted and
 * `w:tr > w:trPr > w:del` marks it as deleted. A sweep that matches on local
 * name alone cannot tell them apart from the content wrappers, and removing one
 * strips the `w:id`/`w:author`/`w:date` evidence while leaving the `w:tr` it
 * described in the document.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/845
 */
function isRowPropertyRevisionMarker(el: Element): boolean {
  const parent = el.parentNode;
  return parent !== null && isW(parent, 'trPr');
}

/**
 * Pass 1: Row topology (cells resolve after property snapshots settle).
 * Resolve row topology before paragraph-mark analysis, mirroring Word's
 * accept/reject semantics for direct w:trPr row revision markers.
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 */
function resolveTableRowRevisionsPass(
  root: Element,
  filter: RevisionFilter,
): { insertions: number; deletions: number } {
  let insertions = 0;
  let deletions = 0;
  for (const marker of collectByLocalName(root, 'ins').filter(filter).filter(isRowPropertyRevisionMarker)) {
    const row = marker.parentNode?.parentNode;
    if (row?.parentNode && isW(row as Element, 'tr')) {
      removeTableRowAndEmptyTable(root, row as Element);
      insertions++;
    }
  }
  for (const marker of collectByLocalName(root, 'del').filter(filter).filter(isRowPropertyRevisionMarker)) {
    removeResolvedRowMarker(marker);
    deletions++;
  }
  return { insertions, deletions };
}

function removeAllByLocalName(
  container: Document | Element,
  localName: string,
  filter: RevisionFilter = ACCEPT_ALL,
  exclude?: (el: Element) => boolean,
): number {
  const elements = collectByLocalName(container, localName).filter(filter);
  let count = 0;
  for (const el of elements) {
    if (exclude?.(el)) continue;
    if (el.parentNode) {
      el.parentNode.removeChild(el);
      count++;
    }
  }
  return count;
}

function unwrapAllByLocalName(
  container: Document | Element,
  localName: string,
  filter: RevisionFilter = ACCEPT_ALL,
): number {
  const elements = collectByLocalName(container, localName).filter(filter);
  // Sort deepest-first to handle nested wrappers correctly
  elements.sort((a, b) => getDepth(b) - getDepth(a));
  let count = 0;
  for (const el of elements) {
    const parent = el.parentNode;
    if (!parent) continue;
    while (el.firstChild) {
      parent.insertBefore(el.firstChild, el);
    }
    parent.removeChild(el);
    count++;
  }
  return count;
}

/**
 * Check if a paragraph has a paragraph-level revision marker the filter selects.
 * Pattern: w:p > w:pPr > w:rPr > w:ins (or w:del)
 */
function paragraphHasParaMarker(
  p: Element,
  markerLocalName: string,
  filter: RevisionFilter = ACCEPT_ALL,
): boolean {
  for (let i = 0; i < p.childNodes.length; i++) {
    const child = p.childNodes[i]!;
    if (!isW(child, 'pPr')) continue;
    for (let j = 0; j < child.childNodes.length; j++) {
      const pPrChild = child.childNodes[j]!;
      if (!isW(pPrChild, 'rPr')) continue;
      for (let k = 0; k < pPrChild.childNodes.length; k++) {
        const rPrChild = pPrChild.childNodes[k]!;
        if (isW(rPrChild, markerLocalName) && filter(rPrChild)) return true;
      }
    }
  }
  return false;
}

// Property change element local names
const PR_CHANGE_LOCALS = [
  'rPrChange', 'pPrChange', 'sectPrChange',
  'tblPrChange', 'trPrChange', 'tcPrChange', 'tblGridChange', 'tblPrExChange',
];

// EG_ParaRPrTrackChanges (wml.xsd): the paragraph-mark revision markers that
// lead a CT_ParaRPr, in schema order.
const PARA_MARK_REVISION_LOCALS = ['ins', 'del', 'moveFrom', 'moveTo'] as const;

/** True iff `rPr` is a paragraph mark's run properties (w:pPr > w:rPr). */
function isParagraphMarkRunProperties(rPr: Element): boolean {
  return rPr.parentNode !== null && isW(rPr.parentNode, 'pPr');
}

/**
 * Restore a paragraph mark's run properties from a rejected `w:rPrChange`
 * snapshot without discarding the mark's own revision markers.
 *
 * CT_ParaRPr leads with the EG_ParaRPrTrackChanges markers (`w:ins`, `w:del`,
 * `w:moveFrom`, `w:moveTo`) before the run-property base group. A marker
 * records a revision to the paragraph BREAK and is independent of the mark's
 * formatting history, so a selective reject of the formatting change alone
 * must leave an unselected marker byte-untouched. Selected markers were
 * already resolved by the earlier phases, so every marker still on the live
 * element is a survivor to carry across. The CT_ParaRPrOriginal snapshot may
 * itself carry a marker; the live element is the current record and wins that
 * slot, and the result keeps the schema order. A snapshot-less change (the
 * schema requires one) restores an empty base group but still keeps the
 * survivors.
 *
 * Returns null when nothing remains to restore, so the caller removes the
 * live element as before.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
 * @see https://github.com/UseJunior/safe-docx/issues/991
 */
function restoreParagraphMarkRunProperties(
  doc: Document,
  live: Element,
  snapshot: Element | null,
): Element | null {
  const restored = snapshot
    ? snapshot.cloneNode(true) as Element
    : doc.createElementNS(W_NS, 'w:rPr');
  const markerOf = (el: Element, name: string): Element | undefined =>
    Array.from(el.childNodes).find((node): node is Element => isW(node, name));
  const markers: Element[] = [];
  for (const name of PARA_MARK_REVISION_LOCALS) {
    const survivor = markerOf(live, name);
    const fromSnapshot = markerOf(restored, name);
    if (fromSnapshot) restored.removeChild(fromSnapshot);
    const kept = survivor ? survivor.cloneNode(true) as Element : fromSnapshot;
    if (kept) markers.push(kept);
  }
  if (!snapshot && markers.length === 0) return null;
  for (const marker of markers.reverse()) {
    restored.insertBefore(marker, restored.firstChild);
  }
  return restored;
}

/**
 * Find the next sibling paragraph a paragraph-mark revision can merge into,
 * skipping block-level range/annotation markers. Returns null when the next
 * block is not a paragraph (table, sdt, sectPr, end of parent).
 */
function findFollowingSiblingParagraph(p: Element): Element | null {
  let sibling: Node | null = p.nextSibling;
  while (sibling) {
    if (sibling.nodeType === 1) {
      if (isW(sibling, 'p')) return sibling;
      const el = sibling as Element;
      if (el.namespaceURI === W_NS && RANGE_MARKUP_BLOCK_SIBLING_LOCALS.has(el.localName ?? '')) {
        sibling = sibling.nextSibling;
        continue;
      }
      return null;
    }
    sibling = sibling.nextSibling;
  }
  return null;
}

/** True iff the paragraph still holds content beyond w:pPr and bare annotation markers. */
function paragraphHasContent(p: Element, forFormatting = false): boolean {
  for (let i = 0; i < p.childNodes.length; i++) {
    const child = p.childNodes[i]!;
    if (child.nodeType !== 1) continue;
    if (isW(child, 'pPr')) continue;
    const el = child as Element;
    if (forFormatting && isEmptyParagraphFormattingRun(el)) continue;
    if (el.namespaceURI === W_NS && RANGE_MARKUP_BLOCK_SIBLING_LOCALS.has(el.localName ?? '')) continue;
    return true;
  }
  return false;
}

/**
 * Resolve a paragraph whose paragraph MARK revision was applied (inserted mark
 * rejected): the inserted paragraph break disappears, so the paragraph's
 * surviving content merges into the FOLLOWING paragraph. Leading surviving
 * content retains its base formatting. If only following content survives,
 * following formatting wins; an all-empty rejected split retains the leading
 * formatting. These choices are independently reader-characterized.
 *
 * The revision targets only the mark, never the paragraph's contents, so the
 * contents must not be dropped wholesale (they disappear only via their own
 * run-level w:ins wrappers). When no following sibling paragraph exists (last
 * block, or the next block is a table), there is no break to remove into:
 * content-bearing paragraphs are kept, and emptied ones are removed only where
 * removal keeps the parent structurally valid (canSafelyRemoveEmptyParagraph).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 * @see https://github.com/UseJunior/safe-docx/issues/431
 */
function resolveParagraphMarkRevision(p: Element): void {
  const parent = p.parentNode;
  if (!parent) return;

  const target = findFollowingSiblingParagraph(p);
  if (!target) {
    removeEmptyParagraphMarkProperties(p);
    if (!paragraphHasContent(p) && canSafelyRemoveEmptyParagraph(p)) {
      carryHeaderFooterRefsFromRemovedBoundary(p);
      parent.removeChild(p);
    }
    return;
  }

  if (paragraphHasContent(p, true) || !paragraphHasContent(target, true)) retainLeadingParagraphFormatting(p, target);

  // Insertion point: before the target's first non-pPr child (the merged
  // content precedes the target's own content in document order).
  let ref: Node | null = null;
  for (let i = 0; i < target.childNodes.length; i++) {
    const c = target.childNodes[i]!;
    if (c.nodeType === 1 && isW(c as Element, 'pPr')) continue;
    ref = c;
    break;
  }

  const toMove: Node[] = [];
  for (let i = 0; i < p.childNodes.length; i++) {
    const c = p.childNodes[i]!;
    if (c.nodeType === 1 && isW(c as Element, 'pPr')) continue;
    toMove.push(c);
  }
  for (const c of toMove) {
    target.insertBefore(c, ref);
  }
  // The paragraph's own section boundary, if any, leaves with its mark (#1144).
  carryHeaderFooterRefsFromRemovedBoundary(p);
  parent.removeChild(p);
}

/**
 * Relocate orphaned bookmarks from a paragraph being removed to an
 * adjacent kept paragraph. This preserves cross-paragraph bookmark boundaries.
 */
function relocateBookmarks(p: Element, paragraphsToRemove: ReadonlySet<Element>): void {
  const parent = p.parentNode;
  if (!parent) return;

  // Find an adjacent kept paragraph (prefer next, fallback to previous)
  let target: Element | null = null;
  let sibling: Node | null = p.nextSibling;
  while (sibling) {
    if (sibling.nodeType === 1 && isW(sibling as Element, 'p') && !paragraphsToRemove.has(sibling as Element)) {
      target = sibling as Element;
      break;
    }
    sibling = sibling.nextSibling;
  }
  if (!target) {
    sibling = p.previousSibling;
    while (sibling) {
      if (sibling.nodeType === 1 && isW(sibling as Element, 'p') && !paragraphsToRemove.has(sibling as Element)) {
        target = sibling as Element;
        break;
      }
      sibling = sibling.previousSibling;
    }
  }
  if (!target) return;

  // Move bookmarkStart/bookmarkEnd elements that are direct children of the
  // paragraph — but only when the paragraph will NOT merge into a following
  // paragraph. The Phase-G merge carries direct children in document order;
  // pre-relocating them here would reorder bookmark boundaries relative to the
  // surviving untracked content. Without a merge target the paragraph may be
  // removed outright, so the markers must be rescued.
  const toMove: Element[] = [];
  if (!findFollowingSiblingParagraph(p)) {
    for (let i = 0; i < p.childNodes.length; i++) {
      const child = p.childNodes[i]!;
      if (child.nodeType !== 1) continue;
      const el = child as Element;
      if (isW(el, 'bookmarkStart') || isW(el, 'bookmarkEnd')) {
        toMove.push(el);
      }
    }
  }

  // Also check sibling bookmarks that actually ENVELOP this paragraph
  // (sibling-style: <bookmarkStart/><p/><bookmarkEnd/>). Merely moving every
  // consecutive bookmark beside the paragraph corrupts adjacent, unrelated
  // Safe DOCX paragraph anchors—for example, a deleted source paragraph may
  // leave its empty start/end pair immediately after an inserted paragraph.
  // A sibling bookmark belongs to this paragraph only when the start on the
  // left and end on the right share the same w:id.
  const precedingStarts = new Map<string, Element>();
  let prev: Node | null = p.previousSibling;
  while (prev) {
    if (prev.nodeType === 1) {
      const el = prev as Element;
      if (isW(el, 'bookmarkStart')) {
        const id = el.getAttributeNS(W_NS, 'id') ?? el.getAttribute('w:id');
        if (id !== null) precedingStarts.set(id, el);
        prev = prev.previousSibling;
        continue;
      }
      break;
    }
    prev = prev.previousSibling;
  }
  const followingEnds = new Map<string, Element>();
  let next: Node | null = p.nextSibling;
  while (next) {
    if (next.nodeType === 1) {
      const el = next as Element;
      if (isW(el, 'bookmarkEnd')) {
        const id = el.getAttributeNS(W_NS, 'id') ?? el.getAttribute('w:id');
        if (id !== null) followingEnds.set(id, el);
        next = next.nextSibling;
        continue;
      }
      break;
    }
    next = next.nextSibling;
  }
  for (const [id, start] of precedingStarts) {
    const end = followingEnds.get(id);
    if (end) toMove.push(start, end);
  }

  const firstNonPPr = Array.from(target.childNodes).find(
    (n) => !(n.nodeType === 1 && isW(n as Element, 'pPr')),
  ) ?? null;
  for (const bm of toMove) {
    // Insert at the beginning of the target paragraph (after pPr if present)
    if (bm.parentNode) bm.parentNode.removeChild(bm);
    target.insertBefore(bm, firstNonPPr);
  }
}

// ── Ordered private passes ────────────────────────────────────────────
/**
 * Pass 2: Paragraph marks identification
 * Identify inserted or moved-to paragraph marks and paragraph-local bookmark
 * endpoint candidates.
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 */
function identifyParagraphMarkRevisionsPass(
  root: Element,
  filter: RevisionFilter,
): {
  markInsertedParagraphs: Set<Element>;
  removedMoveToBookmarkIds: Set<string>;
  resolvedMarkProperties: Element[];
} {
  const markInsertedParagraphs = new Set<Element>();
  const removedMoveToBookmarkIds = new Set<string>();
  const allParagraphs = collectByLocalName(root, 'p');
  const resolvedMarkProperties = allParagraphs.filter(p =>
    ['ins', 'del', 'moveFrom', 'moveTo', 'rPrChange'].some(kind => paragraphHasParaMarker(p, kind, filter)));

  for (const p of allParagraphs) {
    // A paragraph-mark insertion (w:p > w:pPr > w:rPr > w:ins) means the
    // paragraph BREAK was inserted — rejecting it merges the paragraph into the
    // following one (resolveParagraphMarkRevision); the contents disappear only
    // via their own run-level w:ins wrappers.
    // We deliberately do NOT touch a paragraph based on content ("all runs inside
    // w:ins/w:moveTo"): a run-level insertion under an untracked mark means text was
    // inserted into a pre-existing paragraph, which Word/LibreOffice keep (empty) on
    // reject. safe-docx's inserted paragraphs always carry the mark now, so the
    // mark-based rule suffices and is Word-faithful. (Mirrors rejectAllChanges.)
    if (paragraphHasParaMarker(p, 'ins', filter) || paragraphHasParaMarker(p, 'moveTo', filter)) {
      markInsertedParagraphs.add(p);
    }
    if (paragraphHasParaMarker(p, 'moveTo', filter)) {
      const direct = Array.from(p.childNodes).filter((n): n is Element => n.nodeType === 1);
      const substantive = direct.filter(n => !isW(n, 'pPr') && !isW(n, 'bookmarkStart') && !isW(n, 'bookmarkEnd'));
      // A moved break does not imply that untracked or foreign content (and
      // the bookmarks around it) disappears when the move is rejected.
      if (substantive.length === 0 || !substantive.every(n =>
        (isW(n, 'ins') || isW(n, 'moveTo')) && filter(n))) continue;
      const endIds = new Set(direct.filter(n => isW(n, 'bookmarkEnd')).map(n => n.getAttributeNS(W_NS, 'id')));
      for (const start of direct.filter(n => isW(n, 'bookmarkStart'))) {
        const id = start.getAttributeNS(W_NS, 'id');
        if (id && endIds.has(id)) removedMoveToBookmarkIds.add(id);
      }
    }
  }
  return { markInsertedParagraphs, removedMoveToBookmarkIds, resolvedMarkProperties };
}

/**
 * Pass 3: Preserve cross-paragraph bookmark boundaries
 * Direct-child bookmarks of a paragraph that will merge ride the merge in
 * document order; relocateBookmarks rescues the rest. Additionally removes
 * revised-side bookmark endpoints outside wrappers.
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.6.1
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
 */
function preserveCrossParagraphBookmarksPass(
  root: Element,
  filter: RevisionFilter,
  markInsertedParagraphs: ReadonlySet<Element>,
  removedMoveToBookmarkIds: ReadonlySet<string>,
): void {
  for (const p of markInsertedParagraphs) {
    relocateBookmarks(p, markInsertedParagraphs);
  }

  // Mirror Accept All's projection-aware bookmark cleanup: an endpoint inside
  // a selected insertion can have its live counterpart outside the wrapper so
  // the combined redline visibly brackets inserted text. Rejecting the
  // insertion must remove that revised-side counterpart as well.
  const insertedBookmarkIds = new Set<string>(removedMoveToBookmarkIds);
  for (const insertion of [...collectByLocalName(root, 'ins'), ...collectByLocalName(root, 'moveTo')].filter(filter)) {
    for (const localName of ['bookmarkStart', 'bookmarkEnd']) {
      for (const boundary of collectByLocalName(insertion, localName)) {
        const id = boundary.getAttributeNS(W_NS, 'id') ?? boundary.getAttribute('w:id');
        if (id) insertedBookmarkIds.add(id);
      }
    }
  }
  const isInsideRevision = (marker: Element): boolean => {
    let current: Node | null = marker.parentNode;
    while (current && current !== root) {
      if (isW(current, 'del') || isW(current, 'ins') || isW(current, 'moveFrom') || isW(current, 'moveTo')) {
        return true;
      }
      current = current.parentNode;
    }
    return false;
  };
  if (insertedBookmarkIds.size > 0) {
    for (const localName of ['bookmarkStart', 'bookmarkEnd']) {
      for (const marker of collectByLocalName(root, localName)) {
        const id = marker.getAttributeNS(W_NS, 'id') ?? marker.getAttribute('w:id');
        if (id && insertedBookmarkIds.has(id) && !isInsideRevision(marker)) {
          marker.parentNode?.removeChild(marker);
        }
      }
    }
  }
}

/**
 * Pass 4: Insertions and move destinations (moves)
 * Remove insertions, move destinations, and move range markers.
 *
 * Link #1020: Selective author reject removes authored move starts but leaves
 * authorless range ends behind. Pair-aware resolution is tracked separately in #1020
 * without changing selector semantics here.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
 * @see https://github.com/UseJunior/safe-docx/issues/1020
 */
function removeInsertionsAndMoveDestinationsPass(
  root: Element,
  filter: RevisionFilter,
  rowInsertions: number,
): { insertionsRemoved: number; moveToRemoved: number } {
  const insertionsRemoved = rowInsertions + removeAllByLocalName(root, 'ins', filter, isRowPropertyRevisionMarker);
  const moveToRemoved = removeAllByLocalName(root, 'moveTo', filter);
  removeAllByLocalName(root, 'moveToRangeStart', filter);
  removeAllByLocalName(root, 'moveToRangeEnd', filter);
  removeAllByLocalName(root, 'moveFromRangeStart', filter);
  removeAllByLocalName(root, 'moveFromRangeEnd', filter);
  return { insertionsRemoved, moveToRemoved };
}

/**
 * Pass 5: Nested wrappers and deletions (nested wrappers)
 * Unwrap deletions depth-first, convert w:delText -> w:t, and restore deleted
 * instruction text.
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.13
 */
function unwrapDeletionsAndRestoreTextPass(
  doc: Document,
  root: Element,
  filter: RevisionFilter,
  selective: boolean,
  rowDeletions: number,
): number {
  const deletionsRestored = rowDeletions + unwrapAllByLocalName(root, 'del', filter);

  // Rename w:delText → w:t so getParagraphText() sees the restored text — but
  // only for delTexts whose w:del wrapper was just unwrapped (no surviving w:del
  // ancestor). In selective mode a foreign (non-target) revision is left intact,
  // so we additionally exclude delText inside a surviving w:moveFrom (a foreign
  // move source also carries w:delText that must not be touched); a targeted del
  // is never nested in a foreign move (that case hard-errors as ambiguous).
  const delTexts = collectByLocalName(root, 'delText').filter(
    (dt) => !hasWAncestor(dt, 'del') && (!selective || !hasWAncestor(dt, 'moveFrom')),
  );
  for (const dt of delTexts) {
    const parent = dt.parentNode;
    if (!parent) continue;
    const t = doc.createElementNS(W_NS, 'w:t');
    // Copy text content
    if (dt.textContent) {
      t.appendChild(doc.createTextNode(dt.textContent));
    }
    // Copy xml:space attribute if present
    const xmlSpace = dt.getAttributeNS('http://www.w3.org/XML/1998/namespace', 'space')
      ?? dt.getAttribute('xml:space');
    if (xmlSpace) {
      t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', xmlSpace);
    }
    parent.replaceChild(t, dt);
  }
  restoreDeletedInstructionText(doc, root, selective);
  return deletionsRestored;
}

/**
 * Pass 6: Move sources (moves)
 * Unwrap move sources depth-first, keeping content at its original position.
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
 */
function unwrapMoveSourcesPass(
  root: Element,
  filter: RevisionFilter,
): number {
  return unwrapAllByLocalName(root, 'moveFrom', filter);
}

/**
 * Pass 7: Property change records (properties)
 * Restore original properties from *PrChange records depth-first.
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.34
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.36
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.33
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.35
 */
function restorePropertyChangesPass(
  doc: Document,
  root: Element,
  filter: RevisionFilter,
): number {
  let propertyChangesReverted = 0;
  for (const localName of PR_CHANGE_LOCALS) {
    const changes = collectByLocalName(root, localName).filter(filter);
    // Sort deepest-first
    changes.sort((a, b) => getDepth(b) - getDepth(a));
    for (const change of changes) {
      const parentProp = change.parentNode as Element | null;
      if (!parentProp) continue;
      const grandParent = parentProp.parentNode;
      if (!grandParent) continue;

      // The *PrChange element contains the original properties.
      // Extract the original property element (e.g. rPr inside rPrChange).
      // The expected mapping:
      //   rPrChange → child rPr = original run properties
      //   pPrChange → child pPr = original paragraph properties
      //   etc.
      const expectedChildLocal = localName.replace('Change', '');
      let originalProps: Element | null = null;
      for (let i = 0; i < change.childNodes.length; i++) {
        const child = change.childNodes[i]!;
        if (child.nodeType === 1 && isW(child as Element, expectedChildLocal)) {
          originalProps = child as Element;
          break;
        }
      }

      // A paragraph mark's w:rPr may carry BOTH a break revision marker and a
      // w:rPrChange. Restoring the snapshot wholesale would destroy any
      // surviving FOREIGN marker that a selective reject promised to leave
      // byte-untouched (the paragraph-mark counterpart of the trPrChange and
      // sectPrChange cases below).
      if (localName === 'rPrChange' && isParagraphMarkRunProperties(parentProp)) {
        const restored = restoreParagraphMarkRunProperties(doc, parentProp, originalProps);
        if (restored) grandParent.replaceChild(restored, parentProp);
        else grandParent.removeChild(parentProp);
        propertyChangesReverted++;
        continue;
      }

      if (originalProps) {
        // Replace the current property element with the original
        const restored = originalProps.cloneNode(true) as Element;
        // CT_PPrChange snapshots carry only CT_PPrBase. Paragraph-mark
        // formatting/history and section topology are separate live children;
        // restoring base properties must not discard either of them.
        if (localName === 'pPrChange') {
          for (const child of Array.from(parentProp.childNodes)) {
            if (isW(child, 'rPr') || isW(child, 'sectPr')) {
              // Avoid duplicating extensions from legacy, non-base snapshots.
              if (!Array.from(restored.childNodes).some(node =>
                isW(node, (child as Element).localName))) {
                restored.appendChild(child.cloneNode(true));
              }
            }
          }
        }
        // CT_SectPrChange carries CT_SectPrBase, which intentionally excludes
        // header/footer references. Those live bindings are not part of the
        // page-setup property revision and must survive rejection.
        // A `w:trPr` may carry BOTH a row-level revision marker and a
        // `w:trPrChange`. Restoring the snapshot replaces the whole `w:trPr`,
        // which would silently destroy any surviving FOREIGN marker that a
        // selective reject promised to leave byte-untouched.
        //
        // `w:trPrChange` carries CT_TrPrBase, which has no row-revision
        // children of its own, so transplanting the survivors cannot collide
        // with the restored properties. CT_TrPr appends `ins?, del?` after
        // the CT_TrPrBase properties, so the survivors go last, in order.
        if (localName === 'tcPrChange') {
          for (const marker of Array.from(parentProp.childNodes).filter((node): node is Element =>
            node.nodeType === 1 && ['cellIns', 'cellDel', 'cellMerge'].some(name => isW(node, name)))) {
            for (const prior of Array.from(restored.childNodes)) {
              if (['cellIns', 'cellDel', 'cellMerge'].some(name => isW(prior, name))) restored.removeChild(prior);
            }
            restored.appendChild(marker.cloneNode(true));
          }
        }
        if (localName === 'trPrChange') {
          const survivingRowMarkers = Array.from(parentProp.childNodes)
            .filter((node): node is Element =>
              node.nodeType === 1
              && (isW(node as Element, 'ins') || isW(node as Element, 'del')))
            .map((marker) => marker.cloneNode(true));
          for (const marker of survivingRowMarkers) restored.appendChild(marker);
        }
        if (localName === 'sectPrChange') {
          const liveReferences = Array.from(parentProp.childNodes)
            .filter((node): node is Element =>
              node.nodeType === 1
              && (
                isW(node as Element, 'headerReference')
                || isW(node as Element, 'footerReference')
              ))
            .map((reference) => reference.cloneNode(true));
          for (const reference of liveReferences.reverse()) {
            restored.insertBefore(reference, restored.firstChild);
          }
        }
        if (localName === 'tblPrExChange' && !Array.from(restored.childNodes).some(n => n.nodeType === 1)) grandParent.removeChild(parentProp);
        else grandParent.replaceChild(restored, parentProp);
      } else if (localName === 'sectPrChange') {
        // CT_SectPrChange's w:sectPr snapshot is optional (ECMA-376 Part 1
        // § 17.13.5.32; wml.xsd minOccurs="0"). An absent snapshot records
        // no prior page setup, so there is nothing to restore: drop only the
        // record and keep the live w:sectPr, its page setup, its
        // header/footer references and (for a paragraph-owned w:sectPr) the
        // section break. Word 16 Reject All does the same at body and
        // paragraph level (#987). A break that rejection does remove is one
        // whose paragraph mark was inserted; the paragraph-mark merge below
        // removes it and carries its references (#1144).
        parentProp.removeChild(change);
      } else {
        // Original props were empty — remove the parent property element entirely.
        grandParent.removeChild(parentProp);
      }
      propertyChangesReverted++;
    }
  }
  return propertyChangesReverted;
}

/**
 * Pass 8: Paragraph marks and cleanup (paragraph marks)
 * Strip paragraph-level revision markers, resolve paragraph-mark merges into
 * following paragraphs, remove empty paragraph mark properties, and strip
 * rsidDel attributes.
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 */
function cleanupParagraphMarksAndRevisionsPass(
  root: Element,
  filter: RevisionFilter,
  selective: boolean,
  markInsertedParagraphs: ReadonlySet<Element>,
  resolvedMarkProperties: readonly Element[],
): void {
  // Strip paragraph-level revision markers from w:pPr/w:rPr
  for (const p of collectByLocalName(root, 'p')) {
    for (let i = 0; i < p.childNodes.length; i++) {
      const child = p.childNodes[i]!;
      if (!isW(child, 'pPr')) continue;
      for (let j = 0; j < child.childNodes.length; j++) {
        const pPrChild = child.childNodes[j]!;
        if (!isW(pPrChild, 'rPr')) continue;
        const toRemove: Element[] = [];
        for (let k = 0; k < pPrChild.childNodes.length; k++) {
          const rPrChild = pPrChild.childNodes[k]!;
          if ((isW(rPrChild, 'ins') || isW(rPrChild, 'del')) && filter(rPrChild)) {
            toRemove.push(rPrChild as Element);
          }
        }
        for (const el of toRemove) {
          pPrChild.removeChild(el);
        }
      }
    }
  }

  // Resolve paragraphs collected in Phase A: merge each into its following
  // paragraph (document order, so consecutive mark-inserted paragraphs cascade
  // forward into the first surviving one).
  for (const p of markInsertedParagraphs) {
    resolveParagraphMarkRevision(p);
  }
  for (const p of resolvedMarkProperties) removeEmptyParagraphMarkProperties(p);

  // Strip w:rsidDel attributes on remaining elements. Skipped in selective mode
  // so a targeted reject leaves foreign elements byte-untouched (#125).
  if (!selective) {
    const allElements = root.getElementsByTagNameNS(W_NS, '*');
    for (let i = 0; i < allElements.length; i++) {
      const el = allElements[i]!;
      if (el.hasAttributeNS(W_NS, 'rsidDel')) {
        el.removeAttributeNS(W_NS, 'rsidDel');
      }
      if (el.hasAttribute('w:rsidDel')) {
        el.removeAttribute('w:rsidDel');
      }
    }
  }
}

// ── Public API ──────────────────────────────────────────────────────

/**
 * Reject all tracked changes in the document body or story root, restoring
 * the document to its pre-edit state.
 *
 * Mutates the Document in place (same convention as acceptChanges).
 * Exceptions propagate; this low-level API does not roll back.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.34
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.36
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
 */
export function rejectChanges(
  doc: Document,
  opts?: { filter?: RevisionFilter },
): RejectChangesResult {
  const filter = opts?.filter ?? ACCEPT_ALL;
  const selective = filter !== ACCEPT_ALL;
  const root = doc.getElementsByTagNameNS(W_NS, 'body').item(0) ?? doc.documentElement;
  if (!root) {
    return {
      insertionsRemoved: 0,
      deletionsRestored: 0,
      movesReverted: 0,
      propertyChangesReverted: 0,
      unresolvedRowRevisions: 0,
    };
  }

  // Keep calls explicit and ordered. Capture marks/bookmarks before wrappers
  // disappear and restore properties before merging paragraphs. Selectors must
  // retain their live-DOM call order. The existing deleted-text/move-source order
  // is retained for compatibility; it leaves a pre-existing selective move-source
  // text projection gap and is not claimed as a resolved or protected policy.
  const links = hyperlinksWithContent(root);
  const customXml = resolveCustomXmlRangeRevisions(root, 'reject', selective);
  const rowRevisions = resolveTableRowRevisionsPass(root, filter);
  const { markInsertedParagraphs, removedMoveToBookmarkIds, resolvedMarkProperties } =
    identifyParagraphMarkRevisionsPass(root, filter);
  preserveCrossParagraphBookmarksPass(root, filter, markInsertedParagraphs, removedMoveToBookmarkIds);
  const { insertionsRemoved, moveToRemoved } =
    removeInsertionsAndMoveDestinationsPass(root, filter, rowRevisions.insertions);
  const deletionsRestored =
    unwrapDeletionsAndRestoreTextPass(doc, root, filter, selective, rowRevisions.deletions);
  const moveFromUnwrapped = unwrapMoveSourcesPass(root, filter);
  const propertyChangesReverted = restorePropertyChangesPass(doc, root, filter);
  const cells = resolveTableCellRevisions(root, 'reject', filter);
  removeEmptiedHyperlinks(links);
  cleanupParagraphMarksAndRevisionsPass(root, filter, selective, markInsertedParagraphs, resolvedMarkProperties);
  return {
    insertionsRemoved: insertionsRemoved + cells.insertions + customXml.insertions,
    deletionsRestored: deletionsRestored + cells.deletions + customXml.deletions,
    movesReverted: moveFromUnwrapped + moveToRemoved + customXml.moves,
    propertyChangesReverted: propertyChangesReverted + cells.merges,
    unresolvedRowRevisions: 0,
  };
}

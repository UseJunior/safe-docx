/**
 * accept_changes — accept all tracked changes in a OOXML document body.
 *
 * Resolves the supported revision subset by:
 * - Removing w:del elements and their content
 * - Unwrapping w:ins elements (promoting children)
 * - Removing w:moveFrom (source), unwrapping w:moveTo (destination)
 * - Removing all *PrChange property change records, and the paragraph-level
 *   w:sectPr of an accepted section-break removal
 * - Stripping paragraph-level revision markers, merging a paragraph whose
 *   mark was a tracked deletion into the following paragraph
 * - Cleaning up move range markers and rsidDel attributes
 *
 * Custom XML markup revision ranges are resolved (see custom_xml_range_revisions).
 * Numbering and extension
 * conflict records are not semantically resolved here; see the advanced
 * revision classification manifest.
 *
 * Operates on the W3C DOM (`@xmldom/xmldom`) — the same API used
 * throughout docx-primitives-ts (contrast with docx-comparison's
 * custom WmlElement AST).
 */

import { resolveTableCellRevisions } from './table_cell_revisions.js';
import { OOXML } from './namespaces.js';
import { hyperlinksWithContent, removeEmptiedHyperlinks } from './emptied_hyperlinks.js';
import { resolveCustomXmlRangeRevisions } from './custom_xml_range_revisions.js';
import { carryHeaderFooterRefsFromRemovedBoundary } from './section_boundary_references.js';
import { retainLeadingParagraphFormatting, isEmptyParagraphFormattingRun, removeEmptyParagraphMarkProperties } from './paragraph_merge_formatting.js';
import { removeResolvedRowMarker, removeTableRowAndEmptyTable } from './table_rows.js';
import { RANGE_MARKUP_BLOCK_SIBLING_LOCALS, canSafelyRemoveEmptyParagraph } from './paragraph_structure.js';

const W_NS = OOXML.W_NS;

export type AcceptChangesResult = {
  insertionsAccepted: number;
  deletionsAccepted: number;
  movesResolved: number;
  propertyChangesResolved: number;
  /**
   * Compatibility field. Supported row-level markers are resolved and report 0.
   */
  unresolvedRowRevisions: number;
};

/**
 * Predicate selecting which revision elements a sweep processes. The default
 * ({@link ACCEPT_ALL}) processes every revision — the original whole-document
 * behavior. `acceptAIEdits`/`rejectAIEdits` (#123) pass a predicate that matches
 * only the targeted revision ids so foreign (non-target) revisions are left
 * byte-untouched.
 */
export type RevisionFilter = (el: Element) => boolean;

const ACCEPT_ALL: RevisionFilter = () => true;

/** The package-wide revision id (`w:id`) of a revision element, if any. */
export function revisionElementId(el: Element): string | null {
  return el.getAttributeNS(W_NS, 'id') ?? el.getAttribute('w:id');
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
 * `w:tr > w:trPr > w:del` marks the row itself as deleted and
 * `w:tr > w:trPr > w:ins` marks it as inserted. A sweep that matches on local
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
 * Resolve row topology before collecting paragraph-mark revisions: a selected
 * deleted row disappears as one revision, while an inserted row is retained
 * and only its row marker is stripped. Must precede paragraph discovery.
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 */
function resolveTableRowRevisionsPass(
  root: Element,
  filter: RevisionFilter,
): { insertions: number; deletions: number } {
  let insertions = 0;
  let deletions = 0;
  for (const marker of collectByLocalName(root, 'del').filter(filter).filter(isRowPropertyRevisionMarker)) {
    const row = marker.parentNode?.parentNode;
    if (row?.parentNode && isW(row as Element, 'tr')) {
      removeTableRowAndEmptyTable(root, row as Element);
      deletions++;
    }
  }
  for (const marker of collectByLocalName(root, 'ins').filter(filter).filter(isRowPropertyRevisionMarker)) {
    removeResolvedRowMarker(marker);
    insertions++;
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
    // Promote all children to the parent
    while (el.firstChild) {
      parent.insertBefore(el.firstChild, el);
    }
    parent.removeChild(el);
    count++;
  }
  return count;
}

/**
 * Check if a paragraph has a paragraph-level revision marker.
 * Pattern: w:p > w:pPr > w:rPr > w:del (or w:ins)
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

/**
 * The paragraph-level section-properties container that accepting this
 * `w:sectPrChange` removes, or `null` when accepting it only drops the record.
 *
 * Supported removal shape: a live paragraph's `w:p > w:pPr > w:sectPr` whose
 * only element child is its `w:sectPrChange`, and whose snapshot holds at
 * least one prior section property. The live state has no section properties,
 * so accepting the revision accepts the absence of the break and the
 * container goes too; keeping an empty `w:sectPr` would leave a ghost section
 * break.
 *
 * An empty live `w:sectPr` over an empty snapshot is how an ADDED break with
 * default properties is recorded, so that break is kept. Body-level (final)
 * section properties and paragraph sections with any live property child are
 * never selected. Known limitations (see the `remove-accepted-ghost-section-break`
 * design): removal of a break that originally had no properties has the
 * added-break shape and is kept, and a kept break emptied of all its
 * properties is indistinguishable from a removal and is removed.
 *
 * Shared by native `acceptChanges` and docx-compare's `acceptAllChanges` so
 * both accept paths apply the same rule (#981, #1143).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 */
export function acceptedSectionBreakRemovalContainer(change: Element): Element | null {
  if (!isW(change, 'sectPrChange')) return null;
  const sectionProperties = change.parentNode;
  if (!sectionProperties || !isW(sectionProperties, 'sectPr')) return null;
  const paragraphProperties = sectionProperties.parentNode;
  if (!paragraphProperties || !isW(paragraphProperties, 'pPr')) return null;
  // Only a live paragraph's own properties; never a w:pPr nested in history.
  const paragraph = paragraphProperties.parentNode;
  if (!paragraph || !isW(paragraph, 'p')) return null;
  const liveChildren = Array.from(sectionProperties.childNodes).filter(n => n.nodeType === 1);
  if (liveChildren.length !== 1 || liveChildren[0] !== change) return null;
  const snapshot = Array.from(change.childNodes).find((n): n is Element => isW(n, 'sectPr'));
  if (!snapshot || !Array.from(snapshot.childNodes).some(n => n.nodeType === 1)) return null;
  return sectionProperties;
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
 * Resolve a paragraph whose paragraph MARK revision was applied (deleted mark
 * accepted): the paragraph break disappears, so the paragraph's remaining
 * content merges into the FOLLOWING paragraph. When leading content survives,
 * its base formatting survives too; otherwise the following formatting stays.
 * This formatting choice is independently reader-characterized, not inferred
 * from the paragraph-mark rule alone.
 *
 * The revision targets only the mark, never the paragraph's contents, so the
 * contents must not be dropped wholesale. When no following sibling paragraph
 * exists (last block, or the next block is a table), there is no break to
 * remove into: content-bearing paragraphs are kept, and emptied ones are
 * removed only where removal keeps the parent structurally valid
 * (canSafelyRemoveEmptyParagraph).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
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

  if (paragraphHasContent(p, true)) retainLeadingParagraphFormatting(p, target);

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
 * An emptied paragraph with no following sibling paragraph has no break to
 * merge into and is removed, taking its direct children with it. A bookmark
 * boundary there whose opposite endpoint survives elsewhere would be orphaned,
 * so move it first to the nearest same-story paragraph in document order
 * (#1019): appended to the previous one, else prepended to the next.
 */
function rescueBookmarksFromUnmergedEmptyParagraph(
  root: Element,
  p: Element,
  bookmarksById: ReadonlyMap<string, readonly Element[]>,
): void {
  if (!Array.from(p.childNodes).some(c => isW(c, 'bookmarkStart') || isW(c, 'bookmarkEnd'))) return;
  if (!p.parentNode || paragraphHasContent(p) || findFollowingSiblingParagraph(p) || !canSafelyRemoveEmptyParagraph(p)) return;
  const idOf = (marker: Element) => marker.getAttributeNS(W_NS, 'id') ?? marker.getAttribute('w:id');
  // The story (text box content, else the root) holding an attached node.
  const storyOf = (node: Node): Node | undefined => {
    let story: Node | undefined;
    let current: Node | null = node;
    for (; current && current !== root; current = current.parentNode) {
      if (!story && isW(current, 'txbxContent')) story = current;
    }
    return current === root ? story ?? root : undefined;
  };
  const story = storyOf(p);
  // Rescue only a boundary that stays paired: exactly one attached endpoint of
  // each kind with its id, both in this paragraph's story.
  const attachedOfKind = (localName: string, id: string) => (bookmarksById.get(id) ?? [])
    .filter(other => other.localName === localName && storyOf(other));
  const pairedInStory = (marker: Element, id: string) => {
    const same = attachedOfKind(marker.localName, id);
    const other = attachedOfKind(isW(marker, 'bookmarkStart') ? 'bookmarkEnd' : 'bookmarkStart', id);
    return same.length === 1 && other.length === 1 && storyOf(other[0]!) === story;
  };
  const boundaries = Array.from(p.childNodes).filter((marker): marker is Element =>
    isW(marker, 'bookmarkStart') || isW(marker, 'bookmarkEnd'));
  let rescued = boundaries.filter((marker) => {
    const id = idOf(marker);
    return !!id && pairedInStory(marker, id);
  });
  // Descend into block containers (tables, content controls) beside the
  // removed paragraph, but never into a nested story (a text box's
  // paragraphs sit inside a w:p).
  const sameStory = (candidate: Element, container: Node): boolean => {
    for (let a = candidate.parentNode; a && a !== container; a = a.parentNode) {
      if (isW(a, 'p') || isW(a, 'txbxContent')) return false;
    }
    return true;
  };
  const nearest = (step: (n: Node) => Node | null, last: boolean): Element | null => {
    for (let n = step(p); n; n = step(n)) {
      if (isW(n, 'p')) return n;
      if (n.nodeType !== 1) continue;
      const nested = Array.from((n as Element).getElementsByTagNameNS(W_NS, 'p'))
        .filter(candidate => sameStory(candidate, n));
      if (nested.length > 0) return nested[last ? nested.length - 1 : 0]!;
    }
    return null;
  };
  let previous: Element | null = null;
  let target: Element | null = null;
  if (rescued.length > 0) {
    previous = nearest(n => n.previousSibling, true);
    target = previous ?? nearest(n => n.nextSibling, false);
    if (!target) rescued = [];
  }
  // A boundary that cannot be rescued leaves with the paragraph. Unless a
  // same-kind duplicate survives elsewhere, drop its counterparts too, as
  // before #1019, so no endpoint is left orphaned.
  for (const marker of boundaries) {
    const id = idOf(marker);
    if (!id || rescued.includes(marker)) continue;
    const peers = bookmarksById.get(id) ?? [];
    if (peers.some((other) => other.localName === marker.localName && other.parentNode !== p && storyOf(other))) continue;
    for (const other of peers) {
      if (other !== marker) other.parentNode?.removeChild(other);
    }
  }
  if (!target) return;
  let ref: Node | null = null;
  if (!previous) {
    for (let i = 0; i < target.childNodes.length && !ref; i++) {
      if (!isW(target.childNodes[i]!, 'pPr')) ref = target.childNodes[i]!;
    }
  }
  for (const marker of rescued) target.insertBefore(marker, ref);
}

// ── Ordered private passes ────────────────────────────────────────────
/**
 * Pass 2: Paragraph marks identification
 * Identify deleted or moved-from paragraph marks, capturing selected direct
 * mark/property histories before other phases remove them.
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 */
function identifyParagraphMarkRevisionsPass(
  root: Element,
  filter: RevisionFilter,
): { markDeletedParagraphs: Element[]; resolvedMarkProperties: Element[] } {
  const markDeletedParagraphs: Element[] = [];
  const allParagraphs = collectByLocalName(root, 'p');
  // Capture selected direct mark/property histories before other phases remove
  // them, including accepted insertions which do not remove a paragraph break.
  const resolvedMarkProperties = allParagraphs.filter(p =>
    ['ins', 'del', 'moveFrom', 'moveTo', 'rPrChange'].some(kind => paragraphHasParaMarker(p, kind, filter)));

  for (const p of allParagraphs) {
    // A paragraph-mark deletion (w:p > w:pPr > w:rPr > w:del) means the
    // paragraph BREAK was deleted — accepting it merges the paragraph into the
    // following one (resolveParagraphMarkRevision); the contents are deleted
    // only via their own run-level w:del wrappers.
    // We deliberately do NOT touch a paragraph based on content ("all runs inside
    // w:del/w:moveFrom"): a run-level deletion under an untracked mark means text was
    // deleted from a pre-existing paragraph, which Word/LibreOffice keep (empty) on
    // accept. safe-docx's deleted paragraphs always carry the mark now, so the
    // mark-based rule suffices and is Word-faithful. (Mirrors acceptAllChanges and the
    // reject-side rule.)
    if (paragraphHasParaMarker(p, 'del', filter) || paragraphHasParaMarker(p, 'moveFrom', filter)) {
      markDeletedParagraphs.push(p);
    }
  }
  return { markDeletedParagraphs, resolvedMarkProperties };
}

/**
 * Pass 3: Deleted bookmark boundaries
 * A bookmark endpoint inside a selected deletion can have its paired endpoint
 * live outside that wrapper so the combined redline visibly brackets deleted
 * text. Accepting the deletion must remove that live original-side endpoint
 * as well; otherwise a cross-paragraph range becomes orphaned.
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.6.1
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
 */
function resolveDeletedBookmarkBoundariesPass(
  root: Element,
  filter: RevisionFilter,
  markDeletedParagraphs: readonly Element[],
): void {
  const deletedBookmarkIds = new Set<string>();
  for (const deletion of [...collectByLocalName(root, 'del'), ...collectByLocalName(root, 'moveFrom')].filter(filter)) {
    for (const localName of ['bookmarkStart', 'bookmarkEnd']) {
      for (const boundary of collectByLocalName(deletion, localName)) {
        const id = boundary.getAttributeNS(W_NS, 'id') ?? boundary.getAttribute('w:id');
        if (id) deletedBookmarkIds.add(id);
      }
    }
  }
  for (const paragraph of markDeletedParagraphs) {
    const direct = Array.from(paragraph.childNodes)
      .filter((child): child is Element => child.nodeType === 1);
    const substantive = direct.filter((child) =>
      !isW(child, 'pPr') && !isW(child, 'bookmarkStart') && !isW(child, 'bookmarkEnd'));
    if (substantive.length === 0 || !substantive.every((child) =>
      (isW(child, 'del') || isW(child, 'moveFrom')) && filter(child))) {
      continue;
    }
    // Harvest only endpoint pairs local to this paragraph (the mirror of
    // Reject's moveTo guard). A boundary whose counterpart lives in a kept
    // paragraph rides the Phase-E merge into the surviving content instead of
    // being dropped with its live counterpart (#1019).
    const endIds = new Set(direct.filter((child) => isW(child, 'bookmarkEnd'))
      .map((child) => child.getAttributeNS(W_NS, 'id') ?? child.getAttribute('w:id')));
    for (const start of direct.filter((child) => isW(child, 'bookmarkStart'))) {
      const id = start.getAttributeNS(W_NS, 'id') ?? start.getAttribute('w:id');
      if (id && endIds.has(id)) deletedBookmarkIds.add(id);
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
  if (deletedBookmarkIds.size > 0) {
    for (const localName of ['bookmarkStart', 'bookmarkEnd']) {
      for (const marker of collectByLocalName(root, localName)) {
        const id = marker.getAttributeNS(W_NS, 'id') ?? marker.getAttribute('w:id');
        if (id && deletedBookmarkIds.has(id) && !isInsideRevision(marker)) {
          marker.parentNode?.removeChild(marker);
        }
      }
    }
  }
}

/**
 * Pass 4: Deletions and move sources (moves)
 * Remove deletions, move sources, and move range markers.
 *
 * Link #1020: Selective author accept removes authored move starts but leaves
 * authorless range ends behind. Pair-aware resolution is tracked separately in #1020
 * without changing selector semantics here.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
 * @see https://github.com/UseJunior/safe-docx/issues/1020
 */
function removeDeletionsAndMoveSourcesPass(
  root: Element,
  filter: RevisionFilter,
  rowDeletions: number,
): { deletionsAccepted: number; moveFromRemoved: number } {
  const deletionsAccepted = rowDeletions + removeAllByLocalName(root, 'del', filter, isRowPropertyRevisionMarker);
  const moveFromRemoved = removeAllByLocalName(root, 'moveFrom', filter);
  removeAllByLocalName(root, 'moveFromRangeStart', filter);
  removeAllByLocalName(root, 'moveFromRangeEnd', filter);
  removeAllByLocalName(root, 'moveToRangeStart', filter);
  removeAllByLocalName(root, 'moveToRangeEnd', filter);
  return { deletionsAccepted, moveFromRemoved };
}

/**
 * Pass 5: Nested wrappers and move destinations (nested wrappers, moves)
 * Unwrap insertions and move destinations in depth-first order to handle
 * nested wrappers correctly.
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
 */
function unwrapInsertionsAndMoveDestinationsPass(
  root: Element,
  filter: RevisionFilter,
  rowInsertions: number,
): { insertionsAccepted: number; moveToUnwrapped: number } {
  const insertionsAccepted = rowInsertions + unwrapAllByLocalName(root, 'ins', filter);
  const moveToUnwrapped = unwrapAllByLocalName(root, 'moveTo', filter);
  return { insertionsAccepted, moveToUnwrapped };
}

/**
 * Pass 6: Property change records (properties)
 * Remove property change records and empty paragraph-level w:sectPr containers
 * from accepted section-break removals.
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.33
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.35
 */
function resolvePropertyChangesPass(
  root: Element,
  filter: RevisionFilter,
): number {
  const acceptedSectionBreakRemovals = collectByLocalName(root, 'sectPrChange')
    .filter(filter)
    .map(acceptedSectionBreakRemovalContainer)
    .filter((section): section is Element => section !== null);
  let propertyChangesResolved = 0;
  for (const localName of PR_CHANGE_LOCALS) {
    for (const change of collectByLocalName(root, localName).filter(filter)) {
      const parent = change.parentNode;
      if (!parent) continue;
      parent.removeChild(change);
      if (isW(parent, 'tblPrEx') && !Array.from(parent.childNodes).some(n => n.nodeType === 1)) parent.parentNode?.removeChild(parent);
      propertyChangesResolved++;
    }
  }
  for (const section of acceptedSectionBreakRemovals) {
    section.parentNode?.removeChild(section);
  }
  return propertyChangesResolved;
}

/**
 * Pass 7: Paragraph marks and cleanup (paragraph marks)
 * Strip paragraph-level revision markers, resolve paragraph-mark merges into
 * following paragraphs (rescuing bookmarks), remove empty paragraph mark
 * properties, and strip rsidDel attributes.
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 */
function cleanupParagraphMarksAndRevisionsPass(
  root: Element,
  filter: RevisionFilter,
  selective: boolean,
  markDeletedParagraphs: readonly Element[],
  resolvedMarkProperties: readonly Element[],
): void {
  // Strip paragraph-level revision markers from w:pPr/w:rPr (only those the
  // filter selects, so a selective accept leaves foreign paragraph-mark
  // revisions byte-untouched).
  for (const p of collectByLocalName(root, 'p')) {
    for (let i = 0; i < p.childNodes.length; i++) {
      const child = p.childNodes[i]!;
      if (!isW(child, 'pPr')) continue;
      for (let j = 0; j < child.childNodes.length; j++) {
        const pPrChild = child.childNodes[j]!;
        if (!isW(pPrChild, 'rPr')) continue;
        // Remove w:ins and w:del marker elements inside pPr > rPr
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
  // paragraph (document order, so consecutive mark-deleted paragraphs cascade
  // forward into the first surviving one).
  const bookmarksById = new Map<string, Element[]>();
  const indexed = markDeletedParagraphs.length === 0 ? []
    : [...collectByLocalName(root, 'bookmarkStart'), ...collectByLocalName(root, 'bookmarkEnd')];
  for (const marker of indexed) {
    const id = marker.getAttributeNS(W_NS, 'id') ?? marker.getAttribute('w:id');
    if (!id) continue;
    const bucket = bookmarksById.get(id);
    if (bucket) bucket.push(marker);
    else bookmarksById.set(id, [marker]);
  }
  for (const p of markDeletedParagraphs) {
    rescueBookmarksFromUnmergedEmptyParagraph(root, p, bookmarksById);
    resolveParagraphMarkRevision(p);
  }
  for (const p of resolvedMarkProperties) removeEmptyParagraphMarkProperties(p);

  // Strip w:rsidDel attributes on remaining elements. Skipped in selective
  // mode: rsidDel is a document-wide save-id, and a selective accept must not
  // mutate elements outside the targeted revision set (the mixed-author
  // byte-identical invariant, #125). The accepted revisions are removed/unwrapped
  // above, taking their own rsidDel with them.
  if (!selective) {
    const allElements = root.getElementsByTagNameNS(W_NS, '*');
    for (let i = 0; i < allElements.length; i++) {
      const el = allElements[i]!;
      if (el.hasAttributeNS(W_NS, 'rsidDel')) {
        el.removeAttributeNS(W_NS, 'rsidDel');
      }
      // Also check prefixed form
      if (el.hasAttribute('w:rsidDel')) {
        el.removeAttribute('w:rsidDel');
      }
    }
  }
}

// ── Public API ──────────────────────────────────────────────────────

/**
 * Accept all tracked changes in the document body or story root, producing a
 * document with supported revision records resolved.
 *
 * Mutates the Document in place (same convention as simplifyRedlines
 * and mergeRuns). Exceptions propagate; this low-level API does not roll back.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.34
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.36
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
 * @ooxmlSpec ooxml.ecma376.5ed.part1.revisions.moves
 * @ooxmlSpec ooxml.ecma376.5ed.part1.revisions.run-properties-paragraph-mark
 * @ooxmlSpec ooxml.ecma376.5ed.part1.revisions.section-properties
 * @ooxmlSpec ooxml.ecma376.5ed.part1.revisions.table-properties
 * @ooxmlSpec ooxml.ecma376.5ed.part1.revisions.table-cell-properties
 */
export function acceptChanges(
  doc: Document,
  opts?: { filter?: RevisionFilter },
): AcceptChangesResult {
  const filter = opts?.filter ?? ACCEPT_ALL;
  const selective = filter !== ACCEPT_ALL;
  const root = doc.getElementsByTagNameNS(W_NS, 'body').item(0) ?? doc.documentElement;
  if (!root) {
    return {
      insertionsAccepted: 0,
      deletionsAccepted: 0,
      movesResolved: 0,
      propertyChangesResolved: 0,
      unresolvedRowRevisions: 0,
    };
  }

  // Keep calls explicit and ordered. Capture marks/bookmarks before wrappers
  // disappear; settle properties before merging paragraphs. Do not precompute
  // filter results: selectors observe the established traversal of the live DOM.
  const links = hyperlinksWithContent(root);
  const customXml = resolveCustomXmlRangeRevisions(root, 'accept', selective);
  const rowRevisions = resolveTableRowRevisionsPass(root, filter);
  const { markDeletedParagraphs, resolvedMarkProperties } = identifyParagraphMarkRevisionsPass(root, filter);
  resolveDeletedBookmarkBoundariesPass(root, filter, markDeletedParagraphs);
  const { deletionsAccepted, moveFromRemoved } = removeDeletionsAndMoveSourcesPass(root, filter, rowRevisions.deletions);
  const { insertionsAccepted, moveToUnwrapped } = unwrapInsertionsAndMoveDestinationsPass(root, filter, rowRevisions.insertions);
  const propertyChangesResolved = resolvePropertyChangesPass(root, filter);
  const cells = resolveTableCellRevisions(root, 'accept', filter);
  removeEmptiedHyperlinks(links);
  cleanupParagraphMarksAndRevisionsPass(root, filter, selective, markDeletedParagraphs, resolvedMarkProperties);

  return {
    insertionsAccepted: insertionsAccepted + cells.insertions + customXml.insertions,
    deletionsAccepted: deletionsAccepted + cells.deletions + customXml.deletions,
    movesResolved: moveFromRemoved + moveToUnwrapped + customXml.moves,
    propertyChangesResolved: propertyChangesResolved + cells.merges,
    unresolvedRowRevisions: 0,
  };
}

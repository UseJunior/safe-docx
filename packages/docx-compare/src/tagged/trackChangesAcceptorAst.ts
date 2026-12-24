/**
 * Track Changes Acceptor/Rejector (AST-based)
 *
 * AST-based utilities to accept or reject all track changes in a document.
 * Replaces the regex-based implementation for better reliability with nested structures.
 */

import { cachedProjection } from '../projectionCache.js';
import { parseDocumentXml, serializeToXml } from './xmlToWmlElement.js';
import {
  countOperation,
  removeAllByTagName,
  unwrapAllByTagName,
  findAllByTagName,
  renameElement,
  insertChildAt,
  childElements,
  getLeafText,
  projectSymbolRun,
  retainLeadingParagraphFormatting,
  isEmptyParagraphFormattingRun,
  acceptedSectionBreakRemovalContainer,
  carryHeaderFooterRefsFromRemovedBoundary,
  NODE_TYPE,
  resolveCustomXmlRangeRevisions,
  resolveTableCellRevisions,
} from '@usejunior/docx-core';
import { checkTimeBudget } from '../timeBudget.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/**
 * Remove w:hyperlink elements left with no element children after change
 * resolution. Word drops a hyperlink whose entire content was a resolved
 * tracked change (all link text deleted + accepted, or all link text
 * inserted + rejected); keeping the empty wrapper would ship a contentless
 * `<w:hyperlink r:id=".."/>` husk. Hyperlinks that still hold any element
 * (runs, bookmarks, range markers) are kept.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 * @see https://github.com/UseJunior/safe-docx/issues/368
 */
function removeEmptyHyperlinks(root: Element): void {
  for (const hyperlink of findAllByTagName(root, 'w:hyperlink')) {
    if (childElements(hyperlink).length === 0 && hyperlink.parentNode) {
      hyperlink.parentNode.removeChild(hyperlink);
    }
  }
}

/** xmldom does not implement parentElement; use parentNode with an Element guard. */
function parentElement(node: Node): Element | undefined {
  const p = node.parentNode;
  return p && p.nodeType === NODE_TYPE.ELEMENT ? (p as Element) : undefined;
}

function getParagraphPPr(p: Element): Element | undefined {
  return childElements(p).find((c) => c.tagName === 'w:pPr');
}

function paragraphHasParaMarker(
  p: Element,
  tagName: 'w:ins' | 'w:del' | 'w:moveFrom' | 'w:moveTo',
): boolean {
  // Strict paragraph-mark marker shape: w:p > w:pPr > w:rPr > revision,
  // navigated by direct children only — NOT a descendant search. A descendant
  // search would mistake a marker nested inside a w:pPrChange snapshot (which
  // stores a prior w:pPr/w:rPr) for the live paragraph mark, and would diverge
  // from the primitive rejectChanges (primitives/reject_changes.ts), which both
  // reject paths must agree with.
  const pPr = getParagraphPPr(p);
  if (!pPr) return false;
  const rPr = childElements(pPr).find((c) => c.tagName === 'w:rPr');
  if (!rPr) return false;
  return childElements(rPr).some((c) => c.tagName === tagName);
}

/**
 * True iff the paragraph mark's formatting-history snapshot
 * (`w:pPr > w:rPr > w:rPrChange > w:rPr`, a CT_ParaRPrOriginal) records the
 * mark itself as a tracked insertion or move destination. Rejecting the
 * `w:rPrChange` restores that marker, and rejecting the restored marker
 * removes the paragraph break, so the fully rejected projection treats the
 * paragraph as mark-inserted. LibreOffice Reject All resolves it the same
 * way; dropping only the snapshot would leave an empty paragraph that
 * neither reader produces.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
 */
export function paragraphMarkSnapshotHasInsertion(p: Element): boolean {
  const pPr = getParagraphPPr(p);
  const rPr = pPr && childElements(pPr).find((c) => c.tagName === 'w:rPr');
  const change = rPr && childElements(rPr).find((c) => c.tagName === 'w:rPrChange');
  const snapshot = change && childElements(change).find((c) => c.tagName === 'w:rPr');
  return !!snapshot && childElements(snapshot).some((c) => c.tagName === 'w:ins' || c.tagName === 'w:moveTo');
}

function rowsWithRevisionMarker(root: Element, tagName: 'w:ins' | 'w:del'): Element[] {
  const rows = new Set<Element>();
  for (const marker of findAllByTagName(root, tagName)) {
    const trPr = parentElement(marker);
    const row = trPr?.tagName === 'w:trPr' ? parentElement(trPr) : undefined;
    if (row?.tagName === 'w:tr') rows.add(row);
  }
  return [...rows];
}

function bookmarkIdsAroundMoveWrappers(root: Element, direction: 'From' | 'To'): Set<string> {
  const ids = new Set<string>();
  for (const start of findAllByTagName(root, 'w:bookmarkStart')) {
    const id = start.getAttribute('w:id') ?? start.getAttributeNS(W_NS, 'id');
    const parent = start.parentNode as Element | null;
    if (!id || !parent) continue;
    const siblings = childElements(parent);
    const startIndex = siblings.indexOf(start);
    const endIndex = siblings.findIndex((element, index) => index > startIndex &&
      element.tagName === 'w:bookmarkEnd' &&
      (element.getAttribute('w:id') ?? element.getAttributeNS(W_NS, 'id')) === id);
    if (endIndex <= startIndex + 1) continue;
    const enclosed = siblings.slice(startIndex + 1, endIndex);
    if (enclosed.every((element) => element.tagName === `w:move${direction}`)) {
      ids.add(id);
    }
  }
  return ids;
}

/**
 * Remove a resolved row and only the row containers it actually empties.
 * A pre-existing empty table or one with a surviving wrapped row stays intact.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 * @see #1043
 */
function removeResolvedTableRow(row: Element): void {
  const wrappers: Element[] = [];
  let parent = parentElement(row);
  while (parent && parent.tagName !== 'w:tbl') {
    if (parent.tagName === 'w:sdtContent' && parentElement(parent)?.tagName === 'w:sdt') {
      const sdt = parentElement(parent)!;
      wrappers.push(sdt);
      parent = parentElement(sdt);
    } else if (parent.tagName === 'w:customXml') {
      wrappers.push(parent);
      parent = parentElement(parent);
    } else {
      return;
    }
  }
  if (!parent) return;
  const table = parent;
  row.parentNode?.removeChild(row);
  for (const wrapper of wrappers) {
    if (wrapper.getElementsByTagNameNS(W_NS, 'tr').length === 0) wrapper.parentNode?.removeChild(wrapper);
  }
  if (!childElements(table).some((child) =>
    ['w:tr', 'w:sdt', 'w:customXml'].includes(child.tagName))) {
    table.parentNode?.removeChild(table);
  }
}

function removeParaMarkers(root: Element): void {
  // Remove paragraph-level revision markers that live under <w:pPr>.
  for (const p of findAllByTagName(root, 'w:p')) {
    const pPr = getParagraphPPr(p);
    if (!pPr) continue;

    const markers = [
      ...findAllByTagName(pPr, 'w:ins'),
      ...findAllByTagName(pPr, 'w:del'),
      ...findAllByTagName(pPr, 'w:moveFrom'),
      ...findAllByTagName(pPr, 'w:moveTo'),
    ];
    for (const m of markers) {
      if (m.parentNode) m.parentNode.removeChild(m);
    }
  }
}

function removeEmptyParagraphMarkerContainers(root: Element): void {
  const vacated = (element: Element): boolean => element.attributes.length === 0 &&
    Array.from(element.childNodes).every(node => node.nodeType === 3 && !node.nodeValue?.trim());
  for (const p of findAllByTagName(root, 'w:p')) {
    const pPr = getParagraphPPr(p);
    if (!pPr) continue;
    const rPr = childElements(pPr).find((child) => child.tagName === 'w:rPr');
    if (rPr && vacated(rPr)) {
      pPr.removeChild(rPr);
    }
    if (vacated(pPr)) p.removeChild(pPr);
  }
}

function findContainingParagraph(node: Element | undefined): Element | undefined {
  let current: Element | undefined = node;
  while (current) {
    if (current.tagName === 'w:p') {
      return current;
    }
    current = parentElement(current);
  }
  return undefined;
}

function findNeighborParagraphOutsideRemoval(
  paragraph: Element,
  paragraphsToRemove: ReadonlySet<Element>,
  direction: 'previous' | 'next'
): Element | undefined {
  const parent = parentElement(paragraph);
  if (!parent) {
    return undefined;
  }

  const siblings = childElements(parent);
  const paragraphIndex = siblings.indexOf(paragraph);
  if (paragraphIndex < 0) {
    return undefined;
  }

  const step = direction === 'previous' ? -1 : 1;
  for (let i = paragraphIndex + step; i >= 0 && i < siblings.length; i += step) {
    const sibling = siblings[i];
    if (sibling?.tagName !== 'w:p') {
      continue;
    }
    if (paragraphsToRemove.has(sibling)) {
      continue;
    }
    return sibling;
  }

  return undefined;
}

function paragraphContentStartIndex(paragraph: Element): number {
  const children = childElements(paragraph);
  let idx = 0;
  while (idx < children.length && children[idx]?.tagName === 'w:pPr') {
    idx++;
  }
  return idx;
}

// Marker-ish elements that may sit between two paragraphs at block level
// without ending the search for a merge target: the full EG_RangeMarkupElements
// schema group (wml.xsd), plus permStart/permEnd range markers and proofErr
// proofing anchors.
const RANGE_MARKUP_BLOCK_SIBLING_TAGS = new Set([
  'w:bookmarkStart', 'w:bookmarkEnd',
  'w:commentRangeStart', 'w:commentRangeEnd',
  'w:moveFromRangeStart', 'w:moveFromRangeEnd',
  'w:moveToRangeStart', 'w:moveToRangeEnd',
  'w:customXmlInsRangeStart', 'w:customXmlInsRangeEnd',
  'w:customXmlDelRangeStart', 'w:customXmlDelRangeEnd',
  'w:customXmlMoveFromRangeStart', 'w:customXmlMoveFromRangeEnd',
  'w:customXmlMoveToRangeStart', 'w:customXmlMoveToRangeEnd',
  'w:permStart', 'w:permEnd',
  'w:proofErr',
]);

/**
 * Find the next sibling paragraph a paragraph-mark revision can merge into,
 * skipping block-level range/annotation markers, tracked ones too. Returns undefined when the
 * next block is not a paragraph (table, sdt, sectPr, end of parent).
 */
export function findFollowingSiblingParagraph(p: Element): Element | undefined {
  const parent = parentElement(p);
  if (!parent) return undefined;
  const siblings = childElements(parent);
  const idx = siblings.indexOf(p);
  if (idx < 0) return undefined;
  for (let i = idx + 1; i < siblings.length; i++) {
    const sibling = siblings[i]!;
    if (sibling.tagName === 'w:p') return sibling;
    if (isRangeMarkBlock(sibling)) continue;
    return undefined;
  }
  return undefined;
}

/**
 * Whether `block` is a bookmark, comment or other range mark between
 * paragraphs, or the tracked insertion or deletion of such marks only.
 */
export function isRangeMarkBlock(block: Element): boolean {
  if (RANGE_MARKUP_BLOCK_SIBLING_TAGS.has(block.tagName)) return true;
  if (block.tagName !== 'w:del' && block.tagName !== 'w:ins') return false;
  const children = childElements(block);
  return children.length > 0 && children.every((child) => RANGE_MARKUP_BLOCK_SIBLING_TAGS.has(child.tagName));
}

/**
 * What follows a paragraph in its parent once block-level range/annotation
 * markers are skipped, as {@link findFollowingSiblingParagraph} skips them:
 * another paragraph, a table, a block content control, some other block
 * (`w:customXml`, ...), or nothing but the section properties, so the
 * paragraph's mark is its story's last (#1664).
 */
export function followingBlockKind(p: Element): 'paragraph' | 'table' | 'contentControl' | 'other' | 'end' {
  const parent = parentElement(p);
  if (!parent) return 'end';
  const siblings = childElements(parent);
  for (let i = siblings.indexOf(p) + 1; i > 0 && i < siblings.length; i++) {
    const sibling = siblings[i]!;
    if (sibling.tagName === 'w:p') return 'paragraph';
    if (isRangeMarkBlock(sibling) || sibling.tagName === 'w:sectPr') continue;
    if (sibling.tagName === 'w:tbl') return 'table';
    if (sibling.tagName === 'w:sdt') return 'contentControl';
    return 'other';
  }
  return 'end';
}

/** True iff the paragraph still holds content beyond w:pPr and bare annotation markers. */
function paragraphHasContent(p: Element, forFormatting = false): boolean {
  return childElements(p).some(
    (c) => c.tagName !== 'w:pPr' && !RANGE_MARKUP_BLOCK_SIBLING_TAGS.has(c.tagName) &&
      !(forFormatting && isEmptyParagraphFormattingRun(c))
  );
}

/**
 * True iff removing an emptied mark-revised paragraph keeps its parent
 * structurally valid for Word: the parent must retain at least one block
 * element, must not end on a w:tbl (a trailing table needs a following
 * paragraph), and two tables must not become adjacent (Word merges
 * back-to-back tables). w:sectPr is ignored — a trailing body sectPr is not a
 * block element.
 */
function canSafelyRemoveEmptyParagraph(p: Element): boolean {
  const parent = parentElement(p);
  if (!parent) return false;
  const siblings = childElements(parent).filter(
    (c) => !RANGE_MARKUP_BLOCK_SIBLING_TAGS.has(c.tagName) && c.tagName !== 'w:sectPr'
  );
  const idx = siblings.indexOf(p);
  if (idx < 0) return false;
  const prev = siblings[idx - 1];
  const next = siblings[idx + 1];
  if (!prev && !next) return false;
  if (prev?.tagName === 'w:tbl' && !next) return false;
  if (prev?.tagName === 'w:tbl' && next?.tagName === 'w:tbl') return false;
  return true;
}

/**
 * Resolve a paragraph whose paragraph MARK revision was applied (deleted mark
 * accepted, or inserted mark rejected): the paragraph break disappears, so the
 * paragraph's remaining content merges into the FOLLOWING paragraph. The
 * base formatting follows the surviving leading content when present. An
 * all-empty rejected split retains leading formatting; otherwise following
 * formatting stays. This is reader-characterized separately from break removal.
 *
 * The revision targets only the mark, never the paragraph's contents, so the
 * contents must not be dropped wholesale (they are removed only via their own
 * run-level w:del / w:ins wrappers). When no following sibling paragraph
 * exists (last block, or the next block is a table), there is no break to
 * remove into: content-bearing paragraphs are kept, and emptied ones are
 * removed only where removal keeps the parent structurally valid
 * (canSafelyRemoveEmptyParagraph).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 * @see https://github.com/UseJunior/safe-docx/issues/431
 */
function resolveParagraphMarkRevision(
  p: Element,
  projection: 'accept' | 'reject',
): void {
  const parent = p.parentNode;
  if (!parent) return;

  const target = findFollowingSiblingParagraph(p);
  if (!target) {
    if (!paragraphHasContent(p) && canSafelyRemoveEmptyParagraph(p)) {
      carryHeaderFooterRefsFromRemovedBoundary(p);
      parent.removeChild(p);
    }
    return;
  }

  if (paragraphHasContent(p, true) || (projection === 'reject' && !paragraphHasContent(target, true))) {
    retainLeadingParagraphFormatting(p, target);
  }
  // The merged content precedes the target's own content in document order.
  let insertIndex = paragraphContentStartIndex(target);
  for (const child of childElements(p)) {
    if (child.tagName === 'w:pPr') continue;
    p.removeChild(child);
    insertChildAt(target, child, insertIndex);
    insertIndex++;
  }
  // The paragraph's own section boundary, if any, leaves with its mark; its
  // header/footer references move to the following section as in docx-core
  // (#1144).
  carryHeaderFooterRefsFromRemovedBoundary(p);
  parent.removeChild(p);
}

function moveBookmarkMarker(
  marker: Element,
  targetParagraph: Element,
  position: 'start' | 'end'
): void {
  if (marker.tagName === 'w:bookmarkStart') {
    const markerId = marker.getAttribute('w:id');
    const markerName = marker.getAttribute('w:name');
    for (const existing of findAllByTagName(targetParagraph, 'w:bookmarkStart')) {
      if (markerId && existing.getAttribute('w:id') === markerId) {
        if (marker.parentNode) marker.parentNode.removeChild(marker);
        return;
      }
      if (markerName && existing.getAttribute('w:name') === markerName) {
        if (marker.parentNode) marker.parentNode.removeChild(marker);
        return;
      }
    }
  }

  if (marker.tagName === 'w:bookmarkEnd') {
    const markerId = marker.getAttribute('w:id');
    if (markerId) {
      for (const existing of findAllByTagName(targetParagraph, 'w:bookmarkEnd')) {
        if (existing.getAttribute('w:id') === markerId) {
          if (marker.parentNode) marker.parentNode.removeChild(marker);
          return;
        }
      }
    }
  }

  if (marker.parentNode) {
    marker.parentNode.removeChild(marker);
  }

  if (position === 'start') {
    insertChildAt(targetParagraph, marker, paragraphContentStartIndex(targetParagraph));
    return;
  }

  targetParagraph.appendChild(marker);
}

/**
 * Bookmark ids whose start and end are both among `siblings`. Accepting a
 * wholly deleted paragraph consumes only these local pairs; a boundary whose
 * counterpart lives in a kept paragraph rides the paragraph-mark merge into the
 * surviving content instead (#1019, mirroring Reject's moveTo guard).
 */
function locallyPairedBookmarkIds(siblings: Element[]): Set<string> {
  const idOf = (marker: Element) => marker.getAttribute('w:id') ?? marker.getAttributeNS(W_NS, 'id');
  const endIds = new Set(siblings.filter((child) => child.tagName === 'w:bookmarkEnd').map(idOf));
  const ids = new Set<string>();
  for (const start of siblings.filter((child) => child.tagName === 'w:bookmarkStart')) {
    const id = idOf(start);
    if (id && endIds.has(id)) ids.add(id);
  }
  return ids;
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
  if (!childElements(p).some((c) => c.tagName === 'w:bookmarkStart' || c.tagName === 'w:bookmarkEnd')) return;
  if (paragraphHasContent(p) || findFollowingSiblingParagraph(p) || !canSafelyRemoveEmptyParagraph(p)) return;
  const idOf = (marker: Element) => marker.getAttribute('w:id') ?? marker.getAttributeNS(W_NS, 'id');
  // The story (text box content, else the root) holding an attached node.
  const storyOf = (node: Element): Element | undefined => {
    let story: Element | undefined;
    let current: Element | undefined = node;
    for (; current && current !== root; current = parentElement(current)) {
      if (!story && current.tagName === 'w:txbxContent') story = current;
    }
    return current === root ? story ?? root : undefined;
  };
  const story = storyOf(p);
  // Rescue only a boundary that stays paired: exactly one attached endpoint of
  // each kind with its id, both in this paragraph's story.
  const attachedOfKind = (tagName: string, id: string) => (bookmarksById.get(id) ?? [])
    .filter((other) => other.tagName === tagName && storyOf(other));
  const pairedInStory = (tagName: string, id: string) => {
    const opposite = tagName === 'w:bookmarkStart' ? 'w:bookmarkEnd' : 'w:bookmarkStart';
    const same = attachedOfKind(tagName, id);
    const other = attachedOfKind(opposite, id);
    return same.length === 1 && other.length === 1 && storyOf(other[0]!) === story;
  };
  const boundaries = childElements(p).filter((marker) =>
    marker.tagName === 'w:bookmarkStart' || marker.tagName === 'w:bookmarkEnd');
  let rescued = boundaries.filter((marker) => {
    const id = idOf(marker);
    return !!id && pairedInStory(marker.tagName, id);
  });
  // Descend into block containers (tables, content controls) beside the
  // removed paragraph, but never into a nested story (a text box's
  // paragraphs sit inside a w:p).
  const sameStory = (candidate: Element, container: Element): boolean => {
    for (let a = parentElement(candidate); a && a !== container; a = parentElement(a)) {
      if (a.tagName === 'w:p' || a.tagName === 'w:txbxContent') return false;
    }
    return true;
  };
  const nearestIn = (el: Element, last: boolean): Element | undefined => {
    if (el.tagName === 'w:p') return el;
    const nested = findAllByTagName(el, 'w:p').filter((candidate) => sameStory(candidate, el));
    return last ? nested.at(-1) : nested[0];
  };
  let previous: Element | undefined;
  let target: Element | undefined;
  if (rescued.length > 0) {
    const siblings = childElements(parentElement(p)!);
    const index = siblings.indexOf(p);
    for (let i = index - 1; i >= 0 && !previous; i--) previous = nearestIn(siblings[i]!, true);
    target = previous;
    for (let i = index + 1; i < siblings.length && !target; i++) target = nearestIn(siblings[i]!, false);
    if (!target) rescued = [];
  }
  // A boundary that cannot be rescued leaves with the paragraph. Unless a
  // same-kind duplicate survives elsewhere, drop its counterparts too, as
  // before #1019, so no endpoint is left orphaned.
  for (const marker of boundaries) {
    const id = idOf(marker);
    if (!id || rescued.includes(marker)) continue;
    const peers = bookmarksById.get(id) ?? [];
    if (peers.some((other) => other.tagName === marker.tagName && parentElement(other) !== p && storyOf(other))) continue;
    for (const other of peers) {
      if (other !== marker) other.parentNode?.removeChild(other);
    }
  }
  if (!target) return;
  let insertIndex = paragraphContentStartIndex(target);
  for (const marker of rescued) {
    p.removeChild(marker);
    if (previous) target.appendChild(marker);
    else insertChildAt(target, marker, insertIndex++);
  }
}

function collectBookmarksById(nodes: Element[]): Map<string, Element[]> {
  const byId = new Map<string, Element[]>();
  for (const node of nodes) {
    const id = node.getAttribute('w:id');
    if (!id) {
      continue;
    }
    const existing = byId.get(id);
    if (existing) {
      existing.push(node);
    } else {
      byId.set(id, [node]);
    }
  }
  return byId;
}

function hasCounterpartOutsideRemovedParagraphs(
  counterpartNodes: Element[] | undefined,
  paragraphsToRemove: ReadonlySet<Element>,
  sourceParagraph: Element
): boolean {
  if (!counterpartNodes || counterpartNodes.length === 0) {
    return false;
  }

  for (const node of counterpartNodes) {
    if (!node.parentNode) {
      continue;
    }
    const nodeParagraph = findContainingParagraph(node);
    if (!nodeParagraph || nodeParagraph === sourceParagraph) {
      continue;
    }
    if (!paragraphsToRemove.has(nodeParagraph)) {
      // A marker inside inserted or move-to content disappears during Reject
      // even when its containing paragraph remains. It therefore cannot justify
      // rescuing the opposite boundary from a paragraph being removed.
      let ancestor = parentElement(node);
      let removedWithInsertion = false;
      while (ancestor && ancestor !== nodeParagraph) {
        if (ancestor.tagName === 'w:ins' || ancestor.tagName === 'w:moveTo') {
          removedWithInsertion = true;
          break;
        }
        ancestor = parentElement(ancestor);
      }
      if (removedWithInsertion) continue;
      return true;
    }
  }

  return false;
}

function collectReferencedBookmarkNamesOutsideRemovedParagraphs(
  root: Element,
  paragraphsToRemove: ReadonlySet<Element>
): Set<string> {
  const names = new Set<string>();
  const refRegex = /\b(?:PAGEREF|REF)\s+([^\s\\]+)/g;

  for (const instrText of findAllByTagName(root, 'w:instrText')) {
    const paragraph = findContainingParagraph(instrText);
    if (paragraph && paragraphsToRemove.has(paragraph)) {
      continue;
    }

    const text = getLeafText(instrText) ?? '';
    for (const match of text.matchAll(refRegex)) {
      const name = match[1]?.trim();
      if (name) {
        names.add(name);
      }
    }
  }

  return names;
}

function getBookmarkNameForId(startsById: Map<string, Element[]>, id: string): string | undefined {
  const starts = startsById.get(id);
  if (!starts) return undefined;
  for (const start of starts) {
    const name = start.getAttribute('w:name');
    if (name) return name;
  }
  return undefined;
}

/**
 * Preserve bookmark markers that span outside paragraphs being removed during Reject All.
 *
 * Inserted paragraphs are removed wholesale. If they contain a bookmark boundary whose
 * counterpart sits in a kept paragraph, dropping that boundary corrupts bookmark pairing.
 * Move those boundary markers into adjacent kept paragraphs before removal.
 */
function preserveCrossParagraphBookmarksForReject(
  root: Element,
  paragraphsToRemove: ReadonlySet<Element>
): void {
  if (paragraphsToRemove.size === 0) {
    return;
  }

  const startsById = collectBookmarksById(findAllByTagName(root, 'w:bookmarkStart'));
  const endsById = collectBookmarksById(findAllByTagName(root, 'w:bookmarkEnd'));
  const referencedNamesOutsideRemoved = collectReferencedBookmarkNamesOutsideRemovedParagraphs(
    root,
    paragraphsToRemove
  );

  for (const paragraph of paragraphsToRemove) {
    const startTarget =
      findNeighborParagraphOutsideRemoval(paragraph, paragraphsToRemove, 'next') ??
      findNeighborParagraphOutsideRemoval(paragraph, paragraphsToRemove, 'previous');
    const endTarget =
      findNeighborParagraphOutsideRemoval(paragraph, paragraphsToRemove, 'previous') ??
      findNeighborParagraphOutsideRemoval(paragraph, paragraphsToRemove, 'next');

    if (!startTarget && !endTarget) {
      continue;
    }

    for (const start of findAllByTagName(paragraph, 'w:bookmarkStart')) {
      if (!start.parentNode || !startTarget) {
        continue;
      }

      if (parentElement(start) === paragraph && findFollowingSiblingParagraph(paragraph)) {
        // A direct child of a merging paragraph rides break resolution in
        // document order; pre-moving it here would reorder the boundary
        // relative to the surviving untracked content.
        continue;
      }

      const id = start.getAttribute('w:id');
      if (!id) {
        continue;
      }

      const startName = start.getAttribute('w:name');
      const hasDuplicateStartOutside = hasCounterpartOutsideRemovedParagraphs(
        startsById.get(id),
        paragraphsToRemove,
        paragraph
      );
      if (hasDuplicateStartOutside) {
        // A surviving start marker with this ID already exists outside removed
        // paragraphs. Moving this marker would create duplicate starts after
        // Reject All.
        continue;
      }

      const hasCounterpartOutside = hasCounterpartOutsideRemovedParagraphs(
        endsById.get(id),
        paragraphsToRemove,
        paragraph
      );
      const referencedOutside = startName ? referencedNamesOutsideRemoved.has(startName) : false;

      if (!hasCounterpartOutside && !referencedOutside) {
        continue;
      }

      moveBookmarkMarker(start, startTarget, 'start');
    }

    for (const end of findAllByTagName(paragraph, 'w:bookmarkEnd')) {
      if (!end.parentNode || !endTarget) {
        continue;
      }

      if (parentElement(end) === paragraph && findFollowingSiblingParagraph(paragraph)) {
        // A direct child of a merging paragraph rides break resolution in
        // document order; pre-moving it here would reorder the boundary
        // relative to the surviving untracked content.
        continue;
      }

      const id = end.getAttribute('w:id');
      if (!id) {
        continue;
      }

      const hasDuplicateEndOutside = hasCounterpartOutsideRemovedParagraphs(
        endsById.get(id),
        paragraphsToRemove,
        paragraph
      );
      if (hasDuplicateEndOutside) {
        // A surviving end marker with this ID already exists outside removed
        // paragraphs. Moving this marker would create duplicate ends after
        // Reject All.
        continue;
      }

      const hasCounterpartOutside = hasCounterpartOutsideRemovedParagraphs(
        startsById.get(id),
        paragraphsToRemove,
        paragraph
      );
      const pairedName = getBookmarkNameForId(startsById, id);
      const referencedOutside = pairedName ? referencedNamesOutsideRemoved.has(pairedName) : false;

      if (!hasCounterpartOutside && !referencedOutside) {
        continue;
      }

      moveBookmarkMarker(end, endTarget, 'end');
    }
  }
}

/**
 * Accept all track changes in document XML (AST-based).
 *
 * - Removes w:del elements entirely (deleted content disappears)
 * - Unwraps w:ins elements (inserted content becomes normal)
 * - Handles w:moveFrom (remove) and w:moveTo (unwrap)
 * - Removes format change tracking elements
 *
 * @param documentXml - The document.xml content with track changes
 * @returns Document XML with all changes accepted
 */
export function acceptAllChanges(documentXml: string): string {
  return cachedProjection('accept', documentXml, projectAccepted);
}

function projectAccepted(documentXml: string): string {
  countOperation('projection.accept');
  checkTimeBudget('projection.accept');
  const root = parseDocumentXml(documentXml);

  // Custom XML markup revision ranges first, as docx-core does: unwrapping a
  // deleted container lets its deleted paragraphs merge like any other (#1471).
  resolveCustomXmlRangeRevisions(root, 'accept', false);

  // Row revisions are empty markers under w:trPr, not content wrappers.
  // Accepting a deleted row removes the row itself before the generic w:del
  // sweep removes ordinary deleted content.
  for (const row of rowsWithRevisionMarker(root, 'w:del')) removeResolvedTableRow(row);

  // Merge a paragraph on Accept All iff its paragraph MARK is a tracked deletion
  // (<w:pPr><w:rPr><w:del .../></w:rPr>) — the paragraph BREAK itself was deleted, so accepting
  // the deletion merges the paragraph's surviving content into the following paragraph
  // (resolveParagraphMarkRevision). The contents are deleted only via their own run-level
  // w:del wrappers. This is the Word/LibreOffice-faithful, purely mark-based rule (the
  // accept-side mirror of rejectAllChanges).
  //
  // We deliberately do NOT touch a paragraph based only on content (for example, when all runs
  // are inside w:del or w:moveFrom). A run-level deletion under an UNTRACKED paragraph mark
  // means text was
  // deleted from a pre-existing paragraph; Word and LibreOffice both keep that paragraph (empty)
  // on accept, and a content-based drop over-deletes it. safe-docx's own deleted paragraphs
  // always carry the PPR-DEL mark (wrapParagraphAsDeleted), so the mark-based rule covers them
  // without the old content heuristic.
  const markDeletedParagraphs: Element[] = [];
  for (const p of findAllByTagName(root, 'w:p')) {
    if (paragraphHasParaMarker(p, 'w:del') || paragraphHasParaMarker(p, 'w:moveFrom')) {
      markDeletedParagraphs.push(p);
    }
  }

  // A deleted bookmark endpoint may have a live counterpart outside its
  // wrapper so the combined redline visibly brackets deleted text. Remove that
  // original-side counterpart before accepting the deletion.
  const deletedBookmarkIds = new Set<string>();
  for (const id of bookmarkIdsAroundMoveWrappers(root, 'From')) deletedBookmarkIds.add(id);
  for (const deletion of [
    ...findAllByTagName(root, 'w:del'),
    ...findAllByTagName(root, 'w:moveFrom'),
  ]) {
    for (const tagName of ['w:bookmarkStart', 'w:bookmarkEnd']) {
      for (const boundary of findAllByTagName(deletion, tagName)) {
        const id = boundary.getAttribute('w:id') ?? boundary.getAttributeNS(
          'http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'id');
        if (id) deletedBookmarkIds.add(id);
      }
    }
  }
  for (const paragraph of markDeletedParagraphs) {
    const direct = childElements(paragraph);
    const substantive = direct.filter((child) =>
      !['w:pPr', 'w:bookmarkStart', 'w:bookmarkEnd'].includes(child.tagName));
    if (substantive.length === 0 || !substantive.every((child) =>
      child.tagName === 'w:del' || child.tagName === 'w:moveFrom')) continue;
    for (const id of locallyPairedBookmarkIds(direct)) deletedBookmarkIds.add(id);
  }
  const isInsideRevision = (marker: Element): boolean => {
    let current = parentElement(marker);
    while (current && current !== root) {
      if (['w:del', 'w:ins', 'w:moveFrom', 'w:moveTo'].includes(current.tagName)) return true;
      current = parentElement(current);
    }
    return false;
  };
  for (const tagName of ['w:bookmarkStart', 'w:bookmarkEnd']) {
    for (const marker of findAllByTagName(root, tagName)) {
      const id = marker.getAttribute('w:id') ?? marker.getAttributeNS(
        'http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'id');
      if (id && deletedBookmarkIds.has(id) && !isInsideRevision(marker)) {
        marker.parentNode?.removeChild(marker);
      }
    }
  }

  // Remove w:del elements entirely (deleted content disappears)
  removeAllByTagName(root, 'w:del');

  // Remove w:moveFrom elements entirely
  removeAllByTagName(root, 'w:moveFrom');

  // Remove move range markers
  removeAllByTagName(root, 'w:moveFromRangeStart');
  removeAllByTagName(root, 'w:moveFromRangeEnd');
  removeAllByTagName(root, 'w:moveToRangeStart');
  removeAllByTagName(root, 'w:moveToRangeEnd');

  // Unwrap w:ins elements (keep content, remove wrapper)
  unwrapAllByTagName(root, 'w:ins');

  // Unwrap w:moveTo elements
  unwrapAllByTagName(root, 'w:moveTo');

  // Remove format change tracking
  removeAllByTagName(root, 'w:rPrChange');
  removeAllByTagName(root, 'w:pPrChange');
  removeAllByTagName(root, 'w:trPrChange');
  removeAllByTagName(root, 'w:tcPrChange');
  acceptTableLevelPropertyChanges(root);
  removeAcceptedSectionBreakRemovals(root);
  removeAllByTagName(root, 'w:sectPrChange');
  removeEmptyTablePropertyContainers(root);

  resolveTableCellRevisions(root, 'accept');

  // Strip paragraph-level markers now that changes are accepted.
  removeParaMarkers(root);
  removeEmptyParagraphMarkerContainers(root);

  // Drop hyperlink wrappers emptied by the accepted deletions above first, so that
  // a paragraph with nothing else is resolved as an empty one (#2074).
  removeEmptyHyperlinks(root);

  // Resolve the PPR-DEL-marked paragraphs (their paragraph mark was deleted):
  // merge each into its following paragraph (document order, so consecutive
  // mark-deleted paragraphs cascade forward into the first surviving one).
  const bookmarksById = markDeletedParagraphs.length === 0 ? new Map<string, Element[]>() : collectBookmarksById([
    ...findAllByTagName(root, 'w:bookmarkStart'), ...findAllByTagName(root, 'w:bookmarkEnd')]);
  for (const p of markDeletedParagraphs) {
    rescueBookmarksFromUnmergedEmptyParagraph(root, p, bookmarksById);
    resolveParagraphMarkRevision(p, 'accept');
  }

  return serializeToXml(root);
}

/**
 * Reject all track changes in document XML (AST-based).
 *
 * - Removes w:ins elements entirely (inserted content disappears)
 * - Unwraps w:del elements and converts w:delText to w:t
 * - Handles w:moveFrom (unwrap) and w:moveTo (remove)
 * - Removes format change tracking elements
 *
 * @param documentXml - The document.xml content with track changes
 * @returns Document XML with all changes rejected
 */
export function rejectAllChanges(documentXml: string): string {
  return cachedProjection('reject', documentXml, projectRejected);
}

function projectRejected(documentXml: string): string {
  countOperation('projection.reject');
  checkTimeBudget('projection.reject');
  const root = parseDocumentXml(documentXml);

  // Custom XML markup revision ranges first, as docx-core does (#1471).
  resolveCustomXmlRangeRevisions(root, 'reject', false);

  // Rejecting an inserted row removes the row itself before the generic w:ins
  // sweep removes ordinary inserted content.
  for (const row of rowsWithRevisionMarker(root, 'w:ins')) removeResolvedTableRow(row);

  // Step 1: Merge a paragraph on Reject All iff its paragraph MARK is a tracked
  // insertion (<w:pPr><w:rPr><w:ins .../></w:rPr>) — i.e. the paragraph break itself
  // was inserted, so rejecting the insertion merges the paragraph's surviving content
  // into the following paragraph (resolveParagraphMarkRevision). The contents
  // disappear only via their own run-level w:ins wrappers. This is the
  // Word/LibreOffice-faithful, purely mark-based rule.
  //
  // We deliberately do NOT touch a paragraph based on content (e.g. "all runs are inside
  // w:ins"). A run-level insertion under an UNTRACKED paragraph mark means text was
  // inserted into a pre-existing paragraph; Word and LibreOffice both keep that
  // paragraph (empty) on reject, and a content-based drop over-deletes it. safe-docx's
  // own inserted paragraphs always carry the PPR-INS mark now (wrapParagraphAsInserted),
  // so the mark-based rule covers them without the old content heuristic.
  const markInsertedParagraphs = new Set<Element>();
  for (const p of findAllByTagName(root, 'w:p')) {
    if (paragraphHasParaMarker(p, 'w:ins') || paragraphHasParaMarker(p, 'w:moveTo') ||
        paragraphMarkSnapshotHasInsertion(p)) {
      markInsertedParagraphs.add(p);
    }
  }

  const insertedBookmarkIds = new Set<string>();
  for (const id of bookmarkIdsAroundMoveWrappers(root, 'To')) insertedBookmarkIds.add(id);
  for (const insertion of [
    ...findAllByTagName(root, 'w:ins'),
    ...findAllByTagName(root, 'w:moveTo'),
  ]) {
    for (const tagName of ['w:bookmarkStart', 'w:bookmarkEnd']) {
      for (const boundary of findAllByTagName(insertion, tagName)) {
        const id = boundary.getAttribute('w:id') ?? boundary.getAttributeNS(W_NS, 'id');
        if (id) insertedBookmarkIds.add(id);
      }
    }
  }

  // Bookmarks nested inside w:ins content are dropped with Step 2's wrapper
  // removal, so boundaries whose counterpart lives in a kept paragraph must
  // move out first. (Direct-child bookmarks survive break resolution.)
  preserveCrossParagraphBookmarksForReject(root, markInsertedParagraphs);

  // Whole moved-to paragraphs keep bookmark boundaries outside their content
  // wrappers. Drop fully local pairs with that endpoint, while retaining any
  // cross-paragraph boundaries rescued by the existing projection policy.
  for (const paragraph of markInsertedParagraphs) {
    if (!paragraphHasParaMarker(paragraph, 'w:moveTo')) continue;
    const direct = childElements(paragraph);
    const substantive = direct.filter(child => !['w:pPr', 'w:bookmarkStart', 'w:bookmarkEnd'].includes(child.tagName));
    if (substantive.length === 0 || !substantive.every(child => ['w:ins', 'w:moveTo'].includes(child.tagName))) continue;
    const starts = direct.filter((child) => child.tagName === 'w:bookmarkStart');
    const ends = direct.filter((child) => child.tagName === 'w:bookmarkEnd');
    for (const start of starts) {
      const id = start.getAttributeNS(W_NS, 'id');
      if (id && ends.some((end) => end.getAttributeNS(W_NS, 'id') === id)) {
        insertedBookmarkIds.add(id);
      }
    }
  }

  const isInsideRevision = (marker: Element): boolean => {
    let current = parentElement(marker);
    while (current && current !== root) {
      if (['w:del', 'w:ins', 'w:moveFrom', 'w:moveTo'].includes(current.tagName)) return true;
      current = parentElement(current);
    }
    return false;
  };
  for (const tagName of ['w:bookmarkStart', 'w:bookmarkEnd']) {
    for (const marker of findAllByTagName(root, tagName)) {
      const id = marker.getAttribute('w:id') ?? marker.getAttributeNS(W_NS, 'id');
      if (id && insertedBookmarkIds.has(id) && !isInsideRevision(marker)) {
        marker.parentNode?.removeChild(marker);
      }
    }
  }

  // Step 2: Remove w:ins elements entirely (inserted content disappears)
  removeAllByTagName(root, 'w:ins');

  // Rejecting moved-to content has the same projection effect as rejecting an
  // insertion. Remove it before resolving a moved-to paragraph mark so a
  // terminal moved paragraph is observably empty and can be removed.
  removeAllByTagName(root, 'w:moveTo');

  // Remove move range markers
  removeAllByTagName(root, 'w:moveFromRangeStart');
  removeAllByTagName(root, 'w:moveFromRangeEnd');
  removeAllByTagName(root, 'w:moveToRangeStart');
  removeAllByTagName(root, 'w:moveToRangeEnd');

  // Unwrap w:del elements (keep content, remove wrapper)
  unwrapAllByTagName(root, 'w:del');

  // Unwrap w:moveFrom elements
  unwrapAllByTagName(root, 'w:moveFrom');

  // Convert w:delText to w:t
  for (const delText of findAllByTagName(root, 'w:delText')) {
    renameElement(delText, 'w:t');
  }

  // Convert w:delInstrText to w:instrText
  for (const delInstrText of findAllByTagName(root, 'w:delInstrText')) {
    renameElement(delInstrText, 'w:instrText');
  }

  // Restore original direct paragraph properties before removing format
  // tracking. The pPrChange child is a CT_PPrBase snapshot; paragraph-mark
  // properties and section topology sit outside that base and remain live.
  restoreRunPropertiesFromChanges(root);
  restoreParagraphPropertiesFromChanges(root);
  restoreContainerPropertiesFromChanges(root, 'w:trPrChange', 'w:trPr');
  restoreContainerPropertiesFromChanges(root, 'w:tcPrChange', 'w:tcPr');
  restoreTableLevelPropertiesFromChanges(root);
  restoreSectionPropertiesFromChanges(root);

  // Remove remaining format change tracking
  removeAllByTagName(root, 'w:rPrChange');
  removeAllByTagName(root, 'w:pPrChange');
  removeAllByTagName(root, 'w:trPrChange');
  removeAllByTagName(root, 'w:tcPrChange');
  acceptTableLevelPropertyChanges(root);
  removeAllByTagName(root, 'w:sectPrChange');
  resolveTableCellRevisions(root, 'reject');
  removeEmptyTablePropertyContainers(root);

  // Drop hyperlink wrappers emptied by the rejected insertions above first, so that
  // a paragraph with nothing else is resolved as an empty one (#2074).
  removeEmptyHyperlinks(root);

  // Resolve property history on each original paragraph BEFORE choosing the
  // merged paragraph's formatting, matching the core rejectChanges phases.
  // Otherwise a following paragraph's old snapshot can overwrite the chosen
  // leading format after the merge. Process in document order so consecutive
  // inserted paragraph breaks still cascade into the first surviving one.
  for (const p of markInsertedParagraphs) {
    resolveParagraphMarkRevision(p, 'reject');
  }

  // Strip paragraph-level markers now that changes are rejected.
  removeParaMarkers(root);
  removeEmptyParagraphMarkerContainers(root);

  return serializeToXml(root);
}

function restoreRunPropertiesFromChanges(root: Element): void {
  for (const change of findAllByTagName(root, 'w:rPrChange')) {
    const live = change.parentNode as Element | null;
    if (!live || live.tagName !== 'w:rPr') continue;
    const snapshot = childElements(change).find((child) => child.tagName === 'w:rPr');
    if (!snapshot) continue;
    const restored = childElements(snapshot).map(n => n.cloneNode(true));
    for (const child of childElements(live)) live.removeChild(child);
    for (const child of restored) live.appendChild(child);
  }
}

function restoreContainerPropertiesFromChanges(
  root: Element,
  changeTag: TablePropertyChangeTag,
  propertyTag: TablePropertyContainerTag,
): void {
  for (const change of findAllByTagName(root, changeTag)) {
    const live = change.parentNode as Element | null;
    if (!live || live.tagName !== propertyTag) continue;
    const snapshot = childElements(change).find((child) => child.tagName === propertyTag);
    if (!snapshot) continue;
    const survivors = propertyTag === 'w:tcPr'
      ? childElements(live).filter(n => ['w:cellIns', 'w:cellDel', 'w:cellMerge'].includes(n.tagName)).map(n => n.cloneNode(true) as Element) : [];
    const restored = childElements(snapshot).map(n => n.cloneNode(true) as Element);
    for (const child of childElements(live)) live.removeChild(child);
    for (const child of restored) if (!(survivors.length && ['w:cellIns', 'w:cellDel', 'w:cellMerge'].includes(child.tagName))) live.appendChild(child);
    for (const marker of survivors) live.appendChild(marker);

  }
}

type TablePropertyChangeTag =
  | 'w:trPrChange' | 'w:tcPrChange' | 'w:tblGridChange' | 'w:tblPrChange' | 'w:tblPrExChange';
type TablePropertyContainerTag = 'w:trPr' | 'w:tcPr' | 'w:tblGrid' | 'w:tblPr' | 'w:tblPrEx';

/**
 * Table-level revisions whose single child is the complete prior state of
 * their live parent: `w:tblGridChange` holds the former `w:gridCol` list,
 * `w:tblPrChange` the former table properties and `w:tblPrExChange` the
 * former row-level table-property exceptions.
 */
const TABLE_LEVEL_PROPERTY_CHANGES: ReadonlyArray<readonly [TablePropertyChangeTag, TablePropertyContainerTag]> = [
  ['w:tblGridChange', 'w:tblGrid'],
  ['w:tblPrChange', 'w:tblPr'],
  ['w:tblPrExChange', 'w:tblPrEx'],
];

/**
 * Accept table-grid, table-property and table-property-exception revisions:
 * the live parent already holds the current state, so only the revision record
 * goes. A `w:tblPrEx` left empty by that removal recorded no exception other
 * than the revision itself and is dropped; `w:tblGrid` and `w:tblPr` are
 * required children of `w:tbl` and stay even when empty.
 *
 * Reject runs this after {@link restoreTableLevelPropertiesFromChanges} to
 * clear any record that had no snapshot to restore.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.33
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.34
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.35
 * @see https://github.com/UseJunior/safe-docx/issues/1395
 */
function acceptTableLevelPropertyChanges(root: Element): void {
  for (const [changeTag] of TABLE_LEVEL_PROPERTY_CHANGES) {
    for (const change of findAllByTagName(root, changeTag)) {
      const live = change.parentNode as Element | null;
      live?.removeChild(change);
      if (live?.tagName === 'w:tblPrEx' && childElements(live).length === 0) {
        live.parentNode?.removeChild(live);
      }
    }
  }
}

/**
 * Reject table-grid, table-property and table-property-exception revisions by
 * replacing the live parent's children with the revision's prior-state
 * snapshot (`CT_TblGridBase`, `CT_TblPrBase`, `CT_TblPrExBase`). The snapshot
 * types exclude the revision element, so the restored parent carries none.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.33
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.34
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.35
 * @see https://github.com/UseJunior/safe-docx/issues/1395
 */
function restoreTableLevelPropertiesFromChanges(root: Element): void {
  for (const [changeTag, propertyTag] of TABLE_LEVEL_PROPERTY_CHANGES) {
    restoreContainerPropertiesFromChanges(root, changeTag, propertyTag);
  }
}

/**
 * Drop row, cell and row-exception property containers left without children.
 * An empty `w:tblPrEx` records no exception: rejecting a `w:tblPrExChange`
 * whose snapshot is empty (a row that had no exceptions) leaves one (#1399).
 */
function removeEmptyTablePropertyContainers(root: Element): void {
  for (const propertyTag of ['w:trPr', 'w:tcPr', 'w:tblPrEx']) {
    for (const properties of findAllByTagName(root, propertyTag)) {
      if (childElements(properties).length === 0) properties.parentNode?.removeChild(properties);
    }
  }
}

/**
 * Remove a paragraph-level section break whose tracked prior state is the only
 * content of its live section-properties container. Accepting that revision
 * means accepting the absence of the break; retaining an empty `w:sectPr`
 * would instead create a ghost section. The rule (including keeping an added
 * default-property break) is docx-core's `acceptedSectionBreakRemovalContainer`,
 * shared with native `acceptChanges` so both accept paths agree (#1143).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 */
function removeAcceptedSectionBreakRemovals(root: Element): void {
  for (const change of findAllByTagName(root, 'w:sectPrChange')) {
    const sectionProperties = acceptedSectionBreakRemovalContainer(change);
    sectionProperties?.parentNode?.removeChild(sectionProperties);
  }
}

/**
 * Restore the `CT_SectPrBase` snapshot carried by `w:sectPrChange`. The
 * snapshot cannot hold header/footer references, so the live references are
 * kept ahead of the restored properties, matching docx-core's native reject.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @see https://github.com/UseJunior/safe-docx/issues/944
 */
function restoreSectionPropertiesFromChanges(root: Element): void {
  for (const change of findAllByTagName(root, 'w:sectPrChange')) {
    const live = change.parentNode as Element | null;
    if (!live || live.tagName !== 'w:sectPr') continue;
    const snapshot = childElements(change).find((child) => child.tagName === 'w:sectPr');
    if (!snapshot) continue;
    for (const child of childElements(live)) {
      if (child.tagName === 'w:headerReference' || child.tagName === 'w:footerReference') continue;
      live.removeChild(child);
    }
    for (const child of childElements(snapshot)) {
      if (child.tagName === 'w:headerReference' || child.tagName === 'w:footerReference') continue;
      live.appendChild(child.cloneNode(true));
    }
  }
}

/**
 * Elements whose `w:pPr` may carry a `w:pPrChange`: a paragraph, (in a
 * styles part) a style definition or the paragraph defaults (#1578), and (in
 * a numbering part) a numbering level (#1644).
 */
const PARAGRAPH_PROPERTY_HOSTS = new Set(['w:p', 'w:style', 'w:pPrDefault', 'w:lvl']);

/**
 * Restore the original paragraph-property snapshot carried by `w:pPrChange`.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @see https://github.com/UseJunior/safe-docx/issues/679
 */
function restoreParagraphPropertiesFromChanges(root: Element): void {
  const changes = findAllByTagName(root, 'w:pPrChange');
  for (const change of changes) {
    const livePPr = change.parentNode as Element | null;
    const paragraph = livePPr?.parentNode;
    if (
      !livePPr ||
      livePPr.tagName !== 'w:pPr' ||
      !paragraph ||
      !PARAGRAPH_PROPERTY_HOSTS.has((paragraph as Element).tagName)
    ) {
      continue;
    }

    const snapshot = childElements(change).find((child) => child.tagName === 'w:pPr');
    if (!snapshot) continue;
    const restored = snapshot.cloneNode(true) as Element;

    // CT_PPrBase intentionally excludes these live, non-base children.
    for (const child of childElements(livePPr)) {
      if (child.tagName === 'w:rPr' || child.tagName === 'w:sectPr') {
        if (childElements(restored).some((existing) => existing.tagName === child.tagName)) continue;
        restored.appendChild(child.cloneNode(true));
      }
    }
    paragraph.replaceChild(restored, livePPr);
  }
}

/**
 * Collect the live (non-deleted-spelling) character content under `scope` in
 * document order: `w:t` character data plus the character a `w:sym` stands for.
 *
 * `w:sym` carries its glyph in `@w:char` rather than in character data, so a
 * walk over `w:t` alone reads a document that lost a symbol and a document that
 * kept it as the same string. There is no `w:delSym` — a symbol inside a
 * `w:del` is still spelled `w:sym` — so both spellings of one glyph land in
 * this pass, in the position the glyph actually occupies.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
 * @see https://github.com/UseJunior/safe-docx/issues/793
 */
function collectLiveCharacterContent(scope: Element, out: string[]): void {
  for (const child of childElements(scope)) {
    if (child.tagName === 'w:t') {
      const text = getLeafText(child) ?? '';
      if (text) out.push(text);
      continue;
    }
    if (child.tagName === 'w:sym') {
      const symbol = projectSymbolRun(child) ?? '';
      if (symbol) out.push(symbol);
      continue;
    }
    collectLiveCharacterContent(child, out);
  }
}

/**
 * Extract plain text content from document XML (AST-based).
 *
 * @param documentXml - The document.xml content
 * @returns Plain text content
 */
export function extractTextContent(documentXml: string): string {
  const root = parseDocumentXml(documentXml);
  const texts: string[] = [];

  // Extract text from w:t elements and the glyphs w:sym stands for
  collectLiveCharacterContent(root, texts);

  // Also extract from w:delText (for rejected changes before conversion)
  for (const delText of findAllByTagName(root, 'w:delText')) {
    const text = getLeafText(delText) ?? '';
    if (text) {
      texts.push(text);
    }
  }

  return texts.join('');
}

/**
 * Extract text in document order, respecting paragraph breaks (AST-based).
 *
 * Character content comes from `w:t`, `w:sym` and `w:delText`. The `w:sym`
 * glyph is resolved to the character it stands for so that losing a symbol
 * changes this projection — a `w:t`-only walk cannot tell a document that
 * dropped a symbol from one that kept it.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
 * @see https://github.com/UseJunior/safe-docx/issues/793
 */
export function extractTextWithParagraphs(documentXml: string): string {
  const root = parseDocumentXml(documentXml);
  const paragraphs: string[] = [];

  // Find all paragraphs
  for (const p of findAllByTagName(root, 'w:p')) {
    const texts: string[] = [];

    // Extract text from w:t elements and w:sym glyphs within this paragraph
    collectLiveCharacterContent(p, texts);

    // Also check w:delText
    for (const delText of findAllByTagName(p, 'w:delText')) {
      const text = getLeafText(delText) ?? '';
      if (text) {
        texts.push(text);
      }
    }

    paragraphs.push(texts.join(''));
  }

  return paragraphs.join('\n');
}

/**
 * Normalize text for comparison (handles whitespace differences).
 *
 * Performs the following normalization:
 * - Convert CRLF and CR to LF
 * - Convert tabs to spaces
 * - Collapse multiple spaces to single space
 * - Strip trailing spaces from each line
 * - Collapse multiple newlines to single newline
 * - Trim leading/trailing whitespace
 */
export function normalizeText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/ +/g, ' ')
    .replace(/ \n/g, '\n') // Strip trailing spaces from lines
    .replace(/\n /g, '\n') // Strip leading spaces from lines
    .replace(/\n+/g, '\n')
    .trim();
}

/**
 * Normalize a layout-character round-trip projection for the publication gate.
 *
 * The same whitespace tolerance as {@link normalizeText}, except that the
 * projected layout characters survive: tabs stay tabs instead of becoming
 * spaces that then collapse, and the document ends are trimmed of whitespace
 * other than tab, line break and page break. Otherwise dropping one of two
 * consecutive tabs, a tab beside a space, or a break that ends the story would
 * normalize away. Repeated paragraph breaks still collapse; empty paragraphs
 * are the paragraph-topology check's concern, not the text check's.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1026
 */
export function normalizeLayoutPreservingText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/ +/g, ' ')
    .replace(/ \n/g, '\n')
    .replace(/\n /g, '\n')
    .replace(/\n+/g, '\n')
    .replace(/^[^\S\t\v\f]+|[^\S\t\v\f]+$/gu, '');
}

/**
 * Compare two texts and return detailed differences.
 *
 * `normalize` decides `normalizedIdentical`; it defaults to
 * {@link normalizeText}.
 */
export function compareTexts(
  expected: string,
  actual: string,
  normalize: (text: string) => string = normalizeText,
): {
  identical: boolean;
  normalizedIdentical: boolean;
  expectedLength: number;
  actualLength: number;
  differences: string[];
} {
  const normalizedExpected = normalize(expected);
  const normalizedActual = normalize(actual);

  const differences: string[] = [];

  if (expected !== actual) {
    // Find first difference
    let firstDiff = 0;
    while (firstDiff < expected.length && firstDiff < actual.length) {
      if (expected[firstDiff] !== actual[firstDiff]) {
        break;
      }
      firstDiff++;
    }

    if (firstDiff < expected.length || firstDiff < actual.length) {
      const context = 50;
      const start = Math.max(0, firstDiff - context);
      const expectedSnippet = expected.slice(start, firstDiff + context);
      const actualSnippet = actual.slice(start, firstDiff + context);

      differences.push(`First difference at position ${firstDiff}:`);
      differences.push(`  Expected: "...${expectedSnippet}..."`);
      differences.push(`  Actual:   "...${actualSnippet}..."`);
    }
  }

  return {
    identical: expected === actual,
    normalizedIdentical: normalizedExpected === normalizedActual,
    expectedLength: expected.length,
    actualLength: actual.length,
    differences,
  };
}

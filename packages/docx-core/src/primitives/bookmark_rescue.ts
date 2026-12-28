/**
 * Keeps a bookmark whole when a paragraph that holds one of its ends goes.
 * Accept All and an untracked paragraph deletion share this, so both put the
 * end in the same place. Imports only the leaf modules below text.ts.
 */

import { OOXML } from './namespaces.js';
import { canSafelyRemoveEmptyParagraph, findFollowingSiblingParagraph } from './paragraph_structure.js';

const W_NS = OOXML.W_NS;

function isW(node: Node | null, localName: string): node is Element {
  return !!node && node.nodeType === 1 && (node as Element).namespaceURI === W_NS
    && (node as Element).localName === localName;
}

/** Every bookmark start and end under a root, by id. */
export function bookmarkMarkersById(root: Element): Map<string, Element[]> {
  const byId = new Map<string, Element[]>();
  for (const name of ['bookmarkStart', 'bookmarkEnd']) {
    for (const marker of Array.from(root.getElementsByTagNameNS(W_NS, name))) {
      const id = marker.getAttributeNS(W_NS, 'id') ?? marker.getAttribute('w:id');
      if (!id) continue;
      const bucket = byId.get(id);
      if (bucket) bucket.push(marker);
      else byId.set(id, [marker]);
    }
  }
  return byId;
}

/**
 * An emptied paragraph with no following sibling paragraph has no break to
 * merge into and is removed, taking its direct children with it. A bookmark
 * boundary there whose opposite endpoint survives elsewhere would be orphaned,
 * so move it first to the nearest same-story paragraph in document order
 * (#1019): appended to the previous one, else prepended to the next. The caller
 * makes sure that nothing but markers is lost with the paragraph.
 */
export function rescueBookmarksFromUnmergedEmptyParagraph(
  root: Element,
  p: Element,
  bookmarksById: ReadonlyMap<string, readonly Element[]>,
): void {
  if (!Array.from(p.childNodes).some(c => isW(c, 'bookmarkStart') || isW(c, 'bookmarkEnd'))) return;
  if (!p.parentNode || findFollowingSiblingParagraph(p) || !canSafelyRemoveEmptyParagraph(p)) return;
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

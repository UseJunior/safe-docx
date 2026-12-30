/**
 * Keeps a bookmark, a permission or a comment range whole when a paragraph that
 * holds one of its ends goes. Imports only the leaf modules below text.ts.
 */

import { OOXML } from './namespaces.js';
import { canSafelyRemoveEmptyParagraph, findFollowingSiblingParagraph } from './paragraph_structure.js';

const W_NS = OOXML.W_NS;

function isW(node: Node | null, localName: string): node is Element {
  return !!node && node.nodeType === 1 && (node as Element).namespaceURI === W_NS
    && (node as Element).localName === localName;
}

/** Ranges written as a start and an end marker with the same id; each family numbers its own. */
const FAMILIES = [['bookmarkStart', 'bookmarkEnd'], ['permStart', 'permEnd'], ['commentRangeStart', 'commentRangeEnd'],
  ['moveFromRangeStart', 'moveFromRangeEnd'], ['moveToRangeStart', 'moveToRangeEnd']] as const;
/** The other end's element name, by element name. */
export const PARTNER = new Map<string, string>(FAMILIES.flatMap(([start, end]) => [[start, end], [end, start]]));

export function isRangeMarker(node: Node): node is Element {
  return node.nodeType === 1 && (node as Element).namespaceURI === W_NS && PARTNER.has((node as Element).localName);
}

/** The family and id of a range marker. */
export function rangeKey(marker: Element): string | null {
  const id = marker.getAttributeNS(W_NS, 'id') ?? marker.getAttribute('w:id');
  return id ? `${marker.localName.replace(/(Start|End)$/, '')}:${id}` : null;
}

/** Every range marker under a root, by {@link rangeKey}. */
export function rangeMarkersByKey(root: Element): Map<string, Element[]> {
  const byKey = new Map<string, Element[]>();
  for (const name of PARTNER.keys()) {
    for (const marker of Array.from(root.getElementsByTagNameNS(W_NS, name))) {
      const key = rangeKey(marker);
      if (!key) continue;
      const bucket = byKey.get(key);
      if (bucket) bucket.push(marker);
      else byKey.set(key, [marker]);
    }
  }
  return byKey;
}

/**
 * An emptied paragraph with no following sibling paragraph has no break to
 * merge into and is removed, taking its direct children with it. A range
 * boundary there whose opposite endpoint survives elsewhere would be orphaned,
 * so move it first to the nearest same-story paragraph in document order
 * (#1019): appended to the previous one, else prepended to the next. The caller
 * makes sure that nothing but markers is lost with the paragraph.
 */
export function rescueRangesFromUnmergedEmptyParagraph(
  root: Element,
  p: Element,
  markersByKey: ReadonlyMap<string, readonly Element[]>,
): void {
  if (!Array.from(p.childNodes).some(isRangeMarker)) return;
  if (!p.parentNode || findFollowingSiblingParagraph(p) || !canSafelyRemoveEmptyParagraph(p)) return;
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
  const attachedOfKind = (localName: string, key: string) => (markersByKey.get(key) ?? [])
    .filter(other => other.localName === localName && storyOf(other));
  const pairedInStory = (marker: Element, key: string) => {
    const same = attachedOfKind(marker.localName, key);
    const other = attachedOfKind(PARTNER.get(marker.localName)!, key);
    return same.length === 1 && other.length === 1 && storyOf(other[0]!) === story;
  };
  const boundaries = Array.from(p.childNodes).filter(isRangeMarker);
  let rescued = boundaries.filter((marker) => {
    const key = rangeKey(marker);
    return !!key && pairedInStory(marker, key);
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
    const key = rangeKey(marker);
    if (!key || rescued.includes(marker)) continue;
    const peers = markersByKey.get(key) ?? [];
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

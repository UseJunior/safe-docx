import { OOXML } from './namespaces.js';
import { RANGE_MARKUP_BLOCK_SIBLING_LOCALS } from './paragraph_structure.js';

const children = (element: Element): Element[] =>
  Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1);

const isRangeMarkup = (element: Element): boolean =>
  element.namespaceURI === OOXML.W_NS && RANGE_MARKUP_BLOCK_SIBLING_LOCALS.has(element.localName ?? '');

const holdsContent = (link: Element): boolean => children(link).some((child) => !isRangeMarkup(child));

/** The links that hold something, to be passed to `removeEmptiedHyperlinks` later. */
export function hyperlinksWithContent(root: Element): Element[] {
  return Array.from(root.getElementsByTagNameNS(OOXML.W_NS, 'hyperlink')).filter(holdsContent);
}

/**
 * Remove each of these links that accepting or rejecting changes, or a direct
 * edit, has emptied.
 * An empty link shows nothing, but it would make its paragraph count as one
 * with content when paragraphs are joined, so call this before that step.
 * Bookmarks and other range marks in the link stay, in its place.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 * @see https://github.com/UseJunior/safe-docx/issues/2094
 */
export function removeEmptiedHyperlinks(links: readonly Element[]): void {
  // From the inside out: a link that held only an emptied link is empty too.
  for (const link of [...links].reverse()) {
    const parent = link.parentNode;
    if (!parent || holdsContent(link)) continue;
    for (const mark of children(link)) parent.insertBefore(mark, link);
    parent.removeChild(link);
  }
}

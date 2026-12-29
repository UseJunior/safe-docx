import { OOXML } from './namespaces.js';
import { RANGE_MARKUP_BLOCK_SIBLING_LOCALS } from './paragraph_structure.js';

const children = (element: Element): Element[] =>
  Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1);

const isRangeMarkup = (element: Element): boolean =>
  element.namespaceURI === OOXML.W_NS && RANGE_MARKUP_BLOCK_SIBLING_LOCALS.has(element.localName ?? '');

const holdsContent = (container: Element): boolean => children(container).some((child) => !isRangeMarkup(child));

/** The links and tracked insertions that hold something, to be passed to `removeEmptiedContainers` later. */
export function containersWithContent(root: Element): Element[] {
  return ['hyperlink', 'ins'].flatMap((name) => Array.from(root.getElementsByTagNameNS(OOXML.W_NS, name))).filter(holdsContent);
}

/**
 * Remove each of these links and insertions that accepting or rejecting
 * changes, or a direct edit, has emptied. Word keeps neither.
 * An empty one shows nothing, but it would make its paragraph count as one
 * with content when paragraphs are joined, so call this before that step.
 * Bookmarks and other range marks in it stay, in its place.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @see https://github.com/UseJunior/safe-docx/issues/2094
 * @see https://github.com/UseJunior/safe-docx/issues/2066
 */
export function removeEmptiedContainers(containers: readonly Element[]): void {
  const candidates = new Set<Node>(containers);
  for (const start of containers) {
    // Upwards from each one: a container that held only an emptied one is empty too.
    let container: Element | null = start;
    while (container?.parentNode && !holdsContent(container)) {
      const parent: Node = container.parentNode;
      for (const mark of children(container)) parent.insertBefore(mark, container);
      parent.removeChild(container);
      container = candidates.has(parent) ? parent as Element : null;
    }
  }
}

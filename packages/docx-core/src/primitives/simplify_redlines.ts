/**
 * simplify_redlines — merge adjacent same-author tracked-change wrappers.
 *
 * Consolidates consecutive `w:ins`, `w:del`, `w:moveFrom`, or `w:moveTo`
 * wrappers that share the same `w:author` attribute and local name.
 * Does not merge across different change types or non-whitespace separators.
 */

import { OOXML, W } from './namespaces.js';
import { getAttributeSafe } from './xml-helpers.js';

export type SimplifyRedlinesResult = {
  wrappersConsolidated: number;
};

// ── Tracked-change wrapper local names ────────────────────────────────

const TC_WRAPPER_LOCALS = new Set(['ins', 'del', 'moveFrom', 'moveTo']);

// ── Helpers ───────────────────────────────────────────────────────────

function isTcWrapper(node: Node): node is Element {
  return (
    node.nodeType === 1 &&
    (node as Element).namespaceURI === OOXML.W_NS &&
    TC_WRAPPER_LOCALS.has((node as Element).localName)
  );
}

function getAuthor(el: Element): string | null {
  return (
    el.getAttributeNS(OOXML.W_NS, 'author') ?? el.getAttribute('w:author')
  );
}

/**
 * Check whether a node is ignorable whitespace between wrappers.
 * Only pure-whitespace text nodes are ignorable.
 */
function isIgnorableWhitespace(node: Node): boolean {
  return node.nodeType === 3 && /^\s*$/.test(node.textContent ?? '');
}

// ── Core logic ────────────────────────────────────────────────────────

/**
 * Within a single container element, find groups of adjacent same-type,
 * same-author tracked-change wrappers (possibly separated by whitespace
 * text nodes) and merge them.
 */
function simplifyContainer(container: Element, preserveRevisionIds: boolean): number {
  let consolidated = 0;
  let child = container.firstChild;

  while (child) {
    if (!isTcWrapper(child)) {
      child = child.nextSibling;
      continue;
    }

    // `child` is a tracked-change wrapper — start scanning for mergeable
    // siblings of the same type and author.
    const anchor = child as Element;
    const anchorLocal = anchor.localName;
    const anchorAuthor = getAuthor(anchor);
    const anchorId = getAttributeSafe(anchor, OOXML.W_NS, 'id', 'w');

    let scan = anchor.nextSibling;
    while (scan) {
      // Skip ignorable whitespace between wrappers
      if (isIgnorableWhitespace(scan)) {
        scan = scan.nextSibling;
        continue;
      }

      // If the next significant node is a matching wrapper, merge it.
      if (
        isTcWrapper(scan) &&
        (scan as Element).localName === anchorLocal &&
        getAuthor(scan as Element) === anchorAuthor &&
        (!preserveRevisionIds || getAttributeSafe(scan, OOXML.W_NS, 'id', 'w') === anchorId)
      ) {
        const toMerge = scan as Element;
        scan = toMerge.nextSibling;

        // Move all children from `toMerge` into `anchor`.
        while (toMerge.firstChild) {
          anchor.appendChild(toMerge.firstChild);
        }
        container.removeChild(toMerge);
        consolidated++;
        continue;
      }

      // Any other element or non-whitespace text node breaks the chain.
      break;
    }

    child = anchor.nextSibling;
  }

  return consolidated;
}

// ── Public API ────────────────────────────────────────────────────────

/**
 * Simplify tracked-change wrappers across all paragraphs in the document
 * body by merging adjacent same-type, same-author wrappers.
 *
 * Automatic normalization preserves distinct IDs so a reviewer can still
 * select either change and the allocator sees every existing ID.
 * @see https://github.com/UseJunior/safe-docx/issues/1853
 */
export function simplifyRedlines(doc: Document, options: { preserveRevisionIds?: boolean } = {}): SimplifyRedlinesResult {
  const body = doc.getElementsByTagNameNS(OOXML.W_NS, W.body).item(0);
  if (!body) return { wrappersConsolidated: 0 };

  let total = 0;

  // Process each paragraph as a container
  const paragraphs = Array.from(
    body.getElementsByTagNameNS(OOXML.W_NS, W.p),
  );
  for (const p of paragraphs) {
    total += simplifyContainer(p, options.preserveRevisionIds === true);
  }

  return { wrappersConsolidated: total };
}

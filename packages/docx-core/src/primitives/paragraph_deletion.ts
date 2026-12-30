/** Deletion of whole paragraphs. Apart from `text.ts`, which Accept All itself reaches through the table code. */

import { OOXML } from './namespaces.js';
import { acceptChanges } from './accept_changes.js';
import { PARTNER, isRangeMarker, rangeKey } from './bookmark_rescue.js';
import { assertDeletableParagraph, trackParagraphDeletion } from './text.js';
import { createRevisionContext, type RevisionContext } from '../revisions/emit.js';

const REVISIONS = ['ins', 'del', 'moveFrom', 'moveTo'];

/**
 * Delete whole paragraphs of one part, with everything in them.
 *
 * A paragraph that its container cannot lose stays and is emptied instead: the
 * only one in a body, cell, text box or content control, one that ends a cell
 * or body after a table, one that separates two tables, and one that ends a
 * section. Word keeps those too.
 *
 * With a revision context the content becomes tracked deletions, and the
 * paragraph mark is deleted only when the paragraph goes. Without one the same
 * deletions are made and accepted at once, so Accept All of the first reads as
 * the second. Where a bookmark goes depends on all the paragraphs that are
 * deleted together, so give them in one call (#2138).
 *
 * Returns, for each paragraph, whether it goes (`removed`) or stays empty
 * (`emptied`). A refusal leaves every paragraph as it was.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @see https://github.com/UseJunior/safe-docx/issues/1957
 * @see https://github.com/UseJunior/safe-docx/issues/2069
 */
export function deleteWholeParagraphs(paragraphs: readonly Element[], ctx?: RevisionContext): Array<'removed' | 'emptied'> {
  for (const p of paragraphs) assertDeletableParagraph(p);
  if (ctx) return paragraphs.map((p) => trackParagraphDeletion(p, ctx));

  // Not ownerDocument: in a forked document that is not always the tree a paragraph is in.
  let doc: Node | null = paragraphs[0] ?? null;
  while (doc?.parentNode) doc = doc.parentNode;
  if (!doc) return [];
  if (doc.nodeType !== 9) throw new Error('The paragraph is not in a document.');

  for (const p of paragraphs) keepSpanningMarkers(p);
  // A private context, whose ids no one sees, marks what the filter then accepts.
  const own = createRevisionContext({ author: UNTRACKED_DELETION, date: null });
  // A change that was pending in a paragraph goes with the paragraph.
  const pending = new Set(paragraphs.filter((p) => trackParagraphDeletion(p, own) === 'removed')
    .flatMap((p) => REVISIONS.flatMap((name) => Array.from(p.getElementsByTagNameNS(OOXML.W_NS, name)))));
  acceptChanges(doc as Document, { filter: (el) => pending.has(el) || el.getAttributeNS(OOXML.W_NS, 'author') === UNTRACKED_DELETION });
  // When every paragraph of a container is deleted, the last one stays.
  return paragraphs.map((p) => p.parentNode ? 'emptied' : 'removed');
}

/** No document has this author: XML cannot hold the character. */
const UNTRACKED_DELETION = '\0untracked deletion';

/**
 * Accept All drops a bookmark when one end is inside deleted content, such as
 * a content control. An end whose partner is outside the paragraph is moved
 * next to that content, so the bookmark survives in the text that is left.
 */
function keepSpanningMarkers(p: Element): void {
  const markers = Array.from(p.getElementsByTagNameNS(OOXML.W_NS, '*')).filter(isRangeMarker);
  for (const marker of markers) {
    if (marker.parentNode === p) continue;
    if (markers.some((other) => other.localName === PARTNER.get(marker.localName) && rangeKey(other) === rangeKey(marker))) continue;
    let content: Node = marker;
    while (content.parentNode !== p) content = content.parentNode!;
    p.insertBefore(marker, content);
  }
}

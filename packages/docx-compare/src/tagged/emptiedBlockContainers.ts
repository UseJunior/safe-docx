/**
 * The block container shell a whole inserted or deleted `w:sdt` or
 * `w:customXml` leaves behind. No revision particle can wrap a block
 * container, so the projection that removes its content keeps the container,
 * emptied, with one placeholder paragraph; the comparison reports it as a
 * `contentControl` unrepresented change. Publication checks that measure
 * paragraphs recognise that placeholder through these helpers.
 *
 * A source document can hold such a container already: an earlier author
 * inserted its whole content with tracking. Reject All then leaves the same
 * placeholder in the source and in the redline, and both are measured.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1386
 * @see https://github.com/UseJunior/safe-docx/issues/1102
 * @see https://github.com/UseJunior/safe-docx/issues/1971
 */

import { childElements, findChildByTagName } from '@usejunior/docx-core';
import { isBlockContainer } from './blockContainer.js';
import { parseDocumentXml, serializeToXml } from './xmlToWmlElement.js';
import { unusedPrivateAttributeNames } from './privateAttributeNames.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import { blankParagraphStretches, type BlankParagraph } from '../fieldComparisonSemantics.js';

/**
 * Base name of the marker stamped (on a measurement copy only) onto each block
 * container whose whole content the candidate tracks as one revision kind, so
 * the projection that removes that content can recognise the container shell
 * it leaves behind. Each measurement uses the base, or the base with the first
 * numeric suffix the candidate does not carry, so an input container that
 * already carries the name is never read as marked (#1953).
 */
export const EMPTIED_CONTAINER_MARKER = 'data-sdx-emptied-by';

/** Whether a paragraph's mark (`w:pPr/w:rPr`) carries a tracked `w:ins`/`w:del`. */
function hasParagraphMarkRevision(paragraph: Element, revision: 'w:ins' | 'w:del'): boolean {
  const pPr = findChildByTagName(paragraph, 'w:pPr');
  const rPr = pPr ? findChildByTagName(pPr, 'w:rPr') : undefined;
  return Boolean(rPr && findChildByTagName(rPr, revision));
}

/**
 * Whether a paragraph sits in a table row, inside `container`, whose row
 * revision marker (`w:trPr/w:ins` or `w:trPr/w:del`) removes the row with the
 * projection. The final paragraph of a deleted cell keeps an unmarked
 * paragraph mark, so the row marker is what tracks it.
 */
function inTrackedRow(paragraph: Element, container: Element, revision: 'w:ins' | 'w:del'): boolean {
  for (let node = paragraph.parentNode as Element | null; node && node !== container; node = node.parentNode as Element | null) {
    if (node.tagName !== 'w:tr') continue;
    const trPr = findChildByTagName(node, 'w:trPr');
    if (trPr && findChildByTagName(trPr, revision)) return true;
  }
  return false;
}

/**
 * Stamp every block `w:sdt`/`w:customXml` of a tracked candidate whose
 * paragraphs all carry a `revision` paragraph mark, or sit in a row tracked
 * with that revision: the whole inserted (or deleted) container of #1386.
 * Reject All (or Accept All) removes its content but keeps the container,
 * emptied, with one placeholder paragraph. Returns the marked XML and the
 * marker name to pass to the placeholder readers for it and its projections.
 *
 * `sourceProjectionXml` is the source document the projection has to give
 * back. A container whose placeholder the source projection holds too is left
 * unmarked, so that the readers measure the paragraph on both sides (#1971).
 */
export function markWholeTrackedContainers(
  candidateXml: string,
  revision: 'w:ins' | 'w:del',
  sourceProjectionXml?: string,
): { xml: string; marker: string } {
  const root = parseDocumentXml(candidateXml);
  const marker = unusedPrivateAttributeNames([root], [EMPTIED_CONTAINER_MARKER])[EMPTIED_CONTAINER_MARKER];
  const containers = [
    ...Array.from(root.getElementsByTagName('w:sdt')),
    ...Array.from(root.getElementsByTagName('w:customXml')),
  ];
  const marked = new Map<string, Element>();
  for (const container of containers) {
    if (!isBlockContainer(container)) continue;
    const paragraphs = Array.from(container.getElementsByTagName('w:p'));
    if (paragraphs.length === 0) continue;
    if (!paragraphs.every((paragraph) => hasParagraphMarkRevision(paragraph, revision)
      || inTrackedRow(paragraph, container, revision))) continue;
    const stamp = `${revision} ${marked.size + 1}`;
    container.setAttribute(marker, stamp);
    marked.set(stamp, container);
  }
  if (marked.size === 0) return { xml: candidateXml, marker };
  const xml = serializeToXml(root);
  if (sourceProjectionXml === undefined) return { xml, marker };
  const project = revision === 'w:ins' ? rejectAllChanges : acceptAllChanges;
  const shared = placeholdersInSource(
    blankParagraphStretches(sourceProjectionXml), blankParagraphStretches(project(xml), marker));
  if (shared.length === 0) return { xml, marker };
  for (const stamp of shared) {
    marked.get(stamp)!.removeAttribute(marker);
    marked.delete(stamp);
  }
  return { xml: marked.size > 0 ? serializeToXml(root) : candidateXml, marker };
}

/** More pairings than this in one stretch are paired by order alone. */
const MAX_WEIGHED_PAIRINGS = 250_000;

/**
 * The stamps of the placeholders that the source projection holds too.
 *
 * Paragraphs with text pair up in order, so each stretch of empty paragraphs
 * between them is settled alone. Only the empty paragraphs that stand alone in
 * a container are looked at: as many placeholders are paired as the source has
 * more of them than the candidate has without its placeholders. An ordinary
 * empty line, lost or added, therefore never changes which are paired, and the
 * readers still count it.
 */
function placeholdersInSource(source: BlankParagraph[][], candidate: BlankParagraph[][]): string[] {
  if (source.length !== candidate.length) return [];
  // A story of placeholders only reads as no paragraph, which already equals
  // one empty paragraph (`canonicalTopology` in pipeline.ts).
  if (source.length === 1 && source[0]!.length === 1 && candidate[0]!.every((paragraph) => paragraph.emptiedStamp)) return [];
  return source.flatMap((expected, index) => pairPlaceholders(aloneInContainers(expected), aloneInContainers(candidate[index]!)));
}

interface PlacedParagraph extends BlankParagraph {
  /** How many ordinary empty lines of the stretch come before it. */
  linesBefore: number;
}

function aloneInContainers(stretch: BlankParagraph[]): PlacedParagraph[] {
  let linesBefore = 0;
  return stretch.flatMap((paragraph) => {
    if (paragraph.aloneInContainer) return [{ ...paragraph, linesBefore }];
    linesBefore++;
    return [];
  });
}

function pairPlaceholders(expected: PlacedParagraph[], actual: PlacedParagraph[]): string[] {
  const stamps = actual.flatMap((paragraph) => paragraph.emptiedStamp ?? []);
  const surplus = actual.length - expected.length;
  if (surplus >= stamps.length) return [];
  if (surplus <= 0) return stamps;
  if (actual.length * surplus > MAX_WEIGHED_PAIRINGS) return stamps.slice(surplus);
  // Leave out `surplus` placeholders so that the rest pairs up in order. Among
  // the ways to do that, take the one where the most paragraph properties and
  // places among the ordinary empty lines are equal, and of several, the one
  // that leaves out the earliest.
  // `best[left]` is the best pairing of the paragraphs read so far with `left`
  // placeholders left out.
  type Pairing = { equal: number; stamp?: string; previous?: Pairing } | undefined;
  let best: Pairing[] = [{ equal: 0 }];
  actual.forEach((paragraph, read) => {
    const next: Pairing[] = [];
    for (let left = 0; left <= surplus; left++) {
      const counterpart = expected[read - left];
      const before = best[left];
      const paired: Pairing = before && counterpart ? {
        equal: before.equal
          + (counterpart.propertySignature === paragraph.propertySignature ? 1 : 0)
          + (counterpart.linesBefore === paragraph.linesBefore ? 1 : 0),
        stamp: paragraph.emptiedStamp,
        previous: before,
      } : undefined;
      const without = left > 0 && paragraph.emptiedStamp ? best[left - 1] : undefined;
      next.push(paired && (!without || paired.equal >= without.equal) ? paired : without);
    }
    best = next;
  });
  const paired: string[] = [];
  for (let pairing = best[surplus]; pairing; pairing = pairing.previous) {
    if (pairing.stamp) paired.push(pairing.stamp);
  }
  return paired;
}

/**
 * The sole paragraph of a block container the candidate inserted or deleted
 * whole, as the projection removing its content leaves it (#1386). Only a
 * container stamped by `markWholeTrackedContainers` under `marker` qualifies,
 * so an empty control both documents hold keeps its formatting measured. XML
 * that was not marked is read with no `marker`, and then nothing qualifies.
 */
export function isEmptiedContainerPlaceholder(paragraph: Element, marker: string | undefined): boolean {
  if (!marker) return false;
  const parent = paragraph.parentNode as Element | null;
  if (!parent || !['w:sdtContent', 'w:customXml'].includes(parent.tagName)) return false;
  const container = parent.tagName === 'w:sdtContent' ? parent.parentNode as Element | null : parent;
  if (!container?.getAttribute(marker)) return false;
  return childElements(parent).filter((sibling) => sibling.tagName !== 'w:customXmlPr').length === 1;
}

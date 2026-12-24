/**
 * Paragraph-property parity between a projection and the source it must
 * reproduce.
 *
 * A text-only round trip cannot see which paragraph mark survives a merge:
 * when Accept All removes a deleted paragraph mark, the paragraph's content
 * joins the following paragraph and takes the properties of the mark that
 * survives (ECMA-376 Part 1 § 17.13.5.15). A redline that deletes the wrong
 * mark keeps every character in place and still loses a page break, an
 * alignment or an indent. This module compares each surviving paragraph's
 * `w:pPr` instead.
 *
 * The comparison is over a canonical signature of `w:pPr`:
 * - `w:rPr` (the paragraph mark's run properties, including the `w:ins` /
 *   `w:del` mark revision markers themselves) is not a paragraph property
 *   and is left out;
 * - `w:pPrChange` is left out: each projection has already resolved it
 *   (Reject All restores the recorded properties, Accept All drops the record),
 *   so any residue is a revision record rather than a property;
 * - `w:sectPr` is left out: section breaks have their own gates;
 * - `w:rsid*` attributes are left out, and child order does not matter.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @see https://github.com/UseJunior/safe-docx/issues/1493
 */

import { childElements, findAllByTagName, resolveCustomXmlRangeRevisions } from '@usejunior/docx-core';
import { REVISION_WRAPPER_ELEMENT_NAME_SET } from '@usejunior/docx-core/revisions';
import { isRsidAttribute, isWordSaveMarker } from './wordSaveMarkers.js';
import { parseDocumentXml, serializeToXml } from './xmlToWmlElement.js';
import {
  acceptAllChanges,
  findFollowingSiblingParagraph,
  followingBlockKind,
  paragraphMarkSnapshotHasInsertion,
  rejectAllChanges,
} from './trackChangesAcceptorAst.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** `w:pPr` children that are not compared (see the module comment). */
const EXCLUDED_PROPERTY_CHILDREN = new Set(['rPr', 'pPrChange', 'sectPr']);

function canonicalElement(element: Element): string {
  const attributes = Array.from(element.attributes)
    .filter((attribute) => !attribute.name.startsWith('xmlns') && !isRsidAttribute(attribute))
    .map((attribute) => `${attribute.namespaceURI ?? ''}:${attribute.localName ?? attribute.name}=${attribute.value}`)
    .sort();
  const children = childElements(element as never)
    .map((child) => canonicalElement(child as unknown as Element))
    .sort();
  const text = children.length === 0 ? (element.textContent ?? '').trim() : '';
  return `<${element.namespaceURI ?? ''}:${element.localName}[${attributes.join(',')}]${text}{${children.join('')}}>`;
}

/**
 * The canonical signature of a paragraph's own properties; the empty string
 * when it has no `w:pPr` or only excluded children.
 */
export function paragraphPropertySignature(paragraph: Element): string {
  const pPr = childElements(paragraph as never)
    .find((child) => (child as unknown as Element).namespaceURI === W_NS &&
      (child as unknown as Element).localName === 'pPr') as unknown as Element | undefined;
  if (!pPr) return '';
  return childElements(pPr as never)
    .map((child) => child as unknown as Element)
    .filter((child) => !(child.namespaceURI === W_NS && EXCLUDED_PROPERTY_CHILDREN.has(child.localName)))
    .map(canonicalElement)
    .sort()
    .join('');
}

/**
 * The canonical signature of a paragraph mark's own run properties
 * (`w:pPr/w:rPr`): its glyph formatting, without the mark's revision markers,
 * plus any pending `w:rPrChange` snapshot. Two paragraphs with equal
 * signatures leave the same mark formatting whichever of their marks survives
 * a merge (#1664).
 */
export function paragraphMarkSignature(paragraph: Element): string {
  const paragraphProperties = directChild(paragraph, 'pPr');
  const markProperties = paragraphProperties && directChild(paragraphProperties, 'rPr');
  if (!markProperties) return '';
  const glyph = (properties: Element | undefined): string => properties
    ? childElements(properties as never)
      .map((child) => child as unknown as Element)
      .filter((child) => !(child.namespaceURI === W_NS &&
        (MARK_REVISION_MARKERS.has(child.localName) || child.localName === 'rPrChange')))
      .map(canonicalElement)
      .sort()
      .join('')
    : '';
  const record = directChild(markProperties, 'rPrChange');
  return record ? `${glyph(markProperties)}|${glyph(directChild(record, 'rPr'))}` : glyph(markProperties);
}

/** Where a projection's paragraph properties first depart from the source's. */
export interface ParagraphPropertyMismatch {
  /** Index into the paragraph-topology projection. */
  paragraphIndex: number;
  /** The paragraph's projected text, to locate it. */
  paragraphText: string;
  expectedProperties: string;
  actualProperties: string;
  /** How many paragraphs differ in all. */
  mismatchedParagraphCount: number;
}

/**
 * Compare paragraph properties index by index. Only meaningful when the two
 * projections have the same paragraph topology; a paragraph-count difference
 * is the topology check's finding, so the shorter projection bounds the walk
 * (a trailing terminal-mark residue paragraph is ignored the same way).
 */
export function compareParagraphProperties(
  expected: readonly string[],
  actual: readonly string[],
  actualTexts: readonly string[],
): ParagraphPropertyMismatch | undefined {
  const length = Math.min(expected.length, actual.length);
  let first = -1;
  let count = 0;
  for (let index = 0; index < length; index++) {
    if (expected[index] === actual[index]) continue;
    if (first < 0) first = index;
    count++;
  }
  if (first < 0) return undefined;
  return {
    paragraphIndex: first,
    paragraphText: actualTexts[first] ?? '',
    expectedProperties: expected[first]!,
    actualProperties: actual[first]!,
    mismatchedParagraphCount: count,
  };
}

/** Paragraph-mark revisions each projection resolves by removing the mark. */
const MARK_REMOVED_BY: Record<'accept' | 'reject', ReadonlySet<string>> = {
  accept: new Set(['del', 'moveFrom']),
  reject: new Set(['ins', 'moveTo']),
};

function directChild(element: Element, localName: string): Element | undefined {
  return (childElements(element as never) as unknown as Element[])
    .find((child) => child.namespaceURI === W_NS && child.localName === localName);
}

/** How far {@link stampSurvivingMarkProperties} carries the surviving mark's properties. */
export interface SurvivingMarkStampOptions {
  /**
   * Also give each removed mark the surviving mark's run properties
   * (`w:pPr/w:rPr`), keeping the removed mark's own revision markers.
   */
  readonly markRunProperties?: boolean;
  /**
   * Keep each removed mark's own `w:sectPr` instead of replacing it with the
   * survivor's, so the section boundary still leaves with the removed mark.
   */
  readonly keepSectionBoundaries?: boolean;
}

const MARK_REVISION_MARKERS = REVISION_WRAPPER_ELEMENT_NAME_SET;

/**
 * Give a removed paragraph mark the run properties of the mark that survives
 * its merge. Its own revision markers stay first (`CT_ParaRPr` puts them
 * before the glyph properties), and so does a `w:rPrChange` snapshot that
 * records the mark as inserted, since that snapshot is what removes the mark
 * under Reject All; otherwise the survivor's own `w:rPrChange` comes along,
 * so each projection resolves the copy the way it resolves the survivor.
 */
function stampSurvivingMarkRunProperties(
  paragraph: Element,
  markProperties: Element,
  successorMarkProperties: Element | undefined,
): void {
  const own = childElements(markProperties as never) as unknown as Element[];
  const isW = (child: Element, localName: string): boolean =>
    child.namespaceURI === W_NS && child.localName === localName;
  const markers = own.filter((child) => child.namespaceURI === W_NS && MARK_REVISION_MARKERS.has(child.localName));
  const drivingChange = paragraphMarkSnapshotHasInsertion(paragraph)
    ? own.find((child) => isW(child, 'rPrChange'))
    : undefined;
  const survivor = successorMarkProperties
    ? childElements(successorMarkProperties as never) as unknown as Element[]
    : [];
  const glyphs = survivor.filter((child) =>
    !(child.namespaceURI === W_NS && (MARK_REVISION_MARKERS.has(child.localName) || child.localName === 'rPrChange')));
  const survivorChange = survivor.find((child) => isW(child, 'rPrChange'));
  const change = drivingChange ?? survivorChange;
  while (markProperties.firstChild) markProperties.removeChild(markProperties.firstChild);
  for (const child of markers) markProperties.appendChild(child);
  for (const child of glyphs) markProperties.appendChild(child.cloneNode(true));
  if (drivingChange) {
    // Reject All restores this snapshot before it merges the paragraph, so
    // the snapshot must already show the survivor as Reject All shows it:
    // the survivor's own pending snapshot, or else its live properties.
    const snapshot = directChild(drivingChange, 'rPr');
    const survivorSnapshot = survivorChange && directChild(survivorChange, 'rPr');
    const rejectedGlyphs = survivorChange
      ? (survivorSnapshot ? childElements(survivorSnapshot as never) as unknown as Element[] : [])
        .filter((child) => !(child.namespaceURI === W_NS && MARK_REVISION_MARKERS.has(child.localName)))
      : glyphs;
    if (snapshot) {
      for (const child of Array.from(snapshot.childNodes)) {
        const keep = child.nodeType === 1 && (child as Element).namespaceURI === W_NS &&
          MARK_REVISION_MARKERS.has((child as Element).localName);
        if (!keep) snapshot.removeChild(child);
      }
      for (const child of rejectedGlyphs) snapshot.appendChild(child.cloneNode(true));
    }
  }
  if (change) markProperties.appendChild(change === drivingChange ? change : change.cloneNode(true));
}

/**
 * Give every paragraph whose mark `projection` removes the properties of the
 * mark that survives the merge: the next sibling paragraph's (after its own
 * stamping, so chains of removed marks resolve to the last survivor). Only
 * `w:pPr` children other than `w:rPr` are replaced, so the mark revision that
 * drives the merge stays in place.
 *
 * The tagged acceptor keeps the first paragraph's properties when it merges,
 * as LibreOffice does; the spec text and Aspose.Words keep the
 * surviving mark's. Measuring on a stamped copy makes the parity check hold
 * only when both readings agree, which is the only redline that is safe to
 * publish (#1493).
 *
 * With {@link SurvivingMarkStampOptions.markRunProperties}, the removed mark
 * also takes the surviving mark's run properties, and with
 * {@link SurvivingMarkStampOptions.keepSectionBoundaries} it keeps its own
 * `w:sectPr`; formatting fidelity measures this whole surviving-mark reading
 * (#1664).
 *
 * Returns whether any paragraph was stamped.
 */
export function stampSurvivingMarkProperties(
  root: Element,
  projection: 'accept' | 'reject',
  options: SurvivingMarkStampOptions = {},
): boolean {
  const removed = MARK_REMOVED_BY[projection];
  let stamped = false;
  const paragraphs = Array.from(root.getElementsByTagNameNS(W_NS, 'p')).reverse();
  const successorsBeforeUnwrapping = new Map(paragraphs.map((paragraph) => [paragraph, findFollowingSiblingParagraph(paragraph)]));
  // The projection unwraps a removed content control before it merges marks, so
  // the control's last paragraph merges into the paragraph after the control.
  // Unwrap here too, or that merge is missed.
  resolveCustomXmlRangeRevisions(root, projection, false);
  // Paragraphs whose merges end at a table or the end of the story, so that no
  // mark after them is known to survive.
  const withoutSurvivor = new Set<Element>();
  for (const paragraph of paragraphs) {
    const pPr = directChild(paragraph, 'pPr');
    const markProperties = pPr && directChild(pPr, 'rPr');
    if (!pPr || !markProperties) continue;
    const resolvesAway = (childElements(markProperties as never) as unknown as Element[])
      .some((child) => child.namespaceURI === W_NS && removed.has(child.localName)) ||
      // Reject All also removes a mark whose w:rPrChange snapshot records it as inserted.
      (projection === 'reject' && paragraphMarkSnapshotHasInsertion(paragraph));
    if (!resolvesAway) continue;
    // The acceptor's own merge-target lookup, which skips block-level range
    // markers between the paragraphs.
    let successor = findFollowingSiblingParagraph(paragraph);
    if (!successor || withoutSurvivor.has(successor)) {
      // Carry properties no further than the control the paragraph was in. The
      // table may be removed as well, and the merge then ends at a paragraph
      // with other properties than the control's last one.
      withoutSurvivor.add(paragraph);
      successor = successorsBeforeUnwrapping.get(paragraph);
    }
    if (!successor) continue;
    const successorProperties = directChild(successor, 'pPr');
    const isW = (child: ChildNode, ...localNames: string[]): boolean =>
      child.nodeType === 1 && (child as Element).namespaceURI === W_NS &&
      localNames.includes((child as Element).localName);
    const kept = (child: ChildNode): boolean =>
      child === markProperties || (!!options.keepSectionBoundaries && isW(child, 'sectPr'));
    for (const child of Array.from(pPr.childNodes)) {
      if (!kept(child)) pPr.removeChild(child);
    }
    if (successorProperties) {
      for (const child of Array.from(successorProperties.childNodes)) {
        if (isW(child, 'rPr') || (options.keepSectionBoundaries && isW(child, 'sectPr'))) continue;
        pPr.insertBefore(child.cloneNode(true), markProperties);
      }
    }
    if (options.markRunProperties) {
      stampSurvivingMarkRunProperties(paragraph, markProperties, successorProperties && directChild(successorProperties, 'rPr'));
    }
    stamped = true;
  }
  return stamped;
}

/**
 * Paragraph-mark revisions whose resolution removes the mark in each projection.
 * Accept All removes a deleted or moved-from mark; Reject All removes an
 * inserted or moved-to mark, including one a `w:rPrChange` snapshot records.
 */
const TERMINAL_MARK_REVISIONS: Record<'accept' | 'reject', { live: readonly string[]; snapshot: readonly string[] }> = {
  accept: { live: ['w:del', 'w:moveFrom'], snapshot: [] },
  reject: { live: ['w:ins', 'w:moveTo'], snapshot: ['w:ins', 'w:moveTo'] },
};

/** The paragraph that ends the body, if a paragraph does. */
function finalBodyParagraph(root: ReturnType<typeof parseDocumentXml>): ReturnType<typeof childElements>[number] | undefined {
  const body = findAllByTagName(root, 'w:body')[0];
  const last = body && childElements(body).filter((child) => child.tagName !== 'w:sectPr').at(-1);
  return last?.tagName === 'w:p' ? last : undefined;
}

/**
 * True when the main story's final paragraph is a body-level paragraph whose
 * own mark carries a revision that `projection` resolves by removing the mark.
 *
 * A story's last paragraph mark cannot be removed, so resolving such a mark
 * leaves the final paragraph in place, empty once its tracked content is gone.
 * The serializer leaves the revision there instead of relocating it to the
 * preceding mark (#891) when, for example, a table comes before the paragraph
 * or its mark carries pre-existing revisions; LibreOffice also keeps the empty
 * final paragraph.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/891
 */
export function finalParagraphMarkResolvesAway(
  candidateXml: string,
  projection: 'accept' | 'reject',
): boolean {
  const last = finalBodyParagraph(parseDocumentXml(candidateXml));
  if (!last) return false;
  const pPr = childElements(last).find((child) => child.tagName === 'w:pPr');
  const markProperties = pPr && childElements(pPr).find((child) => child.tagName === 'w:rPr');
  if (!markProperties) return false;
  const kinds = TERMINAL_MARK_REVISIONS[projection];
  if (childElements(markProperties).some((child) => kinds.live.includes(child.tagName))) return true;
  const change = childElements(markProperties).find((child) => child.tagName === 'w:rPrChange');
  const snapshot = change && childElements(change).find((child) => child.tagName === 'w:rPr');
  return !!snapshot && childElements(snapshot).some((child) => kinds.snapshot.includes(child.tagName));
}

/** Namespace of the marker that tags a projection's terminal-residue candidate. */
export const TERMINAL_RESIDUE_NAMESPACE = 'urn:usejunior:safe-docx:terminal-residue';
const TERMINAL_RESIDUE_ATTRIBUTE = 'sdxResidue:candidate';

/**
 * Whether `paragraph` is the paragraph that carried the final paragraph mark
 * `projectWithSurvivingMarkProperties` was asked to track
 * (`markTerminalResidue`), so it is that mark's residue and not some other
 * paragraph the projection left last.
 */
export function isMarkedTerminalResidue(paragraph: Element): boolean {
  return paragraph.hasAttributeNS(TERMINAL_RESIDUE_NAMESPACE, 'candidate');
}

const FINAL_MARK_MERGE_ATTRIBUTE = 'sdxResidue:finalMarkMerge';

/**
 * Whether `paragraph` was tagged by `projectWithSurvivingMarkProperties`
 * (`markFinalMarkMerges`) as part of a merge into its story's last paragraph
 * mark: a paragraph whose mark the projection removes, followed by the
 * story's last paragraph, whose own mark stays and whose whole content the
 * projection removes, or which is blank and Accept All merges into. This is
 * the shape the comparator emits when it moves the deletion of the last
 * paragraphs onto the mark before them (#891, #2052). Word resolves
 * no revision on a story's last paragraph mark, so that mark carries none and
 * the merged paragraph takes its run properties (#1664).
 */
export function isMarkedFinalMarkMerge(paragraph: Element): boolean {
  return paragraph.hasAttributeNS(TERMINAL_RESIDUE_NAMESPACE, 'finalMarkMerge');
}

/** Removal wrappers of a projection's content, by projection. */
const CONTENT_REMOVED_BY: Record<'accept' | 'reject', ReadonlySet<string>> = {
  accept: new Set(['del', 'moveFrom']),
  reject: new Set(['ins', 'moveTo']),
};
const MARK_REVISIONS_AND_CHANGES = new Set(['ins', 'del', 'moveFrom', 'moveTo', 'rPrChange']);
const RANGE_MARKERS = new Set([
  'bookmarkStart', 'bookmarkEnd', 'commentRangeStart', 'commentRangeEnd',
  'moveFromRangeStart', 'moveFromRangeEnd', 'moveToRangeStart', 'moveToRangeEnd',
  'customXmlInsRangeStart', 'customXmlInsRangeEnd', 'customXmlDelRangeStart', 'customXmlDelRangeEnd',
  'customXmlMoveFromRangeStart', 'customXmlMoveFromRangeEnd', 'customXmlMoveToRangeStart', 'customXmlMoveToRangeEnd',
  'permStart', 'permEnd',
]);

/** Tag both paragraphs of every merge into a story's last paragraph mark. */
function markFinalMarkMerges(root: Element, projection: 'accept' | 'reject'): boolean {
  const removedMark = MARK_REMOVED_BY[projection];
  const removedContent = CONTENT_REMOVED_BY[projection];
  const isW = (node: ChildNode | null, names: ReadonlySet<string>): boolean =>
    !!node && node.nodeType === 1 && (node as Element).namespaceURI === W_NS && names.has((node as Element).localName);
  const markRevisions = (paragraph: Element): Element[] => {
    const pPr = directChild(paragraph, 'pPr');
    const mark = pPr && directChild(pPr, 'rPr');
    return mark ? childElements(mark as never) as unknown as Element[] : [];
  };
  const endsStory = (paragraph: Element): boolean => followingBlockKind(paragraph) === 'end';
  // A revision cannot hold a hyperlink: a removed link is one whose whole content is.
  const isRemoved = (child: ChildNode): boolean => {
    if (!isW(child, new Set(['hyperlink']))) return isW(child, removedContent);
    const content = childElements(child as never) as unknown as ChildNode[];
    return content.length > 0 && content.every(isRemoved);
  };
  const losesItsContent = (paragraph: Element): boolean => (Array.from(paragraph.childNodes) as ChildNode[]).every((child) =>
    child.nodeType !== 1 || isWordSaveMarker(child) || isW(child, new Set(['pPr'])) || isW(child, RANGE_MARKERS) ||
    isRemoved(child));
  let marked = false;
  for (const paragraph of Array.from(root.getElementsByTagNameNS(W_NS, 'p'))) {
    if (!markRevisions(paragraph).some((child) => isW(child, removedMark))) continue;
    const last = findFollowingSiblingParagraph(paragraph);
    if (!last || !endsStory(last) || !losesItsContent(last)) continue;
    // The comparator deletes a last blank paragraph this way. It never inserts
    // one so, and Reject All stays measured there.
    if (projection === 'reject' && !childElements(last).some((child) => isRemoved(child))) continue;
    // The last mark must carry no revision of its own: the comparator leaves
    // it revision-free, and any other change there stays measured.
    if (markRevisions(last).some((child) => isW(child, MARK_REVISIONS_AND_CHANGES))) continue;
    for (const tagged of [paragraph, last]) {
      tagged.setAttributeNS(TERMINAL_RESIDUE_NAMESPACE, FINAL_MARK_MERGE_ATTRIBUTE, '1');
    }
    marked = true;
  }
  return marked;
}

/**
 * `project(xml)` read the way Word, Aspose.Words and the spec resolve a merge:
 * where the projection removes a paragraph mark, the merged paragraph takes
 * the properties of the mark that survives, its run properties included
 * (ECMA-376 Part 1 § 17.13.5.15; Word 16.114 in
 * `scripts/oracle/word/evidence/issue-873-word-16.114.json`). The acceptor
 * itself keeps the leading paragraph's properties when some of its content
 * survives, as LibreOffice does, so every removed mark is first given its
 * survivor's properties, which makes the acceptor's choice immaterial (#1664).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 */
export function projectWithSurvivingMarkProperties(
  xml: string,
  projection: 'accept' | 'reject',
  options: {
    /**
     * Tag the final body-level paragraph (see {@link isMarkedTerminalResidue})
     * so a caller can tell whether that same paragraph is the one the
     * projection leaves last.
     */
    readonly markTerminalResidue?: boolean;
    /** Tag merges into a story's last paragraph mark (see {@link isMarkedFinalMarkMerge}). */
    readonly markFinalMarkMerges?: boolean;
  } = {},
): string {
  const project = projection === 'accept' ? acceptAllChanges : rejectAllChanges;
  const root = parseDocumentXml(xml);
  let changed = false;
  // The markers must name only the paragraphs tagged here: drop any copy the
  // input already carries, so an untracked paragraph cannot claim one.
  for (const paragraph of Array.from(root.getElementsByTagNameNS(W_NS, 'p'))) {
    for (const localName of ['candidate', 'finalMarkMerge']) {
      if (!paragraph.hasAttributeNS(TERMINAL_RESIDUE_NAMESPACE, localName)) continue;
      paragraph.removeAttributeNS(TERMINAL_RESIDUE_NAMESPACE, localName);
      changed = true;
    }
  }
  if (options.markFinalMarkMerges && markFinalMarkMerges(root, projection)) changed = true;
  if (stampSurvivingMarkProperties(root, projection, { markRunProperties: true, keepSectionBoundaries: true })) {
    changed = true;
  }
  if (options.markTerminalResidue) {
    const last = finalBodyParagraph(root as never) as unknown as Element | undefined;
    if (last) {
      last.setAttributeNS(TERMINAL_RESIDUE_NAMESPACE, TERMINAL_RESIDUE_ATTRIBUTE, '1');
      changed = true;
    }
  }
  return project(changed ? serializeToXml(root) : xml);
}

/**
 * Whether `projection` removes the main story's final paragraph mark and
 * leaves the paragraph that carried it last in the story. Only that paragraph
 * is the mark's residue: another empty one at the end is an added line (#2076).
 */
export function finalMarkParagraphStays(candidateXml: string, projection: 'accept' | 'reject'): boolean {
  if (!finalParagraphMarkResolvesAway(candidateXml, projection)) return false;
  const projected = parseDocumentXml(projectWithSurvivingMarkProperties(candidateXml, projection, { markTerminalResidue: true }));
  const last = finalBodyParagraph(projected as never);
  return !!last && isMarkedTerminalResidue(last as never);
}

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

import { childElements, findAllByTagName } from '@usejunior/docx-core';
import { REVISION_WRAPPER_ELEMENT_NAME_SET } from '@usejunior/docx-core/revisions';
import { isRsidAttribute, isWordSaveMarker } from './wordSaveMarkers.js';
import { parseDocumentXml, serializeToXml } from './xmlToWmlElement.js';
import {
  acceptAllChanges,
  findFollowingSiblingParagraph,
  followingBlockKind,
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
        (REVISION_WRAPPER_ELEMENT_NAME_SET.has(child.localName) || child.localName === 'rPrChange')))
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
 * `projectWithMarkers` was asked to track
 * (`markTerminalResidue`), so it is that mark's residue and not some other
 * paragraph the projection left last.
 */
export function isMarkedTerminalResidue(paragraph: Element): boolean {
  return paragraph.hasAttributeNS(TERMINAL_RESIDUE_NAMESPACE, 'candidate');
}

const FINAL_MARK_MERGE_ATTRIBUTE = 'sdxResidue:finalMarkMerge';

/**
 * Whether `paragraph` was tagged by `projectWithMarkers`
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
    // it revision-free after a deletion, and any other change there stays
    // measured, such as the mark formatting recorded for Reject All (#2116).
    if (markRevisions(last).some((child) => isW(child, MARK_REVISIONS_AND_CHANGES))) continue;
    for (const tagged of [paragraph, last]) {
      tagged.setAttributeNS(TERMINAL_RESIDUE_NAMESPACE, FINAL_MARK_MERGE_ATTRIBUTE, '1');
    }
    marked = true;
  }
  return marked;
}

/**
 * `project(xml)`, with markers for the callers that ask for them. Where the
 * projection removes a paragraph mark, the merged paragraph has the properties
 * of the mark that survives, its run properties included, as in Word and
 * Aspose.Words (Word 16.114 in
 * `scripts/oracle/word/evidence/issue-873-word-16.114.json`; #1664, #2059).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 */
export function projectWithMarkers(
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
  const projected = parseDocumentXml(projectWithMarkers(candidateXml, projection, { markTerminalResidue: true }));
  const last = finalBodyParagraph(projected as never);
  return !!last && isMarkedTerminalResidue(last as never);
}

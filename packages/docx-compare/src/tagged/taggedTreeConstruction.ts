import type { WmlElement } from '@usejunior/docx-core';
import {
  childElements,
  countOperation,
  findParagraphByBookmarkId,
  getParagraphRuns,
} from '@usejunior/docx-core';
import type { RevisionAttributionRange } from '../compare-types.js';
import { getChangedPropertyNames } from '../propertyNaming.js';
import { alignKeyedSequences } from '../textAlignment.js';
import {
  allocateRevisionId,
  buildSectPrBaseSnapshot,
  createRevisionIdState,
  reserveRevisionIds,
  type RevisionIdState,
} from '@usejunior/docx-core/revisions';
import { computeNumberingIdentities, numberingListMembership } from './numberingIntegration.js';
import { detectParagraphJoins, type ParagraphJoinGroup } from './paragraphJoinDetection.js';
import { rowShape } from './tableTopologyGuard.js';
import { isBlockContainer } from './blockContainer.js';
import { replaceParagraphsInOneSidedFields } from './crossParagraphFields.js';
import {
  contentPieces,
  contentString,
  contentTokens,
  holdsOnlySelfContained,
  readingSignature,
  runContent,
  runFormatting,
  semanticAttributeSignature,
  type ContentPiece,
  type ContentToken,
} from './runContent.js';
import { contentChildren, isWordSaveId, isWordSaveMarker } from './wordSaveMarkers.js';
import {
  isTableLevelPropertyElement,
  tableLevelPropertyOf,
} from './tableLevelProperties.js';
import {
  RANGE_BOUNDARY_LOCALS,
  contentSignature,
  elementSignature,
  PROPERTY_SCOPE_ELEMENT,
  revisionProvenance,
  subtreeSignature,
  verifyMoveRelations,
  verifyTaggedTree,
  type BothNode,
  type OriginalNode,
  type ParagraphJoin,
  type PropertyDelta,
  type PropertyScope,
  type RevisedNode,
  type TaggedMoveRelation,
  type TaggedNode,
} from './taggedTree.js';
import { recordDegradation } from '../degradations.js';
import { GENERATED_NAME_PREFIX } from './bookmarkProjectionCompatibility.js';
import { isTocParagraphStyle } from '../fieldComparisonSemantics.js';
import { appendAll } from '@usejunior/docx-core';
import { currentTimeBudget } from '../timeBudget.js';
import { anchorLcsPairs, internKeys, preferenceIsUniform } from './anchorAlignment.js';
import { weightedLcsPairs } from '../weightedAlignment.js';

const WML_NAMESPACE = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const PROPERTY_SCOPE_BY_CONTAINER: Readonly<Record<string, { child: string; scope: PropertyScope }>> = {
  r: { child: 'rPr', scope: 'run' },
  p: { child: 'pPr', scope: 'paragraph' },
  tr: { child: 'trPr', scope: 'tableRow' },
  tc: { child: 'tcPr', scope: 'tableCell' },
  sectPr: { child: 'sectPr', scope: 'section' },
  // A table's own properties are revised through w:tblPrChange (#1399); its
  // rows' w:tblPrEx exceptions carry a separate delta, see rowExceptionsDelta.
  tbl: { child: 'tblPr', scope: 'table' },
};
const bookmarkStartsByDocument = new WeakMap<Document, Map<string, WmlElement>>();
function bookmarkStartFor(element: WmlElement): WmlElement | undefined {
  if (element.localName === 'bookmarkStart') return element;
  const owner = element.ownerDocument!;
  let starts = bookmarkStartsByDocument.get(owner);
  if (!starts) {
    starts = new Map();
    for (const start of Array.from(owner.getElementsByTagNameNS(
      'http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'bookmarkStart',
    ))) {
      const id = start.getAttributeNS(
        'http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'id',
      );
      if (id && !starts.has(id)) starts.set(id, start as WmlElement);
    }
    bookmarkStartsByDocument.set(owner, starts);
  }
  const id = element.getAttributeNS(
    'http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'id',
  );
  return id ? starts.get(id) : undefined;
}
export function alignmentKey(
  element: WmlElement,
  numberingIdentities: ReadonlyMap<WmlElement, string>,
): string {
  const text = element.textContent ?? '';
  if (element.localName === 'bookmarkStart' || element.localName === 'bookmarkEnd') {
    const start = bookmarkStartFor(element);
    return JSON.stringify([
      'bookmark-boundary',
      element.localName,
      JSON.parse(semanticAttributeSignature(element)).filter(
        ([namespace, name]: [string, string]) => !(
          namespace === 'http://schemas.openxmlformats.org/wordprocessingml/2006/main' && name === 'id'
        ),
      ),
      start
        ? JSON.parse(semanticAttributeSignature(start)).filter(
          ([namespace, name]: [string, string]) => !(
            namespace === 'http://schemas.openxmlformats.org/wordprocessingml/2006/main' && name === 'id'
          ),
        )
        : [],
      revisionProvenance(element).map(({ kind, id: revisionId, author, date }) => [kind, revisionId, author, date]),
    ]);
  }
  let runControlSignature = '';
  if (element.localName === 'r') {
    const fieldCharacters = Array.from(element.getElementsByTagNameNS(
      'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
      'fldChar',
    ));
    if (fieldCharacters.length === 1) {
      return JSON.stringify(['field-character', fieldCharacters[0]!.getAttributeNS(
        'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
        'fldCharType',
      ) ?? '']);
    }
    const instructions = Array.from(element.getElementsByTagNameNS(
      'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
      'instrText',
    ));
    if (instructions.length === 1) {
      return JSON.stringify(['field-instruction', (instructions[0]!.textContent ?? '').trim().replace(/\s+/gu, ' ')]);
    }
    runControlSignature = runNonTextContentSignature(element);
  }
  const formattingOnlyEmptyParagraph = element.localName === 'p' &&
    text.length === 0 &&
    contentChildren(element).every((child) => child.localName === 'pPr');
  const provenanceSensitive = new Set([
    'bookmarkStart', 'bookmarkEnd', 'commentRangeStart', 'commentRangeEnd',
    'moveFromRangeStart', 'moveFromRangeEnd', 'moveToRangeStart', 'moveToRangeEnd',
  ]).has(element.localName);
  // Empty structural records (bookmark and range boundaries, field characters
  // and the like) take their identity from their attributes and children.
  // Treating them as interchangeable aligns unrelated IDs as a `both` node
  // and leaks the revised marker into Reject All.
  return JSON.stringify([
    element.namespaceURI ?? '',
    element.localName ?? element.tagName,
    text,
    text.length === 0 && element.localName !== 'sectPr' && !formattingOnlyEmptyParagraph
      ? readingSignature(element)
      : '',
    provenanceSensitive
      ? revisionProvenance(element).map(({ kind, id, author, date }) => [kind, id, author, date])
      : [],
    runControlSignature,
    semanticAttributeSignature(element),
    // The list and level a paragraph is numbered in, not its rendered label:
    // inserting or deleting a numbered clause renumbers every later sibling,
    // and a renumbered paragraph is still the same paragraph. On the NVCA and
    // ILPA fixtures, keying on Word's labels turned renumbered paragraphs into
    // delete-plus-insert pairs (#1253).
    numberingListMembership(numberingIdentities.get(element)),
  ]);
}

/** What a run holds besides its properties and text. */
function runNonTextContentSignature(run: WmlElement): string {
  return runContent(run)
    .filter((child) => !(child.namespaceURI === run.namespaceURI && ['t', 'delText'].includes(child.localName)))
    .map((child) => contentSignature(child))
    .join('|');
}

/**
 * Keep side-only run content at the run boundary so revision wrappers remain
 * legal children of the surrounding paragraph or other run container.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @see https://github.com/UseJunior/safe-docx/issues/945
 */
function canRecursivelyAlignContent(original: WmlElement, revised: WmlElement): boolean {
  if (original.localName === 'p') {
    return paragraphMarkIsInserted(original) === paragraphMarkIsInserted(revised);
  }
  if (original.localName !== 'r') return true;
  const left = runContent(original);
  const right = runContent(revised);
  // The same text in one element here and two there has no element to pair
  // with element; the run gap reads it as one text (#1979).
  return runNonTextContentSignature(original) === runNonTextContentSignature(revised) && left.length === right.length &&
    (original.textContent !== revised.textContent ||
      left.every((child, index) => child.textContent === right[index]!.textContent));
}

/**
 * Whether a paragraph's mark carries a pending insertion (`w:ins` or
 * `w:moveTo` in `w:pPr/w:rPr`), which Reject All removes, joining the
 * paragraph to the next one.
 *
 * A matched paragraph publishes one mark: the revised one, with its prior
 * revision. When only one input's mark is a pending insertion, that mark
 * cannot reproduce the other input under Reject All (the original's live mark
 * would vanish, or the original's inserted mark would survive). Such a pair
 * is published as a deleted original paragraph beside an inserted revised
 * one, so each mark keeps its own Reject All outcome and the prior author's
 * insertion stays on the revised mark.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
 * @see https://github.com/UseJunior/safe-docx/issues/1565
 */
function paragraphMarkIsInserted(paragraph: WmlElement): boolean {
  const pPr = childElements(paragraph).find((child) => child.localName === 'pPr');
  const rPr = pPr && childElements(pPr).find((child) => child.localName === 'rPr');
  return !!rPr && childElements(rPr).some((child) =>
    child.namespaceURI === paragraph.namespaceURI && (child.localName === 'ins' || child.localName === 'moveTo'));
}

function propertyDelta(original: WmlElement, revised: WmlElement): PropertyDelta | undefined {
  // An Office Math run (m:r) shares the local name `r` with w:r; its m:rPr is
  // not WordprocessingML run properties (shared-math.xsd CT_R).
  if (original.namespaceURI && original.namespaceURI !== WML_NAMESPACE) return undefined;
  const descriptor = PROPERTY_SCOPE_BY_CONTAINER[original.localName ?? original.tagName.replace(/^w:/, '')];
  if (!descriptor) return undefined;
  const originalProperty = descriptor.scope === 'section'
    ? original
    : childElements(original).find((child) => child.localName === descriptor.child) ?? null;
  const revisedProperty = descriptor.scope === 'section'
    ? revised
    : childElements(revised).find((child) => child.localName === descriptor.child) ?? null;
  const propertySignature = (property: WmlElement | null): string => {
    if (!property) return '';
    // A section delta is recorded as a `CT_SectPrBase` snapshot, which never
    // carries header/footer references (#944). Compare what that snapshot
    // would hold, so sections that differ only in their story references
    // produce no delta: there would be nothing for `w:sectPrChange` to
    // record and nothing for `stats.formatChanges` to count (#1100). The
    // reference difference is disclosed through `unrepresentedChanges`.
    const normalized = descriptor.scope === 'section'
      ? buildSectPrBaseSnapshot(property, property.ownerDocument!) as WmlElement
      : property.cloneNode(true) as WmlElement;
    // A row's pending insertion or deletion (§17.13.5.17, §17.13.5.12) is a
    // revision of the row, not one of its properties: its attribution may
    // differ while the row stays the same, and a matched row whose pending
    // markers differ is replaced whole before publication (#1400).
    const priorRevisionMarkers = descriptor.scope === 'tableRow' ? ['ins', 'del'] : [];
    const stripPriorRevisionsAndWhitespace = (element: Element): void => {
      for (const child of Array.from(element.childNodes)) {
        if (child.nodeType === 1) {
          const childElement = child as Element;
          if (childElement.localName.endsWith('PrChange')
            || (element === normalized && priorRevisionMarkers.includes(childElement.localName))) {
            element.removeChild(childElement);
          } else {
            stripPriorRevisionsAndWhitespace(childElement);
          }
        }
        else if ((child.nodeType === 3 || child.nodeType === 4) && !(child.nodeValue ?? '').trim()) {
          element.removeChild(child);
        }
      }
    };
    stripPriorRevisionsAndWhitespace(normalized);
    // A cell's pending insertion, deletion or merge (§17.13.5.2, §17.13.5.1,
    // §17.13.5.3) is a revision of the cell, not one of its properties. Word
    // renumbers revision identifiers on save, and the date and author say
    // when and by whom the revision was made, so none of them distinguishes
    // one pending marker from another: Accept and Reject resolve both to
    // the same cell. Leave all three out (#1508, #1595); a w:tcPrChange
    // would record a cell property edit nobody made. The merge states stay
    // in: a marker that appears, disappears or changes its merge states
    // makes the row be replaced whole before publication (#1400). The
    // published marker is the revised document's, as written.
    if (descriptor.scope === 'tableCell') {
      for (const child of childElements(normalized)) {
        if (['cellIns', 'cellDel', 'cellMerge'].includes(child.localName)) {
          child.removeAttributeNS(child.namespaceURI, 'id');
          child.removeAttributeNS(child.namespaceURI, 'date');
          child.removeAttributeNS(child.namespaceURI, 'author');
        }
      }
    }
    return subtreeSignature(normalized);
  };
  // A row or cell record publishes one reject projection (§17.13.5.37,
  // §17.13.5.36), so inputs whose live properties agree but whose prior
  // records hold different old properties still differ: without a delta the
  // revised record would be published and reject would not reproduce the
  // original (#1574). Comparing the reject projections hands both cases to
  // resolveSingleRowOrCellRecord, which keeps or re-authors one record.
  const rejectSignature = (property: WmlElement | null): string => {
    if (!property || (descriptor.scope !== 'tableRow' && descriptor.scope !== 'tableCell')) return '';
    const record = childElements(property).find((child) => child.localName === `${descriptor.child}Change`);
    const snapshot = record && childElements(record).find((child) => child.localName === descriptor.child);
    return snapshot ? propertySignature(snapshot) : propertySignature(property);
  };
  if (propertySignature(originalProperty) === propertySignature(revisedProperty)
    && rejectSignature(originalProperty) === rejectSignature(revisedProperty)) return undefined;
  return {
    scope: descriptor.scope,
    original: originalProperty,
    revised: revisedProperty,
    changedProperties: getChangedPropertyNames(originalProperty, revisedProperty),
  };
}

/**
 * The `w:tblPrEx` difference of an aligned table row. Like every property
 * delta it compares direct properties with prior revision records removed.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.35
 * @see https://github.com/UseJunior/safe-docx/issues/1399
 */
function rowExceptionsDelta(original: WmlElement, revised: WmlElement): PropertyDelta | undefined {
  if (original.localName !== 'tr' || revised.localName !== 'tr') return undefined;
  const originalExceptions = tableLevelPropertyOf(original, 'tblPrEx');
  const revisedExceptions = tableLevelPropertyOf(revised, 'tblPrEx');
  const live = (exceptions: WmlElement | null): string => exceptions
    ? childElements(exceptions)
      .filter((child) => child.localName !== 'tblPrExChange')
      .map((child) => subtreeSignature(child))
      .join('\u0002')
    : '';
  if (live(originalExceptions) === live(revisedExceptions)) return undefined;
  return {
    scope: 'tableRowExceptions',
    original: originalExceptions,
    revised: revisedExceptions,
    changedProperties: getChangedPropertyNames(originalExceptions, revisedExceptions),
  };
}

/**
 * Compare live table grids atomically; history is projected by the serializer.
 * Geometry remains tracked even when optional formatting detection is disabled.
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.33
 * @see #1398
 */
function tableGridDelta(original: WmlElement, revised: WmlElement): PropertyDelta | undefined {
  if (original.localName !== 'tbl' || revised.localName !== 'tbl') return undefined;
  const before = tableLevelPropertyOf(original, 'tblGrid');
  const after = tableLevelPropertyOf(revised, 'tblGrid');
  const live = (grid: Element | null) => grid ? childElements(grid)
    .filter(child => child.namespaceURI === original.namespaceURI && child.localName === 'gridCol')
    .map(child => subtreeSignature(child)).join('\u0002') : '';
  if (live(before) === live(after)) return undefined;
  return { scope: 'tableGrid', original: before, revised: after, changedProperties: ['gridCol'] };
}

/**
 * Restrict run anchors to pairs that the container's content alignment also
 * pairs. Run alignment keys compare whole runs, so when the two inputs divide
 * identical content into different runs, a short run such as `" "`, a tab or a
 * repeated word can match an unrelated run elsewhere in the paragraph. That
 * stray anchor forces the content between it and its true counterpart into a
 * delete-plus-insert, and carries a format revision whenever the two runs'
 * properties differ. An anchor is rejected when the token alignment of the
 * container's content, which does not depend on how runs are divided, places
 * any of its pieces somewhere other than the partner run's matching place.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/743
 * @see https://github.com/UseJunior/safe-docx/issues/1979
 */
const MAX_RUN_ANCHOR_ALIGNMENT_CELLS = 4_000_000;

/** Content that gap refinement can step over or re-align (#1022, #743). */
const REFINABLE_GAP_MARKERS = new Set([
  'bookmarkStart', 'bookmarkEnd', 'commentRangeStart', 'commentRangeEnd',
]);
function isRefinableGapContent(element: WmlElement): boolean {
  return holdsOnlySelfContained(element) || REFINABLE_GAP_MARKERS.has(element.localName ?? '');
}

/**
 * Longest common subsequence of child indices whose interned keys are equal
 * and `accept` holds, taking the first anchor in document order on ties
 * (see {@link anchorLcsPairs}).
 */
function anchorPairs(
  originalKeys: Int32Array,
  revisedKeys: Int32Array,
  accept: ((i: number, j: number) => boolean) | undefined,
  preferred?: (i: number, j: number) => number,
): Array<[number, number]> {
  if (preferred) return preferredAnchorPairs(originalKeys, revisedKeys, accept, preferred);
  return anchorLcsPairs(originalKeys, revisedKeys, accept);
}

/**
 * The longest anchor alignment, as {@link anchorPairs}, that among the
 * alignments of that length meets the most preferences: `preferred` counts
 * those a pair meets, at most two. With no preference met it is the alignment
 * `anchorPairs` returns.
 */
function preferredAnchorPairs(
  originalKeys: Int32Array,
  revisedKeys: Int32Array,
  accept: ((i: number, j: number) => boolean) | undefined,
  preferred: (i: number, j: number) => number,
): Array<[number, number]> {
  const originalLength = originalKeys.length;
  const revisedLength = revisedKeys.length;
  const anchors = (i: number, j: number): boolean =>
    originalKeys[i] === revisedKeys[j] && (accept ? accept(i, j) : true);
  // A pair outweighs every preference: score = pairs * scale + preferences met.
  const scale = 2 * Math.min(originalLength, revisedLength) + 1;
  const pairs = weightedLcsPairs(originalLength, revisedLength,
    (i, j) => anchors(i, j) ? scale + preferred(i, j) : 0,
    'dp.preferredAnchorPairs');
  if (pairs) return pairs;
  recordDegradation('alignmentPreferenceCapped');
  return anchorLcsPairs(originalKeys, revisedKeys, accept);
}

/**
 * Gaps (original start/end, revised start/end) between consecutive pairs.
 */
function pairGaps(
  pairs: ReadonlyArray<[number, number]>,
  originalLength: number,
  revisedLength: number,
): Array<[number, number, number, number]> {
  const gaps: Array<[number, number, number, number]> = [];
  let originalStart = 0;
  let revisedStart = 0;
  for (const [originalIndex, revisedIndex] of [...pairs, [originalLength, revisedLength] as [number, number]]) {
    if (originalIndex > originalStart || revisedIndex > revisedStart) {
      gaps.push([originalStart, originalIndex, revisedStart, revisedIndex]);
    }
    originalStart = originalIndex + 1;
    revisedStart = revisedIndex + 1;
  }
  return gaps;
}

function contentConsistentRunAnchors(
  original: readonly WmlElement[],
  revised: readonly WmlElement[],
): ((originalIndex: number, revisedIndex: number) => boolean) | undefined {
  // A run with nothing in it anchors nothing.
  const anchorable = (element: WmlElement): boolean => holdsOnlySelfContained(element) && runContent(element).length > 0;
  if (!original.some(anchorable) || !revised.some(anchorable)) return undefined;
  const formatting = ({ piece: { owner } }: ContentToken): string =>
    owner.localName === 'r' ? runFormatting(owner) : owner.localName ?? owner.tagName;
  const piecesByOwner = (pieces: readonly ContentPiece[]): Map<WmlElement, ContentPiece[]> => {
    const owned = new Map<WmlElement, ContentPiece[]>();
    for (const piece of pieces) owned.set(piece.owner, [...(owned.get(piece.owner) ?? []), piece]);
    return owned;
  };
  const leftPieces = contentPieces(original);
  const rightPieces = contentPieces(revised);
  const leftByOwner = piecesByOwner(leftPieces);
  const rightByOwner = piecesByOwner(rightPieces);
  const leftTokens = contentTokens(leftPieces);
  const rightTokens = contentTokens(rightPieces);
  const leftFormatting = leftTokens.map(formatting);
  const rightFormatting = rightTokens.map(formatting);
  const identical = (left: number, right: number): boolean =>
    leftTokens[left]!.value === rightTokens[right]!.value && leftFormatting[left] === rightFormatting[right];
  // Aligned character offsets, in both directions.
  const forward = new Map<number, number>();
  const backward = new Map<number, number>();
  const mapToken = (leftIndex: number, rightIndex: number): void => {
    const leftToken = leftTokens[leftIndex]!;
    const rightToken = rightTokens[rightIndex]!;
    for (let offset = 0; offset < leftToken.length; offset++) {
      forward.set(leftToken.start + offset, rightToken.start + offset);
      backward.set(rightToken.start + offset, leftToken.start + offset);
    }
  };
  let prefix = 0;
  while (prefix < leftTokens.length && prefix < rightTokens.length &&
      identical(prefix, prefix)) {
    mapToken(prefix, prefix);
    prefix++;
  }
  let suffix = 0;
  while (suffix < leftTokens.length - prefix && suffix < rightTokens.length - prefix &&
      identical(leftTokens.length - 1 - suffix, rightTokens.length - 1 - suffix)) {
    mapToken(leftTokens.length - 1 - suffix, rightTokens.length - 1 - suffix);
    suffix++;
  }
  // The quadratic token alignment is bounded; past the bound, run anchors
  // keep their text-only identity.
  if ((leftTokens.length - prefix - suffix) * (rightTokens.length - prefix - suffix) >
      MAX_RUN_ANCHOR_ALIGNMENT_CELLS) {
    countOperation('cap.runAnchorAlignment');
    recordDegradation('runAnchorAlignmentCapped');
    return () => true;
  }
  // Text decides the alignment; formatting only chooses among equally long
  // alignments, so an inserted space beside a bold word is not taken for the
  // unformatted space that was already there.
  const leftMiddle = leftTokens.slice(prefix, leftTokens.length - suffix);
  const rightMiddle = rightTokens.slice(prefix, rightTokens.length - suffix);
  const middle = alignKeyedSequences(
    leftMiddle.map((token) => token.value),
    rightMiddle.map((token) => token.value),
    {
      original: leftFormatting.slice(prefix, leftTokens.length - suffix),
      revised: rightFormatting.slice(prefix, rightTokens.length - suffix),
    },
  );
  for (const match of middle.matches) mapToken(prefix + match.originalIndex, prefix + match.revisedIndex);
  return (originalIndex, revisedIndex) => {
    const originalElement = original[originalIndex]!;
    const revisedElement = revised[revisedIndex]!;
    if (!anchorable(originalElement) || !anchorable(revisedElement)) return true;
    const originalPieces = leftByOwner.get(originalElement) ?? [];
    const originalStart = originalPieces[0]?.start ?? 0;
    const revisedStart = rightByOwner.get(revisedElement)?.[0]?.start ?? 0;
    // Characters inside changed tokens align with nothing and do not decide;
    // a character the content alignment places anywhere else rejects the pair.
    // Whitespace tokens merge across run boundaries, so where a space falls in
    // one is arbitrary: whitespace decides only for a whitespace-only run.
    const whitespaceOnly = originalPieces.every(({ isText, text }) => isText && text.trim() === '');
    return originalPieces.every(({ start, length, text }) => {
      for (let index = 0; index < length; index++) {
        if (!whitespaceOnly && /\s/u.test(text[index] ?? '')) continue;
        const originalAt = start + index;
        const revisedAt = revisedStart + originalAt - originalStart;
        const aligned = forward.get(originalAt);
        if (aligned !== undefined && aligned !== revisedAt) return false;
        const alignedBack = backward.get(revisedAt);
        if (alignedBack !== undefined && alignedBack !== originalAt) return false;
      }
      return true;
    });
  };
}

/** Whether two side-only siblings at the same place in an equal-count gap can be the same element, edited. */
function samePositionIdentity(left: WmlElement, right: WmlElement): boolean {
  return (left.namespaceURI ?? '') === (right.namespaceURI ?? '') &&
    (left.localName ?? left.tagName) === (right.localName ?? right.tagName) &&
    semanticAttributeSignature(left) === semanticAttributeSignature(right) &&
    (contentChildren(left).length > 0 || contentChildren(right).length > 0) &&
    canRecursivelyAlignContent(left, right) &&
    (left.localName !== 'r' || (
      left.textContent === right.textContent &&
      left.getElementsByTagNameNS(
        'http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'fldChar',
      ).length === 0 &&
      right.getElementsByTagNameNS(
        'http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'fldChar',
      ).length === 0 &&
      left.getElementsByTagNameNS(
        'http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'instrText',
      ).length === 0 &&
      right.getElementsByTagNameNS(
        'http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'instrText',
      ).length === 0
    ));
}

/** Siblings of both documents from `originalStart`/`revisedStart` up to the ends, between two aligned pairs. */
interface SiblingGap { originalStart: number; originalEnd: number; revisedStart: number; revisedEnd: number }
interface FieldBoundary { index: number; type: 'begin' | 'end' }

function fieldCharacterTypes(element: WmlElement): Array<string | null> {
  return Array.from(element.getElementsByTagNameNS(WML_NAMESPACE, 'fldChar'), (field) =>
    field.getAttributeNS(WML_NAMESPACE, 'fldCharType'));
}

/**
 * The paragraph that opens a complex field the siblings from `start` to `end`
 * do not close (`begin`), or closes one they do not open (`end`), when they
 * cross exactly one field boundary. A boundary inside a table or block
 * container is left to the comparison of that element's own children.
 */
function fieldBoundaryParagraph(siblings: readonly WmlElement[], start: number, end: number): FieldBoundary | undefined {
  const open: number[] = [];
  const closing: number[] = [];
  for (let index = start; index < end; index++) {
    for (const type of fieldCharacterTypes(siblings[index]!)) {
      if (type === 'begin') open.push(index);
      else if (type === 'end' && open.pop() === undefined) closing.push(index);
    }
  }
  if (open.length + closing.length !== 1) return undefined;
  const index = open[0] ?? closing[0]!;
  return siblings[index]!.localName === 'p' ? { index, type: open.length ? 'begin' : 'end' } : undefined;
}

/** The sibling outside `start` to `end` that holds the other end of the field crossing that boundary. */
function otherFieldEnd(
  siblings: readonly WmlElement[], start: number, end: number, type: FieldBoundary['type'],
): number | undefined {
  const [step, opposite] = type === 'begin' ? [1, 'end'] : [-1, 'begin'];
  let nested = 0;
  for (let index = type === 'begin' ? end : start - 1; index >= 0 && index < siblings.length; index += step) {
    const types = fieldCharacterTypes(siblings[index]!);
    for (const found of type === 'begin' ? types : types.reverse()) {
      if (found === type) nested++;
      else if (found === opposite && nested-- === 0) return index;
    }
  }
  return undefined;
}

/**
 * Whether a paragraph's page number is read as its live field, which its style
 * decides: once per style the paragraph has, or had before a tracked change.
 */
function contentsStyleReadings(paragraph: WmlElement): boolean[] {
  const pPr = childElements(paragraph).find((child) => child.localName === 'pPr');
  const previous = pPr && childElements(pPr).find((child) => child.localName === 'pPrChange');
  const properties = [pPr, previous && childElements(previous).find((child) => child.localName === 'pPr')];
  return properties.slice(0, previous ? 2 : 1).map((element) => isTocParagraphStyle(
    element && childElements(element).find((child) => child.localName === 'pStyle')?.getAttributeNS(WML_NAMESPACE, 'val')));
}

/**
 * Whether one redline paragraph can stand for both: as for any other pair, one
 * pending mark insertion cannot be published for two marks that disagree. A
 * paragraph with a page reference also needs one reading of it, since Reject
 * All keeps the revised style when formatting is not compared.
 */
function canShareFieldParagraph(left: WmlElement, right: WmlElement, detectFormatChanges: boolean): boolean {
  if (!canRecursivelyAlignContent(left, right)) return false;
  const holdsPageReference = [left, right].some((paragraph) =>
    Array.from(paragraph.getElementsByTagNameNS(WML_NAMESPACE, 'instrText'))
      .some((instruction) => /PAGEREF/iu.test(instruction.textContent ?? '')));
  if (!holdsPageReference) return true;
  const [before, after] = [contentsStyleReadings(left), contentsStyleReadings(right)];
  const uniform = (readings: readonly boolean[]): boolean => readings.every((reading) => reading === readings[0]);
  return detectFormatChanges ? uniform(before) && uniform(after) : uniform([...before, ...after]);
}

/**
 * The two paragraphs of `gap` that open, or close, one field, as the gap would
 * pair them: not across a pair of `containers`, given by offset into the gap,
 * since pairs stay in document order on both sides.
 */
function fieldBoundaryPair(
  original: readonly WmlElement[],
  revised: readonly WmlElement[],
  gap: SiblingGap,
  containers: ReadonlyArray<[number, number]>,
  detectFormatChanges: boolean,
): { left: number; right: number; type: FieldBoundary['type'] } | undefined {
  const left = fieldBoundaryParagraph(original, gap.originalStart, gap.originalEnd);
  const right = fieldBoundaryParagraph(revised, gap.revisedStart, gap.revisedEnd);
  if (!left || !right || left.type !== right.type ||
      !canShareFieldParagraph(original[left.index]!, revised[right.index]!, detectFormatChanges)) return undefined;
  const crossed = containers.some(([i, j]) =>
    (i < left.index - gap.originalStart) !== (j < right.index - gap.revisedStart));
  return crossed ? undefined : { left: left.index, right: right.index, type: left.type };
}

/** The gap between two aligned pairs that holds both siblings, or undefined when no one gap does. */
function gapAround(
  anchors: ReadonlyArray<[number, number]>, left: number, right: number, originalLength: number, revisedLength: number,
): SiblingGap | undefined {
  const next = anchors.findIndex(([i, j]) => i >= left || j >= right);
  const [originalEnd, revisedEnd] = next < 0 ? [originalLength, revisedLength] : anchors[next]!;
  const previous = next < 0 ? anchors[anchors.length - 1] : anchors[next - 1];
  const gap = { originalStart: previous ? previous[0] + 1 : 0, originalEnd, revisedStart: previous ? previous[1] + 1 : 0, revisedEnd };
  return left >= gap.originalStart && left < originalEnd && right >= gap.revisedStart && right < revisedEnd ? gap : undefined;
}

/**
 * The part of `gap` that holds both siblings once the gap is cut at its split
 * and merged paragraphs, or undefined when no one part does.
 */
function partAround(
  gap: SiblingGap, joins: ReadonlyArray<ParagraphJoinGroup>, left: number, right: number,
): SiblingGap | undefined {
  let { originalStart, revisedStart } = gap;
  for (const join of [...joins, undefined]) {
    const originalEnd = join ? gap.originalStart + join.originalStart : gap.originalEnd;
    const revisedEnd = join ? gap.revisedStart + join.revisedStart : gap.revisedEnd;
    if (left < originalEnd || right < revisedEnd) {
      return left >= originalStart && left < originalEnd && right >= revisedStart && right < revisedEnd
        ? { originalStart, originalEnd, revisedStart, revisedEnd }
        : undefined;
    }
    if (join) {
      originalStart = originalEnd + join.originalCount;
      revisedStart = revisedEnd + join.revisedCount;
    }
  }
  return undefined;
}

/**
 * `containers`, the pairs of a gap given by offset into it, plus the two
 * paragraphs that open, or close, one field whose other end is paired too.
 * Left unpaired, the redline holds a deleted and an inserted `begin` for one
 * unrevised `end`. Each projection still nests, but Word pairs field
 * characters across the whole redline before it resolves revisions, so its
 * Reject All left the original contents table as text with the field code
 * showing (#2017). Paired, the field stays one field and only what changed
 * inside it is tracked.
 *
 * The other end is paired when `anchors`, the aligned siblings around the
 * gaps, holds it, or when its own gap pairs it: by position from the start of
 * an equal-count gap for as long as the siblings match, and by this same rule
 * in what remains. `joinsIn` finds the split and merged paragraphs at which a
 * gap is cut first; each part then pairs on its own. If it is tracked as deleted and inserted, so is this end.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 */
function withFieldBoundaryPair(
  original: readonly WmlElement[],
  revised: readonly WmlElement[],
  gap: SiblingGap,
  containers: Array<[number, number]>,
  anchors: ReadonlyArray<[number, number]>,
  detectFormatChanges: boolean,
  joinsIn: (gap: SiblingGap) => ParagraphJoinGroup[],
): Array<[number, number]> {
  const boundary = fieldBoundaryPair(original, revised, gap, containers, detectFormatChanges);
  if (!boundary) return containers;
  const farLeft = otherFieldEnd(original, gap.originalStart, gap.originalEnd, boundary.type);
  const farRight = otherFieldEnd(revised, gap.revisedStart, gap.revisedEnd, boundary.type);
  if (farLeft === undefined || farRight === undefined) return containers;
  const farIsPaired = (): boolean => {
    if (!canShareFieldParagraph(original[farLeft]!, revised[farRight]!, detectFormatChanges)) return false;
    if (anchors.some(([i, j]) => i === farLeft && j === farRight)) return true;
    const whole = gapAround(anchors, farLeft, farRight, original.length, revised.length);
    const far = whole && partAround(whole, joinsIn(whole), farLeft, farRight);
    if (!far) return false;
    if (far.originalEnd - far.originalStart === far.revisedEnd - far.revisedStart) {
      while (far.originalStart < far.originalEnd &&
          samePositionIdentity(original[far.originalStart]!, revised[far.revisedStart]!)) {
        if (far.originalStart === farLeft || far.revisedStart === farRight) {
          return far.originalStart === farLeft && far.revisedStart === farRight;
        }
        far.originalStart++;
        far.revisedStart++;
      }
    }
    const pair = fieldBoundaryPair(original, revised, far, blockContainerPairs(
      original.slice(far.originalStart, far.originalEnd), revised.slice(far.revisedStart, far.revisedEnd),
    ), detectFormatChanges);
    return pair?.left === farLeft && pair.right === farRight;
  };
  if (!farIsPaired()) return containers;
  const pair: [number, number] = [boundary.left - gap.originalStart, boundary.right - gap.revisedStart];
  return [...containers, pair].sort(([a], [b]) => a - b);
}

/** The complex field that spans each sibling, by index: its instruction and the index it starts at. */
function fieldContexts(elements: readonly WmlElement[]): Map<number, { instruction: string; start: number }> {
  const contexts = new Map<number, { instruction: string; start: number }>();
  const stack: Array<{ start: number; instruction: string[]; separated: boolean }> = [];
  for (let index = 0; index < elements.length; index++) {
    const element = elements[index]!;
    for (const instruction of Array.from(element.getElementsByTagNameNS(
      'http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'instrText',
    ))) {
      const active = stack[stack.length - 1];
      if (active && !active.separated) active.instruction.push(instruction.textContent ?? '');
    }
    for (const field of Array.from(element.getElementsByTagNameNS(
      'http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'fldChar',
    ))) {
      const type = field.getAttributeNS(
        'http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'fldCharType',
      );
      if (type === 'begin') stack.push({ start: index, instruction: [], separated: false });
      else if (type === 'separate' && stack.length > 0) stack[stack.length - 1]!.separated = true;
      else if (type === 'end' && stack.length > 0) {
        const completed = stack.pop()!;
        const instruction = completed.instruction.join('').trim().replace(/\s+/gu, ' ');
        if (instruction) for (let member = completed.start; member <= index; member++) {
          contexts.set(member, { instruction, start: completed.start });
        }
      }
    }
  }
  return contexts;
}

/**
 * The key each sibling is aligned by: its {@link alignmentKey} and the
 * instruction of a complex field that spans it. Unchanged-run elision reads
 * the body's keys through this, so both use one definition (#1740).
 */
export function siblingAlignmentKeys(
  elements: readonly WmlElement[],
  numberingIdentities: ReadonlyMap<WmlElement, string>,
): string[] {
  const fields = fieldContexts(elements);
  return elements.map((element, index) =>
    JSON.stringify([fields.get(index)?.instruction ?? null, alignmentKey(element, numberingIdentities)]));
}

/** Whether `element` is content of a paragraph, not a block of a body, cell or text box. */
function isInsideParagraph(element: WmlElement | undefined): boolean {
  for (let node = element?.parentNode as WmlElement | null | undefined; node; node = node.parentNode as WmlElement | null) {
    if (node.localName === 'p') return true;
    if (['body', 'tc', 'txbxContent'].includes(node.localName)) return false;
  }
  return false;
}

/**
 * Which sibling pairs keep each field paired with one field, or undefined when
 * `pairs` already does. Fields with the same instruction have the same keys, so
 * where a paragraph refers twice to one clause, a revised field could keep the
 * begin of one original field and the end of the next. Its result was then
 * accepted into a second field without an instruction. Each field keeps the
 * counterpart it shares the most siblings with.
 *
 * Only for siblings inside a paragraph: unchanged-run elision assumes that the
 * keys alone decide the alignment of the body's paragraphs (#1740).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 */
function oneFieldPerField(
  original: readonly WmlElement[],
  pairs: ReadonlyArray<[number, number]>,
  originalFields: ReturnType<typeof fieldContexts>,
  revisedFields: ReturnType<typeof fieldContexts>,
): ((i: number, j: number) => boolean) | undefined {
  if (originalFields.size === 0 || revisedFields.size === 0 || !isInsideParagraph(original[0])) return undefined;
  const shared = new Map<string, { left: number; right: number; siblings: number }>();
  for (const [i, j] of pairs) {
    const left = originalFields.get(i)?.start;
    const right = revisedFields.get(j)?.start;
    if (left === undefined || right === undefined) continue;
    const candidate = shared.get(`${left}:${right}`) ?? { left, right, siblings: 0 };
    candidate.siblings++;
    shared.set(`${left}:${right}`, candidate);
  }
  const counterpart = new Map<number, number>();
  const taken = new Set<number>();
  for (const { left, right } of [...shared.values()].sort((a, b) => b.siblings - a.siblings)) {
    if (counterpart.has(left) || taken.has(right)) continue;
    counterpart.set(left, right);
    taken.add(right);
  }
  if (counterpart.size === shared.size) return undefined;
  return (i, j) => counterpart.get(originalFields.get(i)?.start ?? -1) === revisedFields.get(j)?.start;
}

/**
 * Whether a gap's deleted paragraphs must follow its inserted content. Accept
 * All merges a deleted paragraph into the paragraph after it. Directly before
 * an inserted table or content control there is none, and a paragraph whose
 * text was in a hyperlink then stays as a blank line: Word and the acceptors
 * keep it for the emptied link. Placed after the inserted block, the deleted
 * paragraphs merge into the paragraph that follows the gap.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 */
function deletedLinksNeedFollowingParagraph(
  deleted: readonly WmlElement[],
  inserted: readonly WmlElement[],
  nextOriginal: WmlElement | undefined,
  nextRevised: WmlElement | undefined,
): boolean {
  const isParagraph = (element: WmlElement | undefined): boolean => element?.localName === 'p';
  return inserted.length > 0 && ['tbl', 'sdt'].includes(inserted[0]!.localName) &&
    deleted.length > 0 && deleted.every(isParagraph) &&
    isParagraph(nextOriginal) && isParagraph(nextRevised) &&
    deleted.some((paragraph) => paragraph.getElementsByTagNameNS(paragraph.namespaceURI!, 'hyperlink').length > 0);
}

/** Whether `element` is an empty paragraph that ends a section (`w:pPr/w:sectPr`). */
function isEmptySectionEnd(element: WmlElement): boolean {
  return element.localName === 'p' && !element.textContent && childElements(element).some((child) =>
    child.localName === 'pPr' && childElements(child).some((property) => isSectionProperties(property)));
}

function lcsPairs(
  original: readonly WmlElement[],
  revised: readonly WmlElement[],
  originalNumberingIdentities: ReadonlyMap<WmlElement, string>,
  revisedNumberingIdentities: ReadonlyMap<WmlElement, string>,
  cellKeys?: { original: ReadonlyMap<WmlElement, string>; revised: ReadonlyMap<WmlElement, string> },
  preferSectionBreaks = false,
): Array<[number, number]> {
  const originalFields = fieldContexts(original);
  const revisedFields = fieldContexts(revised);
  const key = (
    element: WmlElement,
    field: string | undefined,
    numberingIdentities: ReadonlyMap<WmlElement, string>,
  ): string => JSON.stringify([field ?? null, alignmentKey(element, numberingIdentities)]);
  const originalKeys = original.map((element, index) => cellKeys?.original.get(element) ??
    key(element, originalFields.get(index)?.instruction, originalNumberingIdentities));
  const revisedKeys = revised.map((element, index) => cellKeys?.revised.get(element) ??
    key(element, revisedFields.get(index)?.instruction, revisedNumberingIdentities));
  const interned = internKeys(originalKeys, revisedKeys);
  // Keys hold only a paragraph's list and level. Among equally long
  // alignments, prefer pairing paragraphs that show the same list label, so
  // duplicate clauses ("[Reserved]") pair by number (#1253).
  const labels = {
    original: original.map((element) => originalNumberingIdentities.get(element)),
    revised: revised.map((element) => revisedNumberingIdentities.get(element)),
  };
  // Every empty paragraph has the same key, so a blank line inserted in a
  // section would pair with the empty paragraph that ends it, and the break be
  // tracked as removed and added. With `preferSectionBreaks`, among equally
  // long alignments, prefer those that pair no break with a blank line. As a
  // preference and not part of the key, this never shortens the alignment.
  // Every other pair counts alike: leaving text out would favor pairing blank
  // lines over pairing text.
  const roles = {
    original: original.map((element) => isEmptySectionEnd(element) ? 'section end' : 'other'),
    revised: revised.map((element) => isEmptySectionEnd(element) ? 'section end' : 'other'),
  };
  // A preference that holds for every equal-key pair, or for none, cannot
  // change the alignment.
  const preferences = [labels, ...(preferSectionBreaks ? [roles] : [])].filter((values) =>
    !preferenceIsUniform(interned.original, interned.revised, values));
  const preferred = preferences.length === 0 ? undefined : (i: number, j: number): number =>
    preferences.filter((values) => values.original[i] !== undefined && values.original[i] === values.revised[j]).length;
  const align = (accept?: (i: number, j: number) => boolean): Array<[number, number]> => {
    const pairs = anchorPairs(interned.original, interned.revised, accept, preferred);
    const sameField = oneFieldPerField(original, pairs, originalFields, revisedFields);
    return sameField
      ? anchorPairs(interned.original, interned.revised, (i, j) => sameField(i, j) && (!accept || accept(i, j)), preferred)
      : pairs;
  };
  const textOnly = align();
  const consistentAnchor = contentConsistentRunAnchors(original, revised);
  // When every anchor is consistent, as with no self-contained run on either
  // side, the second alignment would repeat the first.
  if (!consistentAnchor || textOnly.every(([i, j]) => consistentAnchor(i, j))) return textOnly;
  const consistent = align(consistentAnchor);
  // Use the text-consistent anchors only when every gap they change can be
  // re-aligned by gap refinement; otherwise a rejected anchor would turn
  // unchanged structural content into a delete-plus-insert.
  const unchanged = new Set(pairGaps(textOnly, original.length, revised.length)
    .map((gap) => gap.join(',')));
  const refinable = pairGaps(consistent, original.length, revised.length)
    .filter((gap) => !unchanged.has(gap.join(',')))
    .every(([originalStart, originalEnd, revisedStart, revisedEnd]) =>
      original.slice(originalStart, originalEnd).every(isRefinableGapContent) &&
      revised.slice(revisedStart, revisedEnd).every(isRefinableGapContent));
  return refinable ? consistent : textOnly;
}

/**
 * Content-control property elements (`w:sdtPr`, `w:sdtEndPr`) admit no
 * revision markup: `CT_SdtPr` has no `w:ins`/`w:del` particle, so a property
 * difference between aligned controls cannot be tracked in place. Aligned
 * property elements are carried as one opaque `both` node, which publishes the
 * revised properties whole; the pipeline discloses the difference through
 * `unrepresentedChanges` (see `collectContentControlPropertyChanges`).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.38
 * @see https://github.com/UseJunior/safe-docx/issues/1095
 */
/**
 * Section properties are revised as one `w:sectPrChange` unit; their children
 * are never aligned or revised individually.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @see https://github.com/UseJunior/safe-docx/issues/1100
 */
function isSectionProperties(element: WmlElement): boolean {
  return element.namespaceURI === 'http://schemas.openxmlformats.org/wordprocessingml/2006/main' &&
    element.localName === 'sectPr';
}

/**
 * Container property elements carried as one opaque node: `w:sdtPr` and
 * `w:sdtEndPr` (see above) and `w:customXmlPr`, whose `CT_CustomXmlPr` has no
 * revision particle either, so a child-level diff of its `w:attr` children
 * would emit `w:ins`/`w:del` where the schema admits none (#1102).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.38
 * @see https://github.com/UseJunior/safe-docx/issues/1102
 */
export function isContentControlProperties(element: WmlElement): boolean {
  return element.namespaceURI === 'http://schemas.openxmlformats.org/wordprocessingml/2006/main' &&
    ['sdtPr', 'sdtEndPr', 'customXmlPr'].includes(element.localName);
}

/**
 * Pair one block-level container (`w:sdt` content control or `w:customXml`
 * element) across a boundary move so paragraphs entering or leaving it are
 * tracked at paragraph level inside and outside the container, rather than
 * tracking the whole container as deleted and inserted.
 *
 * Two containers are the same container when their name, attributes (for
 * `w:customXml`, `w:uri` and `w:element`) and property elements (`w:sdtPr`
 * and `w:sdtEndPr`, or `w:customXmlPr`) agree. No revision particle can record
 * a change to any of these, so a container whose identity differs stays
 * unpaired: its content is tracked as deleted from the original container and
 * inserted into the revised one, and each emptied container is reported
 * through `unrepresentedChanges`.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @see https://github.com/UseJunior/safe-docx/issues/1028
 * @see https://github.com/UseJunior/safe-docx/issues/1102
 */
function sameBlockContainer(left: WmlElement, right: WmlElement): boolean {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const propertyNames = left.localName === 'sdt' ? ['sdtPr', 'sdtEndPr'] : ['customXmlPr'];
  const properties = (container: WmlElement): string => childElements(container)
    .filter((child) => child.namespaceURI === W && propertyNames.includes(child.localName))
    .map((child) => subtreeSignature(child))
    .join('|');
  return left.namespaceURI === W && right.namespaceURI === W &&
    left.localName === right.localName &&
    isBlockContainer(left) && isBlockContainer(right) &&
    semanticAttributeSignature(left) === semanticAttributeSignature(right) &&
    properties(left) === properties(right);
}

/**
 * Order-preserving pairs of a gap's same-identity block containers, as
 * indices into the gap. A container pairs only with a container of the same
 * identity (`sameBlockContainer`), and pairing it diffs its children rather
 * than its runs, so a gap whose paragraphs hold complete fields can still
 * pair its containers without pairing any field-holding paragraph. Left
 * unpaired, every paragraph a container holds is deleted and reinserted and
 * the container churns whole around a paragraph moving across its boundary.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @see https://github.com/UseJunior/safe-docx/issues/1459
 */
function blockContainerPairs(
  original: readonly WmlElement[],
  revised: readonly WmlElement[],
): Array<[number, number]> {
  const containerIndices = (elements: readonly WmlElement[]): number[] =>
    elements.flatMap((element, index) => isBlockContainer(element) ? [index] : []);
  const originalIndices = containerIndices(original);
  const revisedIndices = containerIndices(revised);
  if (originalIndices.length === 0 || revisedIndices.length === 0) return [];
  // Container similarity ignores numbering identities.
  const none = new Map<WmlElement, string>();
  return similarParagraphPairs(
    originalIndices.map((index) => original[index]!),
    revisedIndices.map((index) => revised[index]!),
    none,
    none,
  ).map(([left, right]) => [originalIndices[left]!, revisedIndices[right]!]);
}

/** Minimum similarity for pairing two side-only siblings in a gap. */
const GAP_PAIRING_SIMILARITY = 0.25;

function similarityWords(value: string): Set<string> {
  return new Set(value.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []);
}

function wordJaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return a.size === b.size ? 1 : 0;
  let intersection = 0;
  for (const word of a) if (b.has(word)) intersection++;
  return intersection / (a.size + b.size - intersection);
}

const CELL_WRAPPERS = new Set(['sdt', 'sdtContent', 'customXml']);

/** A row's cells in grid order, looking through cell-level content wrappers. */
function rowCells(row: WmlElement): WmlElement[] {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const cells: WmlElement[] = [];
  const visit = (parent: WmlElement): void => {
    for (const child of childElements(parent)) {
      if (child.namespaceURI !== W) continue;
      if (child.localName === 'tc') cells.push(child);
      else if (CELL_WRAPPERS.has(child.localName)) visit(child);
    }
  };
  visit(row);
  return cells;
}

/**
 * Word set of block content, read paragraph by paragraph: adjacent cells and
 * paragraphs have no separator in `textContent`, so reading it whole would
 * fuse their last and first words.
 */
function blockWords(element: WmlElement): Set<string> {
  const words = new Set<string>();
  for (const paragraph of Array.from(element.getElementsByTagNameNS(
    'http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'p',
  ))) {
    for (const word of similarityWords(paragraph.textContent ?? '')) words.add(word);
  }
  return words;
}

/** Character bigrams of block content, read paragraph by paragraph. */
function blockBigrams(element: WmlElement): Set<string> {
  const bigrams = new Set<string>();
  for (const paragraph of Array.from(element.getElementsByTagNameNS(
    'http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'p',
  ))) {
    const text = (paragraph.textContent ?? '').toLowerCase().replace(/\s+/gu, ' ').trim();
    for (let index = 0; index + 1 < text.length; index++) bigrams.add(text.slice(index, index + 2));
  }
  return bigrams;
}

function bigramDice(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const bigram of a) if (b.has(bigram)) intersection++;
  return (2 * intersection) / (a.size + b.size);
}

interface CellProfile { words: Set<string>; bigrams: Set<string> }
interface RowProfile {
  shape: string;
  words: Set<string>;
  cells: CellProfile[];
  /** Cells sit inside a cell-level `w:sdt`/`w:customXml`, out of reach of grid-interval keys. */
  wrappedCells: boolean;
  /** `w:trPr` already carries a row insertion or deletion. */
  rowRevision: boolean;
}
/** Reset per construction, so a DOM reused after mutation is profiled afresh. */
let rowProfiles = new WeakMap<WmlElement, RowProfile>();
function rowProfile(row: WmlElement): RowProfile {
  let profile = rowProfiles.get(row);
  if (!profile) {
    profile = {
      shape: rowShape(row),
      words: blockWords(row),
      cells: rowCells(row).map((cell) => ({ words: blockWords(cell), bigrams: blockBigrams(cell) })),
      wrappedCells: childElements(row).some((child) =>
        child.namespaceURI === row.namespaceURI && ['sdt', 'customXml'].includes(child.localName)),
      rowRevision: childElements(row)
        .filter((child) => child.namespaceURI === row.namespaceURI && child.localName === 'trPr')
        .some((trPr) => childElements(trPr).some((child) =>
          child.namespaceURI === row.namespaceURI && ['ins', 'del'].includes(child.localName))),
    };
    rowProfiles.set(row, profile);
  }
  return profile;
}

/**
 * Cell-text similarity of two table rows. Rows with different skeletons
 * (grid offsets, cell spans or merge states) cannot be compared cell by
 * cell, so their similarity is the word-set similarity of the whole row.
 * Rows with the same skeleton score the mean similarity of the cells that
 * share a grid interval, each the better of word-set similarity and
 * character-bigram similarity (so a short label edited within one word,
 * such as `Top` to `Topped`, still agrees). Two empty cells agree, but a
 * row pair agrees only when at least one pair of non-empty cells shares
 * text, so rows that merely share blank cells are not taken for an edit of
 * one another.
 */
function rowSimilarity(left: WmlElement, right: WmlElement): number {
  const a = rowProfile(left);
  const b = rowProfile(right);
  if (a.words.size === 0 || b.words.size === 0) return a.words.size === b.words.size ? 1 : 0;
  if (a.shape !== b.shape) return wordJaccard(a.words, b.words);
  if (a.cells.length === 0 || a.cells.length !== b.cells.length) return 0;
  let total = 0;
  let sharedText = false;
  for (let index = 0; index < a.cells.length; index++) {
    const leftCell = a.cells[index]!;
    const rightCell = b.cells[index]!;
    const score = Math.max(
      wordJaccard(leftCell.words, rightCell.words),
      bigramDice(leftCell.bigrams, rightCell.bigrams),
    );
    if (leftCell.words.size > 0 && rightCell.words.size > 0 && score > 0) sharedText = true;
    total += score;
  }
  return sharedText ? total / a.cells.length : 0;
}

/**
 * Whether two rows in a gap are one edited row. Rows pair by cell-text
 * similarity, never by position alone: a deleted row beside an unrelated
 * inserted row is a whole-row deletion plus a whole-row insertion, not
 * in-row edits that carry no row marker. Only rows with the same skeleton
 * pair across positions; a skeleton change at the same position still
 * pairs, and is then replaced by a deleted and an inserted row
 * (`replaceSkeletonChangedRows`, #1396) or refused by the table-topology
 * guard.
 *
 * Two kinds of row keep the earlier same-position pairing and never pair
 * across positions: a row whose cells sit in a cell-level content wrapper,
 * whose cells grid-interval keys cannot reach, and a row whose `w:trPr`
 * already carries a row revision, which a whole-row revision would
 * duplicate.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 * @see https://github.com/UseJunior/safe-docx/issues/1227
 */
function isLegacyRow(row: WmlElement): boolean {
  const profile = rowProfile(row);
  return profile.wrappedCells || profile.rowRevision;
}

function similarRows(left: WmlElement, right: WmlElement, samePosition: boolean): boolean {
  if (isLegacyRow(left) || isLegacyRow(right)) return samePosition;
  const a = rowProfile(left);
  const b = rowProfile(right);
  if (!samePosition && a.shape !== b.shape) return false;
  return rowSimilarity(left, right) >= GAP_PAIRING_SIMILARITY;
}

function isTableRow(element: WmlElement): boolean {
  return element.namespaceURI === 'http://schemas.openxmlformats.org/wordprocessingml/2006/main' &&
    element.localName === 'tr';
}

/**
 * Alignment keys that pair a row's direct cells by grid interval, for two
 * rows with the same skeleton and no cell-level content wrappers. Text keys would anchor a cell to an equal-text
 * cell in another column and leave the cells between them side-only, which
 * no `w:tc` revision can express; by interval every cell pairs with the cell
 * in its own columns and is diffed in place.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.4.17
 * @see https://github.com/UseJunior/safe-docx/issues/1227
 */
function cellGridIntervalKeys(row: WmlElement): Map<WmlElement, string> {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const gridNumber = (element: WmlElement | undefined, fallback: number, minimum: number): number => {
    const parsed = Number(element?.getAttributeNS(W, 'val') ?? NaN);
    return Number.isSafeInteger(parsed) && parsed >= minimum ? parsed : fallback;
  };
  const direct = (parent: WmlElement | undefined, name: string): WmlElement | undefined => parent
    ? childElements(parent).find((child) => child.namespaceURI === W && child.localName === name)
    : undefined;
  let column = gridNumber(direct(direct(row, 'trPr'), 'gridBefore'), 0, 0);
  const keys = new Map<WmlElement, string>();
  const visit = (parent: WmlElement, isRow: boolean): void => {
    for (const child of childElements(parent)) {
      if (child.namespaceURI !== W) continue;
      if (child.localName === 'tc') {
        const start = column;
        column += gridNumber(direct(direct(child, 'tcPr'), 'gridSpan'), 1, 1);
        if (isRow) keys.set(child, JSON.stringify(['tc-grid-interval', start, column]));
      } else if (CELL_WRAPPERS.has(child.localName)) {
        visit(child, false);
      }
    }
  };
  visit(row, true);
  return keys;
}

function paragraphSimilarity(
  left: WmlElement,
  right: WmlElement,
  originalNumberingIdentities: ReadonlyMap<WmlElement, string>,
  revisedNumberingIdentities: ReadonlyMap<WmlElement, string>,
): number {
  if (sameBlockContainer(left, right)) return 1;
  if (isTableRow(left) && isTableRow(right)) {
    return similarRows(left, right, false) ? rowSimilarity(left, right) : 0;
  }
  if (left.localName !== right.localName || !['p', 'r'].includes(left.localName)) return 0;
  if (semanticAttributeSignature(left) !== semanticAttributeSignature(right)) return 0;
  // List and level, not the rendered label, as in `alignmentKey` (#1253).
  if (numberingListMembership(originalNumberingIdentities.get(left)) !==
      numberingListMembership(revisedNumberingIdentities.get(right))) return 0;
  return wordJaccard(similarityWords(left.textContent ?? ''), similarityWords(right.textContent ?? ''));
}

/**
 * Order-preserving pairing of a gap's side-only siblings that maximizes the
 * summed pair weight, among pairs at least `GAP_PAIRING_SIMILARITY` alike.
 * A paragraph pair weighs its similarity; a table-row pair weighs its
 * similarity squared, so one confident row edit outweighs two mediocre pairs
 * of rows that share only boilerplate text (#1419).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1419
 */
function similarParagraphPairs(
  original: readonly WmlElement[],
  revised: readonly WmlElement[],
  originalNumberingIdentities: ReadonlyMap<WmlElement, string>,
  revisedNumberingIdentities: ReadonlyMap<WmlElement, string>,
): Array<[number, number]> {
  const weights = original.map((left) => revised.map((right) => {
    // A paragraph pair whose marks disagree on a pending insertion is never
    // one edited paragraph (see `paragraphMarkIsInserted`, #1565).
    if (left.localName === 'p' && right.localName === 'p' &&
      paragraphMarkIsInserted(left) !== paragraphMarkIsInserted(right)) return -1;
    const similarity = paragraphSimilarity(left, right, originalNumberingIdentities, revisedNumberingIdentities);
    if (similarity < GAP_PAIRING_SIMILARITY) return -1;
    return isTableRow(left) && isTableRow(right) ? similarity * similarity : similarity;
  }));
  countOperation('dp.similarParagraphPairs.cells', (original.length + 1) * (revised.length + 1));
  const budget = currentTimeBudget();
  const dp = Array.from({ length: original.length + 1 }, () => Array<number>(revised.length + 1).fill(0));
  for (let i = original.length - 1; i >= 0; i--) {
    budget.check('dp.similarParagraphPairs');
    for (let j = revised.length - 1; j >= 0; j--) {
      const weight = weights[i]![j]!;
      const paired = weight >= 0 ? weight + dp[i + 1]![j + 1]! : -1;
      dp[i]![j] = Math.max(paired, dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < original.length && j < revised.length) {
    const weight = weights[i]![j]!;
    if (weight >= 0 && Math.abs(dp[i]![j]! - (weight + dp[i + 1]![j + 1]!)) < 1e-9) {
      pairs.push([i++, j++]);
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return pairs;
}

export interface TaggedTreeConstructionOptions {
  /**
   * @internal Receives the keys the body's children are aligned by, on each
   * side. Unchanged-run elision checks them against the keys it planned
   * with (#1740).
   */
  onBodyAlignmentKeys?: (original: readonly string[], revised: readonly string[]) => void;
  /** Among equally long alignments, prefer those that pair no section break with a blank line. */
  preferSectionBreaks?: boolean;
  /** Emit direct-formatting revisions. Default: true. */
  detectFormatChanges?: boolean;
  /** Classify equal-content side-only nodes as moves. Default: true. */
  detectMoves?: boolean;
  /** Enable rendered numbering identities during tagged alignment. Default: true. */
  numberingEnabled?: boolean;
  /** Original package numbering definitions used only for virtual alignment identity. */
  originalNumberingXml?: string;
  /** Revised package numbering definitions used only for virtual alignment identity. */
  revisedNumberingXml?: string;
  /** Original package styles, for numbering paragraphs inherit from their style (virtual alignment identity only). */
  originalStylesXml?: string;
  /** Revised package styles, for numbering paragraphs inherit from their style (virtual alignment identity only). */
  revisedStylesXml?: string;
  /** @internal Markdoc operation ranges to retain as tagged-node provenance. */
  revisionAttributionRanges?: readonly RevisionAttributionRange[];
  /**
   * @internal The docx-core identifier state move-range ids are allocated
   * from, which the serializer then writes the story's other revisions from.
   * It must already reserve every `w:id` in both inputs. Default: a new state
   * that does.
   */
  revisionIds?: RevisionIdState;
}

type ResolvedTaggedTreeConstructionOptions = Required<Pick<
  TaggedTreeConstructionOptions,
  | 'detectFormatChanges'
  | 'detectMoves'
  | 'revisionAttributionRanges'
>> & Pick<TaggedTreeConstructionOptions, 'onBodyAlignmentKeys' | 'preferSectionBreaks'>;

function constructBoth(
  original: WmlElement,
  revised: WmlElement,
  options: ResolvedTaggedTreeConstructionOptions,
  originalNumberingIdentities: ReadonlyMap<WmlElement, string>,
  revisedNumberingIdentities: ReadonlyMap<WmlElement, string>,
): BothNode {
  if (isSectionProperties(original)) {
    // Never descend: section properties are revised as one unit through
    // `w:sectPrChange`, and a child-level diff would wrap a header/footer
    // reference in w:ins/w:del inside w:sectPr. The revised properties are
    // published whole (#1100).
    return {
      tag: 'both',
      original,
      revised,
      children: [],
      opaque: true,
      propertyDelta: options.detectFormatChanges ? propertyDelta(original, revised) : undefined,
    };
  }
  const originalChildren = contentChildren(original);
  const revisedChildren = contentChildren(revised);
  const cellKeys = isTableRow(original) && isTableRow(revised) &&
      !rowProfile(original).wrappedCells && !rowProfile(revised).wrappedCells &&
      rowProfile(original).shape === rowProfile(revised).shape
    ? { original: cellGridIntervalKeys(original), revised: cellGridIntervalKeys(revised) }
    : undefined;
  if (options.onBodyAlignmentKeys && original.namespaceURI === WML_NAMESPACE && original.localName === 'body') {
    options.onBodyAlignmentKeys(
      siblingAlignmentKeys(originalChildren, originalNumberingIdentities),
      siblingAlignmentKeys(revisedChildren, revisedNumberingIdentities),
    );
  }
  const pairs = lcsPairs(
    originalChildren,
    revisedChildren,
    originalNumberingIdentities,
    revisedNumberingIdentities,
    cellKeys,
    options.preferSectionBreaks,
  );
  const children: TaggedNode[] = [];
  const emitAlignedPair = (left: WmlElement, right: WmlElement): void => {
    if (!canRecursivelyAlignContent(left, right)) {
      children.push({ tag: 'original', node: left, children: [], opaque: true });
      children.push({ tag: 'revised', node: right, children: [], opaque: true });
      return;
    }
    if (isContentControlProperties(left) || isTableLevelPropertyElement(left)) {
      // Never descend: a child-level diff would emit w:ins/w:del inside
      // w:sdtPr, w:tblPr, w:tblGrid or w:tblPrEx. Table-level properties are
      // published whole with their own revision record (#1399).
      children.push({ tag: 'both', original: left, revised: right, children: [], opaque: true });
      return;
    }
    children.push(constructBoth(
      left,
      right,
      options,
      originalNumberingIdentities,
      revisedNumberingIdentities,
    ));
  };
  // A split or merge pairs one paragraph with several. It is recorded as a
  // relation over the side-only members (#873); markdoc attribution ranges
  // keep the plain path because their provenance is node-based.
  const joinsIn = (gap: SiblingGap): ParagraphJoinGroup[] => options.revisionAttributionRanges.length > 0
    ? []
    : detectParagraphJoins(
      originalChildren.slice(gap.originalStart, gap.originalEnd),
      revisedChildren.slice(gap.revisedStart, gap.revisedEnd),
      (left, right) => constructBoth(left, right, options, originalNumberingIdentities, revisedNumberingIdentities),
    );
  const emitPlainGap = (originalEnd: number, revisedEnd: number): void => {
    // Content-control property elements are singletons under w:sdt, so pair
    // them by name whatever the gap lengths: an added w:sdtEndPr must not turn
    // a changed w:sdtPr into a delete plus insert.
    while (oi < originalEnd && ri < revisedEnd) {
      const left = originalChildren[oi]!;
      const right = revisedChildren[ri]!;
      if (!(isContentControlProperties(left) || isTableLevelPropertyElement(left)) ||
          left.localName !== right.localName || left.namespaceURI !== right.namespaceURI ||
          isTableLevelPropertyElement(left) !== isTableLevelPropertyElement(right)) break;
      emitAlignedPair(left, right);
      oi++;
      ri++;
    }
    // A gap holding a row that must keep same-position pairing (see
    // `similarRows`) pairs all its rows by position, as before: refusing an
    // earlier pair would end this loop before that row is reached.
    const legacyRowGap = originalEnd - oi === revisedEnd - ri && [
      ...originalChildren.slice(oi, originalEnd),
      ...revisedChildren.slice(ri, revisedEnd),
    ].some((element) => isTableRow(element) && isLegacyRow(element));
    // Rows with the same skeleton never pair by position alone: in an
    // equal-count gap they pair through the gap's similarity pairing, so one
    // confident edit beside an inserted row is not split into two mediocre
    // position pairs (#1419). The elements that do pair by position (rows
    // whose skeleton differs, for row replacement or the table-topology guard, and row-level
    // content controls) anchor that pairing: the rows between two anchors
    // are paired among themselves, and refusing one row pair never strands
    // a later anchor.
    const count = originalEnd - oi;
    const rowSegmentedGap = !legacyRowGap && count === revisedEnd - ri &&
      originalChildren.slice(oi, originalEnd).some((left, index) => {
        const right = revisedChildren[ri + index]!;
        return isTableRow(left) && isTableRow(right) && rowProfile(left).shape === rowProfile(right).shape;
      });
    if (rowSegmentedGap) {
      const positionStart = oi;
      const positionRevisedStart = ri;
      const anchors = Array.from({ length: count }, (_, index) => {
        const left = originalChildren[positionStart + index]!;
        const right = revisedChildren[positionRevisedStart + index]!;
        if (!samePositionIdentity(left, right)) return false;
        if (!isTableRow(left)) return true;
        return rowProfile(left).shape !== rowProfile(right).shape && similarRows(left, right, true);
      });
      for (let index = 0; index < count;) {
        if (anchors[index]) {
          emitAlignedPair(originalChildren[oi++]!, revisedChildren[ri++]!);
          index++;
          continue;
        }
        let segmentEnd = index;
        while (segmentEnd < count && !anchors[segmentEnd]) segmentEnd++;
        emitSimilarityGap(positionStart + segmentEnd, positionRevisedStart + segmentEnd);
        index = segmentEnd;
      }
      return;
    }
    while (originalEnd - oi === revisedEnd - ri && oi < originalEnd && ri < revisedEnd) {
      const left = originalChildren[oi]!;
      const right = revisedChildren[ri]!;
      if (!samePositionIdentity(left, right) ||
          (isTableRow(left) && !legacyRowGap && !similarRows(left, right, true))) break;
      emitAlignedPair(left, right);
      oi++;
      ri++;
    }
    emitSimilarityGap(originalEnd, revisedEnd);
  };
  /** Pairs the side-only siblings before the given ends by similarity. */
  const emitSimilarityGap = (originalEnd: number, revisedEnd: number): void => {
    const gapOriginalStart = oi;
    const gapRevisedStart = ri;
    const originalGap = originalChildren.slice(gapOriginalStart, originalEnd);
    const revisedGap = revisedChildren.slice(gapRevisedStart, revisedEnd);
    const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    // An element whose fields all begin and end inside it cannot split a field
    // complex by being paired: a table row is diffed cell by cell, and a block
    // container child by child through this same guard.
    const fieldsCompleteWithin = (element: WmlElement): boolean => {
      let depth = 0;
      for (const fieldChar of Array.from(element.getElementsByTagNameNS(W, 'fldChar'))) {
        const type = fieldChar.getAttributeNS(W, 'fldCharType');
        if (type === 'begin') depth++;
        else if (type === 'end' && --depth < 0) return false;
      }
      return depth === 0;
    };
    const holdsFieldControl = (element: WmlElement): boolean =>
      !isTableRow(element) && !isBlockContainer(element) && (
        element.getElementsByTagNameNS(W, 'fldChar').length > 0 ||
        element.getElementsByTagNameNS(W, 'instrText').length > 0);
    const gapElements = [...originalGap, ...revisedGap];
    // Field-context keys deliberately keep different complete fields out of
    // the LCS. Do not re-pair their individual runs through the generic fuzzy
    // gap matcher: that interleaves one source field with multiple revised
    // fields and produces projection-invalid partial complexes. A gap holding
    // a field, whole or in part, pairs only its same-identity block
    // containers (#1459), each diffed child by child through this same guard,
    // and the two paragraphs that open or close one shared field.
    // A field crossing a container boundary is then tracked as the deletion
    // and insertion of the paragraphs holding its halves, which the
    // serializer keeps deleted as one field (#1462), and the container is
    // not churned whole around it.
    const similarityPairs = gapElements.some((element) => !fieldsCompleteWithin(element) || holdsFieldControl(element))
      ? withFieldBoundaryPair(
        originalChildren,
        revisedChildren,
        { originalStart: gapOriginalStart, originalEnd, revisedStart: gapRevisedStart, revisedEnd },
        blockContainerPairs(originalGap, revisedGap),
        pairs,
        options.detectFormatChanges ?? true,
        joinsIn,
      )
      : similarParagraphPairs(
        originalGap,
        revisedGap,
        originalNumberingIdentities,
        revisedNumberingIdentities,
      );
    for (const [localOriginal, localRevised] of similarityPairs) {
      const matchedOriginal = gapOriginalStart + localOriginal;
      const matchedRevised = gapRevisedStart + localRevised;
      while (oi < matchedOriginal) children.push({ tag: 'original', node: originalChildren[oi++]!, children: [], opaque: true });
      while (ri < matchedRevised) children.push({ tag: 'revised', node: revisedChildren[ri++]!, children: [], opaque: true });
      const left = originalChildren[oi++]!;
      const right = revisedChildren[ri++]!;
      if (left.localName === 'r') {
        children.push({ tag: 'original', node: left, children: [], opaque: true });
        children.push({ tag: 'revised', node: right, children: [], opaque: true });
      } else {
        children.push(constructBoth(
          left,
          right,
          options,
          originalNumberingIdentities,
          revisedNumberingIdentities,
        ));
      }
    }
    // Side-only content is emitted deleted first, except when the deleted
    // content opens a field that it does not close and the inserted content
    // closes one it does not open, as when the halves of a field crossing a
    // container boundary change sides. Deleted-first would then nest the
    // deleted field inside the inserted field's result in the redline's
    // combined field sequence; a reader that resolves fields across the
    // whole redline before applying revisions (LibreOffice) then replaces
    // that result and loses the text inside it. Inserted-first keeps the two
    // fields one after the other (#1462).
    const fieldDepth = (elements: readonly WmlElement[]): number => elements.reduce((depth, element) =>
      depth + Array.from(element.getElementsByTagNameNS(W, 'fldChar')).reduce((sum, fieldChar) => {
        const type = fieldChar.getAttributeNS(W, 'fldCharType');
        return sum + (type === 'begin' ? 1 : type === 'end' ? -1 : 0);
      }, 0), 0);
    const deletedDepth = fieldDepth(originalChildren.slice(oi, originalEnd));
    const insertedDepth = fieldDepth(revisedChildren.slice(ri, revisedEnd));
    const insertedFirst = (deletedDepth > 0 && insertedDepth < 0)
      || (deletedDepth === 0 && insertedDepth === 0 && deletedLinksNeedFollowingParagraph(
        originalChildren.slice(oi, originalEnd), revisedChildren.slice(ri, revisedEnd),
        originalChildren[originalEnd], revisedChildren[revisedEnd]));
    if (insertedFirst) {
      while (ri < revisedEnd) children.push({ tag: 'revised', node: revisedChildren[ri++]!, children: [], opaque: true });
    }
    while (oi < originalEnd) children.push({ tag: 'original', node: originalChildren[oi++]!, children: [], opaque: true });
    while (ri < revisedEnd) children.push({ tag: 'revised', node: revisedChildren[ri++]!, children: [], opaque: true });
  };
  const emitGap = (originalEnd: number, revisedEnd: number): void => {
    const joins = joinsIn({ originalStart: oi, originalEnd, revisedStart: ri, revisedEnd });
    const gapOriginalStart = oi;
    const gapRevisedStart = ri;
    for (const group of joins) {
      emitPlainGap(gapOriginalStart + group.originalStart, gapRevisedStart + group.revisedStart);
      const members: Array<OriginalNode | RevisedNode> = [];
      for (let count = 0; count < group.originalCount; count++) {
        members.push({ tag: 'original', node: originalChildren[oi++]!, children: [], opaque: true });
      }
      for (let count = 0; count < group.revisedCount; count++) {
        members.push({ tag: 'revised', node: revisedChildren[ri++]!, children: [], opaque: true });
      }
      const join: ParagraphJoin = { kind: group.kind, members, parts: group.parts };
      for (const member of members) member.paragraphJoin = join;
      appendAll(children, members);
    }
    emitPlainGap(originalEnd, revisedEnd);
  };
  let oi = 0;
  let ri = 0;
  for (const [matchedOriginal, matchedRevised] of pairs) {
    emitGap(matchedOriginal, matchedRevised);
    emitAlignedPair(originalChildren[oi++]!, revisedChildren[ri++]!);
  }
  emitGap(originalChildren.length, revisedChildren.length);
  const exceptionsDelta = options.detectFormatChanges ? rowExceptionsDelta(original, revised) : undefined;
  const gridDelta = tableGridDelta(original, revised);
  // An attributed operation needs a revision of its own, and a paragraph that
  // is replaced whole is one revision for all operations in it.
  const blocks = options.revisionAttributionRanges.length > 0 ? children : replaceParagraphsInOneSidedFields(children);
  return {
    tag: 'both',
    original,
    revised,
    children: withWordSaveMarkers(blocks, original, revised),
    propertyDelta: options.detectFormatChanges ? propertyDelta(original, revised) : undefined,
    ...(exceptionsDelta ? { rowExceptionsDelta: exceptionsDelta } : {}),
    ...(gridDelta ? { gridDelta } : {}),
  };
}

/**
 * Add both sides' save markers to children aligned without them, each before
 * the sibling of its own side it precedes, so either projection still holds
 * every child of its input in order. A marker is never matched to another.
 */
function withWordSaveMarkers(aligned: TaggedNode[], original: WmlElement, revised: WmlElement): TaggedNode[] {
  const pending = { original: childElements(original), revised: childElements(revised) };
  if (![...pending.original, ...pending.revised].some(isWordSaveMarker)) return aligned;
  const children: TaggedNode[] = [];
  const at = { original: 0, revised: 0 };
  const addMarkers = (side: 'original' | 'revised'): void => {
    for (; isWordSaveMarker(pending[side][at[side]]); at[side]++) {
      children.push({ tag: side, node: pending[side][at[side]]!, children: [], opaque: true });
    }
  };
  for (const child of aligned) {
    const sides = child.tag === 'both' ? ['original', 'revised'] as const : [child.tag];
    sides.forEach(addMarkers);
    children.push(child);
    for (const side of sides) at[side]++;
  }
  addMarkers('original');
  addMarkers('revised');
  return children;
}

function paragraphsIn(root: WmlElement): WmlElement[] {
  const paragraphs = Array.from(root.getElementsByTagNameNS(
    'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
    'p',
  )) as WmlElement[];
  if (root.localName === 'p') paragraphs.unshift(root);
  return paragraphs;
}

function runsOverlappingRange(
  root: WmlElement,
  range: RevisionAttributionRange,
): Set<WmlElement> {
  const document = root.ownerDocument!;
  const startParagraph = findParagraphByBookmarkId(document, range.startParagraphId) as WmlElement | null;
  const endParagraph = findParagraphByBookmarkId(document, range.endParagraphId) as WmlElement | null;
  if (!startParagraph || !endParagraph) {
    throw new Error(`operation ${range.operationId} names an unavailable paragraph attribution anchor`);
  }
  const paragraphs = paragraphsIn(root);
  const startIndex = paragraphs.indexOf(startParagraph);
  const endIndex = paragraphs.indexOf(endParagraph);
  if (startIndex < 0 || endIndex < startIndex) {
    throw new Error(`operation ${range.operationId} has a reversed or out-of-story attribution range`);
  }
  const marked = new Set<WmlElement>();
  for (let paragraphIndex = startIndex; paragraphIndex <= endIndex; paragraphIndex++) {
    const paragraph = paragraphs[paragraphIndex]!;
    const runs = getParagraphRuns(paragraph);
    const paragraphLength = runs.reduce((length, run) => length + run.text.length, 0);
    const segmentStart = paragraphIndex === startIndex ? range.start : 0;
    const segmentEnd = paragraphIndex === endIndex ? range.end : paragraphLength;
    if (segmentStart < 0 || segmentEnd > paragraphLength || segmentStart > segmentEnd) {
      throw new Error(`operation ${range.operationId} has an empty or invalid attribution range`);
    }
    if (segmentStart === segmentEnd) {
      if (paragraphIndex === startIndex || paragraphIndex === endIndex) {
        throw new Error(`operation ${range.operationId} has an empty or invalid attribution range`);
      }
      continue;
    }
    let offset = 0;
    for (const run of runs) {
      const runStart = offset;
      const runEnd = offset + run.text.length;
      if (runEnd > segmentStart && runStart < segmentEnd) marked.add(run.r as WmlElement);
      offset = runEnd;
    }
  }
  if (marked.size === 0) {
    throw new Error(`operation ${range.operationId} has no attributable text runs`);
  }
  return marked;
}

function carryOperationProvenance(
  tree: TaggedNode,
  original: WmlElement,
  revised: WmlElement,
  ranges: readonly RevisionAttributionRange[],
): void {
  for (const range of ranges) {
    const markedRuns = runsOverlappingRange(range.side === 'original' ? original : revised, range);
    let attributedNodes = 0;
    const intersectsMarkedRun = (element: WmlElement): boolean => [...markedRuns].some((run) =>
      element === run || element.contains(run) || run.contains(element));
    const visit = (node: TaggedNode): void => {
      if (node.tag === range.side && intersectsMarkedRun(node.node)) {
        const existing = node.operationProvenance ?? [];
        if (existing.some((operationId) => operationId !== range.operationId)) {
          throw new Error(`operation ${range.operationId} overlaps another attributed tagged node`);
        }
        node.operationProvenance = [...new Set([...existing, range.operationId])];
        attributedNodes++;
        return;
      }
      node.children.forEach(visit);
    };
    visit(tree);
    if (attributedNodes === 0) {
      throw new Error(`operation ${range.operationId} does not intersect a generated ${range.side} revision`);
    }
  }
}

function collectSideOnly(
  node: TaggedNode,
  originals: OriginalNode[],
  revised: RevisedNode[],
  insideComplexField = false,
): void {
  // Split/merge members are already related to their counterparts (#873).
  if (node.tag !== 'both' && (node.paragraphJoin || node.inReplacedField)) return;
  const ownElement = node.tag === 'both' ? node.original : node.node;
  if (isWordSaveMarker(ownElement)) return;
  // Range boundaries describe their enclosing content; moving an individual
  // zero-width marker creates a second range vocabulary around the marker and
  // duplicates IDs after projection. Only content-bearing nodes are moves.
  const fieldControlRun = ownElement.localName === 'r' && (
    ownElement.getElementsByTagNameNS(
      'http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'fldChar',
    ).length > 0 ||
    ownElement.getElementsByTagNameNS(
      'http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'instrText',
    ).length > 0
  );
  if (node.tag === 'original' && !insideComplexField && !RANGE_BOUNDARY_LOCALS.has(ownElement.localName) && !fieldControlRun) originals.push(node);
  else if (node.tag === 'revised' && !insideComplexField && !RANGE_BOUNDARY_LOCALS.has(ownElement.localName) && !fieldControlRun) revised.push(node);
  const propertyTag = node.tag === 'both' && node.propertyDelta
    ? PROPERTY_SCOPE_ELEMENT[node.propertyDelta.scope]
    : undefined;
  let fieldDepth = 0;
  node.children.forEach((child) => {
    const element = child.tag === 'both' ? child.original : child.node;
    if (propertyTag && element.tagName === propertyTag) return;
    // Table-level properties are never moved: they publish through their own
    // revision records (#1399).
    if (isTableLevelPropertyElement(element)) return;
    const fieldCharacters = Array.from(element.getElementsByTagNameNS(
      'http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'fldChar',
    ));
    const begins = fieldCharacters.filter((field) =>
      field.getAttributeNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'fldCharType') === 'begin',
    ).length;
    const ends = fieldCharacters.filter((field) =>
      field.getAttributeNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'fldCharType') === 'end',
    ).length;
    collectSideOnly(child, originals, revised, insideComplexField || fieldDepth > 0);
    fieldDepth = Math.max(0, fieldDepth + begins - ends);
  });
}

interface TaggedMoveCandidate<T extends OriginalNode | RevisedNode> {
  node: T;
  order: number;
  paragraphOwner?: BothNode;
}

function moveCandidateIsSafe(node: OriginalNode | RevisedNode): boolean {
  // A whole block container is tracked through its content's insertion and
  // deletion marks (#1386); a move would need w:moveFrom/w:moveTo around it.
  if (isBlockContainer(node.node)) return false;
  const blockedAncestors = new Set(['tbl', 'txbxContent', 'footnote', 'endnote']);
  for (let current: Element | null = node.node; current; current = current.parentElement) {
    if (blockedAncestors.has(current.localName)) return false;
  }
  for (const localName of blockedAncestors) {
    if (node.node.getElementsByTagNameNS(
      'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
      localName,
    ).length > 0) return false;
  }
  if (revisionProvenance(node.node).length > 0) return false;
  for (const localName of [
    // Note-bearing moves need independent note definitions and the paragraph
    // break behavior of the deletion/insertion path in desktop readers.
    'footnoteReference',
    'endnoteReference',
    'fldChar',
    'instrText',
    'moveFrom',
    'moveTo',
    'moveFromRangeStart',
    'moveFromRangeEnd',
    'moveToRangeStart',
    'moveToRangeEnd',
  ]) {
    if (node.node.getElementsByTagNameNS(
      'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
      localName,
    ).length > 0) return false;
  }
  return true;
}

function moveCandidates<T extends OriginalNode | RevisedNode>(
  nodes: readonly T[],
  owners: ReadonlyMap<TaggedNode, BothNode>,
): TaggedMoveCandidate<T>[] {
  const candidates: TaggedMoveCandidate<T>[] = [];
  const paragraphContent = new Map<WmlElement, string>();
  const contentOf = (paragraph: WmlElement): string => {
    let content = paragraphContent.get(paragraph);
    if (content === undefined) {
      content = contentString(Array.from(paragraph.getElementsByTagNameNS(WML_NAMESPACE, 'r')) as WmlElement[]);
      paragraphContent.set(paragraph, content);
    }
    return content;
  };
  nodes.forEach((node, order) => {
    if (!moveCandidateIsSafe(node)) return;
    const paragraphOwner = owners.get(node);
    // A run whose content the other side of its paragraph still holds has not
    // left the paragraph: that content is divided into other runs there.
    // Global matching must not steal it for a repeated phrase, or a tab, in a
    // neighbor before the serializer refines the local run gap (#1414).
    // Whole-paragraph relocations have no paired paragraph owner.
    if (paragraphOwner && holdsOnlySelfContained(node.node) &&
        contentOf(paragraphOwner[node.tag === 'original' ? 'revised' : 'original'])
          .includes(contentString([node.node]))) return;
    if (candidates.some((candidate) => candidate.node.node.contains(node.node))) return;
    candidates.push({
      node,
      order,
      paragraphOwner,
    });
  });
  return candidates;
}

function collectMoveCandidates(tree: TaggedNode): {
  originals: TaggedMoveCandidate<OriginalNode>[];
  revised: TaggedMoveCandidate<RevisedNode>[];
} {
  const originals: OriginalNode[] = [];
  const revised: RevisedNode[] = [];
  collectSideOnly(tree, originals, revised);
  const owners = new Map<TaggedNode, BothNode>();
  const indexOwners = (node: TaggedNode, owner?: BothNode): void => {
    const nextOwner = node.tag === 'both' && node.original.localName === 'p' ? node : owner;
    if (node.tag !== 'both' && nextOwner) owners.set(node, nextOwner);
    node.children.forEach((child) => indexOwners(child, nextOwner));
  };
  indexOwners(tree);
  return {
    originals: moveCandidates(originals, owners),
    revised: moveCandidates(revised, owners),
  };
}

/** A moved element's signature, and the bookmark names it defines. */
interface MoveContent {
  signature: string;
  bookmarkNames: string[];
}

/**
 * What decides whether two places hold the same content. The ids Word writes
 * on save and the ids of bookmarks do not. Bookmark names are kept apart: the
 * comparison renames an original-side bookmark that would appear twice in the
 * redline, and Word keeps the source's own bookmarks when it undoes a move. A
 * link's target does count, renamed or not, because Word puts the
 * destination's link back at the source.
 *
 * The parts are joined flat, each element with its number of children.
 * Quoting them inside one another would double every quote at each level and
 * exhaust memory on a drawing or an equation.
 */
function moveContent(element: WmlElement): MoveContent {
  const parts: string[] = [];
  const bookmarkNames: string[] = [];
  const read = (current: WmlElement): void => {
    const bookmark = current.namespaceURI === WML_NAMESPACE &&
      (current.localName === 'bookmarkStart' || current.localName === 'bookmarkEnd');
    if (bookmark) bookmarkNames.push(current.getAttributeNS(WML_NAMESPACE, 'name') ?? '');
    const children = contentChildren(current);
    parts.push(elementSignature(current, (attribute) => isWordSaveId(attribute) ||
      (bookmark && attribute.namespaceURI === WML_NAMESPACE && ['id', 'name'].includes(attribute.localName))),
    String(children.length));
    children.forEach(read);
  };
  read(element);
  return { signature: parts.join('\u0001'), bookmarkNames };
}

/** Whether the source's bookmark names are the destination's, or were renamed by the comparison. */
function sameBookmarkNames(source: readonly string[], destination: readonly string[]): boolean {
  return source.every((name, index) => name === destination[index] || name.startsWith(GENERATED_NAME_PREFIX));
}

/**
 * Pair side-only content that the other side holds unchanged elsewhere.
 *
 * Only identical content and formatting is a move. Word undoes a move by
 * putting the destination's content back at the source, so an edited or
 * reformatted move would keep the revised wording or formatting after Reject
 * All (#2019). That content is tracked as a deletion and an insertion.
 */
function classifyMoves(
  tree: TaggedNode,
  allocateRangeId: () => number,
): TaggedMoveRelation[] {
  const { originals: originalCandidates, revised: revisedCandidates } =
    collectMoveCandidates(tree);
  const revisedBySignature = new Map<string, Array<TaggedMoveCandidate<RevisedNode> & { bookmarkNames: string[] }>>();
  for (const candidate of revisedCandidates) {
    const { signature, bookmarkNames } = moveContent(candidate.node.node);
    const bucket = revisedBySignature.get(signature) ?? [];
    bucket.push({ ...candidate, bookmarkNames });
    revisedBySignature.set(signature, bucket);
  }
  const relations: TaggedMoveRelation[] = [];
  for (const source of originalCandidates) {
    const { signature, bookmarkNames } = moveContent(source.node.node);
    const bucket = revisedBySignature.get(signature);
    const destinationIndex = bucket?.findIndex((candidate) =>
      (!source.paragraphOwner || candidate.paragraphOwner !== source.paragraphOwner) &&
      sameBookmarkNames(bookmarkNames, candidate.bookmarkNames));
    const destination = destinationIndex === undefined || destinationIndex < 0
      ? undefined
      : bucket?.splice(destinationIndex, 1)[0];
    if (!destination) continue;
    relations.push({
      source: source.node,
      destination: destination.node,
      name: `taggedMove${relations.length + 1}`,
      sourceRangeId: allocateRangeId(),
      destinationRangeId: allocateRangeId(),
    });
  }
  return relations;
}

export interface ConstructedTaggedTree {
  tree: TaggedNode;
  moves: TaggedMoveRelation[];
}

/** Construct a complete, projection-isomorphic tagged tree directly from both DOM roots. */
export function constructTaggedTree(
  original: WmlElement,
  revised: WmlElement,
  options: TaggedTreeConstructionOptions = {},
): ConstructedTaggedTree {
  if ((original.namespaceURI ?? '') !== (revised.namespaceURI ?? '') ||
      (original.localName ?? original.tagName) !== (revised.localName ?? revised.tagName)) {
    throw new Error('tagged-tree roots must have the same element identity and story role');
  }
  rowProfiles = new WeakMap();
  const settings: ResolvedTaggedTreeConstructionOptions = {
    detectFormatChanges: options.detectFormatChanges ?? true,
    detectMoves: options.detectMoves ?? true,
    revisionAttributionRanges: options.revisionAttributionRanges ?? [],
    onBodyAlignmentKeys: options.onBodyAlignmentKeys,
    preferSectionBreaks: options.preferSectionBreaks,
  };
  const numberingEnabled = options.numberingEnabled ?? true;
  const originalNumberingIdentities = computeNumberingIdentities(
    original,
    { numberingXml: options.originalNumberingXml, stylesXml: options.originalStylesXml },
    { enabled: numberingEnabled },
  );
  const revisedNumberingIdentities = computeNumberingIdentities(
    revised,
    { numberingXml: options.revisedNumberingXml, stylesXml: options.revisedStylesXml },
    { enabled: numberingEnabled },
  );
  const tree = constructBoth(
    original,
    revised,
    settings,
    originalNumberingIdentities,
    revisedNumberingIdentities,
  );
  const violations = verifyTaggedTree(original, revised, tree);
  if (violations.length > 0) throw new Error(`constructed tagged tree violates P1-P5: ${violations[0]!.detail}`);
  carryOperationProvenance(tree, original, revised, settings.revisionAttributionRanges);
  // Move range ids come from docx-core's state, which skips every input `w:id`.
  let revisionIds = options.revisionIds;
  if (!revisionIds) {
    revisionIds = createRevisionIdState();
    reserveRevisionIds(revisionIds, original, revised);
  }
  const ids = revisionIds;
  const moves = settings.detectMoves
    ? classifyMoves(tree, () => allocateRevisionId(ids))
    : [];
  const moveViolations = verifyMoveRelations(moves, tree);
  if (moveViolations.length > 0) throw new Error(`constructed move relation is invalid: ${moveViolations[0]!.detail}`);
  return { tree, moves };
}

/** Equal-content side-only pairs are valid only when explicitly bound as moves. */
export function verifyGlobalEqualContentInvariant(
  tree: TaggedNode,
  moves: readonly TaggedMoveRelation[],
): string[] {
  const { originals, revised } = collectMoveCandidates(tree);
  const bound = new Set(moves.flatMap((move) => [move.source, move.destination]));
  const revisedBySignature = new Map<string, Array<TaggedMoveCandidate<RevisedNode>>>();
  for (const candidate of revised) {
    const signature = contentSignature(candidate.node.node);
    revisedBySignature.set(signature, [...(revisedBySignature.get(signature) ?? []), candidate]);
  }
  return originals.flatMap((candidate) => {
    const peers = revisedBySignature.get(contentSignature(candidate.node.node));
    const peerIndex = peers?.findIndex((peer) =>
      !candidate.paragraphOwner || peer.paragraphOwner !== candidate.paragraphOwner);
    if (peerIndex === undefined || peerIndex < 0) return [];
    const peer = peers!.splice(peerIndex, 1)[0]!;
    return !bound.has(candidate.node) || !bound.has(peer.node)
      ? [`equal-content original/revised pair is not classified as a move: ${candidate.node.node.tagName}`]
      : [];
  });
}

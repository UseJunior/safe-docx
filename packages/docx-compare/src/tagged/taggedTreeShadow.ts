import { createHash } from '@usejunior/docx-core';
import {
  createRevisionIdState,
  REVISION_WRAPPER_ELEMENT_NAME_SET,
  reserveRevisionIds,
} from '@usejunior/docx-core/revisions';
import { XMLSerializer } from '@xmldom/xmldom';
import {
  childElements,
  parseXml,
} from '@usejunior/docx-core';
import { tokenizeComparisonText } from '../textAlignment.js';
import { compareSourceProjectedFormattingFidelity } from './formattingFidelity.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import { extractRoundTripComparisonText } from '../fieldComparisonSemantics.js';
import { constructTaggedTree, verifyGlobalEqualContentInvariant } from './taggedTreeConstruction.js';
import {
  createPreservePlan,
  serializeTaggedTreeWithMarkers,
  verifySerializedMoveRanges,
} from './taggedTreeSerializer.js';
import { isParagraphMoveMarker } from './revisionMarkup.js';
import type {
  CompareStats,
  RevisionAttributionRange,
  RevisionGroupingPolicy,
  UnrepresentedChange,
} from '../compare-types.js';
import { paragraphJoinParts, representative, type TaggedMoveRelation, type TaggedNode } from './taggedTree.js';
import { guardBodyTableTopology } from './tableTopologyGuard.js';
import { leaveOutRowlessTables, replaceSkeletonChangedRows } from './tableTopologyNormalization.js';
import { collectContentControlPropertyChanges } from './unrepresentedChanges.js';
import { appendAll } from '@usejunior/docx-core';
import { weightedLcsPairs } from '../weightedAlignment.js';
import { anchorLcsPairs, internKeys } from './anchorAlignment.js';
import { declarePrefixListBindings } from './compatibilityAttributes.js';
import { recordDegradation } from '../degradations.js';
import { contentChildren, isContentlessRun, isWordSaveMarker } from './wordSaveMarkers.js';

export type TaggedTreeDivergenceClass = 'projection-inequivalent' | 'projection-equivalent';

export interface TaggedTreeShadowReport {
  fixtureIdentity: string;
  classification: TaggedTreeDivergenceClass;
  divergingProjections: Array<'accept' | 'reject' | 'formatting'>;
  fidelityScore: number;
  legacyOutputUnchanged: true;
  diagnostics: string[];
}

export interface TaggedTreeShadowInput {
  originalXml: string;
  revisedXml: string;
  legacyXml: string;
  author: string;
  /** The revision date; `null` writes revisions without `w:date`. */
  date: Date | null;
  fixtureIdentity?: string;
  detectFormatChanges?: boolean;
  detectMoves?: boolean;
  moveSimilarityThreshold?: number;
  moveMinimumWordCount?: number;
  caseInsensitiveMove?: boolean;
  numberingEnabled?: boolean;
  originalNumberingXml?: string;
  revisedNumberingXml?: string;
  originalStylesXml?: string;
  revisedStylesXml?: string;
  /** @internal Operation ranges whose emitted revisions require exact attribution. */
  revisionAttributionRanges?: readonly RevisionAttributionRange[];
  /** @internal Markdoc readability policy for simple replacement gaps. */
  revisionGrouping?: RevisionGroupingPolicy;
  /** @internal Keep private markers through downstream publication transforms. */
  retainStatisticsMarkers?: boolean;
  /** @internal See `TaggedTreeConstructionOptions.onBodyAlignmentKeys`. */
  onBodyAlignmentKeys?: (original: readonly string[], revised: readonly string[]) => void;
  /** @internal First package-wide ID available to generated comparison revisions. */
  minimumRevisionId?: number;
  /** @internal Main-body table-topology guard; nested stories try it first (#1393). */
  guardTableTopology?: boolean;
}

const WORDPROCESSINGML_NAMESPACE = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/**
 * Empty revision elements are semantic markers when they occur in the
 * property containers for a paragraph mark or table row. They are not empty
 * content wrappers and must survive tagged-tree publication.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
 * @see https://github.com/UseJunior/safe-docx/issues/941
 */
function isEmptyRevisionMarker(wrapper: Element): boolean {
  if (wrapper.namespaceURI !== WORDPROCESSINGML_NAMESPACE) return false;
  if (['moveFrom', 'moveTo'].includes(wrapper.localName)) return isParagraphMoveMarker(wrapper);
  if (!REVISION_WRAPPER_ELEMENT_NAME_SET.has(wrapper.localName)) return false;
  const parent = wrapper.parentNode as Element | null;
  return parent?.namespaceURI === WORDPROCESSINGML_NAMESPACE
    && (parent.localName === 'rPr' ||
      (parent.localName === 'trPr' && ['ins', 'del'].includes(wrapper.localName)));
}

export interface TaggedTreePublication {
  xml: string;
  stats: CompareStats;
  /**
   * The statistics taken from the tagged tree and the move relations, before
   * the published story adds its own. A caller that re-reads statistics from
   * a story it finalized with the markers retained passes these, not
   * `stats`, so story-derived counts are not added twice.
   */
  treeStats: Parameters<typeof consumeTaggedPublicationStatistics>[1];
  /**
   * The attribute name this story's comparison-revision markers use (#1953).
   * A caller that keeps the markers (`retainStatisticsMarkers`) passes it to
   * `consumeTaggedPublicationStatistics`.
   */
  comparisonRevisionAttribute: string;
  /**
   * The attribute name this story's refined format-change fragments use
   * (#1953), passed with `comparisonRevisionAttribute` to
   * `consumeTaggedPublicationStatistics`.
   */
  formatFragmentAttribute: string;
  /**
   * The attribute name this story's operation marks use (#1953), passed to
   * `resolveTaggedRevisionAttributions` when attribution ranges were given.
   */
  operationProvenanceAttribute: string;
  serializedRangeStats: {
    insertedRanges: number;
    deletedRanges: number;
    moveFromRanges: number;
    moveToRanges: number;
  };
  moves: ReturnType<typeof constructTaggedTree>['moves'];
  /** Differences the story carries without revision markup (content-control properties, #1095). */
  unrepresentedChanges: UnrepresentedChange[];
}

const COMPARISON_LEAF_NAMES = new Set([
  't', 'br', 'cr', 'tab', 'sym', 'softHyphen', 'noBreakHyphen', 'fldChar',
  'instrText', 'delText', 'delInstrText', 'dayShort', 'dayLong', 'monthShort',
  'monthLong', 'yearShort', 'yearLong', 'annotationRef', 'footnoteRef',
  'endnoteRef', 'footnoteReference', 'endnoteReference', 'commentReference',
  'separator', 'continuationSeparator', 'pgNum', 'drawing', 'pict', 'object',
  'AlternateContent',
]);

/**
 * Paragraph alignment keys. `whitespaceToken[i]` is the ordinal of the
 * whitespace token a per-character whitespace key came from, or -1;
 * `isolated[i]` marks keys inside an isolated (moved) subtree.
 */
interface ParagraphAtomStream {
  keys: string[];
  whitespaceToken: number[];
  isolated: boolean[];
}

/**
 * Adjacent `w:t` leaves are tokenized as one text stream within a paragraph,
 * and adjacent `w:instrText` leaves are one field instruction, so the keys do
 * not depend on how identical content is split into runs (#1142, #1979). Any
 * other leaf, every paragraph boundary, and the start and end of
 * every `isolated` subtree end the stream, so an isolated subtree (moved
 * content) is weighed exactly as it is on its own. With a `stream` target,
 * each whitespace token is emitted as one key per character.
 */
function comparisonAtomKeys(
  element: Element,
  isolated: ReadonlySet<Element> = new Set(),
  stream?: ParagraphAtomStream,
): string[] {
  const keys = stream?.keys ?? [];
  let text = '';
  let instruction = '';
  let whitespaceTokens = 0;
  let isolatedDepth = 0;
  const push = (key: string, whitespaceToken = -1): void => {
    keys.push(key);
    stream?.whitespaceToken.push(whitespaceToken);
    stream?.isolated.push(isolatedDepth > 0);
  };
  const flushText = (): void => {
    for (const token of tokenizeComparisonText(text)) {
      if (stream && /^\s+$/u.test(token)) {
        const ordinal = whitespaceTokens++;
        for (const character of token) push(`t\0${character}`, ordinal);
      } else {
        push(`t\0${token}`);
      }
    }
    if (instruction) push(`instrText\0${instruction}`);
    text = '';
    instruction = '';
  };
  const visit = (current: Element): void => {
    if (isolated.has(current)) {
      flushText();
      isolatedDepth++;
      visitContent(current);
      flushText();
      isolatedDepth--;
      return;
    }
    visitContent(current);
  };
  const visitContent = (current: Element): void => {
    if (COMPARISON_LEAF_NAMES.has(current.localName)) {
      if (current.localName === 't') {
        if (instruction) flushText();
        text += current.textContent ?? '';
        return;
      }
      if (current.localName === 'instrText') {
        if (text) flushText();
        instruction += current.textContent ?? '';
        return;
      }
      flushText();
      const localName = current.localName === 'delText' ? 't' : current.localName;
      push(`${localName}\0${current.textContent ?? ''}`);
      return;
    }
    const children = childElements(current);
    if (current.localName !== 'p') {
      children.forEach(visit);
      return;
    }
    flushText();
    if (contentChildren(current).every((child) => child.localName === 'pPr' || isContentlessRun(child))) push('__emptyParagraph__\0');
    else children.forEach(visit);
    flushText();
  };
  visit(element);
  flushText();
  return keys;
}

/**
 * Derive the versioned `tagged-token-v1` word/control weighting without
 * consulting the deleted flattened-atom engine. Each maximal tagged change
 * subtree is tokenized independently under the tagged metric contract.
 */
function taggedAtomWeight(node: TaggedNode, side: 'original' | 'revised'): number {
  const element = representative(node, side);
  if (!element) return 0;
  return comparisonAtomKeys(element).length;
}

function paragraphAtomStream(
  node: TaggedNode,
  side: 'original' | 'revised',
  isolated: ReadonlySet<Element>,
): ParagraphAtomStream {
  const stream: ParagraphAtomStream = { keys: [], whitespaceToken: [], isolated: [] };
  const element = representative(node, side);
  if (element) comparisonAtomKeys(element, isolated, stream);
  return stream;
}

/**
 * Count the unaligned atoms of a paragraph's two sides.
 *
 * Concatenating adjacent text merges the spaces on either side of removed
 * content (`a ` + `b` + ` c` without `b` reads `a  c`), so whitespace is
 * aligned one character at a time; the unaligned characters of one
 * whitespace token weigh one atom together, as the token does elsewhere in
 * the metric. Any word or control match outweighs every whitespace match, so
 * whitespace never displaces an unchanged word. A match involving moved
 * (isolated) content weighs half an unmoved one, so moved keys stay
 * unaligned, and are later subtracted at their standalone weight, whenever
 * unmoved content can take the same match.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1142
 */
function unalignedParagraphAtoms(
  before: ParagraphAtomStream,
  after: ParagraphAtomStream,
): { deleted: number; inserted: number } {
  const n = before.keys.length;
  const m = after.keys.length;
  // Identical streams with nothing moved: every weight is positive and at
  // its largest, so matching each atom to itself is the only optimum and
  // nothing is unaligned (plan Step 4.4). Moved content changes weights,
  // so it always takes the table.
  if (n === m && before.keys.every((key, index) => key === after.keys[index])
    && !before.isolated.includes(true) && !after.isolated.includes(true)) {
    return { deleted: 0, inserted: 0 };
  }
  const whitespaceKeys = [...before.whitespaceToken, ...after.whitespaceToken]
    .filter((token) => token >= 0).length;
  const weight = (i: number, j: number): number =>
    (before.whitespaceToken[i]! >= 0 ? 1 : 2 * whitespaceKeys + 1)
    * (before.isolated[i] || after.isolated[j] ? 1 : 2);
  const matchedBefore = new Uint8Array(n);
  const matchedAfter = new Uint8Array(m);
  let pairs = weightedLcsPairs(n, m,
    (i, j) => before.keys[i] === after.keys[j] ? weight(i, j) : 0,
    'dp.shadowTokenScore');
  if (!pairs) {
    // Past the cap the statistics count an unweighted alignment of the keys.
    recordDegradation('statisticsAlignmentCapped');
    const keys = internKeys(before.keys, after.keys);
    pairs = anchorLcsPairs(keys.original, keys.revised);
  }
  for (const [i, j] of pairs) {
    matchedBefore[i] = 1;
    matchedAfter[j] = 1;
  }
  const deleted: number[] = [];
  const inserted: number[] = [];
  for (let i = 0; i < n; i++) if (!matchedBefore[i]) deleted.push(i);
  for (let j = 0; j < m; j++) if (!matchedAfter[j]) inserted.push(j);
  const count = (stream: ParagraphAtomStream, indices: readonly number[]): number =>
    new Set(indices.map((index) => {
      const token = stream.whitespaceToken[index]!;
      return token < 0 ? `key:${index}` : `whitespace:${token}`;
    })).size;
  return { deleted: count(before, deleted), inserted: count(after, inserted) };
}

function deriveTaggedTreeStats(tree: TaggedNode, movedNodes: ReadonlySet<TaggedNode>): Pick<
  CompareStats,
  'insertedAtoms' | 'deletedAtoms' | 'formatChanges' | 'formatChangeAtoms'
> {
  let insertedAtoms = 0;
  let deletedAtoms = 0;
  let formatChanges = 0;
  let formatChangeAtoms = 0;

  const atomCounts = (node: TaggedNode, insideMove = false): void => {
    const moved = insideMove || movedNodes.has(node);
    if (node.tag !== 'both' && node.paragraphJoin) {
      // A split or merge counts its parts as aligned paragraphs plus one atom
      // per inserted (split) or deleted (merge) paragraph mark (#873).
      const parts = paragraphJoinParts(node);
      parts.forEach((part) => atomCounts(part, moved));
      if (parts.length > 1) {
        if (node.paragraphJoin.kind === 'split') insertedAtoms += parts.length - 1;
        else deletedAtoms += parts.length - 1;
      }
      return;
    }
    const localName = representative(node, node.tag === 'revised' ? 'revised' : 'original')?.localName;
    if (localName === 'p') {
      if (moved) return;
      if (node.tag === 'original') {
        deletedAtoms += taggedAtomWeight(node, 'original');
      } else if (node.tag === 'revised') {
        insertedAtoms += taggedAtomWeight(node, 'revised');
      } else {
        // Moved content keeps its own token boundaries in the paragraph
        // streams, so subtracting its standalone weight removes exactly the
        // atoms it contributed.
        const movedElements = { original: new Set<Element>(), revised: new Set<Element>() };
        const collectMoves = (descendant: TaggedNode): void => {
          if (movedNodes.has(descendant)) {
            if (descendant.tag === 'original' || descendant.tag === 'revised') {
              movedElements[descendant.tag].add(descendant.node);
            }
            return;
          }
          descendant.children.forEach(collectMoves);
        };
        node.children.forEach(collectMoves);
        const unaligned = unalignedParagraphAtoms(
          paragraphAtomStream(node, 'original', movedElements.original),
          paragraphAtomStream(node, 'revised', movedElements.revised),
        );
        let paragraphDeleted = unaligned.deleted;
        let paragraphInserted = unaligned.inserted;
        const subtractMoves = (descendant: TaggedNode): void => {
          if (movedNodes.has(descendant)) {
            if (descendant.tag === 'original') {
              paragraphDeleted = Math.max(0, paragraphDeleted - taggedAtomWeight(descendant, 'original'));
            } else if (descendant.tag === 'revised') {
              paragraphInserted = Math.max(0, paragraphInserted - taggedAtomWeight(descendant, 'revised'));
            }
            return;
          }
          descendant.children.forEach(subtractMoves);
        };
        node.children.forEach(subtractMoves);
        deletedAtoms += paragraphDeleted;
        insertedAtoms += paragraphInserted;
      }
      return;
    }
    if (!moved && node.tag !== 'both' && node.children.length === 0) {
      const element = representative(node, node.tag === 'original' ? 'original' : 'revised');
      if (element && element.getElementsByTagNameNS(WORDPROCESSINGML_NAMESPACE, 'p').length > 0) {
        if (node.tag === 'original') deletedAtoms += taggedAtomWeight(node, 'original');
        else insertedAtoms += taggedAtomWeight(node, 'revised');
        return;
      }
    }
    node.children.forEach((child) => atomCounts(child, moved));
  };
  atomCounts(tree);

  const visit = (node: TaggedNode): void => {
    if (node.tag === 'both' && node.propertyDelta) {
      formatChanges++;
      formatChangeAtoms += node.propertyDelta.scope === 'run'
        ? Math.max(1, taggedAtomWeight(node, 'revised'))
        : 1;
    }
    if (node.tag === 'both' && node.gridDelta) {
      formatChanges++;
      formatChangeAtoms++;
    }
    if (node.tag === 'both' && node.rowExceptionsDelta) {
      formatChanges++;
      formatChangeAtoms++;
    }
    node.children.forEach(visit);
    paragraphJoinParts(node).forEach(visit);
  };
  visit(tree);
  return { insertedAtoms, deletedAtoms, formatChanges, formatChangeAtoms };
}

/** Parents whose `w:ins`/`w:del` mark a paragraph mark, a table row or a cell, not content. */
const NON_CONTENT_MARKER_PARENTS = new Set(['rPr', 'trPr', 'tcPr']);

function nearestParagraph(node: Node | null): Element | undefined {
  for (let current = node; current; current = current.parentNode) {
    if (current.nodeType === 1 && (current as Element).namespaceURI === WORDPROCESSINGML_NAMESPACE
      && (current as Element).localName === 'p') return current as Element;
  }
  return undefined;
}

const INSERTED = 1;
const DELETED = 2;
const UNCHANGED = 4;

/**
 * Paragraphs present in both documents whose published content gained or
 * lost text (#1149). A paragraph counts when it holds comparison-inserted or
 * comparison-deleted content together with either the other kind or some
 * content the comparison left unchanged; a paragraph whose content is all
 * inserted or all deleted is a whole-paragraph insertion or deletion. A
 * split or merge records the paragraph mark and the joining whitespace and
 * is not a modification (#873): a paragraph whose own mark the comparison
 * revised counts only when its edited content includes non-whitespace text
 * (a move can re-author the mark of a paragraph that was also edited).
 *
 * Counted on the published story: the tagged tree also credited a paragraph
 * whose runs were only re-segmented, because run-gap refinement collapses
 * those to common text after construction. Moved content is neither an edit
 * nor unchanged content here. A nested paragraph (a text box) counts for
 * itself, not its host. Must run before `consumeSerializedRangeStats` strips
 * the markers.
 */
function countModifiedParagraphs(document: Document, comparisonRevisionAttribute: string): number {
  const state = new Map<Element, number>();
  const markRevised = new Set<Element>();
  const editedText = new Set<Element>();
  for (const marker of Array.from(document.getElementsByTagNameNS(WORDPROCESSINGML_NAMESPACE, '*'))) {
    if ((marker.localName !== 'ins' && marker.localName !== 'del') || !marker.hasAttribute(comparisonRevisionAttribute)) continue;
    const parent = marker.parentNode as Element | null;
    if (parent?.localName !== 'rPr' || (parent.parentNode as Element | null)?.localName !== 'pPr') continue;
    const paragraph = nearestParagraph(parent);
    if (paragraph) markRevised.add(paragraph);
  }
  for (const run of Array.from(document.getElementsByTagNameNS(WORDPROCESSINGML_NAMESPACE, 'r'))) {
    if (isContentlessRun(run)) continue;
    const paragraph = nearestParagraph(run.parentNode);
    if (!paragraph) continue;
    let flag = UNCHANGED;
    for (let current = run.parentNode as Element | null; current && current !== paragraph; current = current.parentNode as Element | null) {
      const classification = current.getAttribute?.(comparisonRevisionAttribute);
      if (!classification) continue;
      const parent = current.parentNode as Element | null;
      if (parent && NON_CONTENT_MARKER_PARENTS.has(parent.localName)) continue;
      flag = classification !== '1' || current.localName.startsWith('move')
        ? 0
        : current.localName === 'ins' ? INSERTED : current.localName === 'del' ? DELETED : 0;
      break;
    }
    if (!flag) continue;
    state.set(paragraph, (state.get(paragraph) ?? 0) | flag);
    if (flag !== UNCHANGED && /\S/u.test(run.textContent ?? '')) editedText.add(paragraph);
  }
  let modified = 0;
  for (const [paragraph, value] of state) {
    const edited = value & (INSERTED | DELETED);
    if (edited === 0 || (edited === value && edited !== (INSERTED | DELETED))) continue;
    if (markRevised.has(paragraph) && !editedText.has(paragraph)) continue;
    modified++;
  }
  return modified;
}

/**
 * Format changes on text that word refinement kept as common (#937): a run
 * whose text and direct formatting both changed is refined into deleted,
 * inserted and retained fragments, and the retained ones carry this
 * comparison's `w:rPrChange`. The tagged tree has no property delta for
 * them, so they are counted here, one change per run of adjacent marked
 * fragments (however many runs the refinement split it into) and one atom
 * per `tagged-token-v1` unit, as for a run property delta. Strips the
 * private marker.
 */
function consumeRefinedFormatChanges(
  document: Document,
  formatFragmentAttribute: string,
): { changes: number; atoms: number } {
  let changes = 0;
  let atoms = 0;
  const marked = Array.from(document.getElementsByTagNameNS(WORDPROCESSINGML_NAMESPACE, 'r'))
    .filter((run) => run.hasAttribute(formatFragmentAttribute));
  const members = new Set<Element>(marked);
  for (const run of marked) {
    let previous = run.previousSibling;
    while (previous && (previous.nodeType !== 1 || isWordSaveMarker(previous))) previous = previous.previousSibling;
    if (!previous || !members.has(previous as Element)) changes++;
    atoms += comparisonAtomKeys(run).length;
  }
  for (const run of marked) run.removeAttribute(formatFragmentAttribute);
  return { changes, atoms: Math.max(atoms, changes) };
}

const ZERO_WIDTH_RANGE_MARKERS = new Set([
  'bookmarkStart', 'bookmarkEnd', 'commentRangeStart', 'commentRangeEnd', 'permStart', 'permEnd',
]);

/**
 * A wrapper that holds only zero-width range markers (a bookmark or comment
 * boundary inside an edited span), Word's save markers and runs without
 * content: it shows nothing and is not a human-facing range (#1023). An empty
 * paragraph-mark revision is not one.
 */
function holdsOnlyRangeMarkers(element: Element): boolean {
  const children = Array.from(element.childNodes);
  return children.length > 0 && children.every((child) =>
    child.nodeType === 1 && (child as Element).namespaceURI === WORDPROCESSINGML_NAMESPACE
    && (ZERO_WIDTH_RANGE_MARKERS.has((child as Element).localName)
      || isWordSaveMarker(child) || isContentlessRun(child as Element)));
}

function consumeSerializedRangeStats(
  document: Document,
  comparisonRevisionAttribute: string,
): TaggedTreePublication['serializedRangeStats'] {
  const stats = { insertedRanges: 0, deletedRanges: 0, moveFromRanges: 0, moveToRanges: 0 };
  for (const element of [document.documentElement, ...Array.from(document.getElementsByTagName('*'))]) {
    if (!element.hasAttribute(comparisonRevisionAttribute)) continue;
    const classification = element.getAttribute(comparisonRevisionAttribute);
    element.removeAttribute(comparisonRevisionAttribute);
    if (classification === '1' && holdsOnlyRangeMarkers(element)) continue;
    if (classification === 'moveFrom') stats.moveFromRanges++;
    else if (classification === 'moveTo') stats.moveToRanges++;
    else if (element.localName === 'ins') stats.insertedRanges++;
    else if (element.localName === 'del') stats.deletedRanges++;
    else if (element.localName === 'moveFrom') stats.moveFromRanges++;
    else if (element.localName === 'moveTo') stats.moveToRanges++;
  }
  return stats;
}

/**
 * Count detected moves from the serialized story. Each relation pairs one
 * source with one destination, so a move counts once here and never as an
 * insertion or deletion (#940). A relation counts only when both of its named
 * range starts (matched by allocated id and name) were emitted: content
 * that no revision may hold, such as a content control's properties, can pair
 * as a move and still be written live, with no move range.
 */
function deriveMoveStats(
  document: Document,
  moves: readonly TaggedMoveRelation[],
): Pick<CompareStats, 'moves' | 'movedParagraphs'> {
  // Key each range start by id and name: a preserved input move may reuse a
  // generated name such as `taggedMove1`, but not also its allocated id.
  const emittedStarts = (localName: string): Set<string> => new Set(
    Array.from(document.getElementsByTagNameNS(WORDPROCESSINGML_NAMESPACE, localName))
      .map((marker) => `${marker.getAttributeNS(WORDPROCESSINGML_NAMESPACE, 'id') ?? ''}\u0000${
        marker.getAttributeNS(WORDPROCESSINGML_NAMESPACE, 'name') ?? ''}`),
  );
  const sources = emittedStarts('moveFromRangeStart');
  const destinations = emittedStarts('moveToRangeStart');
  const emitted = moves.filter((move) =>
    sources.has(`${move.sourceRangeId}\u0000${move.name}`) &&
    destinations.has(`${move.destinationRangeId}\u0000${move.name}`));
  return {
    moves: emitted.length,
    movedParagraphs: emitted.filter((move) => move.source.node.localName === 'p').length,
  };
}

export function consumeTaggedPublicationStatistics(
  xml: string,
  treeStats: Pick<
    CompareStats,
    | 'insertedAtoms'
    | 'deletedAtoms'
    | 'formatChanges'
    | 'formatChangeAtoms'
    | 'moves'
    | 'movedParagraphs'
  >,
  comparisonRevisionAttribute: string,
  formatFragmentAttribute: string,
): { xml: string; stats: CompareStats; serializedRangeStats: TaggedTreePublication['serializedRangeStats'] } {
  const document = parseXml(xml);
  let insertedTableRows = 0;
  let deletedTableRows = 0;
  for (const row of Array.from(document.getElementsByTagNameNS(WORDPROCESSINGML_NAMESPACE, 'tr'))) {
    const properties = childElements(row).find((child) =>
      child.namespaceURI === WORDPROCESSINGML_NAMESPACE && child.localName === 'trPr');
    if (!properties) continue;
    for (const marker of childElements(properties)) {
      if (!marker.hasAttribute(comparisonRevisionAttribute)) continue;
      if (marker.namespaceURI !== WORDPROCESSINGML_NAMESPACE) continue;
      if (marker.localName === 'ins') insertedTableRows++;
      else if (marker.localName === 'del') deletedTableRows++;
    }
  }
  const modifiedParagraphs = countModifiedParagraphs(document, comparisonRevisionAttribute);
  const refinedFormat = consumeRefinedFormatChanges(document, formatFragmentAttribute);
  const serializedRangeStats = consumeSerializedRangeStats(document, comparisonRevisionAttribute);
  const stats: CompareStats = {
    atomMetricVersion: 'tagged-token-v1',
    insertions: serializedRangeStats.insertedRanges,
    deletions: serializedRangeStats.deletedRanges,
    modifications: modifiedParagraphs,
    insertedRanges: serializedRangeStats.insertedRanges,
    deletedRanges: serializedRangeStats.deletedRanges,
    insertedAtoms: treeStats.insertedAtoms,
    deletedAtoms: treeStats.deletedAtoms,
    modifiedParagraphs,
    formatChanges: treeStats.formatChanges + refinedFormat.changes,
    formatChangeAtoms: treeStats.formatChangeAtoms + refinedFormat.atoms,
    insertedTableRows,
    deletedTableRows,
    moves: treeStats.moves,
    movedParagraphs: treeStats.movedParagraphs,
    moveFromRanges: serializedRangeStats.moveFromRanges,
    moveToRanges: serializedRangeStats.moveToRanges,
    // Definition records are written once per package, after the stories.
    styleDefinitionChanges: 0,
    numberingLevelChanges: 0,
  };
  return { xml: new XMLSerializer().serializeToString(document), stats, serializedRangeStats };
}

/** Build the canonical story and its statistics from one tagged construction. */
export function buildTaggedTreePublication(
  input: Omit<TaggedTreeShadowInput, 'legacyXml'>,
): TaggedTreePublication {
  const original = parseXml(input.originalXml).documentElement;
  const revised = parseXml(input.revisedXml).documentElement;
  declarePrefixListBindings(original, revised);
  // One identifier state for the story, from move ranges through every
  // revision the serializer writes: above every `w:id` in both inputs, and at
  // or above the first identifier the rest of the package leaves free.
  const revisionIds = createRevisionIdState(input.minimumRevisionId);
  reserveRevisionIds(revisionIds, original, revised);
  const constructed = constructTaggedTree(original, revised, {
    detectFormatChanges: input.detectFormatChanges,
    detectMoves: input.detectMoves,
    moveSimilarityThreshold: input.moveSimilarityThreshold,
    moveMinimumWordCount: input.moveMinimumWordCount,
    caseInsensitiveMove: input.caseInsensitiveMove,
    numberingEnabled: input.numberingEnabled,
    originalNumberingXml: input.originalNumberingXml,
    revisedNumberingXml: input.revisedNumberingXml,
    originalStylesXml: input.originalStylesXml,
    revisedStylesXml: input.revisedStylesXml,
    revisionAttributionRanges: input.revisionAttributionRanges,
    revisionIds,
    onBodyAlignmentKeys: input.onBodyAlignmentKeys,
  });
  const leftOutTables: UnrepresentedChange[] = [];
  if (input.guardTableTopology) {
    // The main body always sets it; a header, footer or text-box story sets
    // it first and drops it only when it refuses that story's tables (#1393).
    appendAll(leftOutTables, leaveOutRowlessTables(constructed.tree));
    replaceSkeletonChangedRows(constructed.tree);
    guardBodyTableTopology(constructed.tree);
  }
  const serialized = serializeTaggedTreeWithMarkers(
    constructed.tree,
    createPreservePlan(original, revised, constructed.tree, {
      author: input.author,
      date: input.date,
    }, revisionIds),
    { moves: constructed.moves, retainComparisonRevisionMarkers: true, revisionGrouping: input.revisionGrouping },
  );
  const { comparisonRevisionAttribute, formatFragmentAttribute, operationProvenanceAttribute } = serialized;
  const document = parseXml(serialized.xml);
  for (const wrapper of Array.from(document.getElementsByTagName('*'))) {
    if (!['w:ins', 'w:del', 'w:moveFrom', 'w:moveTo'].includes(wrapper.tagName)) continue;
    if (wrapper.childNodes.length === 0 && !isEmptyRevisionMarker(wrapper)) {
      wrapper.parentNode?.removeChild(wrapper);
    }
  }
  const movedNodes = new Set<TaggedNode>(constructed.moves.flatMap((move) => [move.source, move.destination]));
  const treeStats = {
    ...deriveTaggedTreeStats(constructed.tree, movedNodes),
    ...deriveMoveStats(document, constructed.moves),
  };
  const markedXml = new XMLSerializer().serializeToString(document);
  const consumed = consumeTaggedPublicationStatistics(
    markedXml, treeStats, comparisonRevisionAttribute, formatFragmentAttribute,
  );
  return {
    xml: input.retainStatisticsMarkers ? markedXml : consumed.xml,
    stats: consumed.stats,
    treeStats,
    serializedRangeStats: consumed.serializedRangeStats,
    comparisonRevisionAttribute,
    formatFragmentAttribute,
    operationProvenanceAttribute,
    moves: constructed.moves,
    unrepresentedChanges: [...collectContentControlPropertyChanges(constructed.tree), ...leftOutTables],
  };
}

export function buildTaggedTreeShadowXml(input: Omit<TaggedTreeShadowInput, 'legacyXml'>): string {
  return buildTaggedTreePublication(input).xml;
}

function text(xml: string): string {
  // Use the same field/cache-aware observable as the authoritative safety gate.
  return extractRoundTripComparisonText(xml);
}

function textMismatch(label: string, expected: string, actual: string): string {
  let index = 0;
  while (index < expected.length && index < actual.length && expected[index] === actual[index]) index++;
  return `${label} text differs at ${index} (expected length ${expected.length}, actual length ${actual.length})`;
}

function identity(input: TaggedTreeShadowInput): string {
  return input.fixtureIdentity ?? createHash('sha256')
    .update(input.originalXml)
    .update('\0')
    .update(input.revisedXml)
    .digest('hex')
    .slice(0, 24);
}

/** Evaluate tagged construction offline against a caller-supplied legacy candidate. */
export function runTaggedTreeShadow(input: TaggedTreeShadowInput): TaggedTreeShadowReport {
  const original = parseXml(input.originalXml).documentElement;
  const revised = parseXml(input.revisedXml).documentElement;
  const constructed = constructTaggedTree(original, revised, {
    detectFormatChanges: input.detectFormatChanges,
    detectMoves: input.detectMoves,
    moveSimilarityThreshold: input.moveSimilarityThreshold,
    moveMinimumWordCount: input.moveMinimumWordCount,
    caseInsensitiveMove: input.caseInsensitiveMove,
    numberingEnabled: input.numberingEnabled,
    originalNumberingXml: input.originalNumberingXml,
    revisedNumberingXml: input.revisedNumberingXml,
    originalStylesXml: input.originalStylesXml,
    revisedStylesXml: input.revisedStylesXml,
  });
  const diagnostics = verifyGlobalEqualContentInvariant(constructed.tree, constructed.moves);
  const shadowXml = buildTaggedTreeShadowXml(input);
  appendAll(diagnostics, verifySerializedMoveRanges(shadowXml, constructed.moves));

  const expectedAccept = text(acceptAllChanges(input.revisedXml));
  const expectedReject = text(rejectAllChanges(input.originalXml));
  const shadowAccept = text(acceptAllChanges(shadowXml));
  const shadowReject = text(rejectAllChanges(shadowXml));
  const divergingProjections: TaggedTreeShadowReport['divergingProjections'] = [];
  if (shadowAccept !== expectedAccept) {
    divergingProjections.push('accept');
    diagnostics.push(textMismatch('accept', expectedAccept, shadowAccept));
  }
  if (shadowReject !== expectedReject) {
    divergingProjections.push('reject');
    diagnostics.push(textMismatch('reject', expectedReject, shadowReject));
  }

  const fidelity = compareSourceProjectedFormattingFidelity(input.originalXml, input.revisedXml, shadowXml);
  if (fidelity.score !== 1) {
    divergingProjections.push('formatting');
    for (const [projection, report] of [['accept', fidelity.accept], ['reject', fidelity.reject]] as const) {
      for (const divergence of report.divergences.slice(0, 10)) {
        diagnostics.push(
          `${projection} formatting ${divergence.scope}/${divergence.property}/${divergence.kind} at paragraph ${divergence.paragraphIndex}`,
        );
      }
    }
  }
  return {
    fixtureIdentity: identity(input),
    classification: diagnostics.length > 0 || divergingProjections.length > 0
      ? 'projection-inequivalent'
      : 'projection-equivalent',
    divergingProjections,
    fidelityScore: fidelity.score,
    legacyOutputUnchanged: true,
    diagnostics,
  };
}

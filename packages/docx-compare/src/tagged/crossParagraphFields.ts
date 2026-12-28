import { childElements, type WmlElement } from '@usejunior/docx-core';
import { checkTimeBudget } from '../timeBudget.js';
import type { OriginalNode, RevisedNode, TaggedNode } from './taggedTree.js';

const WML_NAMESPACE = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

type NodeSide = TaggedNode['tag'];

/** A field character, or content between field characters, in document order. */
interface FieldEvent {
  kind: 'begin' | 'end' | 'content';
  side: NodeSide;
  /** Index of the block that holds it. */
  block: number;
  /** Its place among the events. */
  order: number;
  element: WmlElement;
}

interface CrossingField {
  begin: FieldEvent;
  end: FieldEvent;
}

const isWml = (element: WmlElement, localName: string): boolean =>
  element.namespaceURI === WML_NAMESPACE && element.localName === localName;
const elementOf = (node: TaggedNode): WmlElement => node.tag === 'both' ? node.original : node.node;
const isParagraph = (node: TaggedNode): boolean => isWml(elementOf(node), 'p');
const REPLACEABLE_RANGE_MARKS: ReadonlySet<string> =
  new Set(['bookmarkStart', 'bookmarkEnd', 'commentRangeStart', 'commentRangeEnd']);
/**
 * A bookmark or comment mark that stands between paragraphs. The marks of a
 * move that a document already had are not among them: a second copy would
 * give the move a second source.
 */
const isRangeMark = (node: TaggedNode): boolean =>
  elementOf(node).namespaceURI === WML_NAMESPACE && REPLACEABLE_RANGE_MARKS.has(elementOf(node).localName);

function readElement(element: WmlElement, side: NodeSide, block: number, events: FieldEvent[]): void {
  if (isWml(element, 'fldChar')) {
    const type = element.getAttributeNS(WML_NAMESPACE, 'fldCharType');
    if (type === 'begin' || type === 'end') events.push({ kind: type, side, block, order: events.length, element });
    return;
  }
  if (isWml(element, 'pPr') || isWml(element, 'rPr') || isWml(element, 'instrText')) return;
  const children = childElements(element) as WmlElement[];
  if (children.length === 0 && element.parentNode && isWml(element.parentNode as WmlElement, 'r')) {
    events.push({ kind: 'content', side, block, order: events.length, element });
  }
  for (const child of children) readElement(child, side, block, events);
}

function readNode(node: TaggedNode, block: number, events: FieldEvent[]): void {
  if (node.tag === 'both' && node.children.length > 0) {
    for (const child of node.children) readNode(child, block, events);
  } else {
    readElement(elementOf(node), node.tag, block, events);
  }
}

/** The fields of one document that begin in one block and end in a later one. */
function crossingFields(events: readonly FieldEvent[], side: 'original' | 'revised'): CrossingField[] {
  const open: FieldEvent[] = [];
  const crossing: CrossingField[] = [];
  for (const event of events) {
    if (event.side !== 'both' && event.side !== side) continue;
    if (event.kind === 'begin') open.push(event);
    if (event.kind !== 'end') continue;
    const begin = open.pop();
    if (begin && begin.block !== event.block) crossing.push({ begin, end: event });
  }
  return crossing;
}

/** The document that a field, or its unpaired end, belongs to. */
function sideOf({ begin, end }: CrossingField): NodeSide {
  return begin.side === 'both' ? end.side : begin.side;
}

/** Whether a field begins or ends in `element` without its other end. */
export function holdsUnbalancedField(element: WmlElement): boolean {
  let depth = 0;
  for (const field of Array.from(element.getElementsByTagNameNS(WML_NAMESPACE, 'fldChar'))) {
    const type = field.getAttributeNS(WML_NAMESPACE, 'fldCharType');
    if (type === 'begin') depth++;
    else if (type === 'end' && --depth < 0) return true;
  }
  return depth !== 0;
}

function endsSection(paragraph: WmlElement): boolean {
  const properties = childElements(paragraph).find((child) => isWml(child as WmlElement, 'pPr'));
  return properties !== undefined && childElements(properties).some((child) => isWml(child as WmlElement, 'sectPr'));
}

/**
 * The blocks with those from `first` to `last` replaced: every paragraph both
 * documents hold becomes a deleted and an inserted one, and so does a bookmark
 * or comment mark that stands between paragraphs. Undefined when a block
 * cannot be replaced this way: a table or content control that both documents
 * hold, a paragraph that ends a section, or part of a split or merged paragraph.
 */
function replaceBlocks(
  blocks: readonly TaggedNode[],
  first: number,
  last: number,
  insertedFirst: boolean,
): TaggedNode[] | undefined {
  const deleted: OriginalNode[] = [];
  const inserted: RevisedNode[] = [];
  const range = blocks.slice(first, last + 1);
  for (const node of range) {
    if (node.tag === 'both') {
      if (!isRangeMark(node) && (!isParagraph(node) || endsSection(node.original) || endsSection(node.revised))) return undefined;
      deleted.push({ tag: 'original', node: node.original, children: [], opaque: true, inReplacedField: true });
      inserted.push({ tag: 'revised', node: node.revised, children: [], opaque: true, inReplacedField: true });
      continue;
    }
    const { paragraphJoin, ...plain } = node;
    if (paragraphJoin?.members.some((member) => !range.includes(member))) return undefined;
    if (plain.tag === 'original') deleted.push({ ...plain, inReplacedField: true });
    else inserted.push({ ...plain, inReplacedField: true });
  }
  return [
    ...blocks.slice(0, first),
    ...(insertedFirst ? [...inserted, ...deleted] : [...deleted, ...inserted]),
    ...blocks.slice(last + 1),
  ];
}

/**
 * Replace the paragraphs inside a field that only one document has, or that ends elsewhere.
 *
 * A complex field can begin in one paragraph and end in a later one. When Word
 * removes such a field, it removes everything between its first and last
 * character, unmarked text and paragraph marks included. A redline that marks
 * only the field's own characters therefore loses the lines inside it on
 * Accept All (field deleted) or Reject All (field inserted), although each
 * document still has them.
 *
 * So everything between the two characters gets the field's own mark. The
 * paragraphs from the one that begins the field to the one before its end are
 * deleted and inserted whole. The other document's paragraphs come first, so
 * that they stand before the field and not inside it. The paragraph with the
 * end is replaced too when the other document has content before that end.
 *
 * A field that ends in another paragraph than before is replaced whole as well,
 * because the alignment pairs only one of its two characters. A field paired at
 * both is left alone. So is one around a block that {@link replaceBlocks}
 * cannot replace: that redline stays as it was (#2051).
 *
 * Checked in Word for Mac (2026-12-23).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @see #2033
 * @see #2015
 */
export function replaceParagraphsInOneSidedFields(blocks: TaggedNode[]): TaggedNode[] {
  if (!blocks.some((node) => node.tag === 'both' && isParagraph(node)) ||
      !blocks.some((node) => isParagraph(node) && (holdsUnbalancedField(elementOf(node)) ||
        (node.tag === 'both' && holdsUnbalancedField(node.revised))))) return blocks;
  let current = blocks;
  /** Begin characters of the fields paired at one end only before anything was replaced. */
  let halfPairedBefore: Set<WmlElement> | undefined;
  /** Begin characters of the fields that cannot be replaced. */
  const leftAlone = new Set<WmlElement>();
  // A pass replaces the fields that do not overlap, last first, so that the
  // places of the others hold. Replacing a field can move the paragraphs of
  // one that overlaps it, so there may be more passes, but not many.
  for (let passes = 0; passes <= 4 * blocks.length; passes++) {
    checkTimeBudget('alignment');
    const events: FieldEvent[] = [];
    current.forEach((node, index) => readNode(node, index, events));
    const fields = [...crossingFields(events, 'original'), ...crossingFields(events, 'revised')]
      .filter(({ begin, end }) => begin.side !== 'both' || end.side !== 'both')
      .sort((left, right) => right.end.block - left.end.block || right.begin.block - left.begin.block);
    const isHalfPaired = ({ begin, end }: CrossingField): boolean => begin.side !== end.side;
    halfPairedBefore ??= new Set(fields.filter(isHalfPaired).map(({ begin }) => begin.element));
    let next: TaggedNode[] = current;
    /** The first block replaced in this pass. */
    let replacedFrom = current.length;
    let startOver = false;
    for (const field of fields) {
      const { begin, end } = field;
      if (leftAlone.has(begin.element) || end.block >= replacedFrom) continue;
      const side = sideOf(field);
      const overlapping = fields.filter((other) =>
        other !== field && other.begin.block <= end.block && other.end.block >= begin.block);
      const replaceEnd = current[end.block]!.tag === 'both' && (
        isHalfPaired(field) ||
        overlapping.some((other) => sideOf(other) !== side) ||
        events.slice(begin.order, end.order).some((event) => event.block === end.block && event.side !== side));
      if (!replaceEnd && current.slice(begin.block, end.block).every((node) => node.tag === side)) continue;
      const replaced = replaceBlocks(next, begin.block, replaceEnd ? end.block : end.block - 1, side === 'original');
      if (replaced) {
        next = replaced;
        replacedFrom = begin.block;
        continue;
      }
      leftAlone.add(begin.element);
      // A field that was whole, and is now half replaced with another one,
      // must not stay that way: leave both alone.
      if (isHalfPaired(field) && !halfPairedBefore.has(begin.element)) {
        for (const other of overlapping) leftAlone.add(other.begin.element);
        startOver = true;
        break;
      }
    }
    if (startOver) current = blocks;
    else if (next === current) return current;
    else current = next;
  }
  return blocks;
}

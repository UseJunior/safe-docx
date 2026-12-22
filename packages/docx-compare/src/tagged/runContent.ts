/**
 * What a stretch of neighbouring runs holds, read without regard to where one
 * run ends and the next begins.
 *
 * A run is a stretch of content sharing one set of properties. Word, and tools
 * that edit WordprocessingML, divide and join runs freely, so `Alpha`, a tab
 * and `beta` in three runs are the same content as all three in one. Every
 * place that asks whether two runs, or two stretches of runs, hold the same
 * thing asks it here.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
 * @see https://github.com/UseJunior/safe-docx/issues/1142
 * @see https://github.com/UseJunior/safe-docx/issues/1979
 */

import { compareCodeUnits, OOXML, type WmlElement } from '@usejunior/docx-core';
import { tokenizeComparisonText } from '../textAlignment.js';
import { isPrefixListAttribute, resolvedPrefixList } from './compatibilityAttributes.js';
import { contentSignature } from './taggedTree.js';
import { contentChildren, isWordSaveId } from './wordSaveMarkers.js';

const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';
const TEXT_NAMES = new Set(['t', 'delText', 'instrText', 'delInstrText']);

/**
 * Run content that stands on its own: each element shows the same thing
 * whichever run holds it, and can be kept, inserted or deleted alone. Left out
 * are field characters and instructions, which mean something only as a
 * complete field, and comment references, which belong to a comment range.
 */
const SELF_CONTAINED_NAMES = new Set([
  't', 'tab', 'ptab', 'br', 'cr', 'noBreakHyphen', 'softHyphen', 'sym', 'pgNum',
  'dayShort', 'dayLong', 'monthShort', 'monthLong', 'yearShort', 'yearLong',
  'footnoteReference', 'endnoteReference', 'footnoteRef', 'endnoteRef',
  'separator', 'continuationSeparator', 'drawing', 'pict', 'object',
]);
const GRAPHIC_NAMES = new Set(['drawing', 'pict', 'object']);

const isW = (element: Element): boolean => element.namespaceURI === OOXML.W_NS;
const isRun = (element: Element): boolean => isW(element) && element.localName === 'r';

/** A run's own content: neither its properties nor Word's save markers. */
export function runContent(run: WmlElement): WmlElement[] {
  return contentChildren(run).filter((child) => child.localName !== 'rPr');
}

export function runProperties(run: WmlElement): WmlElement | null {
  return contentChildren(run).find((child) => child.localName === 'rPr') ?? null;
}

/** A run's direct formatting. An empty `w:rPr` formats nothing, so it reads as none. */
export function runFormatting(run: WmlElement): string {
  const properties = runProperties(run);
  return properties && (properties.attributes.length > 0 || contentChildren(properties).length > 0)
    ? contentSignature(properties)
    : '';
}

/**
 * Whether everything in this run is self-contained, so its content can be
 * compared piece by piece with content the other document divides differently.
 * A text box is a story of its own, compared as one, so a run holding one is
 * not.
 */
export function holdsOnlySelfContained(element: WmlElement): boolean {
  return isRun(element) && runContent(element).every((child) =>
    isW(child) && SELF_CONTAINED_NAMES.has(child.localName)
    && !(GRAPHIC_NAMES.has(child.localName) && child.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent').length > 0));
}

/**
 * A text element's text in the parts a reader tells apart. Without
 * `xml:space="preserve"`, Word drops XML white space (space, tab, CR, LF) at
 * either end, so that white space is a part of its own that shows nothing; a
 * no-break or other Unicode space is text and shows. Every reader here keeps
 * the two kinds apart, so white space that is not shown never matches, joins
 * or becomes text that is, however the runs are divided.
 */
export function textParts(element: Element): Array<{ text: string; shown: boolean }> {
  const text = element.textContent ?? '';
  if (element.getAttributeNS(XML_NAMESPACE, 'space') === 'preserve') return text === '' ? [] : [{ text, shown: true }];
  const [, before, shown, after] = /^([ \t\r\n]*)([\s\S]*?)([ \t\r\n]*)$/u.exec(text)!;
  return [{ text: before!, shown: false }, { text: shown!, shown: true }, { text: after!, shown: false }]
    .filter((part) => part.text !== '');
}

/** Whether all of a text element's text shows. */
export const showsAllItsText = (element: Element): boolean => textParts(element).every(({ shown }) => shown);

/**
 * Join `next`'s text onto the end of `previous` when both show all their text,
 * marking the joined text `xml:space="preserve"` where it starts or ends with
 * white space. Otherwise join nothing, so white space that does not show
 * never comes to show, and return false.
 */
export function joinShownText(previous: Element, next: Element): boolean {
  if (!showsAllItsText(previous) || !showsAllItsText(next)) return false;
  const value = (previous.textContent ?? '') + (next.textContent ?? '');
  previous.textContent = value;
  if (/^\s|\s$/u.test(value)) previous.setAttributeNS(XML_NAMESPACE, 'xml:space', 'preserve');
  return true;
}

/**
 * Rewrite the runs directly in `parent` to one form for any division: each
 * holds one element, neighbouring text of one kind and one formatting is one
 * element, and a run with nothing in it is gone. Text that shows is marked
 * `xml:space="preserve"` and white space that does not show is an element of
 * its own without it (`textParts`).
 */
export function canonicalizeRuns(parent: Element): void {
  let last: { content: WmlElement; holder: string; kind: string } | undefined;
  for (const run of contentChildren(parent as WmlElement)) {
    if (!isRun(run)) {
      last = undefined;
      continue;
    }
    const holder = runHolder(run);
    const properties = runFormatting(run) === '' ? null : runProperties(run);
    const place = (content: WmlElement, kind: string): { content: WmlElement; holder: string; kind: string } => {
      const single = run.cloneNode(false) as WmlElement;
      if (properties) single.appendChild(properties.cloneNode(true));
      single.appendChild(content);
      parent.insertBefore(single, run);
      return { content, holder, kind };
    };
    for (const content of runContent(run)) {
      if (!isW(content) || !TEXT_NAMES.has(content.localName)) {
        last = place(content, '');
        continue;
      }
      for (const { text, shown } of textParts(content)) {
        const kind = shown ? content.localName : `${content.localName} unshown`;
        if (last?.holder === holder && last.kind === kind) {
          last.content.textContent = (last.content.textContent ?? '') + text;
          continue;
        }
        const part = content.cloneNode(false) as WmlElement;
        part.textContent = text;
        if (shown) part.setAttributeNS(XML_NAMESPACE, 'xml:space', 'preserve');
        else part.removeAttributeNS(XML_NAMESPACE, 'space');
        last = place(part, kind);
      }
    }
    parent.removeChild(run);
  }
}

/**
 * The attributes of an element that say something about its content.
 *
 * A markup-compatibility prefix list, such as an `mc:Choice`'s `Requires`,
 * is read as the namespaces its prefixes are bound to (`resolvedPrefixList`):
 * the namespace declarations themselves are left out, so read as written two
 * Choices whose `feat` prefix names different namespaces would look alike,
 * though a reader selects the Choice in one and the Fallback in the other.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1980
 */
export function semanticAttributeSignature(element: WmlElement): string {
  // `xml:space="preserve"` only matters when the text has leading or trailing
  // whitespace; elsewhere it is a serialization choice that differs between
  // producers and must not make identical text unalignable (#743).
  const insignificantSpace = TEXT_NAMES.has(element.localName ?? '') && !/^\s|\s$/u.test(element.textContent ?? '');
  return JSON.stringify(Array.from(element.attributes)
    .filter((attribute) => attribute.namespaceURI !== 'http://www.w3.org/2000/xmlns/' && !isWordSaveId(attribute) &&
      !(insignificantSpace && attribute.namespaceURI === XML_NAMESPACE && attribute.localName === 'space'))
    .map((attribute) => [
      attribute.namespaceURI ?? '',
      attribute.localName ?? attribute.name,
      isPrefixListAttribute(element, attribute) ? resolvedPrefixList(element, attribute.value) : attribute.value,
    ])
    .sort(([leftNamespace, leftName], [rightNamespace, rightName]) =>
      compareCodeUnits(`${leftNamespace}:${leftName}`, `${rightNamespace}:${rightName}`)));
}

/** What the content of one run has in common: the run's own attributes and formatting. */
const runHolder = (run: WmlElement): string => `${semanticAttributeSignature(run)}${runFormatting(run)}`;

/**
 * The content of `runs` in order, each piece with the attributes and
 * formatting of the run it stands in. Neighbouring text of one kind and one
 * formatting is one piece. Two stretches of runs with equal readings differ,
 * at most, in where their runs are divided.
 */
export function runsReading(runs: readonly WmlElement[]): unknown[] {
  const reading: Array<[holder: string, kind: string, content: string]> = [];
  for (const run of runs) {
    const holder = runHolder(run);
    for (const child of runContent(run)) {
      if (!isW(child) || !TEXT_NAMES.has(child.localName)) {
        reading.push([holder, '', readingSignature(child)]);
        continue;
      }
      // White space that is not shown is not the same content as text that
      // is, but it is still in the document, so it is read as its own kind.
      for (const { text, shown } of textParts(child)) {
        const kind = shown ? child.localName : `${child.localName} unshown`;
        const last = reading[reading.length - 1];
        if (last?.[0] === holder && last[1] === kind) last[2] += text;
        else reading.push([holder, kind, text]);
      }
    }
  }
  return reading;
}

/**
 * What a subtree reads as: its structure, text and formatting, without what
 * Word rewrites on save (the `w:rsid*` and `w14:paraId`/`textId` ids,
 * `w:proofErr` and `w:lastRenderedPageBreak`) and without where its runs are
 * divided. Two subtrees with equal signatures show a reader the same thing.
 *
 * The projection proof uses the exact `subtreeSignature` instead. Without
 * leaving out the ids, two copies of a textless run that differ only in
 * `w:rsidRPr` (a footnote citation in a re-saved document) failed to align,
 * were emitted as deleted plus inserted, and cited one note twice, which Word
 * refuses as corrupt (nvca-coi-2024-to-2025).
 */
export function readingSignature(element: WmlElement): string {
  let ownText = '';
  for (let child = element.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 3 || child.nodeType === 4) ownText += child.nodeValue ?? '';
  }
  const content: unknown[] = [];
  const children = isRun(element) ? [] : contentChildren(element);
  for (let index = 0; index < children.length;) {
    let end = index;
    while (end < children.length && isRun(children[end]!)) end++;
    if (end > index) content.push(['runs', runsReading(children.slice(index, end))]);
    else content.push(readingSignature(children[end++]!));
    index = end;
  }
  return JSON.stringify([
    element.namespaceURI ?? '',
    element.localName ?? element.tagName,
    semanticAttributeSignature(element),
    ownText,
    isRun(element) ? runsReading([element]) : content,
  ]);
}

/**
 * One piece of content at its place among the content around it. Text is as
 * long as its characters and anything else is one long, so a position names
 * the same place however the runs are divided.
 */
export interface ContentPiece {
  /** The run, or other sibling element, the piece stands in. */
  owner: WmlElement;
  start: number;
  length: number;
  /** Empty when the piece is neither text nor white space that is not shown. */
  text: string;
  /** The text element, or the tab, break or other element that is the piece. */
  element: WmlElement;
  /** Text that shows. */
  isText: boolean;
  /**
   * White space at an end of a text element that does not show
   * (`textParts`). It is one piece, like an element: it never matches text,
   * and it is written back as it was, still not shown.
   */
  unshown: boolean;
}

/** The pieces of neighbouring elements. An element that is not a self-contained run counts as its text. */
export function contentPieces(elements: readonly WmlElement[]): ContentPiece[] {
  const pieces: ContentPiece[] = [];
  let start = 0;
  const add = (owner: WmlElement, element: WmlElement, isText: boolean, text = '', unshown = false): void => {
    const length = isText ? text.length : 1;
    if (length === 0) return;
    pieces.push({ owner, start, length, text, element, isText, unshown });
    start += length;
  };
  for (const element of elements) {
    if (!holdsOnlySelfContained(element)) add(element, element, true, element.textContent ?? '');
    else {
      for (const child of runContent(element)) {
        if (child.localName !== 't') add(element, child, false);
        else for (const { text, shown } of textParts(child)) add(element, child, shown, text, !shown);
      }
    }
  }
  return pieces;
}

/** What a piece that is not text is. A NUL cannot occur in XML text, so no word has this value. */
export const objectValue = (piece: ContentPiece): string =>
  piece.unshown ? `\0unshown\0${piece.text}` : `\0${readingSignature(piece.element)}`;

/** The unit two documents' content is aligned by: a word, whitespace or punctuation, or one other element. */
export interface ContentToken {
  value: string;
  start: number;
  length: number;
  /** The piece holding the token's first character. */
  piece: ContentPiece;
}

/**
 * The content of `elements` as one string, so that one stretch of content can
 * be looked for in another whatever runs hold them.
 */
export function contentString(elements: readonly WmlElement[]): string {
  return contentTokens(contentPieces(elements)).map(({ piece, value }) => piece.isText ? value : `${value}\0`).join('');
}

/**
 * Tokenize pieces as continuous content: a token runs on across pieces, and
 * so across runs, except where `divides` says two neighbours must stay apart.
 */
export function contentTokens(
  pieces: readonly ContentPiece[],
  divides: (left: ContentPiece, right: ContentPiece) => boolean = () => false,
): ContentToken[] {
  const tokens: ContentToken[] = [];
  for (let first = 0; first < pieces.length;) {
    const piece = pieces[first]!;
    let end = first + 1;
    if (!piece.isText) {
      tokens.push({ value: objectValue(piece), start: piece.start, length: 1, piece });
    } else {
      while (end < pieces.length && pieces[end]!.isText && !divides(pieces[end - 1]!, pieces[end]!)) end++;
      const joined = pieces.slice(first, end);
      let start = piece.start;
      let owner = 0;
      for (const value of tokenizeComparisonText(joined.map(({ text }) => text).join(''))) {
        while (owner + 1 < joined.length && joined[owner + 1]!.start <= start) owner++;
        tokens.push({ value, start, length: value.length, piece: joined[owner]! });
        start += value.length;
      }
    }
    first = end;
  }
  return tokens;
}

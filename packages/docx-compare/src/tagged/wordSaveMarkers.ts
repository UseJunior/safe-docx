/**
 * The two elements Word writes and drops on every save that show a reader
 * nothing: `w:proofErr`, where its spelling or grammar check stopped, and
 * `w:lastRenderedPageBreak`, where a page ended the last time Word laid the
 * document out. Neither ever causes, splits, extends or counts as a tracked
 * change.
 *
 * Matching looks past them, although both documents' markers stay in the
 * tagged tree so its projections still reproduce each input exactly. A
 * paragraph present in both documents is written without them, and the
 * revised document's are put back last, at the text position they held
 * ({@link placeSetAsideMarkers}); the original's are dropped. The same holds
 * inside a tracked change both inputs already have: the revised document's
 * copy of it is written with the markers that copy holds. A wholly inserted,
 * deleted or moved paragraph keeps its markers where they are.
 *
 * Beside them are the ids Word writes on save ({@link isWordSaveId}):
 * attributes, which stay in the output but never decide whether two header or
 * footer stories match.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.3.13
 * @see https://github.com/UseJunior/safe-docx/issues/1976
 * @see https://github.com/UseJunior/safe-docx/issues/1977
 * @see https://github.com/UseJunior/safe-docx/issues/1984
 */

import { XMLSerializer } from '@xmldom/xmldom';
import { childElements, OOXML, type WmlElement } from '@usejunior/docx-core';

export const WORD_SAVE_MARKER_NAMES: readonly string[] = ['proofErr', 'lastRenderedPageBreak'];

export function isWordSaveMarker(node: Node | null | undefined): boolean {
  return node?.nodeType === 1 && (node as Element).namespaceURI === OOXML.W_NS &&
    WORD_SAVE_MARKER_NAMES.includes((node as Element).localName);
}

const W14_PARAGRAPH_IDS: readonly string[] = ['paraId', 'textId'];

/**
 * Whether this is a revision-save identifier (`w:rsidR`, `w:rsidRDefault`,
 * `w:rsidP`, ...): the editing session that last touched the element. Only
 * the WordprocessingML attribute counts; one of another namespace whose name
 * starts the same way is data. An attribute set without a namespace is judged
 * by its qualified name.
 */
export function isRsidAttribute(attribute: Attr): boolean {
  return attribute.namespaceURI
    ? attribute.namespaceURI === OOXML.W_NS && (attribute.localName ?? '').startsWith('rsid')
    : attribute.name.startsWith('w:rsid');
}

/** `w14:paraId` and `w14:textId`: the ids Word gives a paragraph, `textId` anew when its text is edited. */
export function isParagraphSessionId(attribute: Attr): boolean {
  return attribute.namespaceURI === OOXML.W14_NS && W14_PARAGRAPH_IDS.includes(attribute.localName ?? attribute.name);
}

/**
 * The ids Word writes on save. They record who edited what and when, and show
 * a reader nothing, so they never decide whether two stories match.
 */
export const isWordSaveId = (attribute: Attr): boolean => isRsidAttribute(attribute) || isParagraphSessionId(attribute);

/** Drop the ids Word writes on save from `root` and everything in it. */
export function removeWordSaveIds(root: Element): void {
  for (const element of [root, ...Array.from(root.getElementsByTagName('*'))]) {
    for (const attribute of Array.from(element.attributes)) {
      if (isWordSaveId(attribute)) element.removeAttributeNode(attribute);
    }
  }
}

/** The child elements a comparison reads: every one but Word's save markers. */
export function contentChildren(element: WmlElement): WmlElement[] {
  return childElements(element).filter((child) => !isWordSaveMarker(child));
}

export function removeWordSaveMarkers(root: Element): void {
  for (const name of WORD_SAVE_MARKER_NAMES) {
    for (const marker of Array.from(root.getElementsByTagNameNS(OOXML.W_NS, name))) marker.parentNode?.removeChild(marker);
  }
}

/** The XML of `element` without Word's save markers, for deciding whether two definitions match. */
export function serializeWithoutWordSaveMarkers(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  removeWordSaveMarkers(copy);
  return new XMLSerializer().serializeToString(copy);
}

/** A run with nothing in it but its properties and save markers: it shows nothing. */
export function isContentlessRun(element: Element): boolean {
  return element.namespaceURI === OOXML.W_NS && element.localName === 'r' &&
    contentChildren(element).every((child) => child.localName === 'rPr');
}

const TRACKED_WRAPPERS = new Set(['ins', 'del', 'moveFrom', 'moveTo']);
const BLOCK_PARENTS = new Set(['tc', 'tr', 'tbl', 'txbxContent', 'body']);

/**
 * The paragraph a marker is set aside with: the nearest one around it.
 * Undefined for a marker standing between blocks, and for one inside an
 * input's own tracked change, which is written in place with that change.
 */
export function setAsideParagraph(marker: Element): Element | undefined {
  for (let node = marker.parentNode; node?.nodeType === 1; node = node.parentNode) {
    const element = node as Element;
    if (element.namespaceURI !== OOXML.W_NS) continue;
    if (element.localName === 'p') return element;
    if (TRACKED_WRAPPERS.has(element.localName) || BLOCK_PARENTS.has(element.localName)) return undefined;
  }
  return undefined;
}

/** A copy of `element` without the markers set aside with a paragraph around it. */
export function cloneWithoutSetAsideMarkers(element: WmlElement): WmlElement {
  const clone = element.cloneNode(true) as WmlElement;
  for (const name of WORD_SAVE_MARKER_NAMES) {
    const copies = Array.from(clone.getElementsByTagNameNS(OOXML.W_NS, name));
    Array.from(element.getElementsByTagNameNS(OOXML.W_NS, name)).forEach((marker, index) => {
      const paragraph = setAsideParagraph(marker);
      if (paragraph && !element.contains(paragraph)) copies[index]!.parentNode?.removeChild(copies[index]!);
    });
  }
  return clone;
}

export interface SetAsideMarker {
  marker: Element;
  /** Content units of the paragraph's accepted reading before the marker. */
  offset: number;
  /**
   * The type of the field character that follows the marker with no content
   * between them. It tells a marker before a field from one inside the
   * field's result, which stand at the same offset.
   */
  beforeFieldCharacter?: string;
}

/** Run children that take no position: field and comment plumbing a redline may repeat, hoist or drop. */
const UNPOSITIONED = new Set(['rPr', 'fldChar', 'instrText', 'delText', 'delInstrText', 'commentReference']);
const fieldCharacterType = (child: Element): string | undefined =>
  child.localName === 'fldChar' ? child.getAttributeNS(OOXML.W_NS, 'fldCharType') ?? undefined : undefined;
const contentLength = (child: Element): number =>
  UNPOSITIONED.has(child.localName) || isWordSaveMarker(child) ? 0
    : child.localName === 't' ? (child.textContent ?? '').length : 1;

/** Visit a paragraph's own runs and direct markers as Accept All reads them: no deleted or moved-away content. */
function visitAccepted(container: Element, visit: (element: Element) => void): void {
  for (const child of childElements(container as WmlElement)) {
    if (child.namespaceURI !== OOXML.W_NS || ['p', 'del', 'moveFrom'].includes(child.localName)) continue;
    if (child.localName === 'r' || isWordSaveMarker(child)) visit(child);
    else if (!child.localName.endsWith('Pr')) visitAccepted(child, visit);
  }
}

/** The markers `paragraph` holds outside any tracked change, with their positions. */
export function setAsideMarkers(paragraph: Element): SetAsideMarker[] {
  const markers: SetAsideMarker[] = [];
  let offset = 0;
  const read = (element: Element): void => {
    if (isWordSaveMarker(element)) {
      if (setAsideParagraph(element) === paragraph) markers.push({ marker: element, offset });
      return;
    }
    const type = fieldCharacterType(element);
    for (let index = markers.length - 1; type && index >= 0; index--) {
      const waiting = markers[index]!;
      if (waiting.offset !== offset || waiting.beforeFieldCharacter) break;
      waiting.beforeFieldCharacter = type;
    }
    offset += contentLength(element);
  };
  visitAccepted(paragraph, (element) => {
    if (element.localName === 'r') childElements(element as WmlElement).forEach(read);
    else read(element);
  });
  return markers;
}

function setText(text: Element, value: string): void {
  text.textContent = value;
  if (/^\s|\s$/u.test(value)) text.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
}

/**
 * Move each `w:proofErr` standing inside a run, where it was carried but is
 * not allowed, out between runs. The run is divided around it as Word divides
 * it, except a run carrying its own `w:rPrChange`, which would then be two
 * format changes: the marker goes before that run instead.
 */
export function liftMarkersOutOfRuns(root: Element): void {
  for (const marker of Array.from(root.getElementsByTagNameNS(OOXML.W_NS, 'proofErr'))) {
    const run = marker.parentNode as Element;
    if (run.namespaceURI !== OOXML.W_NS || run.localName !== 'r') continue;
    const children = childElements(run);
    const at = children.indexOf(marker);
    const properties = children.find((child) => child.localName === 'rPr');
    const divides = children.slice(0, at).some((child) => child !== properties) &&
      run.getElementsByTagNameNS(OOXML.W_NS, 'rPrChange').length === 0;
    const following = children.slice(at + 1);
    if (divides && following.length > 0) {
      const tail = run.cloneNode(false) as Element;
      if (properties) tail.appendChild(properties.cloneNode(true));
      for (const child of following) tail.appendChild(child);
      run.parentNode!.insertBefore(tail, run.nextSibling);
    }
    run.parentNode!.insertBefore(marker, divides ? run.nextSibling : run);
  }
}

/**
 * Put set-aside markers back into the written `paragraph`, each before the
 * content it preceded. One inside inserted text stays inside that insertion,
 * so the insertion remains one range. One that preceded a field character goes
 * before the next field character of that type at its offset, or before the
 * next content when the redline wrote none there.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 */
export function placeSetAsideMarkers(paragraph: Element, markers: readonly SetAsideMarker[]): void {
  if (markers.length === 0) return;
  let next = 0;
  let position = 0;
  let lastRun: Element | undefined;
  visitAccepted(paragraph, (run) => {
    if (run.localName !== 'r') return;
    lastRun = run;
    for (let content of childElements(run) as Element[]) {
      const end = position + contentLength(content);
      for (; next < markers.length; next++) {
        const { marker, offset, beforeFieldCharacter } = markers[next]!;
        const precedesField = offset === position && beforeFieldCharacter !== undefined &&
          beforeFieldCharacter === fieldCharacterType(content);
        if (offset >= end && !precedesField) break;
        if (offset > position) {
          const value = content.textContent ?? '';
          const rest = content.cloneNode(false) as Element;
          setText(content, value.slice(0, offset - position));
          setText(rest, value.slice(offset - position));
          run.insertBefore(rest, content.nextSibling);
          content = rest;
          position = offset;
        }
        run.insertBefore(marker.cloneNode(true), content);
      }
      position = end;
    }
  });
  // What follows the last content: after everything in the paragraph.
  for (const { marker } of markers.slice(next)) {
    if (marker.localName === 'lastRenderedPageBreak' && !lastRun) {
      lastRun = paragraph.ownerDocument!.createElementNS(OOXML.W_NS, 'w:r');
      paragraph.appendChild(lastRun);
    }
    (marker.localName === 'lastRenderedPageBreak' ? lastRun! : paragraph).appendChild(marker.cloneNode(true));
  }
  liftMarkersOutOfRuns(paragraph);
}

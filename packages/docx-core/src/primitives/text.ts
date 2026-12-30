import { OOXML, W } from './namespaces.js';
import { SafeDocxError } from './errors.js';
import { assertOutsideDataBoundControl, isRunDirectlyAfterDataBoundControl } from './bound_content_control.js';
import {
  buildRPrChangeElement,
  createRevisionContainer,
  prepareElementForDeletion,
  type RevisionContext,
} from '../revisions/emit.js';
import { bookmarkMarkersById, rescueBookmarksFromUnmergedEmptyParagraph } from './bookmark_rescue.js';
import { buildParagraphIndex } from './paragraph-index.js';
import { containersWithContent, removeEmptiedContainers } from './emptied_hyperlinks.js';
import { RANGE_MARKUP_BLOCK_SIBLING_LOCALS, findFollowingSiblingParagraph, canSafelyRemoveEmptyParagraph } from './paragraph_structure.js';
import { runContentVisibleLength } from './run_content_visible_text.js';
import { SYM_LOCAL_NAME } from './symbol_run_content.js';
import { compareCodeUnits } from './code_unit_order.js';

export type TextRun = {
  r: Element; // w:r
  text: string; // visible text for this run (field-code aware)
  isFieldResult: boolean;
  fieldResultId?: number | null; // paragraph-local identity for one complex field
  fieldInstruction?: string | null;
};

/**
 * Return the paragraph's visible runs while retaining enough complex-field
 * provenance to distinguish a safe cached-result edit from a field-boundary
 * rewrite.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @see #651
 */
export function getParagraphRuns(p: Element): TextRun[] {
  return buildParagraphIndex(p, { skipTrackedDeletions: true }).runs
    .filter((run) => run.visibleText.length > 0)
    .map((run) => ({
      r: run.element,
      text: run.visibleText,
      isFieldResult: run.isFieldResult,
      fieldResultId: run.fieldResultId,
      fieldInstruction: run.fieldInstruction,
    }));
}

export function getParagraphText(p: Element): string {
  return getParagraphRuns(p)
    .map((tr) => tr.text)
    .join('');
}

function findOffsetInRuns(runs: TextRun[], start: number, end: number): {
  startRunIdx: number;
  startOffset: number;
  endRunIdx: number;
  endOffset: number;
} {
  // Map [start, end) in concatenated string to run index + offset.
  let pos = 0;
  let startRunIdx = -1;
  let endRunIdx = -1;
  let startOffset = 0;
  let endOffset = 0;

  for (let i = 0; i < runs.length; i++) {
    const len = runs[i]!.text.length;
    const nextPos = pos + len;
    const startIsInRun = start === end
      ? start <= nextPos
      : start < nextPos;
    if (startRunIdx === -1 && start >= pos && startIsInRun) {
      startRunIdx = i;
      startOffset = start - pos;
    }
    if (endRunIdx === -1 && end > pos && end <= nextPos) {
      endRunIdx = i;
      endOffset = end - pos;
      break;
    }
    pos = nextPos;
  }

  if (start === end && startRunIdx !== -1) {
    endRunIdx = startRunIdx;
    endOffset = startOffset;
  }

  if (startRunIdx === -1 || endRunIdx === -1) {
    throw new Error('Offset mapping failed');
  }
  return { startRunIdx, startOffset, endRunIdx, endOffset };
}

function isW(el: Element | null, localName: string): boolean {
  return !!el && el.namespaceURI === OOXML.W_NS && el.localName === localName;
}

function setXmlSpacePreserveIfNeeded(t: Element, text: string): void {
  // OOXML needs xml:space="preserve" when leading/trailing spaces exist.
  if (!text) return;
  if (text.startsWith(' ') || text.endsWith(' ')) {
    t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
  }
}

function cloneRunFormattingOnly(doc: Document, sourceRun: Element): Element {
  const r = doc.createElementNS(OOXML.W_NS, 'w:r');
  // Copy rPr if present (direct child).
  for (const child of Array.from(sourceRun.childNodes)) {
    if (child.nodeType !== 1) continue;
    const el = child as Element;
    if (isW(el, W.rPr)) {
      r.appendChild(cloneRPrWithoutChangeRecords(doc, el));
      break;
    }
  }
  return r;
}

function cloneRPrWithoutChangeRecords(doc: Document, rPr: Element): Element {
  const clone = doc.createElementNS(OOXML.W_NS, `w:${W.rPr}`);
  for (const child of Array.from(rPr.childNodes)) {
    if (child.nodeType === 1 && isW(child as Element, 'rPrChange')) continue;
    clone.appendChild(child.cloneNode(true));
  }
  return clone;
}

/**
 * The source `w:sym` for each character of a replacement, or `null` where the
 * character is written as ordinary text.
 *
 * A symbol's glyph depends on its own `w:font` attribute, which the run
 * properties need not repeat. The replacement is plain characters, so without
 * this a formatting-only edit over a checkbox would write the private-use
 * character as literal `w:t` text in the template run's font and lose the
 * glyph (issue #1046).
 *
 * A symbol is kept only where position establishes that the replacement
 * character is that symbol: inside the common prefix or the common suffix of
 * the replaced text and the replacement text. A text-identical rebuild is all
 * prefix, so every symbol and every literal character keeps its own form.
 * Matching on the character alone is not enough: a literal character can
 * equal a symbol's character (a literal `A` beside `w:char="0041"`, or a
 * private-use character typed as text), and it must stay text. A character in
 * the changed middle is new text and is written literally.
 */
function replacementSymbolSources(
  runs: TextRun[],
  start: number,
  end: number,
  replacementText: string,
): Array<Element | null> | undefined {
  const rangeSymbols: Array<Element | null> = new Array(end - start).fill(null);
  let found = false;
  let runStart = 0;
  for (const run of runs) {
    const runEnd = runStart + run.text.length;
    if (runEnd > start && runStart < end) {
      const elements = getDirectContentElements(run.r);
      const lengths = elements.map((el) => runContentVisibleLength(el));
      // Only a run whose content elements account for its text exactly can
      // be mapped element by element; anything else stays text.
      if (lengths.reduce((sum, length) => sum + length, 0) === run.text.length) {
        let offset = runStart;
        elements.forEach((el, index) => {
          if (isW(el, SYM_LOCAL_NAME) && lengths[index] === 1 && offset >= start && offset < end) {
            rangeSymbols[offset - start] = el.cloneNode(true) as Element;
            found = true;
          }
          offset += lengths[index]!;
        });
      }
    }
    runStart = runEnd;
  }
  if (!found) return undefined;

  const oldText = runs.map((run) => run.text).join('').slice(start, end);
  const newLength = replacementText.length;
  let prefix = 0;
  while (prefix < oldText.length && prefix < newLength && oldText[prefix] === replacementText[prefix]) prefix++;
  let suffix = 0;
  const maxSuffix = Math.min(oldText.length, newLength) - prefix;
  while (
    suffix < maxSuffix
    && oldText[oldText.length - 1 - suffix] === replacementText[newLength - 1 - suffix]
  ) suffix++;

  const sources: Array<Element | null> = new Array(newLength).fill(null);
  for (let i = 0; i < prefix; i++) sources[i] = rangeSymbols[i]!;
  for (let k = 1; k <= suffix; k++) sources[newLength - k] = rangeSymbols[oldText.length - k]!;
  return sources;
}

function appendTextToRun(
  doc: Document,
  run: Element,
  text: string,
  preserveXmlSpace = false,
  symbolAt?: (index: number) => Element | null,
): void {
  // Convert \t and \n to OOXML equivalents where possible, and a character
  // that keeps a replaced symbol's position back to a copy of that w:sym.
  let buf = '';
  const flush = () => {
    if (!buf) return;
    const t = doc.createElementNS(OOXML.W_NS, 'w:t');
    if (preserveXmlSpace) {
      t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
    } else {
      setXmlSpacePreserveIfNeeded(t, buf);
    }
    t.appendChild(doc.createTextNode(buf));
    run.appendChild(t);
    buf = '';
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '\t') {
      flush();
      run.appendChild(doc.createElementNS(OOXML.W_NS, 'w:tab'));
      continue;
    }
    if (ch === '\n') {
      flush();
      run.appendChild(doc.createElementNS(OOXML.W_NS, 'w:br'));
      continue;
    }
    const symbol = symbolAt?.(i);
    if (symbol) {
      flush();
      run.appendChild(symbol.cloneNode(true));
      continue;
    }
    buf += ch;
  }
  flush();
}


/**
 * Raw-offset length of one run content element. Kept as a public alias of
 * {@link runContentVisibleLength}, the single definition every paragraph
 * walker shares.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1045
 */
export function visibleLengthForEl(el: Element): number {
  return runContentVisibleLength(el);
}

export function getDirectContentElements(run: Element): Element[] {
  // Every direct child element except rPr, whatever its namespace, so a split
  // puts each one on exactly one side.
  const out: Element[] = [];
  for (const child of Array.from(run.childNodes)) {
    if (child.nodeType !== 1) continue;
    const el = child as Element;
    if (isW(el, W.rPr)) continue;
    out.push(el);
  }
  return out;
}

/**
 * Which side of a split receives the zero-length run content (field markers,
 * note references, proofing marks, ...) that sits exactly at the split offset,
 * between the last visible character before it and the first one after it.
 * A range boundary uses the side outside the range: `left` at a range start,
 * `right` at a range end (issue #1096).
 */
export type ZeroLengthAtOffsetSide = 'left' | 'right';

export function splitRunAtVisibleOffset(
  run: Element,
  offset: number,
  zeroLengthAtOffset: ZeroLengthAtOffsetSide = 'right',
): { left: Element; right: Element } {
  const doc = run.ownerDocument;
  if (!doc) throw new Error('Run has no ownerDocument');

  const parent = run.parentNode;
  if (!parent) throw new Error('Run has no parent');

  const right = run.cloneNode(true) as Element;
  parent.insertBefore(right, run.nextSibling);

  const leftContent = getDirectContentElements(run);
  const rightContent = getDirectContentElements(right);

  let pos = 0;
  for (let i = 0; i < leftContent.length; i++) {
    const lEl = leftContent[i]!;
    const rEl = rightContent[i]!;
    const len = visibleLengthForEl(lEl);

    if (len === 0) {
      // Zero-length nodes (proofing, field markers, etc.) should not be duplicated. Keep them on the side
      // determined by the current visible position; a node exactly at the offset goes to the caller's side.
      const keepLeft = pos < offset || (pos === offset && zeroLengthAtOffset === 'left');
      if (keepLeft) rEl.parentNode?.removeChild(rEl);
      else lEl.parentNode?.removeChild(lEl);
      continue;
    }

    const start = pos;
    const end = pos + len;

    if (offset <= start) {
      // Entire element is to the right.
      lEl.parentNode?.removeChild(lEl);
      pos += len;
      continue;
    }
    if (offset >= end) {
      // Entire element is to the left.
      rEl.parentNode?.removeChild(rEl);
      pos += len;
      continue;
    }

    // Split inside this element.
    if (isW(lEl, W.t) && isW(rEl, W.t)) {
      const full = lEl.textContent ?? '';
      const leftText = full.slice(0, offset - start);
      const rightText = full.slice(offset - start);

      lEl.textContent = leftText;
      rEl.textContent = rightText;
      setXmlSpacePreserveIfNeeded(lEl, leftText);
      setXmlSpacePreserveIfNeeded(rEl, rightText);

      if (!leftText) lEl.parentNode?.removeChild(lEl);
      if (!rightText) rEl.parentNode?.removeChild(rEl);
    } else {
      // tab/br/sym are length 1 and should not be split; move to the right by default.
      lEl.parentNode?.removeChild(lEl);
    }
    pos += len;
  }

  return { left: run, right };
}

function cleanupEmptyRuns(parent: Node): void {
  for (const child of Array.from(parent.childNodes)) {
    if (child.nodeType !== 1) continue;
    const el = child as Element;
    if (!isW(el, W.r)) continue;

    // Keep run if it has any non-rPr element children.
    let hasContent = false;
    for (const c of Array.from(el.childNodes)) {
      if (c.nodeType !== 1) continue;
      const cEl = c as Element;
      if (!isW(cEl, W.rPr)) {
        hasContent = true;
        break;
      }
    }
    if (!hasContent) el.parentNode?.removeChild(el);
  }
}

function getRunVisibleLength(run: Element): number {
  return getDirectContentElements(run).reduce((sum, child) => sum + visibleLengthForEl(child), 0);
}

/** True when the run's first direct content element carries no visible length. */
function runStartsWithZeroLengthContent(run: Element): boolean {
  const first = getDirectContentElements(run)[0];
  return first !== undefined && visibleLengthForEl(first) === 0;
}

/** True when the run's last direct content element carries no visible length. */
function runEndsWithZeroLengthContent(run: Element): boolean {
  const last = getDirectContentElements(run).at(-1);
  return last !== undefined && visibleLengthForEl(last) === 0;
}

/**
 * Zero-visible-length run content that a replaced range deletes with the
 * surrounding text: the `w:fldChar` / `w:instrText` markers of a complex
 * field whose markers sit inside the range (issue #1082: a result-less field
 * such as an `XE` index entry or a `TC` entry — begin, instruction, end, no
 * `separate`), and a
 * footnote or endnote reference mark (issue #1094). A field whose cached
 * result is empty (begin, instruction, separate, end) is also zero-length and
 * is handled the same way. A field with a non-empty cached result never
 * reaches here with its markers in range: the range would include the result
 * text, and that edit is refused earlier.
 *
 * A note reference is deleted with the text, as Word does when a tracked
 * deletion covers it, rather than kept live like a comment reference: the
 * comment's range markers stay live around the edit, so its reference must
 * too (issue #1083), whereas a note is anchored only by its reference, and a
 * caller replacing the text around it has covered it.
 *
 * A no-break or optional hyphen, a carriage return, an alignment tab, a page
 * number and a date part show on the page, but have no character in the
 * paragraph text. They go with the text around them (issue #2064).
 */
const DELETABLE_ZERO_LENGTH_LOCALS: ReadonlySet<string> = new Set([
  W.fldChar,
  W.instrText,
  W.footnoteReference,
  W.endnoteReference,
  'noBreakHyphen', 'softHyphen', 'cr', 'ptab', 'pgNum',
  'dayShort', 'monthShort', 'yearShort', 'dayLong', 'monthLong', 'yearLong',
]);

/**
 * True when a run removed from a replaced range must be kept for `w:del`
 * wrapping. Visible text qualifies, and so does zero-length content the range
 * deletes with the text. A `w:sym` symbol character (a Wingdings checkbox, a
 * bullet) is visible text: it occupies one character of the paragraph text
 * (issue #1046). Before it did, the length test alone let a sym-only run be
 * detached and never recorded — an untracked deletion inside a tracked edit
 * (issue #1044). Complex field markers
 * (`w:fldChar`, `w:instrText`) had the same defect (issue #1082): a run
 * holding only a marker was dropped, so reject-all could not restore the
 * field. Recording the run puts it in the same `w:del` as the surrounding
 * text, so accept-all removes it with the text and reject-all restores it in
 * place; the emitter renames a deleted `w:instrText` to `w:delInstrText`.
 * A footnote or endnote reference mark alone in a run — the shape Word
 * writes, with `w:rStyle` FootnoteReference — was dropped the same way
 * (issue #1094); it now joins the `w:del` so reject-all restores the note.
 * So was a hyphen formatted differently from the text around it (issue #2064).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.3.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.3.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @see https://github.com/UseJunior/safe-docx/issues/1044
 * @see https://github.com/UseJunior/safe-docx/issues/1046
 * @see https://github.com/UseJunior/safe-docx/issues/1082
 * @see https://github.com/UseJunior/safe-docx/issues/1094
 */
function runCarriesDeletableContent(run: Element): boolean {
  if (getRunVisibleLength(run) > 0) return true;
  return getDirectContentElements(run).some((el) => el.namespaceURI === OOXML.W_NS && DELETABLE_ZERO_LENGTH_LOCALS.has(el.localName ?? ''));
}

// Run content a text replacement keeps live, in place. OOXML embedded content
// that references package parts: DrawingML drawing (w:drawing), VML picture
// (w:pict), embedded OLE object (w:object), and imported content part
// (w:contentPart, a CT_Rel relationship reference) (issue #739). And a comment
// anchor's reference mark (w:commentReference): deleting it with the text
// would leave the comment's live w:commentRangeStart/End without a reference
// after accept-all, or, when it sat alone in its run, drop it untracked
// (issue #1083). None of these carry visible text length, so a caller-approved
// text match never covers them — a text replacement must not destroy them.
// The same goes for every element outside the main namespace that holds no
// visible text, above all the mc:AlternateContent in which Word stores a text
// box or shape. One that holds visible text, an emoji, is deleted with the
// text around it (issue #2000).
const EMBEDDED_CONTENT_LOCALS: ReadonlySet<string> = new Set([
  W.drawing,
  W.pict,
  W.object,
  W.contentPart,
  W.commentReference,
]);

const FORMAT_RANGE_CONTENT_LOCALS: ReadonlySet<string> = new Set([
  W.t,
  W.tab,
  W.br,
  'lastRenderedPageBreak',
]);

/** Whether the run is in the paragraph itself, not in a text box anchored in it. */
export function belongsToParagraph(run: Element, paragraph: Element): boolean {
  for (let parent = run.parentNode; parent; parent = parent.parentNode) {
    if (parent.nodeType === 1 && isW(parent as Element, W.p)) return parent === paragraph;
  }
  return false;
}

function isEmbeddedContentElement(node: Node): boolean {
  if (node.nodeType !== 1) return false;
  const el = node as Element;
  return el.namespaceURI === OOXML.W_NS
    ? EMBEDDED_CONTENT_LOCALS.has(el.localName ?? '')
    : runContentVisibleLength(el) === 0;
}

function getEmbeddedContentElements(run: Element): Element[] {
  return getDirectContentElements(run).filter(isEmbeddedContentElement);
}

export type AddRunProps = {
  // Additive or subtractive formatting.
  // Set to true to enable, false to explicitly disable/remove.
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  underline?: boolean | string; // true => "single", false => remove, string => specific w:val
  highlight?: boolean | string; // true => "yellow", false => remove, string => specific w:val
  fontSize?: number; // Half-points (e.g., 24 for 12pt)
  fontName?: string;
  color?: string; // Hex color (e.g., "FF0000")
};

export type ReplacementPart = {
  text: string;
  templateRun?: Element | null;
  addRunProps?: AddRunProps;
  clearHighlight?: boolean;
  /** Preserve an intentional xml:space marker during text-identical rebuilds. */
  preserveXmlSpace?: boolean;
};

export type TextRangeRunFormat = {
  underline?: 'single' | 'none';
  highlight?: 'yellow' | 'none';
};

/**
 * Change direct run properties over an exact visible-text range while keeping
 * every character and each touched run's undeclared direct properties.
 *
 * The existing bounded replacement engine owns boundary splitting and rejects
 * unsafe container crossings. This wrapper supplies one text-identical part
 * per touched run, so harmless physical fragmentation is retained rather than
 * flattened.
 *
 * With a revision context the text stays where it is and each run whose
 * formatting changes records the old formatting in a `w:rPrChange`.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.28
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @see #998
 * @see #1957
 */
export function formatParagraphTextRange(
  paragraph: Element,
  start: number,
  end: number,
  format: TextRangeRunFormat,
  ctx?: RevisionContext,
): void {
  const text = getParagraphText(paragraph);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > text.length) {
    throw new SafeDocxError('INVALID_ARGUMENT', 'Formatting range must be a non-empty bounded visible-text interval.');
  }
  let physicalOffset = 0;
  const physicalRuns = Array.from(paragraph.getElementsByTagNameNS(OOXML.W_NS, W.r))
    .filter((run) => belongsToParagraph(run, paragraph));
  for (const run of physicalRuns) {
    const runLength = getRunVisibleLength(run);
    const intersects = runLength > 0
      ? physicalOffset < end && physicalOffset + runLength > start
      : physicalOffset > start && physicalOffset < end;
    if (intersects) {
      const content = Array.from(run.childNodes).filter((child): child is Element =>
        child.nodeType === 1 && !isW(child as Element, W.rPr));
      const unsupported = content
        .filter((element) => element.namespaceURI !== OOXML.W_NS
          || !FORMAT_RANGE_CONTENT_LOCALS.has(element.localName ?? ''));
      const isDisposablePaginationCache = content.length > 0
        && content.every((element) => element.localName === 'lastRenderedPageBreak');
      if (unsupported.length > 0 || (runLength === 0 && !isDisposablePaginationCache)) {
        const names = unsupported.length > 0
          ? [...new Set(unsupported.map((element) => element.localName))].sort().join(', ')
          : 'empty run';
        throw new SafeDocxError(
          'UNSUPPORTED_EDIT',
          `Formatting range intersects unsupported run content: ${names}.`,
        );
      }
    }
    physicalOffset += runLength;
  }
  const runs = getParagraphRuns(paragraph);
  const parts: ReplacementPart[] = [];
  let offset = 0;
  for (const run of runs) {
    const runStart = offset;
    const runEnd = offset + run.text.length;
    offset = runEnd;
    const overlapStart = Math.max(start, runStart);
    const overlapEnd = Math.min(end, runEnd);
    if (overlapEnd <= overlapStart) continue;
    parts.push({
      text: text.slice(overlapStart, overlapEnd),
      templateRun: run.r,
      preserveXmlSpace: Array.from(run.r.getElementsByTagNameNS(OOXML.W_NS, W.t))
        .some((node) => node.getAttributeNS('http://www.w3.org/XML/1998/namespace', 'space') === 'preserve'),
      addRunProps: {
        ...(format.underline === undefined ? {} : { underline: format.underline === 'none' ? false : format.underline }),
        ...(format.highlight === undefined ? {} : { highlight: format.highlight === 'none' ? false : format.highlight }),
      },
    });
  }
  if (parts.length === 0) throw new SafeDocxError('INVALID_ARGUMENT', 'Formatting range does not intersect visible run text.');
  if (ctx) {
    formatRunsInPlace(
      paragraph,
      start,
      end,
      parts.map((part) => ({ length: part.text.length, addRunProps: part.addRunProps })),
      ctx,
    );
    return;
  }
  replaceParagraphTextRange(paragraph, start, end, parts);
}

/** One stretch of a text-identical formatting edit, in visible characters. */
export type RunFormattingSegment = {
  formattingMode?: ReplacementControls['formattingMode'];
  length: number;
  addRunProps?: AddRunProps;
  clearHighlight?: boolean;
};

function revisionAuthor(el: Element): string | null {
  return el.getAttributeNS(OOXML.W_NS, 'author') || el.getAttribute('w:author');
}

/** The run's own `w:rPrChange`, when it has one. */
function runPropertyChange(run: Element): Element | null {
  const rPr = getDirectChild(run, W.rPr);
  return rPr ? getDirectChild(rPr, 'rPrChange') : null;
}

function isTrackedInsertionRun(run: TextRun, author: string): boolean {
  const parent = run.r.parentNode as Element | null;
  if (!parent || parent.nodeType !== 1 || !isW(parent, 'ins')) return false;
  if (run.isFieldResult) return false;
  // This actor's earlier property change is merged into; another actor's is
  // not ours to rewrite.
  const change = runPropertyChange(run.r);
  if (change && revisionAuthor(change) !== author) return false;
  return Array.from(run.r.childNodes).every((child) =>
    child.nodeType !== 1 || isW(child as Element, W.rPr)
      || ((child as Element).namespaceURI === OOXML.W_NS
        && FORMAT_RANGE_CONTENT_LOCALS.has((child as Element).localName ?? '')));
}

/**
 * Apply a text-identical formatting edit to runs that are already tracked
 * insertions, recording it as a `w:rPrChange` on each touched run instead of
 * deleting and re-inserting the text.
 *
 * Re-inserting would nest this actor's `w:del`/`w:ins` inside the existing
 * `w:ins` — every cell of an inserted table row — which selective
 * accept/reject refuses as an ambiguous cross-actor overlap. Formatting the
 * inserted runs in place keeps the text in its original insertion and makes
 * the edit one property change, the shape Word writes for formatting inserted
 * text.
 *
 * A run that already carries this actor's `w:rPrChange` (an earlier edit in
 * the same review) keeps that record and its original snapshot, so one
 * rejection still restores the formatting from before the first edit; the
 * record is dropped when the formatting returns to that snapshot.
 *
 * Returns false without touching the DOM when any run in the range is not a
 * plain text run directly inside a `w:ins`, or carries another actor's
 * `w:rPrChange`; the caller then falls back to the replacement engine.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @see #1225
 */
export function formatTrackedInsertionTextRange(
  p: Element,
  start: number,
  end: number,
  segments: readonly RunFormattingSegment[],
  ctx: RevisionContext,
): boolean {
  const total = segments.reduce((sum, segment) => sum + segment.length, 0);
  if (
    !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start
    || segments.some((segment) => !Number.isInteger(segment.length) || segment.length < 0)
    || total !== end - start
  ) {
    throw new SafeDocxError(
      'INVALID_ARGUMENT',
      `Formatting segments covering ${total} characters do not tile the range [${start}, ${end}).`,
    );
  }

  let offset = 0;
  for (const run of getParagraphRuns(p)) {
    const runStart = offset;
    offset += run.text.length;
    if (offset <= start || runStart >= end) continue;
    if (!isTrackedInsertionRun(run, ctx.author)) return false;
  }
  if (offset < end) return false;

  formatRunsInPlace(p, start, end, segments, ctx);
  return true;
}

/**
 * Change the formatting of [start, end) without moving its text, recording the
 * old formatting of each changed run in a `w:rPrChange`. The segments tile the
 * range.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 */
function formatRunsInPlace(
  p: Element,
  start: number,
  end: number,
  segments: readonly RunFormattingSegment[],
  ctx: RevisionContext,
): void {
  const doc = p.ownerDocument;
  if (!doc) throw new Error('Paragraph has no ownerDocument');

  // Split runs so every segment boundary falls between runs.
  const cuts = [start];
  for (const segment of segments) cuts.push(cuts[cuts.length - 1]! + segment.length);
  for (const cut of cuts) {
    let runStart = 0;
    for (const run of getParagraphRuns(p)) {
      const runEnd = runStart + run.text.length;
      if (runStart < cut && cut < runEnd) {
        splitRunAtVisibleOffset(run.r, cut - runStart, cut === start ? 'left' : 'right');
        break;
      }
      runStart = runEnd;
    }
  }

  let runStart = 0;
  for (const run of getParagraphRuns(p)) {
    const runEnd = runStart + run.text.length;
    const position = runStart;
    runStart = runEnd;
    if (runEnd <= start || position >= end) continue;
    const segment = segments[cuts.findIndex((cut, i) => position >= cut && position < cuts[i + 1]!)];
    if (!segment || (!segment.addRunProps && !segment.clearHighlight && segment.formattingMode !== 'explicit')) continue;
    const sourceRPr = getDirectChild(run.r, W.rPr);
    const snapshot = getSnapshotRPr(doc, sourceRPr);
    const before = rPrComparableSignature(sourceRPr);
    applyRunProps(doc, run.r, segment.addRunProps, segment.clearHighlight, segment.formattingMode === 'explicit');
    const rPr = getDirectChild(run.r, W.rPr);
    const priorChange = runPropertyChange(run.r);
    if (priorChange) {
      // applyRunProps prepends, so the existing record stays last in w:rPr.
      const original = getDirectChild(priorChange, W.rPr);
      if (rPrComparableSignature(rPr) === rPrComparableSignature(original)) rPr!.removeChild(priorChange);
    } else if (rPrComparableSignature(rPr) !== before) {
      rPr!.appendChild(buildRPrChangeElement(snapshot, ctx));
    }
    if (rPr && rPr.childNodes.length === 0) run.r.removeChild(rPr);
  }
}

function getDirectChild(parent: Element, localName: string): Element | null {
  for (const child of Array.from(parent.childNodes)) {
    if (child.nodeType !== 1) continue;
    const el = child as Element;
    if (isW(el, localName)) return el;
  }
  return null;
}

/**
 * Mark the paragraph mark as deleted when a tracked edit removes the
 * paragraph's entire visible payload. The marker belongs in w:pPr/w:rPr;
 * accepting it removes the paragraph break while the run-level w:del removes
 * the old contents.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @see https://github.com/UseJunior/safe-docx/issues/741
 */
function addParagraphMarkDeletion(p: Element, ctx: RevisionContext): void {
  const doc = p.ownerDocument;
  if (!doc) throw new Error('Paragraph has no ownerDocument');

  let pPr = getDirectChild(p, W.pPr);
  if (!pPr) {
    pPr = doc.createElementNS(OOXML.W_NS, `w:${W.pPr}`);
    p.insertBefore(pPr, p.firstChild);
  }

  let rPr = getDirectChild(pPr, W.rPr);
  if (!rPr) {
    rPr = doc.createElementNS(OOXML.W_NS, `w:${W.rPr}`);
    const sectPr = getDirectChild(pPr, 'sectPr');
    const pPrChange = getDirectChild(pPr, 'pPrChange');
    pPr.insertBefore(rPr, sectPr ?? pPrChange);
  }

  if (getDirectChild(rPr, 'del')) return;

  const marker = createRevisionContainer(doc, 'del', ctx);
  const insertionMarker = getDirectChild(rPr, 'ins');
  if (insertionMarker) {
    rPr.insertBefore(marker, insertionMarker.nextSibling);
  } else {
    rPr.insertBefore(marker, rPr.firstChild);
  }
}

function hasDirectParagraphNumbering(p: Element): boolean {
  const pPr = getDirectChild(p, W.pPr);
  const numPr = pPr ? getDirectChild(pPr, W.numPr) : null;
  const numId = numPr ? getDirectChild(numPr, W.numId) : null;
  if (!numId) return false;
  const val = (numId.getAttributeNS(OOXML.W_NS, W.val) ?? numId.getAttribute('w:val') ?? '').trim();
  return val.length > 0 && val !== '0';
}

/**
 * True when `p` is a paragraph its table cell cannot lose: the cell's only
 * block-level content, or the paragraph that must close a cell ending in a
 * nested table. A paragraph wrapped in block-level w:sdt/w:sdtContent or
 * w:customXml (possibly nested) counts as the cell's paragraph when the
 * outermost wrapper holds no other paragraph or table; the wrapper then
 * stands in for the paragraph among the cell's block-level children.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.4.66
 * @see https://github.com/UseJunior/safe-docx/issues/1524
 * @see https://github.com/UseJunior/safe-docx/issues/1550
 */
function isRequiredTableCellParagraph(p: Element): boolean {
  let block: Element = p;
  let parent = p.parentNode;
  while (parent && parent.nodeType === 1) {
    const el = parent as Element;
    if (isW(el, 'tc')) break;
    if (isW(el, 'sdtContent')) {
      const sdt = el.parentNode;
      if (!sdt || sdt.nodeType !== 1 || !isW(sdt as Element, 'sdt')) return false;
      block = sdt as Element;
    } else if (isW(el, 'customXml')) {
      block = el;
    } else {
      return false;
    }
    parent = block.parentNode;
  }
  if (!parent || parent.nodeType !== 1 || !isW(parent as Element, 'tc')) return false;
  if (block !== p) {
    const others = [
      ...Array.from(block.getElementsByTagNameNS(OOXML.W_NS, W.p)),
      ...Array.from(block.getElementsByTagNameNS(OOXML.W_NS, 'tbl')),
    ];
    if (others.some((el) => el !== p)) return false;
  }
  return !canSafelyRemoveEmptyParagraph(block);
}

/**
 * True when a blanking edit left nothing in the paragraph that renders or
 * anchors: only w:pPr, proofing marks, and runs or hyperlinks whose content
 * was removed. Range markers (bookmarks, comment anchors), embedded content,
 * and every other child count as content for unnumbered paragraphs.
 *
 * For an explicitly removed numbered paragraph (`bookmarksAreInert = true`), keeping an emptied
 * paragraph solely because it holds a bookmark leaves a bare list label in
 * the document and prevents following sections from renumbering (issue #1222).
 * Treating bookmarks as inert on numbered paragraphs allows the paragraph mark
 * to be deleted (tracked) or the paragraph removed (clean), matching Word's
 * behavior when a bookmarked heading's entire range is deleted.
 *
 * Under tracked changes the blanked text is still in the paragraph, inside
 * the `w:del` the edit emitted, and accept-all removes it; so with
 * `deletionsAreInert` a `w:del` (or `w:moveFrom`) counts as nothing, and a
 * `w:ins` counts as whatever it wraps. The tracked and clean paths then ask
 * the same question of the same paragraph (issue #1098). A deletion that was
 * pending before the edit, one of `pendingDeletions`, does count as content:
 * the clean path keeps the paragraph for it, and so does Word, so that
 * rejecting it still brings its text back where it was (issue #2140).
 */
function isParagraphInertAfterBlanking(
  p: Element,
  deletionsAreInert = false,
  bookmarksAreInert = false,
  pendingDeletions?: ReadonlySet<Element>,
): boolean {
  const isInert = (el: Element): boolean => {
    if (isW(el, W.pPr) || isW(el, 'proofErr')) return true;
    if (deletionsAreInert && (isW(el, W.del) || isW(el, W.moveFrom))) return !pendingDeletions?.has(el);
    if (bookmarksAreInert && (isW(el, W.bookmarkStart) || isW(el, W.bookmarkEnd))) return true;
    if (isW(el, W.r)) {
      return Array.from(el.childNodes).every((c) => c.nodeType !== 1 || isW(c as Element, W.rPr));
    }
    if (isW(el, W.hyperlink) || (deletionsAreInert && isW(el, 'ins'))) {
      return Array.from(el.childNodes).every((c) => c.nodeType !== 1 || isInert(c as Element));
    }
    return false;
  };
  return Array.from(p.childNodes).every((c) => c.nodeType !== 1 || isInert(c as Element));
}

function hasSpanningBookmarks(p: Element): boolean {
  const starts = new Set(Array.from(p.getElementsByTagNameNS(OOXML.W_NS, W.bookmarkStart)).map(el => el.getAttributeNS(OOXML.W_NS, 'id')));
  const ends = new Set(Array.from(p.getElementsByTagNameNS(OOXML.W_NS, W.bookmarkEnd)).map(el => el.getAttributeNS(OOXML.W_NS, 'id')));
  return starts.size !== ends.size || [...starts].some(id => !ends.has(id));
}

/**
 * Finish an explicitly requested deletion of an emptied numbered paragraph.
 * Range endpoints outside the paragraph, section properties, other anchors,
 * fields and required table-cell paragraphs remain protected.
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @see https://github.com/UseJunior/safe-docx/issues/1222
 */
export function removeEmptyBookmarkedNumberedParagraph(p: Element, ctx: RevisionContext | undefined, paragraphIsNumbered: boolean): void {
  if (!paragraphIsNumbered || hasSpanningBookmarks(p) || isRequiredTableCellParagraph(p)) return;
  const pPr = getDirectChild(p, W.pPr);
  if (pPr && getDirectChild(pPr, W.sectPr)) return;
  if (!isParagraphInertAfterBlanking(p, !!ctx, true)) return;
  if (ctx) addParagraphMarkDeletion(p, ctx);
  else removeBlankedParagraph(p, true);
}

/** Children of a paragraph or an inline container that are properties, marks around content, or already gone. */
const NOT_LIVE_CONTENT = new Set<string>([
  W.pPr, 'sdtPr', 'sdtEndPr', 'smartTagPr', 'customXmlPr', 'proofErr', 'permStart', 'permEnd',
  'del', 'moveFrom', ...RANGE_MARKUP_BLOCK_SIBLING_LOCALS,
]);
/** Inline containers that `w:del` cannot hold: their content is deleted inside them. */
const DELETED_INSIDE = new Set(['ins', 'moveTo', 'hyperlink', 'fldSimple', 'sdtContent']);
const OTHER_REVISIONS = ['ins', 'del', 'moveFrom', 'moveTo'];

/**
 * The parts of a paragraph's content that a deletion takes whole, outermost
 * only: runs, equations, inline content controls, smart tags and the like. A
 * text box goes with the run that holds it. A container that already holds
 * tracked changes is entered instead, so none of them ends up inside another
 * author's deletion.
 */
function paragraphContentUnits(p: Element): Element[] {
  const units: Element[] = [];
  const visit = (node: Element): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType !== 1) continue;
      const el = child as Element;
      const local = el.namespaceURI === OOXML.W_NS ? el.localName ?? '' : '';
      if (NOT_LIVE_CONTENT.has(local)) continue;
      const enter = DELETED_INSIDE.has(local) || (local !== '' && local !== W.r
        && OTHER_REVISIONS.some((name) => el.getElementsByTagNameNS(OOXML.W_NS, name).length > 0));
      if (enter) visit(el);
      else units.push(el);
    }
  };
  visit(p);
  return units;
}

/**
 * Mark everything in a paragraph as deleted, neighbouring parts in one `w:del`.
 * What is already deleted or moved away stays as it is.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 */
export function trackParagraphContentDeletion(p: Element, ctx: RevisionContext): void {
  let open: Element | null = null;
  for (const unit of paragraphContentUnits(p)) {
    if (!open || open.nextSibling !== unit) {
      open = createRevisionContainer(p.ownerDocument!, 'del', ctx);
      unit.parentNode!.insertBefore(open, unit);
    }
    unit.parentNode!.removeChild(unit);
    open.appendChild(prepareElementForDeletion(unit));
  }
}

/**
 * Range ends that an earlier deletion moved into the paragraph they are in now.
 * A bookmark within one deleted paragraph goes with it, but Accept All keeps
 * one that covered several, as an empty bookmark in the text that is left
 * (#1019). Once its ends have met in one paragraph, only this tells them apart.
 */
const carriedRangeMarkers = new WeakSet<Element>();

/**
 * Move the ends of ranges that go on outside a paragraph to where Accept All
 * puts them when the paragraph goes, so a bookmark that starts here and ends
 * later survives: to the start of the next paragraph, or, when none follows,
 * where the bookmark rescue puts them. The end of another kind of range then
 * stays where the paragraph was.
 */
function keepSpanningRangeMarkers(p: Element): void {
  const partnerOf = (name: string): string => name.endsWith('Start') ? name.replace(/Start$/, 'End') : name.replace(/End$/, 'Start');
  const key = (el: Element, name: string): string => `${name}:${el.getAttributeNS(OOXML.W_NS, 'id')}`;
  const markers = Array.from(p.getElementsByTagNameNS(OOXML.W_NS, '*'))
    .filter((el) => RANGE_MARKUP_BLOCK_SIBLING_LOCALS.has(el.localName) && el.localName !== 'proofErr');
  const inside = new Map(markers.map((el) => [key(el, el.localName), el]));
  const spanning = markers.filter((el) => {
    const partner = inside.get(key(el, partnerOf(el.localName)));
    return !partner || carriedRangeMarkers.has(el) || carriedRangeMarkers.has(partner);
  });
  if (spanning.length === 0) return;
  for (const marker of spanning) carriedRangeMarkers.add(marker);

  const next = findFollowingSiblingParagraph(p);
  if (!next) {
    for (const marker of markers) marker.parentNode!.removeChild(marker);
    for (const marker of spanning) p.appendChild(marker);
    // Not ownerDocument.documentElement: in a forked document that is not always the tree this paragraph is in.
    let root = p;
    while (root.parentNode?.nodeType === 1) root = root.parentNode as Element;
    rescueBookmarksFromUnmergedEmptyParagraph(root, p, bookmarkMarkersById(root));
    for (const marker of spanning) {
      if (marker.parentNode === p && !marker.localName.startsWith('bookmark')) p.parentNode!.insertBefore(marker, p);
    }
    return;
  }

  const between = new Set<string>();
  for (let node = p.nextSibling; node && node !== next; node = node.nextSibling) {
    if (node.nodeType === 1) between.add(key(node as Element, (node as Element).localName));
  }
  const pPr = getDirectChild(next, W.pPr);
  const start = pPr ? pPr.nextSibling : next.firstChild;
  for (const marker of spanning) {
    // A range that ends between the two paragraphs stays there: in the next one it would start after its end.
    if (between.has(key(marker, partnerOf(marker.localName)))) p.parentNode!.insertBefore(marker, p);
    else next.insertBefore(marker, start);
  }
}

/**
 * Delete a whole paragraph with everything in it.
 *
 * A paragraph that its container cannot lose stays and is emptied instead: the
 * only one in a body, cell, text box or content control, one that ends a cell
 * or body after a table, one that separates two tables, and one that ends a
 * section. Word keeps those too.
 *
 * With a revision context the content becomes tracked deletions, and the
 * paragraph mark is deleted only when the paragraph goes. Without one the
 * paragraph is removed, so Accept All of the first reads as the second.
 *
 * Returns whether the paragraph goes (`removed`) or stays empty (`emptied`).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @see https://github.com/UseJunior/safe-docx/issues/1957
 * @see https://github.com/UseJunior/safe-docx/issues/2069
 */
export function deleteWholeParagraph(p: Element, ctx?: RevisionContext): 'removed' | 'emptied' {
  assertOutsideDataBoundControl(p.parentNode);
  // Neither would go with its content, and Accept All would move the empty shell into the next paragraph.
  for (const unit of paragraphContentUnits(p)) {
    for (let node = unit.parentNode; node && node !== p; node = node.parentNode) {
      const local = (node as Element).localName ?? '';
      if (!['ins', 'moveTo', 'hyperlink'].includes(local)) {
        throw new SafeDocxError('UNSUPPORTED_EDIT', `The paragraph holds a w:${local === 'sdtContent' ? 'sdt' : local} that cannot be deleted with it.`);
      }
    }
  }
  const pPr = getDirectChild(p, W.pPr);
  const stays = !canSafelyRemoveEmptyParagraph(p) || isRequiredTableCellParagraph(p)
    || (pPr !== null && getDirectChild(pPr, W.sectPr) !== null);
  if (!ctx && !stays) {
    keepSpanningRangeMarkers(p);
    p.parentNode?.removeChild(p);
    return 'removed';
  }
  const containers = containersWithContent(p);
  if (ctx) trackParagraphContentDeletion(p, ctx);
  else for (const unit of paragraphContentUnits(p)) unit.parentNode!.removeChild(unit);
  removeEmptiedContainers(containers);
  if (ctx && !stays) addParagraphMarkDeletion(p, ctx);
  return stays ? 'emptied' : 'removed';
}

function removeBlankedParagraph(p: Element, bookmarksAreInert = false): void {
  const parent = p.parentNode;
  if (!parent) return;
  const pPr = getDirectChild(p, W.pPr);
  if (pPr && getDirectChild(pPr, W.sectPr)) return;
  if (!isParagraphInertAfterBlanking(p, false, bookmarksAreInert)) return;
  if (!canSafelyRemoveEmptyParagraph(p)) return;
  if (bookmarksAreInert && hasSpanningBookmarks(p)) return;
  parent.removeChild(p);
}

// OOXML on/off toggle properties (ECMA-376 ST_OnOff). Absence of w:val means
// "1", and the values "1"/"true"/"on" are equivalent (likewise for the falsy
// triple). We normalize so semantically-identical inputs hash the same.
const W_BOOL_TOGGLES = new Set<string>([
  'b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike', 'dstrike',
  'outline', 'shadow', 'emboss', 'imprint', 'vanish', 'specVanish',
  'webHidden', 'noProof', 'snapToGrid', 'rtl', 'cs',
]);

function normalizedBoolValAttr(raw: string | null): string {
  const s = raw === null ? '' : raw.trim().toLowerCase();
  if (s === '' || s === '1' || s === 'true' || s === 'on') return '1';
  if (s === '0' || s === 'false' || s === 'off') return '0';
  return s;
}

function rPrComparableSignature(rPr: Element | null): string {
  if (!rPr) return '';

  const nodeSignature = (node: Node): string => {
    // Text nodes inside w:rPr are insignificant whitespace from pretty-printing;
    // the schema only permits element children, so dropping them matches
    // semantics and avoids false positives against re-emitted (whitespace-free)
    // run-property blocks.
    if (node.nodeType !== 1) return '';

    const el = node as Element;
    if (isW(el, 'rPrChange')) return '';

    const isWBoolToggle =
      el.namespaceURI === OOXML.W_NS && W_BOOL_TOGGLES.has(el.localName ?? '');

    const tuples = Array.from(el.attributes).map((attr) => {
      const attrNs = attr.namespaceURI ?? (attr.name.startsWith('w:') ? OOXML.W_NS : '');
      const attrName = attr.name.includes(':') ? attr.name.slice(attr.name.indexOf(':') + 1) : attr.localName;
      let value = attr.value;
      if (isWBoolToggle && attrNs === OOXML.W_NS && attrName === 'val') {
        value = normalizedBoolValAttr(value);
      }
      return [attrNs, attrName, value] as const;
    });

    if (isWBoolToggle && !tuples.some(([ns, name]) => ns === OOXML.W_NS && name === 'val')) {
      tuples.push([OOXML.W_NS, 'val', '1']);
    }

    const attrs = tuples
      .sort(([aNs, aName], [bNs, bName]) => compareCodeUnits(aNs, bNs) || compareCodeUnits(aName, bName))
      .map(([ns, name, value]) => `${ns}:${name}=${value}`)
      .join('|');
    const children = Array.from(el.childNodes).map(nodeSignature).join('');
    return `<${el.namespaceURI ?? ''}:${el.localName} ${attrs}>${children}</${el.namespaceURI ?? ''}:${el.localName}>`;
  };

  return Array.from(rPr.childNodes).map(nodeSignature).join('');
}

function getSnapshotRPr(doc: Document, sourceRPr: Element | null): Element {
  return sourceRPr ? cloneRPrWithoutChangeRecords(doc, sourceRPr) : doc.createElementNS(OOXML.W_NS, `w:${W.rPr}`);
}

function ensureRPr(doc: Document, run: Element): Element {
  const existing = getDirectChild(run, W.rPr);
  if (existing) return existing;
  const rPr = doc.createElementNS(OOXML.W_NS, `w:${W.rPr}`);
  run.insertBefore(rPr, run.firstChild);
  return rPr;
}

// Run-property helpers look only at direct children of w:rPr: a nested
// w:rPrChange holds the historical snapshot, which an edit must not touch
// (issue #1225).
function ensureBoolProp(doc: Document, rPr: Element, localName: string, val: boolean, explicit = false): void {
  let el = getDirectChild(rPr, localName);
  if (val || explicit) {
    if (!el) {
      el = doc.createElementNS(OOXML.W_NS, `w:${localName}`);
      rPr.insertBefore(el, rPr.firstChild);
    }
    el.setAttributeNS(OOXML.W_NS, 'w:val', val ? '1' : '0');
  } else if (el) {
    el.parentNode?.removeChild(el);
  }
}

function ensureUnderline(doc: Document, rPr: Element, val: boolean | string): void {
  const underlines = Array.from(rPr.childNodes).filter((child): child is Element =>
    child.nodeType === 1 && isW(child as Element, W.u));
  if (val === false) {
    for (const underline of underlines) underline.parentNode?.removeChild(underline);
    return;
  }
  let el = underlines[0];
  for (const duplicate of underlines.slice(1)) duplicate.parentNode?.removeChild(duplicate);
  if (!el) {
    el = doc.createElementNS(OOXML.W_NS, `w:${W.u}`);
    rPr.insertBefore(el, rPr.firstChild);
  }
  const v = typeof val === 'string' ? val : 'single';
  el.setAttributeNS(OOXML.W_NS, 'w:val', v);
}

function clearHighlightProp(rPr: Element): void {
  const hs = Array.from(rPr.childNodes).filter((child): child is Element =>
    child.nodeType === 1 && isW(child as Element, W.highlight));
  for (const h of hs) rPr.removeChild(h);
}

function ensureHighlight(doc: Document, rPr: Element, val: boolean | string): void {
  if (val === false) {
    clearHighlightProp(rPr);
    return;
  }
  let el = getDirectChild(rPr, W.highlight);
  if (!el) {
    el = doc.createElementNS(OOXML.W_NS, `w:${W.highlight}`);
    rPr.insertBefore(el, rPr.firstChild);
  }
  el.setAttribute('w:val', typeof val === 'string' ? val : 'yellow');
}

function ensureSz(doc: Document, rPr: Element, halfPoints: number): void {
  for (const localName of [W.sz, W.szCs]) {
    let el = getDirectChild(rPr, localName);
    if (!el) {
      el = doc.createElementNS(OOXML.W_NS, `w:${localName}`);
      rPr.insertBefore(el, rPr.firstChild);
    }
    el.setAttributeNS(OOXML.W_NS, 'w:val', Math.round(halfPoints).toString());
  }
}

function ensureColor(doc: Document, rPr: Element, hex: string): void {
  let el = getDirectChild(rPr, W.color);
  if (!el) {
    el = doc.createElementNS(OOXML.W_NS, `w:${W.color}`);
    rPr.insertBefore(el, rPr.firstChild);
  }
  el.setAttributeNS(OOXML.W_NS, 'w:val', hex.replace('#', ''));
}

function ensureFont(doc: Document, rPr: Element, name: string): void {
  let el = getDirectChild(rPr, W.rFonts);
  if (!el) {
    el = doc.createElementNS(OOXML.W_NS, `w:${W.rFonts}`);
    rPr.insertBefore(el, rPr.firstChild);
  }
  el.setAttributeNS(OOXML.W_NS, 'w:ascii', name);
  el.setAttributeNS(OOXML.W_NS, 'w:hAnsi', name);
  el.setAttributeNS(OOXML.W_NS, 'w:cs', name);
}

/** @conformance ECMA-376 edition 5, Part 1 § 17.3.2.40 */
function applyRunProps(doc: Document, run: Element, add: AddRunProps | undefined, clearHighlight: boolean | undefined, explicit = false): void {
  if (!explicit && !add && !clearHighlight) return;
  const rPr = ensureRPr(doc, run);
  if (clearHighlight) clearHighlightProp(rPr);
  if (explicit || add?.bold !== undefined) ensureBoolProp(doc, rPr, W.b, add?.bold ?? false, explicit);
  if (explicit || add?.italic !== undefined) ensureBoolProp(doc, rPr, W.i, add?.italic ?? false, explicit);
  if (explicit || add?.strike !== undefined) ensureBoolProp(doc, rPr, W.strike, add?.strike ?? false, explicit);
  if (explicit) ensureBoolProp(doc, rPr, 'dstrike', false, true);
  if (explicit) ensureUnderline(doc, rPr, add?.underline || 'none');
  else if (add?.underline !== undefined) ensureUnderline(doc, rPr, add.underline);
  if (!add) return;
  if (add.highlight !== undefined) ensureHighlight(doc, rPr, add.highlight);
  if (add.fontSize !== undefined) ensureSz(doc, rPr, add.fontSize);
  if (add.color !== undefined) ensureColor(doc, rPr, add.color);
  if (add.fontName !== undefined) ensureFont(doc, rPr, add.fontName);
}

type ContainerSegment = {
  parent: Node;
  start: number;
  end: number;
};

function describeRunContainer(node: Node): string {
  if (node.nodeType !== 1) return node.nodeName;
  const el = node as Element;
  if (el.namespaceURI === OOXML.W_NS) return `w:${el.localName}`;
  return el.tagName;
}

function previewContainerText(text: string, start: number, end: number): string {
  const value = text.slice(start, end);
  return value.length <= 120 ? value : `${value.slice(0, 117)}...`;
}

function getContainerBoundaryError(
  runs: readonly TextRun[],
  startRunIdx: number,
  endRunIdx: number,
  start: number,
  end: number,
  fullText: string,
): SafeDocxError | null {
  const segments: ContainerSegment[] = [];
  let runStart = 0;

  for (let i = 0; i < runs.length; i++) {
    const run = runs[i]!;
    const runEnd = runStart + run.text.length;
    if (i >= startRunIdx && i <= endRunIdx) {
      const overlapStart = Math.max(start, runStart);
      const overlapEnd = Math.min(end, runEnd);
      if (overlapEnd > overlapStart) {
        const parent = run.r.parentNode;
        if (!parent) throw new Error('Run has no parent');
        const previous = segments.at(-1);
        if (previous?.parent === parent && previous.end === overlapStart) {
          previous.end = overlapEnd;
        } else {
          segments.push({ parent, start: overlapStart, end: overlapEnd });
        }
      }
    }
    runStart = runEnd;
  }

  if (segments.length <= 1) return null;

  const first = segments[0]!;
  const second = segments[1]!;
  const largest = segments.reduce((best, segment) =>
    segment.end - segment.start > best.end - best.start ? segment : best,
  );
  const boundaryOffset = first.end;
  const firstContainer = describeRunContainer(first.parent);
  const secondContainer = describeRunContainer(second.parent);
  const largestContainer = describeRunContainer(largest.parent);
  const preview = previewContainerText(fullText, largest.start, largest.end);
  const crossesRevision = segments.some(({ parent }) => {
    for (let node: Node | null = parent; node && node.nodeType === 1; node = node.parentNode) {
      const el = node as Element;
      if (isW(el, W.p)) break;
      if (isW(el, 'ins') || isW(el, W.del) || isW(el, 'moveTo') || isW(el, W.moveFrom)) return true;
    }
    return false;
  });

  return new SafeDocxError(
    'UNSAFE_CONTAINER_BOUNDARY',
    `Edit range [${start}, ${end}) crosses a container boundary at offset ${boundaryOffset} ` +
      `(${firstContainer} → ${secondContainer}). Largest contained sub-span: ` +
      `[${largest.start}, ${largest.end}) in ${largestContainer}, ${JSON.stringify(preview)}.`,
    crossesRevision
      ? 'Stop and review the existing revision. Editing inside it can make selective acceptance or rejection ambiguous. Limit the edit to unrevised text or resolve the revision first.'
      : `Retry with old_string limited to one container, such as the text in range ` +
      `[${largest.start}, ${largest.end}), or make separate edits on each side of offset ${boundaryOffset}.`,
  );
}

/** Refuse stale or inconsistent run endpoints before boundary splitting writes. */
function validateSiblingRange(start: Element, end: Element): void {
  if (!start.parentNode || !end.parentNode) throw new Error('Run has no parent');
  if (start.parentNode === end.parentNode) {
    for (let node: Node | null = start; node; node = node.nextSibling) {
      if (node === end) return;
    }
  }
  throw new SafeDocxError(
    'UNSAFE_CONTAINER_BOUNDARY',
    'Replacement range start and end runs are not reachable siblings',
  );
}

/**
 * Emit deletions at their original positions. Preserved objects and markers
 * close the segment so rejecting the edit restores the original order.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @see #1312
 */
function createDeletionSegmentBuilder(doc: Document, ctx?: RevisionContext) {
  let currentDeletion: Element | null = null;
  return {
    terminate(): void {
      currentDeletion = null;
    },
    removeRun(run: Element): void {
      const parent = run.parentNode;
      if (!parent) return;
      if (ctx && runCarriesDeletableContent(run)) {
        if (!currentDeletion) {
          currentDeletion = createRevisionContainer(doc, 'del', ctx);
          parent.insertBefore(currentDeletion, run);
        }
        parent.removeChild(run);
        currentDeletion.appendChild(prepareElementForDeletion(run));
      } else {
        parent.removeChild(run);
      }
    },
  };
}

export type ReplacementControls = {
  /** Explicit parts disable any omitted bold, italic, underline or strike. */
  formattingMode?: 'inherit' | 'explicit';
  /** Refuse to consume a live footnote or endnote anchor. */
  preserveReferences?: boolean;
  /**
   * `'new'` treats the formatting of the parts as belonging to the new text: a
   * tracked insertion then carries no record of a formatting change. Default
   * `'changed'` records how each part differs from the run it was modelled on.
   */
  partFormatting?: 'changed' | 'new';
};

/**
 * Replace a visible paragraph range while keeping tracked runs inside their
 * existing run container. In particular, edits wholly inside `w:hyperlink`
 * remain nested there, while cross-container ranges are refused before the
 * DOM is changed.
 *
 * Embedded content (`w:drawing`, `w:pict`, `w:object`, `w:contentPart`)
 * inside the replaced range is preserved as live runs: it contributes no
 * visible text, so no text match ever covers it and no text edit may delete
 * it. Tracked deletions around preserved content are emitted as in-place
 * segments so rejectChanges() restores the original content order exactly.
 * A comment's reference mark is preserved the same way, and zero-length
 * sibling markers inside the range (comment range start/end, a result-less
 * `w:fldSimple`, bookmarks) stay live where they are, with the deletion split
 * around them, so reject-all equals the original paragraph.
 *
 * Blanking the whole paragraph deletes its paragraph mark (tracked) or
 * removes the paragraph (untracked) only when nothing that renders or
 * anchors is left: embedded content, a bookmark or a comment range keeps the
 * paragraph in both modes, so accept-all of the tracked edit equals the
 * untracked edit and a bookmark never disappears.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 * @see #652
 * @see #741
 * @see #739
 * @see #1083
 * @see #1098
 */
export type ReplaceParagraphTextRangeOptions = ReplacementControls & {
  paragraphIsNumbered?: boolean;
  removeBookmarkedNumberedParagraph?: boolean;
};

/**
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.7
 */
export function replaceParagraphTextRange(
  p: Element,
  start: number,
  end: number,
  replacement: string | ReplacementPart[],
  ctx?: RevisionContext,
  options?: ReplaceParagraphTextRangeOptions,
): void {
  // Replace visible text in [start, end) in paragraph by operating on w:t nodes.
  // Strategy:
  // 1. Build concatenated visible text from visible runs (field-code aware).
  // 2. Map offsets to run index + offset.
  // 3. Split boundary runs so the replace range aligns to run boundaries.
  // 4. Remove the runs in range and insert new run(s) that clone formatting from the
  //    predominant run in the replaced span.
  const doc = p.ownerDocument;
  if (!doc) throw new Error('Paragraph has no ownerDocument');

  const runs = getParagraphRuns(p);
  const fullText = runs.map((r) => r.text).join('');
  if (start < 0 || end < start || end > fullText.length) {
    throw new Error(`Invalid range [${start}, ${end}) for paragraph length ${fullText.length}`);
  }

  let { startRunIdx, startOffset, endRunIdx, endOffset } = findOffsetInRuns(runs, start, end);
  // Text inserted right after a data-bound control goes into the run that
  // follows the control, so Word keeps it. Between two runs, text inserted
  // right before a control already lands in the run before it. At the start of
  // a paragraph there is no such run, and the edit is refused below.
  const nextRun = runs[startRunIdx + 1];
  if (start === end && nextRun && !nextRun.isFieldResult && startOffset === runs[startRunIdx]!.text.length
    && isRunDirectlyAfterDataBoundControl(runs[startRunIdx]!.r, nextRun.r)) {
    startRunIdx += 1;
    endRunIdx = startRunIdx;
    startOffset = 0;
    endOffset = 0;
  }
  const startRun = runs[startRunIdx]!;
  const endRun = runs[endRunIdx]!;

  // Word keeps a formatting change inside a data-bound control, also as a
  // tracked deletion and insertion of the same text, but not new text.
  const newText = typeof replacement === 'string' ? replacement : replacement.map((part) => part.text).join('');
  if (newText !== fullText.slice(start, end)) {
    for (const run of runs.slice(startRunIdx, endRunIdx + 1)) {
      assertOutsideDataBoundControl(run.r.parentNode);
    }
  }

  const containerBoundaryError = getContainerBoundaryError(
    runs,
    startRunIdx,
    endRunIdx,
    start,
    end,
    fullText,
  );
  if (containerBoundaryError) throw containerBoundaryError;
  validateSiblingRange(startRun.r, endRun.r);

  // Zero-width content at either boundary stays outside the split runs.
  if (options?.preserveReferences) {
    const notes = buildParagraphIndex(p, { skipTrackedDeletions: true }).nodes
      .filter(n => (n.kind === 'footnote-reference' || n.kind === 'endnote-reference')
        && start < n.visibleStart && n.visibleStart < end)
      .map(n => `${n.kind === 'footnote-reference' ? 'footnote' : 'endnote'} ${n.element.getAttributeNS(OOXML.W_NS, 'id') ?? '?'}`);
    if (notes.length) {
      throw new SafeDocxError(
        'REFERENCE_IN_REPLACEMENT_RANGE',
        `Replacement would remove ${notes.join(', ')}.`,
        'Limit each replacement to text on one side of the reference. Review existing revisions before splitting an edit.',
      );
    }
  }

  // A cached result may span many runs, but every touched run must belong to
  // the same complex field. Moving ordinary text, a field marker, or another
  // field's result across a fldChar boundary would change document semantics.
  const spanRuns = runs.slice(startRunIdx, endRunIdx + 1);
  const fieldRuns = spanRuns.filter((run) => run.isFieldResult);
  if (fieldRuns.length > 0) {
    const fieldIds = new Set(fieldRuns.map((run) => run.fieldResultId));
    const containsInlineFieldMarker = fieldRuns.some((run) =>
      getDirectContentElements(run.r).some((el) => isW(el, W.fldChar)),
    );
    const isOneCompleteResultSpan =
      fieldRuns.length === spanRuns.length &&
      [...fieldIds].every((fieldId) => typeof fieldId === 'number') &&
      fieldIds.size === 1 &&
      !containsInlineFieldMarker;

    if (!isOneCompleteResultSpan) {
      const instructions = new Set(
        fieldRuns
          .map((run) => run.fieldInstruction?.split(/\s+/u)[0])
          .filter((instruction): instruction is string => !!instruction),
      );
      const fieldLabel = instructions.size === 1
        ? `${[...instructions][0]} field result`
        : 'complex field result';
      throw new SafeDocxError(
        'UNSUPPORTED_EDIT',
        `Edit crosses the boundary of a ${fieldLabel}; cached-result edits must stay inside one field.`,
        'Narrow old_string so the changed range is entirely inside one cached field result.',
      );
    }
  }

  // Pick a template run from the span: the run with the largest overlap by visible character count.
  let templateRun: Element = startRun.r;
  let best = -1;
  for (let i = startRunIdx; i <= endRunIdx; i++) {
    const r = runs[i]!;
    const runStart = i === startRunIdx ? startOffset : 0;
    const runEnd = i === endRunIdx ? endOffset : r.text.length;
    const overlap = Math.max(0, runEnd - runStart);
    if (overlap > best) {
      best = overlap;
      templateRun = r.r;
    }
  }

  const parts: ReplacementPart[] = typeof replacement === 'string' ? [{ text: replacement }] : replacement;
  const symbolSources = replacementSymbolSources(runs, start, end, parts.map((part) => part.text).join(''));

  // Split boundary runs so we can remove whole runs cleanly.
  //
  // Zero-length content at a range boundary — a result-less field's markers,
  // a note reference, a proofing mark — that shares a run with the matched
  // text stays outside the range: the caller's match never covered it. So a
  // boundary run is split even when the range starts at its first visible
  // character or ends at its last one, whenever zero-length content sits at
  // that edge, and a split puts content exactly at the offset on the side
  // away from the range (issue #1096). Only content between the first and
  // last matched characters is removed with the text (issue #1082).
  let rangeStartRunEl: Element = startRun.r;
  let rangeEndRunEl: Element = endRun.r;

  const splitStart = (run: Element): Element =>
    splitRunAtVisibleOffset(run, startOffset, 'left').right;
  const splitEnd = (run: Element): Element =>
    splitRunAtVisibleOffset(run, endOffset, 'right').left;
  const needsStartSplit = startOffset > 0 || runStartsWithZeroLengthContent(startRun.r);
  const needsEndSplit = endOffset < endRun.text.length || runEndsWithZeroLengthContent(endRun.r);

  if (startRunIdx === endRunIdx) {
    // Single-run replacement: split end first, then start.
    if (needsEndSplit) {
      rangeStartRunEl = splitEnd(rangeStartRunEl);
      rangeEndRunEl = rangeStartRunEl;
    }
    if (needsStartSplit) {
      rangeStartRunEl = splitStart(rangeStartRunEl);
      rangeEndRunEl = rangeStartRunEl;
    }
  } else {
    // Multi-run replacement: split start then end.
    if (needsStartSplit) rangeStartRunEl = splitStart(rangeStartRunEl);
    if (needsEndSplit) rangeEndRunEl = splitEnd(rangeEndRunEl);
  }

  const containers = containersWithContent(p);
  const pendingDeletions = new Set([W.del, W.moveFrom].flatMap((name) => Array.from(p.getElementsByTagNameNS(OOXML.W_NS, name))));
  const parent = rangeStartRunEl.parentNode;
  if (!parent) throw new Error('Run has no parent');
  if (rangeEndRunEl.parentNode !== parent) {
    throw new Error('Container boundary changed while splitting replacement runs');
  }

  const insertBeforeNode = rangeEndRunEl.nextSibling;

  // Remove runs in [rangeStartRunEl, rangeEndRunEl] inclusive (only w:r elements).
  //
  // Embedded content (w:drawing / w:pict / w:object / w:contentPart) has zero
  // visible text length, so the text match the caller approved never covered
  // it. It must survive the replacement as live content (issue #739): an
  // embedded-only run stays in place untouched, and embedded content
  // co-resident with replaced text is split into its own run at the same
  // relative position before the text is removed. Without this, an
  // embedded-only run would be detached here but never recorded
  // (getRunVisibleLength returns 0 for it), so neither the tracked nor the
  // clean branch could re-emit it.
  //
  // When embedded content is preserved, tracked deletions are emitted as
  // IN-PLACE SEGMENTS — one w:del per contiguous stretch of removed text,
  // inserted at that stretch's original position — instead of one terminal
  // w:del after the range. A single terminal w:del would make rejectChanges()
  // restore the removed text AFTER the preserved object, permanently
  // reordering content the user never touched. When no embedded content is
  // involved the historical single-deletion emission is kept unchanged.
  //
  // Zero-length markers that are siblings of the removed runs — comment range
  // markers (w:commentRangeStart / w:commentRangeEnd), a result-less
  // w:fldSimple, bookmarks — are never removed, but a single terminal w:del
  // would still move the removed text past them, so reject-all would restore
  // the text on the wrong side of each marker (issue #1083). They take the
  // in-place segment emission too, and each one closes the open segment.
  let rangeContainsEmbeddedContent = false;
  for (let node: Node | null = rangeStartRunEl; node; node = node.nextSibling) {
    if (
      node.nodeType === 1 &&
      (!isW(node as Element, W.r) || getEmbeddedContentElements(node as Element).length > 0)
    ) {
      rangeContainsEmbeddedContent = true;
    }
    if (node === rangeEndRunEl) break;
  }

  const removedRuns: Element[] = [];
  let preservedEmbeddedContent = false;

  if (!rangeContainsEmbeddedContent) {
    let cur: Node | null = rangeStartRunEl;
    while (cur) {
      const nextNode: Node | null = cur.nextSibling as Node | null;
      if (cur.nodeType === 1 && isW(cur as Element, W.r)) {
        const runEl = cur as Element;
        runEl.parentNode?.removeChild(runEl);
        if (runCarriesDeletableContent(runEl)) {
          removedRuns.push(runEl);
        }
      }
      if (cur === rangeEndRunEl) break;
      cur = nextNode;
    }
  } else {
    const deletionSegments = createDeletionSegmentBuilder(doc, ctx);

    // Split a run holding both text and embedded content into consecutive
    // homogeneous runs (formatting cloned), inserted at the run's position in
    // original child order, so both the preserved content and the removed
    // text keep their exact relative positions.
    const splitMixedRun = (runEl: Element): Array<{ el: Element; embedded: boolean }> => {
      const parentNode = runEl.parentNode;
      if (!parentNode) throw new Error('Run has no parent');
      const pieces: Array<{ el: Element; embedded: boolean }> = [];
      let currentPiece: { el: Element; embedded: boolean } | null = null;
      for (const child of Array.from(runEl.childNodes)) {
        if (child.nodeType === 1 && isW(child as Element, W.rPr)) continue;
        const embedded = isEmbeddedContentElement(child);
        if (!currentPiece || currentPiece.embedded !== embedded) {
          currentPiece = { el: cloneRunFormattingOnly(doc, runEl), embedded };
          pieces.push(currentPiece);
        }
        currentPiece.el.appendChild(child);
      }
      for (const piece of pieces) parentNode.insertBefore(piece.el, runEl);
      parentNode.removeChild(runEl);
      return pieces;
    };

    let cur: Node | null = rangeStartRunEl;
    while (cur) {
      const nextNode: Node | null = cur.nextSibling as Node | null;
      const atRangeEnd = cur === rangeEndRunEl;
      if (cur.nodeType === 1 && !isW(cur as Element, W.r)) {
        // A sibling marker stays where it is; the next removed run opens a
        // new w:del after it (issue #1083).
        deletionSegments.terminate();
      } else if (cur.nodeType === 1) {
        const runEl = cur as Element;
        const embeddedContent = getEmbeddedContentElements(runEl);
        if (embeddedContent.length === 0) {
          deletionSegments.removeRun(runEl);
        } else if (!runCarriesDeletableContent(runEl)) {
          // Embedded-only run: the replaced text lives entirely in sibling
          // runs. Leave it in the paragraph as-is. A run that also holds a
          // w:sym is mixed, not embedded-only: the split below keeps the
          // embedded content live and deletes the symbol with the range.
          preservedEmbeddedContent = true;
          deletionSegments.terminate();
        } else {
          for (const piece of splitMixedRun(runEl)) {
            if (piece.embedded) {
              preservedEmbeddedContent = true;
              deletionSegments.terminate();
            } else {
              deletionSegments.removeRun(piece.el);
            }
          }
        }
      }
      if (atRangeEnd) break;
      cur = nextNode;
    }
  }

  // Build replacement runs using the same formatting/template logic as the legacy path.
  const replacementRuns: Element[] = [];
  let replacementOffset = 0;
  for (const part of parts) {
    const tmpl = part.templateRun ?? templateRun;
    const sourceRPr = getDirectChild(tmpl, W.rPr);
    const sourceRPrSignature = rPrComparableSignature(sourceRPr);
    const newRun = cloneRunFormattingOnly(doc, tmpl);
    applyRunProps(doc, newRun, part.addRunProps, part.clearHighlight, options?.formattingMode === 'explicit');
    const newRPr = getDirectChild(newRun, W.rPr);
    const hasExplicitFormattingMutation = options?.formattingMode === 'explicit' || !!part.addRunProps || !!part.clearHighlight;
    if (ctx && options?.partFormatting !== 'new' && hasExplicitFormattingMutation && rPrComparableSignature(newRPr) !== sourceRPrSignature) {
      ensureRPr(doc, newRun).appendChild(buildRPrChangeElement(getSnapshotRPr(doc, sourceRPr), ctx));
    }
    const partOffset = replacementOffset;
    replacementOffset += part.text.length;
    appendTextToRun(
      doc,
      newRun,
      part.text,
      part.preserveXmlSpace,
      symbolSources && ((index) => symbolSources[partOffset + index] ?? null),
    );
    if (getRunVisibleLength(newRun) > 0) {
      replacementRuns.push(newRun);
    }
  }

  const paragraphIsNumbered = !!options?.removeBookmarkedNumberedParagraph && (options.paragraphIsNumbered ?? hasDirectParagraphNumbering(p));

  if (ctx) {
    if (removedRuns.length > 0) {
      const deletion = createRevisionContainer(doc, 'del', ctx);
      for (const removedRun of removedRuns) {
        deletion.appendChild(prepareElementForDeletion(removedRun));
      }
      parent.insertBefore(deletion, insertBeforeNode);
    }

    if (replacementRuns.length > 0) {
      const insertion = createRevisionContainer(doc, 'ins', ctx);
      for (const replacementRun of replacementRuns) {
        insertion.appendChild(replacementRun);
      }
      parent.insertBefore(insertion, insertBeforeNode);
    }

    // Only delete the paragraph mark when the edit leaves nothing live behind.
    // Preserved embedded content keeps the paragraph meaningful, and merging
    // it into the following paragraph on accept would move the image the user
    // never touched (issue #739). Range markers the paragraph still carries —
    // a bookmark (for unnumbered paragraphs), a comment anchor — keep it the
    // same way: accepting a deleted mark would merge the comment's markers into
    // the next paragraph, or drop a bookmark whose whole content was deleted
    // and with it a cross-reference target, while the untracked edit below
    // keeps the paragraph with its markers. When explicitly removing numbered paragraphs, local bookmarks
    // do not keep the paragraph alive so an empty numbered heading does not
    // survive as a bare section label (#1222). Tracked and clean must agree on
    // whether the paragraph survives, so this asks the same question
    // removeBlankedParagraph asks (issue #1098).
    if (
      start === 0 && end === fullText.length && replacementRuns.length === 0 && !preservedEmbeddedContent &&
      isParagraphInertAfterBlanking(p, true, paragraphIsNumbered && !hasSpanningBookmarks(p), pendingDeletions) &&
      !isRequiredTableCellParagraph(p) &&
      !(getDirectChild(p, W.pPr) && getDirectChild(getDirectChild(p, W.pPr)!, W.sectPr))
    ) {
      addParagraphMarkDeletion(p, ctx);
    }
  } else {
    for (const replacementRun of replacementRuns) {
      parent.insertBefore(replacementRun, insertBeforeNode);
    }
  }

  cleanupEmptyRuns(parent);
  // Accepting a tracked edit removes a link or another author's insertion that it emptied, so this does too.
  removeEmptiedContainers(containers);

  // Untracked counterpart of the paragraph-mark deletion above: with no
  // revision for a clean save to resolve, the emptied paragraph is removed
  // here so it cannot survive as a bare list label (issue #740, #1222).
  if (!ctx && start === 0 && end === fullText.length && replacementRuns.length === 0 && !preservedEmbeddedContent) {
    removeBlankedParagraph(p, paragraphIsNumbered);
  }
}

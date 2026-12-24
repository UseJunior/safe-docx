import {
  DocxDocument,
  OOXML,
  assertSafeZipEntryNames,
  buildParagraphIndex,
  W,
  ZIP_EPOCH,
  computeContentFingerprint,
  extractAnnotationRunFormatting,
  extractEffectiveRunFormatting,
  parseRelationshipEntries,
  parseThemeXml,
  parseXml,
  type RunFormatting,
  type StylesModel,
  type ThemeModel,
} from '@usejunior/docx-core';
import JSZip from 'jszip';
import { sha256 } from './hash.js';
import { DocxMarkdocError } from './errors.js';
import { anchorSelectedStories, selectedStories } from './story-inventory.js';
import type { AnnotationAnchor, AnnotationParagraph, AnnotationRun, AnnotationRunStyle, CanonicalAnnotation, ImportedContentControls, ImportResult } from './types.js';
import { contentControlDetail, hasContentControl, paragraphContentControls } from './content-controls.js';
import { crossReferenceAttributes, documentBookmarkTargets, paragraphCrossReferences, type BookmarkTarget, type ParagraphCrossReference } from './xref.js';
import type { ImportedCrossReferences } from './types.js';

function escapeText(text: string): string {
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/\\/g, '\\\\')
    .replace(/([`*_~\[\]{}<>#!])/g, '\\$1')
    .replace(/^(\d+)([.)])/, '$1\\$2')
    .replace(/^([-+])(?=\s|$)/, '\\$1')
    // Escaping the first hyphen prevents a thematic break; no nested escaper.
    .replace(/^(-{3,})$/, '\\$1')
    // Keep OOXML tabs and explicit line breaks inside one CommonMark line.
    // At Markdown line boundaries the parser discards adjacent horizontal
    // whitespace before character references are materialized.
    .replace(/\t/g, '&#9;')
    .replace(/\n/g, '&#10;');
  // The parser discards white space at block boundaries, and not only spaces:
  // no-break and other Unicode spaces go too (#2092). Character references
  // survive parsing as text, so preserve source-significant spaces without
  // introducing a second representation or raw OOXML.
  const encoded = (spaces: string): string => Array.from(spaces, (space) => `&#${space.codePointAt(0)};`).join('');
  return escaped.replace(/^\s+/u, encoded).replace(/\s+$/u, encoded);
}

/**
 * A paragraph's text with each REF field's cached result wrapped in an
 * `{% xref %}` tag. The text projection of the result is the paragraph's
 * text unchanged, so its fingerprint and offsets stay those of the source.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1260
 */
function textWithCrossReferences(text: string, references: readonly ParagraphCrossReference[]): string {
  if (references.length === 0) return escapeText(text);
  const parts: string[] = [];
  let offset = 0;
  for (const reference of references) {
    if (reference.start > offset) parts.push(escapeText(text.slice(offset, reference.start)));
    parts.push(`{% xref ${crossReferenceAttributes(reference.reference)} %}${escapeText(reference.text)}{% /xref %}`);
    offset = reference.end;
  }
  if (offset < text.length) parts.push(escapeText(text.slice(offset)));
  return parts.join('');
}

/**
 * Escape a value for a double-quoted Markdoc string literal. Markdoc strings
 * are not HTML: entity references pass through verbatim, so `&`, `<`, and `>`
 * must stay raw and only the backslash and the delimiter are escaped.
 *
 * @see #956
 */
function escapeAttribute(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * The canonical style of one annotation body run, read from the run's
 * resolved formatting (`extractAnnotationRunFormatting`, the same resolution
 * docx-core uses for comment and footnote `tagged_text`). It keeps exactly what
 * the `tagged_text` tags carried: bold, italic and underline when on, the
 * highlight value, a six-digit colour and the size declared above the document
 * defaults. A declared font name has no canonical form, so it fails closed.
 *
 * Annotation import used to re-parse `tagged_text`, whose run text is not
 * escaped: the characters `<b>` typed in a comment and a generated `<b>` tag
 * were the same string, so literal tag text became formatting and vanished.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1637
 */
function annotationRunStyle(formatting: RunFormatting, annotationId: string): AnnotationRunStyle {
  const style: AnnotationRunStyle = {};
  const fontName = formatting.fontName || null;
  const rawColor = formatting.colorHex && formatting.colorHex !== 'auto' ? formatting.colorHex : null;
  const rawSize = formatting.fontSizePt !== null && formatting.fontSizePt !== 0 ? formatting.fontSizePt : null;
  if (fontName !== null || rawColor !== null || rawSize !== null) {
    if (fontName !== null) throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} uses unsupported font metadata.`, { annotationId, fontName });
    const size = rawSize !== null && /^[0-9]+(?:\.[0-9]+)?$/u.test(String(rawSize)) ? rawSize : null;
    if (size !== null) {
      const halfPoints = size * 2;
      if (!Number.isInteger(halfPoints) || halfPoints <= 0) throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} has an unsupported font size.`, { annotationId, fontSizePt: size });
      style.fontSizeHalfPoints = halfPoints;
    }
    const color = rawColor !== null && /^[0-9A-Fa-f]{6}$/u.test(rawColor) ? rawColor.toUpperCase() : null;
    if (color !== null) style.color = color;
    if (color === null && size === null) throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} has an unsupported font declaration.`, { annotationId, ...(rawColor !== null ? { color: rawColor } : {}), ...(rawSize !== null ? { fontSizePt: rawSize } : {}) });
  }
  if (formatting.bold === true) style.bold = true;
  if (formatting.italic === true) style.italic = true;
  if (formatting.underline === true) style.underline = true;
  if (typeof formatting.highlightVal === 'string') style.highlight = formatting.highlightVal as AnnotationRunStyle['highlight'];
  return style;
}

/**
 * Mark the runs that make up each REF field's cached result, splitting a run
 * at a field boundary, so the note or comment body keeps its cross-references.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1260
 */
function withCrossReferences(runs: AnnotationRun[], references: readonly ParagraphCrossReference[]): AnnotationRun[] {
  if (references.length === 0) return runs;
  const result: AnnotationRun[] = [];
  let offset = 0;
  for (const run of runs) {
    const runStart = offset;
    const runEnd = offset + run.text.length;
    const cuts = [...new Set([runStart, runEnd, ...references.flatMap((reference) => [reference.start, reference.end])
      .filter((cut) => cut > runStart && cut < runEnd)])].sort((left, right) => left - right);
    for (let index = 0; index + 1 < cuts.length; index += 1) {
      const start = cuts[index]!;
      const end = cuts[index + 1]!;
      const ordinal = references.findIndex((reference) => reference.start <= start && end <= reference.end);
      const reference = ordinal === -1 ? undefined : references[ordinal]!;
      result.push({
        ...run,
        text: run.text.slice(start - runStart, end - runStart),
        ...(reference ? { crossReference: { ...reference.reference, field: ordinal } } : {}),
      });
    }
    offset = runEnd;
  }
  return result;
}

/**
 * A source run's small caps as the canonical run keeps it: `true` when it is
 * on, whether set directly or through a style, `false` when it is off but the
 * run turns it off directly or its own character style chain would turn it on
 * outside this paragraph (small caps is a toggle, so a paragraph style that
 * also sets it cancels it, and projection keeps the character style but not
 * the paragraph), and undefined otherwise. It is read from the run itself, not
 * from `tagged_text`, whose tags cannot be told apart from the same
 * characters typed as text.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.33
 * @see https://github.com/UseJunior/safe-docx/issues/1622
 */
function runSmallCaps(run: Element, paragraph: AnnotationParagraphContext, styles: StylesModel, theme: ThemeModel): boolean | undefined {
  const effective = extractEffectiveRunFormatting({ run, paragraphPPr: paragraph.pPr, paragraphStyleId: paragraph.styleId, styles, theme }).smallCaps === true;
  const rPr = Array.from(run.childNodes).find((node): node is Element => node.nodeType === 1
    && (node as Element).namespaceURI === OOXML.W_NS && (node as Element).localName === W.rPr);
  const direct = rPr ? Array.from(rPr.childNodes).some((node) => node.nodeType === 1
    && (node as Element).namespaceURI === OOXML.W_NS && (node as Element).localName === W.smallCaps) : false;
  if (effective) return true;
  if (direct) return false;
  const withoutParagraph = extractEffectiveRunFormatting({ run, paragraphPPr: null, paragraphStyleId: null, styles, theme }).smallCaps === true;
  return withoutParagraph ? false : undefined;
}

/** A source annotation paragraph's own `w:pPr` and `w:pStyle` value, the context its runs' formatting resolves in. */
type AnnotationParagraphContext = { pPr: Element | null; styleId: string | null };

function annotationParagraphContext(paragraph: Element): AnnotationParagraphContext {
  const ownChild = (parent: Element, localName: string): Element | null => Array.from(parent.childNodes)
    .find((node): node is Element => node.nodeType === 1
      && (node as Element).namespaceURI === OOXML.W_NS && (node as Element).localName === localName) ?? null;
  const pPr = ownChild(paragraph, W.pPr);
  const pStyle = pPr ? ownChild(pPr, W.pStyle) : null;
  const styleId = pStyle ? (pStyle.getAttributeNS(OOXML.W_NS, W.val) || pStyle.getAttribute('w:val') || null) : null;
  return { pPr, styleId };
}

/**
 * Whether a run holds a note's or comment's number mark and no text. Text that
 * shares a run with the mark is part of the note, and is imported (#2081).
 * Blanks alone, no-break spaces too, belong to the mark, as in docx-core's
 * `isMarkRun`: compile keeps them in a comment's mark run, so importing them
 * would add one at every round.
 */
function isMarkRunWithoutText(run: Element, marker: 'annotationRef' | 'footnoteRef'): boolean {
  return run.getElementsByTagNameNS(OOXML.W_NS, marker).length > 0
    && Array.from(run.getElementsByTagNameNS(OOXML.W_NS, W.t)).every((text) => (text.textContent ?? '').trim() === '');
}

/**
 * The canonical body of one comment or footnote, read run by run from its
 * source paragraphs: text from `w:t`, formatting from each run's resolved
 * properties. Nothing is read back from `tagged_text`, so text that looks like
 * a formatting tag stays text.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1637
 */
function bodyFromParagraphs(
  paragraphs: ReadonlyArray<unknown>,
  container: Element,
  annotationId: string,
  marker: 'annotationRef' | 'footnoteRef',
  hyperlinks: ReadonlyMap<Element, string>,
  bookmarks: ReadonlyMap<string, BookmarkTarget>,
  report: ImportedCrossReferences,
  styles: StylesModel,
  theme: ThemeModel,
): AnnotationParagraph[] {
  if (paragraphs.length === 0) throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} has no admitted paragraphs.`, { annotationId });
  const sourceParagraphs = Array.from(container.getElementsByTagNameNS(OOXML.W_NS, W.p)) as Element[];
  if (sourceParagraphs.length !== paragraphs.length) {
    throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} paragraphs do not match its definition.`, { annotationId });
  }
  return sourceParagraphs.map((sourceParagraph) => {
    const { references, unsupported } = paragraphCrossReferences(sourceParagraph, { bookmarks });
    for (const item of unsupported) report.keptAsText.push({ location: annotationId, instruction: item.instruction, reason: item.reason });
    const context = annotationParagraphContext(sourceParagraph);
    const runs: AnnotationRun[] = [];
    for (const run of Array.from(sourceParagraph.getElementsByTagNameNS(OOXML.W_NS, W.r)) as Element[]) {
      if (isMarkRunWithoutText(run, marker)) continue;
      const text = Array.from(run.getElementsByTagNameNS(OOXML.W_NS, W.t)).map((node) => (node as Element).textContent ?? '').join('');
      if (!text) continue;
      const formatting = extractAnnotationRunFormatting({ run, paragraphPPr: context.pPr, paragraphStyleId: context.styleId, styles, theme });
      const rStyle = Array.from(run.getElementsByTagNameNS(OOXML.W_NS, W.rStyle))[0] as Element | undefined;
      const styleId = rStyle?.getAttributeNS(OOXML.W_NS, W.val) ?? rStyle?.getAttribute('w:val') ?? undefined;
      const size = Array.from(run.getElementsByTagNameNS(OOXML.W_NS, 'sz'))[0] as Element | undefined;
      const rawSize = size?.getAttributeNS(OOXML.W_NS, W.val) ?? size?.getAttribute('w:val') ?? undefined;
      const fontSizeHalfPoints = rawSize && /^\d+$/u.test(rawSize) ? Number(rawSize) : undefined;
      const parent = run.parentNode as Element | null;
      const hyperlink = parent?.nodeType === 1 && parent.namespaceURI === OOXML.W_NS
        && parent.localName === W.hyperlink ? parent : undefined;
      const hyperlinkDestination = hyperlink ? hyperlinks.get(hyperlink) : undefined;
      const smallCaps = runSmallCaps(run, context, styles, theme);
      const style: AnnotationRunStyle = {
        ...annotationRunStyle(formatting, annotationId),
        ...(styleId ? { styleId } : {}),
        ...(fontSizeHalfPoints ? { fontSizeHalfPoints } : {}),
        ...(smallCaps !== undefined ? { smallCaps } : {}),
      };
      runs.push({
        text,
        ...(Object.keys(style).length ? { style } : {}),
        ...(hyperlinkDestination ? { hyperlink: { destination: hyperlinkDestination } } : {}),
      });
    }
    if (references.length > 0 && runs.map((run) => run.text).join('') !== buildParagraphIndex(sourceParagraph).text) {
      // The note's text does not line up with its fields: keep them as text, which compile then refuses to rewrite.
      for (const reference of references) report.keptAsText.push({ location: annotationId, instruction: reference.instruction, reason: 'unaligned-text' });
      return { runs };
    }
    report.restored += references.length;
    return { runs: withCrossReferences(runs, references) };
  });
}

/**
 * Complex-script twins of admitted run properties (`w:szCs`, `w:bCs`,
 * `w:iCs`). They format only complex-script text, so on a run without any they
 * change nothing and are admitted; the generator writes `w:bCs`/`w:iCs` beside
 * every `w:b`/`w:i`.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.39
 */
const COMPLEX_SCRIPT_TWINS: ReadonlySet<string> = new Set(['szCs', 'bCs', 'iCs']);

/**
 * Characters that may be laid out as complex script, where a complex-script
 * twin would apply: right-to-left scripts (Hebrew, Arabic, Syriac, Thaana, NKo
 * and the supplementary right-to-left blocks), the Indic scripts, and the
 * Southeast and Central Asian scripts (Thai, Lao, Tibetan, Myanmar, Khmer,
 * Mongolian, Tai, Balinese and their neighbours). Deliberately broad: a run
 * holding any of them keeps the twin unadmitted, so import fails closed rather
 * than dropping formatting that would show.
 */
const COMPLEX_SCRIPT_TEXT = /[\u0590-\u08FF\u0900-\u0DFF\u0E00-\u0FFF\u1000-\u109F\u1780-\u18AF\u1900-\u1AAF\u1B00-\u1C4F\uA800-\uABFF\uFB1D-\uFDFF\uFE70-\uFEFF\u{10800}-\u{10FFF}\u{11000}-\u{11FFF}\u{1E800}-\u{1EFFF}]/u;

/**
 * Drop the space run that Word, `add_footnote`, and generation put between a
 * note's number and its text. It is part of the note's presentation, not of
 * its body: compile writes it again when it re-emits the note, so keeping it
 * in the body would double it on every round trip. Only a run holding exactly
 * one space, the first text after the `w:footnoteRef` mark, is that separator,
 * or the first space after the mark when the mark shares a run with the text
 * (#2081).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.13
 */
function withoutMarkSeparatorSpace(body: AnnotationParagraph[], footnoteElement: Element): AnnotationParagraph[] {
  const firstParagraph = footnoteElement.getElementsByTagNameNS(OOXML.W_NS, W.p).item(0);
  if (!firstParagraph) return body;
  const runs = Array.from(firstParagraph.getElementsByTagNameNS(OOXML.W_NS, W.r)) as Element[];
  const markIndex = runs.findIndex((run) => isMarkRunWithoutText(run, 'footnoteRef'));
  // A tab in place of the space (create's footnoteFormat numberSeparator "tab") is the separator; it reads as no text,
  // so the body's own leading text, whatever it is, stays.
  if (markIndex !== -1 && runs[markIndex + 1] && isMarkSeparatorTabRun(runs[markIndex + 1]!, runs[markIndex]!)) return body;
  const sharedText = markIndex === -1 ? textRightAfterMark(runs) : undefined;
  const firstText = runs.slice(markIndex + 1).find((run) => run.getElementsByTagNameNS(OOXML.W_NS, W.t).length > 0);
  const separatorText = firstText ? Array.from(firstText.getElementsByTagNameNS(OOXML.W_NS, W.t)).map((t) => (t as Element).textContent ?? '').join('') : '';
  const leading = body[0]?.runs[0];
  const separated = markIndex === -1 ? sharedText?.startsWith(' ') : separatorText === ' ';
  if (!separated || !leading?.text.startsWith(' ')) return body;
  const rest = leading.text.slice(1);
  const runsAfter = rest ? [{ ...leading, text: rest }, ...body[0]!.runs.slice(1)] : body[0]!.runs.slice(1);
  return [{ ...body[0]!, runs: runsAfter }, ...body.slice(1)];
}

/** The text that follows the number mark in the mark's own run, when no text stands before the mark. */
function textRightAfterMark(runs: Element[]): string | undefined {
  const texts = (run: Element) => Array.from(run.getElementsByTagNameNS(OOXML.W_NS, W.t));
  const markRun = runs.find((run) => run.getElementsByTagNameNS(OOXML.W_NS, 'footnoteRef').length > 0);
  if (!markRun || runs.slice(0, runs.indexOf(markRun)).some((run) => texts(run).length > 0)) return undefined;
  const content = Array.from(markRun.childNodes).filter((node): node is Element => node.nodeType === 1 && (node as Element).localName !== W.rPr);
  return content[0]?.localName === 'footnoteRef' && content[1]?.localName === W.t ? content[1].textContent ?? undefined : undefined;
}

/**
 * Whether `run` is a tab separator run of a note: the run right after the
 * note's `w:footnoteRef` mark run in its first paragraph (`markRun`, its
 * previous element sibling), holding one `w:tab` and nothing else but run
 * properties, which `create` writes in place of the space when the style
 * profile asks for a tab after the number (#1784). Any other tab in a note is
 * not admitted.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.13
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
 */
function isMarkSeparatorTabRun(run: Element, markRun: Element): boolean {
  if (run.namespaceURI !== OOXML.W_NS || run.localName !== W.r) return false;
  let previous = run.previousSibling;
  while (previous && previous.nodeType !== 1) previous = previous.previousSibling;
  if (previous !== markRun) return false;
  const content = (Array.from(run.childNodes).filter((child) => child.nodeType === 1) as Element[]).filter((child) => !(child.namespaceURI === OOXML.W_NS && child.localName === W.rPr));
  return content.length === 1 && content[0]!.namespaceURI === OOXML.W_NS && content[0]!.localName === W.tab;
}

/** Whether `tab` is the only content of a note's tab separator run ({@link isMarkSeparatorTabRun}) in `container`'s first paragraph. */
function isAdmittedMarkSeparatorTab(tab: Element, container: Element, marker: 'annotationRef' | 'footnoteRef'): boolean {
  if (marker !== 'footnoteRef') return false;
  const run = tab.parentNode as Element | null;
  const paragraph = run?.parentNode as Element | null;
  if (!run || !paragraph || paragraph !== container.getElementsByTagNameNS(OOXML.W_NS, W.p).item(0)) return false;
  const runs = Array.from(paragraph.getElementsByTagNameNS(OOXML.W_NS, W.r)) as Element[];
  const markRun = runs.find((candidate) => isMarkRunWithoutText(candidate, 'footnoteRef'));
  return markRun !== undefined && isMarkSeparatorTabRun(run, markRun);
}

function assertNamedStyle(styles: StylesModel, styleId: string, annotationId: string): void {
  const seen = new Set<string>();
  let current: string | null = styleId;
  while (current) {
    if (seen.has(current)) throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} uses cyclic run style ${styleId}.`, { annotationId, styleId, reason: 'cyclic-style' });
    seen.add(current);
    const style = styles.byId.get(current);
    if (!style) throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} references missing run style ${current}.`, { annotationId, styleId: current, reason: 'missing-style' });
    if (style.styleType !== 'character') throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} references non-character run style ${current}.`, { annotationId, styleId: current, styleType: style.styleType, reason: 'non-character-style' });
    current = style.basedOn;
  }
}

/**
 * The only complex fields an annotation body may hold are REF fields (a
 * generated cross-reference in a footnote); they import as `{% xref %}` tags
 * over their cached result text (#1260). Any other field, a nested field, a
 * second separator, instruction text in a result, or a field left open stays
 * unsupported.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.51
 * @see https://github.com/UseJunior/safe-docx/issues/1236
 */
function assertOnlyReferenceFields(container: Element, annotationId: string): void {
  // The field's phase: its instruction (begin → separate), then its result (separate → end).
  let field: { instruction: string; phase: 'instruction' | 'result' } | null = null;
  const unsupported = (element: string, detail: string) => new DocxMarkdocError(
    'ANNOTATION_IMPORT_UNSUPPORTED',
    `Annotation ${annotationId} contains unsupported ${element} (${detail}).`,
    { annotationId, element, reason: 'unsupported-field' },
  );
  const assertReference = (instruction: string) => {
    if (instruction.trim().split(/\s+/u)[0] !== 'REF') throw unsupported('w:fldChar', `a field other than REF: ${instruction.trim()}`);
  };
  for (const node of Array.from(container.getElementsByTagNameNS(OOXML.W_NS, '*'))) {
    const element = node as Element;
    if (element.localName === 'instrText') {
      // Instruction text outside a field's instruction is ordinary text to Word (§ 17.16.23), which the
      // annotation reader would drop, so it is refused rather than lost.
      if (field?.phase !== 'instruction') throw unsupported('w:instrText', 'outside a field instruction');
      field.instruction += element.textContent ?? '';
    } else if (element.localName === 'fldChar') {
      const type = element.getAttributeNS(OOXML.W_NS, 'fldCharType') ?? element.getAttribute('w:fldCharType');
      if (type === 'begin' && field === null) {
        field = { instruction: '', phase: 'instruction' };
      } else if (type === 'separate' && field?.phase === 'instruction') {
        assertReference(field.instruction);
        field.phase = 'result';
      } else if (type === 'end' && field !== null) {
        if (field.phase === 'instruction') assertReference(field.instruction);
        field = null;
      } else {
        throw unsupported('w:fldChar', `an unbalanced field character ${type ?? ''}`.trim());
      }
    }
  }
  if (field !== null) throw unsupported('w:fldChar', 'a field without an end');
}

const ADMITTED_PARAGRAPH_PROPERTIES: ReadonlySet<string> = new Set([
  'keepNext',
  'keepLines',
  'pageBreakBefore',
  'widowControl',
  'suppressLineNumbers',
  'pBdr',
  'shd',
  'tabs',
  'suppressAutoHyphens',
  'kinsoku',
  'wordWrap',
  'overflowPunct',
  'topLinePunct',
  'autoSpaceDE',
  'autoSpaceDN',
  'bidi',
  'adjustRightInd',
  'snapToGrid',
  'spacing',
  'ind',
  'contextualSpacing',
  'mirrorIndents',
  'suppressOverlap',
  'jc',
  'textDirection',
  'textAlignment',
  'textboxTightWrap',
  'outlineLvl',
]);

const PARAGRAPH_BORDER_SIDES: ReadonlySet<string> = new Set([
  'top',
  'left',
  'bottom',
  'right',
  'between',
  'bar',
]);

function isAdmittedParagraphProperty(element: Element): boolean {
  const parent = element.parentNode as Element | null;
  if (!parent || parent.namespaceURI !== OOXML.W_NS) return false;
  if (parent.localName === W.pPr) {
    return ADMITTED_PARAGRAPH_PROPERTIES.has(element.localName);
  }
  const grandParent = parent.parentNode as Element | null;
  if (!grandParent || grandParent.namespaceURI !== OOXML.W_NS || grandParent.localName !== W.pPr) {
    return false;
  }
  if (parent.localName === 'pBdr') {
    return PARAGRAPH_BORDER_SIDES.has(element.localName);
  }
  if (parent.localName === 'tabs') {
    return element.localName === 'tab';
  }
  return false;
}

/**
 * Validate the admitted annotation-body subset and resolve each external link
 * against the relationship part owned by the annotation source part.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.33
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 * @conformance ECMA-376 edition 5, Part 2 § 6.5.2.3
 * @conformance ECMA-376 edition 5, Part 2 § 6.5.3.4
 * @see #956
 * @see https://github.com/UseJunior/safe-docx/issues/1622
 */
function assertAdmittedAnnotationElement(
  container: Element,
  annotationId: string,
  marker: 'annotationRef' | 'footnoteRef',
  styles: StylesModel,
  relationshipsDocument: Document | null,
): Map<Element, string> {
  const admitted = new Set(['p', 'pPr', 'pStyle', 'r', 'rPr', 't', marker, 'b', 'i', 'smallCaps', 'u', 'color', 'highlight', 'rStyle', 'vertAlign', 'sz', 'hyperlink', 'fldChar', 'instrText']);
  assertOnlyReferenceFields(container, annotationId);
  const relationships = parseRelationshipEntries(relationshipsDocument);
  const resolvedHyperlinks = new Map<Element, string>();
  for (const node of Array.from(container.getElementsByTagNameNS(OOXML.W_NS, '*'))) {
    const element = node as Element;
    let formattingOwner = element.parentNode as Element | null;
    while (formattingOwner && formattingOwner !== container && formattingOwner.localName !== W.r && formattingOwner.localName !== W.p) {
      formattingOwner = formattingOwner.parentNode as Element | null;
    }
    const harmlessComplexScriptFallback = COMPLEX_SCRIPT_TWINS.has(element.localName)
      && (formattingOwner?.localName === W.r || formattingOwner?.localName === W.p)
      && !COMPLEX_SCRIPT_TEXT.test(formattingOwner.textContent ?? '');
    const separatorTab = element.localName === W.tab && isAdmittedMarkSeparatorTab(element, container, marker);
    if (!admitted.has(element.localName) && !harmlessComplexScriptFallback && !separatorTab && !isAdmittedParagraphProperty(element)) {
      throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} contains unsupported w:${element.localName}.`, { annotationId, element: `w:${element.localName}` });
    }
    if (element.localName === W.hyperlink) {
      const anchor = element.getAttributeNS(OOXML.W_NS, 'anchor') ?? element.getAttribute('w:anchor');
      if (anchor) throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} contains an unsupported internal hyperlink anchor.`, { annotationId, element: 'w:hyperlink', reason: 'internal-anchor', anchor });
      const unsupportedAttribute = Array.from(element.attributes).find((attribute) =>
        !(attribute.namespaceURI === OOXML.R_NS && attribute.localName === 'id')
        && !(attribute.namespaceURI === OOXML.W_NS && attribute.localName === 'history')
        && attribute.namespaceURI !== 'http://www.w3.org/2000/xmlns/',
      );
      if (unsupportedAttribute) throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} hyperlink contains unsupported attribute ${unsupportedAttribute.name}.`, { annotationId, element: 'w:hyperlink', reason: 'unsupported-hyperlink-attribute', attribute: unsupportedAttribute.name });
      const directChildren = Array.from(element.childNodes).filter((child) => child.nodeType === 1) as Element[];
      const unsupportedChild = directChildren.find((child) => child.namespaceURI !== OOXML.W_NS || child.localName !== W.r);
      if (unsupportedChild) throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} hyperlink contains unsupported ${unsupportedChild.nodeName}.`, { annotationId, element: unsupportedChild.nodeName, reason: 'unsupported-hyperlink-content' });
      if (directChildren.length === 0) throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} contains an empty hyperlink wrapper.`, { annotationId, element: 'w:hyperlink', reason: 'empty-hyperlink' });
      const relationshipId = element.getAttributeNS(OOXML.R_NS, 'id') ?? element.getAttribute('r:id');
      if (!relationshipId) throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} hyperlink has no relationship ID.`, { annotationId, element: 'w:hyperlink', reason: 'missing-hyperlink-id' });
      const relationship = relationships.get(relationshipId);
      if (!relationship) throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} hyperlink relationship ${relationshipId} is dangling.`, { annotationId, element: 'w:hyperlink', reason: 'dangling-hyperlink-relationship', relationshipId });
      if (relationship.type !== OOXML.HYPERLINK_REL_TYPE) throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} relationship ${relationshipId} is not a hyperlink relationship.`, { annotationId, element: 'w:hyperlink', reason: 'wrong-hyperlink-relationship-type', relationshipId, relationshipType: relationship.type });
      if (relationship.targetMode !== 'External') throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} hyperlink relationship ${relationshipId} is not external.`, { annotationId, element: 'w:hyperlink', reason: 'non-external-hyperlink', relationshipId, targetMode: relationship.targetMode ?? 'Internal' });
      if (!relationship.target) throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} hyperlink relationship ${relationshipId} has no target.`, { annotationId, element: 'w:hyperlink', reason: 'missing-hyperlink-target', relationshipId });
      resolvedHyperlinks.set(element, relationship.target);
    }
    if (element.localName === W.rPr) {
      const run = element.parentNode as Element | null;
      const markerRun = run !== null && isMarkRunWithoutText(run, marker);
      for (const property of Array.from(element.childNodes).filter((child) => child.nodeType === 1) as Element[]) {
        const allowed = ['b', 'i', 'smallCaps', 'u', 'color', 'highlight', 'sz'];
        const nonApplicableFallback = COMPLEX_SCRIPT_TWINS.has(property.localName)
          && !COMPLEX_SCRIPT_TEXT.test(run?.textContent ?? '');
        if (property.localName === W.rStyle && !markerRun) {
          const styleId = property.getAttributeNS(OOXML.W_NS, W.val) ?? property.getAttribute('w:val');
          if (!styleId) throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} has an empty run style reference.`, { annotationId, reason: 'missing-style-id' });
          assertNamedStyle(styles, styleId, annotationId);
        } else if (!allowed.includes(property.localName) && !nonApplicableFallback && !(markerRun && ['rStyle', 'vertAlign'].includes(property.localName))) {
          throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Annotation ${annotationId} contains unsupported run property w:${property.localName}.`, { annotationId, element: `w:${property.localName}` });
        }
      }
    }
  }
  return resolvedHyperlinks;
}

/**
 * The package theme, which `DocxDocument` reads from the same part when it
 * resolves comment and footnote run colours and fonts.
 */
async function documentTheme(source: Buffer): Promise<ThemeModel> {
  const zip = await JSZip.loadAsync(source);
  assertSafeZipEntryNames(source, Object.keys(zip.files));
  const themeXml = await zip.file('word/theme/theme1.xml')?.async('string');
  return parseThemeXml(themeXml ? parseXml(themeXml) : null);
}

function elementByWordId(document: Document | null, localName: string, id: number): Element | null {
  if (!document) return null;
  return Array.from(document.getElementsByTagNameNS(OOXML.W_NS, localName))
    .find((element) => Number((element as Element).getAttributeNS(OOXML.W_NS, 'id') ?? (element as Element).getAttribute('w:id')) === id) as Element | undefined ?? null;
}

function anchorAttributes(prefix: 'source-' | '', anchor: AnnotationAnchor): string[] {
  const kindName = prefix ? 'source-kind' : 'anchor-kind';
  const paragraphName = prefix ? 'source-paragraph' : 'paragraph';
  const offsetName = prefix ? 'source-offset' : 'offset';
  const start = anchor.kind === 'point' ? anchor.point : anchor.start;
  const attributes = [`${kindName}="${anchor.kind}"`, `${paragraphName}="${escapeAttribute(start.paragraphId)}"`, `${offsetName}=${start.offset}`];
  if (anchor.kind === 'range') {
    attributes.push(`${prefix ? 'source-end-paragraph' : 'end-paragraph'}="${escapeAttribute(anchor.end.paragraphId)}"`);
    attributes.push(`${prefix ? 'source-end-offset' : 'end-offset'}=${anchor.end.offset}`);
  }
  return attributes;
}

function annotationMarkdoc(annotation: CanonicalAnnotation): string[] {
  const attributes = [
    `id="${escapeAttribute(annotation.id)}"`,
    `audience="${annotation.audience}"`,
    `role="${annotation.semanticRole}"`,
    `source-presentation="${annotation.sourcePresentation}"`,
    ...anchorAttributes('source-', annotation.sourceAnchor),
    ...anchorAttributes('', annotation.anchor),
    ...(annotation.operationId ? [`edit="${escapeAttribute(annotation.operationId)}"`] : []),
    ...(annotation.author ? [`author="${escapeAttribute(annotation.author)}"`] : []),
    ...(annotation.initials ? [`initials="${escapeAttribute(annotation.initials)}"`] : []),
    ...(annotation.date ? [`date="${escapeAttribute(annotation.date)}"`] : []),
    ...(annotation.replyParentId ? [`reply-parent="${escapeAttribute(annotation.replyParentId)}"`] : []),
    ...(annotation.presentation ? [`presentation="${annotation.presentation}"`] : []),
  ];
  const lines = [`{% annotation ${attributes.join(' ')} %}`];
  for (const paragraph of annotation.body) {
    const content: string[] = [];
    paragraph.runs.forEach((run, index) => {
      const reference = run.crossReference;
      const previous = paragraph.runs[index - 1]?.crossReference;
      const next = paragraph.runs[index + 1]?.crossReference;
      if (reference && previous?.field !== reference.field) content.push(`{% xref ${crossReferenceAttributes(reference)} %}`);
      const style = run.style ?? {};
      if (Object.keys(style).length === 0 && !run.hyperlink) content.push(escapeText(run.text));
      else {
        const styleAttributes = [
          ...(run.hyperlink ? [`href="${escapeAttribute(run.hyperlink.destination)}"`] : []),
          ...(style.styleId ? [`style="${escapeAttribute(style.styleId)}"`] : []),
          ...(style.fontSizeHalfPoints ? [`size=${style.fontSizeHalfPoints}`] : []),
          ...(style.bold ? ['bold=true'] : []), ...(style.italic ? ['italic=true'] : []), ...(style.underline ? ['underline=true'] : []),
          ...(style.smallCaps === undefined ? [] : [`smallcaps=${style.smallCaps}`]),
          ...(style.color ? [`color="${style.color}"`] : []), ...(style.highlight ? [`highlight="${style.highlight}"`] : []),
        ];
        content.push(`{% annotation-run ${styleAttributes.join(' ')} %}${escapeText(run.text)}{% /annotation-run %}`);
      }
      if (reference && next?.field !== reference.field) content.push('{% /xref %}');
    });
    lines.push('{% annotation-p %}', content.join(''), '{% /annotation-p %}');
  }
  lines.push('{% /annotation %}', '');
  return lines;
}

/**
 * Report a body paragraph's inline content controls the way compile will
 * treat them, so import and compile agree on what is editable: a control
 * compile can edit beside is `protected`; a paragraph it refuses to edit
 * (a nested control, one beside a cross-reference, or a field or hyperlink in
 * the paragraph) is `readOnly`.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1748
 */
function recordContentControls(report: ImportedContentControls, location: string, paragraph: Element, crossReferences: number): void {
  const scan = paragraphContentControls(paragraph);
  const fieldOrHyperlink = ['fldChar', 'instrText', 'hyperlink'].some((name) => paragraph.getElementsByTagNameNS(OOXML.W_NS, name).length > 0);
  // The order compile checks them in: the cross-reference path, then fields and hyperlinks, then nesting.
  if (crossReferences > 0) report.readOnly.push({ location, reason: 'beside-cross-reference' });
  else if (fieldOrHyperlink) report.readOnly.push({ location, reason: 'field-or-hyperlink' });
  else if (scan.unsupported) report.readOnly.push({ location, reason: scan.unsupported });
  else for (const control of scan.controls) report.protected.push({ location, ...contentControlDetail(control) });
}

export async function importDocxToMarkdoc(source: Buffer): Promise<ImportResult> {
  const document = await DocxDocument.load(source);
  const attachmentId = sha256(source).slice(0, 16);
  document.insertParagraphBookmarks(attachmentId);
  // The anchored package is what `source sha256` names and what compile later
  // hashes, so it must depend only on the input bytes: stamp every ZIP entry
  // with a fixed date rather than the wall clock (#1110).
  const bodyAnchored = (await document.toBuffer({ cleanBookmarks: false, fileDate: ZIP_EPOCH })).buffer;
  const anchoredSource = await anchorSelectedStories(bodyAnchored, { fileDate: ZIP_EPOCH });
  const anchored = await DocxDocument.load(anchoredSource);
  const { nodes } = anchored.buildDocumentView({ includeSemanticTags: false, showFormatting: false });
  const descriptor = { sha256: sha256(anchoredSource), paragraphs: nodes.length };
  const lines = [`{% source sha256="${descriptor.sha256}" paragraphs=${nodes.length} /%}`, ''];
  const bookmarks = documentBookmarkTargets(anchored.getDocumentXmlClone());
  const paragraphsById = anchored.buildParagraphBookmarkIndex();
  const report: ImportedCrossReferences = { restored: 0, keptAsText: [] };
  const controlReport: ImportedContentControls = { protected: [], readOnly: [] };
  for (const node of nodes) {
    const text = node.raw_text ?? node.text;
    const element = paragraphsById.get(node.id);
    const found = element ? paragraphCrossReferences(element, { bookmarks }) : undefined;
    for (const item of found?.unsupported ?? []) report.keptAsText.push({ location: node.id, instruction: item.instruction, reason: item.reason });
    let references = found?.references ?? [];
    if (references.length > 0 && found?.index.text !== text) {
      // Fields that do not line up with the view's text stay text; compile then refuses to edit the paragraph.
      for (const reference of references) report.keptAsText.push({ location: node.id, instruction: reference.instruction, reason: 'unaligned-text' });
      references = [];
    }
    report.restored += references.length;
    if (element && hasContentControl(element)) recordContentControls(controlReport, node.id, element, references.length);
    lines.push(
      `{% para id="${escapeAttribute(node.id)}" fingerprint="${computeContentFingerprint(text)}" style="${escapeAttribute(node.paragraph_style_id ?? node.style)}" %}`,
      textWithCrossReferences(text, references),
      '{% /para %}',
      '',
    );
  }
  for (const story of await selectedStories(anchoredSource)) {
    lines.push(
      `{% story id="${story.id}" kind="${story.kind}" bindings="${story.bindings.join(',')}" fingerprint="${story.fingerprint}" paragraphs=${story.paragraphs} readonly=${story.readOnlyParagraphs} /%}`,
      '',
    );
    for (const block of story.blocksInOrder) {
      if (block.kind === 'readonly') {
        const paragraph = block.paragraph;
        lines.push(
          `{% readonly story="${story.id}" ordinal=${paragraph.ordinal} fingerprint="${paragraph.fingerprint}" reason="${escapeAttribute(paragraph.reason)}" %}`,
          escapeText(paragraph.text),
          '{% /readonly %}',
          '',
        );
        continue;
      }
      const paragraph = block.paragraph;
      if (!paragraph.id) throw new DocxMarkdocError('STORY_ANCHOR_UNAVAILABLE', `Admitted story paragraph in ${story.id} has no operative anchor.`);
      lines.push(
        `{% para story="${story.id}" id="${escapeAttribute(paragraph.id)}" fingerprint="${computeContentFingerprint(paragraph.text)}" style="${escapeAttribute(paragraph.style)}" %}`,
        escapeText(paragraph.text),
        '{% /para %}',
        '',
      );
    }
  }
  const annotations: CanonicalAnnotation[] = [];
  const styles = anchored.getStylesModel();
  const theme = await documentTheme(anchoredSource);
  const [commentsXml, footnotesXml, commentsRelationships, footnotesRelationships] = await Promise.all([
    anchored.getCommentsXmlClone(),
    anchored.getFootnotesXmlClone(),
    anchored.getPartRelationshipsXmlClone('word/comments.xml'),
    anchored.getPartRelationshipsXmlClone('word/footnotes.xml'),
  ]);
  const comments = await anchored.getComments();
  const importedCommentIds = new Set<number>();
  const addCommentTree = (comment: (typeof comments)[number], parent: CanonicalAnnotation | undefined): void => {
    const id = `comment:${comment.id}`;
    if (importedCommentIds.has(comment.id)) {
      throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Comment ${comment.id} appears more than once in reply topology.`, { annotationId: id, topology: 'duplicate-or-cycle' });
    }
    importedCommentIds.add(comment.id);
    // docx-core lists a comment whose reply link cannot be followed at the top
    // level so readers do not lose it (#1353); import still refuses to guess
    // the intended thread and fails closed rather than inventing a new root.
    if (comment.unresolvedThreadParent) {
      throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Comment reply topology is orphaned or cyclic at comment ${comment.id}.`, {
        annotationId: id,
        topology: 'orphan-or-cycle',
      });
    }
    const commentElement = elementByWordId(commentsXml, W.comment, comment.id);
    if (!commentElement) throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Comment ${comment.id} has no definition.`, { annotationId: id });
    const hyperlinks = assertAdmittedAnnotationElement(commentElement, id, 'annotationRef', styles, commentsRelationships);
    let anchor: AnnotationAnchor;
    if (parent) anchor = parent.anchor;
    else {
      if (!comment.anchoredParagraphId || comment.startTextOffset === undefined || !comment.endParagraphId || comment.endTextOffset === undefined) {
        throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Comment ${comment.id} has unresolved anchor geometry.`, { annotationId: id });
      }
      anchor = comment.anchoredParagraphId === comment.endParagraphId && comment.startTextOffset === comment.endTextOffset
        ? { kind: 'point', point: { paragraphId: comment.anchoredParagraphId, offset: comment.startTextOffset } }
        : { kind: 'range', start: { paragraphId: comment.anchoredParagraphId, offset: comment.startTextOffset }, end: { paragraphId: comment.endParagraphId, offset: comment.endTextOffset } };
    }
    const annotation: CanonicalAnnotation = {
      id,
      body: bodyFromParagraphs(comment.paragraphs, commentElement, id, 'annotationRef', hyperlinks, bookmarks, report, styles, theme),
      author: comment.author || undefined,
      initials: comment.initials || undefined,
      date: comment.date || undefined,
      ...(parent ? { replyParentId: parent.id } : {}),
      audience: 'unspecified', semanticRole: 'unspecified', sourcePresentation: 'comment', sourceAnchor: anchor, anchor,
    };
    annotations.push(annotation);
    for (const reply of comment.replies) addCommentTree(reply, annotation);
  };
  for (const comment of comments) addCommentTree(comment, undefined);
  const definedCommentIds = commentsXml
    ? Array.from(commentsXml.getElementsByTagNameNS(OOXML.W_NS, W.comment))
      .map((element) => Number((element as Element).getAttributeNS(OOXML.W_NS, 'id') ?? (element as Element).getAttribute('w:id')))
      .filter(Number.isInteger)
    : [];
  if (importedCommentIds.size !== definedCommentIds.length) {
    const missing = definedCommentIds.find((id) => !importedCommentIds.has(id));
    throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Comment reply topology is orphaned or cyclic at comment ${missing ?? 'unknown'}.`, {
      annotationId: missing === undefined ? 'comment:unknown' : `comment:${missing}`,
      topology: 'orphan-or-cycle',
    });
  }
  for (const footnote of await anchored.getFootnotes()) {
    const id = `footnote:${footnote.id}`;
    // Some Word templates retain an empty, unreferenced placeholder definition.
    // It carries no negotiation content or body anchor and is not a user note.
    if (footnote.referencePoints.length === 0 && footnote.text.length === 0) continue;
    const footnoteElement = elementByWordId(footnotesXml, W.footnote, footnote.id);
    if (!footnoteElement) throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Footnote ${footnote.id} has no definition.`, { annotationId: id });
    const hyperlinks = assertAdmittedAnnotationElement(footnoteElement, id, 'footnoteRef', styles, footnotesRelationships);
    if (footnote.referencePoints.length !== 1) throw new DocxMarkdocError('ANNOTATION_IMPORT_UNSUPPORTED', `Footnote ${footnote.id} must have exactly one reference.`, { annotationId: id, referenceCount: footnote.referencePoints.length });
    const reference = footnote.referencePoints[0]!;
    const anchor: AnnotationAnchor = { kind: 'point', point: { paragraphId: reference.paragraphId, offset: reference.textOffset } };
    annotations.push({
      id, body: withoutMarkSeparatorSpace(bodyFromParagraphs(footnote.paragraphs, footnoteElement, id, 'footnoteRef', hyperlinks, bookmarks, report, styles, theme), footnoteElement), audience: 'unspecified', semanticRole: 'substantive-footnote',
      sourcePresentation: 'footnote', sourceAnchor: anchor, anchor,
    });
  }
  for (const annotation of annotations) lines.push(...annotationMarkdoc(annotation));
  return { anchoredSource, markdoc: `${lines.join('\n').trimEnd()}\n`, source: descriptor, annotations, crossReferences: report, contentControls: controlReport };
}

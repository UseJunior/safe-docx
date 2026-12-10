import type { Node as MarkdocNode } from '@markdoc/markdoc';
import { DocxMarkdocError } from '../errors.js';
import { lineOf } from './validate.js';

/**
 * Plain-text section and article references in a creation source (#1711).
 *
 * `{% xref %}` writes a REF field that follows renumbering; a reference typed
 * as text ("Section 1.01") does not, and goes stale silently when an Article
 * or Section is inserted above it. Only on request (`--warn-on-bare-xref`,
 * `--fail-on-bare-xref`, #1741) the lowering finds such text and reports
 * each one as an `XREF_BARE_TEXT` warning, naming the `{% #id %}` whose
 * number it currently matches when there is one. By default nothing is
 * scanned: typed references are how most agreements are written, and an
 * author need not turn them into fields. Nothing is rewritten: the text may
 * name another document ("Section 2.01 of the Credit Agreement"), so only
 * the author can decide.
 *
 * What is scanned: the text of every heading, paragraph, list item, quote,
 * table cell and footnote, with bold, italic, `{% u %}`, `{% smallcaps %}`
 * and note-to-draft anchors read through, so `**Section** 1.01` is one
 * reference. Not scanned: the text inside `{% xref %}`, `{% literal %}`
 * (with the scan on, one way to silence the warning for a reference to
 * another document),
 * `{% fill %}`, `{% tc %}` and `{% esign-anchor %}`, which cannot hold an
 * xref; `{% rationale %}` notes; attribute values; frontmatter (running
 * headers and footers); code. Another tag between the word and the number
 * ends the match.
 *
 * What matches: the word Section or Article (capitalised, lower case or all
 * capitals) not ending another word, one space or no-break space, then a
 * number.
 * - Always reported: `Section` with a dotted number and optional clause
 *   parts in parentheses, `Section 1.01`, `Section 2.04(b)(ii)`,
 *   `Section 1.01(a)(A)`, `Section 14.8.1`, and `Article` with an
 *   upper-case Roman numeral, `Article IV` (not followed by "(": a full
 *   reference to a clause directly under an Article is refused by xref).
 * - Reported only when it matches a number the document renders at a
 *   `{% #id %}` target: `Section` with an undotted number, `Section 2(b)`
 *   for a numbered list item, and `Article` with a decimal, `Article 2` for
 *   a run-in article. Elsewhere such text is too often about another
 *   document or a statute.
 * The number may not run on into a letter, a digit, "(", a hyphen or an en
 * dash, so `Section 409A`, a Treasury Regulations citation such as
 * `Section 1.704-1(b)(2)`, a range `Section 1.01–1.02` and `Article Ice`
 * are not references, and a match never stops short inside a longer
 * citation. Plural forms ("Sections 1.01 and 1.02") are not matched.
 *
 * Where an xref cannot stand (a heading listed by `{% toc /%}`, a heading
 * or list item a `show="text"` xref shows, across a note-to-draft anchor's
 * edge, in a `[…]` fill-in under `fill-ins: brackets`), the
 * reference is still reported with its target, but no markup is offered and
 * the warning says why.
 *
 * Which target: the `{% #id %}` heading, list item or run-in paragraph whose
 * full cross-reference number, as create computes it for the REF field's
 * cached result, equals the typed reference ("Section 1.01", "ARTICLE II",
 * the word's case set aside), which an xref replaces whole, or equals its
 * number alone ("2.01" for a run-in section, "2(b)" for a list item), which
 * an xref after the typed word replaces. Several targets that render the
 * same number are all named.
 */

export const BARE_XREF_CODE = 'XREF_BARE_TEXT';

/** One plain-text reference found in the source. */
export type BareReferenceText = {
  /** The reference as typed, such as "Section 1.01". */
  text: string;
  /** The word as typed: "Section", "section", "ARTICLE", … */
  word: string;
  kind: 'section' | 'article';
  /** The number as typed: "1.01", "2(b)", "IV". */
  number: string;
  /** Reported even without a matching target (the issue's baseline forms). */
  always: boolean;
  line?: number;
  /** Where an xref cannot stand, so no markup is suggested; see {@link XREF_HOSTILE_PLACES}. */
  place?: XrefHostilePlace;
};

/**
 * Text that is scanned but where the grammar refuses an `{% xref %}`: a
 * `##`/`###` heading of a document with a table of contents (a TC entry), and
 * the heading or list item a `show="text"` xref shows. The reference is still
 * reported with its target, and the warning says why no markup is offered. A
 * note-to-draft anchor may hold an xref (#1776), so a reference wholly inside
 * or outside one gets markup like any other; one that crosses an anchor's edge
 * gets none, since the field would have to go wholly inside or outside the
 * note, which changes what the note covers. Under `fill-ins: brackets` every
 * `[…]` is a fill-in, which refuses an xref like `{% fill %}`.
 *
 * `auto-xref: true` (#1799, `auto-cross-references.ts`) reads the same text
 * through {@link walkScannedInlines} and {@link assembleInline}, and leaves a
 * reference in any of these places as text.
 */
export const XREF_HOSTILE_PLACES = {
  'ntd-anchor-edge': 'it crosses the edge of a {% ntd %} anchor; move the edge so the reference sits wholly inside or outside the anchor, then use an {% xref %}',
  'toc-heading': 'it sits in a heading listed by {% toc /%}, which cannot hold an {% xref %}',
  'text-target': 'it sits in a heading or list item that a {% xref show="text" /%} shows, which cannot hold an {% xref %}',
  'fill-in': 'it sits in a [bracketed] fill-in (fill-ins: brackets), which cannot hold an {% xref %}',
} as const;
export type XrefHostilePlace = keyof typeof XREF_HOSTILE_PLACES;

/** A `{% #id %}` target with a number, and the full number an xref to it shows. */
export type NumberedTarget = { id: string; full: string };

/** An `XREF_BARE_TEXT` warning: a validation issue with the reference and the targets it matches. */
export type BareCrossReference = {
  code: typeof BARE_XREF_CODE;
  message: string;
  line?: number;
  text: string;
  /** Ids of the targets that render this number now, in document order; empty when none does. */
  targets: string[];
  /** The markup that would replace the typed reference, for the first target; absent where an xref cannot stand. */
  suggestion?: string;
};

/** Tags whose content is not scanned. */
const OPAQUE_TAGS = new Set(['xref', 'literal', 'fill', 'tc', 'esign-anchor', 'rationale']);
/** Stands where scanning stops: a tag that is not read through, or code. Not a space, so no match spans it. */
const STOP = '\uFFFC';
/**
 * Linear: each alternative is a fixed word, one separator and a number whose
 * pieces are told apart by their first character, with one lookbehind and
 * one lookahead. The lookbehind keeps the word from ending another word in
 * any script ("préSection"). The lookahead also refuses "(", so a match
 * never backtracks out of a clause suffix it could not finish
 * ("Section 1.01(a)word" is no reference, not "Section 1.01"), and refuses a
 * hyphen (ASCII, Unicode or non-breaking), an en dash or a minus sign,
 * which continue a citation or a range; nor may a dash of any kind, spaced or
 * not, lead to another number or Roman numeral ("Section 1.01 – 1.03",
 * "Article IV—VI") or, after a clause suffix, to another clause
 * ("Section 1.01(a) – (c)"), while a dash leading to prose ends the
 * reference ("Section 1.01 — (a) the Buyer …" still warns).
 */
const REFERENCE_RE = /(?<![\p{L}\p{M}\p{N}_])(Section|section|SECTION|Article|article|ARTICLE)[ \u00A0](?:(\d+(?:\.\d+)*(?:(?:\([A-Za-z0-9]+\))+(?![\p{L}\p{N}(\-\u2010-\u2013\u2212]|\.\d|[ \t\u00A0]*[\u2010-\u2015\u2212-][ \t\u00A0]*(?:[\d(]|[IVXLC]+(?![\p{L}\p{N}])))|(?![\p{L}\p{N}(\-\u2010-\u2013\u2212]|\.\d|[ \t\u00A0]*[\u2010-\u2015\u2212-][ \t\u00A0]*(?:\d|[IVXLC]+(?![\p{L}\p{N}])))))|([IVXLC]+)(?![\p{L}\p{N}(\-\u2010-\u2013\u2212]|\.\d|[ \t\u00A0]*[\u2010-\u2015\u2212-][ \t\u00A0]*(?:\d|[IVXLC]+(?![\p{L}\p{N}]))))/gu;

/** A character Markdown lets a backslash escape. */
const ASCII_PUNCTUATION = /^[!-/:-@[-`{-~]$/u;

/** The source and the offset at which each of its lines starts, for lines by offset. */
export type SourceIndex = { source: string; lineStarts: number[] };

function indexSource(source: string): SourceIndex {
  const lineStarts = [0];
  for (let at = source.indexOf('\n'); at !== -1; at = source.indexOf('\n', at + 1)) lineStarts.push(at + 1);
  return { source, lineStarts };
}

/** The 1-based line holding `offset`. */
function lineAt(index: SourceIndex, offset: number): number {
  let low = 0;
  let high = index.lineStarts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (index.lineStarts[middle]! <= offset) low = middle;
    else high = middle - 1;
  }
  return low + 1;
}

/** Options of the source scans: under `fill-ins: brackets` a `[…]` fill-in cannot hold an `{% xref %}`. */
export type ReferenceScanOptions = { bracketFillIns?: boolean };

/**
 * Visit each run of inline content of a parsed creation source that the
 * scans read, in document order, with the hostile place it sits in, if any:
 * opaque tags are passed over, a heading listed by `{% toc /%}` or shown by a
 * `show="text"` xref is marked. Shared by the bare-reference scan and the
 * `auto-xref` scan (#1799), so both read the same text.
 */
export function walkScannedInlines(document: MarkdocNode, visit: (inline: MarkdocNode, place: XrefHostilePlace | undefined) => void): void {
  const all = (node: MarkdocNode): MarkdocNode[] => [node, ...node.children.flatMap(all)];
  const nodes = all(document);
  const tableOfContents = nodes.some((node) => node.type === 'tag' && node.tag === 'toc');
  const textTargets = new Set(nodes.filter((node) => node.type === 'tag' && node.tag === 'xref' && node.attributes.show === 'text').map((node) => String(node.attributes.to)));
  const walk = (node: MarkdocNode, place: XrefHostilePlace | undefined): void => {
    if (node.type === 'tag' && OPAQUE_TAGS.has(node.tag ?? '')) return;
    if (node.type === 'inline') {
      visit(node, place);
      return;
    }
    let own = place;
    if ((node.type === 'heading' || node.type === 'item') && node.attributes.id !== undefined && textTargets.has(String(node.attributes.id))) own = 'text-target';
    else if (node.type === 'heading' && tableOfContents && Number(node.attributes.level) >= 2) own = 'toc-heading';
    // A list item's own text is its target content; its nested lists are items of their own.
    node.children.forEach((child) => walk(child, child.type === 'list' ? undefined : own));
  };
  walk(document, undefined);
}

/**
 * The plain-text section and article references in a parsed creation source,
 * in document order. Given the source, each match's line is found from where
 * its text node sits in the source, so a tag split over lines (which leaves no
 * break in the tree) does not shift it; without the source, or when a text
 * node cannot be found verbatim (an escaped character), the line is the
 * block's first line plus the breaks before the match. Lines are a
 * diagnostic aid: a text node holding an HTML entity is not found verbatim,
 * and after a tag split over lines it may then report an earlier line.
 */
export function findBareReferenceText(document: MarkdocNode, source = '', options: ReferenceScanOptions = {}): BareReferenceText[] {
  const found: BareReferenceText[] = [];
  const index = indexSource(source);
  walkScannedInlines(document, (inline, place) => scanInline(assembleInline(inline, index, options), found, place));
  return found;
}

/**
 * One run of inline content as the scans read it: its text (text nodes, a
 * soft break as a space, a hard break as a line feed, an opaque tag or code
 * as {@link STOP}), and what is needed to find a position of that text in the
 * source and its line.
 */
export type ScannedInline = {
  text: string;
  /** Offsets in `text` of each soft or hard break. */
  breaks: number[];
  /** Spans of text inside a {% ntd %} anchor, [start, end): a match crossing one's edge gets no markup (#1776). */
  anchors: Array<[number, number]>;
  /** Spans of text inside a `[…]` fill-in under `fill-ins: brackets`, [start, end). */
  fillIns: Array<[number, number]>;
  /** Where each text node starts in `text`, its length, the breaks before it and, when found, where it starts in `plain`. */
  pieces: Array<{ at: number; length: number; breaks: number; plain?: number; window?: [number, number] }>;
  /** The region's text with backslash escapes resolved, which `sourceOffsets` maps to the source. */
  plain: string;
  /** The source offset of each character of the region's escape-resolved text. */
  sourceOffsets: number[];
  first: number | undefined;
  index: SourceIndex;
};

/** Read one run of inline content and locate each text node in the source. */
export function assembleInline(inline: MarkdocNode, index: SourceIndex, options: ReferenceScanOptions = {}): ScannedInline {
  let text = '';
  const breaks: number[] = [];
  const anchors: Array<[number, number]> = [];
  const pieces: ScannedInline['pieces'] = [];
  const [firstLine, lastLine] = [inline.lines[0], inline.lines.at(-1)];
  const regionStart = firstLine === undefined ? 0 : index.lineStarts[firstLine] ?? index.source.length;
  const region = firstLine === undefined ? '' : index.source.slice(regionStart, lastLine === undefined ? undefined : index.lineStarts[lastLine]);
  // The region with Markdown backslash escapes resolved, as text nodes hold it, and each character's offset in the source.
  let plain = '';
  const sourceOffsets: number[] = [];
  for (let at = 0; at < region.length; at += 1) {
    if (region[at] === '\\' && at + 1 < region.length && ASCII_PUNCTUATION.test(region[at + 1]!)) at += 1;
    plain += region[at];
    sourceOffsets.push(regionStart + at);
  }
  // Text nodes and tags are found in order, so a text node is never found in an earlier tag's attributes.
  let cursor = 0;
  // Where the search for each text node not found verbatim (an HTML entity) started.
  const searchedFrom = new Map<number, number>();
  const locate = (content: string): number | undefined => {
    if (!content) return undefined;
    const at = plain.indexOf(content, cursor);
    if (at === -1) return undefined;
    cursor = at + content.length;
    return at;
  };
  /** Step over the next `{% … %}` tag token. */
  const passTag = (): void => {
    const open = plain.indexOf('{%', cursor);
    const close = open === -1 ? -1 : plain.indexOf('%}', open + 2);
    if (close !== -1) cursor = close + 2;
  };
  const tag = (node: MarkdocNode, inside: () => void): void => {
    passTag();
    inside();
    if (node.children.length > 0) passTag();
  };
  // A skipped tag is located too, so text after it is not found inside it; its breaks still count.
  const skip = (node: MarkdocNode): void => {
    if (node.type === 'softbreak' || node.type === 'hardbreak') breaks.push(text.length);
    if (node.type === 'text') locate(String(node.attributes.content ?? ''));
    if (node.type === 'tag') tag(node, () => node.children.forEach(skip));
    else node.children.forEach(skip);
  };
  const read = (node: MarkdocNode): void => {
    if (node.type === 'text') {
      const content = String(node.attributes.content ?? '');
      const at = locate(content);
      pieces.push({ at: text.length, length: content.length, breaks: breaks.length, ...(at === undefined ? {} : { plain: at }) });
      if (at === undefined && content) searchedFrom.set(pieces.length - 1, cursor);
      text += content;
    } else if (node.type === 'softbreak' || node.type === 'hardbreak') {
      breaks.push(text.length);
      text += node.type === 'softbreak' ? ' ' : '\n';
    } else if (node.type === 'code' || (node.type === 'tag' && OPAQUE_TAGS.has(node.tag ?? ''))) {
      skip(node);
      text += STOP;
    } else if (node.type === 'tag' && node.tag === 'ntd') {
      const start = text.length;
      tag(node, () => node.children.forEach(read));
      anchors.push([start, text.length]);
    } else if (node.type === 'tag') {
      tag(node, () => node.children.forEach(read));
    } else {
      node.children.forEach(read);
    }
  };
  inline.children.forEach(read);
  // Under fill-ins: brackets every […] of the text is a fill-in; a literal bracket sits in {% literal %}, read as STOP.
  const fillIns: Array<[number, number]> = [];
  if (options.bracketFillIns) {
    let depth = 0;
    let open = 0;
    for (let at = 0; at < text.length; at += 1) {
      if (text[at] === '[') {
        if (depth === 0) open = at;
        depth += 1;
      } else if (text[at] === ']' && depth > 0) {
        depth -= 1;
        if (depth === 0) fillIns.push([open, at + 1]);
      }
    }
    if (depth > 0) fillIns.push([open, text.length]);
  }
  // A text node not found verbatim lies after where its search started and before the next tag and the next node that
  // was found. That window is kept when no other such node shares it, so a part of the node that is typed verbatim can
  // still be found in it ({@link sourceSpanOf}).
  const starts = [...searchedFrom.values()];
  for (const [piece, from] of searchedFrom) {
    if (starts.filter((start) => start === from).length > 1) continue;
    const next = pieces.slice(piece + 1).find((entry) => entry.plain !== undefined);
    const tagAt = plain.indexOf('{%', from);
    const end = Math.min(tagAt === -1 ? plain.length : tagAt, next?.plain ?? plain.length);
    pieces[piece]!.window = [from, end];
  }
  return { text, breaks, anchors, fillIns, pieces, plain, sourceOffsets, first: lineOf(inline), index };
}

/** The index of the last entry of an ascending list at or below `value` (`strict`: below), or -1. */
function lastAtOrBelow(values: readonly number[], value: number, strict = false): number {
  let low = 0;
  let high = values.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (strict ? values[middle]! < value : values[middle]! <= value) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return found;
}

/**
 * The line of the character at `offset` of a scanned inline's text: from
 * where its text node sits in the source when found; else from the last
 * located text node before it, plus the breaks between; else the block's first
 * line plus the breaks before it.
 */
export function lineOfOffset(scanned: ScannedInline, offset: number): number | undefined {
  const piece = lastAtOrBelow(scanned.pieces.map((entry) => entry.at), offset);
  const breaksBefore = lastAtOrBelow(scanned.breaks, offset, true) + 1;
  const holder = scanned.pieces[piece];
  if (holder?.plain !== undefined) return lineAt(scanned.index, scanned.sourceOffsets[holder.plain + offset - holder.at]!);
  for (let earlier = piece - 1; earlier >= 0; earlier -= 1) {
    const located = scanned.pieces[earlier]!;
    if (located.plain !== undefined) return lineAt(scanned.index, scanned.sourceOffsets[located.plain]!) + breaksBefore - located.breaks;
  }
  return scanned.first === undefined ? undefined : scanned.first + breaksBefore;
}

/**
 * The source span `[start, end)` holding the text `[from, to)` of a scanned
 * inline, when that text lies within one text node found in the source and
 * the span reads back as the same text once escapes are resolved; else
 * undefined (the text spans markup, a break or an unlocated node).
 */
export function sourceSpanOf(scanned: ScannedInline, from: number, to: number): { start: number; end: number } | undefined {
  if (to <= from) return undefined;
  // An empty text node starts where the next one does: the holder is the last non-empty node starting at or before `from`.
  let piece = lastAtOrBelow(scanned.pieces.map((entry) => entry.at), from);
  while (piece > 0 && scanned.pieces[piece]!.length === 0) piece -= 1;
  const holder = scanned.pieces[piece];
  if (holder === undefined || to > holder.at + holder.length) return undefined;
  let plainStart = holder.plain === undefined ? undefined : holder.plain + from - holder.at;
  if (plainStart === undefined && holder.window) {
    // The node holds an HTML entity, so it is not found verbatim: the text is found in the node's window when it occurs
    // there as often as in the node, so each occurrence in the node is one typed verbatim, in the same order.
    const needle = scanned.text.slice(from, to);
    const occurrences = (haystack: string): number[] => {
      const out: number[] = [];
      for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) out.push(at);
      return out;
    };
    const inNode = occurrences(scanned.text.slice(holder.at, holder.at + holder.length));
    const inWindow = occurrences(scanned.plain.slice(...holder.window));
    const which = inNode.indexOf(from - holder.at);
    if (which !== -1 && inNode.length === inWindow.length) plainStart = holder.window[0] + inWindow[which]!;
  }
  if (plainStart === undefined) return undefined;
  const start = scanned.sourceOffsets[plainStart]!;
  const end = scanned.sourceOffsets[plainStart + (to - from) - 1]! + 1;
  let read = '';
  for (let at = start; at < end; at += 1) {
    if (scanned.index.source[at] === '\\' && at + 1 < end && ASCII_PUNCTUATION.test(scanned.index.source[at + 1]!)) at += 1;
    read += scanned.index.source[at];
  }
  return read === scanned.text.slice(from, to) ? { start, end } : undefined;
}

/** Index a source for {@link assembleInline}. */
export function indexScannedSource(source: string): SourceIndex {
  return indexSource(source);
}

/** The hostile place of the text `[start, end)`: the block's own, else a crossed anchor edge, else a bracket fill-in. */
export function placeOfSpan(scanned: ScannedInline, start: number, end: number, place: XrefHostilePlace | undefined): XrefHostilePlace | undefined {
  if (place) return place;
  if (scanned.anchors.some(([from, to]) => start < to && end > from && (start < from || end > to))) return 'ntd-anchor-edge';
  if (scanned.fillIns.some(([from, to]) => start < to && end > from)) return 'fill-in';
  return undefined;
}

/** Report each reference match of one scanned inline. */
function scanInline(scanned: ScannedInline, found: BareReferenceText[], place: XrefHostilePlace | undefined): void {
  for (const match of scanned.text.matchAll(REFERENCE_RE)) {
    const [whole, word, decimal, roman] = match;
    const kind = /^section$/iu.test(word!) ? 'section' : 'article';
    const number = (decimal ?? roman)!;
    const always = kind === 'section' ? decimal !== undefined && number.includes('.') : roman !== undefined;
    // Roman numerals name Articles only.
    if (kind === 'section' && roman !== undefined) continue;
    // The word starts in a text node: the match starts with it.
    const line = lineOfOffset(scanned, match.index);
    const at = placeOfSpan(scanned, match.index, match.index + whole.length, place);
    found.push({ text: whole.replace(/\u00A0/gu, ' '), word: word!, kind, number, always, ...(line === undefined ? {} : { line }), ...(at ? { place: at } : {}) });
  }
}

/** The typed reference with its word as create's heading numbers write it: "Section 1.01", "ARTICLE II". */
function canonical(reference: BareReferenceText): string {
  return `${reference.kind === 'section' ? 'Section' : 'ARTICLE'} ${reference.number}`;
}

/**
 * Pair each reference with the targets that render its number and word the
 * warning; a reference outside the always-reported forms that matches no
 * target is dropped.
 */
export function resolveBareReferences(references: readonly BareReferenceText[], targets: readonly NumberedTarget[]): BareCrossReference[] {
  return references.flatMap((reference) => {
    const whole = targets.filter((target) => target.full === canonical(reference));
    const numberOnly = whole.length > 0 ? [] : targets.filter((target) => target.full === reference.number);
    const matched = whole.length > 0 ? whole : numberOnly;
    if (matched.length === 0 && !reference.always) return [];
    const markup = (id: string) => (whole.length > 0 ? `{% xref to="${id}" /%}` : `${reference.word} {% xref to="${id}" /%}`);
    const hostile = reference.place === undefined ? undefined : XREF_HOSTILE_PLACES[reference.place];
    const message = matched.length > 0
      ? hostile
        ? `"${reference.text}" is plain text and will not follow renumbering; it is the number of ${matched.map((target) => `{% #${target.id} %}`).join(' or ')}, but ${hostile}.`
        : `"${reference.text}" is plain text and will not follow renumbering; did you mean ${matched.map((target) => markup(target.id)).join(' or ')}?`
      : `"${reference.text}" is plain text and will not follow renumbering, and no heading, list item or run-in paragraph with a {% #id %} has that number. If it names another document, it can stay as typed ({% literal %} silences this warning); if it means a part of this document, mark that part with {% #id %} and use {% xref %}.`;
    return [{
      code: BARE_XREF_CODE,
      message,
      ...(reference.line === undefined ? {} : { line: reference.line }),
      text: reference.text,
      targets: matched.map((target) => target.id),
      ...(matched.length > 0 && !hostile ? { suggestion: markup(matched[0]!.id) } : {}),
    }];
  });
}

/**
 * One stderr line: `warning XREF_BARE_TEXT: <message> (line N)`, as errors read `ERROR <code>: <message> (line N)`.
 * Any creation warning (`RUN_IN_HEADING_STANDS_ALONE` too) prints the same way.
 */
export function formatBareCrossReference(warning: { code: string; message: string; line?: number }): string {
  return `warning ${warning.code}: ${warning.message}${warning.line === undefined ? '' : ` (line ${warning.line})`}`;
}

/** The `--fail-on-bare-xref` failure: one issue per reference, each printed as its own ERROR line. */
export function bareCrossReferenceError(warnings: readonly BareCrossReference[]): DocxMarkdocError {
  return new DocxMarkdocError(
    BARE_XREF_CODE,
    `${warnings.length} plain-text reference${warnings.length === 1 ? '' : 's'} not wrapped in {% xref %} (--fail-on-bare-xref).`,
    warnings.map((warning) => ({
      code: warning.code,
      message: `${warning.message} (--fail-on-bare-xref; nothing was written)`,
      ...(warning.line === undefined ? {} : { line: warning.line }),
    })),
  );
}

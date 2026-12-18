import { markdownFootnotes } from './markdown-footnotes.js';
import { signatureBlockDocument } from './signature-boundaries.js';
import { expandSignatureBlocks, restoreSignatureBlocks } from './signature-block.js';
import Markdoc, { type Node as MarkdocNode } from '@markdoc/markdoc';
import { resolveLiteralHeadingNumbers } from './heading-literals.js';
import { removeIgnorableTags } from './ignorable-tags.js';
import { DocxMarkdocError } from '../errors.js';
import { createDocumentFromMarkdoc, type CreatedDocument } from './create.js';
import { autoCrossReferenceEdits, lowerCreationMarkdoc, NUMPAGES_FIELD_TOKEN, PAGE_FIELD_TOKEN, type CreationProjection } from './lower.js';
import { CREATION_STYLE, paragraphStyleId } from './profile.js';
import { keptWithNextBeforeStyle } from './keep-next-rules.js';
import { readPullDocx, type PullDocx, type PullParagraph, type PullStory } from './pull-docx.js';
import { readCreatedDocx } from './readback.js';
import { sourceHasNotes } from './notes.js';
import { curlQuote, isQuoteLiteral, keptStraight, literalStraightQuotes, shownBefore, smartQuotesOn, straightQuoteOf, straightenTypedQuotes } from './smart-quotes.js';
import { buildSourceMap, lineStartsOf, type SourceHolder, type SourceMap, type SourceParagraph, type SourcePiece } from './pull-source.js';
import {
  PARAGRAPH_LAYOUT_FIRST_LINE_INDENTS,
  PARAGRAPH_LAYOUT_HANGING_INDENTS,
  PARAGRAPH_LAYOUT_LEFT_INDENTS,
  PARAGRAPH_LAYOUT_TAB_LEADERS,
  PARAGRAPH_LAYOUT_TAB_POSITIONS,
  RUNNING_TEXT_KEYS,
  formatParagraphLayoutTabs,
  type ParagraphLayoutTabStop,
} from './validate.js';

/**
 * Something in the edited DOCX that `pull` reports but does not write into
 * the creation source: it cannot be expressed in the creation grammar, or it
 * could not be mapped onto the source safely. `line` is a line of the
 * original `.mdoc`.
 */
export type PullDiagnostic = { code: string; message: string; line?: number; paragraph?: number; section?: number };

/** One word-level edit in a changed paragraph: the text replaced and its replacement, at a source line. */
export type PullEdit = { line: number; deleted: string; inserted: string };

/**
 * A change between the build and the edited DOCX. `paragraph` numbers count
 * the build's read-back paragraphs from 1; `line` is a line of the original
 * `.mdoc`. `applied` says whether `pull --apply` writes the change.
 */
export type PullChange =
  | { kind: 'changed'; paragraph: number; line: number; before: string; after: string; edits: PullEdit[]; applied: boolean }
  | { kind: 'deleted'; paragraph: number; line: number; endLine: number; text: string; applied: boolean }
  | { kind: 'added'; afterParagraph: number; afterLine: number; paragraphs: string[]; applied: boolean }
  | { kind: 'running-text'; section: number; slot: RunningSlot; line: number; before: string[]; after: string[]; applied: boolean };

export type RunningSlot = 'header' | 'footer' | 'first-page header' | 'first-page footer';

export type PullResult = {
  changes: PullChange[];
  diagnostics: PullDiagnostic[];
  /** The source with every applied change; absent when no change applies. */
  pulledSource?: string;
  /**
   * How many ignorable `x-` tags (#1800) the source holds that `pulledSource` does not: pull plans on the source as
   * create reads it, without them. 0 when no pulled source is written. A notice, not a diagnostic: the tags never
   * reach the document, so `complete` does not depend on them.
   */
  ignorableTagsDropped: number;
  markdownFootnotesConverted?: boolean;
  /**
   * Under smart quotes (#1801), how many straight quotes typed in Word the pulled source gains in `{% literal %}` tags
   * of their own, which keep them straight (the build would curl them). 0 when no pulled source is written. A notice, not a diagnostic: the
   * rebuild shows the quotes as typed, so `complete` does not depend on it.
   */
  straightQuotesKept: number;
  /**
   * True when every change applied, no diagnostic was raised, and the
   * pulled source builds (every `create` check passing) to a DOCX whose body
   * paragraphs, their run formatting, and each section's visible header and
   * footer equal the edited DOCX's.
   */
  complete: boolean;
};

export type PullInput = {
  /** The creation source the build came from. */
  source: string;
  /** The style profile the build used (the certificate's), when any. */
  profile?: unknown;
  /** The build, regenerated from `source`. */
  base: CreatedDocument;
  /** The edited DOCX. */
  edited: Buffer;
};

/**
 * A source edit; `block` is the Markdown of whole paragraphs it inserts, when it inserts only that. `lineSources`, when
 * given, names for each line `text` ends with a break the line of the replaced text it rewrites (by index), or
 * undefined for a new line, so the rewritten line keeps that line's ending (see {@link spliceLineEndings}).
 */
/** `kept`: under smart quotes (#1801), how many straight quotes typed in Word `text` keeps in `{% literal %}` tags. */
type Splice = { start: number; end: number; text: string; block?: string; lineSources?: ReadonlyArray<number | undefined>; kept?: number };

/** The paragraphs a pulled source must read back as: each build paragraph (or null once deleted) with what was added after it. */
/** Paragraphs added after a slot, each with its index in the edited document: they read back in that order. */
type AddedSlot = { text: string; order: number };
type Slots = { before: AddedSlot[]; items: Array<{ text: string | null; after: AddedSlot[] }> };

type Plan = {
  changes: PullChange[];
  splices: Splice[];
  apply: (slots: Slots) => void;
  /** Body edits inside a paragraph must leave the markup skeleton as it was. */
  keepsSkeleton: boolean;
  /** What to report when the planned change fails verification. */
  where: { line: number; paragraph?: number };
  /** An insertion's first edited paragraph: of two insertions at one source offset, the later is applied first. */
  order?: number;
};

// ---------------------------------------------------------------------------
// Diffing

/** Words, runs of whitespace and single other characters. */
function tokens(text: string): string[] {
  return text.match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? [];
}

type Op = { kind: 'equal' | 'delete' | 'insert'; a: number; b: number; count: number };

/** Longest-common-subsequence alignment of two sequences, after trimming their common prefix and suffix. */
function align<T>(a: readonly T[], b: readonly T[], equal: (x: T, y: T) => boolean): Op[] {
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && equal(a[prefix]!, b[prefix]!)) prefix += 1;
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix && equal(a[a.length - 1 - suffix]!, b[b.length - 1 - suffix]!)) suffix += 1;
  const n = a.length - prefix - suffix;
  const m = b.length - prefix - suffix;
  const ops: Op[] = [];
  const push = (kind: Op['kind'], ai: number, bi: number) => {
    const last = ops.at(-1);
    if (last && last.kind === kind && last.a + (kind === 'insert' ? 0 : last.count) === ai && last.b + (kind === 'delete' ? 0 : last.count) === bi) last.count += 1;
    else ops.push({ kind, a: ai, b: bi, count: 1 });
  };
  for (let index = 0; index < prefix; index += 1) push('equal', index, index);
  if (n * m > 4_000_000) {
    // Too large to align exactly: one replacement of the differing middle.
    for (let index = 0; index < n; index += 1) push('delete', prefix + index, prefix);
    for (let index = 0; index < m; index += 1) push('insert', prefix + n, prefix + index);
  } else {
    const width = m + 1;
    const table = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        table[i * width + j] = equal(a[prefix + i]!, b[prefix + j]!) ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && equal(a[prefix + i]!, b[prefix + j]!)) {
        push('equal', prefix + i, prefix + j);
        i += 1;
        j += 1;
      } else if (j < m && (i === n || table[i * width + j + 1]! >= table[(i + 1) * width + j]!)) {
        push('insert', prefix + i, prefix + j);
        j += 1;
      } else {
        push('delete', prefix + i, prefix + j);
        i += 1;
      }
    }
  }
  for (let index = 0; index < suffix; index += 1) push('equal', a.length - suffix + index, b.length - suffix + index);
  return ops;
}

/** A replaced range of a paragraph: characters [oStart, oEnd) of the build became [eStart, eEnd) of the edited text. */
type Hunk = { oStart: number; oEnd: number; eStart: number; eEnd: number };

/** Word-level hunks between two paragraph texts, and the aligned equal character ranges. */
function wordDiff(before: string, after: string): { hunks: Hunk[]; equal: Array<{ o: number; e: number; length: number }> } {
  const a = tokens(before);
  const b = tokens(after);
  const offsets = (list: string[]) => list.reduce<number[]>((out, token) => [...out, out.at(-1)! + token.length], [0]);
  const ao = offsets(a);
  const bo = offsets(b);
  const hunks: Hunk[] = [];
  const equal: Array<{ o: number; e: number; length: number }> = [];
  let open: Hunk | undefined;
  for (const op of align(a, b, (x, y) => x === y)) {
    if (op.kind === 'equal') {
      if (open) hunks.push(open);
      open = undefined;
      equal.push({ o: ao[op.a]!, e: bo[op.b]!, length: ao[op.a + op.count]! - ao[op.a]! });
      continue;
    }
    open ??= { oStart: ao[op.a]!, oEnd: ao[op.a]!, eStart: bo[op.b]!, eEnd: bo[op.b]! };
    if (op.kind === 'delete') open.oEnd = ao[op.a + op.count]!;
    else open.eEnd = bo[op.b + op.count]!;
  }
  if (open) hunks.push(open);
  return { hunks, equal };
}

/**
 * The hunk without the characters its two sides share at either end, with the
 * same formatting, or undefined when nothing is shared. A character retyped
 * with other formatting ("**bar**" to plain "baz") is changed, not kept.
 */
function trimHunk(before: PullParagraph, after: PullParagraph, hunk: Hunk): Hunk | undefined {
  let { oStart, oEnd, eStart, eEnd } = hunk;
  const same = (o: number, e: number) => before.text[o] === after.text[e] && before.formats[o] === after.formats[e];
  while (oStart < oEnd && eStart < eEnd && same(oStart, eStart)) {
    oStart += 1;
    eStart += 1;
  }
  while (oStart < oEnd && eStart < eEnd && same(oEnd - 1, eEnd - 1)) {
    oEnd -= 1;
    eEnd -= 1;
  }
  if (oStart === hunk.oStart && oEnd === hunk.oEnd) return undefined;
  return { oStart, oEnd, eStart, eEnd };
}

/**
 * Word hunks with each pure insertion or deletion slid to where the text
 * around it keeps its formatting, and the equal ranges between them. Where the
 * inserted (or deleted) text repeats the characters beside it, the diff could
 * cut it on either side of them: " New" typed at the end of underlined
 * "Middle" before " after." is cut as "New " after the plain space, which
 * would place underlined text in the plain text after the span. Of the cuts
 * the text allows, the one whose kept characters change formatting least is
 * the edit Word made (the underlined space is new, the plain one kept), so the
 * text is placed by its own formatting; a tie keeps the diff's cut. A hunk
 * that no slide can place, because it joins two edits around one kept
 * character, is split there instead (splitAroundKept).
 */
function slideCuts(before: PullParagraph, after: PullParagraph, hunks: readonly Hunk[]): { hunks: Hunk[]; equal: Array<{ o: number; e: number; length: number }> } {
  const differs = (o: number, e: number) => ((before.formats[o] ?? '') === (after.formats[e] ?? '') ? 0 : 1);
  const slid: Hunk[] = [];
  for (const [index, hunk] of hunks.entries()) {
    const { oStart, oEnd, eStart, eEnd } = hunk;
    const insertion = oStart === oEnd && eStart < eEnd;
    const deletion = eStart === eEnd && oStart < oEnd;
    if (!insertion && !deletion) {
      slid.push(hunk);
      continue;
    }
    // Moved by k, the cut keeps aligning equal characters; one kept character pairs with another partner per step.
    // An insertion moves within the edited text, a deletion within the build; neither crosses its neighbouring hunks.
    const text = insertion ? after.text : before.text;
    const [from, to] = insertion ? [eStart, eEnd] : [oStart, oEnd];
    const room = { left: oStart - (slid.at(-1)?.oEnd ?? 0), right: (hunks[index + 1]?.oStart ?? before.text.length) - oEnd };
    // The kept character a step passes over, as [build, edited] index pairs before and after the step.
    const step = (k: number): [number, number, number, number] => {
      if (k < 0) return insertion ? [oStart + k, eStart + k, oStart + k, eEnd + k] : [oStart + k, eStart + k, oEnd + k, eStart + k];
      return insertion ? [oStart + k - 1, eEnd + k - 1, oStart + k - 1, eStart + k - 1] : [oEnd + k - 1, eStart + k - 1, oStart + k - 1, eStart + k - 1];
    };
    let best = 0;
    let bestCost = 0;
    for (let k = 1, cost = 0; k <= room.left && text[to - k] === text[from - k]; k += 1) {
      const [o0, e0, o1, e1] = step(-k);
      cost += differs(o1, e1) - differs(o0, e0);
      if (cost < bestCost) [best, bestCost] = [-k, cost];
    }
    for (let k = 1, cost = 0; k <= room.right && text[from + k - 1] === text[to + k - 1]; k += 1) {
      const [o0, e0, o1, e1] = step(k);
      cost += differs(o1, e1) - differs(o0, e0);
      if (cost < bestCost || (cost === bestCost && cost < 0 && k < -best)) [best, bestCost] = [k, cost];
    }
    const split = splitAroundKept(insertion, text, from, to, insertion ? oStart : eStart, room, differs, bestCost);
    if (split) slid.push(...split);
    else slid.push({ oStart: oStart + best, oEnd: oEnd + best, eStart: eStart + best, eEnd: eEnd + best });
  }
  // The equal ranges are what lies between the hunks.
  const equal: Array<{ o: number; e: number; length: number }> = [];
  let o = 0;
  let e = 0;
  for (const hunk of [...slid, { oStart: before.text.length, oEnd: before.text.length, eStart: after.text.length, eEnd: after.text.length }]) {
    if (hunk.oStart > o) equal.push({ o, e, length: hunk.oStart - o });
    o = hunk.oEnd;
    e = hunk.eEnd;
  }
  return { hunks: slid, equal };
}

/**
 * A pure insertion or deletion re-expressed as two edits around the kept
 * character beside it, when that kept character's formatting matches better
 * than `threshold` (the best a slide reached). Words typed at the end of
 * "**Left**" and at the start of "**Right**", one plain space apart, diff as a
 * single insertion "New New " after the kept space, which pairs that plain
 * space with the bold one typed after "Left". Pairing it with the plain space
 * between the two new words instead gives two edits, " New" and "New ", each
 * at its own span's edge, where the formatting of the text places it. A slide
 * cannot find that cut: it moves the whole hunk, so both words stay together.
 *
 * `text` holds the hunk, as `[from, to)`; `at` is the hunk's position in the
 * other text; `room` is the equal text on either side of it.
 */
function splitAroundKept(
  insertion: boolean,
  text: string,
  from: number,
  to: number,
  at: number,
  room: { left: number; right: number },
  differs: (o: number, e: number) => number,
  threshold: number,
): [Hunk, Hunk] | undefined {
  // Indices of `text` are edited indices for an insertion and build indices for a deletion; `at` counts in the other one.
  const cost = (index: number, other: number) => (insertion ? differs(other, index) : differs(index, other));
  const piece = (start: number, end: number, other: number): Hunk =>
    insertion ? { oStart: other, oEnd: other, eStart: start, eEnd: end } : { oStart: start, oEnd: end, eStart: other, eEnd: other };
  let best: [Hunk, Hunk] | undefined;
  let bestCost = threshold;
  // The kept character before the hunk, text[from - 1], pairs instead with an equal character inside it, text[p].
  // p = to - 1 would be a slide by one, which slideCuts already weighed.
  if (room.left >= 1) {
    const kept = cost(from - 1, at - 1);
    for (let p = from; p <= to - 2; p += 1) {
      if (text[p] !== text[from - 1]) continue;
      const change = cost(p, at - 1) - kept;
      if (change < bestCost) [best, bestCost] = [[piece(from - 1, p, at - 1), piece(p + 1, to, at)], change];
    }
  }
  // Likewise the kept character after it, text[to]; p = from would be a slide by one.
  if (room.right >= 1) {
    const kept = cost(to, at);
    for (let p = from + 1; p <= to - 1; p += 1) {
      if (text[p] !== text[to]) continue;
      const change = cost(p, at) - kept;
      if (change < bestCost) [best, bestCost] = [[piece(from, p, at), piece(p + 1, to + 1, at + 1)], change];
    }
  }
  return best;
}

/** Dice similarity of two paragraphs' words. */
function similarity(a: string, b: string): number {
  const words = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const left = words(a);
  const right = words(b);
  if (left.length === 0 && right.length === 0) return a.trim() === b.trim() ? 1 : 0;
  const counts = new Map<string, number>();
  for (const word of left) counts.set(word, (counts.get(word) ?? 0) + 1);
  let shared = 0;
  for (const word of right) {
    const count = counts.get(word) ?? 0;
    if (count > 0) {
      shared += 1;
      counts.set(word, count - 1);
    }
  }
  return (2 * shared) / (left.length + right.length);
}

type ParagraphPairing = Array<{ o?: number; e?: number }>;

/**
 * Pair the build's paragraphs with the edited ones: equal texts first, then,
 * between two equal pairs, the edited paragraph most like each build
 * paragraph, in order. An unpaired build paragraph was deleted; an unpaired
 * edited one was added.
 */
function pairParagraphs(before: readonly string[], after: readonly string[]): ParagraphPairing {
  const out: ParagraphPairing = [];
  const pending: { o: number[]; e: number[] } = { o: [], e: [] };
  const flush = () => {
    const { o, e } = pending;
    const threshold = o.length === 1 && e.length === 1 ? 0.3 : 0.5;
    // Order-preserving pairing that maximizes total similarity above the threshold.
    const n = o.length;
    const m = e.length;
    const score: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        const s = similarity(before[o[i]!]!, after[e[j]!]!);
        score[i]![j] = Math.max(score[i + 1]![j]!, score[i]![j + 1]!, s >= threshold ? score[i + 1]![j + 1]! + s : -Infinity);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m) {
        const s = similarity(before[o[i]!]!, after[e[j]!]!);
        if (s >= threshold && score[i]![j] === score[i + 1]![j + 1]! + s) {
          out.push({ o: o[i]!, e: e[j]! });
          i += 1;
          j += 1;
          continue;
        }
        if (score[i]![j] === score[i + 1]![j]) {
          out.push({ o: o[i]! });
          i += 1;
        } else {
          out.push({ e: e[j]! });
          j += 1;
        }
      } else if (i < n) {
        out.push({ o: o[i]! });
        i += 1;
      } else {
        out.push({ e: e[j]! });
        j += 1;
      }
    }
    pending.o = [];
    pending.e = [];
  };
  for (const op of align(before, after, (x, y) => x === y)) {
    for (let k = 0; k < op.count; k += 1) {
      if (op.kind === 'equal') {
        flush();
        out.push({ o: op.a + k, e: op.b + k });
      } else if (op.kind === 'delete') pending.o.push(op.a + k);
      else pending.e.push(op.b + k);
    }
  }
  flush();
  return out;
}

// ---------------------------------------------------------------------------
// Escaping

const INLINE_SPECIAL = /[\\`*_[\]{}<>~|&]/gu;

/** Text as creation Markdoc inline content: Markdown and Markdoc punctuation escaped; a line break as a hard break. */
export function escapeInline(text: string, atLineStart: boolean): string {
  const lines = text.split('\n').map((line, index) => {
    let escaped = line.replace(INLINE_SPECIAL, (char) => `\\${char}`);
    if (index > 0 || atLineStart) {
      escaped = escaped.replace(/^([ \t]*)(\d+)([.)])/u, '$1$2\\$3').replace(/^([ \t]*)([#>+\-=])/u, '$1\\$2');
    }
    return escaped;
  });
  return lines.join('\\\n');
}

/**
 * Escaped new text for a `{% paragraph-layout %}` paragraph with each TAB that
 * would start or end a source line written as `&#9;`, which Markdoc reads as
 * a TAB: Markdown strips a raw TAB there, and create refuses one. The text
 * goes between `at` and `end` in `source`; a TAB after one of its own line
 * breaks starts a line too. A TAB right inside an emphasis delimiter
 * (`**Beta<TAB>**`) is written as `&#9;` as well: whitespace there would stop
 * the delimiter closing, and an entity does not.
 */
function tabsAtLineEdges(escaped: string, source: string, at: number, end: number): string {
  const lineStart = source.lastIndexOf('\n', at - 1) + 1;
  const lineEnd = source.indexOf('\n', end);
  const startsLine = /^[ \t]*$/u.test(source.slice(lineStart, at)) || /[*_]$/u.test(source.slice(lineStart, at));
  const endsLine = /^[ \t]*\r?$/u.test(source.slice(end, lineEnd === -1 ? source.length : lineEnd)) || /^[*_]/u.test(source.slice(end));
  let out = escaped.replace(/(\\\n)(\t+)/gu, (_, br: string, tabs: string) => br + '&#9;'.repeat(tabs.length));
  if (startsLine) out = out.replace(/^\t+/u, (tabs) => '&#9;'.repeat(tabs.length));
  if (endsLine) {
    let trail = out.length;
    while (trail > 0 && out[trail - 1] === '\t') trail -= 1;
    out = out.slice(0, trail) + '&#9;'.repeat(out.length - trail);
  }
  return out;
}

/** Text as a Markdoc attribute string's content. */
function escapeAttribute(text: string): string {
  return text.replace(/[\\"]/gu, (char) => `\\${char}`);
}

/** True when `offset` starts a line of the source, after indentation and block markers only. */
function atLineStart(source: string, offset: number): boolean {
  const lineStart = source.lastIndexOf('\n', offset - 1) + 1;
  return /^[ \t]*(?:>[ \t]?)*[ \t]*(?:(?:[-*+]|\d+[.)]|#{1,6})[ \t]+)?$/u.test(source.slice(lineStart, offset));
}

// ---------------------------------------------------------------------------
// Formatting

/** A run-formatting signature as words. */
function describeFormat(signature: string): string {
  if (!signature) return 'plain';
  // A field whose runs disagree, or whose result holds a tab or break: each format, with what it covers.
  if (signature.includes('#')) return `a field laid out as ${signature.split('&').map((segment) => { const [format = '', parts = ''] = segment.split('#'); return `${describeFormat(format)} [${parts}]`; }).join(' then ')}`;
  const names: Record<string, string> = { b: 'bold', i: 'italic', strike: 'struck through', caps: 'caps', smallCaps: 'small caps', vanish: 'hidden', u: 'underlined', vertAlign: 'raised or lowered', highlight: 'highlighted', color: 'coloured' };
  return signature.split(',').map((part) => (part.endsWith('=off') ? `explicitly not ${names[part.slice(0, -4)] ?? part.slice(0, -4)}` : names[part] ?? part)).join(', ');
}

/**
 * How new bold and italic text is written: as `{% b %}` and `{% i %}` where the style profile's `emphasisFormats`
 * (#1801) change what `**` and `*` set, so the text keeps the formatting it has in Word; else as `**` and `*`. Where it
 * sets `strongEmphasis`, bold and italic text is written `{% b %}*…*{% /b %}`, not `***…***`, which that would format.
 */
type EmphasisTags = { bold: boolean; italic: boolean; strongEmphasis?: boolean };
const NO_EMPHASIS_TAGS: EmphasisTags = { bold: false, italic: false };

/** The run formatting `pull` can write as markup: bold, italic, single underline and small caps. */
function markupFor(signature: string, tags: EmphasisTags = NO_EMPHASIS_TAGS): { open: string; close: string } | undefined {
  const parts = signature ? signature.split(',') : [];
  if (parts.some((part) => part !== 'b' && part !== 'i' && part !== 'u=single' && part !== 'smallCaps')) return undefined;
  let open = '';
  let close = '';
  if (parts.includes('u=single')) {
    open += '{% u %}';
    close = `{% /u %}${close}`;
  }
  if (parts.includes('smallCaps')) {
    open += '{% smallcaps %}';
    close = `{% /smallcaps %}${close}`;
  }
  // Bold and italic text written `***…***` would take `strongEmphasis` (#1801) where the profile sets it: bold is then `{% b %}`.
  const boldTag = tags.bold || (tags.strongEmphasis === true && parts.includes('i'));
  if (parts.includes('b')) {
    open += boldTag ? '{% b %}' : '**';
    close = `${boldTag ? '{% /b %}' : '**'}${close}`;
  }
  if (parts.includes('i')) {
    open += tags.italic ? '{% i %}' : '*';
    close = `${tags.italic ? '{% /i %}' : '*'}${close}`;
  }
  return { open, close };
}

/** The formatting of a container's own text in the build, or undefined when it has none. */
function holderFormat(paragraph: SourceParagraph, built: PullParagraph, holder: number): string | undefined {
  const piece = paragraph.pieces!.find((candidate) => candidate.holder === holder && candidate.kind === 'text' && candidate.end > candidate.start);
  return piece ? built.formats[piece.start] : undefined;
}

/** The formatting of the first non-space character of a range, or of its first character. */
function leadingFormat(formats: readonly string[], text: string): string {
  const index = text.search(/\S/u);
  return formats[index === -1 ? 0 : index] ?? '';
}

/** Ranges of equal text whose run formatting differs, merged. */
function formattingChanges(
  before: PullParagraph,
  after: PullParagraph,
  equal: ReadonlyArray<{ o: number; e: number; length: number }>,
): Array<{ text: string; from: string; to: string }> {
  const out: Array<{ text: string; from: string; to: string; end: number }> = [];
  for (const range of equal) {
    for (let k = 0; k < range.length; k += 1) {
      const from = before.formats[range.o + k] ?? '';
      const to = after.formats[range.e + k] ?? '';
      if (from === to) continue;
      const char = before.text[range.o + k]!;
      const last = out.at(-1);
      if (last && last.end === range.o + k && last.from === from && last.to === to) {
        last.text += char;
        last.end += 1;
      } else out.push({ text: char, from, to, end: range.o + k + 1 });
    }
  }
  return out.filter((change) => change.text.trim()).map(({ text, from, to }) => ({ text, from, to }));
}

// ---------------------------------------------------------------------------
// Running text

/** Each section's visible header and footer: its own or inherited part, first page apart. */
type VisibleStories = Array<Record<RunningSlot, string[]>>;

type StoryLines = Array<{ text: string; signature: string }>;

/** A story's non-empty lines, with a signature of their alignment and the formatting of their own text. */
function storyLines(story: PullStory, doc: Pick<PullDocx, 'styleAlignments'>, defaultStyle: string): StoryLines | null {
  if (story === null) return null;
  return story.filter((paragraph) => paragraph.text.trim()).map((paragraph) => {
    const alignment = paragraph.alignment ?? doc.styleAlignments[paragraph.style ?? defaultStyle] ?? 'left';
    const literal = new Set<string>();
    const fieldless = paragraph.text.replaceAll(PAGE_FIELD_TOKEN, '\u0001'.repeat(PAGE_FIELD_TOKEN.length)).replaceAll(NUMPAGES_FIELD_TOKEN, '\u0001'.repeat(NUMPAGES_FIELD_TOKEN.length));
    const field = new Set<string>();
    for (let index = 0; index < fieldless.length; index += 1) {
      if (fieldless[index] === '\u0001') field.add(paragraph.formats[index] ?? '');
      else if (/\S/u.test(fieldless[index]!)) literal.add(paragraph.formats[index] ?? '');
    }
    // Alignment, the formats of its literal text, its other paragraph properties (indentation, spacing, tabs, …) and the
    // formats of its page-number fields (the field's own runs; the cached number is not read).
    const others = paragraph.properties.split(';').filter((part) => part && !part.startsWith('jc=')).join(';');
    // Last, the fields' instructions: a page number given a format switch reads the same.
    return { text: paragraph.text, signature: `${alignment}|${[...literal].sort().join('+')}|${others}|${[...field].sort().join('+')}|${paragraph.fieldInstructions.join('+')}` };
  });
}

function visibleFrom<T>(
  headers: ReadonlyArray<T | null>,
  footers: ReadonlyArray<T | null>,
  firstPage: ReadonlyArray<{ header: T | null; footer: T | null } | null>,
): Array<Record<RunningSlot, T | []>> {
  const out: Array<Record<RunningSlot, T | []>> = [];
  let header: T | null = null;
  let footer: T | null = null;
  for (let section = 0; section < Math.max(headers.length, footers.length); section += 1) {
    header = headers[section] ?? header;
    footer = footers[section] ?? footer;
    const first = firstPage[section];
    out.push({
      header: header ?? [],
      footer: footer ?? [],
      'first-page header': first ? first.header ?? [] : header ?? [],
      'first-page footer': first ? first.footer ?? [] : footer ?? [],
    });
  }
  return out;
}

/** The visible running text of a lowering's projection, as non-empty lines. */
function projectedStories(projection: Pick<CreationProjection, 'headers' | 'footers' | 'firstPage'>): VisibleStories {
  const lines = (story: string[] | null) => (story === null ? null : story.filter((line) => line.trim()));
  return visibleFrom(projection.headers.map(lines), projection.footers.map(lines), projection.firstPage.map((entry) => (entry ? { header: lines(entry.header), footer: lines(entry.footer) } : null)))
    .map((section) => Object.fromEntries(Object.entries(section).map(([slot, value]) => [slot, [...value]])) as Record<RunningSlot, string[]>);
}

function docStories(doc: PullDocx): Array<Record<RunningSlot, StoryLines>> {
  const header = (story: PullStory) => storyLines(story, doc, CREATION_STYLE.header);
  const footer = (story: PullStory) => storyLines(story, doc, CREATION_STYLE.footer);
  return visibleFrom(doc.headers.map(header), doc.footers.map(footer), doc.firstPage.map((entry) => (entry ? { header: header(entry.header), footer: footer(entry.footer) } : null)))
    .map((section) => Object.fromEntries(Object.entries(section).map(([slot, value]) => [slot, [...value]])) as Record<RunningSlot, StoryLines>);
}

const SLOTS: readonly RunningSlot[] = ['header', 'footer', 'first-page header', 'first-page footer'];
const textsOf = (lines: StoryLines) => lines.map((line) => line.text);
const sameStory = (a: StoryLines, b: StoryLines) => JSON.stringify(a) === JSON.stringify(b);

/** A page number line in one of the creation formats, or undefined. */
function pageNumberFormat(text: string): 'plain' | 'dashed' | 'page-of-total' | undefined {
  const trimmed = text.trim();
  if (trimmed === PAGE_FIELD_TOKEN) return 'plain';
  if (trimmed === `- ${PAGE_FIELD_TOKEN} -`) return 'dashed';
  if (trimmed === `Page ${PAGE_FIELD_TOKEN} of ${NUMPAGES_FIELD_TOKEN}`) return 'page-of-total';
  return undefined;
}

type RunningKeys = Partial<Record<(typeof RUNNING_TEXT_KEYS)[number], string | boolean>>;

/**
 * The running-text keys that reproduce a section's own header and footer in
 * the edited DOCX, or the reason they cannot. `inherit` is true for a slot
 * the section takes from the one before.
 */
function inferRunningKeys(doc: PullDocx, section: number): { keys: RunningKeys; problems: string[] } {
  const keys: RunningKeys = {};
  const problems: string[] = [];
  const plainText = (line: { text: string }) => !/[\t\n]/u.test(line.text) && !line.text.includes(PAGE_FIELD_TOKEN) && !line.text.includes(NUMPAGES_FIELD_TOKEN) && !/<[A-Z]+>/u.test(line.text);
  const alignmentOf = (line: { signature: string }) => line.signature.split('|')[0]!;
  const formatsOf = (line: { signature: string }) => line.signature.split('|')[1]!.split('+').filter(Boolean);
  const fieldFormatsOf = (line: { signature: string }) => (line.signature.split('|')[3] ?? '').split('+').filter(Boolean);
  for (const [slot, story] of [['header', doc.headers[section]], ['footer', doc.footers[section]]] as const) {
    for (const line of storyLines(story ?? null, doc, slot === 'header' ? CREATION_STYLE.header : CREATION_STYLE.footer) ?? []) {
      if (fieldFormatsOf(line).length > 0) problems.push(`its ${slot}'s page number is formatted (${fieldFormatsOf(line).map(describeFormat).join('; ')}), which create does not express`);
      // create writes PAGE and NUMPAGES bare; a switch (`\\* roman`) or another field is not a key.
      const switched = (line.signature.split('|')[4] ?? '').split('+').filter((instruction) => instruction && instruction !== 'PAGE' && instruction !== 'NUMPAGES');
      if (switched.length > 0) problems.push(`its ${slot} holds the field ${switched.map((instruction) => quote(instruction)).join(', ')}, which create does not write`);
    }
  }
  const header = storyLines(doc.headers[section] ?? null, doc, CREATION_STYLE.header);
  if (header !== null) {
    if (header.length === 0) {
      if (section > 0) keys.header = false;
    } else if (header.length === 1 && plainText(header[0]!)) {
      keys.header = header[0]!.text.trim();
      const alignment = alignmentOf(header[0]!);
      if (alignment === 'left' || alignment === 'right') keys['header-align'] = alignment;
      else if (alignment !== 'center') problems.push(`its header is aligned '${alignment}', which header-align cannot express`);
      if (formatsOf(header[0]!).length > 0) problems.push(`its header text is formatted (${formatsOf(header[0]!).map(describeFormat).join('; ')}), which create does not express`);
    } else {
      problems.push(`its header is ${header.length} lines or holds fields or tabs; a created header is one line of text`);
    }
  }
  type Footer = { text?: string; italic?: boolean; align?: string; number?: { format: string; align: string }; oneLine?: boolean };
  const readFooter = (lines: StoryLines): Footer | string => {
    const footer: Footer = {};
    const textLine = (line: StoryLines[number]) => {
      footer.text = line.text.trim();
      footer.align = alignmentOf(line);
      const formats = formatsOf(line);
      if (formats.length > 1 || (formats.length === 1 && formats[0] !== 'i')) return `its footer text is formatted (${formats.map(describeFormat).join('; ')}), which create does not express`;
      footer.italic = formats[0] === 'i';
      return undefined;
    };
    if (lines.length === 1 && lines[0]!.text.includes('\t')) {
      const [left, right, ...rest] = lines[0]!.text.split('\t');
      const format = right === undefined ? undefined : pageNumberFormat(right);
      if (rest.length > 0 || !format || !left!.trim() || /<[A-Z]+>/u.test(left!)) return 'its footer line holds tabs create cannot lay out';
      const problem = textLine({ ...lines[0]!, text: left! });
      if (problem) return problem;
      footer.oneLine = true;
      footer.number = { format, align: 'right' };
      return footer;
    }
    for (const line of lines) {
      const format = pageNumberFormat(line.text);
      if (format && !footer.number) footer.number = { format, align: alignmentOf(line) };
      else if (!format && plainText(line) && footer.text === undefined && !footer.number) {
        const problem = textLine(line);
        if (problem) return problem;
      } else return 'its footer is not footer text over a page number';
    }
    return footer;
  };
  const footerLines = storyLines(doc.footers[section] ?? null, doc, CREATION_STYLE.footer);
  let footer: Footer | undefined;
  if (footerLines !== null) {
    const read = readFooter(footerLines);
    if (typeof read === 'string') problems.push(read);
    else {
      footer = read;
      if (read.text === undefined && !read.number) {
        if (section > 0) keys['page-numbers'] = false;
      }
      if (read.text !== undefined) {
        keys.footer = read.text;
        if (read.italic === false) keys['footer-italic'] = false;
        if (!read.oneLine && read.align !== 'center') {
          if (read.align === 'left' || read.align === 'right') keys['footer-align'] = read.align;
          else problems.push(`its footer text is aligned '${read.align}', which footer-align cannot express`);
        }
      }
      if (read.number) {
        keys['page-numbers'] = true;
        if (read.number.format !== 'plain') keys['page-number-format'] = read.number.format;
        if (read.oneLine) keys['footer-layout'] = 'one-line';
        else if (read.number.align !== 'center') {
          if (read.number.align === 'left' || read.number.align === 'right') keys['page-number-align'] = read.number.align;
          else problems.push(`its page number is aligned '${read.number.align}', which page-number-align cannot express`);
        }
      }
    }
  }
  const first = doc.firstPage[section];
  if (first) {
    const firstHeader = storyLines(first.header, doc, CREATION_STYLE.header) ?? [];
    const ownHeader = header ?? [];
    if (!sameStory(firstHeader, ownHeader)) {
      if (firstHeader.length === 0) keys['header-first'] = 'none';
      else if (firstHeader.length === 1 && plainText(firstHeader[0]!) && (ownHeader.length === 0 || alignmentOf(firstHeader[0]!) === alignmentOf(ownHeader[0]!))) keys['header-first'] = firstHeader[0]!.text.trim();
      else problems.push('its first-page header differs from its header in more than its text');
    }
    const firstFooter = storyLines(first.footer, doc, CREATION_STYLE.footer) ?? [];
    const ownFooter = footerLines ?? [];
    if (!sameStory(firstFooter, ownFooter)) {
      const read = readFooter(firstFooter);
      if (firstFooter.length === 0) keys['footer-first'] = 'none';
      else if (typeof read !== 'string' && read.text !== undefined && footer
        && JSON.stringify(read.number) === JSON.stringify(footer.number) && read.oneLine === footer.oneLine && read.italic === footer.italic && (footer.oneLine || read.align === footer.align)) keys['footer-first'] = read.text;
      else problems.push('its first-page footer differs from its footer in more than its text');
    }
  }
  return { keys, problems };
}

/** A running-text key as a frontmatter line or a section attribute. */
function frontmatterLine(key: string, value: string | boolean): string {
  return `${key}: ${String(value)}`;
}

function sectionAttribute(key: string, value: string | boolean): string {
  return typeof value === 'boolean' ? `${key}=${value}` : `${key}="${escapeAttribute(value)}"`;
}

/**
 * Frontmatter extent, found the way Markdoc's tokenizer finds it: the first
 * line trimmed is `---`, and the block closes at the first later line that
 * trimmed is `---`. `bodyStart` and `bodyEnd` bound the lines between the
 * fences; undefined without frontmatter. Takes the LF text pull plans on
 * (see {@link readLineEndings}), so a CRLF fence is found too.
 */
function frontmatterRange(source: string): { open: number; bodyStart: number; bodyEnd: number; close: number } | undefined {
  const starts = lineStartsOf(source);
  const lineAt = (line: number) => source.slice(starts[line], starts[line + 1]).replace(/\n$/u, '');
  const count = starts.length - 1;
  if (count < 2 || lineAt(0).trim() !== '---') return undefined;
  for (let line = 1; line < count; line += 1) {
    if (lineAt(line).trim() === '---') return { open: 0, bodyStart: starts[1]!, bodyEnd: starts[line]!, close: starts[line + 1]! };
  }
  return undefined;
}

/** The splice that sets section 0's running-text keys in the frontmatter, keeping every other line. */
function frontmatterSplice(source: string, keys: RunningKeys): Splice {
  const running = new Set<string>(RUNNING_TEXT_KEYS);
  const range = frontmatterRange(source);
  const added = Object.entries(keys).map(([key, value]) => frontmatterLine(key, value!));
  if (!range) {
    return { start: 0, end: 0, text: added.length ? `---\n${added.join('\n')}\n---\n\n` : '' };
  }
  const lines = source.slice(range.bodyStart, range.bodyEnd).split('\n').slice(0, -1);
  const keyOf = (line: string) => /^([a-z-]+):/u.exec(line.trim())?.[1];
  // A running-text key written again rewrites its own line, wherever the keys are gathered: the last declaration of a
  // key, the one that sets it.
  const own = new Map(lines.map((line, index) => [keyOf(line), index] as const).filter(([key]) => key !== undefined && running.has(key)));
  const addedSources = Object.keys(keys).map((key) => own.get(key));
  const out: string[] = [];
  const sources: Array<number | undefined> = [];
  let placed = false;
  for (const [index, line] of lines.entries()) {
    const key = keyOf(line);
    if (key && running.has(key)) {
      if (!placed) {
        out.push(...added);
        sources.push(...addedSources);
      }
      placed = true;
      continue;
    }
    out.push(line);
    sources.push(index);
  }
  if (!placed) {
    out.push(...added);
    sources.push(...addedSources);
  }
  return { start: range.bodyStart, end: range.bodyEnd, text: out.length ? `${out.join('\n')}\n` : '', lineSources: sources };
}

// ---------------------------------------------------------------------------
// Planning

/** Report what a plan failed on: unmapped edits and their reasons. */
class PlanProblem {
  constructor(readonly code: string, readonly reason: string) {}
}

/**
 * The source splices for one hunk of a changed paragraph, or the reason it
 * cannot be written without moving markup. See the README's `pull` section
 * for the rules: an edit inside one container rewrites that span; an edit
 * across containers deletes from each and puts the new text into the
 * container whose formatting it has; a container (a fill-in, bold text) the
 * edit covers entirely is replaced with it; a cross-reference may only go
 * when its field went too.
 */
function planHunk(
  source: string,
  paragraph: SourceParagraph,
  built: PullParagraph,
  edited: PullParagraph,
  hunk: Hunk,
  notes: PullDiagnostic[],
  smartQuotes = false,
): { splices: Splice[]; crossReferences: number; removesMarkup?: true } | PlanProblem {
  const pieces = paragraph.pieces!;
  const holders = paragraph.holders!;
  const { oStart: a, oEnd: b } = hunk;
  const inserted = edited.text.slice(hunk.eStart, hunk.eEnd);
  // Under smart quotes (#1801) new text goes into curled text with each quote the rule would curl there written straight.
  const straightened = smartQuotes ? straightenTypedQuotes(edited.text, hunk.eStart, inserted, fieldEnds(edited)) : inserted;
  const insertedFormats = edited.formats.slice(hunk.eStart, hunk.eEnd);
  const wanted = inserted ? leadingFormat(insertedFormats, inserted) : undefined;
  // A `{% paragraph-layout %}` paragraph writes a TAB as typed (it lowers to a tab run); no other paragraph can.
  if (inserted.includes('\t') && paragraph.kind !== 'laid-out') return new PlanProblem('PULL_UNEXPRESSIBLE_TEXT', 'the new text holds a tab, which creation Markdoc writes only in a {% paragraph-layout %} paragraph');
  const mixed = () => {
    if (new Set(insertedFormats.filter((_, index) => inserted[index]!.trim())).size > 1) {
      notes.push({ code: 'PULL_DIRECT_FORMATTING', message: `the new text "${inserted}" mixes formatting (${[...new Set(insertedFormats)].map(describeFormat).join('; ')}); it is written with the formatting of the text around it` });
    }
  };
  const holderById = new Map(holders.map((holder) => [holder.id, holder]));
  const chain = (id: number): SourceHolder[] => {
    const out: SourceHolder[] = [];
    for (let at: SourceHolder | undefined = holderById.get(id); at; at = at.parent === null ? undefined : holderById.get(at.parent)) out.push(at);
    return out;
  };
  const depth = (id: number) => chain(id).length;
  // The source text for inserted[from, to) in `holder`, written at `at` (to `end`): a {% literal %} and an attribute
  // value are written as typed, since create does not curl them; elsewhere, under smart quotes, a straight quote typed
  // in Word is kept straight in a {% literal %} of its own, since the build would curl it.
  const put = (holder: number, at: number, from = 0, to = inserted.length, end = at): { text: string; kept?: number } => {
    if (holderById.get(holder)?.kind === 'attribute') return { text: escapeAttribute(inserted.slice(from, to)) };
    const verbatim = chain(holder).some((candidate) => candidate.kind === 'literal');
    const { text, standIns } = !smartQuotes || verbatim ? { text: inserted.slice(from, to) } : keptStraight(inserted.slice(from, to), straightened.slice(from, to));
    const escaped = escapeInline(text, atLineStart(source, at));
    const laidOut = paragraph.kind === 'laid-out' ? tabsAtLineEdges(escaped, source, at, end) : escaped;
    return standIns ? { text: literalStraightQuotes(laidOut, standIns), kept: countStraightQuotes(inserted.slice(from, to)) } : { text: laidOut };
  };
  const notFormatted = (holder: number) => {
    const format = holderFormat(paragraph, built, holder);
    if (wanted !== undefined && format !== undefined && format !== wanted) {
      notes.push({ code: 'PULL_DIRECT_FORMATTING', message: `the new text "${inserted.trim()}" is ${describeFormat(wanted)} in the edited DOCX but goes into ${describeFormat(format)} text` });
    }
  };

  if (a === b) {
    // A pure insertion: inside a piece of text, or at the boundary of two.
    const inside = pieces.find((piece) => piece.start < a && a < piece.end);
    if (inside) {
      if (inside.kind === 'fixed') return new PlanProblem(inside.what === 'cross-reference' ? 'PULL_EDIT_IN_CROSS_REFERENCE' : 'PULL_EDIT_IN_GENERATED_TEXT', `the insertion lands inside ${inside.what === 'cross-reference' ? 'a cross-reference' : 'generated text'} ("${inside.text}")`);
      const at = inside.raw![a - inside.start]!;
      mixed();
      notFormatted(inside.holder);
      return { splices: [{ start: at, end: at, ...put(inside.holder, at) }], crossReferences: 0 };
    }
    const left = [...pieces].reverse().find((piece) => piece.end === a && piece.end > piece.start && piece.kind !== 'fixed');
    const right = pieces.find((piece) => piece.start === a && piece.end > piece.start && piece.kind !== 'fixed');
    const candidates = [left, right].filter((piece): piece is SourcePiece => piece !== undefined);
    if (candidates.length === 0) return new PlanProblem('PULL_EDIT_CROSSES_MARKUP', 'the insertion lands between generated text and markup');
    const mark = pieces.some((piece) => piece.what === 'footnote-reference' && piece.start === a);
    const afterMark = mark && edited.footnoteReferences.includes(hunk.eStart);
    const ranked = [...candidates].sort((x, y) => {
      const match = (piece: SourcePiece) => (holderFormat(paragraph, built, piece.holder) === wanted ? 0 : 1);
      if (match(x) !== match(y)) return match(x) - match(y);
      if (mark) return (x === right) === afterMark ? -1 : 1;
      if (depth(x.holder) !== depth(y.holder)) return depth(x.holder) - depth(y.holder);
      return x === left ? -1 : 1;
    });
    // New text whose formatting changes once, matching the text on each side ("and **very** bold"), is split between them.
    if (left && right && insertedFormats.length > 1) {
      const leftFormat = holderFormat(paragraph, built, left.holder);
      const rightFormat = holderFormat(paragraph, built, right.holder);
      const cut = insertedFormats.findIndex((format) => format !== insertedFormats[0]);
      if (leftFormat !== rightFormat && cut > 0 && insertedFormats[0] === leftFormat && insertedFormats.slice(cut).every((format) => format === rightFormat)) {
        const leftAt = left.raw!.at(-1)!;
        const rightAt = right.raw![0]!;
        return {
          splices: [
            { start: leftAt, end: leftAt, ...put(left.holder, leftAt, 0, cut) },
            { start: rightAt, end: rightAt, ...put(right.holder, rightAt, cut) },
          ],
          crossReferences: 0,
        };
      }
    }
    mixed();
    const target = ranked[0]!;
    const at = target === left ? target.raw!.at(-1)! : target.raw![0]!;
    notFormatted(target.holder);
    return { splices: [{ start: at, end: at, ...put(target.holder, at) }], crossReferences: 0 };
  }

  mixed();
  // A deletion or replacement: the pieces it touches, each lifted to the outermost container it covers entirely.
  const touched = pieces.filter((piece) => (piece.end > piece.start && piece.start < b && piece.end > a) || (piece.start === piece.end && a < piece.start && piece.start < b));
  type Unit = { parent: number; rawStart: number; rawEnd: number; start: number; end: number; holder?: SourceHolder; crossReference?: boolean };
  const units: Unit[] = [];
  const seen = new Set<number>();
  // The characters that really changed: markup is removed only around text inside them, never around text the edit keeps.
  const tight = trimHunk(built, edited, hunk) ?? hunk;
  for (const [index, piece] of touched.entries()) {
    const covered = chain(piece.holder).filter((holder) => holder.kind !== 'root' && holder.kind !== 'attribute' && a <= holder.start && holder.end <= b).at(-1);
    if (covered) {
      if (!(tight.oStart <= covered.start && covered.end <= tight.oEnd)) {
        return new PlanProblem('PULL_EDIT_CROSSES_MARKUP', `the edit would remove the ${covered.kind === 'fill' ? 'fill-in' : `${covered.kind} markup`} around text it keeps ("${built.text.slice(covered.start, covered.end)}")`);
      }
      if (seen.has(covered.id)) continue;
      seen.add(covered.id);
      units.push({ parent: covered.parent!, rawStart: covered.rawStart!, rawEnd: covered.rawEnd!, start: covered.start, end: covered.end, holder: covered });
      continue;
    }
    if (piece.kind === 'fixed') {
      if (piece.crossReferenceLead && touched[index + 1]?.what === 'cross-reference') continue;
      if (piece.crossReferenceTrail && touched[index - 1]?.what === 'cross-reference') continue;
      if (piece.what === 'cross-reference' && a <= piece.start && piece.end <= b) {
        const prefix = touched[index - 1];
        const start = prefix?.crossReferenceLead && prefix.end === piece.start ? prefix.start : piece.start;
        // A suffix after the field (#1824) goes with it, touched or not: the tag writes both.
        const suffix = pieces[pieces.indexOf(piece) + 1];
        const end = suffix?.crossReferenceTrail && suffix.start === piece.end ? suffix.end : piece.end;
        if (start < a || end > b) return new PlanProblem('PULL_EDIT_IN_CROSS_REFERENCE', `the edit changes part of a cross-reference ("${built.text.slice(start, end)}")`);
        units.push({ parent: piece.holder, rawStart: piece.rawStart!, rawEnd: piece.rawEnd!, start, end, crossReference: true });
        continue;
      }
      if (piece.what === 'cross-reference') return new PlanProblem('PULL_EDIT_IN_CROSS_REFERENCE', `the edit changes part of a cross-reference ("${piece.text}")`);
      if (piece.what === 'footnote-reference') return new PlanProblem('PULL_EDIT_CROSSES_MARKUP', 'the edit spans a footnote reference');
      if (piece.what === 'fill-bracket') return new PlanProblem('PULL_EDIT_CROSSES_MARKUP', 'the edit changes the brackets of a fill-in without the whole fill-in');
      if (piece.what === 'line-break') return new PlanProblem('PULL_EDIT_CROSSES_MARKUP', 'the edit spans a line break');
      return new PlanProblem('PULL_EDIT_IN_GENERATED_TEXT', `the edit changes text the markup generates ("${piece.text}")`);
    }
    const from = Math.max(a, piece.start) - piece.start;
    const to = Math.min(b, piece.end) - piece.start;
    units.push({ parent: piece.holder, rawStart: piece.raw![from]!, rawEnd: piece.raw![to]!, start: Math.max(a, piece.start), end: Math.min(b, piece.end) });
  }
  // Consecutive units in one container whose source is contiguous form one splice.
  const groups: Unit[][] = [];
  for (const unit of units) {
    const last = groups.at(-1)?.at(-1);
    if (last && last.parent === unit.parent && last.rawEnd === unit.rawStart) groups.at(-1)!.push(unit);
    else groups.push([unit]);
  }
  let target: Unit[] | undefined;
  if (inserted) {
    target = groups.find((group) => holderFormat(paragraph, built, group[0]!.parent) === wanted)
      ?? [...groups].sort((x, y) => depth(x[0]!.parent) - depth(y[0]!.parent))[0];
    notFormatted(target![0]!.parent);
  }
  // A container the edit empties (other than the paragraph itself) would leave empty markup.
  const remaining = (holder: SourceHolder) => pieces
    .filter((piece) => piece.kind !== 'fixed' && chain(piece.holder).some((candidate) => candidate.id === holder.id))
    .reduce((count, piece) => count + [...piece.text].filter((char, k) => (piece.start + k < a || piece.start + k >= b) && char.trim()).length, 0);
  for (const holder of holders) {
    if (holder.kind === 'root' || (a <= holder.start && holder.end <= b)) continue;
    if (holder.end <= a || holder.start >= b) continue;
    const gains = target !== undefined && chain(target[0]!.parent).some((candidate) => candidate.id === holder.id) && inserted.trim() !== '';
    if (remaining(holder) === 0 && !gains) return new PlanProblem('PULL_EDIT_CROSSES_MARKUP', `the edit would empty a ${holder.kind === 'fill' ? 'fill-in' : holder.kind === 'attribute' ? 'signer attribute' : `${holder.kind} span`}`);
  }
  const splices = groups.map((group) => {
    const start = group[0]!.rawStart;
    const end = group.at(-1)!.rawEnd;
    return group === target ? { start, end, ...put(group[0]!.parent, start, 0, inserted.length, end) } : { start, end, text: '' };
  });
  // Replacing a whole container or cross-reference removes its markup on purpose; the skeleton check then does not apply.
  const removesMarkup = units.some((unit) => unit.holder !== undefined || unit.crossReference);
  return { splices, crossReferences: units.filter((unit) => unit.crossReference).length, ...(removesMarkup ? { removesMarkup: true as const } : {}) };
}

/** Where each cross-reference's field text ends in a paragraph, where smart quotes read the character before as a word. */
function fieldEnds(paragraph: PullParagraph): Set<number> {
  return new Set(paragraph.crossReferences.map((reference) => reference.offset + reference.text.length));
}

/**
 * Under smart quotes (#1801), the source edits that keep each quote right after an edit as the edited DOCX shows
 * it: a curly quote both sides show, after the edit, that the rule would now curl the other way from the straight
 * quote typed in the source, is written curly in its place (an escape or entity included). A quote the author typed
 * curly, one in `{% literal %}` or an attribute (never curled) and generated text are left alone.
 */
function requotedAfterEdits(source: string, paragraph: SourceParagraph, before: PullParagraph, after: PullParagraph, hunks: readonly Hunk[]): Splice[] {
  const splices: Splice[] = [];
  const ends = fieldEnds(after);
  hunks.forEach((hunk, index) => {
    const next = hunks[index + 1];
    if (next && next.oStart <= hunk.oEnd) return;
    const char = after.text[hunk.eEnd];
    if (char === undefined || before.text[hunk.oEnd] !== char) return;
    const straight = straightQuoteOf(char);
    if (straight === undefined || curlQuote(straight, shownBefore(after.text, hunk.eEnd, ends)) === char) return;
    const piece = paragraph.pieces?.find((candidate) => candidate.kind === 'text' && candidate.start <= hunk.oEnd && hunk.oEnd < candidate.end);
    if (!piece?.raw) return;
    const from = piece.raw[hunk.oEnd - piece.start]!;
    const to = piece.raw[hunk.oEnd - piece.start + 1]!;
    if (source.slice(from, to) === char) return;
    splices.push({ start: from, end: to, text: char });
  });
  return splices;
}

/** Inline creation markup for an added paragraph, from its runs: bold, italic, underline and small caps as markup, other formatting reported. */
function addedInline(paragraph: PullParagraph, notes: PullDiagnostic[], where: string, smartQuotes = false, tags: EmphasisTags = NO_EMPHASIS_TAGS): string {
  let out = '';
  let index = 0;
  // Under smart quotes (#1801) each quote the rule would curl where it stands is written straight, as for new text in
  // a paragraph; a straight quote typed in Word is kept straight in a {% literal %}, since the build would curl it.
  const { text, standIns } = smartQuotes ? keptStraight(paragraph.text, straightenTypedQuotes(paragraph.text, 0, paragraph.text, fieldEnds(paragraph))) : { text: paragraph.text };
  while (index < text.length) {
    const format = paragraph.formats[index] ?? '';
    let end = index + 1;
    while (end < text.length && (paragraph.formats[end] ?? '') === format) end += 1;
    const segment = text.slice(index, end);
    let markup = markupFor(format, tags);
    if (!markup) {
      notes.push({ code: 'PULL_DIRECT_FORMATTING', message: `${where}: "${segment.trim()}" is ${describeFormat(format)}, which create does not express; it is written as plain text` });
      markup = { open: '', close: '' };
    }
    const leading = /^\s*/u.exec(segment)![0];
    const trailing = /\s*$/u.exec(segment.slice(leading.length))![0];
    const core = segment.slice(leading.length, segment.length - trailing.length);
    const lineStart = out === '' || out.endsWith('\n');
    out += escapeInline(leading, lineStart);
    out += core ? `${markup.open}${escapeInline(core, out === '' || out.endsWith('\n'))}${markup.close}` : '';
    out += escapeInline(trailing, false);
    index = end;
  }
  return standIns ? literalStraightQuotes(out, standIns) : out;
}

/**
 * `w:jc` as written, as a `paragraph-layout` align value. Start and end are the
 * left and right pull already treats them as; `distribute` and the other values
 * have no align word.
 */
const LAYOUT_ALIGN: Record<string, string> = { left: 'left', start: 'left', center: 'center', right: 'right', end: 'right', both: 'justify' };

/**
 * `w:tab w:val` values a `tabs` alignment writes. `start` and `end` are left
 * out: they depend on the paragraph's direction and would rebuild as `left`
 * and `right`, which the formatting check reads as a change, so a paragraph
 * with one is left to that check.
 */
const LAYOUT_TAB_ALIGN: Record<string, ParagraphLayoutTabStop['align']> = { left: 'left', center: 'center', right: 'right', decimal: 'decimal' };

/**
 * A paragraph's own tab stops as a `tabs` value, from the properties
 * signature's `tabs(tab(leader=… pos=… val=…) …)`; undefined when it has none
 * or has one the tag cannot write (a bar, clear, start or end stop, another
 * leader, a position off the tag's list, or stops out of order).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.37
 */
function paragraphLayoutTabs(tabs: string): string | undefined {
  const stops: ParagraphLayoutTabStop[] = [];
  for (const [, inner = ''] of tabs.matchAll(/tab\(([^()]*)\)/gu)) {
    const attributes = new Map(inner.split(' ').filter(Boolean).map((pair) => pair.split('=') as [string, string]));
    const position = String(Number(attributes.get('pos') ?? '') / 1440);
    const align = LAYOUT_TAB_ALIGN[attributes.get('val') ?? ''];
    const leader = attributes.get('leader') ?? 'none';
    if (!/^\d+$/u.test(attributes.get('pos') ?? '') || !PARAGRAPH_LAYOUT_TAB_POSITIONS.includes(position) || !align) return undefined;
    if (!(PARAGRAPH_LAYOUT_TAB_LEADERS as readonly string[]).includes(leader)) return undefined;
    if ([...attributes.keys()].some((name) => !['pos', 'val', 'leader'].includes(name))) return undefined;
    if (stops.length > 0 && Number(stops.at(-1)!.position) >= Number(position)) return undefined;
    stops.push({ position, align, leader: leader as ParagraphLayoutTabStop['leader'] });
  }
  return stops.length > 0 ? formatParagraphLayoutTabs(stops) : undefined;
}

/**
 * The `{% paragraph-layout %}` attributes that write a body paragraph's own
 * alignment, left/first-line/hanging indent, tab stops and keep-with-next/keep-lines, or undefined when it sets none or sets a
 * value the tag's closed vocabulary cannot write (left to the formatting check).
 */
function paragraphLayoutAttributes(paragraph: PullParagraph, generatedKeep = false): string | undefined {
  const parts = paragraph.properties.split(';');
  // The raw value: the signature reads `distribute` as `both`, which the tag would rebuild as plain justification.
  const jc = paragraph.alignmentValue;
  const ind = parts.find((part) => part.startsWith('ind(') && part.endsWith(')'))?.slice(4, -1);
  const tabsPart = parts.find((part) => part.startsWith('tabs(') && part.endsWith(')'))?.slice(5, -1);
  const tabs = tabsPart === undefined ? undefined : paragraphLayoutTabs(tabsPart);
  if (tabsPart !== undefined && tabs === undefined) return undefined;
  // Before a legend or a signature block create sets keep-with-next itself; the tag would only repeat it.
  const keepNext = parts.includes('keepNext=true') && !generatedKeep;
  const keepLines = parts.includes('keepLines=true');
  if (jc === undefined && ind === undefined && tabs === undefined && !keepNext && !keepLines) return undefined;
  const attributes: string[] = [];
  if (jc !== undefined) {
    if (!LAYOUT_ALIGN[jc]) return undefined;
    attributes.push(`align="${LAYOUT_ALIGN[jc]}"`);
  }
  if (ind !== undefined) {
    const inches = (twips: string) => String(Number(twips) / 1440);
    let left: string | undefined;
    let firstLine: string | undefined;
    let hanging: string | undefined;
    for (const pair of ind.split(' ').filter(Boolean)) {
      const [name, value = ''] = pair.split('=');
      if (!/^\d+$/u.test(value)) return undefined;
      if (name === 'left' && (PARAGRAPH_LAYOUT_LEFT_INDENTS as readonly string[]).includes(inches(value))) left = inches(value);
      else if (name === 'firstLine' && (PARAGRAPH_LAYOUT_FIRST_LINE_INDENTS as readonly string[]).includes(inches(value))) firstLine = inches(value);
      else if (name === 'hanging' && (PARAGRAPH_LAYOUT_HANGING_INDENTS as readonly string[]).includes(inches(value))) hanging = inches(value);
      else return undefined;
    }
    // The tag cannot write both (create rejects the pair); ECMA-376 § 17.3.1.12 ignores firstLine when both are set.
    if (firstLine !== undefined && hanging !== undefined) return undefined;
    if (left !== undefined) attributes.push(`indent-left="${left}"`);
    if (firstLine !== undefined) attributes.push(`indent-first="${firstLine}"`);
    if (hanging !== undefined) attributes.push(`indent-hanging="${hanging}"`);
  }
  if (tabs !== undefined) attributes.push(`tabs="${tabs}"`);
  if (keepNext) attributes.push('keep-with-next=true');
  if (keepLines) attributes.push('keep-lines=true');
  return attributes.length > 0 ? attributes.join(' ') : undefined;
}

type AddedBlock = { kind: 'plain' | 'list' | 'quote'; markdown: string };

/**
 * The creation markup for one added paragraph, by its paragraph style.
 * `profileStyles` maps each style ID of the style profile's named paragraph
 * styles to its name: a paragraph in one is written in a
 * `{% paragraph-layout style="…" %}` tag, with its own layout as overrides.
 */
function addedBlock(paragraph: PullParagraph, notes: PullDiagnostic[], where: string, next: PullParagraph | undefined, profileStyles: ReadonlyMap<string, string>, smartQuotes = false, tags: EmphasisTags = NO_EMPHASIS_TAGS): AddedBlock | PlanProblem {
  if (paragraph.equations) return new PlanProblem('PULL_UNSUPPORTED_CONTENT', 'the paragraph holds an equation, which create does not write');
  if (!paragraph.text.trim()) return new PlanProblem('PULL_UNMAPPED_INSERTION', 'an empty paragraph cannot be written in creation Markdoc');
  // A TAB may start or end it: the one-line `{% paragraph-layout %}` it is written in keeps it (checked below).
  const core = paragraph.text.replace(/^\t+|\t+$/gu, '');
  if (core !== core.trim()) return new PlanProblem('PULL_UNEXPRESSIBLE_TEXT', 'the paragraph starts or ends with spaces, which creation Markdoc cannot write');
  if (paragraph.fields.length > 0 || paragraph.crossReferences.length > 0) return new PlanProblem('PULL_FIELD_CHANGED', `the paragraph holds fields (${[...paragraph.fields, ...paragraph.crossReferences.map(() => 'REF')].join(', ')}), which pull does not write`);
  if (paragraph.footnoteReferences.length > 0) return new PlanProblem('PULL_FOOTNOTES_CHANGED', 'the paragraph holds a footnote reference, which pull does not write');
  const inline = addedInline(paragraph, notes, where, smartQuotes, tags);
  const style = paragraph.style;
  const tabOutsideLayout = () => new PlanProblem('PULL_UNEXPRESSIBLE_TEXT', 'the paragraph holds a tab, which creation Markdoc writes only in a {% paragraph-layout %} paragraph (a body paragraph with its own layout or tab stops, or one in a profile style)');
  if (paragraph.text.includes('\t') && (paragraph.numbered || (style !== undefined && style !== CREATION_STYLE.body && !profileStyles.has(style)))) return tabOutsideLayout();
  if (paragraph.numbered || style === CREATION_STYLE.list) return { kind: 'list', markdown: inline };
  switch (style) {
    // A paragraph added in Unnumbered Heading (#1796) is a later `#` heading, as one in Title is.
    case CREATION_STYLE.title:
    case CREATION_STYLE.unnumberedHeading:
      return paragraph.text.includes('\n') ? new PlanProblem('PULL_UNEXPRESSIBLE_TEXT', 'a heading cannot hold a line break') : { kind: 'plain', markdown: `# ${inline}` };
    case CREATION_STYLE.heading1:
      return paragraph.text.includes('\n') ? new PlanProblem('PULL_UNEXPRESSIBLE_TEXT', 'a heading cannot hold a line break') : { kind: 'plain', markdown: `## ${inline}` };
    case CREATION_STYLE.heading2:
      return paragraph.text.includes('\n') ? new PlanProblem('PULL_UNEXPRESSIBLE_TEXT', 'a heading cannot hold a line break') : { kind: 'plain', markdown: `### ${inline}` };
    case CREATION_STYLE.quote:
      return { kind: 'quote', markdown: inline };
    case CREATION_STYLE.centered:
      return { kind: 'plain', markdown: `{% center %}${inline}{% /center %}` };
    case CREATION_STYLE.legend:
      return { kind: 'plain', markdown: `{% legend %}${inline}{% /legend %}` };
    case undefined:
    case CREATION_STYLE.body: {
      // A body paragraph with its own alignment or indent, as a retyped `{% paragraph-layout %}` paragraph keeps.
      const layout = paragraphLayoutAttributes(paragraph, keptWithNextBeforeStyle(next?.style));
      // A TAB is written as typed only inside a `{% paragraph-layout %}`, where it lowers to a tab run.
      if (!layout && paragraph.text.includes('\t')) return tabOutsideLayout();
      return { kind: 'plain', markdown: layout ? `{% paragraph-layout ${layout} %}${inline}{% /paragraph-layout %}` : inline };
    }
    default: {
      const name = profileStyles.get(style);
      if (name !== undefined) {
        // A paragraph in a named profile style (#1712), such as one a reader adds after a definition in Word.
        const layout = paragraphLayoutAttributes(paragraph, keptWithNextBeforeStyle(next?.style));
        return { kind: 'plain', markdown: `{% paragraph-layout style=${JSON.stringify(name)}${layout ? ` ${layout}` : ''} %}${inline}{% /paragraph-layout %}` };
      }
      if (paragraph.text.includes('\t')) return tabOutsideLayout();
      notes.push({ code: 'PULL_ADDED_PARAGRAPH_STYLE', message: `${where} has paragraph style '${style}', which create does not express; it is written as a body paragraph` });
      return { kind: 'plain', markdown: inline };
    }
  }
}

/** The 0-based end line of a source paragraph's top-level block. */
function entryEnd(map: SourceMap, entry: number): number | undefined {
  return map.entryLines[entry]?.[1];
}

/** Offset where a new block goes before 0-based line `line`, with the separation it needs. */
function blockInsertion(source: string, starts: readonly number[], line: number, markdown: string): Splice {
  const lineCount = starts.length - 1;
  if (line >= lineCount || starts[line]! >= source.length) {
    const prefix = source.endsWith('\n') ? '' : '\n';
    return { start: source.length, end: source.length, text: `${prefix}\n${markdown}\n` };
  }
  const next = source.slice(starts[line]!, starts[line + 1]!);
  // A blank line already before it (the one ending a list) separates it.
  const separated = line > 0 && source.slice(starts[line - 1]!, starts[line]!).trim() === '';
  return { start: starts[line]!, end: starts[line]!, text: `${separated ? '' : '\n'}${markdown}\n${next.trim() ? '\n' : ''}` };
}

/** Lines [start, end) as a deletion splice; the blank line after them goes too when one precedes them. */
function lineDeletion(source: string, starts: readonly number[], [first, end]: [number, number]): Splice {
  const lineCount = starts.length - 1;
  const blank = (line: number) => line >= 0 && line < lineCount && source.slice(starts[line]!, starts[line + 1]!).trim() === '';
  const stop = blank(end) && (first === 0 || blank(first - 1)) ? end + 1 : end;
  return { start: starts[first]!, end: starts[Math.min(stop, lineCount)]!, text: '' };
}

/** How many `{% literal %}` tags of a source hold only straight quotes (see {@link isQuoteLiteral}). */
function quoteLiterals(source: string): number {
  let tags = 0;
  for (const node of Markdoc.parse(source).walk()) if (isQuoteLiteral(node)) tags += 1;
  return tags;
}

/** How many straight quotes `text` holds. */
function countStraightQuotes(text: string): number {
  return [...text].filter((char) => char === '"' || char === "'").length;
}

/** Markup skeleton of a source: every node's type, tag and attributes, with adjacent text merged. */
function skeleton(source: string, quoteLiteralsAsText = false): string {
  const walk = (node: MarkdocNode): string => {
    if (node.type === 'text' || node.type === 'softbreak') return 'T';
    // Under smart quotes (#1801) pull keeps a straight quote typed in Word in a {% literal %} of its own: text, not markup.
    if (quoteLiteralsAsText && isQuoteLiteral(node)) return 'T';
    // A signer's name and date are text pull edits in place; their values are not markup.
    const attributes = Object.entries(node.attributes)
      .filter(([key]) => key !== 'content')
      .map(([key, value]) => [key, node.tag === 'signer' && (key === 'name' || key === 'date') && typeof value === 'string' ? '' : value] as const)
      .sort(([x], [y]) => x.localeCompare(y));
    const children = node.children.map(walk).join(',').replace(/T(,T)+/gu, 'T');
    return `${node.type}${node.tag ? `:${node.tag}` : ''}${attributes.length ? JSON.stringify(attributes) : ''}(${children})`;
  };
  const ast = Markdoc.parse(source);
  return `${String(ast.attributes.frontmatter ?? '')}\n${walk(ast)}`;
}

/** A source's lines as Markdoc reads them, LF only, with each line's own ending. */
type LineEndings = { text: string; endings: string[] };

/**
 * The source as Markdoc reads it: markdown-it turns every CRLF and lone CR
 * into LF before it numbers lines, so pull plans on that LF text, where its
 * offsets, line numbers and fences agree with the parse. `endings[k]` is the
 * ending line `k` had (`\r\n`, `\r` or `\n`); the last line, ending the file
 * without a break, has none.
 */
function readLineEndings(source: string): LineEndings {
  const endings = source.match(/\r\n|\r|\n/gu) ?? [];
  return { text: endings.some((ending) => ending !== '\n') ? source.replace(/\r\n?/gu, '\n') : source, endings };
}

/**
 * Where the text pull is writing came from: in order, runs of the original
 * (LF) source, `[from, to)`, and text splices wrote. A written piece may name,
 * for each line it ends with a break, the original newline it rewrites (from
 * a splice's `lineSources`).
 */
type Piece = { from: number; to: number } | { text: string; sources?: ReadonlyArray<number | undefined> };

const pieceLength = (piece: Piece) => ('text' in piece ? piece.text.length : piece.to - piece.from);

/** The pieces once `splices`, in the current text's offsets as {@link applySplices} takes them, are applied. */
function splicePieces(pieces: readonly Piece[], splices: readonly Splice[], newlines: readonly number[]): Piece[] {
  let out = [...pieces];
  for (const splice of [...splices].sort((x, y) => y.start - x.start || y.end - x.end)) {
    const before: Piece[] = [];
    const covered: Piece[] = [];
    const after: Piece[] = [];
    let at = 0;
    for (const piece of out) {
      const length = pieceLength(piece);
      if (at + length <= splice.start) before.push(piece);
      else if (at >= splice.end) after.push(piece);
      else {
        // A piece the splice cuts: the parts either side keep their text or original run.
        const cut = (from: number, to: number): Piece | undefined => {
          if (to <= from) return undefined;
          return 'text' in piece ? { text: piece.text.slice(from, to) } : { from: piece.from + from, to: piece.from + to };
        };
        const head = cut(0, Math.max(0, splice.start - at));
        const middle = cut(Math.max(0, splice.start - at), Math.min(length, splice.end - at));
        const tail = cut(Math.min(length, Math.max(0, splice.end - at)), length);
        if (head) before.push(head);
        if (middle) covered.push(middle);
        if (tail) after.push(tail);
      }
      at += length;
    }
    // A splice that rewrites only original lines carries its line sources as original newline indexes.
    let sources: Array<number | undefined> | undefined;
    if (splice.lineSources && covered.every((piece) => !('text' in piece))) {
      const from = covered.length > 0 ? (covered[0] as { from: number }).from : undefined;
      const contiguous = covered.every((piece, k) => k === 0 || (piece as { from: number }).from === (covered[k - 1] as { to: number }).to);
      if (from !== undefined && contiguous) {
        const first = newlinesBefore(newlines, from);
        sources = splice.lineSources.map((line) => (line === undefined ? undefined : first + line));
      }
    }
    out = [...before, ...(splice.text ? [sources ? { text: splice.text, sources } : { text: splice.text }] : []), ...after];
  }
  return out;
}

/** How many of the sorted `newlines` offsets lie before `offset`. */
function newlinesBefore(newlines: readonly number[], offset: number): number {
  let low = 0;
  let high = newlines.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (newlines[middle]! < offset) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * The ending of each newline of the text `pieces` spell, given the original
 * (LF text and endings). A newline copied from the original keeps its
 * ending, however far it is from the edits. Each changed region (the
 * original text between two copied runs, and what was written there, over
 * every batch of splices) is aligned on its lines of text: a line of text
 * written unchanged keeps its ending; between two such lines, written lines
 * of text take the endings of the removed lines of text in order, and blank
 * lines those of the removed blank lines in order; any other written line
 * takes the ending of the newline before it (the file's first ending, at the
 * top). The alignment is {@link align}'s, so in a region where the removed
 * and written lines left after trimming the unchanged lines at both ends
 * multiply past 4,000,000, only those end lines anchor it, and the lines
 * between pair by class in order. A written piece that names its
 * sources (the frontmatter rewrite, which gathers the running-text keys) says
 * instead which original line each written line rewrites.
 */
function pieceLineEndings(pieces: readonly Piece[], original: LineEndings, newlines: readonly number[]): string[] {
  const out: string[] = [];
  let previous: string | undefined;
  const push = (ending: string | undefined) => {
    previous = ending ?? previous ?? original.endings[0] ?? '\n';
    out.push(previous);
  };
  let copiedTo = 0;
  let written: Piece[] = [];
  // The text written so far since its last newline: the start of the line a region begins on, as written.
  let writtenLine = '';
  const extend = (text: string) => {
    const end = text.lastIndexOf('\n');
    writtenLine = end < 0 ? writtenLine + text : text.slice(end + 1);
  };
  const region = (removedTo: number) => {
    const removedFrom = copiedTo;
    const firstRemoved = newlinesBefore(newlines, removedFrom);
    const removedEndings = original.endings.slice(firstRemoved, newlinesBefore(newlines, removedTo));
    const texts = written.map((piece) => (piece as { text: string }).text);
    const only = written.length === 1 ? (written[0] as { sources?: ReadonlyArray<number | undefined> }).sources : undefined;
    if (only) {
      for (const source of only) push(source === undefined ? undefined : original.endings[source]);
    } else if (texts.some((text) => text.includes('\n'))) {
      // Lines are compared whole: a region starting mid-line gets the start of that line, as the source has it on the
      // removed side and as written so far on the written side (an earlier region may have changed it).
      const lineStart = original.text.lastIndexOf('\n', removedFrom - 1) + 1;
      const before = (original.text.slice(lineStart, removedFrom) + original.text.slice(removedFrom, removedTo)).split('\n');
      const after = (writtenLine + texts.join('')).split('\n');
      const assigned: Array<string | undefined> = new Array(after.length - 1);
      let deleted: number[] = [];
      let inserted: number[] = [];
      // A run of replaced lines between two unchanged lines of text: written lines of text take, in order, the endings
      // of the removed lines of text, and blank lines (the separators pull writes around a block) those of the removed
      // blank lines. Blank lines never anchor the alignment, so a separator kept between two retyped paragraphs does not
      // split the run.
      const flush = () => {
        for (const blank of [false, true]) {
          const removed = deleted.filter((line) => (before[line]!.trim() === '') === blank);
          inserted.filter((line) => (after[line]!.trim() === '') === blank).forEach((line, k) => {
            if (k < removed.length) assigned[line] = removedEndings[removed[k]!];
          });
        }
        deleted = [];
        inserted = [];
      };
      // Only lines that end inside the region carry an ending; the fragment after its last newline (empty when the
      // region ends at one) is left out, so it cannot stop the common-suffix scan short of an unchanged trailing line.
      for (const op of align(before.slice(0, -1), after.slice(0, -1), (x, y) => x === y && x.trim() !== '')) {
        for (let k = 0; k < op.count; k += 1) {
          if (op.kind === 'equal') {
            flush();
            assigned[op.b + k] = removedEndings[op.a + k];
          } else if (op.kind === 'delete') deleted.push(op.a + k);
          else inserted.push(op.b + k);
        }
      }
      flush();
      for (let line = 0; line < after.length - 1; line += 1) push(assigned[line]);
    }
    extend(texts.join(''));
    written = [];
  };
  for (const piece of pieces) {
    if ('text' in piece) {
      written.push(piece);
      continue;
    }
    region(piece.from);
    const first = newlinesBefore(newlines, piece.from);
    const last = newlinesBefore(newlines, piece.to);
    for (let index = first; index < last; index += 1) push(original.endings[index]);
    const end = original.text.lastIndexOf('\n', piece.to - 1);
    writtenLine = end >= piece.from ? original.text.slice(end + 1, piece.to) : writtenLine + original.text.slice(piece.from, piece.to);
    copiedTo = piece.to;
  }
  region(original.text.length);
  return out;
}

/**
 * The line endings `source`'s newlines have once each batch of `batches` (in
 * turn, each in the offsets of the text before it, as {@link applySplices}
 * takes them) is applied, given `endings`, one per newline of `source`. See
 * {@link pieceLineEndings} for the rules.
 */
function spliceLineEndings(source: string, endings: readonly string[], batches: ReadonlyArray<readonly Splice[]>): string[] {
  const newlines = [...source.matchAll(/\n/gu)].map((match) => match.index);
  let pieces: Piece[] = [{ from: 0, to: source.length }];
  for (const batch of batches) pieces = splicePieces(pieces, batch, newlines);
  return pieceLineEndings(pieces, { text: source, endings: [...endings] }, newlines);
}

/**
 * The pulled LF text with `endings[k]` on its k-th newline (see
 * {@link spliceLineEndings}). A lone CR before an empty line ending in LF
 * would read as one CRLF break, so that empty line is written with CRLF
 * instead. The result always reads back as exactly the pulled text.
 */
function writeLineEndings(pulled: string, endings: readonly string[]): string {
  const lines = pulled.split('\n');
  const kinds = new Set(endings);
  if (kinds.size === 1 && kinds.has('\n') && lines.length - 1 === endings.length) return pulled;
  const out = [...endings];
  for (let line = 1; line < out.length; line += 1) {
    if (out[line - 1] === '\r' && lines[line] === '' && out[line] === '\n') out[line] = '\r\n';
  }
  const written = lines.map((line, k) => line + (k < lines.length - 1 ? out[k] ?? '\n' : '')).join('');
  if (lines.length - 1 !== endings.length || readLineEndings(written).text !== pulled) {
    throw new DocxMarkdocError('PULL_LINE_ENDINGS', 'The pulled source could not be written in the source\'s own line endings without changing its lines; nothing was written. Convert the source to one kind of line ending and pull again.');
  }
  return written;
}

function applySplices(source: string, splices: readonly Splice[]): string {
  let out = source;
  for (const splice of [...splices].sort((x, y) => y.start - x.start || y.end - x.end)) out = out.slice(0, splice.start) + splice.text + out.slice(splice.end);
  return out;
}

/**
 * A paragraph's text as `create` projects and reads it back: with the line
 * break `create` writes after a label that has no suffix (`headingFormats`
 * `labelBreak: "line"`, #1783), which pull reads as the label's.
 */
function projectedText(paragraph: PullParagraph): string {
  return paragraph.labelBreak ? `\n${paragraph.text}` : paragraph.text;
}

function expectedParagraphs(slots: Slots): string[] {
  return [...slots.before.map((added) => added.text), ...slots.items.flatMap((item) => [...(item.text === null ? [] : [item.text]), ...item.after.map((added) => added.text)])];
}

function cloneSlots(slots: Slots): Slots {
  return { before: [...slots.before], items: slots.items.map((item) => ({ text: item.text, after: [...item.after] })) };
}

const quote = (text: string, limit = 80) => JSON.stringify(text.length > limit ? `${text.slice(0, limit - 1)}…` : text);

/**
 * Compare an edited `create` output with the build it came from and plan
 * each change against the creation source. Every planned change is applied
 * to the source one at a time and kept only when the source still lowers
 * and reads back as the paragraphs and running text expected so far, with
 * its markup skeleton unchanged by edits inside a paragraph; a change that
 * fails is reported as a diagnostic and left out. The pulled source is then
 * built in full with `create`'s checks and read back against the edited
 * DOCX.
 *
 * The source may end its lines with CRLF, CR or LF, or a mix: pull plans on
 * the LF text Markdoc parses and writes the pulled source back with each
 * line's own ending, so a CRLF file stays CRLF.
 *
 * Tracked changes are refused: `pull` reads neither the accepted nor the
 * rejected view, since either would write a choice the reviewer has not
 * made. Accept or reject them in Word first.
 */
/**
 * The page numbers a page-numbered table of contents (#1781) is compared and rebuilt with: the edited DOCX's own,
 * when its table lists as many entries as the build's (Word may have updated them, and page numbers are not source
 * text, so a changed number is not an edit), else the build's. Undefined without a page-numbered table.
 */
async function pullTableOfContentsPages(base: CreatedDocument, edited: Buffer): Promise<string[] | undefined> {
  const cached = base.lowering.tableOfContentsPages;
  if (!cached) return undefined;
  const entries = (await readCreatedDocx(edited)).tableOfContents?.entries ?? [];
  const pages = entries.map((entry) => entry.pageReference?.result);
  if (pages.length === cached.entries && pages.every((page): page is string => page !== undefined && /^[0-9A-Za-z]*$/u.test(page))) return pages;
  return cached.cached ?? undefined;
}

export async function pullCreationEdits(input: PullInput): Promise<PullResult> {
  const { profile } = input;
  // Smart quotes (#1801): the build curled the source's straight quotes, which the source keeps.
  const smartQuotes = smartQuotesOn(input.base.lowering.profile);
  // emphasisFormats (#1801): new bold or italic text is written in {% b %} or {% i %} where `**` or `*` sets otherwise.
  const emphasisFormats = input.base.lowering.profile.emphasisFormats;
  const emphasisTags: EmphasisTags = { bold: emphasisFormats?.strong !== undefined, italic: emphasisFormats?.emphasis !== undefined, strongEmphasis: emphasisFormats?.strongEmphasis !== undefined };
  const expanded = markdownFootnotes(input.source, true).source;
  const lineEndings = readLineEndings(expanded);
  // Pull plans on the source as create reads it: literal heading numbers (#1798) checked and removed, and the ids
  // they give written out, each on its own line, so line endings and source lines stay in step. A pulled source
  // therefore writes its headings without the numbers, which builds the same document. Ignorable x- tags (#1800) are
  // removed before that, as create removes them, and are not written back: the result counts them.
  const ignorable = removeIgnorableTags(lineEndings.text);
  const signatures = expandSignatureBlocks(resolveLiteralHeadingNumbers(ignorable.source), profile);
  const source = signatures.source;
  assertPullableSource(source);
  // A page-numbered table of contents is compared with the edited DOCX's page numbers: the build is redone with them.
  const tocPages = await pullTableOfContentsPages(input.base, input.edited);
  const sameCachedPages = JSON.stringify(tocPages ?? null) === JSON.stringify(input.base.lowering.tableOfContentsPages?.cached ?? null);
  input = sameCachedPages ? input : { ...input, base: await createDocumentFromMarkdoc(input.source, { ...(profile === undefined ? {} : { profile }), ...(tocPages ? { tableOfContentsPages: tocPages } : {}) }) };
  // The page numbers go with a source whose table lists as many entries; another count builds without them.
  const withPages = (text: string): { tableOfContentsPages?: string[] } => {
    if (!tocPages) return {};
    return lowerCreationMarkdoc(text, profile).tableOfContentsPages?.entries === tocPages.length ? { tableOfContentsPages: tocPages } : {};
  };
  // The named paragraph styles of the profile the build used, by style ID.
  const profileStyles = new Map(Object.keys(input.base.lowering.profile.paragraphStyles ?? {}).map((name) => [paragraphStyleId(name), name]));
  // Profile styles with their own spacing before, which create leaves to the style after a table too.
  const spacedProfileStyles = new Set(Object.entries(input.base.lowering.profile.paragraphStyles ?? {})
    .filter(([, style]) => style.spacingBeforePt !== undefined).map(([name]) => paragraphStyleId(name)));
  const built = await readPullDocx(input.base.docx);
  const edited = await readPullDocx(input.edited);
  const tracked = Object.entries(edited.trackedChanges);
  if (tracked.length > 0) {
    throw new DocxMarkdocError(
      'PULL_TRACKED_CHANGES',
      `The edited DOCX holds tracked changes (${tracked.map(([name, count]) => `${count} w:${name}`).join(', ')}). Accept or reject them in Word, save, and pull again; pull does not choose between the two views.`,
    );
  }
  if (JSON.stringify(built.paragraphs.map(projectedText)) !== JSON.stringify(input.base.readback.paragraphs)) {
    throw new Error('pull read the build differently from create\'s read-back');
  }
  // With auto-xref (#1799) the build holds a field where the source types a reference: the source keeps the text.
  const map = buildSourceMap(source, input.base.lowering.paragraphEntries, built.paragraphs, autoCrossReferenceEdits(lineEndings.text, profile), smartQuotes);
  const starts = lineStartsOf(source);
  const diagnostics: PullDiagnostic[] = [];
  const changes: PullChange[] = [];
  const plans: Plan[] = [];
  const O = built.paragraphs;
  const E = edited.paragraphs;
  const pairing = pairParagraphs(O.map((paragraph) => paragraph.text), E.map((paragraph) => paragraph.text));
  const lineOfOffset = (offset: number) => starts.findIndex((start, index) => offset < (starts[index + 1] ?? Infinity) && offset >= start) + 1;

  // Changed paragraphs and formatting changes.
  for (const pair of pairing) {
    if (pair.o === undefined || pair.e === undefined) continue;
    const before = O[pair.o]!;
    const after = E[pair.e]!;
    const sp = map.paragraphs[pair.o]!;
    const where = `paragraph ${pair.o + 1}`;
    const notes: PullDiagnostic[] = [];
    if (before.properties !== after.properties) {
      const parts = (signature: string) => new Set(signature.split(';').filter(Boolean));
      const was = parts(before.properties);
      const now = parts(after.properties);
      const changed = [...new Set([...was, ...now])].filter((part) => !(was.has(part) && now.has(part))).map((part) => part.split(/[=(]/u)[0]);
      diagnostics.push({ code: 'PULL_PARAGRAPH_FORMATTING', message: `${where}: its paragraph formatting changed (${[...new Set(changed)].join(', ')}), which create does not express`, line: sp.line, paragraph: pair.o + 1 });
    }
    const { hunks, equal } = slideCuts(before, after, wordDiff(before.text, after.text).hunks);
    for (const change of formattingChanges(before, after, equal).slice(0, 5)) {
      diagnostics.push({ code: 'PULL_DIRECT_FORMATTING', message: `${where}: "${change.text.trim()}" changed from ${describeFormat(change.from)} to ${describeFormat(change.to)}, which pull does not write`, line: sp.line, paragraph: pair.o + 1 });
    }
    if (hunks.length === 0) continue;
    const edits: PullEdit[] = hunks.map((hunk) => {
      const piece = sp.pieces?.find((candidate) => candidate.raw && candidate.start <= hunk.oStart && hunk.oStart <= candidate.end);
      const line = piece?.raw ? lineOfOffset(piece.raw[Math.min(hunk.oStart - piece.start, piece.raw.length - 1)]!) : sp.line;
      return { line, deleted: before.text.slice(hunk.oStart, hunk.oEnd), inserted: after.text.slice(hunk.eStart, hunk.eEnd) };
    });
    const change: PullChange = { kind: 'changed', paragraph: pair.o + 1, line: edits[0]!.line, before: before.text, after: after.text, edits, applied: false };
    changes.push(change);
    const fail = (code: string, reason: string) => diagnostics.push({ code, message: `${where}: ${reason}; the paragraph is left as it was`, line: change.line, paragraph: change.paragraph });
    if (sp.problem || !sp.pieces) {
      fail('PULL_PARAGRAPH_NOT_MAPPED', `its source could not be mapped (${sp.problem ?? 'unknown'})`);
      continue;
    }
    if ((after.equations ?? 0) > (before.equations ?? 0)) {
      fail('PULL_UNSUPPORTED_CONTENT', 'it holds an equation, which create does not write');
      continue;
    }
    if (JSON.stringify(before.fields) !== JSON.stringify(after.fields)) {
      fail('PULL_FIELD_CHANGED', `its fields changed (${before.fields.join(', ') || 'none'} to ${after.fields.join(', ') || 'none'})`);
      continue;
    }
    if (after.crossReferences.length > before.crossReferences.length) {
      fail('PULL_EDIT_IN_CROSS_REFERENCE', 'a cross-reference was added, which pull does not write');
      continue;
    }
    if (after.footnoteReferences.length !== before.footnoteReferences.length) {
      fail('PULL_FOOTNOTES_CHANGED', 'a footnote reference was added or removed, which pull does not write');
      continue;
    }
    const splices: Splice[] = [];
    let removedReferences = 0;
    let removesMarkup = false;
    let problem: PlanProblem | undefined;
    // The hunks as planned: a word hunk, or the narrower one planned in its place.
    const plannedHunks: Hunk[] = [];
    for (const hunk of hunks) {
      // A word hunk that crosses markup may still be expressible once the characters it keeps are trimmed
      // ("Plain **bold**" to "Plai**ld**" deletes from each side): plan that narrower edit when the word one fails.
      const wordNotes: PullDiagnostic[] = [];
      let planned = planHunk(source, sp, before, after, hunk, wordNotes, smartQuotes);
      let plannedHunk = hunk;
      const narrow = trimHunk(before, after, hunk);
      // A word plan that removes markup is also retried narrowly: "foo{% literal %}bar" to "quxbar" edits "foo" only.
      const removes = !(planned instanceof PlanProblem) && planned.removesMarkup === true;
      if ((planned instanceof PlanProblem || wordNotes.length > 0 || removes) && narrow) {
        const narrowNotes: PullDiagnostic[] = [];
        const retry = planHunk(source, sp, before, after, narrow, narrowNotes, smartQuotes);
        if (!(retry instanceof PlanProblem) && narrowNotes.length === 0) {
          planned = retry;
          wordNotes.length = 0;
          plannedHunk = narrow;
        }
      }
      plannedHunks.push(plannedHunk);
      notes.push(...wordNotes);
      if (planned instanceof PlanProblem) {
        problem = planned;
        break;
      }
      splices.push(...planned.splices);
      removedReferences += planned.crossReferences;
      if (planned.removesMarkup) removesMarkup = true;
    }
    // Smart quotes (#1801): an edit just before a quote it keeps can change how the rule reads that quote ("said “Hi”"
    // to "said“Hi”" would rebuild as "said”Hi”"). The quote keeps the character the edited DOCX shows: where the
    // source's straight quote would now curl the other way, the curly one is written in its place.
    if (smartQuotes && !problem) splices.push(...requotedAfterEdits(source, sp, before, after, plannedHunks));
    if (!problem && removedReferences !== before.crossReferences.length - after.crossReferences.length) {
      problem = new PlanProblem('PULL_EDIT_IN_CROSS_REFERENCE', 'the text of a cross-reference changed while its field stayed');
    }
    if (problem) {
      fail(problem.code, problem.reason);
      continue;
    }
    for (const note of notes) diagnostics.push({ ...note, message: `${where}: ${note.message}`, line: change.line, paragraph: pair.o + 1 });
    const index = pair.o;
    const text = projectedText(after);
    plans.push({ changes: [change], splices, apply: (slots) => { slots.items[index]!.text = text; }, keepsSkeleton: !removesMarkup, where: { line: change.line, paragraph: index + 1 } });
  }

  // Deleted paragraphs, by block. The empty paragraph after a section-ending table goes with the table.
  const deleted = pairing.filter((pair) => pair.e === undefined).map((pair) => pair.o!);
  const deletedSet = new Set(deleted);
  const entryParagraphs = (entry: number) => map.paragraphs.filter((paragraph) => paragraph.entry === entry).map((paragraph) => paragraph.index);
  const byEntry = new Map<number, number[]>();
  for (const index of deleted) {
    let entry = map.paragraphs[index]!.entry;
    if (entry === -1 && index > 0) {
      const table = map.paragraphs[index - 1]!.entry;
      if (table !== -1 && entryParagraphs(table).every((other) => deletedSet.has(other))) entry = table;
    }
    byEntry.set(entry, [...(byEntry.get(entry) ?? []), index]);
  }
  const entryPlans = new Map<number, Plan>();
  const replacedLists = new Set<MarkdocNode>();
  let lastBuilt = -1;
  /**
   * An added numbered paragraph that pairing places after a stretch of deleted paragraphs (a list retyped together with
   * the bridge after it, and perhaps the list after that) belongs to the deleted list item in that stretch that carries
   * its numbering instance, when the next list does not: that item, or undefined to place it after the paragraph before.
   */
  const numberingOf = (properties: string) => /(?:^|;)num=([^/;]*)\//u.exec(properties)?.[1];
  const listItemBehind = (after: number, added: number): number | undefined => {
    const wanted = numberingOf(E[added]!.properties);
    if (wanted === undefined) return undefined;
    let back = after;
    while (back >= 0 && deletedSet.has(back) && !(map.paragraphs[back]!.listItem && numberingOf(O[back]!.properties) === wanted)) back -= 1;
    // A surviving item of that list ends the stretch too: an item added to the list before a deleted bridge.
    if (back === after || back < 0 || !map.paragraphs[back]!.listItem || numberingOf(O[back]!.properties) !== wanted) return undefined;
    let ahead = after + 1;
    while (ahead < O.length && deletedSet.has(ahead)) ahead += 1;
    return ahead < O.length && map.paragraphs[ahead]!.listItem && numberingOf(O[ahead]!.properties) === wanted ? undefined : back;
  };
  /** The heir-marker edits by offset, and the delimiter each list a deletion re-delimits takes (for added items too). */
  const heirMarkers = new Map<number, Splice>();
  const listDelimiters = new Map<MarkdocNode, string>();
  for (const [entry, indexes] of byEntry) {
    const reports = indexes.map((index) => {
      const sp = map.paragraphs[index]!;
      const report: Extract<PullChange, { kind: 'deleted' }> = { kind: 'deleted', paragraph: index + 1, line: sp.line, endLine: sp.endLine, text: O[index]!.text, applied: false };
      return report;
    });
    changes.push(...reports);
    const unmapped = (reason: string, which = reports) => {
      for (const report of which) diagnostics.push({ code: 'PULL_UNMAPPED_DELETION', message: `paragraph ${report.paragraph}: ${reason}; it is left in the source`, line: report.line, paragraph: report.paragraph });
    };
    if (entry === -1) {
      unmapped('it is the empty paragraph generation adds after a table');
      continue;
    }
    const all = entryParagraphs(entry);
    const lines = map.entryLines[entry];
    if (all.every((index) => deletedSet.has(index)) && lines) {
      // The whole block goes, and a page break placed before it with it.
      const splices = [lineDeletion(source, starts, lines)];
      const previous = map.ast.children[entry - 1];
      if (previous?.type === 'tag' && previous.tag === 'page-break' && map.entryLines[entry - 1]) splices.push(lineDeletion(source, starts, map.entryLines[entry - 1]!));
      const removed = [...indexes];
      const plan: Plan = { changes: reports, splices, apply: (slots) => { for (const index of removed) slots.items[index]!.text = null; }, keepsSkeleton: false, where: { line: reports[0]!.line, paragraph: indexes[0]! + 1 } };
      plans.push(plan);
      entryPlans.set(entry, plan);
      continue;
    }
    const coveredByParent = new Set<number>();
    for (const [k, index] of indexes.entries()) {
      const sp = map.paragraphs[index]!;
      const report = reports[k]!;
      if (coveredByParent.has(index)) continue;
      if (sp.kind === 'table-cell') {
        unmapped('a table cell cannot be deleted on its own; create a table without it', [report]);
        continue;
      }
      if (!sp.ownLines || !['list-item', 'quote', 'centered', 'legend', 'laid-out'].includes(sp.kind)) {
        unmapped('it cannot be deleted without the rest of its block', [report]);
        continue;
      }
      let own = sp.ownLines;
      const removed = [index];
      const covered: typeof reports = [report];
      if (sp.listItem && sp.listItem.nested.length > 0) {
        if (!sp.listItem.nested.every((nested) => deletedSet.has(nested))) {
          unmapped('a list item with nested items that stay cannot be deleted on its own', [report]);
          continue;
        }
        const last = map.paragraphs[sp.listItem.nested.at(-1)!]!;
        own = [own[0], Math.max(own[1], last.ownLines?.[1] ?? last.endLine)];
        for (const nested of sp.listItem.nested) {
          coveredByParent.add(nested);
          removed.push(nested);
          const nestedReport = reports.find((candidate) => candidate.paragraph === nested + 1);
          if (nestedReport) covered.push(nestedReport);
        }
      }
      // The first item of an ordered list sets its start: the first item that stays takes its marker. The items deleted
      // before it go in the same plan, as one deletion, so that no other plan edits the lines the marker edit shifts.
      const item = sp.listItem;
      let heirMarker: Splice | undefined;
      if (item && /^\d+[.)]$/u.test(item.marker)) {
        const siblings = map.paragraphs.filter((other) => other.listItem?.list === item.list && other.listItem.indent === item.indent);
        if (siblings[0] === sp) {
          const heir = siblings.find((other) => !deletedSet.has(other.index));
          if (heir?.ownLines && heir.listItem!.marker !== item.marker) {
            for (const leading of siblings.slice(1, siblings.indexOf(heir))) {
              const descendants = leading.listItem!.nested;
              if (!descendants.every((nested) => deletedSet.has(nested)) || !leading.ownLines) break;
              const last = descendants.length > 0 ? map.paragraphs[descendants.at(-1)!]! : leading;
              own = [own[0], Math.max(own[1], last.ownLines?.[1] ?? last.endLine)];
              for (const index of [leading.index, ...descendants]) {
                coveredByParent.add(index);
                removed.push(index);
                const leadingReport = reports.find((candidate) => candidate.paragraph === index + 1);
                if (leadingReport) covered.push(leadingReport);
              }
            }
            const at = starts[heir.ownLines[0]]! + heir.listItem!.indent.length;
            heirMarker = { start: at, end: at + heir.listItem!.marker.length, text: item.marker };
            heirMarkers.set(at, heirMarker);
          }
        }
      }
      // Not the blank lines that end the list: lineDeletion takes the one after only when the list goes with it.
      if (sp.listItem) {
        let end = own[1];
        while (end - 1 > own[0] && source.slice(starts[end - 1]!, starts[end] ?? source.length).trim() === '') end -= 1;
        own = [own[0], end];
      }
      const splices = [lineDeletion(source, starts, own), ...(heirMarker ? [heirMarker] : [])];
      plans.push({ changes: covered, splices, apply: (slots) => { for (const r of removed) slots.items[r]!.text = null; }, keepsSkeleton: false, where: { line: report.line, paragraph: index + 1 } });
    }
  }

  // Added paragraphs, in runs: each run goes after the build paragraph before it.
  const runs: Array<{ after: number; next: number | undefined; paragraphs: number[] }> = [];
  let lastO = -1;
  for (const pair of pairing) {
    if (pair.o !== undefined) {
      lastO = pair.o;
      for (const open of runs) if (open.next === undefined && open.after !== lastO) open.next = pair.o;
      continue;
    }
    const open = runs.at(-1);
    // Numbered paragraphs of another numbering instance, and a numbered paragraph next to an unnumbered one, start a
    // run of their own: each goes to its own list, or after the block before it.
    const last = open?.paragraphs.at(-1);
    const sameList = last === undefined || (E[pair.e!]!.numbered === E[last]!.numbered && (!E[last]!.numbered || numberingOf(E[last]!.properties) === numberingOf(E[pair.e!]!.properties)));
    if (open && open.after === lastO && open.next === undefined && sameList) open.paragraphs.push(pair.e!);
    else runs.push({ after: lastO, next: undefined, paragraphs: [pair.e!] });
  }
  // Unnumbered paragraphs added after a list's deleted first items, or before the items that replace them, go before
  // that list, not inside or after it.
  runs.forEach((run, k) => {
    if (run.after < 0 || E[run.paragraphs[0]!]!.numbered) return;
    const following = runs[k + 1]?.after === run.after ? runs[k + 1] : undefined;
    const added = following ? E[following.paragraphs[0]!]! : undefined;
    // The item those items replace: the paragraph before them, or one behind deleted paragraphs after it.
    const replaced = added?.numbered ? (listItemBehind(run.after, following!.paragraphs[0]!) ?? run.after) : run.after;
    const item = map.paragraphs[replaced]!.listItem;
    if (!item || !deletedSet.has(replaced)) return;
    if (added?.numbered && numberingOf(added.properties) !== numberingOf(O[replaced]!.properties)) return;
    let first = replaced;
    while (first > 0 && deletedSet.has(first - 1) && map.paragraphs[first - 1]!.listItem?.list === item.list) first -= 1;
    if (first > 0 && map.paragraphs[first - 1]!.listItem?.list === item.list) return;
    run.after = first - 1;
  });

  // Lists a deletion leaves next to each other: Markdown joins two adjacent lists of one kind and delimiter, so along
  // each run of lists that end up adjacent, a list that would share the delimiter of the one before takes another
  // (`-`, `*`, `+`; `.`, `)`), not the next one's where it can. Its marker edits go with the deletion that joined the run.
  {
    // A list whose items were all retyped stays a list: numbered paragraphs added after one of its deleted items.
    // Entries an added unnumbered paragraph follows: it is written after the entry, so lists either side stay apart.
    const separated = new Set(runs.filter((run) => run.after >= 0 && !E[run.paragraphs[0]!]!.numbered).map((run) => map.paragraphs[run.after]!.entry));
    for (const pair of pairing) {
      if (pair.o !== undefined) lastBuilt = pair.o;
      else if (lastBuilt >= 0 && E[pair.e!]!.numbered) {
        const behind = listItemBehind(lastBuilt, pair.e!) ?? lastBuilt;
        if (deletedSet.has(behind) && map.paragraphs[behind]!.listItem) replacedLists.add(map.paragraphs[behind]!.listItem!.list);
      }
    }
    const entryGone = (entry: number) => {
      const node = map.ast.children[entry];
      if (node && replacedLists.has(node)) return false;
      const held = entryParagraphs(entry);
      return held.length > 0 ? held.every((index) => deletedSet.has(index)) : node?.type === 'tag' && node.tag === 'page-break' && entryPlans.has(entry + 1);
    };
    const topItems = (list: MarkdocNode) => {
      const items = map.paragraphs.filter((paragraph) => paragraph.listItem?.list === list && paragraph.ownLines);
      const indent = Math.min(...items.map((paragraph) => paragraph.listItem!.indent.length));
      return items.filter((paragraph) => paragraph.listItem!.indent.length === indent);
    };
    const delimiterOf = (marker: string) => (/^\d/u.test(marker) ? marker.slice(-1) : marker);
    const survivors = map.ast.children.map((node, entry) => ({ node, entry })).filter(({ entry }) => !entryGone(entry));
    let assigned: string | undefined;
    let joinedBy: Plan | undefined;
    for (let k = 0; k < survivors.length; k += 1) {
      const { node, entry } = survivors[k]!;
      const items = node.type === 'list' ? topItems(node) : [];
      if (items.length === 0) {
        assigned = undefined;
        joinedBy = undefined;
        continue;
      }
      const ordered = /^\d/u.test(items[0]!.listItem!.marker);
      const original = delimiterOf(items[0]!.listItem!.marker);
      const previous = survivors[k - 1];
      let apart = false;
      for (let gap = previous?.entry ?? entry; gap < entry; gap += 1) apart ||= separated.has(gap);
      const adjacentSameKind = !apart && assigned !== undefined && previous && previous.node.type === 'list' && /^\d/u.test(topItems(previous.node)[0]!.listItem!.marker) === ordered;
      // The deletion that joins this list to the one before, when one does.
      for (let gap = (previous?.entry ?? -1) + 1; gap < entry; gap += 1) joinedBy = entryPlans.get(gap) ?? joinedBy;
      if (!adjacentSameKind || original !== assigned) {
        assigned = original;
        continue;
      }
      const choices = ordered ? ['.', ')'] : ['-', '*', '+'];
      const nextNode = survivors[k + 1]?.node;
      const nextItems = nextNode?.type === 'list' ? topItems(nextNode) : [];
      const nextDelimiter = nextItems.length > 0 && /^\d/u.test(nextItems[0]!.listItem!.marker) === ordered ? delimiterOf(nextItems[0]!.listItem!.marker) : undefined;
      const pick = choices.find((choice) => choice !== assigned && choice !== nextDelimiter) ?? choices.find((choice) => choice !== assigned)!;
      assigned = pick;
      if (!joinedBy) continue;
      listDelimiters.set(node, pick);
      for (const paragraph of items) {
        if (deletedSet.has(paragraph.index)) continue;
        const { indent, marker } = paragraph.listItem!;
        const at = starts[paragraph.ownLines![0]]! + indent.length;
        // A marker an heir already takes over changes delimiter in that one edit.
        const heir = heirMarkers.get(at);
        if (heir) heir.text = `${heir.text.slice(0, -1)}${pick}`;
        else joinedBy.splices.push({ start: at, end: at + marker.length, text: ordered ? `${marker.slice(0, -1)}${pick}` : pick });
      }
    }
  }

  for (const run of runs) {
    // The next build paragraph that stays: the run is inserted before it.
    let next = run.next;
    while (next !== undefined && deletedSet.has(next)) next = next + 1 < O.length ? next + 1 : undefined;
    const prev = run.after >= 0 ? map.paragraphs[run.after] : undefined;
    const nextParagraph = next === undefined ? undefined : map.paragraphs[next];
    const report: PullChange = { kind: 'added', afterParagraph: run.after + 1, afterLine: prev?.endLine ?? 0, paragraphs: run.paragraphs.map((index) => E[index]!.text), applied: false };
    changes.push(report);
    const notes: PullDiagnostic[] = [];
    const fail = (code: string, reason: string) => diagnostics.push({ code, message: `paragraph added after paragraph ${run.after + 1}: ${reason}; it is not written`, line: report.afterLine || undefined });
    const blocks: AddedBlock[] = [];
    let problem: PlanProblem | undefined;
    for (const index of run.paragraphs) {
      const block = addedBlock(E[index]!, notes, `the added paragraph ${quote(E[index]!.text, 40)}`, E[index + 1], profileStyles, smartQuotes, emphasisTags);
      if (block instanceof PlanProblem) {
        problem = block;
        break;
      }
      blocks.push(block);
    }
    if (problem) {
      fail(problem.code, problem.reason);
      continue;
    }
    if (new Set(blocks.map((block) => block.kind)).size > 1) {
      fail('PULL_UNMAPPED_INSERTION', 'the added paragraphs mix list items, quotes and other paragraphs');
      continue;
    }
    const kind = blocks[0]!.kind;
    const sameBlock = (x: SourceParagraph | undefined, y: SourceParagraph | undefined) => x !== undefined && y !== undefined && x.entry === y.entry && x.entry !== -1;
    let splice: Splice | undefined;
    // The list item behind a deleted bridge, when the added items carry its numbering.
    const behindIndex = kind === 'list' ? listItemBehind(run.after, run.paragraphs[0]!) : undefined;
    const listPrev = behindIndex === undefined ? prev : map.paragraphs[behindIndex];
    const listAfter = behindIndex ?? run.after;
    if (kind === 'list' && (listPrev?.listItem || nextParagraph?.listItem)) {
      const context = listPrev?.listItem ? listPrev : nextParagraph!;
      let item = context.listItem!;
      // In place of an item that was deleted (an item retyped from scratch), where it started; else after it.
      const replacing = context === listPrev && deletedSet.has(listAfter);
      let line = context === listPrev && !replacing ? context.ownLines?.[1] : context.ownLines?.[0];
      // Directly after the item's own text, not after the blank line that ends the list.
      if (line !== undefined && context === listPrev && !replacing) {
        while (line - 1 > context.ownLines![0] && source.slice(starts[line - 1]!, starts[line] ?? source.length).trim() === '') line -= 1;
      }
      if (line === undefined) {
        fail('PULL_UNMAPPED_INSERTION', 'the list item it follows has no source lines');
        continue;
      }
      // A list a deletion re-delimits gives its added items the same delimiter.
      const delimiter = listDelimiters.get(item.list);
      if (delimiter !== undefined) item = { ...item, marker: /^\d/u.test(item.marker) ? `${item.marker.slice(0, -1)}${delimiter}` : delimiter };
      // Items replacing a list's first items (the whole list retyped) start it where it started.
      if (replacing && /^\d+[.)]$/u.test(item.marker)) {
        const siblings = map.paragraphs.filter((other) => other.listItem?.list === item.list && other.listItem.indent === item.indent);
        const first = siblings[0]!.listItem!;
        if (siblings.slice(0, siblings.indexOf(context) + 1).every((other) => deletedSet.has(other.index))) item = { ...item, marker: delimiter === undefined ? first.marker : `${first.marker.slice(0, -1)}${delimiter}` };
      }
      const text = blocks.map((block) => `${item.indent}${item.marker} ${block.markdown.replaceAll('\\\n', `\\\n${item.indent}${' '.repeat(item.marker.length + 1)}`)}\n`).join('');      // A list whose every item was deleted takes the blank line after it along: the new items keep one.
      const survivors = map.paragraphs.some((other) => other.listItem?.list === item.list && !deletedSet.has(other.index));
      const ending = replacing && !survivors && (starts[line] ?? source.length) < source.length ? '\n' : '';

      splice = { start: starts[line] ?? source.length, end: starts[line] ?? source.length, text: (starts[line] ?? source.length) === source.length && !source.endsWith('\n') ? `\n${text}` : `${text}${ending}` };
    } else if (kind === 'quote' && prev?.quote && prev.ownLines) {
      const line = prev.ownLines[1];
      const text = blocks.map((block) => `>\n> ${block.markdown.replaceAll('\\\n', '\\\n> ')}\n`).join('');
      splice = { start: starts[line] ?? source.length, end: starts[line] ?? source.length, text };
    } else {
      if (kind === 'list') notes.push({ code: 'PULL_ADDED_PARAGRAPH_STYLE', message: 'a numbered paragraph outside a list is written as a body paragraph' });
      if (sameBlock(prev, nextParagraph)) {
        fail('PULL_UNMAPPED_INSERTION', `it sits inside a ${prev!.kind === 'table-cell' ? 'table' : prev!.kind === 'list-item' ? 'list' : 'block'} that it would split`);
        continue;
      }
      const markdown = blocks.map((block) => (block.kind === 'quote' ? `> ${block.markdown.replaceAll('\\\n', '\\\n> ')}` : block.markdown)).join('\n\n');
      // After the block holding the previous paragraph (a generated paragraph belongs to the table before it).
      let anchor = run.after;
      while (anchor >= 0 && map.paragraphs[anchor]!.entry === -1) anchor -= 1;
      if (anchor >= 0) {
        const end = entryEnd(map, map.paragraphs[anchor]!.entry);
        if (end === undefined) {
          fail('PULL_UNMAPPED_INSERTION', 'the block it follows has no source lines');
          continue;
        }
        splice = { ...blockInsertion(source, starts, end, markdown), block: markdown };
      } else {
        const first = map.paragraphs.find((paragraph) => paragraph.entry !== -1);
        const line = first ? map.entryLines[first.entry]?.[0] : undefined;
        const offset = line === undefined ? source.length : starts[line]!;
        splice = { start: offset, end: offset, text: `${markdown}\n\n` };
      }
    }
    for (const note of notes) diagnostics.push({ ...note, message: `paragraph added after paragraph ${run.after + 1}: ${note.message}`, line: report.afterLine || undefined });
    const texts = run.paragraphs.map((index) => projectedText(E[index]!));
    // The slot of the list item it replaces, when a deleted bridge or list lies between them.
    const after = listAfter;
    const order = run.paragraphs[0]!;
    const apply = (slots: Slots) => {
      const into = after < 0 ? slots.before : slots.items[after]!.after;
      const at = into.findIndex((added) => added.order > order);
      into.splice(at === -1 ? into.length : at, 0, ...texts.map((text, k) => ({ text, order: order + k })));
    };
    // Under smart quotes each straight quote typed in an added paragraph is kept in a {% literal %} (see addedInline).
    const kept = smartQuotes ? run.paragraphs.reduce((sum, index) => sum + (keptStraight(E[index]!.text, E[index]!.text).standIns ? countStraightQuotes(E[index]!.text) : 0), 0) : 0;
    plans.push({ changes: [report], splices: [kept > 0 ? { ...splice, kept } : splice], apply, keepsSkeleton: false, where: { line: report.afterLine }, order });
  }

  // An insertion where a deleted block was goes where the block started, so the deletion cannot swallow it.
  const deletions = plans.flatMap((plan) => plan.splices).filter((splice) => splice.start < splice.end && splice.text === '');
  const deletionPlan = new Map(plans.flatMap((plan) => plan.splices.map((splice) => [splice, plan] as const)));
  // An insertion moved into a deleted block's place is verified with that deletion, as one replacement: alone, the
  // deletion can read back differently (a table left last gains the empty paragraph that follows a final table).
  const joined = new Map<Plan, Plan>();
  for (const plan of plans) {
    for (const splice of plan.splices) {
      if (splice.start !== splice.end) continue;
      // A deletion of the last block ends where an insertion after it starts.
      const covering = deletions.find((deletion) => deletion.start < splice.start && (splice.start < deletion.end || (splice.block !== undefined && splice.start === deletion.end && deletion.end === source.length)));
      if (!covering) continue;
      if (plan.splices.length === 1 && plan.order !== undefined && deletionPlan.get(covering) !== plan) joined.set(plan, deletionPlan.get(covering)!);
      splice.start = splice.end = covering.start;
      // Whole paragraphs that went after the deleted block now open the place it took, so they are separated from
      // what follows it by a blank line, as the deleted block was (a paragraph retyped from scratch is such a pair).
      if (splice.block !== undefined) {
        const rest = source.slice(covering.end);
        splice.text = rest === '' || /^[ \t]*(\n|$)/u.test(rest) ? `${splice.block}\n` : `${splice.block}\n\n`;
      }
    }
  }
  // Later edited insertions first: of two at one offset, the one applied later is written before the other.
  for (const [insertion, deletion] of [...joined].sort(([x], [y]) => y.order! - x.order!)) {
    const { apply } = deletion;
    deletion.splices.push(...insertion.splices);
    deletion.changes.push(...insertion.changes);
    deletion.apply = (slots) => { apply(slots); insertion.apply(slots); };
    plans.splice(plans.indexOf(insertion), 1);
  }

  // Document-level content create cannot express.
  if (edited.comments > built.comments) diagnostics.push({ code: 'PULL_COMMENTS', message: `the edited DOCX has ${edited.comments - built.comments} comment mark(s) or comment(s); creation Markdoc has no comments, so they are not carried` });
  for (const [element, count] of Object.entries(edited.unsupported)) {
    const was = built.unsupported[element] ?? 0;
    if (count > was) diagnostics.push({ code: 'PULL_UNSUPPORTED_CONTENT', message: `the edited DOCX has ${count - was} w:${element} element(s) create does not write; their content is not carried` });
  }
  if (edited.equations.length > built.equations.length) {
    diagnostics.push({ code: 'PULL_UNSUPPORTED_CONTENT', message: `the edited DOCX has ${edited.equations.length - built.equations.length} equation(s) create does not write; they are not carried: ${edited.equations.join('; ')}` });
  }
  if (edited.evenPageStories !== built.evenPageStories || edited.evenAndOddHeaders !== built.evenAndOddHeaders) {
    diagnostics.push({ code: 'PULL_HEADER_UNMAPPED', message: `the edited DOCX has ${edited.evenPageStories} even-page header or footer reference(s)${edited.evenAndOddHeaders ? ' and different odd and even pages' : ''}; create writes no even-page running text, so they are not carried` });
  }
  if (edited.settings !== built.settings) {
    diagnostics.push({ code: 'PULL_DOCUMENT_SETTINGS', message: `the document's layout settings changed (${built.settings || 'defaults'} to ${edited.settings || 'defaults'}); create does not write them, so they are not carried` });
  }
  if (edited.properties !== built.properties) {
    diagnostics.push({ code: 'PULL_DOCUMENT_PROPERTIES', message: `the document properties changed (${built.properties} to ${edited.properties}); edit title, author, subject, description, keywords or category in the frontmatter` });
  }
  if (edited.pageSetup.length !== built.pageSetup.length) {
    diagnostics.push({ code: 'PULL_SECTION_STRUCTURE', message: `the edited DOCX has ${edited.pageSetup.length} section(s), the build ${built.pageSetup.length}; pull does not add or remove {% section %} tags` });
  }
  edited.pageSetup.forEach((setup, section) => {
    const was = built.pageSetup[section];
    if (was !== undefined && was !== setup) diagnostics.push({ code: 'PULL_PAGE_SETUP', message: `section ${section + 1}: its page setup changed (${was} to ${setup}); create sets page size and margins from the style profile`, section: section + 1 });
  });
  if (built.documentDefaults !== null && edited.documentDefaults !== built.documentDefaults) {
    diagnostics.push({ code: 'PULL_STYLE_CHANGED', message: `the document defaults changed (${built.documentDefaults} to ${edited.documentDefaults ?? 'none'}); create sets them from the style profile` });
  }
  for (const [style, signature] of Object.entries(built.styles)) {
    const now = Object.hasOwn(edited.styles, style) ? edited.styles[style] : undefined;
    if (now === undefined) diagnostics.push({ code: 'PULL_STYLE_CHANGED', message: `style ${style} was deleted; create sets its styles from the style profile, so a rebuild would restore it` });
    else if (now !== signature) diagnostics.push({ code: 'PULL_STYLE_CHANGED', message: `style ${style} changed (${signature} to ${now}); create sets its styles from the style profile` });
  }
  if (JSON.stringify(edited.footnotes) !== JSON.stringify(built.footnotes)) {
    diagnostics.push({ code: 'PULL_FOOTNOTES_CHANGED', message: 'the footnotes changed (their text, formatting or number); pull does not write footnote edits, so they are not carried' });
  }

  // Apply and verify each body plan, last in the source first.
  let current = source;
  let verifiedSource = source;
  // Where each part of `current` came from, carried through every splice written to it, for its line endings.
  const newlines = [...source.matchAll(/\n/gu)].map((match) => match.index);
  let pieces: Piece[] = [{ from: 0, to: source.length }];
  let slots: Slots = { before: [], items: O.map((paragraph) => ({ text: projectedText(paragraph), after: [] })) };
  const builtStories = docStories(built);
  const editedStories = docStories(edited);
  const projectedNow = (text: string): { projection: CreationProjection } | { error: string } => {
    try {
      return { projection: lowerCreationMarkdoc(text, profile, {}, withPages(text)).projection };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  };
  let storiesExpected = projectedStories(input.base.lowering.projection);
  const verify = (candidate: string, expected: Slots, stories: VisibleStories, plan?: Plan): string | undefined => {
    const lowered = projectedNow(candidate);
    if ('error' in lowered) return `the source would no longer build (${lowered.error})`;
    const want = expectedParagraphs(expected);
    const got = lowered.projection.paragraphs;
    if (JSON.stringify(want) !== JSON.stringify(got)) {
      const index = want.findIndex((text, k) => text !== got[k]);
      const at = index === -1 ? want.length : index;
      return `the source would read back ${quote(got[at] ?? '(nothing)')} where ${quote(want[at] ?? '(nothing)')} is expected`;
    }
    if (JSON.stringify(projectedStories(lowered.projection)) !== JSON.stringify(stories)) return 'the running text would change';
    // Quote-only literals pull writes are text; one the source holds is not removed.
    if (plan?.keepsSkeleton && (skeleton(candidate, smartQuotes) !== skeleton(verifiedSource, smartQuotes) || (smartQuotes && quoteLiterals(candidate) < quoteLiterals(verifiedSource)))) return 'the edit would change the markup around it';
    return undefined;
  };
  // Each plan's splices are in the original source's offsets: they are moved past the splices already applied, and a
  // plan that would edit inside one is not written.
  const applied: Splice[] = [];
  let straightQuotesKept = 0;
  const moved = (offset: number) => offset + applied.reduce((sum, splice) => sum + (splice.start < splice.end && splice.end <= offset ? splice.text.length - (splice.end - splice.start) : splice.start === splice.end && splice.start < offset ? splice.text.length : 0), 0);
  const lastStart = (plan: Plan) => Math.max(...plan.splices.map((s) => s.start));
  for (const plan of [...plans].sort((x, y) => lastStart(y) - lastStart(x) || (x.order !== undefined && y.order !== undefined ? y.order - x.order : 0))) {
    // A party label and its tabs are generated from the opening tag. Moving an edit
    // through those spans could turn a label edit into a change to the entity name.
    const generated = plan.splices.some(edit => signatures.replacements.some(span => !span.editable && (
      edit.start < span.end && edit.end > span.start ||
      edit.start === edit.end && edit.start === span.start && !span.original.trim() && source[span.start] !== '\\')));
    if (generated) {
      diagnostics.push({ code: 'PULL_EDIT_NOT_VERIFIED', message: 'Edit the party label or signature layout in the source.', line: plan.where.line });
      continue;
    }
    const overlapping = plan.splices.some((splice) => applied.some((done) => done.start < done.end && ((splice.start > done.start && splice.start < done.end) || (splice.end > done.start && splice.end < done.end) || (splice.start <= done.start && splice.end >= done.end && splice.start < splice.end))));
    if (overlapping) {
      diagnostics.push({ code: 'PULL_EDIT_NOT_VERIFIED', message: `${plan.where.paragraph ? `paragraph ${plan.where.paragraph}` : 'an added paragraph'}: it overlaps another edit written to the same source lines; the change is not written`, line: plan.where.line || undefined, ...(plan.where.paragraph ? { paragraph: plan.where.paragraph } : {}) });
      continue;
    }
    const placed = plan.splices.map((splice) => ({ ...splice, start: moved(splice.start), end: moved(splice.end) }));
    const candidate = applySplices(current, placed);
    const expected = cloneSlots(slots);
    plan.apply(expected);
    // Re-expand edited literal markers before parsing so a new number cannot open a list.
    const candidatePieces = splicePieces(pieces, placed, newlines);
    let check = candidate;
    if (signatures.replacements.length) {
      try {
        check = expandSignatureBlocks(restoreSignatureBlocks(candidate, candidatePieces, signatures.replacements), profile).source;
      } catch (error) {
        if (!(error instanceof DocxMarkdocError)) throw error;
        diagnostics.push({ code: 'PULL_EDIT_NOT_VERIFIED', message: error.message, line: plan.where.line });
        continue;
      }
    }
    const problem = verify(check, expected, storiesExpected, plan);
    if (problem) {
      diagnostics.push({ code: 'PULL_EDIT_NOT_VERIFIED', message: `${plan.where.paragraph ? `paragraph ${plan.where.paragraph}` : 'an added paragraph'}: ${problem}; the change is not written`, line: plan.where.line || undefined, ...(plan.where.paragraph ? { paragraph: plan.where.paragraph } : {}) });
      continue;
    }
    verifiedSource = check;
    pieces = candidatePieces;
    current = candidate;
    slots = expected;
    applied.push(...plan.splices);
    straightQuotesKept += plan.splices.reduce((sum, splice) => sum + (splice.kept ?? 0), 0);
    for (const change of plan.changes) change.applied = true;
  }

  // Running text: each section whose visible header or footer changed, first to last.
  const sectionCount = Math.max(builtStories.length, editedStories.length);
  const sectionTags = map.ast.children.map((node, index) => ({ node, index })).filter(({ node }) => node.type === 'tag' && node.tag === 'section');
  for (let section = 0; section < sectionCount; section += 1) {
    const was = builtStories[section];
    const now = editedStories[section];
    if (!was || !now) continue;
    // First-page slots are reported only where a first page has its own (w:titlePg) on either side.
    const firstPages = built.firstPage[section] != null || edited.firstPage[section] != null;
    const slotsChanged = SLOTS.filter((slot) => !sameStory(was[slot], now[slot]) && (firstPages || !slot.startsWith('first-page')));
    if (slotsChanged.length === 0) continue;
    const tag = section === 0 ? undefined : sectionTags[section - 1];
    const line = section === 0 ? 1 : (tag?.node.lines[0] ?? 0) + 1;
    const reports = slotsChanged.map((slot): PullChange => ({ kind: 'running-text', section: section + 1, slot, line, before: textsOf(was[slot]), after: textsOf(now[slot]), applied: false }));
    changes.push(...reports);
    // A rebuild that already shows the edited running text (an inheriting section after an earlier one changed) needs nothing.
    const already = projectedNow(current);
    const currentStories = 'projection' in already ? projectedStories(already.projection) : undefined;
    const editedTexts = Object.fromEntries(SLOTS.map((slot) => [slot, textsOf(now[slot])])) as Record<RunningSlot, string[]>;
    const formatsMatch = SLOTS.every((slot) => JSON.stringify(was[slot].map((l) => l.signature)) === JSON.stringify(now[slot].map((l) => l.signature)));
    // A section that declares no running text of its own inherits it, formatting included; the final rebuild comparison checks that.
    const ownStory = (slot: RunningSlot) => (slot === 'header' ? edited.headers[section] : slot === 'footer' ? edited.footers[section] : edited.firstPage[section]?.[slot === 'first-page header' ? 'header' : 'footer'] ?? null);
    const inherits = slotsChanged.every((slot) => ownStory(slot) === null);
    if (currentStories && JSON.stringify(currentStories[section]) === JSON.stringify(editedTexts) && (formatsMatch || inherits) && section > 0) {
      storiesExpected = currentStories;
      for (const report of reports) report.applied = true;
      continue;
    }
    const failed = (reason: string) => diagnostics.push({ code: slotsChanged.some((slot) => slot.includes('header')) ? 'PULL_HEADER_UNMAPPED' : 'PULL_FOOTER_UNMAPPED', message: `section ${section + 1}: the ${slotsChanged.join(' and ')} changed, but ${reason}; it is not written`, line, section: section + 1 });
    const { keys, problems } = inferRunningKeys(edited, section);
    if (problems.length > 0) {
      failed(problems.join('; '));
      continue;
    }
    let splice: Splice;
    if (section === 0) splice = frontmatterSplice(current, keys);
    else {
      if (!tag) {
        failed('the source has no {% section %} tag for it');
        continue;
      }
      // Re-find the tag in the current source: earlier splices moved it.
      const currentAst = Markdoc.parse(current);
      const currentTag = currentAst.children.filter((node) => node.type === 'tag' && node.tag === 'section')[section - 1];
      const currentStarts = lineStartsOf(current);
      const lines = currentTag?.lines ?? [];
      if (!currentTag || lines.length === 0) {
        failed('its {% section %} tag could not be found');
        continue;
      }
      const attributes = Object.entries(keys).map(([key, value]) => sectionAttribute(key, value!));
      const first = Math.min(...lines);
      const last = Math.max(...lines);
      splice = { start: currentStarts[first]!, end: currentStarts[last] ?? current.length, text: `{% section${attributes.length ? ` ${attributes.join(' ')}` : ''} /%}\n` };
    }
    const candidate = applySplices(current, [splice]);
    const lowered = projectedNow(candidate);
    if ('error' in lowered) {
      failed(`the keys it needs do not build (${lowered.error})`);
      continue;
    }
    const nextStories = projectedStories(lowered.projection);
    if (JSON.stringify(nextStories[section]) !== JSON.stringify(editedTexts) || JSON.stringify(lowered.projection.paragraphs) !== JSON.stringify(expectedParagraphs(slots))) {
      failed('the keys that express it do not reproduce it');
      continue;
    }
    pieces = splicePieces(pieces, [splice], newlines);
    current = candidate;
    storiesExpected = nextStories;
    for (const report of reports) report.applied = true;
  }

  /**
   * What the paragraph texts, formats and running text do not show: list
   * labels and table structure, compared once the texts agree. With nothing
   * applied the build stands for the rebuild, so a numbering or table edit
   * alone is still reported.
   */
  const structureDiagnostics = (rebuiltDoc: PullDocx): PullDiagnostic[] => {
    const out: PullDiagnostic[] = [];
    const index = E.findIndex((paragraph, k) => paragraph.label !== rebuiltDoc.paragraphs[k]?.label);
    if (index !== -1) {
      const label = (value: string | undefined) => quote((value ?? '').split('|')[0] || '(none)');
      out.push({ code: 'PULL_NUMBERING_CHANGED', message: `paragraph ${index + 1} is numbered ${label(E[index]!.label)} in the edited DOCX and ${label(rebuiltDoc.paragraphs[index]?.label)} in the rebuild; pull does not write list numbering (start values, restarts, formats), so it is not carried` });
    }
    // A footnote mark moved or reformatted, or a bookmark moved, within text that reads the same: the texts and the
    // notes do not show it.
    const marked = E.findIndex((paragraph, k) => JSON.stringify(paragraph.footnoteReferences) !== JSON.stringify(rebuiltDoc.paragraphs[k]?.footnoteReferences ?? []));
    if (marked !== -1) {
      out.push({ code: 'PULL_FOOTNOTES_CHANGED', message: `paragraph ${marked + 1}'s footnote marks read at offsets ${JSON.stringify(E[marked]!.footnoteReferences)} in the edited DOCX and ${JSON.stringify(rebuiltDoc.paragraphs[marked]?.footnoteReferences ?? [])} in the rebuild; pull does not move a footnote mark, so it is not carried` });
    }
    const markFormatted = E.findIndex((paragraph, k) => JSON.stringify(paragraph.footnoteMarks) !== JSON.stringify(rebuiltDoc.paragraphs[k]?.footnoteMarks ?? []));
    if (markFormatted !== -1) {
      out.push({ code: 'PULL_FOOTNOTES_CHANGED', message: `paragraph ${markFormatted + 1}'s footnote mark is formatted ${E[markFormatted]!.footnoteMarks.map((format) => describeFormat(format)).join('; ') || '(none)'} in the edited DOCX and ${(rebuiltDoc.paragraphs[markFormatted]?.footnoteMarks ?? []).map((format) => describeFormat(format)).join('; ') || '(none)'} in the rebuild; pull does not write a footnote mark's formatting, so it is not carried` });
    }
    // Where a bookmark ends is compared only for one a cross-reference shows, as Word may leave text typed at a
    // heading's end outside its bookmark; there the range is what an updated cross-reference displays.
    const targets = new Set([...edited.referenceTargets, ...rebuiltDoc.referenceTargets]);
    const shownRanges = (paragraph: PullParagraph | undefined) => (paragraph?.bookmarkRanges ?? []).filter((range) => targets.has(range.slice(0, range.indexOf('@'))));
    const anchored = E.findIndex((paragraph, k) => JSON.stringify(paragraph.bookmarks) !== JSON.stringify(rebuiltDoc.paragraphs[k]?.bookmarks ?? []));
    // A moved bookmark is reported once, by where it starts.
    const ranged = anchored !== -1 ? -1 : E.findIndex((paragraph, k) => JSON.stringify(shownRanges(paragraph)) !== JSON.stringify(shownRanges(rebuiltDoc.paragraphs[k])));
    if (ranged !== -1) {
      out.push({ code: 'PULL_BOOKMARKS_CHANGED', message: `paragraph ${ranged + 1}'s cross-referenced bookmarks cover ${shownRanges(E[ranged]).map((range) => quote(range)).join(', ') || '(none)'} in the edited DOCX and ${shownRanges(rebuiltDoc.paragraphs[ranged]).map((range) => quote(range)).join(', ') || '(none)'} in the rebuild; pull does not change what an anchor covers, so it is not carried` });
    }
    if (anchored !== -1) {
      const shown = (paragraph: PullParagraph | undefined) => (paragraph?.bookmarks ?? []).map((bookmark) => quote(bookmark)).join(', ') || '(none)';
      out.push({ code: 'PULL_BOOKMARKS_CHANGED', message: `paragraph ${anchored + 1}'s bookmarks are ${shown(E[anchored])} in the edited DOCX and ${shown(rebuiltDoc.paragraphs[anchored])} in the rebuild; pull does not add, remove or move a bookmark (an anchor such as \`{% #target %}\`), so the change is not carried` });
    }
    // Another field given a switch, or moved within text that reads the same, reads the same.
    const switched = E.findIndex((paragraph, k) => JSON.stringify(paragraph.fieldPositions) !== JSON.stringify(rebuiltDoc.paragraphs[k]?.fieldPositions ?? []));
    if (switched !== -1) {
      const shown = (paragraph: PullParagraph | undefined) => (paragraph?.fieldInstructions ?? []).map((instruction) => quote(instruction)).join(', ') || '(none)';
      out.push({ code: 'PULL_FIELD_CHANGED', message: `paragraph ${switched + 1}'s fields are ${shown(E[switched])} in the edited DOCX and ${shown(rebuiltDoc.paragraphs[switched])} in the rebuild; pull does not write field instructions, so the change is not carried` });
    }
    // A cross-reference retargeted or given other switches keeps its text, so the texts do not show it.
    // So does one moved between two places with the same text: each is compared with where it reads.
    const instructions = (paragraph: PullParagraph | undefined) => (paragraph?.crossReferences ?? []).map((reference) => reference.instruction);
    const placed = (paragraph: PullParagraph | undefined) => (paragraph?.crossReferences ?? []).map((reference) => `${reference.offset}:${reference.instruction}`);
    const retargeted = E.findIndex((paragraph, k) => JSON.stringify(placed(paragraph)) !== JSON.stringify(placed(rebuiltDoc.paragraphs[k])));
    if (retargeted !== -1) {
      const shown = (paragraph: PullParagraph | undefined) => instructions(paragraph).map(quote).join(', ') || '(none)';
      const moved = JSON.stringify(instructions(E[retargeted])) === JSON.stringify(instructions(rebuiltDoc.paragraphs[retargeted]));
      out.push({ code: 'PULL_EDIT_IN_CROSS_REFERENCE', message: moved
        ? `paragraph ${retargeted + 1}'s cross-reference reads at another place in the edited DOCX than in the rebuild, within text that reads the same; pull does not move a cross-reference, so it is not carried`
        : `paragraph ${retargeted + 1}'s cross-reference fields are ${shown(E[retargeted])} in the edited DOCX and ${shown(rebuiltDoc.paragraphs[retargeted])} in the rebuild; pull does not retarget a cross-reference or change its switches, so it is not carried` });
    }
    if (JSON.stringify(edited.tables) !== JSON.stringify(rebuiltDoc.tables)) {
      const table = Math.max(0, edited.tables.findIndex((signature, k) => signature !== rebuiltDoc.tables[k]));
      const count = edited.tables.length === rebuiltDoc.tables.length ? '' : ` (${edited.tables.length} table(s) in the edited DOCX, ${rebuiltDoc.tables.length} in the rebuild)`;
      out.push({ code: 'PULL_TABLE_STRUCTURE', message: `table ${table + 1}'s structure or layout differs between the edited DOCX and the rebuild${count}: merged or split cells, rows, column widths, borders or shading; pull does not write table layout, so it is not carried` });
    }
    return out;
  };

  const appliedAny = changes.some((change) => change.applied);
  if (!appliedAny) {
    if (changes.length === 0) diagnostics.push(...structureDiagnostics(built));
    return { changes, diagnostics, complete: changes.length === 0 && diagnostics.length === 0, ignorableTagsDropped: 0, straightQuotesKept: 0 };
  }

  // The pulled source, in the source's own line endings, must build with every create check, and read back as the
  // edited DOCX.
  const uniform = lineEndings.endings.every((ending) => ending === '\n');
  if (!uniform && pieces.map((piece) => ('text' in piece ? piece.text : source.slice(piece.from, piece.to))).join('') !== current) {
    throw new DocxMarkdocError('PULL_LINE_ENDINGS', 'The pulled source lost track of which lines it rewrote, so it could not be written in the source\'s own line endings; nothing was written. Convert the source to one kind of line ending and pull again.');
  }
  const authored = restoreSignatureBlocks(current, pieces, signatures.replacements);
  const pulledSource = uniform ? authored : writeLineEndings(authored, pieceLineEndings(pieces, lineEndings, newlines));
  let rebuilt: CreatedDocument;
  try {
    rebuilt = await createDocumentFromMarkdoc(pulledSource, { ...(profile === undefined ? {} : { profile }), ...withPages(pulledSource) });
  } catch (error) {
    throw new DocxMarkdocError('PULL_REBUILD_FAILED', `The pulled source does not pass create's checks: ${error instanceof Error ? error.message : String(error)}`, error instanceof DocxMarkdocError ? error.details : undefined);
  }
  const rebuiltDoc = await readPullDocx(rebuilt.docx);
  const allApplied = changes.every((change) => change.applied);
  let differs: string | undefined;
  const rebuiltTexts = rebuiltDoc.paragraphs.map((paragraph) => paragraph.text);
  const editedTexts = E.map((paragraph) => paragraph.text);
  if (JSON.stringify(rebuiltTexts) !== JSON.stringify(editedTexts)) {
    const index = editedTexts.findIndex((text, k) => text !== rebuiltTexts[k]);
    differs = `paragraph ${index + 1} reads ${quote(rebuiltTexts[index] ?? '(nothing)')} in the rebuild and ${quote(editedTexts[index] ?? '(nothing)')} in the edited DOCX`;
  } else {
    const index = E.findIndex((paragraph, k) => JSON.stringify(paragraph.formats) !== JSON.stringify(rebuiltDoc.paragraphs[k]!.formats));
    // Paragraph formatting too: an added paragraph's (its mark set in 72 pt, say) is compared nowhere else.
    // Numbering instance ids are the build's own (a deleted list renumbers the rest), so each is compared as the list
    // it opens, in the order lists first appear: a paragraph moved into another list still differs.
    const listed = (paragraphs: readonly PullParagraph[]) => {
      const order = new Map<string, number>();
      return paragraphs.map((paragraph) => paragraph.properties.replace(/(^|;)num=([^/;]*)\//gu, (_match, lead: string, id: string) => {
        if (!order.has(id)) order.set(id, order.size);
        return `${lead}num=#${order.get(id)}/`;
      }));
    };
    const editedListed = listed(E);
    const rebuiltListed = listed(rebuiltDoc.paragraphs);
    // The spacing create puts above the first paragraph after a table is its own: a rebuild sets it where a paragraph
    // now follows a table and drops it where one no longer does, as it would for any source.
    const builtOf = new Map(pairing.filter((pair) => pair.o !== undefined && pair.e !== undefined).map((pair) => [pair.e!, pair.o!]));
    const afterTable = (paragraphs: readonly PullParagraph[], k: number) => k > 0 && paragraphs[k - 1]!.inTableCell && !paragraphs[k]!.inTableCell;
    const generatedSpacing = new Set(O.flatMap((paragraph, j) => (afterTable(O, j) ? paragraph.properties.split(';').filter((piece) => /^spacing\(before=\d+\)$/u.test(piece)) : [])));
    const without = (properties: string, part: string) => properties.split(';').filter((piece) => piece !== part).join(';');
    // So is the keep-with-next create sets on the paragraph before a legend or a first signer.
    const keepsWithNext = (paragraphs: readonly PullParagraph[], k: number) => keptWithNextBeforeStyle(paragraphs[k + 1]?.style);
    const keepOnly = (k: number) => {
      const part = 'keepNext=true';
      const built = builtOf.get(k);
      // The rebuild sets it on a paragraph that now comes before one; one that already did and lost it was edited.
      if (rebuiltListed[k]!.split(';').includes(part) && without(rebuiltListed[k]!, part) === editedListed[k] && keepsWithNext(rebuiltDoc.paragraphs, k) && (built === undefined || !keepsWithNext(O, built))) return true;
      return editedListed[k]!.split(';').includes(part) && without(editedListed[k]!, part) === rebuiltListed[k] && built !== undefined && keepsWithNext(O, built) && O[built]!.properties.split(';').includes(part);
    };
    const tableSpacingOnly = (k: number) => {
      const partOf = (properties: string) => properties.split(';').find((piece) => /^spacing\(before=\d+\)$/u.test(piece));
      const rebuiltPart = partOf(rebuiltListed[k]!);
      if (rebuiltPart && without(rebuiltListed[k]!, rebuiltPart) === editedListed[k] && afterTable(rebuiltDoc.paragraphs, k)) return true;
      const editedPart = partOf(editedListed[k]!);
      if (editedPart === undefined || without(editedListed[k]!, editedPart) !== rebuiltListed[k]) return false;
      const built = builtOf.get(k);
      if (built !== undefined) return afterTable(O, built) && O[built]!.properties.split(';').includes(editedPart);
      // An added paragraph Word split from one that has it (Enter at its end) carries it too, unless its style sets its
      // own spacing before: create then writes none after a table, so the direct spacing is the reader's and a rebuild
      // would lose it.
      if (E[k]!.style !== undefined && spacedProfileStyles.has(E[k]!.style)) return false;
      const neighbourHas = [E[k - 1], E[k + 1]].some((neighbour) => neighbour?.properties.split(';').includes(editedPart));
      return neighbourHas && generatedSpacing.has(editedPart);
    };
    const formatted = E.findIndex((_paragraph, k) => editedListed[k] !== rebuiltListed[k] && !tableSpacingOnly(k) && !keepOnly(k));
    if (index !== -1) differs = `paragraph ${index + 1}'s run formatting differs between the rebuild and the edited DOCX`;
    else if (formatted !== -1) {
      differs = `paragraph ${formatted + 1}'s paragraph formatting differs between the rebuild and the edited DOCX`;
      if (!diagnostics.some((diagnostic) => diagnostic.code === 'PULL_PARAGRAPH_FORMATTING')) {
        diagnostics.push({ code: 'PULL_PARAGRAPH_FORMATTING', message: `paragraph ${formatted + 1} of the edited DOCX has paragraph formatting (${E[formatted]!.properties || 'none'}) the rebuild does not (${rebuiltDoc.paragraphs[formatted]!.properties || 'none'}), which create does not express` });
      }
    } else if (JSON.stringify(docStories(rebuiltDoc)) !== JSON.stringify(editedStories)) differs = 'the visible header or footer differs between the rebuild and the edited DOCX';
  }
  if (!differs) diagnostics.push(...structureDiagnostics(rebuiltDoc));
  if (differs && allApplied && diagnostics.length === 0) diagnostics.push({ code: 'PULL_REBUILD_DIFFERS', message: `${differs}; create --replace will not accept the rebuild over the edited DOCX` });
  return { changes, diagnostics, pulledSource, complete: allApplied && diagnostics.length === 0 && differs === undefined, ignorableTagsDropped: ignorable.removed, ...(expanded !== input.source ? { markdownFootnotesConverted: true } : {}), straightQuotesKept: pulledSource === undefined ? 0 : straightQuotesKept };
}

export { pairParagraphs, readLineEndings, slideCuts, spliceLineEndings, wordDiff, writeLineEndings };

/**
 * Pull does not carry notes to draft (#1708): an edited comment or footnote
 * that came from a `{% rationale %}` has no place in the source pull writes,
 * and comments mode builds differ with the options a build was run with. A
 * source holding `{% ntd %}` or `{% rationale %}` is refused before the
 * certificate or the edited DOCX is read and before anything is written, so
 * the notes in it are never lost or rewritten.
 */
export function assertPullableSource(source: string): void {
  // The CLI runs this check before it has a profile to expand layout with.
  const ast = source.includes('signature-block') ? signatureBlockDocument(source.split(/\r\n?|\n/u)) : Markdoc.parse(source);
  if (sourceHasNotes(ast)) {
    throw new DocxMarkdocError(
      'PULL_NOTES_UNSUPPORTED',
      'The source holds notes to draft ({% ntd %} or {% rationale %}); pull does not carry edits back into a source with notes, so neither the certificate nor the edited DOCX was read and nothing was written. Make the edits in the .mdoc and build again.',
    );
  }
}

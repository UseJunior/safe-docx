import type { Node as MarkdocNode } from '@markdoc/markdoc';
import { creationError } from './validate.js';

/**
 * Curly quotes from straight ones (`typography.smartQuotes`, #1801).
 *
 * A source is typed with straight quotes (`"` and `'`); a typeset document
 * shows curly ones. With the style profile's `"typography": {"smartQuotes":
 * true}`, create turns each straight quote in the source's text into a curly
 * one, by one rule, the rule of Word's "straight quotes with smart quotes"
 * AutoFormat:
 *
 * - A quote opens (`“`, `‘`) at the start of a paragraph's text, or after
 *   white space (a space, a no-break space, a tab, a line break), an opening
 *   bracket `(`, `[` or `{`, a dash (`-`, `‐` to `―`) or an opening quote
 *   (`“`, `‘`).
 * - Every other quote closes (`”`, `’`); a single one is then also the
 *   apostrophe (`Seller's` becomes `Seller’s`).
 *
 * The character before a quote is the one the paragraph shows before it,
 * across inline markup: bold, italic, `{% u %}`, `{% smallcaps %}` and a
 * note-to-draft anchor are read through (`**"Widget"**`, `"**Widget**"`); a
 * `{% fill %}` shows its brackets (a quote just inside one opens, one just
 * after it closes); a cross-reference (`{% xref /%}`) reads as a word, so
 * `{% xref to="s1" /%}'s` takes an apostrophe; a footnote reference mark
 * reads as nothing. A soft or hard line break reads as white space.
 *
 * Left as typed: a curly quote the author typed; the text of a
 * `{% literal %}` tag, the one way to keep a straight quote in text; an
 * `{% esign-anchor %}` marker; and every attribute value and frontmatter
 * value (running headers and footers, signer names and dates, a run-in
 * paragraph's heading, an xref label, document properties), which is
 * written exactly as typed. Code spans and fences are not part of the
 * creation grammar.
 *
 * Like Word, the rule reads only the character before the quote, so a
 * leading apostrophe after a space opens: `'90s` and `rock 'n' roll` become
 * `‘90s` and `rock ‘n’ roll`, and a prime after a digit closes (`5'10"`
 * becomes `5’10”`). Type the curly character (`’90s`) or use
 * `{% literal %}` where that is not what is meant.
 *
 * The rule is applied to the parsed tree, after `auto-xref` (#1799) has
 * linked the source's plain-text references, so a quote next to a linked
 * reference ("Section 2.01's", `"Section 2.01"`) reads the reference as the
 * word it was. It changes no other character, and so no digit and no word
 * Section or Article.
 */

/** The curly quotes, by family: the opening and the closing one. */
export const CURLY_QUOTES = { '"': { open: '“', close: '”' }, "'": { open: '‘', close: '’' } } as const;

export type StraightQuote = keyof typeof CURLY_QUOTES;

/** The straight quote a curly one stands for, or undefined for any other character. */
export function straightQuoteOf(char: string): StraightQuote | undefined {
  if (char === '“' || char === '”') return '"';
  if (char === '‘' || char === '’') return "'";
  return undefined;
}

const isStraightQuote = (char: string): char is StraightQuote => char === '"' || char === "'";

/**
 * Whether a quote after `previous` (the character the paragraph shows just before it, undefined at the start of
 * the paragraph's text) opens. Linear and without regular expressions over the text.
 */
export function opensAfter(previous: string | undefined): boolean {
  if (previous === undefined) return true;
  if (previous === ' ' || previous === '\t' || previous === '\n' || previous === '\r' || previous === ' ' || previous === ' ' || previous === ' ') return true;
  if (/\s/u.test(previous)) return true;
  if (previous === '(' || previous === '[' || previous === '{') return true;
  if (previous === '-' || (previous >= '‐' && previous <= '―')) return true;
  return previous === '“' || previous === '‘';
}

/** The curly quote a straight `quote` becomes after `previous`. */
export function curlQuote(quote: StraightQuote, previous: string | undefined): string {
  return opensAfter(previous) ? CURLY_QUOTES[quote].open : CURLY_QUOTES[quote].close;
}

/** Whether a resolved style profile asks for smart quotes. */
export function smartQuotesOn(profile: { typography?: { smartQuotes?: boolean } } | undefined): boolean {
  return profile?.typography?.smartQuotes === true;
}

/** Stands in for a cross-reference's text when the character before a quote is read: a word. */
const WORD = 'x';

/** Tags whose text is written as typed: its quotes stay straight. */
const VERBATIM_TAGS: ReadonlySet<string> = new Set(['literal', 'esign-anchor']);

type RunState = { previous: string | undefined };

/** The last character of `text` (a whole code point), or `previous` for empty text. */
function lastChar(text: string, previous: string | undefined): string | undefined {
  if (text === '') return previous;
  const code = text.codePointAt(text.length - 1);
  if (code !== undefined && code >= 0xdc00 && code <= 0xdfff && text.length >= 2) return text.slice(-2);
  return text[text.length - 1];
}

/** Curl one text node's straight quotes after `state.previous`, and move `state.previous` to its end. */
function curlText(content: string, state: RunState): string {
  let out = '';
  let previous = state.previous;
  for (const char of content) {
    const next = isStraightQuote(char) ? curlQuote(char, previous) : char;
    out += next;
    previous = next;
  }
  state.previous = previous;
  return out;
}

/** Text of a verbatim subtree as the paragraph shows it, to move `state.previous` past it. */
function shownText(node: MarkdocNode): string {
  if (node.type === 'text' || node.type === 'code') return String(node.attributes.content ?? '');
  if (node.type === 'softbreak' || node.type === 'hardbreak') return '\n';
  return node.children.map(shownText).join('');
}

/** Curl the inline content of one paragraph, in place, with the character before it in `state`. */
function curlRun(node: MarkdocNode, state: RunState): void {
  switch (node.type) {
    case 'text':
      node.attributes.content = curlText(String(node.attributes.content ?? ''), state);
      return;
    case 'softbreak':
    case 'hardbreak':
      state.previous = '\n';
      return;
    case 'code':
    case 'fence':
      state.previous = lastChar(String(node.attributes.content ?? ''), state.previous);
      return;
    case 'tag': {
      const tag = node.tag ?? '';
      if (VERBATIM_TAGS.has(tag)) {
        state.previous = lastChar(shownText(node), state.previous);
        return;
      }
      if (tag === 'xref') {
        state.previous = WORD;
        return;
      }
      if (tag === 'fnref') return;
      if (tag === 'fill') {
        state.previous = '[';
        node.children.forEach((child) => curlRun(child, state));
        state.previous = ']';
        return;
      }
      if (tag === 'tc') {
        // A table-of-contents entry is not shown in its paragraph: its text is a run of its own, read from its start.
        const outer = state.previous;
        const own: RunState = { previous: undefined };
        node.children.forEach((child) => curlRun(child, own));
        state.previous = outer;
        return;
      }
      node.children.forEach((child) => curlRun(child, state));
      return;
    }
    default:
      node.children.forEach((child) => curlRun(child, state));
  }
}

/**
 * Curl every straight quote in the text of a parsed creation source, in place, by the rule above. Each paragraph's
 * inline content (an `inline` node: a paragraph, a heading, a list item, a table cell) is one run, read from its
 * start. `{% literal %}` and `{% esign-anchor %}` content keeps its quotes, at any depth.
 */
export function curlSourceQuotes(document: MarkdocNode): void {
  const walk = (node: MarkdocNode): void => {
    if (node.type === 'tag' && VERBATIM_TAGS.has(node.tag ?? '')) return;
    if (node.type === 'code' || node.type === 'fence') return;
    if (node.type === 'inline') {
      curlRun(node, { previous: undefined });
      return;
    }
    if (node.type === 'text') {
      // Text outside an inline run (not produced by the parser for creation sources): a run of its own.
      curlRun(node, { previous: undefined });
      return;
    }
    node.children.forEach(walk);
  };
  walk(document);
}

/**
 * Stand-ins for the straight quotes the rule curls, used by the smart-quotes check: `"` and `'` in text the rule
 * reads, marked so that the check can tell them from a straight quote it leaves as typed (an attribute value, a
 * `{% literal %}`). Private-use characters, which no creation source holds in its text (the check refuses one).
 */
export const QUOTE_MARKS = { '"': '', "'": '' } as const;

/** The straight quote a {@link QUOTE_MARKS} stand-in marks, or undefined. */
export function markedQuote(char: string): StraightQuote | undefined {
  if (char === QUOTE_MARKS['"']) return '"';
  if (char === QUOTE_MARKS["'"]) return "'";
  return undefined;
}

/**
 * Mark, in place, each straight quote of the text the rule reads with its {@link QUOTE_MARKS} stand-in. Written
 * apart from {@link curlSourceQuotes} on purpose: it decides only which quotes are the rule's (every text node
 * outside `{% literal %}`, `{% esign-anchor %}` and code), not which way each turns, so the check that uses it
 * compares the rule's text-wide decisions with the rule read on the paragraph as it is shown.
 */
export function markSourceQuotes(document: MarkdocNode): void {
  const walk = (node: MarkdocNode): void => {
    if (node.type === 'tag' && VERBATIM_TAGS.has(node.tag ?? '')) return;
    if (node.type === 'code' || node.type === 'fence') return;
    if (node.type === 'text') {
      node.attributes.content = String(node.attributes.content ?? '').replaceAll('"', QUOTE_MARKS['"']).replaceAll("'", QUOTE_MARKS["'"]);
      return;
    }
    node.children.forEach(walk);
  };
  walk(document);
}

/** One place where a paragraph's quotes are not curled by the rule. */
export type SmartQuoteMismatch = { where: string; offset: number; expected: string; actual: string };

/**
 * Compare one paragraph as the build shows it (`curled`) with the same paragraph with each quote the rule reads
 * marked (`marked`, see {@link markSourceQuotes}): they must have the same length, every marked quote must be
 * curled the way the rule reads it from the character `curled` shows before it, and every other character must be
 * unchanged. `free` spans (`[start, end)`, the text of a `show="text"` cross-reference, which copies its target's
 * quotes as the target's own paragraph curls them) need only the right family. Returns the first mismatch, or
 * undefined.
 */
export function smartQuoteMismatch(marked: string, curled: string, where: string, free: ReadonlyArray<readonly [number, number]> = []): SmartQuoteMismatch | undefined {
  if (marked.length !== curled.length) return { where, offset: Math.min(marked.length, curled.length), expected: `${marked.length} characters`, actual: `${curled.length} characters` };
  for (let index = 0; index < marked.length; index += 1) {
    const quote = markedQuote(marked[index]!);
    const actual = curled[index]!;
    if (quote === undefined) {
      if (actual !== marked[index]) return { where, offset: index, expected: marked[index]!, actual };
      continue;
    }
    const inFree = free.some(([start, end]) => start <= index && index < end);
    const family = CURLY_QUOTES[quote];
    const expected = inFree ? (actual === family.open ? family.open : family.close) : curlQuote(quote, index === 0 ? undefined : curled[index - 1]);
    if (actual !== expected) return { where, offset: index, expected, actual };
  }
  return undefined;
}

/**
 * The text `pull` writes for new text typed in Word under smart quotes: each curly quote the rule would make from a
 * straight one at the same place (read from the character before it in the edited paragraph, `context` its text)
 * becomes that straight quote, so the source keeps straight quotes and rebuilds to the same characters; every other
 * character, a curly quote the rule would not make included, is kept as typed. `start` is where `text` sits in
 * `context`.
 */
export function straightenTypedQuotes(context: string, start: number, text: string): string {
  let out = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    const quote = straightQuoteOf(char);
    const at = start + index;
    out += quote !== undefined && curlQuote(quote, at === 0 ? undefined : context[at - 1]) === char ? quote : char;
  }
  return out;
}

/** Whether `text` holds a straight quote. */
export function holdsStraightQuote(text: string): boolean {
  return text.includes('"') || text.includes("'");
}

/** Refuse a source holding a {@link QUOTE_MARKS} character under smart quotes: the check could not tell it from a marked quote. */
export function checkSmartQuoteMarks(source: string): void {
  for (const mark of Object.values(QUOTE_MARKS)) {
    const at = source.indexOf(mark);
    if (at === -1) continue;
    const line = source.slice(0, at).split('\n').length;
    creationError('INVALID_CHARACTER', `The source holds U+${mark.codePointAt(0)!.toString(16).toUpperCase()}, a private-use character the smartQuotes check reserves; remove it or turn typography.smartQuotes off.`, undefined, line);
  }
}

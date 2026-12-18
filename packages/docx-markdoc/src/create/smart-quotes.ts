import type { Node as MarkdocNode } from '@markdoc/markdoc';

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
 * reads as nothing. A soft or hard line break reads as white space. A
 * `{% tc %}` entry's text is read where it stands in its paragraph, and the
 * table of contents lists it as curled there.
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

/**
 * The character the rule reads before position `at` of a paragraph's shown `text`: none at its start, a word right
 * after a cross-reference's field (`fieldEnds` holds where each field's text ends), else the character before.
 */
export function shownBefore(text: string, at: number, fieldEnds: ReadonlySet<number> = new Set()): string | undefined {
  if (at === 0) return undefined;
  return fieldEnds.has(at) ? WORD : text[at - 1];
}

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

/** The stand-in {@link markSourceQuotes} writes for each straight quote the rule reads. */
const QUOTE_MARK = '\uE000';

/**
 * Mark, in place, each straight quote of the text the rule reads with a stand-in. Written apart from
 * {@link curlSourceQuotes} on purpose: it decides only which quotes are the rule's (every text node outside
 * `{% literal %}`, `{% esign-anchor %}` and code), not which way each turns, so the check that uses it compares the
 * rule's text-wide decisions with the rule read on the paragraph as it is shown. The check reads a quote as marked
 * only where the same paragraph projected without smart quotes holds a straight quote, so a source that holds the
 * stand-in character itself is read correctly.
 */
export function markSourceQuotes(document: MarkdocNode): void {
  const walk = (node: MarkdocNode): void => {
    if (node.type === 'tag' && VERBATIM_TAGS.has(node.tag ?? '')) return;
    if (node.type === 'code' || node.type === 'fence') return;
    if (node.type === 'text') {
      node.attributes.content = String(node.attributes.content ?? '').replaceAll('"', QUOTE_MARK).replaceAll("'", QUOTE_MARK);
      return;
    }
    node.children.forEach(walk);
  };
  walk(document);
}

/** One paragraph three ways: projected without smart quotes, with the rule's quotes marked, and as the build shows it. */
export type SmartQuoteParagraph = {
  where: string;
  plain: string;
  marked: string;
  curled: string;
  /** Spans (`[start, end)`) whose quotes are copies of text curled elsewhere: a `show="text"` cross-reference, a table-of-contents entry. */
  copied?: ReadonlyArray<readonly [number, number]>;
  /** Where each cross-reference's field text ends: the character before a quote there reads as a word. */
  fieldEnds?: ReadonlySet<number>;
};

/** Offsets of the quotes the rule curls in a paragraph: straight in `plain`, marked in `marked`. */
export function ruleQuoteOffsets(paragraph: Pick<SmartQuoteParagraph, 'plain' | 'marked'>): number[] {
  const out: number[] = [];
  for (let index = 0; index < paragraph.plain.length; index += 1) {
    if (paragraph.marked[index] === QUOTE_MARK && isStraightQuote(paragraph.plain[index]!)) out.push(index);
  }
  return out;
}

/** One place where a paragraph's quotes are not curled by the rule. */
export type SmartQuoteMismatch = { where: string; offset: number; expected: string; actual: string };

/**
 * Check one paragraph as the build shows it (`curled`) against the same paragraph projected without smart quotes
 * (`plain`) and with each quote the rule reads marked (`marked`, see {@link markSourceQuotes}): all three must have
 * the same length, every quote the rule reads must be curled the way the rule reads it from the character `curled`
 * shows before it (a word right after a cross-reference's field), and every other character must be unchanged.
 * Quotes in `copied` spans need only the right family. Linear in the paragraph and its spans. Returns the first
 * mismatch, or undefined.
 */
export function smartQuoteMismatch(paragraph: SmartQuoteParagraph): SmartQuoteMismatch | undefined {
  const { where, plain, marked, curled } = paragraph;
  if (plain.length !== curled.length || marked.length !== curled.length) {
    const shortest = Math.min(plain.length, marked.length, curled.length);
    return { where, offset: shortest, expected: `${plain.length} characters`, actual: `${curled.length} characters (${marked.length} marked)` };
  }
  const copied = new Uint8Array(curled.length);
  for (const [start, end] of paragraph.copied ?? []) copied.fill(1, Math.max(0, start), Math.min(curled.length, end));
  const quotes = ruleQuoteOffsets(paragraph);
  let next = 0;
  for (let index = 0; index < curled.length; index += 1) {
    const actual = curled[index]!;
    if (quotes[next] !== index) {
      if (actual !== plain[index]) return { where, offset: index, expected: plain[index]!, actual };
      continue;
    }
    next += 1;
    const family = CURLY_QUOTES[plain[index] as StraightQuote];
    const expected = copied[index] === 1
      ? (actual === family.open ? family.open : family.close)
      : curlQuote(plain[index] as StraightQuote, shownBefore(curled, index, paragraph.fieldEnds));
    if (actual !== expected) return { where, offset: index, expected, actual };
  }
  return undefined;
}

/**
 * The text `pull` writes for new text typed in Word under smart quotes: each curly quote the rule would make from a
 * straight one at the same place (read from the character before it in the edited paragraph, `context` its text)
 * becomes that straight quote, so the source keeps straight quotes and rebuilds to the same characters; every other
 * character, a curly quote the rule would not make included, is kept as typed. `start` is where `text` sits in
 * `context`; `fieldEnds`, where its cross-references' fields end.
 */
export function straightenTypedQuotes(context: string, start: number, text: string, fieldEnds: ReadonlySet<number> = new Set()): string {
  let out = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    const quote = straightQuoteOf(char);
    out += quote !== undefined && curlQuote(quote, shownBefore(context, start + index, fieldEnds)) === char ? quote : char;
  }
  return out;
}

/** Stand-ins, between straightening and escaping, for straight quotes typed in Word: see {@link keptStraight}. */
export type StraightStandIns = Readonly<Record<StraightQuote, string>>;

/**
 * New text for the source: `straightened` (the rule's curly quotes written straight) with each quote that `typed`
 * holds straight replaced by a stand-in, so that once the text is escaped {@link literalStraightQuotes} writes it in a
 * `{% literal %}`, since the build would otherwise curl it. The stand-ins are the first two private-use characters
 * `typed` does not hold; `standIns` is undefined, and the text is `straightened`, when `typed` holds no straight quote
 * (or no two such characters are left).
 */
export function keptStraight(typed: string, straightened: string): { text: string; standIns?: StraightStandIns } {
  if (!holdsStraightQuote(typed)) return { text: straightened };
  const free: string[] = [];
  for (let code = 0xe000; code <= 0xf8ff && free.length < 2; code += 1) {
    if (!typed.includes(String.fromCharCode(code))) free.push(String.fromCharCode(code));
  }
  // Text holding nearly every private-use character has none to spare: its straight quotes stay as typed, and the
  // rebuild check refuses the edit.
  if (free.length < 2) return { text: straightened };
  const standIns: StraightStandIns = { '"': free[0]!, "'": free[1]! };
  let out = '';
  for (let index = 0; index < straightened.length; index += 1) {
    const char = typed[index]!;
    out += isStraightQuote(char) ? standIns[char] : straightened[index]!;
  }
  return { text: out, standIns };
}

/** Escaped source text with each {@link keptStraight} stand-in written as its straight quote in a `{% literal %}`. */
export function literalStraightQuotes(escaped: string, standIns: StraightStandIns): string {
  let out = '';
  let run = '';
  for (const char of escaped) {
    const quote = char === standIns['"'] ? '"' : char === standIns["'"] ? "'" : undefined;
    if (quote) {
      run += quote;
      continue;
    }
    if (run) out += `{% literal %}${run}{% /literal %}`;
    run = '';
    out += char;
  }
  return run ? `${out}{% literal %}${run}{% /literal %}` : out;
}

/** Whether a Markdoc node is a `{% literal %}` holding nothing but straight quotes, as pull writes one (see {@link keptStraight}). */
export function isQuoteLiteral(node: MarkdocNode): boolean {
  return node.type === 'tag' && node.tag === 'literal' && node.children.length > 0
    && node.children.every((child) => child.type === 'text' && /^["']+$/u.test(String(child.attributes.content)));
}

/** Whether `text` holds a straight quote. */
export function holdsStraightQuote(text: string): boolean {
  return text.includes('"') || text.includes("'");
}

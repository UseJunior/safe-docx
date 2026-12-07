// ---------------------------------------------------------------------------
// Pure regex search core — shared by the DOCX grep tool (tools/grep.ts) and the
// ODF grep handler (tools/odf/grep.ts). Operates on a plain {id, text}[] paragraph
// list plus an optional locator map, so it has no dependency on any document model.
// Extracted from grep.ts with no behavior change (covered by grep.test.ts).
// ---------------------------------------------------------------------------

import { createContext, Script } from 'node:vm';

/**
 * How long one search may run before it is stopped. A user-supplied pattern
 * can backtrack for far longer than any real search takes; the bound keeps
 * one bad pattern from holding the server.
 */
export const SEARCH_TIMEOUT_MS = 5000;

/** A user-supplied search pattern refused before it is compiled. */
export class UnsafeSearchPatternError extends Error {
  constructor(reason: string) {
    super(`Pattern refused: it uses ${reason}, which can take exponential time to match.`);
    this.name = 'UnsafeSearchPatternError';
  }
}

/** A search stopped because it ran past its time bound. */
export class SearchTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`The search ran past ${timeoutMs} ms and was stopped.`);
    this.name = 'SearchTimeoutError';
  }
}

/** A quantifier at a given index (sticky), with an optional lazy `?`. */
const QUANTIFIER = /(?:[*+?]|\{(\d+)(?:(,)(\d*))?\})\??/uy;

/**
 * Check a user-supplied regular expression source before it is compiled, and
 * return it unchanged. Searching with a regex is the grep tools' purpose, so
 * the source is not escaped. This is a conservative filter, not a parser. It
 * refuses every escaped digit 1 to 9 and `\k<` as a backreference (a legacy
 * octal escape such as `\1` is refused with them). It also refuses a
 * repeating quantifier on a group that repeats inside and holds nothing that
 * must match exactly once (`(a+)+`, `(\w*\s?)*`, `(\w+\s?)+`): with no fixed
 * separator, the engine can split the text between iterations in
 * exponentially many ways. A group with one, such as the `\.` in
 * `Section \d+(\.\d+)*`, is allowed; a group of alternatives needs one in
 * every alternative. Slow shapes the filter lets through,
 * such as `(a|a)+`, are stopped by {@link SEARCH_TIMEOUT_MS}.
 *
 * @throws UnsafeSearchPatternError
 */
export function sanitizeRegExp(source: string): string {
  // One frame per open group: whether anything inside it repeats, whether the
  // current alternative holds an atom that must match exactly once, whether
  // every earlier alternative did, and whether it is a zero-width lookaround.
  type Frame = { repeats: boolean; mandatory: boolean; earlierBranchesMandatory: boolean; lookaround: boolean };
  type Atom = { repeats: boolean; mandatory: boolean };
  const newFrame = (): Frame => ({ repeats: false, mandatory: false, earlierBranchesMandatory: true, lookaround: false });
  const groups: Frame[] = [newFrame()];
  // The atom a following quantifier applies to.
  let atom: Atom | null = null;
  // Fold the finished atom into its enclosing group.
  const settle = () => {
    const group = groups[groups.length - 1]!;
    if (atom?.repeats) group.repeats = true;
    if (atom?.mandatory) group.mandatory = true;
    atom = null;
  };
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === '\\') {
      const next = source[i + 1] ?? '';
      if (/[1-9]/u.test(next) || (next === 'k' && source[i + 2] === '<')) {
        throw new UnsafeSearchPatternError('a backreference');
      }
      settle();
      i += 2;
      // \b and \B match no character.
      atom = { repeats: false, mandatory: next !== 'b' && next !== 'B' };
    } else if (ch === '[') {
      settle();
      i += 1;
      while (i < source.length && source[i] !== ']') i += source[i] === '\\' ? 2 : 1;
      i += 1;
      atom = { repeats: false, mandatory: true };
    } else if (ch === '(') {
      settle();
      const frame = newFrame();
      groups.push(frame);
      i += 1;
      if (source[i] === '?') {
        // Skip the group's kind: (?: (?= (?! (?<= (?<! (?<name> or a modifier group.
        i += 1;
        if (source[i] === '=' || source[i] === '!') {
          frame.lookaround = true;
          i += 1;
        } else if (source[i] === '<' && (source[i + 1] === '=' || source[i + 1] === '!')) {
          frame.lookaround = true;
          i += 2;
        } else if (source[i] === '<') i = source.indexOf('>', i) + 1 || source.length;
        else {
          while (i < source.length && !':=!'.includes(source[i]!)) i += 1;
          i += 1;
        }
      }
    } else if (ch === ')' && groups.length > 1) {
      settle();
      const closed = groups.pop()!;
      i += 1;
      // Alternatives count as separated only when every one of them is.
      atom = { repeats: closed.repeats, mandatory: closed.mandatory && closed.earlierBranchesMandatory && !closed.lookaround };
    } else if (ch === '|') {
      settle();
      const group = groups[groups.length - 1]!;
      group.earlierBranchesMandatory &&= group.mandatory;
      group.mandatory = false;
      i += 1;
    } else if (ch === '^' || ch === '$') {
      settle();
      i += 1;
      atom = { repeats: false, mandatory: false };
    } else {
      QUANTIFIER.lastIndex = i;
      const quantifier = QUANTIFIER.exec(source);
      if (!quantifier) {
        settle();
        i += 1;
        atom = { repeats: false, mandatory: true };
        continue;
      }
      const [text, min, comma, max] = quantifier;
      const repeats = text[0] === '*' || text[0] === '+'
        || (min !== undefined && (comma === undefined ? Number(min) > 1 : max === '' || Number(max) > 1));
      const atLeastOnce = text[0] === '+' || (min !== undefined && Number(min) >= 1);
      if (atom) {
        if (repeats && atom.repeats && !atom.mandatory) {
          throw new UnsafeSearchPatternError('a repeated group that itself repeats with no fixed separator, such as (a+)+');
        }
        atom = { repeats: atom.repeats || repeats, mandatory: atom.mandatory && !repeats && atLeastOnce };
      }
      i += text.length;
    }
  }
  settle();
  return source;
}

/** Most patterns one search accepts. */
export const MAX_PATTERNS = 64;
/** Most characters one search's patterns may hold together. */
export const MAX_COMBINED_PATTERN_LENGTH = 2000;

/** The hint every grep tool gives with SEARCH_TIMEOUT. */
export const SEARCH_TIMEOUT_HINT =
  'Simplify the pattern: avoid alternatives that can match the same text inside a repeated group, such as (a|a)+.';

/** A compiled search, or the refusal to report instead. */
export type CompiledSearchPattern =
  | { ok: true; re: RegExp }
  | { ok: false; code: 'PATTERN_LIMIT_EXCEEDED' | 'INVALID_PATTERN'; message: string; hint: string };

/**
 * Compile the grep tools' patterns into one global regex: the patterns as
 * alternatives, optionally whole-word, case-insensitive unless asked. Each
 * tool accepts user regex by design, so nothing is escaped. Instead the count
 * and combined length are capped, the exponential constructs are refused
 * ({@link sanitizeRegExp}), and the search cores stop any search that runs
 * past {@link SEARCH_TIMEOUT_MS}.
 */
export function compileSearchPattern(
  patterns: string[],
  opts: { caseSensitive: boolean; wholeWord: boolean },
): CompiledSearchPattern {
  if (patterns.length > MAX_PATTERNS) {
    return {
      ok: false,
      code: 'PATTERN_LIMIT_EXCEEDED',
      message: `Too many patterns: ${patterns.length} (max ${MAX_PATTERNS}).`,
      hint: `Split the search into batches of at most ${MAX_PATTERNS} patterns.`,
    };
  }
  const combinedPatternLength = patterns.reduce((sum, p) => sum + p.length, 0);
  if (combinedPatternLength > MAX_COMBINED_PATTERN_LENGTH) {
    return {
      ok: false,
      code: 'PATTERN_LIMIT_EXCEEDED',
      message: `Combined pattern length ${combinedPatternLength} exceeds ${MAX_COMBINED_PATTERN_LENGTH} characters.`,
      hint: 'Use shorter or fewer patterns.',
    };
  }
  const patternStr = opts.wholeWord ? `\\b(${patterns.join('|')})\\b` : `(${patterns.join('|')})`;
  try {
    return { ok: true, re: new RegExp(sanitizeRegExp(patternStr), opts.caseSensitive ? 'g' : 'gi') };
  } catch (e: unknown) {
    if (e instanceof UnsafeSearchPatternError) {
      return {
        ok: false,
        code: 'INVALID_PATTERN',
        message: e.message,
        hint: 'Rewrite the pattern without backreferences, and give each repeated group a fixed separator, e.g. (\\w+\\s?)+ as \\w+(\\s\\w+)*.',
      };
    }
    return {
      ok: false,
      code: 'INVALID_PATTERN',
      message: `Invalid regex pattern: ${e instanceof Error ? e.message : String(e)}`,
      hint: 'Patterns are regular expressions; escape metacharacters such as ( [ . * to match them literally.',
    };
  }
}

const boundedScript = new Script('work()');
const boundedContext = createContext({ work: undefined as unknown });

/**
 * Run `work` and stop it after `timeoutMs`. The vm timeout interrupts running
 * code, regex matching included, so a catastrophic pattern ends in a
 * {@link SearchTimeoutError} rather than an unresponsive server.
 */
function runBounded<T>(work: () => T, timeoutMs: number): T {
  boundedContext.work = work;
  try {
    return boundedScript.runInContext(boundedContext, { timeout: timeoutMs }) as T;
  } catch (e: unknown) {
    if ((e as { code?: unknown })?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new SearchTimeoutError(timeoutMs);
    throw e;
  } finally {
    boundedContext.work = undefined;
  }
}

export type ParagraphMatch = {
  para_id: string;
  para_index_1based: number;
  list_label: string;
  header: string;
  match_count_in_paragraph: number;
  match_text: string;
  context: string;
};

export type XmlMatch = {
  char_start: number;
  char_end: number;
  line: number;
  match_text: string;
  context: string;
};

export type SearchParagraphsResult = {
  matches: ParagraphMatch[];
  totalMatches: number;
  paragraphsWithMatches: number;
  matchesTruncated: boolean;
};

/** A paragraph's locator context (DOCX-only; ODF passes empty strings). */
export type Locator = { list_label: string; header: string };

/**
 * Search a paragraph list with `re`. `locatorById` supplies optional list-label /
 * header context per paragraph id (DOCX); pass `null` when unavailable (ODF).
 */
export function searchParagraphsCore(
  paragraphs: Array<{ id: string; text: string }>,
  re: RegExp,
  opts: { maxResults: number; contextChars: number; dedupeByParagraph: boolean; timeoutMs?: number },
  locatorById: Map<string, Locator> | null,
): SearchParagraphsResult {
  return runBounded(() => searchParagraphsUnbounded(paragraphs, re, opts, locatorById), opts.timeoutMs ?? SEARCH_TIMEOUT_MS);
}

function searchParagraphsUnbounded(
  paragraphs: Array<{ id: string; text: string }>,
  re: RegExp,
  opts: { maxResults: number; contextChars: number; dedupeByParagraph: boolean },
  locatorById: Map<string, Locator> | null,
): SearchParagraphsResult {
  const { maxResults, contextChars, dedupeByParagraph } = opts;

  const matches: ParagraphMatch[] = [];
  const paragraphsWithMatchesSet = new Set<string>();
  let totalMatches = 0;
  let matchesTruncated = false;

  for (let paraIndex = 0; paraIndex < paragraphs.length; paraIndex += 1) {
    const p = paragraphs[paraIndex]!;
    re.lastIndex = 0;
    const text = p.text;
    let m: RegExpExecArray | null;
    let paragraphMatchCount = 0;
    let firstMatchText = '';
    let firstMatchIndex = -1;
    // eslint-disable-next-line no-cond-assign
    while ((m = re.exec(text)) !== null) {
      totalMatches += 1;
      paragraphMatchCount += 1;
      if (firstMatchIndex === -1) {
        firstMatchText = m[0];
        firstMatchIndex = m.index;
      }
      if (!dedupeByParagraph) {
        if (matches.length < maxResults) {
          const start = Math.max(0, m.index - contextChars);
          const end = Math.min(text.length, m.index + m[0].length + contextChars);
          const before = text.slice(start, m.index);
          const after = text.slice(m.index + m[0].length, end);
          const locator = locatorById?.get(p.id) ?? { list_label: '', header: '' };
          matches.push({
            para_id: p.id,
            para_index_1based: paraIndex + 1,
            list_label: locator.list_label,
            header: locator.header,
            match_count_in_paragraph: 1,
            match_text: m[0],
            context: `...${before}>>>${m[0]}<<<${after}...`,
          });
        } else {
          matchesTruncated = true;
        }
      }
      if (m[0].length === 0) break; // safety for zero-length regex
    }
    if (paragraphMatchCount > 0) {
      paragraphsWithMatchesSet.add(p.id);
      if (dedupeByParagraph) {
        if (matches.length < maxResults) {
          const start = Math.max(0, firstMatchIndex - contextChars);
          const end = Math.min(text.length, firstMatchIndex + firstMatchText.length + contextChars);
          const before = text.slice(start, firstMatchIndex);
          const after = text.slice(firstMatchIndex + firstMatchText.length, end);
          const locator = locatorById?.get(p.id) ?? { list_label: '', header: '' };
          matches.push({
            para_id: p.id,
            para_index_1based: paraIndex + 1,
            list_label: locator.list_label,
            header: locator.header,
            match_count_in_paragraph: paragraphMatchCount,
            match_text: firstMatchText,
            context: `...${before}>>>${firstMatchText}<<<${after}...`,
          });
        } else {
          matchesTruncated = true;
        }
      }
    }
  }

  return {
    matches,
    totalMatches,
    paragraphsWithMatches: paragraphsWithMatchesSet.size,
    matchesTruncated,
  };
}

/** Search a raw XML string with `re`, returning matches with approximate line numbers. */
export function searchRawXmlCore(
  xml: string,
  re: RegExp,
  opts: { maxResults: number; contextChars: number; timeoutMs?: number },
): { matches: XmlMatch[]; totalMatches: number; matchesTruncated: boolean } {
  return runBounded(() => searchRawXmlUnbounded(xml, re, opts), opts.timeoutMs ?? SEARCH_TIMEOUT_MS);
}

function searchRawXmlUnbounded(
  xml: string,
  re: RegExp,
  opts: { maxResults: number; contextChars: number },
): { matches: XmlMatch[]; totalMatches: number; matchesTruncated: boolean } {
  const matches: XmlMatch[] = [];
  let totalMatches = 0;
  let matchesTruncated = false;

  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  // Line numbers are counted once, forward from the previous returned match.
  let line = 1;
  let countedTo = 0;
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(xml)) !== null) {
    totalMatches += 1;
    if (matches.length < opts.maxResults) {
      const charStart = m.index;
      const charEnd = m.index + m[0].length;
      for (; countedTo < charStart; countedTo++) {
        if (xml.charCodeAt(countedTo) === 10) line++;
      }
      const ctxStart = Math.max(0, charStart - opts.contextChars);
      const ctxEnd = Math.min(xml.length, charEnd + opts.contextChars);
      matches.push({
        char_start: charStart,
        char_end: charEnd,
        line,
        match_text: m[0],
        context: xml.slice(ctxStart, ctxEnd),
      });
    } else {
      matchesTruncated = true;
    }
    if (m[0].length === 0) break;
  }

  return { matches, totalMatches, matchesTruncated };
}

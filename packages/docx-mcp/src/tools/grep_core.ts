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

/**
 * Check a user-supplied regular expression source before it is compiled, and
 * return it unchanged. Searching with a regex is the grep tools' purpose, so
 * the source is not escaped; instead the two constructs that make a JavaScript
 * regex take exponential time are refused: a backreference (`\1`, `\k<name>`)
 * and a repeated group that itself contains repetition (`(a+)+`, `(\w*\s?)*`).
 * Every other pattern still runs under {@link SEARCH_TIMEOUT_MS}, which catches
 * the slow shapes this check lets through, such as `(a|a)+`.
 *
 * @throws UnsafeSearchPatternError
 */
export function sanitizeRegExp(source: string): string {
  // One frame per open group: whether anything inside it repeats.
  const groups: Array<{ repeats: boolean }> = [{ repeats: false }];
  // The atom a following quantifier applies to, and whether it repeats inside.
  let atom: { repeats: boolean } | null = null;
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === '\\') {
      const next = source[i + 1] ?? '';
      if (/[1-9]/u.test(next) || (next === 'k' && source[i + 2] === '<')) {
        throw new UnsafeSearchPatternError('a backreference');
      }
      i += 2;
      atom = { repeats: false };
    } else if (ch === '[') {
      i += 1;
      while (i < source.length && source[i] !== ']') i += source[i] === '\\' ? 2 : 1;
      i += 1;
      atom = { repeats: false };
    } else if (ch === '(') {
      groups.push({ repeats: false });
      i += 1;
      if (source[i] === '?') {
        // Skip the group's kind: (?: (?= (?! (?<= (?<! (?<name> or a modifier group.
        i += 1;
        if (source[i] === '<' && (source[i + 1] === '=' || source[i + 1] === '!')) i += 2;
        else if (source[i] === '<') i = source.indexOf('>', i) + 1 || source.length;
        else {
          while (i < source.length && !':=!'.includes(source[i]!)) i += 1;
          i += 1;
        }
      }
      atom = null;
    } else if (ch === ')' && groups.length > 1) {
      const closed = groups.pop()!;
      if (closed.repeats) groups[groups.length - 1]!.repeats = true;
      i += 1;
      atom = closed;
    } else if (ch === '|') {
      i += 1;
      atom = null;
    } else {
      const quantifier = /^(?:[*+?]|\{(\d+)(?:(,)(\d*))?\})\??/u.exec(source.slice(i, i + 32));
      if (!quantifier) {
        i += 1;
        atom = { repeats: false };
        continue;
      }
      const [text, min, comma, max] = quantifier;
      const repeats = text[0] === '*' || text[0] === '+'
        || (min !== undefined && (comma === undefined ? Number(min) > 1 : max === '' || Number(max) > 1));
      if (repeats && atom?.repeats) {
        throw new UnsafeSearchPatternError('a repeated group that itself repeats, such as (a+)+');
      }
      if (repeats) groups[groups.length - 1]!.repeats = true;
      i += text.length;
      atom = null;
    }
  }
  return source;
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
  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(xml)) !== null) {
    totalMatches += 1;
    if (matches.length < opts.maxResults) {
      const charStart = m.index;
      const charEnd = m.index + m[0].length;
      // Count newlines up to match start for approximate line number
      let line = 1;
      for (let i = 0; i < charStart; i++) {
        if (xml[i] === '\n') line++;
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

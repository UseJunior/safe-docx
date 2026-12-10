import Markdoc from '@markdoc/markdoc';

/**
 * The name of an ignorable tag (#1800): `x-` (or `X-`), an ASCII letter or
 * digit, then ASCII letters, digits, `-` or `_`, the rule an `x-` frontmatter
 * key follows (`CREATION_METADATA_KEY_RE`, #1707). A misspelled tag of the
 * grammar (`xreff`) does not start `x-`, so it is still refused.
 */
export const IGNORABLE_TAG_NAME_RE = /^[xX]-[A-Za-z0-9][A-Za-z0-9_-]*$/u;

/** Whether a tag name is in the ignorable `x-` namespace (#1800). */
export function isIgnorableTagName(name: string | undefined): boolean {
  return name !== undefined && IGNORABLE_TAG_NAME_RE.test(name);
}

/** One `{% … %}` marker of an ignorable tag: a self-closing tag, or the opening or closing marker of a paired one. */
type Marker = { start: number; end: number; kind: 'self' | 'open' | 'close'; name: string };

const isBlank = (character: string | undefined): boolean => character === ' ' || character === '\t';

/** A blank line: where a paragraph, and so a code span, ends. */
const BLANK_LINE = /\n[ \t]*\r?\n/gu;

/** The offset just past the `---` frontmatter fence that opens the source, or 0 without one (Markdoc does not read tags there). */
function frontmatterEnd(source: string): number {
  if (!/^---[ \t]*\r?\n/u.test(source)) return 0;
  let at = source.indexOf('\n') + 1;
  while (at < source.length) {
    const next = source.indexOf('\n', at);
    const line = source.slice(at, next === -1 ? source.length : next);
    if (/^---[ \t]*\r?$/u.test(line)) return next === -1 ? source.length : next + 1;
    if (next === -1) break;
    at = next + 1;
  }
  return 0;
}

/**
 * Every ignorable tag marker in the source, in order, found the way Markdoc
 * finds a tag: from `{%` to the first `%}` outside a quoted attribute value.
 * A backslash-escaped `{`, a code span and the frontmatter hold no tag. One
 * linear pass; the result is checked against Markdoc's own tokens before
 * anything is removed.
 */
function scanMarkers(source: string): Marker[] {
  const markers: Marker[] = [];
  let at = frontmatterEnd(source);
  while (at < source.length) {
    const character = source[at];
    if (character === '\\') {
      at += 2;
      continue;
    }
    if (character === '`') {
      let run = at;
      while (source[run] === '`') run += 1;
      const ticks = run - at;
      // The code span closes at the next run of exactly as many backticks before a blank line (a code span stays in
      // its paragraph); without one the backticks are text. A code fence reads as such a span too.
      BLANK_LINE.lastIndex = run;
      const paragraphEnd = BLANK_LINE.exec(source)?.index ?? source.length;
      let close = source.indexOf('`', run);
      while (close !== -1 && close < paragraphEnd) {
        let closeEnd = close;
        while (source[closeEnd] === '`') closeEnd += 1;
        if (closeEnd - close === ticks) break;
        close = source.indexOf('`', closeEnd);
      }
      at = close === -1 || close >= paragraphEnd ? run : close + ticks;
      continue;
    }
    if (character === '{' && source[at + 1] === '%') {
      let end = at + 2;
      let quoted = false;
      for (; end < source.length; end += 1) {
        const inner = source[end];
        if (quoted) {
          if (inner === '\\') end += 1;
          else if (inner === '"') quoted = false;
        } else if (inner === '"') quoted = true;
        else if (inner === '%' && source[end + 1] === '}') break;
      }
      if (end >= source.length) break;
      const content = source.slice(at + 2, end).trim();
      const named = /^(\/)?\s*([A-Za-z0-9_-]+)/u.exec(content);
      if (named && isIgnorableTagName(named[2])) {
        markers.push({ start: at, end: end + 2, kind: named[1] ? 'close' : content.endsWith('/') ? 'self' : 'open', name: named[2]! });
      }
      at = end + 2;
      continue;
    }
    at += 1;
  }
  return markers;
}

/** Each ignorable tag marker Markdoc's tokenizer reads, in order, as `kind:name`. */
function tokenizedMarkers(tokens: ReturnType<InstanceType<typeof Markdoc.Tokenizer>['tokenize']>): string[] {
  const out: string[] = [];
  const visit = (token: (typeof tokens)[number]) => {
    const name = (token.meta as { tag?: string } | null)?.tag;
    if (isIgnorableTagName(name)) {
      const kind = token.type === 'tag' ? 'self' : token.type === 'tag_open' ? 'open' : token.type === 'tag_close' ? 'close' : undefined;
      if (kind) out.push(`${kind}:${name}`);
    }
    for (const child of token.children ?? []) visit(child);
  };
  tokens.forEach(visit);
  return out;
}

/** Every Markdoc parse error of a tree, by id and message, in tree order. */
function parseErrors(ast: ReturnType<typeof Markdoc.parse>): string {
  const errors: string[] = [];
  for (const node of [ast, ...ast.walk()]) for (const error of node.errors ?? []) errors.push(`${error.id}:${error.message}`);
  return JSON.stringify(errors);
}

/** Whether a Markdoc tree holds an ignorable tag. */
function holdsIgnorableTag(ast: ReturnType<typeof Markdoc.parse>): boolean {
  for (const node of ast.walk()) if (node.type === 'tag' && isIgnorableTagName(node.tag)) return true;
  return false;
}

/**
 * The source with its markers removed, line by line, so line numbers stay those of the source:
 *
 * - a marker with only spaces or tabs after it on its line takes them and the spaces or tabs before it, so a line
 *   that held only markers is left empty (a blank line, which ends a paragraph as the block tag did);
 * - otherwise a marker at the start of its line or after a space or tab takes the spaces or tabs after it, so
 *   `word {% x-a /%} word` and `word {% x-a /%}word` both read `word word`;
 * - otherwise (`word{% x-a /%}word`) only the marker goes, and the text either side joins.
 *
 * A marker that spans lines leaves its line breaks.
 */
function removeMarkers(source: string, markers: readonly Marker[]): string {
  let out = '';
  let at = 0;
  for (const marker of markers) {
    out += source.slice(at, marker.start);
    at = marker.end;
    const lineEnd = source.indexOf('\n', at);
    const rest = source.slice(at, lineEnd === -1 ? source.length : lineEnd).replace(/\r$/u, '');
    const lineStart = out.lastIndexOf('\n') + 1;
    if (/^[ \t]*$/u.test(rest)) {
      let trimmed = out.length;
      while (trimmed > lineStart && isBlank(out[trimmed - 1])) trimmed -= 1;
      out = out.slice(0, trimmed);
      at += rest.length;
    } else if (out.length === lineStart || isBlank(out[out.length - 1])) {
      while (isBlank(source[at])) at += 1;
    }
    out += '\n'.repeat(source.slice(marker.start, marker.end).split('\n').length - 1);
  }
  return out + source.slice(at);
}

/** The last {@link removeIgnorableTags} result: create, its oracle and the CLI read one source several times. */
let lastRemoval: { input: string; result: IgnorableTagRemoval } | undefined;

export type IgnorableTagRemoval = {
  /** The source as create reads it: each ignorable tag removed, or the source as given when nothing was removed. */
  source: string;
  /** How many ignorable tags were removed: a self-closing tag or an opening and closing pair counts once. */
  removed: number;
};

/**
 * The creation source with every ignorable `x-` tag removed (#1800), the one
 * step that sets them aside before anything else reads the source: the
 * literal heading numbers (#1798), auto-xref (#1799), validation, the
 * lowering, the source oracle and pull all read its result, so a build is
 * byte-identical to the build of the source with the tags removed this way.
 * A self-closing tag `{% x-… /%}` goes with its attributes, which are not
 * checked; a paired tag `{% x-… %}…{% /x-… %}` loses its two markers and
 * keeps what it holds. The whitespace rule is {@link removeMarkers}'s; the
 * line count never changes.
 *
 * The markers are removed only when the scan finds exactly the ignorable
 * tags Markdoc's tokenizer reads, in order, and removing them changes no
 * Markdoc parse error (an unclosed `{% x-a %}`, or `{% x-a %}…{% /x-b %}`,
 * is a parse error to report, not a tag to drop). Otherwise the source is
 * returned as given, and validation reports what it finds.
 */
export function removeIgnorableTags(source: string): IgnorableTagRemoval {
  if (!source.includes('{%')) return { source, removed: 0 };
  if (lastRemoval?.input === source) return { ...lastRemoval.result };
  const unchanged = { source, removed: 0 };
  const remember = (result: IgnorableTagRemoval) => {
    lastRemoval = { input: source, result };
    return { ...result };
  };
  const markers = scanMarkers(source);
  if (markers.length === 0) return remember(unchanged);
  const tokens = new Markdoc.Tokenizer().tokenize(source);
  if (JSON.stringify(tokenizedMarkers(tokens)) !== JSON.stringify(markers.map((marker) => `${marker.kind}:${marker.name}`))) return remember(unchanged);
  const removed = removeMarkers(source, markers);
  const stripped = Markdoc.parse(removed);
  if (holdsIgnorableTag(stripped) || parseErrors(stripped) !== parseErrors(Markdoc.parse(tokens))) return remember(unchanged);
  return remember({ source: removed, removed: markers.filter((marker) => marker.kind !== 'close').length });
}

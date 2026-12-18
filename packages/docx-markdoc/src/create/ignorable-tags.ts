import { makeCreationError } from './creation-errors.js';
import { signatureBlockNodes } from './signature-boundaries.js';
import Markdoc, { type Node as MarkdocNode } from '@markdoc/markdoc';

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

type Token = ReturnType<InstanceType<typeof Markdoc.Tokenizer>['tokenize']>[number];

/** One `{% … %}` marker of an ignorable tag: a self-closing tag, or the opening or closing marker of a paired one. */
type Marker = { start: number; end: number; line: number; kind: 'self' | 'open' | 'close'; name: string };

const isBlank = (character: string | undefined): boolean => character === ' ' || character === '\t';
const isBlankLine = (line: string): boolean => /^[ \t]*\r?$/u.test(line);

/** The offset just past the `---` frontmatter fence that opens the source, or 0 without one (Markdoc reads no tag there). */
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
 * A backslash-escaped character, a code span (closed on its own line) and
 * the frontmatter hold no tag. One pass, linear in the source: a line's end
 * and, per backtick run length, the absence of a closing run are found once.
 * The result is checked against Markdoc's own tokens before anything is
 * removed, so a code span this scan misreads stops the removal; it never
 * removes the wrong text.
 */
function scanMarkers(source: string): Marker[] {
  const markers: Marker[] = [];
  let at = frontmatterEnd(source);
  let line = 0;
  for (let index = source.indexOf('\n'); index !== -1 && index < at; index = source.indexOf('\n', index + 1)) line += 1;
  let lineEnd = -1;
  // Per backtick run length, the end of the line on which no closing run of that length is left.
  const unclosed = new Map<number, number>();
  while (at < source.length) {
    const character = source[at];
    if (character === '\n') {
      line += 1;
      at += 1;
      continue;
    }
    if (character === '\\') {
      at += source[at + 1] === '\n' ? 1 : 2;
      continue;
    }
    if (character === '`') {
      let run = at;
      while (source[run] === '`') run += 1;
      const ticks = run - at;
      if (at > lineEnd) {
        lineEnd = source.indexOf('\n', at);
        if (lineEnd === -1) lineEnd = source.length;
        unclosed.clear();
      }
      let close = -1;
      if (unclosed.get(ticks) !== lineEnd) {
        let next = source.indexOf('`', run);
        while (next !== -1 && next < lineEnd) {
          let nextEnd = next;
          while (source[nextEnd] === '`') nextEnd += 1;
          if (nextEnd - next === ticks) {
            close = next;
            break;
          }
          next = source.indexOf('`', nextEnd);
        }
        if (close === -1) unclosed.set(ticks, lineEnd);
      }
      at = close === -1 ? run : close + ticks;
      continue;
    }
    if (character === '{' && source[at + 1] === '%') {
      let end = at + 2;
      let quoted = false;
      let breaks = 0;
      for (; end < source.length; end += 1) {
        const inner = source[end];
        if (inner === '\n') breaks += 1;
        if (quoted) {
          if (inner === '\\') {
            end += 1;
            if (source[end] === '\n') breaks += 1;
          }
          else if (inner === '"') quoted = false;
        } else if (inner === '"') quoted = true;
        else if (inner === '%' && source[end + 1] === '}') break;
      }
      if (end >= source.length) break;
      const content = source.slice(at + 2, end).trim();
      const named = /^(\/)?\s*([A-Za-z0-9_-]+)/u.exec(content);
      if (named && isIgnorableTagName(named[2])) {
        markers.push({ start: at, end: end + 2, line, kind: named[1] ? 'close' : content.endsWith('/') ? 'self' : 'open', name: named[2]! });
      }
      line += breaks;
      at = end + 2;
      continue;
    }
    at += 1;
  }
  return markers;
}

/** Each ignorable tag marker Markdoc's tokenizer reads, in order, with the source lines it may stand on. */
function tokenizedMarkers(tokens: readonly Token[]): { key: string; lines: [number, number] | null }[] {
  const out: { key: string; lines: [number, number] | null }[] = [];
  const visit = (token: Token, parentLines: [number, number] | null) => {
    const lines = (token.map as [number, number] | null) ?? parentLines;
    const name = (token.meta as { tag?: string } | null)?.tag;
    if (isIgnorableTagName(name)) {
      const kind = token.type === 'tag' ? 'self' : token.type === 'tag_open' ? 'open' : token.type === 'tag_close' ? 'close' : undefined;
      if (kind) out.push({ key: `${kind}:${name}`, lines });
    }
    for (const child of token.children ?? []) visit(child, lines);
  };
  for (const token of tokens) visit(token, null);
  return out;
}

/** Every Markdoc parse error of a tree, by id and message, in tree order. */
function parseErrors(ast: MarkdocNode): string {
  const errors: string[] = [];
  for (const node of [ast, ...ast.walk()]) for (const error of node.errors ?? []) errors.push(`${error.id}:${error.message}`);
  return JSON.stringify(errors);
}

/**
 * Nodes {@link reading} reads only as a boundary: joining a paragraph's lines, or a list split by a tag line,
 * changes them and nothing a reader sees.
 */
const LAYOUT_NODES = new Set(['document', 'paragraph', 'inline', 'list', 'table', 'thead', 'tbody', 'tr']);

/**
 * What a source says, with every ignorable tag set aside (a paired one's content kept) and block boundaries read
 * as spaces: its frontmatter, text, code, the other tags with their attributes, headings, list items, links,
 * images, rules, line breaks and inline formatting. Removing the tags must leave this unchanged; joining the lines
 * of a paragraph does, turning text into frontmatter, a link definition or a list marker does not.
 */
function reading(ast: MarkdocNode): string {
  const parts: string[] = [JSON.stringify(ast.attributes.frontmatter ?? null), ' '];
  const visit = (node: MarkdocNode) => {
    const ignorable = node.type === 'tag' && isIgnorableTagName(node.tag);
    switch (node.type) {
      case 'text':
        parts.push(String(node.attributes.content ?? ''));
        break;
      case 'softbreak':
        parts.push(' ');
        break;
      case 'tag':
        if (!ignorable) parts.push(`\u0000{${node.tag} ${JSON.stringify(node.attributes)}}\u0001`);
        break;
      default:
        if (!LAYOUT_NODES.has(node.type)) parts.push(`\u0000<${node.type} ${JSON.stringify(node.attributes)}>\u0001`);
    }
    for (const child of node.children) visit(child);
    if (ignorable || node.type === 'text' || node.type === 'softbreak') return;
    parts.push(LAYOUT_NODES.has(node.type) ? ' ' : `\u0000</${node.type}>\u0001`);
  };
  visit(ast);
  // Spaces are compared collapsed, and not at all beside a node's start or end: a block's leading and trailing
  // spaces, and those before a hard break, are not part of what it says.
  return parts.join('').replace(/[ \t\r\n]+/gu, ' ').replace(/ ?\u0000/gu, '\u0000').replace(/\u0001 ?/gu, '\u0001').trim();
}

/**
 * The source with its markers removed, line by line:
 *
 * - a marker with only spaces or tabs after it on its line takes the spaces or tabs before it (those after it stay,
 *   so two of them still make a hard line break);
 * - otherwise a marker at the start of its line or after a space or tab takes the spaces or tabs after it, so
 *   `word {% x-a /%} word` and `word {% x-a /%}word` both read `word word`;
 * - otherwise (`word{% x-a /%}word`) only the marker goes, and the text either side joins.
 *
 * A marker that spans lines leaves its line breaks. Returns the text and the lines a marker was removed from.
 */
function removeMarkers(source: string, markers: readonly Marker[]): { text: string; markedLines: Set<number> } {
  const pieces: string[] = [];
  const markedLines = new Set<number>();
  // Whether the output's current line holds nothing yet, and its last character.
  let lineEmpty = true;
  let last = '';
  const append = (text: string) => {
    if (!text) return;
    pieces.push(text);
    const lineBreak = text.lastIndexOf('\n');
    lineEmpty = lineBreak === text.length - 1;
    last = text[text.length - 1]!;
  };
  const trimTrailingBlanks = () => {
    while (pieces.length > 0) {
      const piece = pieces[pieces.length - 1]!;
      let cut = piece.length;
      while (cut > 0 && isBlank(piece[cut - 1])) cut -= 1;
      if (cut === piece.length) break;
      if (cut > 0) {
        pieces[pieces.length - 1] = piece.slice(0, cut);
        break;
      }
      pieces.pop();
    }
    const tail = pieces[pieces.length - 1] ?? '';
    last = tail[tail.length - 1] ?? '';
    lineEmpty = last === '' || last === '\n';
  };
  let at = 0;
  for (const marker of markers) {
    append(source.slice(at, marker.start));
    markedLines.add(marker.line);
    at = marker.end;
    let restEnd = at;
    while (isBlank(source[restEnd])) restEnd += 1;
    const endsLine = restEnd === source.length || source[restEnd] === '\n' || (source[restEnd] === '\r' && source[restEnd + 1] === '\n');
    // At the end of its line it takes the blanks before it and leaves those after it, so a hard break ("  ") stays.
    if (endsLine) {
      trimTrailingBlanks();
    } else if (lineEmpty || isBlank(last)) {
      at = restEnd;
    }
    append((source.slice(marker.start, marker.end).match(/\r?\n/gu) ?? []).join(''));
  }
  append(source.slice(at));
  return { text: pieces.join(''), markedLines };
}

/**
 * Join each run of lines left holding nothing but the removed markers (between two lines that are not blank) to
 * the text around it, as the source reads without them: the lines are removed, and as many empty lines are put
 * at the end of the block the line before them belongs to, so every later block keeps its line number. A run
 * after a blank line, before one, or after a line no block holds (the frontmatter) is left as empty lines, and so
 * is every run when joining would change how the source reads (two block quotes either side become one).
 */
function joinMarkerLines(text: string, markedLines: ReadonlySet<number>): string {
  const lines = text.split('\n');
  const runs: { from: number; to: number }[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!markedLines.has(index) || !isBlankLine(lines[index]!)) continue;
    const from = index;
    while (index + 1 < lines.length && markedLines.has(index + 1) && isBlankLine(lines[index + 1]!)) index += 1;
    if (from > 0 && index + 1 < lines.length && !isBlankLine(lines[from - 1]!) && !isBlankLine(lines[index + 1]!)) runs.push({ from, to: index + 1 });
  }
  if (runs.length === 0) return text;
  const removed = new Uint8Array(lines.length);
  for (const run of runs) removed.fill(1, run.from, run.to);
  const kept = lines.filter((_line, index) => removed[index] === 0);
  // Where each run's empty lines go, read from the tokens of the joined text: after the smallest block holding the
  // line before the run. Each block's lines are visited once, for the lines a run needs.
  const wanted = new Map<number, [number, number] | undefined>();
  let removedBefore = 0;
  const befores = runs.map((run) => {
    const before = run.from - 1 - removedBefore;
    removedBefore += run.to - run.from;
    wanted.set(before, undefined);
    return before;
  });
  for (const token of new Markdoc.Tokenizer().tokenize(kept.join('\n'))) {
    const map = token.map as [number, number] | null;
    if (!map) continue;
    for (let line = map[0]; line < map[1]; line += 1) {
      if (!wanted.has(line)) continue;
      const held = wanted.get(line);
      if (!held || map[1] - map[0] < held[1] - held[0]) wanted.set(line, map);
    }
  }
  const inserts = new Map<number, number>();
  runs.forEach((run, index) => {
    const before = befores[index]!;
    const at = wanted.get(before)?.[1] ?? before + 1;
    inserts.set(at, (inserts.get(at) ?? 0) + run.to - run.from);
  });
  const empty = kept.some((line) => line.endsWith('\r')) ? '\r' : '';
  const out: string[] = [];
  for (let index = 0; index <= kept.length; index += 1) {
    for (let count = inserts.get(index) ?? 0; count > 0; count -= 1) out.push(empty);
    if (index < kept.length) out.push(kept[index]!);
  }
  return out.join('\n');
}

/** The last {@link removeIgnorableTags} result: create, its oracle and the CLI read one source several times. */
let lastRemoval: { input: string; result: IgnorableTagRemoval } | undefined;

export type IgnorableTagRemoval = {
  /** One-based original row lines for diagnostics inside compacted tables. */
  diagnosticSource?: string;
  markerErrors?: ReturnType<typeof makeCreationError>[];
  originalLines?: ReadonlyMap<number, number>;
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
 * keeps what it holds. The whitespace rule is {@link removeMarkers}'s; a line
 * left holding nothing is joined to the text around it by
 * {@link joinMarkerLines}. The line count never changes.
 *
 * Table marker lines are cleared before parsing. For the remaining source,
 * the markers are removed only when the scan finds exactly the ignorable
 * tags Markdoc's tokenizer reads, in order and on their lines, removing them
 * changes no Markdoc parse error (an unclosed `{% x-a %}`, or
 * `{% x-a %}…{% /x-b %}`, is a parse error to report, not a tag to drop), and
 * the source still says the same with them gone ({@link reading}). Otherwise
 * the source is returned as given, and validation reports each tag left in
 * it as `IGNORABLE_TAG_UNREAD`.
 */
export function removeIgnorableTags(source: string): IgnorableTagRemoval {
  if (!source.includes('{%')) return { source, removed: 0 };
  if (lastRemoval?.input === source) return { ...lastRemoval.result };
  const remember = (result: IgnorableTagRemoval) => {
    lastRemoval = { input: source, result };
    return { ...result };
  };
  // Fences and code spans are literal wording inside signature blocks. Shield
  // them only there so the metadata parser can still see tags on later lines.
  if (source.includes('signature-block') && /[`~]/u.test(source) && /\{%\s*\/?[xX]-/u.test(source)) {
    const lines = source.split('\n');
    let sentinel = '\uE000';
    while (source.includes(sentinel)) sentinel += '\uE001';
    for (const block of signatureBlockNodes(lines)) {
      const [start, , end] = block.lines;
      if (start === undefined || end === undefined) continue;
      for (let i = start + 1; i < end; i++) {
        lines[i] = lines[i]!.replace(/[`~]/gu, ch => sentinel + (ch === '~' ? 't' : 'b'));
      }
    }
    const masked = lines.join('\n');
    if (masked !== source) {
      const result = removeMarkersIfVerified(masked);
      return remember({ ...result, source: result.source.replaceAll(sentinel + 't', '~').replaceAll(sentinel + 'b', '`') });
    }
  }
  return remember(removeMarkersIfVerified(source));
}

/**
 * Markdoc builds the table during parsing. Remove marker-only lines from
 * its input first, retaining their newlines for source diagnostics. Only
 * remove complete pairs within one table. Leave inline markers and markers
 * around the entire table to the usual reading and parse-error checks.
 */
function stripTableMarkerLines(source: string, tokens: readonly Token[], markers: readonly Marker[]): IgnorableTagRemoval {
  const lines = source.split('\n');
  const byLine = new Map<number, Marker[]>();
  for (const marker of markers) {
    const group = byLine.get(marker.line);
    if (group) group.push(marker);
    else byLine.set(marker.line, [marker]);
  }
  const starts = new Map<number, number>();
  for (const token of tokens) {
    if (token.meta?.tag !== 'table' || !token.map) continue;
    if (token.type === 'tag_open') starts.set(token.map[0]!, 1);
    if (token.type === 'tag_close') starts.set(token.map[0]!, -1);
  }
  let depth = 0;
  let offset = 0;
  let removed = 0;
  const open: Marker[] = [];
  const erase = new Set<number>();
  for (const [index, line] of lines.entries()) {
    const start = offset;
    offset += line.length + 1;
    const boundary = starts.get(index);
    if (boundary) {
      if (open.length) return { source, removed: 0 };
      depth += boundary;
      continue;
    }
    const group = byLine.get(index);
    if (depth !== 1 || !group) continue;
    let at = start;
    const onlyMarkers = group.every((marker) => {
      const blank = marker.end < offset && isBlankLine(source.slice(at, marker.start));
      at = marker.end;
      return blank;
    }) && isBlankLine(source.slice(at, offset - 1));
    if (!onlyMarkers) continue;
    for (const marker of group) {
      if (marker.kind === 'close') {
        if (open.pop()?.name !== marker.name) return { source, removed: 0 };
      } else {
        if (marker.kind === 'open') open.push(marker);
        removed += 1;
      }
    }
    erase.add(index);
  }
  if (depth || open.length || !removed) return { source, removed: 0 };
  // Parsing just the balanced markers catches duplicate attributes before
  // the table transform can discard their diagnostics.
  const markerLines = [...erase];
  const metadata = Markdoc.parse(markerLines.map((index) => lines[index]!.trim()).join('\n'));
  const markerErrors = [];
  for (const node of [metadata, ...metadata.walk()]) {
    for (const error of node.errors) {
      const index = markerLines[node.lines[0] ?? 0] ?? markerLines[0]!;
      markerErrors.push(makeCreationError('INVALID_CREATION_MARKDOC', error.message, index + 1));
    }
  }
  // Both pipe grids and continued cell paragraphs can end at a blank
  // line. Relocate marker newlines to the end of their table, retaining
  // the original row numbers for diagnostics within it.
  const originalLines = new Map<number, number>();
  let at = 0;
  const blanks: string[] = [];
  for (const [index, line] of lines.entries()) {
    if (erase.has(index)) {
      blanks.push(line.endsWith('\r') ? '\r' : '');
      continue;
    }
    if (starts.get(index) === -1) {
      for (const blank of blanks) lines[at++] = blank;
      blanks.length = 0;
    }
    if (at !== index) originalLines.set(at + 1, index + 1);
    lines[at++] = line;
  }
  const joined = lines.join('\n');
  // The table transform silently discards a non-list first child. Do not
  // expose a misplaced tag to that position by removing a preceding marker.
  const stripped = new Markdoc.Tokenizer().tokenize(joined);
  for (const [index, token] of stripped.entries()) {
    if (token.type !== 'tag_open' || token.meta?.tag !== 'table') continue;
    const first = stripped[index + 1];
    if (!first || !['bullet_list_open', 'ordered_list_open', 'table_open', 'hr'].includes(first.type)) {
      if (!markerErrors.length) return { source, removed: 0 };
      const line = (first?.map?.[0] ?? token.map?.[0] ?? 0) + 1;
      const found = first?.meta?.tag ? 'tag ' + first.meta.tag : 'non-list content';
      markerErrors.push(makeCreationError('INVALID_CREATION_MARKDOC', 'Found ' + found + ' where a list was expected', originalLines.get(line) ?? line));
    }
  }
  // Keep malformed source intact for callers such as pull. Only the error
  // collector needs a compact grid to check for independent syntax errors.
  if (markerErrors.length) return { source, removed: 0, markerErrors, diagnosticSource: joined, originalLines };
  return { source: joined, removed, originalLines };
}

function removeMarkersIfVerified(source: string, checkTables = true): IgnorableTagRemoval {
  const unchanged = { source, removed: 0 };
  const markers = scanMarkers(source);
  if (markers.length === 0) return unchanged;
  const tokens = new Markdoc.Tokenizer().tokenize(source);
  const read = tokenizedMarkers(tokens);
  const placed = read.length === markers.length && read.every((entry, index) => {
    const marker = markers[index]!;
    return entry.key === `${marker.kind}:${marker.name}` && (entry.lines === null || (entry.lines[0] <= marker.line && marker.line < entry.lines[1]));
  });
  if (!placed) {
    // A malformed block marker produces an error token instead of a tag.
    // Recover its diagnostic before the table transform drops the first
    // child. Never accept a removal when token verification failed.
    if (checkTables && source.includes('table')) {
      const errorLines = new Set(tokens.filter(token => token.type === 'error').map(token => token.map?.[0]));
      if (markers.some(marker => errorLines.has(marker.line))) {
        const table = stripTableMarkerLines(source, tokens, markers);
        if (table.markerErrors) return table;
      }
    }
    return unchanged;
  }
  if (checkTables && source.includes('table')) {
    const table = stripTableMarkerLines(source, tokens, markers);
    if (table.markerErrors) return table;
    if (table.removed) {
      const rest = removeMarkersIfVerified(table.source, false);
      return { ...table, source: rest.source, removed: table.removed + rest.removed };
    }
  }
  const removal = removeMarkers(source, markers);
  const before = Markdoc.parse(tokens);
  const expected = { errors: parseErrors(before), reading: reading(before) };
  const readsTheSame = (candidate: string) => {
    const after = Markdoc.parse(candidate);
    return parseErrors(after) === expected.errors && reading(after) === expected.reading
      && ![...after.walk()].some((node) => node.type === 'tag' && isIgnorableTagName(node.tag));
  };
  // The lines left holding nothing are joined to the text around them; where that changes how the source reads
  // (two quotes either side of the line become one), they are left as empty lines instead.
  const joined = joinMarkerLines(removal.text, removal.markedLines);
  const stripped = readsTheSame(joined) ? joined : joined !== removal.text && readsTheSame(removal.text) ? removal.text : undefined;
  if (stripped === undefined) return unchanged;
  return { source: stripped, removed: markers.filter((marker) => marker.kind !== 'close').length };
}

/**
 * Scoring for the creation-authoring eval: pull the source out of a model's
 * reply, read `validate --create` diagnostics, classify each failure, and
 * find the tag, attribute and frontmatter names a source guessed.
 *
 * Pure functions only, so `run.mjs --self-test` can check them without a
 * model call. The grammar (which names are valid) is passed in, read from the
 * dist that is being measured, so a later grammar change is scored by its own
 * rules.
 */

/** The failure classes the eval reports, in table order. */
export const FAILURE_CLASSES = [
  'unknown attribute',
  'wrong value or unit',
  'unknown tag',
  'Markdoc syntax',
  'frontmatter',
  'other',
];

/**
 * The source in a reply: the longest fenced code block, or the whole reply
 * when it has no fence. Returns undefined for an empty reply.
 */
export function extractSource(reply) {
  const text = String(reply ?? '').replace(/\r\n/gu, '\n');
  const blocks = [];
  const fence = /^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)^\1[ \t]*$/gmu;
  for (let match = fence.exec(text); match; match = fence.exec(text)) blocks.push(match[2]);
  const source = blocks.length > 0 ? blocks.reduce((a, b) => (b.length > a.length ? b : a)) : text.trim();
  if (!source.trim()) return undefined;
  return source.endsWith('\n') ? source : `${source}\n`;
}

/** `ERROR <CODE>: <message>` lines from `validate --create` stderr. */
export function parseValidateErrors(stderr) {
  const errors = [];
  for (const line of String(stderr ?? '').split('\n')) {
    const match = /^ERROR ([A-Z][A-Z0-9_]*): (.*)$/u.exec(line.trim());
    if (match) errors.push({ code: match[1], message: match[2] });
  }
  return errors;
}

const SYNTAX_CODES = new Set([
  'INVALID_CREATION_MARKDOC',
  'INVALID_MARKDOC',
  'UNSUPPORTED_HTML',
  'LEGACY_MARKUP',
  'UNSUPPORTED_CREATION_SYNTAX',
  'UNSUPPORTED_HEADING_LEVEL',
  'INVALID_CHARACTER',
]);

/**
 * One diagnostic's failure class and, where the message names one, the name
 * or value the model guessed. `grammar` is from {@link grammarFromDist}.
 */
export function classifyError(error, grammar) {
  const { code, message } = error;
  let match;
  if (code === 'UNSUPPORTED_CREATION_ATTRIBUTE' && (match = /Tag '([^']+)' does not admit attribute '([^']+)'/u.exec(message))) {
    return { klass: 'unknown attribute', guessed: match[2], on: match[1] };
  }
  if (code === 'UNSUPPORTED_CREATION_TAG' && (match = /Unsupported tag '\{% (\S+) %\}'/u.exec(message))) {
    return { klass: 'unknown tag', guessed: match[1] };
  }
  if (code === 'UNSUPPORTED_CREATION_SYNTAX' && (match = /Tag '\{% (\S+) %\}' cannot appear inside text/u.exec(message))) {
    // A tag the grammar does not know at all is a guessed tag; a known block tag used inside text is misplaced.
    return grammar.allTags.has(match[1]) ? { klass: 'other', guessed: match[1] } : { klass: 'unknown tag', guessed: match[1] };
  }
  if (code === 'UNSUPPORTED_CREATION_FRONTMATTER') {
    match = /frontmatter line \d+: '([^:']+)\s*:/u.exec(message);
    return { klass: 'frontmatter', guessed: match ? match[1].trim() : undefined };
  }
  if (SYNTAX_CODES.has(code)) {
    const colon = /but ":" found/u.test(message);
    return { klass: 'Markdoc syntax', guessed: colon ? 'prefixed name (":" in a tag)' : undefined };
  }
  if (/\bmust be\b/u.test(message) || code === 'INVALID_TABLE_WIDTHS') {
    match = /^(?:\{% )?([a-z-]+)(?: \/?%\})? ([a-z-]+) must be .*?, got (.+?)\.?(?: \(line \d+\))?$/u.exec(message);
    return { klass: 'wrong value or unit', guessed: match ? `${match[2]}=${match[3]}` : undefined };
  }
  return { klass: 'other' };
}

/**
 * The valid names in the measured grammar: block and inline tags, each tag's
 * attributes, and frontmatter keys. `validate` is the dist module
 * `create/validate.js`.
 */
export function grammarFromDist(validate) {
  const tags = { ...validate.CREATION_BLOCK_TAGS, ...validate.CREATION_INLINE_TAGS };
  const attributes = new Map(Object.entries(tags).map(([tag, allowed]) => [tag, new Set(allowed)]));
  // Attribute aliases (#1640): `PARAGRAPH_LAYOUT_ATTRIBUTE_SPECS` lists, per attribute, the alias names
  // the tag also admits. A dist without it (before #1640) has none.
  const aliases = new Map();
  for (const spec of validate.PARAGRAPH_LAYOUT_ATTRIBUTE_SPECS ?? []) {
    for (const alias of spec.aliases ?? []) {
      attributes.get('paragraph-layout')?.add(alias);
      aliases.set(`paragraph-layout ${alias}`, spec.name);
    }
  }
  return {
    allTags: new Set(Object.keys(tags)),
    attributes,
    aliases,
    frontmatterKeys: new Set(validate.CREATION_FRONTMATTER_KEYS),
  };
}

/**
 * OOXML local names a model might carry over from WordprocessingML (bare or
 * camelCase); matched case-sensitively and only where the name is not valid
 * in the grammar at that position.
 */
const OOXML_LOCAL_NAMES = new Set([
  'jc', 'ind', 'spacing', 'firstLine', 'hanging', 'left', 'right', 'start', 'end', 'val',
  'keepNext', 'keepLines', 'widowControl', 'pageBreakBefore', 'pStyle', 'rStyle', 'numPr',
  'ilvl', 'numId', 'rFonts', 'sz', 'caps', 'smallCaps', 'vanish', 'strike', 'pgNumType',
  'pgNum', 'titlePg', 'sectPr', 'hdr', 'ftr', 'pPr', 'rPr', 'br', 'tab', 'tabs',
]);

/** Whether an invalid name looks like OOXML: prefixed (`w:jc`), camelCase (`keepNext`), or a bare OOXML local name. */
export function ooxmlStyle(name) {
  if (/^[A-Za-z][\w.-]*:/u.test(name)) return 'prefixed';
  if (/[a-z][A-Z]/u.test(name)) return 'camelCase';
  if (OOXML_LOCAL_NAMES.has(name)) return 'ooxml-local';
  return undefined;
}

/** Drop quoted strings so `=` and `:` inside attribute values are not read as names. */
function withoutStrings(text) {
  return text.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/gu, '""');
}

/**
 * Every tag, attribute and frontmatter name the source uses that the grammar
 * does not admit there, plus (kind `alias`) every admitted alias such as
 * `keepNext`: an OOXML name the grammar accepts is still an OOXML name the
 * model wrote. This reads the whole source, so it finds guesses past the
 * first error `validate` stops at.
 */
export function scanNames(source, grammar) {
  const unknown = [];
  const text = String(source ?? '');
  const front = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/u.exec(text);
  if (front) {
    for (const line of front[1].split('\n')) {
      const key = /^\s*(\S+?):(?:\s|$)/u.exec(line)?.[1];
      if (key && !grammar.frontmatterKeys.has(key)) unknown.push({ kind: 'frontmatter', name: key });
    }
  }
  // Tags are read from the body only, so frontmatter values such as `title: "{% x %}"` are text. Quoted
  // attribute values may hold `%` or `%}`, so the tag body is matched string by string.
  const body = front ? text.slice(front[0].length) : text;
  const tagRe = /\{%\s*(\/?)([^\s%/"']+)((?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^%"']|%(?!\}))*?)\/?\s*%\}/gu;
  for (let match = tagRe.exec(body); match; match = tagRe.exec(body)) {
    const [, closing, tag, rest] = match;
    if (tag.startsWith('#') || tag.startsWith('.')) continue;
    if (!grammar.allTags.has(tag)) {
      if (!closing) unknown.push({ kind: 'tag', name: tag });
      continue;
    }
    if (closing) continue;
    const allowed = grammar.attributes.get(tag) ?? new Set();
    const attrRe = /(?:^|\s)([A-Za-z_][\w:.-]*)\s*=/gu;
    const attrs = withoutStrings(rest);
    for (let attr = attrRe.exec(attrs); attr; attr = attrRe.exec(attrs)) {
      if (!allowed.has(attr[1])) unknown.push({ kind: 'attribute', name: attr[1], on: tag });
      else if (grammar.aliases?.has(`${tag} ${attr[1]}`)) unknown.push({ kind: 'alias', name: attr[1], on: tag });
    }
  }
  return unknown.map((entry) => ({ ...entry, ooxml: ooxmlStyle(entry.name) }));
}

/**
 * The tool calls in a Codex session rollout (one JSON object per line): every `response_item` whose payload
 * type ends in `_call`, such as `function_call` (collaboration tools), `custom_tool_call` (the code-mode
 * `exec`), `local_shell_call` or `web_search_call`. The rollout, not `codex exec --json`, is the record to
 * read: the JSONL output drops collaboration calls and every item type it has no mapping for. `readable` is
 * false for an empty rollout, a line that is not JSON, or one without the turn's `task_complete` event, since
 * a damaged record cannot show a call was tool-free.
 */
export function rolloutToolCalls(rollout) {
  const calls = [];
  let entries = 0;
  let malformed = 0;
  let complete = false;
  for (const line of String(rollout ?? '').split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      malformed += 1;
      continue;
    }
    entries += 1;
    const payload = entry?.payload;
    if (entry?.type === 'event_msg' && payload?.type === 'task_complete') complete = true;
    if (entry?.type === 'response_item' && typeof payload?.type === 'string' && payload.type.endsWith('_call')) {
      calls.push(payload.name ? `${payload.type}:${payload.name}` : payload.type);
    }
  }
  return { calls, readable: entries > 0 && malformed === 0 && complete };
}

/** Whether a source shows the construct its task is about (`expects`, a multiline regex). */
export function usesExpectedConstruct(source, expects) {
  return expects ? new RegExp(expects, 'mu').test(String(source ?? '')) : undefined;
}

function countBy(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
}

function pct(n, d) {
  return d === 0 ? 'n/a' : `${n}/${d} (${Math.round((100 * n) / d)}%)`;
}

/**
 * Per-model totals over the run's records. A record is one task for one
 * model: its attempts, each with `pass`, `errors` (classified) and `names`.
 */
export function summarizeModel(allRecords) {
  // A record whose model call failed, or whose model used a tool, measures nothing about authoring: it is
  // left out of every rate and counted on its own.
  const invalid = allRecords.filter((r) => r.invalid);
  const records = allRecords.filter((r) => !r.invalid);
  const tasks = records.length;
  const firstPass = records.filter((r) => r.attempts[0]?.pass).length;
  const anyPass = records.filter((r) => r.attempts.some((a) => a.pass)).length;
  const passing = records.map((r) => r.attempts.find((a) => a.pass)).filter(Boolean);
  const onTask = passing.filter((a) => a.usesExpected).length;
  const firstErrors = records.flatMap((r) => (r.attempts[0]?.pass ? [] : r.attempts[0]?.errors ?? []));
  const allErrors = records.flatMap((r) => r.attempts.flatMap((a) => a.errors ?? []));
  const written = records.flatMap((r) => r.attempts.flatMap((a) => a.names ?? []));
  const aliasNames = written.filter((n) => n.kind === 'alias');
  const allNames = written.filter((n) => n.kind !== 'alias');
  // OOXML-style names count whether the grammar rejects them or accepts them as aliases.
  const ooxml = written.filter((n) => n.ooxml);
  const prefixed = ooxml.filter((n) => n.ooxml === 'prefixed');
  const sourcesWithOoxml = records.flatMap((r) => r.attempts).filter((a) => (a.names ?? []).some((n) => n.ooxml)).length;
  const aliasCount = aliasNames.length;
  const attempts = allRecords.flatMap((r) => r.attempts);
  const seconds = attempts.map((a) => a.seconds ?? 0);
  const cost = attempts.reduce((sum, a) => sum + (a.costUsd ?? 0), 0);
  const toolUse = attempts.filter((a) => a.toolUse).length;
  const scoredSources = records.flatMap((r) => r.attempts).length;
  return {
    tasks,
    firstTry: pct(firstPass, tasks),
    afterRetry: pct(anyPass, tasks),
    firstPass,
    anyPass,
    onTask: pct(onTask, passing.length),
    firstTryClasses: countBy(firstErrors.map((e) => e.klass)),
    allClasses: countBy(allErrors.map((e) => e.klass)),
    codes: countBy(allErrors.map((e) => e.code)),
    guessed: countBy([
      ...allErrors.filter((e) => e.guessed).map((e) => `${e.klass}: ${e.on ? `${e.on} ` : ''}${e.guessed}`),
    ]),
    unknownNames: countBy(allNames.map((n) => `${n.kind}: ${n.on ? `${n.on} ` : ''}${n.name}`)),
    ooxmlNames: countBy(ooxml.map((n) => `${n.name} (${n.ooxml})`)),
    ooxmlCount: ooxml.length,
    aliasCount,
    aliases: countBy(aliasNames.map((n) => `${n.on} ${n.name}`)),
    prefixedCount: prefixed.length,
    sourcesWithOoxml,
    sources: scoredSources,
    calls: attempts.length,
    totalSeconds: Math.round(seconds.reduce((a, b) => a + b, 0)),
    meanSeconds: attempts.length ? Math.round(seconds.reduce((a, b) => a + b, 0) / attempts.length) : 0,
    costUsd: cost,
    toolUse,
    excluded: invalid.length,
    excludedReasons: countBy(invalid.map((r) => r.invalid)),
  };
}

/** `a (3), b (1)` for the top `n` entries of a countBy result. */
export function topList(entries, n = 3) {
  return entries.length === 0 ? 'none' : entries.slice(0, n).map(([k, v]) => `${k} (${v})`).join(', ');
}

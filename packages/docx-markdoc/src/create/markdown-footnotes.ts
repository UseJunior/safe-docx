import Markdoc from '@markdoc/markdoc';
import { signatureBlockNodes } from './signature-boundaries.js';

const definition = /^ {0,3}\[\^([A-Za-z0-9_-]+)\]:(?:[ \t]+(.*))?$/su;

/** Expand only text. Leave escaped punctuation, code, tag attributes and literal spans alone. */
function references(line: string, state: { literal: boolean }): string {
  if (!line.includes('[^') && !line.includes('literal')) return line;
  const tokens = /\\.|\x60+|\{%|\[\^([A-Za-z0-9_-]+)\]/gu;
  let result = '';
  let start = 0;
  for (let match; (match = tokens.exec(line));) {
    const token = match[0];
    if (token === '{%') {
      const end = line.indexOf('%}', tokens.lastIndex);
      if (end < 0) break;
      const tag = line.slice(tokens.lastIndex, end).trim();
      if (tag === 'literal') state.literal = true;
      if (tag === '/literal') state.literal = false;
      tokens.lastIndex = end + 2;
    } else if (token.startsWith('\x60')) {
      const end = line.indexOf(token, tokens.lastIndex);
      if (end >= 0) tokens.lastIndex = end + token.length;
    } else if (match[1] && !state.literal) {
      result += line.slice(start, match.index) + '{% fnref id="' + match[1] + '" /%}';
      start = tokens.lastIndex;
    }
  }
  return result + line.slice(start);
}

/** Expand before Markdown can consume a one-word definition as a link destination. */
export function markdownFootnotes(input: string, preserveEndings = false) {
  const lines = new Map<number, number>();
  if (!input.includes('[^')) return { source: input, lines };
  const endings = input.match(/\r\n|[\r\n]/gu) ?? [];
  const source = input.split(/\r\n|[\r\n]/u);
  const protectedLines = new Set<number>();
  for (const token of new Markdoc.Tokenizer().tokenize(input)) {
    if (!token.map || !['frontmatter', 'fence'].includes(token.type)) continue;
    for (let i = token.map[0]!; i < token.map[1]!; i++) protectedLines.add(i);
  }
  if (input.includes('signature-block')) {
    for (const block of signatureBlockNodes(source)) {
      const [start, , end] = block.lines;
      if (start !== undefined && end !== undefined) for (let i = start; i <= end; i++) protectedLines.add(i);
    }
  }
  const out: string[] = [];
  const state = { literal: false };
  function put(text: string, index: number) {
    if (out.length !== index) lines.set(out.length + 1, index + 1);
    if (out.length) {
      const previous = (lines.get(out.length) ?? out.length) - 1;
      out[out.length - 1] += endings[previous] ?? endings[previous - 1] ?? '\n';
    }
    out.push(text);
  }
  for (let i = 0; i < source.length; i++) {
    const line = source[i]!;
    if (protectedLines.has(i)) {
      put(line, i);
      continue;
    }
    const match = !state.literal && definition.exec(line);
    if (!match) {
      put(references(line, state), i);
      continue;
    }
    put('{% footnote id="' + match[1] + '" %}', i);
    put(references(match[2] ?? '', state), i);
    while (i + 1 < source.length) {
      let next = i + 1;
      while (next < source.length && /^[ \t]*$/u.test(source[next]!)) next++;
      if (!source[next]?.startsWith('    ')) break;
      while (++i < next) put(source[i]!, i);
      put(references(source[i]!.slice(4), state), i);
    }
    put('{% /footnote %}', i);
  }
  const expanded = out.join('');
  return { source: preserveEndings || expanded === input ? expanded : expanded.replace(/\r\n?/gu, '\n'), lines };
}

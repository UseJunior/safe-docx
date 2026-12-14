import Markdoc from '@markdoc/markdoc';
import { DocxMarkdocError } from '../errors.js';
import { resolveCreationProfile, textWidthTwips, twipsFromIn } from './profile.js';
import { PARAGRAPH_LAYOUT_INDENTS } from './layout-vocabulary.js';
import { creationError } from './validate.js';

type Replacement = { start: number; end: number; original: string; editable?: boolean };
type Piece = { from: number; to: number } | { text: string };

/**
 * Keep one paragraph per party. Reuse the layout grammar so the renderer,
 * the independent source projection and pull all see the same tabs and breaks.
 * Record only the generated spans. Wording between them stays editable.
 */
export function expandSignatureBlocks(source: string, input?: unknown) {
  const replacements: Replacement[] = [];
  if (!source.includes('signature-block')) return { source, replacements };
  // Locate tags with Markdoc, but hide literal lines from its block parser:
  // a fence in the wording must not swallow the closing tag or the next party.
  const lines = source.replace(/\r\n?/gu, '\n').split('\n');
  let inside = false;
  const boundaries = lines.map(line => {
    if (!inside && /^\s*\{%\s*signature-block\s+.*%\}\s*$/u.test(line)) inside = true;
    else if (/^\s*\{%\s*\/signature-block\s*%\}\s*$/u.test(line)) inside = false;
    else if (inside) return 'text';
    return line;
  });
  const blocks = Markdoc.parse(boundaries.join('\n')).children.filter(node => node.tag === 'signature-block');
  if (!blocks.length) return { source, replacements };
  const profile = resolveCreationProfile(input);
  const column = (input as { signatureTabIn?: number } | undefined)?.signatureTabIn ?? 3.5;
  const edge = profile.signatureRuleEndIn ?? 6.25;
  const name = column + (profile.signatureNameIndentIn ?? 0.5);
  if (!PARAGRAPH_LAYOUT_INDENTS.includes(String(column)) || name >= edge || twipsFromIn(edge) > textWidthTwips(profile)) {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', 'signature-block needs a quarter-inch column, a name stop after it and a rule end beyond both within the text width.');
  }
  // A tab whose stop is behind the preceding text skips to the next stop.
  // Reserve two ems for By: and one em per label character across typefaces.
  if ((name - column) * 72 < 2 * profile.sizePt) {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', 'Increase signatureNameIndentIn to leave at least two ems for By: at this sizePt.');
  }
  const opening = `{% paragraph-layout align="left" indent-left="${column}" indent-hanging="${column}" tabs="${column} left, ${name} left, ${edge} left underscore" keep-lines=true %}`;
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  let expanded = '';
  let cursor = 0;
  const normalized = lines.join('\n');
  function replace(from: number, to: number, value: string, editable = false) {
    expanded += normalized.slice(cursor, from);
    replacements.push({ start: expanded.length, end: expanded.length + value.length, original: normalized.slice(from, to), editable });
    expanded += value;
    cursor = to;
  }
  for (const block of blocks) {
    const [start, , end] = block.lines;
    const party = block.attributes.party;
    if (start === undefined || end === undefined || block.errors.length || !/^\s*\{%\s*\/signature-block\s*%\}\s*$/u.test(lines[end]!)) {
      creationError('INVALID_SIGNATURE_BLOCK', 'Put the opening and closing signature-block tags on separate lines.', block);
    }
    if (typeof party !== 'string' || /[\r\n\t]/u.test(party) || Object.keys(block.attributes).some(key => key !== 'party')) {
      creationError('INVALID_SIGNATURE_BLOCK', 'signature-block takes only a party="..." label.', block);
    }
    if (!/^\s*\{%\s*signature-block\s+/u.test(lines[start]!) || !lines[start]!.trimEnd().endsWith('%}')) {
      creationError('INVALID_SIGNATURE_BLOCK', 'Write the opening signature-block tag on a single line.', block);
    }
    if (Array.from(party).length * profile.sizePt >= column * 72) {
      creationError('INVALID_SIGNATURE_BLOCK', 'Shorten the party label or increase signatureTabIn to leave one em per character before the column.', block);
    }
    if (!lines.slice(start + 1, end).some(line => line.trim())) {
      creationError('INVALID_SIGNATURE_BLOCK', 'signature-block needs at least one line of text.', block);
    }
    // Attribute text is literal, including characters with Markdown meaning.
    const label = party.replace(/^[0-9+ .>?=~-]|[&*_{}<>[\]#`\\]/gu, ch => `&#${ch.charCodeAt(0)};`);
    replace(starts[start]!, starts[start]! + lines[start]!.length, opening);
    for (let i = start + 1; i < end; i++) {
      const raw = lines[i]!;
      const indent = /^[ \t]+(?=(?:By|Name|Title|Its|Date):)/u.exec(raw)?.[0].length ?? 0;
      const line = raw.slice(indent);
      const at = starts[i]! + indent;
      const first = i === start + 1;
      const prefix = (first ? label + '&#9;' : '') + (/^(?:Name|Title|Its|Date):/u.test(line) ? '&#9;' : '');
      // Indentation before a structural label belongs to the layout, not its wording.
      if (prefix) replace(starts[i]!, at, prefix);
      else if (indent) replace(starts[i]!, at + 3, 'By:');
      const rule = /^By:[ \t]*(\{%\s*esign-anchor\s*%\}.*?\{%\s*\/esign-anchor\s*%\})?[ \t]*_+[ \t]*$/u.exec(line);
      if (rule) {
        const anchor = rule[1] ?? '';
        replace(at + 3, at + line.length, anchor + '&#9;&#9;');
      } else {
        // Treat the wording as text, including Markdown syntax and HTML entities.
        // Keep the supported inline anchor intact, including its marker.
        const blockStart = !first && line.trim() && /^(?:[ \t#>~=-]|\+(?:\s|$)|[0-9]+[.)](?:\s|$))/u.test(line);
        for (const match of line.matchAll(/\{%\s*esign-anchor\s*%\}.*?\{%\s*\/esign-anchor\s*%\}|[{}\\&*_<>\[\]~`]|^./gu)) {
          const token = match[0];
          if (token.length !== 1 || (!(blockStart && match.index === 0) && !/[{}\\&*_<>\[\]~`]/u.test(token))) continue;
          const pos = at + match.index!;
          replace(pos, pos + 1, '&#' + token.charCodeAt(0) + ';', true);
        }
      }
      // A break before an empty final line would become a literal backslash at the paragraph end.
      if (!line.trim() && i === end - 1) replace(at, at + line.length, '&#32;');
      if (i < end - 1) replace(at + line.length, at + line.length, '\\');
    }
    replace(starts[end]!, starts[end]! + lines[end]!.length, '{% /paragraph-layout %}');
  }
  return { source: expanded + normalized.slice(cursor), replacements };
}

/** Restore the authored markup using pull's original offsets, even after earlier edits move a block. */
export function restoreSignatureBlocks(current: string, pieces: readonly Piece[], replacements: readonly Replacement[]): string {
  if (!replacements.length) return current;
  let offset = 0;
  let inSignature = false;
  let restored = '';
  let cursor = 0;
  for (const piece of pieces) {
    if ('text' in piece) {
      if (inSignature) {
        // Pull escapes inserted text for Markdown. The tag itself takes literal wording.
        restored += current.slice(cursor, offset) + piece.text.replace(/\\([\\`*_[\]{}<>~|&#+=.)-])/gu, '$1');
        cursor = offset + piece.text.length;
      }
      offset += piece.text.length;
      continue;
    }
    for (const replacement of replacements) {
      if (replacement.end <= piece.from || replacement.start >= piece.to) continue;
      if (replacement.start < piece.from || replacement.end > piece.to) {
        throw new DocxMarkdocError('PULL_REBUILD_FAILED', 'An edit crosses generated signature layout. Edit the signature-block in the source.');
      }
      if (/^\s*\{%\s*signature-block\s/u.test(replacement.original)) inSignature = true;
      if (/^\s*\{%\s*\/signature-block\s/u.test(replacement.original)) inSignature = false;
      restored += current.slice(cursor, offset + replacement.start - piece.from) + replacement.original;
      cursor = offset + replacement.end - piece.from;
    }
    offset += piece.to - piece.from;
  }
  return restored + current.slice(cursor);
}

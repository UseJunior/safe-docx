import Markdoc, { type Node as MarkdocNode } from '@markdoc/markdoc';
import { DocxMarkdocError } from '../errors.js';
import { legalHeadingNumber } from './list-numbering.js';
import { creationError, lineOf, parseCreationFrontmatter, readsAsSectionNumber } from './validate.js';

/**
 * A canonical upper-case Roman numeral (I to MMMCMXCIX), as the `upperRoman`
 * level of the legal heading definition writes it, ending a word.
 */
const ROMAN = '(?=[IVXLCDM])M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})(?![\\p{L}\\p{M}\\p{N}])';

/** A word matched without regard to case ("ARTICLE", "Article"), its number in the case the heading definition writes. */
function anyCase(word: string): string {
  return [...word].map((letter) => `[${letter.toUpperCase()}${letter.toLowerCase()}]`).join('');
}

/**
 * A literal heading number at the start of a numbered heading's text, with
 * the separator after it (#1798). An Article is the word "Article" in any
 * case, an upper Roman numeral and an em dash, en dash or colon with
 * optional spaces around it, a hyphen or period with optional spaces before
 * it and a space after it, or only spaces ("ARTICLE IV — ", "Article IV:",
 * "Article IV. ", "ARTICLE IV "). A hyphen or period needs a space after it,
 * since "Article IV-A" and "Article IV.A" cite a part of an Article. A
 * Section is the word "Section" in any case, a number with one or more
 * digits after its point ("4.02", or "4.2" written without the numbering's
 * zero) and spaces, not followed by a dash, colon or period ("Section 4.02
 * - Title" is refused, not read as the title "- Title"). Text must follow.
 */
const LITERAL: Record<2 | 3, RegExp> = {
  2: new RegExp(`^(${anyCase('article')})[ \\t]+(${ROMAN})(?:[ \\t]*[\\u2014\\u2013:][ \\t]*|[ \\t]*[-.][ \\t]+|[ \\t]+(?![-:.\\u2014\\u2013]))(?=\\S)`, 'u'),
  3: new RegExp(`^(${anyCase('section')})[ \\t]+(\\d+\\.\\d+)[ \\t]+(?![-:.\\u2014\\u2013])(?=\\S)`, 'u'),
};

const isSpace = (character: string | undefined): boolean => character === ' ' || character === '\t';

/**
 * A heading line without its trailing spaces, split before its ATX closing
 * sequence (spaces and `#`s at the end): `["## Title", " ##"]`, or
 * `["## Title", ""]` without one. Scanned from the end, in linear time.
 */
function splitClosingSequence(line: string): [string, string] {
  let end = line.length;
  while (end > 0 && isSpace(line[end - 1])) end -= 1;
  let hashes = end;
  while (hashes > 0 && line[hashes - 1] === '#') hashes -= 1;
  let start = hashes;
  while (start > 0 && isSpace(line[start - 1])) start -= 1;
  return hashes < end && start < hashes ? [line.slice(0, start), line.slice(start, end)] : [line.slice(0, end), ''];
}

/** An ATX heading's opening marker and the spaces after it. */
const HEADING_MARKER = /^ {0,3}#{2,3}[ \t]+/u;

/** The text of a heading's inline content, as its paragraph shows it. */
function plainText(node: MarkdocNode): string {
  if (node.type === 'text') return String(node.attributes.content ?? '');
  if (node.type === 'softbreak') return ' ';
  if (node.type === 'tag' && node.tag === 'xref') return '[xref]';
  return node.children.map(plainText).join('');
}

/** The first text node of a heading, when the heading's content starts with one. */
function firstText(heading: MarkdocNode): MarkdocNode | undefined {
  let node: MarkdocNode | undefined = heading;
  while (node && node.type !== 'text') {
    node = node.type === 'heading' || node.type === 'inline' ? node.children[0] : undefined;
  }
  return node;
}

/** Every explicit target id of the source (a heading's, a list item's or a run-in paragraph's) and the line of its first use. */
function explicitIds(node: MarkdocNode, line: number | undefined, out: Map<string, number | undefined>): void {
  const here = lineOf(node) ?? line;
  const id = node.type === 'document' || (node.type === 'tag' && node.tag !== 'run-in-paragraph') ? undefined : node.attributes.id;
  if (typeof id === 'string' && !out.has(id)) out.set(id, here);
  for (const child of node.children) explicitIds(child, here, out);
}

/**
 * Under frontmatter `heading-numbers: legal`, a `##` heading may start with
 * its own Article number and a `###` heading with its Section number, as the
 * reader sees them (`## ARTICLE IV — Definitions`, `### Section 4.02
 * Orders.`): lawyers and draft checks read the source by those numbers
 * (#1798). This returns the source with each such literal checked and
 * removed, so every reader of the source (validation, the lowering, the
 * read-back and PDF oracles, the table of contents, bare-reference scanning
 * and pull) sees the same heading text as a source written without the
 * numbers; the live numbering supplies them.
 *
 * - The number must equal the one the heading definition gives the heading
 *   (the same code computes cached cross-reference results); a different one
 *   fails with `HEADING_NUMBER_MISMATCH`, naming the line, the typed number
 *   and the computed one. A literal is a promise about the output, so it is
 *   never renumbered.
 * - The word, the number and the separator after them are removed; the rest
 *   of the line, its own punctuation and markup included, is kept.
 * - A heading without a `{% #id %}` gets one from its number: `art-4` for
 *   Article IV, `s-4-02` for Section 4.02. An explicit id wins. An assigned id
 *   that another heading, list item or run-in paragraph names explicitly
 *   fails with `DUPLICATE_ID`, naming both lines.
 *
 * Only plain text at the very start of the heading is read as a literal; a
 * number inside markup, or followed by another separator, is left for
 * validation, which refuses it with `DUPLICATE_HEADING_NUMBER`. Each heading
 * is one source line, edited in place, so every later line number, and every
 * line ending, is unchanged. Without the frontmatter key the source is
 * returned as it is, and a literal number is plain text.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1798
 */
export function resolveLiteralHeadingNumbers(source: string): string {
  const resolved = readLiteralHeadingNumbers(source);
  if (resolved.collisions?.[0]) throw resolved.collisions[0].error;
  if (resolved.mismatch) throw resolved.mismatch;
  return resolved.source;
}

/**
 * {@link resolveLiteralHeadingNumbers}, with the first literal that is not
 * its heading's number returned as `mismatch` rather than thrown, after
 * removing it as if it matched: the lowering validates the rest of the
 * source first, so a structural error (a Section after clauses placed
 * directly under its Article, say) is reported for what it is, not as a
 * number to retype. Each id collision (`DUPLICATE_ID`) is returned in
 * `collisions` rather than thrown, its heading's number removed without the
 * id, so the other headings keep their rewrites and the rest of the source
 * is checked on them (#1746); {@link resolveLiteralHeadingNumbers} throws the
 * first, as before.
 */
export function readLiteralHeadingNumbers(source: string): { source: string; mismatch?: DocxMarkdocError; collisions?: { error: DocxMarkdocError; id: string }[] } {
  if (!/heading-numbers/u.test(source)) return { source };
  const ast = Markdoc.parse(source);
  try {
    if (parseCreationFrontmatter(ast.attributes.frontmatter as string | undefined).headingNumbers !== 'legal') return { source };
  } catch {
    // Validation reports the frontmatter.
    return { source };
  }
  let mismatch: DocxMarkdocError | undefined;
  const collisions: { error: DocxMarkdocError; id: string }[] = [];
  // Lines at even indexes, each followed by its own line ending.
  const pieces = source.split(/(\r\n|\r|\n)/u);
  let ids: Map<string, number | undefined> | undefined;
  let articles = 0;
  let sections = 0;
  let changed = false;
  for (const node of ast.children) {
    if (node.type !== 'heading') continue;
    const level = Number(node.attributes.level);
    if (level === 2) {
      articles += 1;
      sections = 0;
    } else if (level === 3) {
      sections += 1;
    } else {
      continue;
    }
    // A Section before any Article is refused by validation (HEADING_NUMBER_SKIPS_LEVEL).
    if (level === 3 && articles === 0) continue;
    const index = node.lines[0];
    if (index === undefined || node.lines[1] !== index + 1) continue;
    const line = pieces[index * 2];
    if (line === undefined) continue;
    const marker = HEADING_MARKER.exec(line);
    if (!marker) continue;
    const rest = line.slice(marker[0].length);
    const literal = LITERAL[level as 2 | 3].exec(rest);
    if (!literal) continue;
    // The literal must be the heading's own text as Markdoc reads it, with heading text after it.
    const first = firstText(node);
    const shown = node.children.map(plainText).join('');
    if (!first || !String(first.attributes.content ?? '').startsWith(literal[0]) || !shown.slice(literal[0].length).trim()) continue;
    const lineNumber = index + 1;
    const typed = literal[2]!;
    const computed = legalHeadingNumber([articles, sections], level === 2 ? 0 : 1);
    // A Section number in another form is read as this heading's only where it plainly is one (see readsAsSectionNumber).
    if (level === 3 && !readsAsSectionNumber(typed, articles, sections)) continue;
    if (typed !== computed) {
      const word = level === 2 ? 'ARTICLE' : 'Section';
      mismatch ??= new DocxMarkdocError(
        'HEADING_NUMBER_MISMATCH',
        `Heading '${rest.trim().slice(0, 40)}' starts with ${literal[1]} ${typed}, but heading-numbers: legal numbers it ${word} ${computed}; write ${computed}, or drop the number and let the numbering supply it (line ${lineNumber}).`,
        { line: lineNumber, typed, computed },
      );
    }
    let edited = `${marker[0]}${rest.slice(literal[0].length)}`;
    if (node.attributes.id === undefined) {
      // The number as typed, which is the computed one; for a number that is not (and fails), the computed one, so a
      // cross-reference to the heading's number does not fail first.
      const id = level === 2 ? `art-${articles}` : `s-${computed.replace(/\./gu, '-')}`;
      ids ??= (() => {
        const found = new Map<string, number | undefined>();
        explicitIds(ast, undefined, found);
        return found;
      })();
      if (ids.has(id) && typed !== computed) {
        // The number fails anyway; the id waits for the right number rather than being reported first.
      } else if (ids.has(id)) {
        try {
          creationError('DUPLICATE_ID', `Id '${id}', which this heading takes from its number ${typed}, is also written at line ${ids.get(id) ?? '?'}; give this heading its own {% #id %}, or rename the other.`, undefined, lineNumber);
        } catch (error) {
          if (!(error instanceof DocxMarkdocError)) throw error;
          collisions.push({ error, id });
        }
      }
      if (!ids.has(id)) {
        // Before an ATX closing sequence (`## Title ##`), which would otherwise become text.
        const [text, closing] = splitClosingSequence(edited);
        edited = `${text} {% #${id} %}${closing}`;
      }
    }
    pieces[index * 2] = edited;
    changed = true;
  }
  return { source: changed ? pieces.join('') : source, ...(mismatch ? { mismatch } : {}), ...(collisions.length > 0 ? { collisions } : {}) };
}

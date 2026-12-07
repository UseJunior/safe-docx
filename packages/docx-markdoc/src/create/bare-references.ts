import type { Node as MarkdocNode } from '@markdoc/markdoc';
import { DocxMarkdocError } from '../errors.js';
import { lineOf } from './validate.js';

/**
 * Plain-text section and article references in a creation source (#1711).
 *
 * `{% xref %}` writes a REF field that follows renumbering; a reference typed
 * as text ("Section 1.01") does not, and goes stale silently when an Article
 * or Section is inserted above it. The lowering finds such text and reports
 * each one as an `XREF_BARE_TEXT` warning, naming the `{% #id %}` whose
 * number it currently matches when there is one. Nothing is rewritten: the
 * text may name another document ("Section 2.01 of the Credit Agreement"),
 * so only the author can decide.
 *
 * What is scanned: the text of every heading, paragraph, list item, quote,
 * table cell and footnote, with bold, italic, `{% u %}`, `{% smallcaps %}`
 * and note-to-draft anchors read through, so `**Section** 1.01` is one
 * reference. Not scanned: the text inside `{% xref %}`, `{% literal %}`
 * (the author's way to keep a reference to another document as text),
 * `{% fill %}`, `{% tc %}` and `{% esign-anchor %}`, which cannot hold an
 * xref; `{% rationale %}` notes; attribute values; frontmatter (running
 * headers and footers); code. Another tag between the word and the number
 * ends the match.
 *
 * What matches: the word Section or Article (capitalised, lower case or all
 * capitals), one space or no-break space, then a number.
 * - Always reported: `Section` with a dotted number and optional clause
 *   parts in parentheses, `Section 1.01`, `Section 2.04(b)(ii)`,
 *   `Section 1.01(a)(A)`, `Section 14.8.1`, and `Article` with an
 *   upper-case Roman numeral, `Article IV` (not followed by "(": a full
 *   reference to a clause directly under an Article is refused by xref).
 * - Reported only when it matches a number the document renders at a
 *   `{% #id %}` target: `Section` with an undotted number, `Section 2(b)`
 *   for a numbered list item, and `Article` with a decimal, `Article 2` for
 *   a run-in article. Elsewhere such text is too often about another
 *   document or a statute.
 * The number may not run on into a letter, a digit, "(", a hyphen or an en
 * dash, so `Section 409A`, a Treasury Regulations citation such as
 * `Section 1.704-1(b)(2)`, a range `Section 1.01–1.02` and `Article Ice`
 * are not references, and a match never stops short inside a longer
 * citation. Plural forms ("Sections 1.01 and 1.02") are not matched.
 *
 * Where an xref cannot stand (a note-to-draft anchor, a heading listed by
 * `{% toc /%}`, a heading or list item a `show="text"` xref shows), the
 * reference is still reported with its target, but no markup is offered and
 * the warning says why.
 *
 * Which target: the `{% #id %}` heading, list item or run-in paragraph whose
 * full cross-reference number, as create computes it for the REF field's
 * cached result, equals the typed reference ("Section 1.01", "ARTICLE II",
 * the word's case set aside), which an xref replaces whole, or equals its
 * number alone ("2.01" for a run-in section, "2(b)" for a list item), which
 * an xref after the typed word replaces. Several targets that render the
 * same number are all named.
 */

export const BARE_XREF_CODE = 'XREF_BARE_TEXT';

/** One plain-text reference found in the source. */
export type BareReferenceText = {
  /** The reference as typed, such as "Section 1.01". */
  text: string;
  /** The word as typed: "Section", "section", "ARTICLE", … */
  word: string;
  kind: 'section' | 'article';
  /** The number as typed: "1.01", "2(b)", "IV". */
  number: string;
  /** Reported even without a matching target (the issue's baseline forms). */
  always: boolean;
  line?: number;
  /** Where an xref cannot stand, so no markup is suggested; see {@link XREF_HOSTILE_PLACES}. */
  place?: XrefHostilePlace;
};

/**
 * Text that is scanned but where the grammar refuses an `{% xref %}`: a
 * note-to-draft anchor, a `##`/`###` heading of a document with a table of
 * contents (a TC entry), and the heading or list item a `show="text"` xref
 * shows. The reference is still reported with its target, and the warning
 * says why no markup is offered.
 */
export const XREF_HOSTILE_PLACES = {
  'ntd-anchor': 'it sits in a {% ntd %} anchor, which cannot hold an {% xref %}; move it out of the anchor first',
  'toc-heading': 'it sits in a heading listed by {% toc /%}, which cannot hold an {% xref %}',
  'text-target': 'it sits in a heading or list item that a {% xref show="text" /%} shows, which cannot hold an {% xref %}',
} as const;
export type XrefHostilePlace = keyof typeof XREF_HOSTILE_PLACES;

/** A `{% #id %}` target with a number, and the full number an xref to it shows. */
export type NumberedTarget = { id: string; full: string };

/** An `XREF_BARE_TEXT` warning: a validation issue with the reference and the targets it matches. */
export type BareCrossReference = {
  code: typeof BARE_XREF_CODE;
  message: string;
  line?: number;
  text: string;
  /** Ids of the targets that render this number now, in document order; empty when none does. */
  targets: string[];
  /** The markup that would replace the typed reference, for the first target; absent where an xref cannot stand. */
  suggestion?: string;
};

/** Tags whose content is not scanned. */
const OPAQUE_TAGS = new Set(['xref', 'literal', 'fill', 'tc', 'esign-anchor', 'rationale']);
/** Stands where scanning stops: a tag that is not read through, or code. Not a space, so no match spans it. */
const STOP = '￼';
/**
 * Linear: each alternative is a fixed word, one separator and a number whose
 * pieces are told apart by their first character, with one lookahead. The
 * lookahead also refuses "(", so a match never backtracks out of a clause
 * suffix it could not finish ("Section 1.01(a)word" is no reference, not
 * "Section 1.01"), and refuses a hyphen or en dash, which continue a
 * citation or a range.
 */
const REFERENCE_RE = /\b(Section|section|SECTION|Article|article|ARTICLE)[ \u00A0](?:(\d+(?:\.\d+)*(?:\([A-Za-z0-9]+\))*)(?![\p{L}\p{N}(\-\u2013]|\.\d)|([IVXLC]+)(?![\p{L}\p{N}(\-\u2013]|\.\d))/gu;

/** How many source lines past its lower bound a match's line is looked for (a tag split over lines adds some). */
const LINE_SEARCH_WINDOW = 20;

/**
 * The plain-text section and article references in a parsed creation source,
 * in document order. With the source's lines, each match's line is the first
 * line at or after the one its preceding breaks give that holds its number
 * (the word may sit in other markup, as in `**Section** 1.01`), so
 * a tag split over lines (which leaves no break in the tree) does not pull
 * later lines back.
 */
export function findBareReferenceText(document: MarkdocNode, sourceLines: readonly string[] = []): BareReferenceText[] {
  const found: BareReferenceText[] = [];
  const all = (node: MarkdocNode): MarkdocNode[] => [node, ...node.children.flatMap(all)];
  const nodes = all(document);
  const tableOfContents = nodes.some((node) => node.type === 'tag' && node.tag === 'toc');
  const textTargets = new Set(nodes.filter((node) => node.type === 'tag' && node.tag === 'xref' && node.attributes.show === 'text').map((node) => String(node.attributes.to)));
  const walk = (node: MarkdocNode, place: XrefHostilePlace | undefined): void => {
    if (node.type === 'tag' && OPAQUE_TAGS.has(node.tag ?? '')) return;
    if (node.type === 'inline') {
      scanInline(node, found, place, sourceLines);
      return;
    }
    let own = place;
    if ((node.type === 'heading' || node.type === 'item') && node.attributes.id !== undefined && textTargets.has(String(node.attributes.id))) own = 'text-target';
    else if (node.type === 'heading' && tableOfContents && Number(node.attributes.level) >= 2) own = 'toc-heading';
    // A list item's own text is its target content; its nested lists are items of their own.
    node.children.forEach((child) => walk(child, child.type === 'list' ? undefined : own));
  };
  walk(document, undefined);
  return found;
}

/** Scan one run of inline content, counting soft and hard breaks for the line of each match. */
function scanInline(inline: MarkdocNode, found: BareReferenceText[], place: XrefHostilePlace | undefined, sourceLines: readonly string[]): void {
  let text = '';
  const breaks: number[] = [];
  // Spans of text inside a {% ntd %} anchor, [start, end).
  const anchors: Array<[number, number]> = [];
  // A skipped tag still spans its lines: count its breaks, so later matches keep their line.
  const skip = (node: MarkdocNode): void => {
    if (node.type === 'softbreak' || node.type === 'hardbreak') breaks.push(text.length);
    node.children.forEach(skip);
  };
  const read = (node: MarkdocNode): void => {
    if (node.type === 'text') {
      text += String(node.attributes.content ?? '');
    } else if (node.type === 'softbreak' || node.type === 'hardbreak') {
      breaks.push(text.length);
      text += node.type === 'softbreak' ? ' ' : '\n';
    } else if (node.type === 'code' || (node.type === 'tag' && OPAQUE_TAGS.has(node.tag ?? ''))) {
      skip(node);
      text += STOP;
    } else if (node.type === 'tag' && node.tag === 'ntd') {
      const start = text.length;
      node.children.forEach(read);
      anchors.push([start, text.length]);
    } else {
      node.children.forEach(read);
    }
  };
  inline.children.forEach(read);
  const first = lineOf(inline);
  // Matches come in order, so one cursor through the (sorted) break offsets counts the breaks before each,
  // and the source line found for one match is where the search for the next begins.
  let passed = 0;
  let searchFrom = 0;
  for (const match of text.matchAll(REFERENCE_RE)) {
    const [whole, word, decimal, roman] = match;
    const kind = /^section$/iu.test(word!) ? 'section' : 'article';
    const number = (decimal ?? roman)!;
    const always = kind === 'section' ? decimal !== undefined && number.includes('.') : roman !== undefined;
    // Roman numerals name Articles only.
    if (kind === 'section' && roman !== undefined) continue;
    while (passed < breaks.length && breaks[passed]! < match.index) passed += 1;
    let line = first === undefined ? undefined : first + passed;
    if (line !== undefined) {
      const from = Math.max(line, searchFrom);
      for (let candidate = from; candidate < Math.min(sourceLines.length + 1, from + LINE_SEARCH_WINDOW); candidate += 1) {
        if (sourceLines[candidate - 1]?.includes(number)) {
          line = candidate;
          searchFrom = candidate;
          break;
        }
      }
    }
    const end = match.index + whole.length;
    const at = anchors.some(([start, stop]) => match.index < stop && end > start) ? 'ntd-anchor' : place;
    found.push({ text: whole.replace(/\u00A0/gu, ' '), word: word!, kind, number, always, ...(line === undefined ? {} : { line }), ...(at ? { place: at } : {}) });
  }
}

/** The typed reference with its word as create's heading numbers write it: "Section 1.01", "ARTICLE II". */
function canonical(reference: BareReferenceText): string {
  return `${reference.kind === 'section' ? 'Section' : 'ARTICLE'} ${reference.number}`;
}

/**
 * Pair each reference with the targets that render its number and word the
 * warning; a reference outside the always-reported forms that matches no
 * target is dropped.
 */
export function resolveBareReferences(references: readonly BareReferenceText[], targets: readonly NumberedTarget[]): BareCrossReference[] {
  return references.flatMap((reference) => {
    const whole = targets.filter((target) => target.full === canonical(reference));
    const numberOnly = whole.length > 0 ? [] : targets.filter((target) => target.full === reference.number);
    const matched = whole.length > 0 ? whole : numberOnly;
    if (matched.length === 0 && !reference.always) return [];
    const markup = (id: string) => (whole.length > 0 ? `{% xref to="${id}" /%}` : `${reference.word} {% xref to="${id}" /%}`);
    const hostile = reference.place === undefined ? undefined : XREF_HOSTILE_PLACES[reference.place];
    const message = matched.length > 0
      ? hostile
        ? `"${reference.text}" is plain text and will not follow renumbering; it is the number of ${matched.map((target) => `{% #${target.id} %}`).join(' or ')}, but ${hostile}.`
        : `"${reference.text}" is plain text and will not follow renumbering; did you mean ${matched.map((target) => markup(target.id)).join(' or ')}?`
      : `"${reference.text}" is plain text and will not follow renumbering, and no heading, list item or run-in paragraph with a {% #id %} has that number; mark the one it means with {% #id %} and use {% xref %}, or, if it names another document, wrap it in {% literal %}.`;
    return [{
      code: BARE_XREF_CODE,
      message,
      ...(reference.line === undefined ? {} : { line: reference.line }),
      text: reference.text,
      targets: matched.map((target) => target.id),
      ...(matched.length > 0 && !hostile ? { suggestion: markup(matched[0]!.id) } : {}),
    }];
  });
}

/** One stderr line: `warning XREF_BARE_TEXT: <message> (line N)`, as errors read `ERROR <code>: <message> (line N)`. */
export function formatBareCrossReference(warning: BareCrossReference): string {
  return `warning ${warning.code}: ${warning.message}${warning.line === undefined ? '' : ` (line ${warning.line})`}`;
}

/** The `--fail-on-bare-xref` failure: one issue per reference, each printed as its own ERROR line. */
export function bareCrossReferenceError(warnings: readonly BareCrossReference[]): DocxMarkdocError {
  return new DocxMarkdocError(
    BARE_XREF_CODE,
    `${warnings.length} plain-text reference${warnings.length === 1 ? '' : 's'} not wrapped in {% xref %} (--fail-on-bare-xref).`,
    warnings.map((warning) => ({
      code: warning.code,
      message: `${warning.message} (--fail-on-bare-xref; nothing was written)`,
      ...(warning.line === undefined ? {} : { line: warning.line }),
    })),
  );
}

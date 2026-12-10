import type { Node as MarkdocNode } from '@markdoc/markdoc';
import {
  XREF_HOSTILE_PLACES,
  assembleInline,
  indexScannedSource,
  lineOfOffset,
  placeOfSpan,
  sourceSpanOf,
  walkScannedInlines,
  type ReferenceScanOptions,
  type ScannedInline,
  type XrefHostilePlace,
} from './bare-references.js';

/**
 * Plain-text references made live at build time (`auto-xref: true`, #1799).
 *
 * Agreements refer to their own parts in plain text ("as set out in Section
 * 4.02", "subject to Article IV"). With the frontmatter key, the lowering
 * finds those references with the scan behind `--warn-on-bare-xref`
 * (`bare-references.ts`: the same text, the same places an xref cannot stand)
 * and rewrites the source so each reference to a part of this document
 * becomes an `{% xref %}` whose cached result is the typed text:
 *
 * - `Section 2.01`, `ARTICLE II` (typed as create numbers it): the whole
 *   reference is the field.
 * - `Article II`, `section 2.01` (another case, or a no-break space): the word
 *   stays text and the number is a bare-number field (`number="bare"`).
 * - `Section 2.01(a)`: the field names the list item that renders
 *   "Section 2.01(a)"; without one, it names Section 2.01 and `(a)` stays text.
 * - `Sections 1.01, 1.02 and 2.01`, `Articles I and II`: the word is the first
 *   field's `label`, then one bare-number field per number; the separators
 *   (", ", " and ", " or ", ", and ", ", or ", " through ") stay text.
 * - `Schedule 2.01`: the word stays text, then a bare-number field to Section
 *   2.01; a Schedule number no Section renders stays text without a warning,
 *   since schedules are often numbered on their own.
 * - A run-in paragraph or list item that renders the number ("2.01", "2"): the
 *   word stays text and the number is a full-number field.
 *
 * A reference followed by "of" and anything but "this" ("Section 3.02 of the
 * Master Agreement", "Article 9 of the UCC") names another document and stays
 * text, with no warning; "of this Agreement" (or "of this Amendment", any
 * "of this …") is this document. "hereof" needs no rule: it is not "of".
 *
 * Nothing changes words: a reference is linked only where the field's cached
 * result equals the typed text. A number no target renders stays text and is
 * reported as `XREF_AUTO_UNRESOLVED` (the forms `--warn-on-bare-xref` always
 * reports: a dotted Section number, a Roman Article numeral); a reference with
 * a target that cannot be linked where it stands (a hostile place, split by
 * formatting or a line break, several targets, a plain list number LibreOffice
 * would show differently) stays text and is reported as `XREF_AUTO_UNLINKED`.
 * Neither fails the build.
 */

export const AUTO_XREF_UNRESOLVED_CODE = 'XREF_AUTO_UNRESOLVED';
export const AUTO_XREF_UNLINKED_CODE = 'XREF_AUTO_UNLINKED';

/** An `auto-xref` warning: the reference stays plain text. */
export type AutoCrossReferenceWarning = {
  code: typeof AUTO_XREF_UNRESOLVED_CODE | typeof AUTO_XREF_UNLINKED_CODE;
  message: string;
  line?: number;
  /** The reference as typed. */
  text: string;
  /** Ids of the targets that render its number, when any. */
  targets: string[];
};

/** A `{% #id %}` target as an auto reference may name it: its full number, its bare number, and what numbers it. */
export type AutoTarget = { id: string; full: string; bare?: string; kind: 'heading' | 'run-in' | 'list' };

/** One source edit: `[start, end)` of the source replaced by an xref tag. */
export type AutoCrossReferenceEdit = { start: number; end: number; replacement: string; line?: number; text: string; target: string };

export type AutoCrossReferencePlan = { edits: AutoCrossReferenceEdit[]; warnings: AutoCrossReferenceWarning[] };

type WordKind = 'section' | 'article' | 'schedule';
type FoundNumber = { number: string; start: number; end: number; always: boolean };
/** One typed reference: a word, its separator and one number, or a plural word and a list of numbers. */
export type AutoReferenceText = {
  scanned: ScannedInline;
  place?: XrefHostilePlace;
  word: string;
  kind: WordKind;
  plural: boolean;
  wordStart: number;
  /** The space or no-break space after the word. */
  separator: string;
  numbers: FoundNumber[];
  /** The end of the reference: its last number, or after a singular word the last number of a list that follows. */
  end: number;
  /** Followed by "of" and a document other than this one. */
  otherDocument: boolean;
  line?: number;
};

/** The word, singular or plural, in three cases, not ending another word, then one space or no-break space. Linear. */
const WORD_RE = /(?<![\p{L}\p{M}\p{N}_])(Sections?|sections?|SECTIONS?|Articles?|articles?|ARTICLES?|Schedules?|schedules?|SCHEDULES?)[ \u00A0]/gu;
/** A decimal number with optional clause parts. Each piece starts with a distinct character, so it is linear. */
const DECIMAL_RE = /\d+(?:\.\d+)*(?:\([A-Za-z0-9]+\))*/y;
const ROMAN_RE = /[IVXLC]+/y;
/**
 * What may not follow a number, as for `--warn-on-bare-xref`: a letter, a
 * digit, "(", a hyphen, an en dash or a minus sign (a longer citation or a
 * range), ".digit", or a dash of any kind leading to another number or Roman
 * numeral (after a clause suffix, to another clause too).
 */
const AFTER_NUMBER_RE = /[\p{L}\p{N}(\-\u2010-\u2013\u2212]|\.\d|[ \t\u00A0]*[\u2010-\u2015\u2212-][ \t\u00A0]*(?:\d|[IVXLC]+(?![\p{L}\p{N}]))/uy;
const AFTER_CLAUSE_RE = /[\p{L}\p{N}(\-\u2010-\u2013\u2212]|\.\d|[ \t\u00A0]*[\u2010-\u2015\u2212-][ \t\u00A0]*(?:[\d(]|[IVXLC]+(?![\p{L}\p{N}]))/uy;
/**
 * Between two numbers of a list: a comma, "and", "or" or "through", with any run of spaces, tabs, no-break spaces or
 * line breaks (a hard break reads as one) where one is shown.
 */
const LIST_SEPARATOR_RE = /,[ \t\n\u00A0]+(?:(?:and|or)[ \t\n\u00A0]+)?|[ \t\n\u00A0]+(?:and|or|through)[ \t\n\u00A0]+/iy;
/** A label repeated before a later number of the citation ("Section 2.01 to Section 3"). */
const LABEL_RE = /(?:Sections?|Articles?|Schedules?)[ \u00A0]/iy;
/**
 * A parenthetical after a number, such as its title ("Section 2.01 (Orders) of the Credit Agreement"), with balanced
 * parentheses nested up to three deep ("(Orders (Including Backorders))"), on one line. Each alternative starts with a
 * different character, so matching is linear.
 */
const PARENTHETICAL_RE = /[ \t\n\u00A0]*\((?:[^()\n]|\((?:[^()\n]|\([^()\n]*\))*\))+\)/y;
/** Between the two ends of a range: "to" or a dash, spaced or not. */
const RANGE_SEPARATOR_RE = /[ \t\n\u00A0]+to[ \t\n\u00A0]+|[ \t\n\u00A0]*[\u2010-\u2015\u2212-][ \t\n\u00A0]*/iy;
/**
 * A list member that is a number though not one read as a reference: the end of a range ("1.02–1.03") or a code section
 * ("409A", "12AB": two digits or more and up to three capitals). A number with a word run on ("3M") is not one, so it
 * ends the list.
 */
const NUMBER_LIKE_RE = /(?:\d+(?:\.\d+)*(?:\([A-Za-z0-9]+\))*|\d{2,}[A-Z]{1,3}(?:\([A-Za-z0-9]+\))*|[IVXLC]+)(?![\p{L}\p{N}])/uy;

/**
 * Whether "to" between two numbers makes a range. After a plural word it always does ("Sections 2.01 to 3 of the
 * Credit Agreement"); after a singular one it does unless a bare count follows a number of another form ("Section
 * 2.01 to 2 parties"), and even then when "of" and another document follow the count. Ends of different depths
 * ("1.02 to 1.03.04") are a range, so the citation's "of" is still read.
 */
function isRangeWithTo(start: string, end: string, plural: boolean): boolean {
  return plural || !/^\d+$/u.test(end) || /^\d+$/u.test(start);
}
/** "of" after a reference, across any whitespace (a line break included), then "this" for a self-reference. */
const OF_RE = /[ \t\n\u00A0]+of[ \t\n\u00A0]+/iy;
const THIS_RE = /this(?![\p{L}\p{N}])/iuy;
/**
 * A word sharing the qualifier between a list and its "of" ("Sections 1.01 and 1.02, both of the Credit Agreement",
 * "…, respectively, of the Code").
 */
const SHARED_RE = /,?[ \t\n\u00A0]+(?:both|each|all|any|either|neither|respectively,?)(?=[ \t\n\u00A0]+of[ \t\n\u00A0])/iuy;
/** "thereof" after a citation: of a document named before it, not this one ("hereof" is this one). */
const THEREOF_RE = /,?[ \t\n\u00A0]+thereof(?![\p{L}\p{N}])/iuy;

/**
 * Whether a citation ending at `at` names another document: "of" and anything but "this" follow it, past a
 * parenthetical title and a word sharing the qualifier ("(Defaults) of the Credit Agreement", ", both of the Code"),
 * or "thereof" follows it.
 */
function namesOtherDocument(text: string, at: number): boolean {
  let end = at + (sticky(PARENTHETICAL_RE, text, at)?.length ?? 0);
  if (sticky(THEREOF_RE, text, end) !== undefined) return true;
  end += sticky(SHARED_RE, text, end)?.length ?? 0;
  const of = sticky(OF_RE, text, end);
  return of !== undefined && sticky(THIS_RE, text, end + of.length) === undefined;
}

function sticky(pattern: RegExp, text: string, at: number): string | undefined {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0];
}

/** The number at `at`, or undefined when there is none or it runs on into a longer citation. */
function readNumber(text: string, at: number, kind: WordKind): FoundNumber | undefined {
  const decimal = sticky(DECIMAL_RE, text, at);
  const roman = decimal === undefined && kind === 'article' ? sticky(ROMAN_RE, text, at) : undefined;
  const number = decimal ?? roman;
  if (number === undefined) return undefined;
  const end = at + number.length;
  if (sticky(number.endsWith(')') ? AFTER_CLAUSE_RE : AFTER_NUMBER_RE, text, end) !== undefined) return undefined;
  const always = kind === 'article' ? roman !== undefined : number.includes('.');
  return { number, start: at, end, always };
}

/** The plain-text references `auto-xref` may link in a parsed creation source, in document order. */
export function findAutoReferenceText(document: MarkdocNode, source: string, options: ReferenceScanOptions = {}): AutoReferenceText[] {
  const found: AutoReferenceText[] = [];
  const index = indexScannedSource(source);
  walkScannedInlines(document, (inline, place) => {
    const scanned = assembleInline(inline, index, options);
    const { text } = scanned;
    WORD_RE.lastIndex = 0;
    for (let match = WORD_RE.exec(text); match; match = WORD_RE.exec(text)) {
      const word = match[1]!;
      const lower = word.toLowerCase();
      const plural = lower.endsWith('s');
      const kind: WordKind = lower.startsWith('section') ? 'section' : lower.startsWith('article') ? 'article' : 'schedule';
      const first = readNumber(text, match.index + match[0].length, kind);
      if (!first) continue;
      // A list of numbers follows a plural word; after a singular word ("Section 2.01 and 2.02 of the Credit Agreement")
      // it is read only to find where the reference ends, and only the first number is linked.
      // A number of the list that is not read as a reference ("409A") and a range ("1.02 – 1.03", "2.01 to 2.05") end the
      // numbers linked, the range's start among them, but the reference reads on past them, so "of" after the whole
      // citation still names its document. After a singular word, "to" and a bare count after a number of another form
      // is not a range ("Section 2.01 to 2 parties"), unless "of" another document follows the count, when it is read as
      // one: a wrong link is worse than text.
      const numbers = [first];
      let end = first.end;
      let last = first.number;
      let linkable = true;
      // Where this reference ends and the next is looked for: before a repeated label, which starts a reference of its
      // own. A reference inside a parenthetical read past stays text: whose document it names is not clear enough.
      let ownEnd: number | undefined;
      for (;;) {
        // A parenthetical title is read past, so an "of" after it still names the citation's document.
        const parenthetical = sticky(PARENTHETICAL_RE, text, end);
        if (parenthetical !== undefined) {
          end += parenthetical.length;
          continue;
        }
        const list = sticky(LIST_SEPARATOR_RE, text, end);
        const range = list === undefined ? sticky(RANGE_SEPARATOR_RE, text, end) : undefined;
        const separator = list ?? range;
        if (separator === undefined) break;
        let at = end + separator.length;
        // A number after a repeated label is a reference of its own, found and linked by itself; here it only carries
        // the citation on to its "of" ("Section 1.01 and Section 2.01 of the Credit Agreement").
        const label = sticky(LABEL_RE, text, at);
        if (label !== undefined) {
          ownEnd ??= end;
          at += label.length;
        }
        const read = readNumber(text, at, kind);
        const member = read?.number ?? sticky(NUMBER_LIKE_RE, text, at);
        if (member === undefined) break;
        const next = label === undefined ? read : undefined;
        if (range !== undefined) {
          if (/to/iu.test(range) && label === undefined && !isRangeWithTo(last, member, plural)) {
            // Not a range, unless "of" and another document follow the count, which leaves the whole citation as text.
            if (!namesOtherDocument(text, read ? read.end : at + member.length)) break;
          }
          if (linkable) numbers.pop();
          linkable = false;
        } else if (!next) linkable = false;
        else if (linkable) numbers.push(next);
        end = read ? read.end : at + member.length;
        last = member;
      }
      if (!plural) numbers.splice(1);
      const otherDocument = namesOtherDocument(text, end);
      const line = lineOfOffset(scanned, match.index);
      found.push({
        scanned,
        ...(place ? { place } : {}),
        word,
        kind,
        plural,
        wordStart: match.index,
        separator: match[0].slice(-1),
        numbers,
        end: ownEnd ?? end,
        otherDocument,
        ...(line === undefined ? {} : { line }),
      });
      // A citation of another document is passed whole: a reference in its parenthetical or after its repeated label
      // names that document too ("Section 2.01 (see Section 1.01) of the Credit Agreement").
      WORD_RE.lastIndex = otherDocument ? end : ownEnd ?? end;
    }
  });
  return found;
}

type Resolution = { target: AutoTarget; prefix: string; whole: boolean } | { ambiguous: AutoTarget[] } | undefined;

/** The number and its shorter forms without trailing clause parts: "2.01(a)(i)", "2.01(a)", "2.01". */
function prefixes(number: string): string[] {
  const out = [number];
  let current = number;
  while (current.endsWith(')')) {
    current = current.slice(0, current.lastIndexOf('('));
    out.push(current);
  }
  return out;
}

/** The target a typed number names: the longest form of it that one target renders. */
function resolve(number: string, kind: WordKind, targets: readonly AutoTarget[]): Resolution {
  for (const prefix of prefixes(number)) {
    const canonical = `${kind === 'article' ? 'ARTICLE' : 'Section'} ${prefix}`;
    const whole = targets.filter((target) => target.full === canonical && (kind !== 'schedule' || target.kind === 'heading'));
    // A run-in article renders "2" and a run-in section "2.01"; a numbered list item "2" or "2(b)" is a Section's.
    const numberOnly = whole.length > 0 || kind === 'schedule' ? [] : targets.filter((target) => target.full === prefix && (kind === 'article'
      ? target.kind === 'run-in' && !prefix.includes('.')
      : target.kind === 'list' || (target.kind === 'run-in' && prefix.includes('.'))));
    const matched = whole.length > 0 ? whole : numberOnly;
    if (matched.length > 1) return { ambiguous: matched };
    if (matched.length === 1) return { target: matched[0]!, prefix, whole: whole.length > 0 };
  }
  return undefined;
}

const xrefTag = (to: string, attributes = ''): string => `{% xref to="${to}"${attributes} /%}`;

/**
 * Turn the found references into source edits, against the numbered
 * targets the lowering computed (the numbers each REF field's cached result
 * shows), and word a warning for each reference left as text.
 */
export function planAutoCrossReferences(references: readonly AutoReferenceText[], targets: readonly AutoTarget[]): AutoCrossReferencePlan {
  const edits: AutoCrossReferenceEdit[] = [];
  const warnings: AutoCrossReferenceWarning[] = [];
  // Where the last edit of the text region ends: references are found region by region, in source order, so an edit
  // that starts before it would overlap one already planned or run backwards, and is not made.
  let region: AutoReferenceText['scanned'] | undefined;
  let regionEnd = -1;
  for (const reference of references) {
    if (reference.otherDocument) continue;
    const { scanned } = reference;
    if (scanned !== region) {
      region = scanned;
      regionEnd = -1;
    }
    const typed = scanned.text.slice(reference.wordStart, reference.end).replace(/\u00A0/gu, ' ');
    reference.numbers.forEach((found, position) => {
      const shown = reference.numbers.length === 1 ? `"${typed}"` : `"${found.number}" in "${typed}"`;
      const line = position === 0 ? reference.line : lineOfOffset(scanned, found.start);
      const warn = (code: AutoCrossReferenceWarning['code'], message: string, ids: string[] = []) => {
        warnings.push({ code, message: `${shown} stays plain text (auto-xref): ${message}`, ...(line === undefined ? {} : { line }), text: typed, targets: ids });
      };
      const resolution = resolve(found.number, reference.kind, targets);
      if (resolution === undefined) {
        if (found.always && reference.kind !== 'schedule') {
          warn(AUTO_XREF_UNRESOLVED_CODE, 'no heading, list item or run-in paragraph with a {% #id %} renders that number. If it names another document, write "of" and the document after it, or wrap it in {% literal %}; if it means a part of this document, give that part a {% #id %} (a heading numbered by heading-numbers: legal gets one from its literal number, such as "### Section 2.01 Orders.").');
        }
        return;
      }
      if ('ambiguous' in resolution) {
        warn(AUTO_XREF_UNLINKED_CODE, `${resolution.ambiguous.map((target) => `{% #${target.id} %}`).join(' and ')} all render that number, so it is not clear which one it means.`, resolution.ambiguous.map((target) => target.id));
        return;
      }
      const { target, prefix } = resolution;
      const prefixEnd = found.start + prefix.length;
      const first = position === 0;
      // [start, end) of the text the field replaces, and the tag that replaces it, in order of preference.
      const forms: Array<{ start: number; end: number; tag: string }> = [];
      if (first && !reference.plural && reference.kind !== 'schedule' && resolution.whole && scanned.text.slice(reference.wordStart, prefixEnd) === target.full) {
        forms.push({ start: reference.wordStart, end: prefixEnd, tag: xrefTag(target.id) });
      }
      if (first && reference.plural && reference.kind !== 'schedule' && reference.separator === ' ' && target.bare === prefix) {
        forms.push({ start: reference.wordStart, end: prefixEnd, tag: xrefTag(target.id, ` number="bare" label="${reference.word}"`) });
      }
      if (target.bare === prefix) forms.push({ start: found.start, end: prefixEnd, tag: xrefTag(target.id, ' number="bare"') });
      if (target.kind !== 'heading' && target.full === prefix) {
        // LibreOffice shows a plain list's "2(b)" as "2.(b)", so the PDF would read other words than the source.
        if (target.kind === 'list' && prefix.includes('(')) {
          warn(AUTO_XREF_UNLINKED_CODE, `it is the number of {% #${target.id} %}, a numbered list item whose full number LibreOffice shows with a period ("2.(b)"), so the PDF would read other text; use {% xref to="${target.id}" /%} to link it anyway.`, [target.id]);
          return;
        }
        forms.push({ start: found.start, end: prefixEnd, tag: xrefTag(target.id) });
      }
      if (forms.length === 0) {
        warn(AUTO_XREF_UNLINKED_CODE, `it names {% #${target.id} %}, whose reference reads "${target.full}", not the typed number.`, [target.id]);
        return;
      }
      // The typed reference as a whole (its word too, for the first number, and its clause suffix though the field ends
      // before it) must stand where a field may: one whose word or "(a)" sits inside a note-to-draft anchor and number
      // outside crosses the anchor's edge, though the field's text alone does not.
      const hostile = placeOfSpan(scanned, first ? reference.wordStart : found.start, found.end, reference.place);
      if (hostile) {
        warn(AUTO_XREF_UNLINKED_CODE, `it is the number of {% #${target.id} %}, but ${XREF_HOSTILE_PLACES[hostile]}.`, [target.id]);
        return;
      }
      for (const form of forms) {
        if (placeOfSpan(scanned, form.start, form.end, reference.place)) continue;
        const span = sourceSpanOf(scanned, form.start, form.end);
        if (!span) continue;
        // Two references never share source text; one that would is left as text rather than guessed at.
        if (span.start < regionEnd) continue;
        edits.push({ ...span, replacement: form.tag, ...(line === undefined ? {} : { line }), text: scanned.text.slice(form.start, form.end), target: target.id });
        regionEnd = span.end;
        return;
      }
      warn(AUTO_XREF_UNLINKED_CODE, `it is the number of {% #${target.id} %}, but formatting, a line break, a character escape or an HTML entity splits it in the source, so create cannot put a field in its place; use {% xref to="${target.id}" /%}.`, [target.id]);
    });
  }
  return { edits, warnings };
}

/** The source with each edit applied; edits do not overlap. */
export function applyAutoCrossReferenceEdits(source: string, edits: readonly AutoCrossReferenceEdit[]): string {
  let out = '';
  let at = 0;
  for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
    out += source.slice(at, edit.start) + edit.replacement;
    at = edit.end;
  }
  return out + source.slice(at);
}

/** A warning for an edit that was planned but then not applied. */
export function droppedEditWarning(edit: AutoCrossReferenceEdit, why: string): AutoCrossReferenceWarning {
  return {
    code: AUTO_XREF_UNLINKED_CODE,
    message: `"${edit.text}" stays plain text (auto-xref): ${why}`,
    ...(edit.line === undefined ? {} : { line: edit.line }),
    text: edit.text,
    targets: [edit.target],
  };
}

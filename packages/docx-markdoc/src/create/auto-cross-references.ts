import type { Node as MarkdocNode } from '@markdoc/markdoc';
import {
  BARE_XREF_CODE,
  OPAQUE_TAGS,
  XREF_HOSTILE_PLACES,
  assembleInline,
  indexScannedSource,
  lineOfOffset,
  placeOfSpan,
  sourceSpanOf,
  walkScannedInlines,
  type BareCrossReference,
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
 *   "Section 2.01(a)"; without one, it names Section 2.01 and `(a)` is its
 *   `suffix`, written after the field in its style (#1824).
 * - `Sections 1.01, 1.02 and 2.01`, `Articles I and II`: the word is the first
 *   field's `label`, then one bare-number field per number; the separators
 *   (", ", " and ", " or ", ", and ", ", or ", " through ") stay text. A list
 *   after a singular word ("Section 2.01 or 2.02", #1824) is linked the same
 *   way, its numbers of the first number's form.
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
 * A parenthetical belongs to the citation only when it is another document's;
 * otherwise the references inside it are found by their own rules (#1824).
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

export type AutoCrossReferencePlan = {
  edits: AutoCrossReferenceEdit[];
  warnings: AutoCrossReferenceWarning[];
  /** Bare-reference diagnostics keyed by the first edit that must survive for the list to be partly linked. */
  partialLists: Map<AutoCrossReferenceEdit, BareCrossReference[]>;
};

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
  /** Otherwise eligible continuations suppressed by the surrounding document context. */
  contextSkipped?: FoundNumber[];
  /** The end of the reference: its last number, or after a singular word the last number of a list that follows. */
  end: number;
  /** Followed by "of" and a document other than this one. */
  otherDocument: boolean;
  line?: number;
};

/** The word, singular or plural, in three cases, not ending another word, then one space or no-break space. Linear. */
const WORD_RE = /(?<![\p{L}\p{M}\p{N}_])(Sections?|sections?|SECTIONS?|Articles?|articles?|ARTICLES?|Schedules?|schedules?|SCHEDULES?)[ \u00A0]/gu;
/** A reference word anywhere, to find where the words after a reference in a parenthetical end. */
const REFERENCE_WORD_RE = /(?<![\p{L}\p{M}\p{N}_])(?:sections?|articles?|schedules?)(?![\p{L}\p{M}\p{N}])/giu;
/** A decimal number with optional clause parts. Each piece starts with a distinct character, so it is linear. */
const DECIMAL_RE = /\d+(?:\.\d+)*(?:\([A-Za-z0-9]+\))*/y;
const ROMAN_RE = /[IVXLC]+/y;
/**
 * What may not follow a number, as for `--warn-on-bare-xref`: a letter, a
 * digit, "(", a hyphen, an en dash or a minus sign (a longer citation or a
 * range), ".digit", or a dash of any kind leading to another number or Roman
 * numeral (after a clause suffix, to another clause too).
 */
const AFTER_NUMBER_RE = /[\p{L}\p{N}(\-\u2010-\u2013\u2212]|\.\d|[\p{Zs}\t]*[\u2010-\u2015\u2212-][\p{Zs}\t]*(?:\d|[IVXLC]+(?![\p{L}\p{N}]))/uy;
const AFTER_CLAUSE_RE = /[\p{L}\p{N}(\-\u2010-\u2013\u2212]|\.\d|[\p{Zs}\t]*[\u2010-\u2015\u2212-][\p{Zs}\t]*(?:[\d(]|[IVXLC]+(?![\p{L}\p{N}]))/uy;
/**
 * Between two numbers of a list: a comma, "and", "or" or "through", with any run of spaces, tabs, no-break spaces or
 * line breaks (a hard break reads as one) where one is shown.
 */
const LIST_SEPARATOR_RE = /,[\s\p{Zs}]+(?:(?:and|or)[\s\p{Zs}]+)?|[\s\p{Zs}]+(?:and|or|through)[\s\p{Zs}]+/iyu;
/** A label repeated before a later number of the citation ("Section 2.01 to Section 3"). */
const LABEL_RE = /(?:Sections?|Articles?|Schedules?)[\p{Zs}]/iuy;
/**
 * A parenthetical after a number, such as its title ("Section 2.01 (Orders) of the Credit Agreement"), with balanced
 * parentheses nested up to three deep ("(Orders (Including Backorders))"), on one line. Each alternative starts with a
 * different character, so matching is linear.
 */
const PARENTHETICAL_RE = /[\s\p{Zs}]*\((?:[^()\n]|\((?:[^()\n]|\([^()\n]*\))*\))+\)/yu;
/** Between the two ends of a range: "to" or a dash, spaced or not. */
const RANGE_SEPARATOR_RE = /[\s\p{Zs}]+to[\s\p{Zs}]+|[\s\p{Zs}]*[\u2010-\u2015\u2212-][\s\p{Zs}]*/iyu;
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
const OF_RE = /[\s\p{Zs}]+of[\s\p{Zs}]+/iyu;
const THIS_RE = /this(?![\p{L}\p{N}])/iuy;
/**
 * A word sharing the qualifier between a list and its "of" ("Sections 1.01 and 1.02, both of the Credit Agreement",
 * "…, respectively, of the Code").
 */
const SHARED_RE = /,?[\s\p{Zs}]+(?:both|each|all|any|either|neither|respectively,?)(?=[\s\p{Zs}]+of[\s\p{Zs}])/iuy;
/**
 * "thereof", "therein", "thereunder", "thereto" or "thereby" after a citation: of a document named before it, not this
 * one ("hereof" is this one).
 */
const THEREOF_RE = /,?[\s\p{Zs}]+there(?:of|in|under|to|by)(?![\p{L}\p{N}])/iuy;
/**
 * What may follow a sharing word's "of" and name no document (#1824): a pronoun that names the references or persons,
 * never documents, standing alone ("each of which survives", "any of whom"; not "each of which agreements"; "them",
 * "these" and "those" may be documents named before, so they are not among them) or the parties ("each of the Parties
 * hereby agrees", "any of the other parties hereto"; up to two words from a short list ({@link PARTY_MODIFIERS})
 * between "the" or "such" and the noun, since "the Charter Party" is a document). The pronoun or noun must end the
 * phrase, before punctuation, the end of the text or a word of a short list that cannot continue a document's name
 * ("hereto", "hereby", "shall", "agree", …): "the third party supply agreements" and "the Parties' agreements" may
 * name documents. Linear: the words, the spaces and the noun start with different characters and the repetition is
 * bounded.
 */
const CLAUSE_FOLLOWER = String.raw`(?:(?=[\p{Zs}\t]*(?:[,;:.)]|$))|(?=[\s\p{Zs}]+(?:hereto|hereby|hereunder|herein|shall|will|may|must|can|cannot|would|should|could|agrees?|acknowledges?|represents?|warrants?|covenants?|consents?|waives?|survives?|remains?|continues?|applies|apply|governs?|is|are|was|were|has|have|had|does|do)(?![\p{L}\p{M}\p{N}])))`;
/** The words that may stand between "the" or "such" and the parties: a document's name may not ("the Charter Party"). */
const PARTY_MODIFIERS = ['other', 'respective', 'applicable', 'relevant', 'affected', 'remaining', 'defaulting', 'non-defaulting', 'breaching', 'non-breaching', 'indemnified', 'indemnifying', 'receiving', 'disclosing', 'contracting']
  .flatMap((word) => [word, word[0]!.toUpperCase() + word.slice(1), word.toUpperCase()])
  .join('|');
const NON_DOCUMENT_RE = new RegExp(String.raw`(?:which|whom|us|you|WHICH|WHOM)` + CLAUSE_FOLLOWER + String.raw`|(?:[Tt]he|THE|[Ss]uch|SUCH)[\s\p{Zs}]+(?:(?:` + PARTY_MODIFIERS + String.raw`)[\s\p{Zs}]+){0,2}(?:[Pp]arties|[Pp]arty|PARTIES|PARTY)` + CLAUSE_FOLLOWER, 'uy');

/**
 * Whether a citation ending at `at` names another document: "of" and anything but "this" follow it, past a
 * parenthetical title and a word sharing the qualifier ("(Defaults) of the Credit Agreement", ", both of the Code"),
 * or "thereof" follows it. After a sharing word, "of" and a pronoun or the parties name no document: the sharing
 * word starts a clause of its own ("Sections 2.06 and 10.13, each of the Parties hereby agrees", #1824), unless
 * `readsClauses` is false (the text names a document, {@link namesDocument}), when any "of" after it does.
 */
function namesOtherDocument(text: string, at: number, readsClauses = true): boolean {
  let end = at + (sticky(PARENTHETICAL_RE, text, at)?.length ?? 0);
  if (sticky(THEREOF_RE, text, end) !== undefined) return true;
  const shared = sticky(SHARED_RE, text, end);
  end += shared?.length ?? 0;
  const of = sticky(OF_RE, text, end);
  if (of === undefined || sticky(THIS_RE, text, end + of.length) !== undefined) return false;
  // "respectively" shares the "of" itself: what follows it is the citation's document ("…, respectively, of these").
  if (shared === undefined || /respectively/iu.test(shared) || !readsClauses) return true;
  return sticky(NON_DOCUMENT_RE, text, end + of.length) === undefined;
}

/**
 * The form of a number, for a list after a singular word: a Roman numeral, or a decimal of so many dots, clause parts
 * set aside ("2.01(a)(i)" and "2.02" are both one-dot decimals).
 */
function numberForm(number: string): string {
  const base = number.replace(/\(.*$/su, '');
  return /^[IVXLC]+$/u.test(base) ? 'roman' : `decimal${base.split('.').length - 1}`;
}

/**
 * Whether a number after a singular word's first number is a member of its list ("Section 2.01 or 2.02", "Article II
 * or III", #1824): a number of the same form, dotted or Roman. An undotted count is not ("Section 2.01 and 2 other
 * parties", "Section 2 and 3 days"): which list it would join is not clear enough, and a wrong link is worse than text.
 */
function joinsSingularList(first: string, next: FoundNumber, text: string, separator: string): 'member' | 'other' | 'value' {
  const form = numberForm(first);
  // A number of any form followed by anything but a known follower may be a value with a unit, and so may the members
  // before it ("Section 2.01 or 2.02 or 2.03 percent", "… or 3 percent"): the whole list after the first number stays text.
  if (sticky(LIST_MEMBER_END_RE, text, next.end) === undefined) return 'value';
  // "and" before a bare decimal may join two clauses or two operands ("Section 2.01 and 2.02 is the maximum", "the
  // greater of the factor under Section 2.01 and 2.02"); a clause part or a Roman numeral is never a quantity.
  if (form !== 'roman' && !next.number.includes('(') && /and/iu.test(separator) && !/or/iu.test(separator)) return 'other';
  return form === 'decimal0' || form !== numberForm(next.number) ? 'other' : 'member';
}

/**
 * What may follow a list member after a singular word (#1824): punctuation or the end of the text (no number after a
 * colon or a stop: "2.02 : 1" is a ratio), or a word of a short
 * list that a citation is often followed by ("and", "or", "of", "shall", "applies", "hereof", …). Anything else may
 * make the number a quantity ("2.02 percent", "2.02 kg", "2.02%"), so the member stays text: the list is of what is
 * known to end a citation, not of units, and a wrong link is worse than text. Linear: one run of spaces, fixed words.
 * An auxiliary verb ("shall", "is", "may") is not among them: the number may be the subject of a clause of its own
 * ("determined under Section 2.01 or 2.02 shall apply as the default multiplier").
 * A comma counts only before a number or a connective ("as applicable", "as amended", "except", "subject", "and", …):
 * "Section 2.01 or 2.02, if no multiplier is specified" and "…, as a fixed fallback" may give 2.02 as a value. A semicolon, like a full stop, ends the clause.
 * Closing punctuation counts only when no unit follows it: in "(the rate specified in Section 2.01 or 2.02)% per
 * annum" the unit applies to the group, 2.02 included.
 * "above" and "below" count only before punctuation, the end of the text or a connective: "2.02 above the baseline
 * factor" is an offset.
 * A connective before a word of comparison ({@link COMPARATIVE}) counts for nothing: "Section 2.01 or 2.02 or higher"
 * and "… and above" place the number on a scale.
 */
/**
 * After "and", "or" or "nor", a word that places the number before it on a scale ("or higher", "and above", "or more",
 * "or later", "or any greater multiplier", "or if lower"), an alternative ("or such other numerical value", "or
 * another", "or any amount"), so the number is a value, or punctuation, after which anything may follow ("or, if
 * lower, the applicable cap"), or a tag the scan does not read ("or {% literal %}such other value{% /literal %}"), whose
 * words are not seen. Linear: an optional condition word, determiner and word, fixed words.
 */
const COMPARATIVE = String.raw`(?![\p{Zs}\t]*[,;:(\u2013\u2014\uFFFC]|[\s\p{Zs}]+\uFFFC|[\s\p{Zs}]+(?:(?:if|whichever(?:[\s\p{Zs}]+is)?|when|where)[\s\p{Zs}]+)?(?:(?:a|an|any|such|some|the)[\s\p{Zs}]+)?(?:other|another|(?:[\p{L}\p{M}]+[\s\p{Zs}]+)?(?:values?|amounts?|numbers?|rates?|multipliers?|factors?|figures?|percentages?|sums?|prices?|ratios?)|higher|highest|lower|lowest|greater|greatest|less|lesser|least|more|most|fewer|fewest|above|below|over|under|beyond|up|upwards?|down|downwards?|larger|largest|smaller|smallest|bigger|later|earlier|newer|older|thereabouts|so|better|worse|plus|minus|exceeding|in[\s\p{Zs}]+excess)(?![\p{L}\p{M}\p{N}]))`;
const LIST_MEMBER_END_RE = new RegExp(String.raw`[\p{Zs}\t]*(?:;(?![\p{L}\p{M}\p{N}])|,(?=[\s\p{Zs}]+(?:\p{N}|(?:as[\s\p{Zs}]+(?:applicable|appropriate|relevant|the[\s\p{Zs}]+case|amended|modified|supplemented|restated|in[\s\p{Zs}]+effect|set|described|provided|defined|specified|referred|limited|qualified|adjusted|so)|except|subject|provided|notwithstanding|unless|(?:and|or|nor)(?![\p{L}\p{M}\p{N}])${COMPARATIVE})(?![\p{L}\p{M}\p{N}])))|\.(?![\p{L}\p{M}\p{N}])|(?::|[)\]](?![\p{Zs}\t]*(?:[%\u2030\u2031\u00B0\p{Sc}]|(?:percent(?:age)?|per|bps|basis|times|fold)(?![\p{L}\p{M}]))))(?![\p{L}\p{M}\p{N}]|[\s\p{Zs}]*\p{N})|$)|[\s\p{Zs}]+(?:applies|apply)(?=[\p{Zs}\t]*(?:[.,;:)\]]|$)|[\s\p{Zs}]+(?:only|equally|mutatis)(?![\p{L}\p{M}\p{N}]))|[\s\p{Zs}]+(?:above|below)(?=[\p{Zs}\t]*(?:[.,;:)\]]|$)|[\s\p{Zs}]+(?:and|or|nor)(?![\p{L}\p{M}\p{N}])${COMPARATIVE})|[\s\p{Zs}]+(?:(?:and|or|nor)(?![\p{L}\p{M}\p{N}])${COMPARATIVE}|of|except|unless|subject|provided|notwithstanding|hereof|herein|hereunder|hereto|that|which|provides|requires|states|sets|governs|controls)(?![\p{L}\p{M}\p{N}])`, 'uy');

/**
 * The words that may stand around a reference inside a parenthetical read into (#1824): qualifiers ("other than",
 * "subject to", "see", "as limited in", "to the extent", …), conjunctions and a few verbs ("apply", "shall"). Any
 * other word may give the reference another document ("under the credit facility", "of the Credit Agreement",
 * "therein"), so it stays text: the list is of what is known to be safe, and a wrong link is worse than text. A word
 * after "this" is this document's ("as defined in this Agreement").
 */
const QUALIFIER_WORDS = new Set(['other', 'than', 'subject', 'to', 'see', 'also', 'including', 'include', 'includes', 'excluding', 'exclude', 'excludes', 'except', 'for', 'as', 'limited', 'modified', 'qualified', 'set', 'forth', 'provided', 'described', 'defined', 'referred', 'in', 'by', 'under', 'pursuant', 'accordance', 'with', 'the', 'extent', 'that', 'if', 'unless', 'and', 'or', 'nor', 'but', 'not', 'without', 'limitation', 'notwithstanding', 'apply', 'applies', 'applied', 'shall', 'will', 'may', 'does', 'do', 'is', 'are', 'hereof', 'herein', 'hereunder', 'hereto', 'above', 'below']);
/**
 * A noun that names a document, not after "this" ("the Credit Agreement", "the CREDIT FACILITY", "the Master Services
 * Terms", "the Code"; "this Agreement" is this document). The links #1824 adds (a list after a singular word, the
 * references inside a parenthetical, a comma clause whose "of" names the parties) are made only in a text that holds
 * none: a document named anywhere in it may be theirs, before or after them ("Under the Credit Agreement, Section 2.01
 * or 2.02 shall apply"), and there the text is read as before. Nouns that are common words in lower case ("act",
 * "code", "plan", "terms", "documents", "instruments", "certificates") count only capitalised, and so do the names of
 * attachments, letters, schedules and notices ("Exhibit A", "the Side Letter", "Schedule 4", "the Disclosure Schedule",
 * "the Privacy Notice"; "Schedule 2.01", read as a reference to Section 2.01, counts too: a missed link is the safe
 * side). A word in capitals of two letters or more that is not a
 * Roman numeral, a reference word or a short function word counts too ("the MSA", "the CREDIT FACILITY").
 */
const DOCUMENT_NOUN_RE = /(?<![\p{L}\p{M}\p{N}_])(?<!(?<![\p{L}\p{M}\p{N}_])(?:[Tt]his|THIS)[\s\p{Zs}]+)(?:(?:[Aa]greements?|AGREEMENTS?|[Cc]ontracts?|CONTRACTS?|[Ii]ndentures?|INDENTURES?|[Ss]tatutes?|STATUTES?|[Rr]egulations?|REGULATIONS?|[Ll]eases?|LEASES?|[Aa]ddend(?:um|a)|ADDEND(?:UM|A)|[Aa]nnex(?:es)?|[Aa]ppendix|[Aa]ppendices|(?:[Pp]urchase|[Ww]ork|[Cc]hange)[\s\p{Zs}]+[Oo]rders?|[Oo]rder[\s\p{Zs}]+[Ff]orms?|[Ss]tatements?[\s\p{Zs}]+of[\s\p{Zs}]+[Ww]ork|[Ss]ide[\s\p{Zs}]+[Ll]etters?|[Cc]harters?|[Dd]eeds?|DEEDS?|CHARTERS?|[Bb]y-?[Ll]aws|BY-?LAWS|[Ff]acilit(?:y|ies)|FACILIT(?:Y|IES)|[Tt]reat(?:y|ies)|TREAT(?:Y|IES))|(?:Documents?|DOCUMENTS?|Instruments?|INSTRUMENTS?|Deeds?|DEEDS?|Polic(?:y|ies)|POLIC(?:Y|IES)|Certificates?|CERTIFICATES?|Amendments?|AMENDMENTS?|Conventions?|CONVENTIONS?|Guidelines?|GUIDELINES?|Protocols?|PROTOCOLS?|Acts?|ACTS?|Codes?|CODES?|Plans?|PLANS?|Notes|NOTES|Terms|TERMS|Conditions|CONDITIONS|Rules|RULES|Standards|STANDARDS|Specifications?|SPECIFICATIONS?|Exhibits?|Annex(?:es)?|Appendix|Appendices|Attachments?|Addend(?:um|a)|Riders?|Supplements?|Letters?|Memorand(?:um|a)|Rule|Title|Statements?|Orders?|Notices?|Schedules?|SCHEDULES?|Debentures?|Constitutions?|Articles[\s\p{Zs}]+of[\s\p{Zs}]+(?:\p{Lu}[\p{L}\p{M}]*|Association|Incorporation)|[Aa]rticles[\s\p{Zs}]+of[\s\p{Zs}]+(?:[Aa]ssociation|[Ii]ncorporation|[Oo]rganization)|[Cc]ertificates?[\s\p{Zs}]+of[\s\p{Zs}]+(?:[Ii]ncorporation|[Ff]ormation)|[Mm]emorand(?:um|a)[\s\p{Zs}]+(?:and[\s\p{Zs}]+articles[\s\p{Zs}]+)?of[\s\p{Zs}]+[Aa]ssociation|[Dd]eclarations?[\s\p{Zs}]+of[\s\p{Zs}]+[Tt]rust|(?:[Pp]romissory|[Cc]onvertible|[Ss]ecured|[Ss]ubordinated|[Ee]xchangeable)[\s\p{Zs}]+[Nn]otes?|[Dd]ebentures?|[Bb]onds?|[Mm]ortgages?|[Gg]uarant(?:y|ies|ees?)|[Ll]icen[cs]es?|(?:[Cc]ertificates?|[Pp]lans?|[Ss]tatements?|[Ll]etters?|[Bb]ills?|[Pp]owers?|[Mm]emorand(?:um|a)|[Dd]eclarations?|[Aa]rticles|CERTIFICATES?|ARTICLES)[\s\p{Zs}]+(?:of|OF)[\s\p{Zs}]+(?!(?:this|the|such|that|these|those|any|each|all|its|their|our|THIS|THE|This|The)(?![\p{L}\p{M}]))\p{L}{3,}|Treaties|Ordinances?|Guarant(?:ee|ees|y|ies)|Confirmations?|Bonds?|Mortgages?|Pledges?|Licen[cs]es?|Permits?|Ordinances?|Directives?|Decrees?|Judgments?|Awards?|Prospectus(?:es)?|Invoices?|Reports?|Forms?|Warrants?|Waivers?|Consents?|Resolutions?)|(?!(?:[IVXLC]+|SECTIONS?|ARTICLES?|SCHEDULES?|AND|OR|NOR|THE|OF|TO|IN|ON|AT|BY|FOR|AS|IS|ARE|BE|NO|NOT|ANY|ALL|EACH|THIS|THAT|SUCH|WITH|FROM|HEREOF|HEREIN|HERETO|HEREUNDER)(?![\p{L}\p{M}\p{N}]))\p{Lu}{2,})(?![\p{L}\p{M}\p{N}])/u;

/** A run of spaces and punctuation, or a word, in a parenthetical; anything else (a digit, a quote) ends the read. */
const QUALIFIER_TOKEN_RE = /[ \t\n\u00A0,;:()]+|([\p{L}\p{M}]+)/uy;

/** Whether `text` from `from` to `to` holds only {@link QUALIFIER_WORDS}, a word after "this", spaces and punctuation. */
function onlyQualifiers(text: string, from: number, to: number): boolean {
  let afterThis = false;
  QUALIFIER_TOKEN_RE.lastIndex = from;
  while (QUALIFIER_TOKEN_RE.lastIndex < to) {
    const token = QUALIFIER_TOKEN_RE.exec(text);
    if (!token || token.index + token[0].length > to && token[1] !== undefined) return false;
    if (token[1] === undefined) continue;
    const word = token[1].toLowerCase();
    if (!afterThis && word !== 'this' && !QUALIFIER_WORDS.has(word)) return false;
    afterThis = word === 'this';
  }
  return true;
}

/**
 * For each offset of `text`, how many parentheses are open before it (an unmatched ")" opens none; an unmatched "("
 * leaves the rest of the text inside, so a reference there is not read into: a wrong link is worse than text).
 */
function parenthesisDepths(text: string): Int32Array {
  const depths = new Int32Array(text.length + 1);
  for (let at = 0; at < text.length; at += 1) {
    const char = text.charCodeAt(at);
    depths[at + 1] = char === 0x28 ? depths[at]! + 1 : char === 0x29 ? Math.max(0, depths[at]! - 1) : depths[at]!;
  }
  return depths;
}


/**
 * A phrase that gives a provision's source, followed by a definite noun phrase (#1824): "under the third amendment",
 * "pursuant to the court order", "as set out in such instrument", "under Seller's standard terms"; "per" before possessive document terms, "subject to" before a
 * possessive only ("subject to Seller's standard terms", not "subject to the cap"). Not "under this Agreement" or
 * "under Section 2.01".
 * Read in a citation's own text or its colon-ended lead-in; a phrase that names none ("under the
 * cap") leaves the text as it was read before #1824, the safe side.
 */
const SOURCE_PHRASE_RE = new RegExp(
  String.raw`(?<![\p{L}\p{M}])per[\s\p{Zs}]+(?:(?:the|both|each|either)[\s\p{Zs}]+)?[\p{L}\p{M}]+['\u2019]s?[\s\p{Zs}]+(?:[\p{L}\p{M}-]+[\s\p{Zs}]+){0,3}(?:terms|conditions|polic(?:y|ies)|rules|instructions|guidelines|specifications)(?![\p{L}\p{M}])|(?<![\p{L}\p{M}])subject[\s\p{Zs}]+to[\s\p{Zs}]+(?:(?:both|all|each|either|any|the|such|its|their)[\s\p{Zs}]+)?[\p{L}\p{M}]+['\u2019]s?[\s\p{Zs}]+\p{L}|(?<![\p{L}\p{M}])(?:under|pursuant[\s\p{Zs}]+to|in[\s\p{Zs}]+accordance[\s\p{Zs}]+with|governed[\s\p{Zs}]+by|(?:defined|set[\s\p{Zs}]+(?:out|forth)|provided|specified|described|contained|referred[\s\p{Zs}]+to)[\s\p{Zs}]+in)[\s\p{Zs}]+(?:(?:the|such|that|any|each|its|their)[\s\p{Zs}]+(?!(?:sections?|articles?|schedules?|this)(?![\p{L}\p{M}]))|(?:(?:both|all|each|either|any|the|such|its|their)[\s\p{Zs}]+)?[\p{L}\p{M}]+['\u2019]s?[\s\p{Zs}]+)\p{L}`,
  'iu',
);

/**
 * Provisions of a definite noun phrase (#1824): "the following provisions of the master confirmation survive", "the
 * terms of such instrument", "the provisions of Seller's standard terms", "of both parties' standard terms"). Read in every block of a section, as a document noun is: the noun phrase most often names
 * the document whose numbers follow, in another block or the same one. Not "of this Agreement", "of Section 2.01" or
 * "of the Parties"; a phrase that names no document ("the terms of the cap") only leaves the section as it was read
 * before #1824, the safe side.
 */
const PROVISIONS_OF_RE = new RegExp(
  String.raw`(?<![\p{L}\p{M}])(?:provisions?|sections?|articles?|clauses?|paragraphs?|terms)[\s\p{Zs}]+of[\s\p{Zs}]+(?:(?:(?:both|all|each|either|any|the|such|its|their)[\s\p{Zs}]+)?[\p{L}\p{M}]+['\u2019]s?|the|such|that|any|each|its|their)[\s\p{Zs}]+(?!(?:sections?|articles?|schedules?|this|part(?:y|ies)|following|foregoing|preceding|same)(?![\p{L}\p{M}'\u2019]))\p{L}`,
  'iu',
);

/** The designation of an instrument that amends or adds to another ("Amendment No. 1", "Joinder", "Waiver"). */
const AMENDING_NOUN_RE = /(?<![\p{L}\p{M}])(?:[Aa]mendments?|AMENDMENTS?|[Ss]upplements?|SUPPLEMENTS?|[Jj]oinders?|JOINDERS?|[Ww]aivers?|WAIVERS?|[Cc]onsents?|CONSENTS?|[Mm]odifications?|MODIFICATIONS?|[Nn]ovations?|NOVATIONS?|[Aa]ddend(?:um|a)|ADDEND(?:UM|A)|[Rr]iders?|RIDERS?)(?![\p{L}\p{M}])/u;
/** A word after which a title names the document it is about, not itself: "Amendment to Credit Agreement". */
const TITLE_PREPOSITION_RE = /(?<![\p{L}\p{M}])(?:to|under|of|for|amending|supplementing|modifying)[\s\p{Zs}]+/giu;

/**
 * Whether a title gives the source of what follows (#1824): a source phrase ("Survival under the Credit Agreement"), a
 * provisions-of phrase, or a document noun after a preposition ("Amendment to Credit Agreement", "Joinder to the
 * Indenture", "Supplement to Certificate of Incorporation"), or an amending instrument's designation beside another
 * document's name ("Credit Agreement — Amendment No. 1"). A plain title ("Credit Agreement", "Agreement and Plan of
 * Merger") names this document.
 */
function titleGivesSource(text: string): boolean {
  if (SOURCE_PHRASE_RE.test(text) || PROVISIONS_OF_RE.test(text)) return true;
  // An amending instrument's designation beside another document's name ("Credit Agreement — Amendment No. 1",
  // "Credit Agreement (First Amendment)").
  // Require separate title parts. "Waiver Agreement" names a single document.
  const parts = text.split(/[,:()\u2013\u2014]| - /u);
  if (parts.some((part) => AMENDING_NOUN_RE.test(part)) &&
      parts.some((part) => !AMENDING_NOUN_RE.test(part) && DOCUMENT_NOUN_RE.test(part))) return true;
  // A contract for deed names one instrument.
  if (/^contract\s+for\s+deed$/iu.test(text.trim())) return false;
  TITLE_PREPOSITION_RE.lastIndex = 0;
  for (let match = TITLE_PREPOSITION_RE.exec(text); match; match = TITLE_PREPOSITION_RE.exec(text)) {
    if (DOCUMENT_NOUN_RE.test(text.slice(match.index + match[0].length))) return true;
  }
  return false;
}

/** A word, for {@link namesDocument}. */
const NAME_WORD_RE = /[\p{L}\p{M}][\p{L}\p{M}'\u2019-]*/gu;
/** Capitalised words that do not make a name: function words, reference words and Roman numerals. */
const NOT_NAME_WORD_RE = /^(?:The|THE|This|THIS|That|These|Those|Each|EACH|Any|ANY|All|ALL|Such|SUCH|A|An|AN|In|IN|Under|UNDER|If|IF|On|At|By|BY|For|FOR|Of|OF|To|TO|And|AND|Or|OR|Nor|With|From|As|AS|No|NO|Not|NOT|Upon|Unless|Except|Subject|Notwithstanding|Provided|Pursuant|Without|Within|Other|Than|See|Including|Excluding|Sections?|SECTIONS?|Articles?|ARTICLES?|[IVXLC]+)$/u;

/**
 * Whether a text names a document other than this one (#1824): a document noun ({@link DOCUMENT_NOUN_RE}), or a name of
 * two capitalised words or more in a row, function words, reference words and Roman numerals aside, not after "this"
 * ("the Credit Agreement", "the Master Confirmation", "the Side Letter"). Most such names are titles; a name that is not
 * one ("the Purchase Price") only leaves the text as it was read before #1824, the safe side. Only the text itself is
 * read this way: headings ("Further Assurances") and the rest of a section are read for document nouns alone.
 */
function namesDocument(text: string): boolean {
  if (DOCUMENT_NOUN_RE.test(text) || SOURCE_PHRASE_RE.test(text) || PROVISIONS_OF_RE.test(text)) return true;
  let run = 0;
  let previousEnd = -1;
  let afterThis = false;
  for (const match of text.matchAll(NAME_WORD_RE)) {
    const word = match[0];
    const joined = previousEnd >= 0 && /^[\s\p{Zs}]+$/u.test(text.slice(previousEnd, match.index));
    const name = /^\p{Lu}/u.test(word) && !NOT_NAME_WORD_RE.test(word);
    if (!name || !joined) run = 0;
    if (name) {
      if (run === 0) afterThis = /(?:^|[^\p{L}])(?:this|This|THIS)[\p{Zs}\t]+$/u.test(text.slice(Math.max(0, match.index - 6), match.index));
      run += 1;
      if (run >= 2 && !afterThis) return true;
    }
    previousEnd = match.index + word.length;
  }
  return false;
}

/** Block nodes, whose texts {@link inlinesLedByDocument} joins with a space; inline nodes join as written. */
const BLOCK_TYPES = new Set(['document', 'paragraph', 'heading', 'list', 'item', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'blockquote', 'tag', 'fence', 'hr']);

/**
 * The inline runs whose context names a document (#1824), so they are read as if they named it: every block of a
 * section, the blocks between one heading and the next, when a document noun ({@link DOCUMENT_NOUN_RE}) appears in any
 * of them, in its heading, or in a heading or section above it ("## ARTICLE IV — Survival", then "The provisions of
 * the Credit Agreement identified below survive termination.", then "### Section 4.01 Payment." and its citations).
 * The source may stand before the citation, after it or beside it in a table row, so the whole section is read as
 * before #1824. The title, the first first-level heading, names this document, and its own blocks (a preamble that
 * names other documents) do not carry into the sections under it; a later first-level heading ("# Credit Agreement",
 * over an appended summary) is read as any other. A footnote is read with the paragraph that refers to it as well as
 * with the section its text stands in, and a paragraph with the footnotes it refers to.
 */
function inlinesLedByDocument(document: MarkdocNode): Set<MarkdocNode> {
  const led = new Set<MarkdocNode>();
  const textOf = (node: MarkdocNode): string => {
    if (node.type === 'text') return String(node.attributes.content ?? '');
    if (node.type === 'softbreak' || node.type === 'hardbreak') return ' ';
    // A cross-reference can supply the literal label of the document being cited.
    if (node.type === 'tag' && node.tag === 'xref') return ` ${String(node.attributes.lead ?? node.attributes.label ?? '')} `;
    return node.children.map(textOf).join(BLOCK_TYPES.has(node.type) ? ' ' : '');
  };
  const inlinesOf = (node: MarkdocNode): MarkdocNode[] => (node.type === 'inline' ? [node] : node.children.flatMap(inlinesOf));
  const tagsIn = (node: MarkdocNode, name: string): MarkdocNode[] => [
    ...(node.type === 'tag' && node.tag === name ? [node] : []),
    ...node.children.flatMap((child) => tagsIn(child, name)),
  ];
  // A text cross-reference shows its target's text ("Under the {% xref to=\"credit\" show=\"text\" /%}, …"): a target
  // whose text names a document names it where it is shown.
  const all = (node: MarkdocNode): MarkdocNode[] => [node, ...node.children.flatMap(all)];
  // A target not found here (an id the heading numbers give) may name one too, so it counts.
  const targets = all(document).filter((node) => (node.type === 'heading' || node.type === 'item') && node.attributes.id !== undefined);
  const plainTargets = new Set(targets.filter((node) => !namesDocument(textOf(node))).map((node) => String(node.attributes.id)));
  const showsNamingText = (block: MarkdocNode): boolean => tagsIn(block, 'xref').some((xref) => xref.attributes.show === 'text' && !plainTargets.has(String(xref.attributes.to)));
  // The footnotes that name a document ("The section numbers in Section 3.01 refer to the Credit Agreement."): a block
  // that refers to one names it too, for its section as for itself.
  const namingNotes = new Set(tagsIn(document, 'footnote').filter((note) => namesDocument(textOf(note)) || showsNamingText(note)).map((note) => String(note.attributes.id)));
  const blockNamesDocument = (block: MarkdocNode): boolean => DOCUMENT_NOUN_RE.test(textOf(block)) || PROVISIONS_OF_RE.test(textOf(block)) || showsNamingText(block) || tagsIn(block, 'fnref').some((ref) => namingNotes.has(String(ref.attributes.id)));
  // Whether the heading of each level now open, or the blocks of its section, name a document; a heading closes every
  // deeper one. Index 0 is the text before any heading.
  const names: boolean[] = [false];
  let level = 0;
  let title = false;
  let titled = false;
  let titleNames = false;
  let section: MarkdocNode[] = [];
  const close = (): void => {
    if (names.some(Boolean)) for (const block of section) for (const inline of inlinesOf(block)) led.add(inline);
    // The title's section and the text before any heading keep what they name to themselves, unless the title gives
    // the source of what follows ("Survival under the Credit Agreement", "Amendment to Credit Agreement").
    if (level === 0 || (title && !titleNames)) names[level] = false;
    section = [];
  };
  let sourceLeadIn = false;
  for (const child of document.children) {
    if (child.type === 'heading') {
      sourceLeadIn = false;
      close();
      level = Number(child.attributes.level) || 1;
      title = level === 1 && !titled;
      if (title) titled = true;
      names.length = level + 1;
      titleNames = title && titleGivesSource(textOf(child));
      names[level] = titleNames || (!title && blockNamesDocument(child));
      // The heading's own text ("Survival under Section 2.01 or 2.02") is read with its section.
      if (!title) section.push(child);
      continue;
    }
    // A colon introduces the next block, including every item in a list. Keep
    // ambiguous phrases such as "under the cap" local to that context.
    if (sourceLeadIn) for (const inline of inlinesOf(child)) led.add(inline);
    const blockText = textOf(child);
    sourceLeadIn = blockText.trimEnd().endsWith(':') && SOURCE_PHRASE_RE.test(blockText);
    section.push(child);
    if (blockNamesDocument(child)) names[level] = true;
  }
  close();
  // An inline run read whole, the words a {% literal %} tag holds included ("Under {% literal %}the third
  // amendment{% /literal %}, …"): the scanned text sets those words aside.
  for (const inline of all(document)) if (inline.type === 'inline' && !led.has(inline) && namesDocument(textOf(inline))) led.add(inline);
  // Footnotes: read with the block that refers to them, and the block with the footnotes it refers to.
  const ledNotes = new Set<string>();
  for (const child of document.children) {
    const refs = tagsIn(child, 'fnref');
    if (refs.length === 0) continue;
    if (refs.some((ref) => namingNotes.has(String(ref.attributes.id)))) for (const inline of inlinesOf(child)) led.add(inline);
    if (inlinesOf(child).some((inline) => led.has(inline)) || namesDocument(textOf(child))) for (const ref of refs) ledNotes.add(String(ref.attributes.id));
  }
  // A one-line footnote is a tag inside a paragraph's inline run, which is the run read; a block one holds its own.
  for (const child of document.children) {
    if (tagsIn(child, 'footnote').some((note) => ledNotes.has(String(note.attributes.id)))) for (const inline of inlinesOf(child)) led.add(inline);
  }
  return led;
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
export function findAutoReferenceText(document: MarkdocNode, source: string, options: ReferenceScanOptions & { scanBareReferences?: boolean } = {}): AutoReferenceText[] {
  const found: AutoReferenceText[] = [];
  const index = indexScannedSource(source);
  const ledByDocument = inlinesLedByDocument(document);
  // Each scanned text and the references found in it, for the repeated-value check after the walk.
  const regions: Array<{ references: AutoReferenceText[]; text: string; spans?: Map<number, number> }> = [];
  walkScannedInlines(document, (inline, place) => {
    const foundBefore = found.length;
    // Repeated labels revisit the same numbers. Keep the union once per inline.
    const spans = new Map<number, number>();
    const recordSpan = (start: number, end: number): void => {
      if (end > (spans.get(start) ?? 0)) spans.set(start, end);
    };
    const scanned = assembleInline(inline, index, options);
    const { text } = scanned;
    // The parentheticals read into after a citation of this document outside any parentheses, ascending and disjoint,
    // and the first that may still hold a reference found later (#1824). A reference inside one is linked only when
    // the words between it and the parenthetical's start or the reference before it, and after it up to the next
    // reference or the parenthetical's end, are all qualifiers ({@link QUALIFIER_WORDS}); any other word may give it
    // another document ("(see Section 1.01 under the credit facility)"), and it stays text.
    const guards: Array<{ start: number; end: number }> = [];
    let guard = 0;
    let innerFrom = 0;
    let depths: Int32Array | undefined;
    // The references found inside each guard, and the guards one of whose references stays text: there every reference
    // stays text, since what kept one text may govern the others too ("(see Section 1.01 and also Section 2.01 of the
    // Credit Agreement)").
    const inside = new Map<object, AutoReferenceText[]>();
    const tainted = new Set<object>();
    const textNamesDocument = ledByDocument.has(inline) || namesDocument(text);
    WORD_RE.lastIndex = 0;
    for (let match = WORD_RE.exec(text); match; match = WORD_RE.exec(text)) {
      while (guard < guards.length && guards[guard]!.end <= match.index) {
        guard += 1;
        innerFrom = guards[guard]?.start ?? 0;
      }
      const within = guard < guards.length && guards[guard]!.start < match.index ? guards[guard]! : undefined;
      const word = match[1]!;
      const lower = word.toLowerCase();
      const plural = lower.endsWith('s');
      const kind: WordKind = lower.startsWith('section') ? 'section' : lower.startsWith('article') ? 'article' : 'schedule';
      const first = readNumber(text, match.index + match[0].length, kind);
      if (!first) continue;
      // The #1824 rules read a Section or Article citation; a Schedule may be an attachment with numbers of its own
      // ("described in schedule 2.01 or 2.02"), so a Schedule citation is read as before #1824.
      const baseReading = textNamesDocument || kind === 'schedule';
      // A list of numbers follows a plural word; after a singular word ("Section 2.01 or 2.02", #1824) its numbers of the
      // first number's form are linked too, and the list is read to find where the citation ends ("Section 2.01 and 2.02
      // of the Credit Agreement" stays text).
      // A number of the list that is not read as a reference ("409A") and a range ("1.02 – 1.03", "2.01 to 2.05") end the
      // numbers linked, the range's start among them, but the reference reads on past them, so "of" after the whole
      // citation still names its document. After a singular word, "to" and a bare count after a number of another form
      // is not a range ("Section 2.01 to 2 parties"), unless "of" another document follows the count, when it is read as
      // one: a wrong link is worse than text.
      const numbers = [first];
      // Every number the citation reads, linked or not, for the repeated-value check (#1824).
      recordSpan(match.index, first.end);
      let end = first.end;
      let last = first.number;
      let linkable = true;
      // Where this reference ends and the next is looked for: before a repeated label, which starts a reference of its
      // own.
      let ownEnd: number | undefined;
      // Where the first parenthetical read past starts. Unless the citation is another document's, the next reference is
      // looked for from there, so a reference inside it is found and linked by its own rules ("Article VIII (other than
      // Section 8.04)", #1824).
      let parentheticalStart: number | undefined;
      const parentheticals: Array<{ start: number; end: number }> = [];
      // After a singular word, how many numbers a conjunction joins: "Section 2.01, 2.02 is the rate" has none, so 2.02
      // may be a quantity and only Section 2.01 is linked; "Section 2.01(a)(i), 2.01(a)(ii) or 2.02(a)(i)" links all three.
      let coordinated = 1;
      // After a singular word, whether a plain comma joined a number: ", or" and ", and" join a list only after one (a
      // serial comma); in "Section 2.01, or 2.02 shall apply" the comma ends the citation and 2.02 starts a clause.
      let serial = false;
      for (;;) {
        // A parenthetical title is read past, so an "of" after it still names the citation's document.
        const parenthetical = sticky(PARENTHETICAL_RE, text, end);
        if (parenthetical !== undefined) {
          parentheticalStart ??= end;
          parentheticals.push({ start: end + parenthetical.indexOf('('), end: end + parenthetical.length });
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
            if (!namesOtherDocument(text, read ? read.end : at + member.length, !baseReading)) break;
          }
          if (linkable) numbers.pop();
          linkable = false;
        } else if (!next || (!plural && (joinsSingularList(first.number, next, text, separator) !== 'member' || (/,/u.test(separator) && /and|or/iu.test(separator) && !serial)))) {
          // A value with a unit takes the members before it with it ("Section 2.01 or 2.02 or 2.03 percent"), and so does
          // a number that cannot be read as one ("… or 3%", "… or 409A").
          // The evidence counts after the list has stopped too ("Section 2.01 or 2.02, 3, or 4 percent").
          if (!plural && label === undefined && (!next || joinsSingularList(first.number, next, text, separator) === 'value')) coordinated = 1;
          linkable = false;
        } else if (linkable) {
          if (/^,[\s\p{Zs}]+$/u.test(separator)) serial = true;
          numbers.push(next);
          if (/and|or|through/iu.test(separator)) coordinated = numbers.length;
        }
        end = read ? read.end : at + member.length;
        recordSpan(at, end);
        last = member;
      }
      const contextSkipped = options.scanBareReferences && !plural && baseReading && kind !== 'schedule' && coordinated > 1
        ? numbers.slice(1, coordinated)
        : undefined;
      if (!plural) numbers.splice(baseReading ? 1 : coordinated);
      let otherDocument = namesOtherDocument(text, end, !baseReading);
      if (within) {
        // An inner reference with a parenthetical of its own, or with any word but a qualifier around it, stays text.
        REFERENCE_WORD_RE.lastIndex = end;
        const nextWord = REFERENCE_WORD_RE.exec(text)?.index ?? text.length;
        const after = Math.min(nextWord, within.end);
        if (parentheticals.length > 0 || !onlyQualifiers(text, innerFrom, match.index) || !onlyQualifiers(text, end, after)) otherDocument = true;
        // A reference left as text stays in the words the next one is read with, so the context that kept it text
        // ("under the Credit Agreement, see Section 1.01 as limited in Section 2.01") keeps the next one text too.
        if (!otherDocument) innerFrom = end;
        else tainted.add(within);
      }
      // Only a citation outside any parentheses has its parentheticals read into: one inside a parenthetical may sit in
      // another document's context opened before it ("(under the Credit Agreement, see Article II (subject to Section
      // 1.01))"). Such parentheticals follow every guard already taken, so the guards stay ascending.
      if (!otherDocument && parentheticals.length > 0) depths ??= parenthesisDepths(text);
      const readsInto = !otherDocument && parentheticals.length > 0 && depths![match.index] === 0 && !baseReading;
      // Adjacent parentheticals form one guard: a word naming a document in one ("(see Section 1.01) (of the Credit
      // Agreement)") may be the context of a reference in another. A guard a citation in a repeated label already took
      // ("Article II (…) and Section 2.01 (…)") is not taken again.
      if (readsInto) {
        for (const parenthetical of parentheticals) {
          const last = guards[guards.length - 1];
          if (last && parenthetical.start < last.end) continue;
          if (last && /^[\s\p{Zs}]*$/u.test(text.slice(last.end, parenthetical.start)) && guards.length - 1 >= guard) last.end = parenthetical.end;
          else guards.push({ ...parenthetical });
        }
        if (guard < guards.length && guards[guard]!.start > match.index) innerFrom = guards[guard]!.start;
      }
      const line = lineOfOffset(scanned, match.index);
      const reference: AutoReferenceText = {
        scanned,
        ...(place ? { place } : {}),
        word,
        kind,
        plural,
        wordStart: match.index,
        separator: match[0].slice(-1),
        numbers,
        ...(contextSkipped ? { contextSkipped } : {}),
        end: ownEnd ?? end,
        otherDocument,
        ...(line === undefined ? {} : { line }),
      };
      found.push(reference);
      if (within) {
        const entries = inside.get(within);
        if (entries) entries.push(reference);
        else inside.set(within, [reference]);
      }
      // A citation of another document is passed whole: a reference in its parenthetical or after its repeated label
      // names that document too ("Section 2.01 (see Section 1.01) of the Credit Agreement"). Otherwise the scan resumes
      // before the first parenthetical or repeated label, so the references in them are found with their own "of".
      WORD_RE.lastIndex = otherDocument ? end : Math.min(ownEnd ?? end, readsInto ? parentheticalStart ?? end : end);
    }
    for (const guarded of tainted) for (const reference of inside.get(guarded) ?? []) reference.otherDocument = true;
    regions.push({ references: found.slice(foundBefore), text, spans });
  });
  // The texts the scan sets aside, which hold no reference it may link: a figure there is loose ("The fixed fallback
  // multiplier is {% literal %}2.02{% /literal %}.").
  for (const text of setAsideTexts(document)) regions.push({ references: [], text });
  keepRepeatedValuesText(regions);
  return found;
}

/** The text of every tag whose content the scan does not read ({% literal %}, {% fill %}, …), save a cross-reference's. */
function setAsideTexts(node: MarkdocNode): string[] {
  const textOf = (inner: MarkdocNode): string => (inner.type === 'text' ? String(inner.attributes.content ?? '') : inner.children.map(textOf).join(' '));
  if (node.type === 'tag' && node.tag !== 'xref' && OPAQUE_TAGS.has(node.tag ?? '')) return [textOf(node)];
  return node.children.flatMap(setAsideTexts);
}

/**
 * A number after a singular word's first (#1824) whose figure also stands outside every citation, in its text or
 * anywhere in the document ("Use the multiplier in Section 2.01 or 2.02, subject to the cap. If none is specified, use
 * 2.02."), may be a value there too, so the numbers after the first stay text.
 */
function keepRepeatedValuesText(regions: ReadonlyArray<{ references: AutoReferenceText[]; text: string; spans?: Map<number, number> }>): void {
  if (!regions.some(({ references }) => references.some((reference) => !reference.plural && (reference.numbers.length > 1 || reference.contextSkipped)))) return;
  // A figure of one dot is compared by value ("2.020" is 2.02).
  const figure = (number: string): string => {
    const bare = number.replace(/\(.*$/su, '');
    return /^\p{N}+\.\p{N}+$/u.test(bare) ? String(Number(bare)) : bare;
  };
  // In each text, the numbers its citations read, linked or not, merged in text order (not their parentheticals,
  // whose prose may state the value: "subject to Section 3.01 (which permits the fixed fallback of 2.02)"), and the
  // dotted figures standing outside them, anywhere in the document ("The fixed fallback multiplier is 2.02." in the
  // paragraph before): one pass over each text.
  const loose = new Set<string>();
  for (const { spans: byStart, text } of regions) {
    const spans = Array.from(byStart ?? []).sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const span of spans) {
      const last = merged.at(-1);
      if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
      else merged.push([...span]);
    }
    let at = 0;
    for (const match of text.matchAll(/(?<![\p{L}\p{N}.])\p{N}+(?:\.\p{N}+)+(?!\p{N}|\.\p{N})/gu)) {
      while (at < merged.length && merged[at]![1] <= match.index) at += 1;
      if (at < merged.length && merged[at]![0] <= match.index) continue;
      loose.add(figure(match[0]));
    }
  }
  for (const { references } of regions) {
    for (const reference of references) {
      if (reference.plural) continue;
      const continuation = reference.contextSkipped ?? reference.numbers.slice(1);
      if (continuation.some(({ number }) => loose.has(figure(number)))) {
        reference.numbers.splice(1);
        delete reference.contextSkipped;
      }
    }
  }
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

/** A tag alone on a source line or in a Markdown block container can become a block tag. */
function isWholeSourceLine(source: string, { start, end }: { start: number; end: number }, allowListMarkers = false): boolean {
  let prefixEnd = start;
  while (source[prefixEnd - 1] === ' ' || source[prefixEnd - 1] === '\t' || source[prefixEnd - 1] === '>') prefixEnd -= 1;
  if (prefixEnd !== 0 && source[prefixEnd - 1] !== '\n' && source[prefixEnd - 1] !== '\r') {
    if (!allowListMarkers || !/[*+.)-]/u.test(source[prefixEnd - 1]!)) return false;
    let lineStart = prefixEnd - 1;
    while (lineStart > 0 && source[lineStart - 1] !== '\n' && source[lineStart - 1] !== '\r') lineStart -= 1;
    if (!/^(?:[ \t>]|(?:[*+-]|[0-9]{1,9}[.)])[ \t])*$/u.test(source.slice(lineStart, start))) return false;
  }
  // Markdoc's block tag rule trims trailing whitespace, including non-ASCII spaces.
  while (end < source.length && source[end] !== '\n' && source[end] !== '\r') {
    if (source[end]!.trim() !== '') return false;
    end += 1;
  }
  return true;
}

function partialListWarnings(reference: AutoReferenceText, targets: readonly AutoTarget[]): BareCrossReference[] {
  const { scanned, place } = reference;
  return (reference.contextSkipped ?? []).flatMap((found) => {
    const resolution = resolve(found.number, reference.kind, targets);
    if (!resolution || 'ambiguous' in resolution || resolution.target.bare !== resolution.prefix) return [];
    // The suggestion replaces the entire typed number, including any suffix. A prefix-only edit could leave
    // the suffix as text, but replacing the whole number must preserve markup and note anchors.
    if (placeOfSpan(scanned, found.start, found.end, place)) return [];
    const span = sourceSpanOf(scanned, found.start, found.end);
    if (!span || isWholeSourceLine(scanned.index.source, span)) return [];
    const { target: { id }, prefix } = resolution;
    const line = lineOfOffset(scanned, found.start);
    const suffix = found.number.slice(prefix.length);
    const suggestion = xrefTag(id, suffix === '' ? ' number="bare"' : ` number="bare" suffix="${suffix}"`);
    return [{
      code: BARE_XREF_CODE,
      message: `"${found.number}" follows an auto-linked ${reference.word} number and stays plain text because the surrounding text may name another document. If it refers to the local heading, replace it with ${suggestion} to keep it current when headings are renumbered.`,
      ...(line === undefined ? {} : { line }),
      text: found.number,
      targets: [id],
      suggestion,
    }];
  });
}

/**
 * Turn the found references into source edits, against the numbered
 * targets the lowering computed (the numbers each REF field's cached result
 * shows), and word a warning for each reference left as text.
 */
export function planAutoCrossReferences(references: readonly AutoReferenceText[], targets: readonly AutoTarget[], styleAutoLabel = false): AutoCrossReferencePlan {
  const edits: AutoCrossReferenceEdit[] = [];
  const warnings: AutoCrossReferenceWarning[] = [];
  const partialLists = new Map<AutoCrossReferenceEdit, BareCrossReference[]>();
  // Where the last edit of the text region ends. The numbers are planned in the order their text starts, region by
  // region, so an edit that starts before it would overlap one already planned, and is not made. A reference inside a
  // parenthetical is found after the list around it ("Sections 2.01 (subject to Section 1.01) and 2.02", #1824), so
  // the numbers are sorted first.
  let region: AutoReferenceText['scanned'] | undefined;
  let regionEnd = -1;
  const typedReferences = new Map<AutoReferenceText, string>();
  for (const { reference, found, position } of numbersInTextOrder(references)) {
    const { scanned } = reference;
    if (scanned !== region) {
      region = scanned;
      regionEnd = -1;
    }
    ((): void => {
      const line = position === 0 ? reference.line : lineOfOffset(scanned, found.start);
      const warn = (code: AutoCrossReferenceWarning['code'], message: string, ids: string[] = []) => {
        // The typed reference is read only for a warning, once per reference: a long list's text is not copied per number.
        let typed = typedReferences.get(reference);
        if (typed === undefined) typedReferences.set(reference, typed = scanned.text.slice(reference.wordStart, reference.end).replace(/\u00A0/gu, ' '));
        const shown = reference.numbers.length === 1 ? `"${typed}"` : `"${found.number}" in "${typed}"`;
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
      // A list after a singular word ("Section 2.01 or 2.02", #1824) is linked as a plural's is.
      const listed = reference.plural || reference.numbers.length > 1;
      // [start, end) of the text the field replaces, and the attributes of the tag that replaces it, in order of preference.
      const fields: Array<{ start: number; attributes: string }> = [];
      if (first && !reference.plural && reference.kind !== 'schedule' && resolution.whole && scanned.text.slice(reference.wordStart, prefixEnd) === target.full) {
        fields.push({ start: reference.wordStart, attributes: '' });
      }
      if (first && listed && reference.kind !== 'schedule' && reference.separator === ' ' && target.bare === prefix) {
        fields.push({ start: reference.wordStart, attributes: ` number="bare" label="${reference.word}"` });
      }
      if (target.bare === prefix) fields.push({ start: found.start, attributes: ' number="bare"' });
      if (target.kind !== 'heading' && target.full === prefix) {
        // LibreOffice shows a plain list's "2(b)" as "2.(b)", so the PDF would read other words than the source.
        if (target.kind === 'list' && prefix.includes('(')) {
          warn(AUTO_XREF_UNLINKED_CODE, `it is the number of {% #${target.id} %}, a numbered list item whose full number LibreOffice shows with a period ("2.(b)"), so the PDF would read other text; use {% xref to="${target.id}" /%} to link it anyway.`, [target.id]);
          return;
        }
        fields.push({ start: found.start, attributes: '' });
      }
      // A clause suffix with no target of its own ("(a)" of "Section 2.01(a)") is the tag's suffix, written after the
      // field in its cross-reference style so the reference reads as one (#1824); where it cannot be, it stays text after
      // the field. A tag that would be the whole text ("Section 2.01(a)" alone in a paragraph) would stand on its own line,
      // where Markdoc reads it as a block tag, so there the suffix stays text after the field and keeps it inline.
      const suffix = found.number.slice(prefix.length);
      const whole = (start: number) => /^[\s\p{Zs}]*$/u.test(scanned.text.slice(0, start)) && /^[\s\p{Zs}]*$/u.test(scanned.text.slice(found.end));
      const forms = fields.flatMap(({ start, attributes }) => [
        ...(suffix === '' || whole(start) ? [] : [{ start, end: found.end, attributes: `${attributes} suffix="${suffix}"` }]),
        { start, end: prefixEnd, attributes },
      ]);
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
        // Keep the selected field's number form. Extend only a contiguous edit so that any
        // surrounding markup still applies to the same text.
        const label = styleAutoLabel && first && form.start === found.start
          ? sourceSpanOf(scanned, reference.wordStart, form.end)
          : undefined;
        const includeLabel = label !== undefined && label.start >= regionEnd;
        const start = includeLabel ? reference.wordStart : form.start;
        const trailing = styleAutoLabel && form.end < found.end
          ? sourceSpanOf(scanned, start, found.end)
          : undefined;
        const expandedSpan = trailing ?? (includeLabel ? label : span);
        // A sole tag needs a second inline tag to keep it in the paragraph. Note anchors forbid
        // literal tags, so keep the original field edit when an expansion would need one there.
        const needsInline = (includeLabel || trailing !== undefined)
          && isWholeSourceLine(scanned.index.source, expandedSpan, true);
        const expand = !needsInline || !scanned.anchors.some(([from, to]) => from <= start && start < to);
        const styledSpan = expand ? expandedSpan : span;
        const lead = expand && includeLabel ? ` lead="${reference.word}${reference.separator}"` : '';
        const trail = expand && trailing ? ` suffix="${suffix}"` : '';
        const inline = expand && needsInline ? '{% literal %}{% /literal %}' : '';
        const edit = {
          ...styledSpan,
          replacement: inline + xrefTag(target.id, form.attributes + lead + trail),
          ...(line === undefined ? {} : { line }),
          text: scanned.text.slice(expand ? start : form.start, expand && trailing ? found.end : form.end),
          target: target.id,
        };
        edits.push(edit);
        if (first && reference.contextSkipped) {
          const partial = partialListWarnings(reference, targets);
          if (partial.length > 0) partialLists.set(edit, partial);
        }
        regionEnd = styledSpan.end;
        return;
      }
      warn(AUTO_XREF_UNLINKED_CODE, `it is the number of {% #${target.id} %}, but formatting, a line break, a character escape or an HTML entity splits it in the source, so create cannot put a field in its place; use {% xref to="${target.id}" /%}.`, [target.id]);
    })();
  }
  return { edits, warnings, partialLists };
}

/**
 * Each number of the references to this document, region by region in the order the regions were found, and within a
 * region in the order its text starts (a first number's text starts with its word). Linear in the numbers, with one
 * sort per region.
 */
function numbersInTextOrder(references: readonly AutoReferenceText[]): Array<{ reference: AutoReferenceText; found: FoundNumber; position: number }> {
  const regions = new Map<ScannedInline, Array<{ reference: AutoReferenceText; found: FoundNumber; position: number; at: number }>>();
  for (const reference of references) {
    if (reference.otherDocument) continue;
    let numbers = regions.get(reference.scanned);
    if (!numbers) regions.set(reference.scanned, numbers = []);
    reference.numbers.forEach((found, position) => numbers!.push({ reference, found, position, at: position === 0 ? reference.wordStart : found.start }));
  }
  return [...regions.values()].flatMap((numbers) => numbers.sort((a, b) => a.at - b.at));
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

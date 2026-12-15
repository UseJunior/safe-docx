import type { Node as MarkdocNode } from '@markdoc/markdoc';
import { BookmarkNameError, bookmarkNamesForSlugs } from '@usejunior/docx-core';
import { DocxMarkdocError } from '../errors.js';
import { isIgnorableTagName } from './ignorable-tags.js';
import { CreationErrorCollector, independently, makeCreationError, withCollector } from './creation-errors.js';
import { HEADING_NUMBER_SCHEMES, RUN_IN_LEVELS, type HeadingNumberScheme, type RunInLevel } from './list-numbering.js';
import {
  PARAGRAPH_LAYOUT_ALIGNMENTS,
  PARAGRAPH_LAYOUT_FIRST_LINE_INDENTS,
  PARAGRAPH_LAYOUT_HANGING_INDENTS,
  PARAGRAPH_LAYOUT_INDENT_RANGE,
  PARAGRAPH_LAYOUT_LEFT_INDENTS,
  PARAGRAPH_LAYOUT_TAB_ALIGNMENTS,
  PARAGRAPH_LAYOUT_TAB_LEADERS,
  indentTextWidthProblem,
  parseParagraphLayoutTabs,
  type ParagraphLayoutAlignment,
} from './layout-vocabulary.js';
import { DEFAULT_CREATION_PROFILE, HEADING_FORMAT_LEVELS, textWidthTwips, type CreationParagraphStyle, type HeadingFormatLevel } from './profile.js';

/**
 * The closed creation grammar, checked before any rendering so every
 * unsupported construct fails with a stable code and a source line instead of
 * being flattened by the lenient engine.
 */

/**
 * Running header and footer keys, the same in the frontmatter (which sets the
 * first section's) and on `{% section %}` (which sets the next section's).
 * See {@link checkRunningTextKeys} for what each needs.
 */
export const RUNNING_TEXT_KEYS = [
  'header',
  'header-align',
  'header-first',
  'footer',
  'footer-align',
  'footer-italic',
  'footer-layout',
  'footer-first',
  'page-numbers',
  'page-number-align',
  'page-number-format',
] as const;

/** Every frontmatter key the creation grammar admits, in the order diagnostics list them. */
export const CREATION_FRONTMATTER_KEYS: ReadonlySet<string> = new Set(['title', 'author', 'subject', 'description', 'keywords', 'category', 'date', 'modified', 'last-modified-by', 'application', ...RUNNING_TEXT_KEYS, 'fill-ins', 'heading-numbers', 'notes', 'auto-xref']);

/**
 * A frontmatter line in the reserved metadata namespace: a key that starts
 * `x-` (either case) followed by an ASCII letter or digit, then ASCII letters,
 * digits, `-` or `_` (`x-version: 3`, `x-description: …`). Such a line is the
 * author's own bookkeeping: any one-line value is accepted, and it is never
 * rendered, validated as a key or carried into the parsed frontmatter, so a
 * source builds the same bytes with or without it. Like every line of the
 * source, it is still subject to the source-wide character check
 * ({@link checkCreationSourceCharacters}), which runs before parsing. The
 * prefix keeps typo protection for the real keys: `titel:` is still an error,
 * because it does not start `x-`.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1707
 */
export const CREATION_METADATA_KEY_RE = /^[xX]-[A-Za-z0-9][A-Za-z0-9_-]*:/u;

/**
 * An ignorable `x-` tag (#1800) reaches validation only when `removeIgnorableTags` removed none: it could not match
 * the source's tags to their text, or removing them would change how the rest of the source reads.
 */
function ignorableTagUnread(tag: string): string {
  return `'{% ${tag} %}' is an ignorable tag, but create could not remove the source's ignorable tags without changing how the rest of it reads (a tag in a code fence, or one whose removal turns text into frontmatter or a link definition), so none was removed; move that tag beside text or onto a line between blank lines.`;
}

/** `header-align`, `footer-align` and `page-number-align` values. */
export const RUNNING_TEXT_ALIGNMENTS = ['left', 'center', 'right'] as const;
export type RunningTextAlignment = (typeof RUNNING_TEXT_ALIGNMENTS)[number];
/**
 * `page-number-format` values: `plain` shows "1", `dashed` "- 1 -", and
 * `page-of-total` "Page 1 of 3" (a PAGE and a NUMPAGES field).
 * `lower-roman` and `upper-roman` show the page number alone as "i" or "I":
 * the section's `w:pgNumType w:fmt`, which every section showing that
 * footer carries, inherited footers included (#1426).
 */
export const PAGE_NUMBER_FORMATS = ['plain', 'dashed', 'page-of-total', 'lower-roman', 'upper-roman'] as const;
export type PageNumberFormat = (typeof PAGE_NUMBER_FORMATS)[number];
/**
 * `footer-layout` values: `stacked` puts the footer text and the page number
 * in paragraphs of their own; `one-line` puts them on one line, the text at
 * the left margin and the number at the right, after a right tab stop.
 */
export const FOOTER_LAYOUTS = ['stacked', 'one-line'] as const;
export type FooterLayout = (typeof FOOTER_LAYOUTS)[number];
/**
 * `header-first` and `footer-first` take the first page's own text, or this
 * word for an empty header or footer on the first page.
 */
export const FIRST_PAGE_NONE = 'none';
/**
 * `fill-ins` values: `markup` (the default) makes only `{% fill %}…{% /fill %}`
 * a fill-in; `brackets` makes every `[…]` one (the v0.24 behaviour).
 */
export const FILL_IN_MODES = ['markup', 'brackets'] as const;
export type FillInMode = (typeof FILL_IN_MODES)[number];
/**
 * `notes` values: what notes to draft (`{% ntd %}` anchors and their
 * `{% rationale %}` blocks) become. `comments` (the default) makes each
 * selected note a Word comment over its anchor, `footnotes` makes each
 * external-facing note a footnote at the end of its anchor, and `none` drops
 * them all. Internal notes never reach the DOCX unless create is run with
 * `--dangerously-include-internal-comments` in comments mode.
 */
export const NOTES_MODES = ['comments', 'footnotes', 'none'] as const;
export type NotesMode = (typeof NOTES_MODES)[number];

export {
  PARAGRAPH_LAYOUT_ALIGNMENTS,
  PARAGRAPH_LAYOUT_FIRST_LINE_INDENTS,
  PARAGRAPH_LAYOUT_HANGING_INDENTS,
  PARAGRAPH_LAYOUT_INDENT_RANGE,
  PARAGRAPH_LAYOUT_INDENTS,
  PARAGRAPH_LAYOUT_LEFT_INDENTS,
  PARAGRAPH_LAYOUT_TAB_ALIGNMENTS,
  PARAGRAPH_LAYOUT_TAB_LEADERS,
  PARAGRAPH_LAYOUT_TAB_POSITIONS,
  formatParagraphLayoutTabs,
  parseParagraphLayoutTabs,
  type ParagraphLayoutAlignment,
  type ParagraphLayoutTabStop,
} from './layout-vocabulary.js';

/**
 * One attribute of a creation tag, with everything the grammar knows about it
 * in one place: the shared checks read its aliases and its hint from here
 * (#1640). The main authors of creation Markdoc are models that already know
 * WordprocessingML, so an attribute names the OOXML spelling a model is likely
 * to bring, and its error says what the value means and in which unit.
 */
export type CreationAttributeSpec = {
  /** The canonical name: the only spelling `pull` and `--help` write. */
  readonly name: string;
  /**
   * Its closed list of values, `'true-only'` for a flag written only as
   * `name=true`, `'profile-style'` for the name of a style the style
   * profile defines (`style`), which only the profile closes, or
   * `'tab-stops'` for a list of tab stops (`tabs`, see
   * {@link parseParagraphLayoutTabs}).
   */
  readonly values: readonly string[] | 'true-only' | 'profile-style' | 'tab-stops';
  /**
   * The closed list in words, for an error to name in place of every value
   * (`0.25 to 6.5 in steps of 0.25` for an indent), when the list is too
   * long to read.
   */
  readonly valuesInWords?: string;
  /**
   * OOXML local names (without the `w:` prefix, which Markdoc's tag grammar
   * cannot hold) accepted as a second spelling and renamed to `name` before
   * validation and lowering. Only where the value means exactly what the OOXML
   * element means: a boolean such as `keepNext`, never an indent (inches here,
   * twips in OOXML) or `align` (`justify` here, `both` in `w:jc`).
   */
  readonly aliases?: readonly string[];
  /**
   * OOXML names that are not accepted, because their values mean something
   * else, but that an error maps to this attribute (`left` for `indent-left`).
   */
  readonly ooxmlNames?: readonly string[];
  /** What the value means and its unit, repeated in every error about the attribute. */
  readonly hint: string;
  /**
   * For a value outside the list, what it would be in this attribute's terms
   * when read the OOXML way (`720` twips is `indent-left="0.5"`; `w:jc` `both` is
   * `align="justify"`), or undefined.
   */
  readonly ooxmlValue?: (value: string) => string | undefined;
};

/** A twips value as one of an inch list's words (`720` is `"0.5"`), for a model that wrote OOXML's unit. */
function inchesFromTwips(name: string, values: readonly string[]): (value: string) => string | undefined {
  return (value) => {
    if (!/^\d+$/u.test(value)) return undefined;
    const inches = String(Number(value) / 1440);
    return values.includes(inches) ? `${value} twips is ${name}="${inches}"` : undefined;
  };
}

/** `w:jc` values that have an `align` word under another name. */
const ALIGN_FROM_JC: Readonly<Record<string, ParagraphLayoutAlignment>> = { both: 'justify', start: 'left', end: 'right' };

/**
 * The attributes of `{% paragraph-layout %}`, in the order diagnostics and
 * `--help` list them: `align` and the indents take a value from their closed
 * lists above; `keep-with-next` and `keep-lines` are pagination flags, each
 * written only as `true`. `keep-with-next` keeps the paragraph on the page of
 * the one after it (`w:keepNext`), and `keep-lines` keeps all its lines on one
 * page (`w:keepLines`). The flags take their OOXML names as aliases, since
 * both are booleans; the indents and `align` get hints instead.
 */
export const PARAGRAPH_LAYOUT_ATTRIBUTE_SPECS: readonly CreationAttributeSpec[] = [
  {
    name: 'align',
    values: PARAGRAPH_LAYOUT_ALIGNMENTS,
    ooxmlNames: ['jc'],
    hint: 'align is the paragraph\'s own alignment (w:jc), in its own words, not w:jc\'s values ("justify", not "both")',
    ooxmlValue: (value) => (ALIGN_FROM_JC[value] ? `w:jc="${value}" is align="${ALIGN_FROM_JC[value]}"` : undefined),
  },
  {
    name: 'indent-left',
    values: PARAGRAPH_LAYOUT_LEFT_INDENTS,
    ooxmlNames: ['left', 'start'],
    valuesInWords: PARAGRAPH_LAYOUT_INDENT_RANGE,
    hint: `indent-left is in inches from the left margin, one of ${PARAGRAPH_LAYOUT_INDENT_RANGE}; not twips like w:ind/@w:left`,
    ooxmlValue: inchesFromTwips('indent-left', PARAGRAPH_LAYOUT_LEFT_INDENTS),
  },
  {
    name: 'indent-first',
    values: PARAGRAPH_LAYOUT_FIRST_LINE_INDENTS,
    ooxmlNames: ['firstLine'],
    valuesInWords: PARAGRAPH_LAYOUT_INDENT_RANGE,
    hint: `indent-first is in inches the first line starts right of the others, one of ${PARAGRAPH_LAYOUT_INDENT_RANGE}, not with indent-hanging; not twips like w:ind/@w:firstLine`,
    ooxmlValue: inchesFromTwips('indent-first', PARAGRAPH_LAYOUT_FIRST_LINE_INDENTS),
  },
  {
    name: 'indent-hanging',
    values: PARAGRAPH_LAYOUT_HANGING_INDENTS,
    ooxmlNames: ['hanging'],
    valuesInWords: PARAGRAPH_LAYOUT_INDENT_RANGE,
    hint: `indent-hanging is in inches the first line starts left of the others, one of ${PARAGRAPH_LAYOUT_INDENT_RANGE}, at most indent-left; not twips like w:ind/@w:hanging`,
    ooxmlValue: inchesFromTwips('indent-hanging', PARAGRAPH_LAYOUT_HANGING_INDENTS),
  },
  {
    name: 'tabs',
    values: 'tab-stops',
    ooxmlNames: ['tab', 'tabStops'],
    hint: `tabs is the paragraph's tab stops (w:tabs), separated by commas, each a position in inches from the left margin (0.25 to 7.5 in steps of 0.25, left to right; not twips like w:tab/@w:pos), an alignment (${PARAGRAPH_LAYOUT_TAB_ALIGNMENTS.join(', ')}) and an optional leader (${PARAGRAPH_LAYOUT_TAB_LEADERS.join(', ')}), such as tabs="3 center, 6.5 right dot"; a TAB character in the text moves to the next stop`,
  },
  {
    name: 'keep-with-next',
    values: 'true-only',
    aliases: ['keepNext'],
    hint: 'keep-with-next (or keepNext) is a flag written keep-with-next=true, unquoted, and left out rather than set to false; it keeps the paragraph on the page of the next one (w:keepNext)',
  },
  {
    name: 'keep-lines',
    values: 'true-only',
    aliases: ['keepLines'],
    hint: 'keep-lines (or keepLines) is a flag written keep-lines=true, unquoted, and left out rather than set to false; it keeps all the paragraph\'s lines on one page (w:keepLines)',
  },
  {
    name: 'style',
    values: 'profile-style',
    ooxmlNames: ['pStyle'],
    hint: 'style is the name of a paragraph style the style profile defines under paragraphStyles, such as style="Definition" (w:pStyle); the other attributes override it',
  },
];

/**
 * Creation tags whose attributes are described one by one, with the code a
 * malformed one fails with. The shared checks accept each alias, rename it to
 * its canonical name, and give near misses and out-of-list values the
 * attribute's hint.
 */
export const CREATION_ATTRIBUTE_SPECS: Readonly<Record<string, { readonly invalidCode: string; readonly attributes: readonly CreationAttributeSpec[] }>> = {
  'paragraph-layout': { invalidCode: 'INVALID_PARAGRAPH_LAYOUT', attributes: PARAGRAPH_LAYOUT_ATTRIBUTE_SPECS },
};

/** A `{% paragraph-layout %}` attribute value as written: a number (`indent-left=0.5`) reads as its decimal text. */
export function paragraphLayoutValue(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return typeof value === 'string' ? value : undefined;
}

/** Block tags and the attributes each admits, by canonical name. */
export const CREATION_BLOCK_TAGS: Record<string, ReadonlySet<string>> = {
  center: new Set(),
  legend: new Set(),
  'signature-block': new Set(['party']),
  'paragraph-layout': new Set(PARAGRAPH_LAYOUT_ATTRIBUTE_SPECS.map((spec) => spec.name)),
  signer: new Set(['name', 'date']),
  'page-break': new Set(),
  section: new Set([...RUNNING_TEXT_KEYS, 'page-number-start']),
  table: new Set(['widths', 'borders']),
  footnote: new Set(['id']),
  'run-in-paragraph': new Set(['level', 'heading', 'id']),
  toc: new Set(['page-numbers']),
};
/**
 * The values of `{% table borders=… %}`, the default first: `all` draws every
 * edge and the rules between rows and columns, `outer` only the four edges,
 * and `none` no line, for a layout table such as side-by-side signature blocks.
 */
export const TABLE_BORDERS = ['all', 'outer', 'none'] as const;
export type TableBordersValue = (typeof TABLE_BORDERS)[number];
/** The largest `{% section page-number-start=… %}`: where a section's page numbers restart. */
export const PAGE_NUMBER_START_MAX = 9999;
/** The levels a `{% tc level=… %}` entry, and so a table of contents, may take. */
export const TOC_ENTRY_LEVELS = [1, 2, 3] as const;
/** The table-of-contents level each run-in paragraph level lists at; clauses are not listed. */
export const RUN_IN_TOC_LEVEL: Readonly<Partial<Record<RunInLevel, number>>> = { article: 1, section: 2 };
/** Text a TC field instruction cannot carry: a double quote, a backslash or a control character. */
export const TOC_ENTRY_UNSUPPORTED_TEXT = /["\\\u0000-\u001f]/u;
/**
 * Inline tags and the attributes each admits. `literal` makes its content
 * literal text and `fill` marks a fill-in (both checked below); `u` underlines
 * its content and `smallcaps` sets it in small capitals, `b` and `i` (#1801)
 * set it bold and italic whatever the profile's `emphasisFormats` make of
 * `**` and `*`, and all four, like `**` and `*`, keep the context they sit in; `fnref`
 * places the reference mark of the `{% footnote %}` block with the same id;
 * `xref` places a cross-reference to the heading or list item whose `{% #id %}`
 * it names (`to`). It shows the target's number (`show="number"`, the
 * default): its full number (`number="full"`, the default), its own level's
 * number (`number="paragraph"`), its number relative to where the xref sits
 * (`number="relative"`) or, for an Article, a Section or a clause under a Section, its full number without
 * the word of its label (`number="bare"`: "1.01" for "Section 1.01", "1.01(b)" for "Section 1.01(b)"), the first two optionally preceded by the word
 * "Section " (`format="section"`). Or it shows the target's text (`show="text"`), which
 * takes neither `number` nor `format`. `style="none"` keeps the style
 * profile's cross-reference character style off a number reference. `label`
 * (only with `number="bare"`) writes its literal text and one space just before
 * the field, in the field's character style, so `label="Sections"` reads
 * "Sections 1.01" styled as one reference; see {@link crossReferenceLead}. `suffix` writes clause parts
 * just after the field the same way, so `suffix="(a)"` after Section 2.01 reads "Section 2.01(a)" styled as one
 * reference (#1824); see {@link crossReferenceTrail}. A new inline tag needs an entry here, a branch in `visit()` below, a renderer
 * (an engine branch or a creation theme plugin) and, when it changes the text,
 * a case in the round-trip oracle.
 */
export const CREATION_INLINE_TAGS: Record<string, ReadonlySet<string>> = {
  literal: new Set(),
  fill: new Set(),
  u: new Set(),
  smallcaps: new Set(),
  b: new Set(),
  i: new Set(),
  'esign-anchor': new Set(),
  fnref: new Set(['id']),
  xref: new Set(['to', 'show', 'number', 'format', 'style', 'label', 'suffix', 'lead']),
  tc: new Set(['level']),
  ntd: new Set(['id']),
};
/**
 * `{% xref show="…" %}` values: the target's number (a REF field with a number
 * switch) or its text (a REF field without one). A new form needs an entry
 * here and its own REF instruction shape, so an import can tell the forms
 * apart from the instruction alone.
 */
export const XREF_SHOWS: ReadonlySet<string> = new Set(['number', 'text']);
/**
 * `{% xref number="…" %}` values: the full number ("2(b)"), the target
 * level's own ("(b)"), the number relative to where the xref sits (Word's
 * `\r`: "(b)" from inside "2(a)", "2(b)" from inside "3(a)"), or the full
 * number without the words of its label (Word's `\w \t`: "1.01" for
 * "Section 1.01", "II" for "ARTICLE II"), for "Sections 1.01 and 1.02".
 */
export const XREF_NUMBERS: ReadonlySet<string> = new Set(['full', 'paragraph', 'relative', 'bare']);
/** `{% xref format="…" %}` values: "section" puts the word "Section " before the number. */
export const XREF_FORMATS: ReadonlySet<string> = new Set(['section']);
/**
 * `{% xref style="…" %}` values: "none" keeps the style profile's
 * cross-reference character style off this reference.
 */
export const XREF_STYLES: ReadonlySet<string> = new Set(['none']);
/**
 * Characters an `{% xref label="…" /%}` may not hold: control characters
 * (tab and line breaks included, and the stand-ins the round-trip oracle
 * uses inside its walker text), the Unicode line and paragraph separators,
 * lone surrogates and the noncharacters U+FFFE and U+FFFF, none of which is
 * text a run can show.
 */
const XREF_LABEL_UNSHOWABLE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;

/**
 * The text a number `{% xref /%}` writes just before its field, in the
 * field's character style, so updating the field never removes it: "Section "
 * for `format="section"`, its `label` and one space ("Sections 1.01",
 * #1780), or its `lead` with the typed space. Empty for a text reference and
 * for one without a prefix. Every walker
 * that rebuilds what a reference shows (the lowering's theme, the round-trip
 * oracle, the notes check, pull's source map) reads it from here.
 */
export function crossReferenceLead(attributes: Readonly<Record<string, unknown>>): string {
  if (attributes.show === 'text') return '';
  if (attributes.format === 'section') return 'Section ';
  if (typeof attributes.lead === 'string') return attributes.lead;
  return typeof attributes.label === 'string' && attributes.label !== '' ? `${attributes.label} ` : '';
}
/**
 * The text a number `{% xref /%}` writes just after its field, in the field's character style: its `suffix`, clause
 * parts such as "(a)(i)" that have no target of their own (#1824), so "Section 2.01(a)" reads as one reference. Empty
 * for a text reference and for one without a suffix. Read, as {@link crossReferenceLead} is, by every walker that
 * rebuilds what a reference shows.
 */
export function crossReferenceTrail(attributes: Readonly<Record<string, unknown>>): string {
  if (attributes.show === 'text') return '';
  return typeof attributes.suffix === 'string' ? attributes.suffix : '';
}
/** An `{% xref suffix="…" /%}`: one or more clause parts, each a letter or number run in parentheses. Linear. */
const XREF_SUFFIX_RE = /^(?:\([A-Za-z0-9]+\))+$/u;
/** A target id: lowercase kebab-case starting with a letter, such as `purchase-price-adjustment`. */
const TARGET_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** Tags that structure the document and may appear only at the top level. */
const TOP_LEVEL_ONLY = new Set(['page-break', 'section', 'footnote', 'run-in-paragraph', 'toc']);

const LEGACY_HINTS: Array<[RegExp, string]> = [
  [/^<center\b/i, '{% center %}…{% /center %}'],
  [/^<legend\b/i, '{% legend %}…{% /legend %}'],
  [/^<signer\b/i, '{% signer name="…" date="…" /%}'],
  [/^<!--\s*pagebreak\s*-->$/i, '{% page-break /%}'],
  [/^<!--\s*page-numbers\s*-->$/i, 'frontmatter `page-numbers: true` or {% section page-numbers=true /%}'],
  [/^<!--\s*section\b[\s\S]*-->$/i, '{% section footer="…" /%}'],
  [/^<!--[\s\S]*-->$/, 'a Markdoc tag (HTML comments are not markup here)'],
];

export type CreationFrontmatter = {
  title?: string;
  /** Written as the document's `dc:creator`. */
  author?: string;
  subject?: string;
  description?: string;
  keywords?: string;
  category?: string;
  /** Written as `dcterms:created`, and as `dcterms:modified` unless `modified` is set. Absent, both are 2006-01-01T00:00:00Z (`CREATION_EPOCH_ISO`). */
  date?: string;
  /** Written as `dcterms:modified` in place of `date`; never earlier than `date`. */
  modified?: string;
  /** Written as `cp:lastModifiedBy`. */
  lastModifiedBy?: string;
  /** docProps/app.xml `Application`: absent, `safe-docx`; null (frontmatter `application: none`) leaves it out. */
  application?: string | null;
  /** The first section's running header text. */
  header?: string;
  headerAlign?: RunningTextAlignment;
  /** The first page's header text, or `none` for no header on the first page. */
  headerFirst?: string;
  footer?: string;
  /** The first page's footer text in place of `footer`, or `none` for an empty footer on the first page. */
  footerFirst?: string;
  footerAlign?: RunningTextAlignment;
  /** Whether footer text is italic (the default) or upright. */
  footerItalic?: boolean;
  footerLayout?: FooterLayout;
  pageNumbers?: boolean;
  pageNumberAlign?: RunningTextAlignment;
  pageNumberFormat?: PageNumberFormat;
  /**
   * How fill-ins are written. 'markup' (default): only {% fill %}…{% /fill %}
   * is a fill-in and bare brackets are literal text. 'brackets': the v0.24
   * behaviour, where every […] is a highlighted fill-in.
   */
  fillIns?: 'markup' | 'brackets';
  /**
   * How `##` and `###` headings are numbered. 'legal': `##` is "ARTICLE I",
   * `###` is "Section 1.01", and ordered lists under them are `(a)`, `(i)`,
   * `(A)`. Absent, headings are not numbered.
   */
  headingNumbers?: HeadingNumberScheme;
  /** What notes to draft become; see {@link NOTES_MODES}. Absent, a caller's mode or comments. */
  notes?: NotesMode;
  /**
   * `auto-xref: true` (#1799): plain-text references to this document's Articles, Sections and Schedules become
   * live cross-references at build time; see `auto-cross-references.ts`. Absent or false, nothing is linked.
   */
  autoXref?: boolean;
};

export function lineOf(node: MarkdocNode | undefined): number | undefined {
  const start = node?.lines?.[0];
  return start === undefined ? undefined : start + 1;
}

export function creationError(code: string, message: string, node?: MarkdocNode, line?: number): never {
  throw makeCreationError(code, message, line ?? lineOf(node));
}

/**
 * Parse the closed `key: value` frontmatter; no YAML dependency, no surprises.
 * Every bad line is reported, not only the first (#1746): it throws one
 * {@link CreationValidationError} listing them all.
 */
export function parseCreationFrontmatter(raw: string | undefined): CreationFrontmatter {
  const errors = new CreationErrorCollector();
  const { frontmatter } = readCreationFrontmatter(raw, errors);
  errors.throwIfFailed();
  return frontmatter;
}

/**
 * The source line of the first line of Markdoc's frontmatter string: Markdoc drops blank lines after the opening
 * `---`, so they are counted back from the source (#1830).
 */
export function frontmatterFirstLine(source: string, raw: string | undefined): number {
  const lines = source.split(/\r\n|\r|\n/u);
  let blank = 0;
  while (1 + blank < lines.length && lines[1 + blank]!.trim() === '') blank += 1;
  let kept = 0;
  const rawLines = (raw ?? '').split(/\r\n|\r|\n/u);
  while (kept < rawLines.length && rawLines[kept]!.trim() === '') kept += 1;
  return 2 + Math.max(0, blank - kept);
}

/** What {@link readCreationFrontmatter} read: the keys that parsed, and the keys whose line failed. */
export type CreationFrontmatterReading = {
  frontmatter: CreationFrontmatter;
  /**
   * The admitted keys a failed line was about: its own key, or for an
   * unknown key the admitted key it most likely means (`heading-number` is
   * `heading-numbers`). A key here was not read, so a check that depends on
   * its value cannot trust the default either.
   */
  failedKeys: ReadonlySet<string>;
};

/**
 * Read the frontmatter line by line, recording each bad line in `errors`
 * (sorted at its own line) and going on with the next. The checks across
 * keys (`modified` not before `date`; the running-text keys' needs) run only
 * when every line they read parsed, since a key that failed would otherwise
 * show up again as a missing key.
 */
export function readCreationFrontmatter(raw: string | undefined, errors: CreationErrorCollector, firstLine = 2): CreationFrontmatterReading {
  const result: CreationFrontmatter = {};
  const failedKeys = new Set<string>();
  /** The line each admitted key sits on. */
  const keyLines = new Map<string, number>();
  if (!raw) return { frontmatter: result, failedKeys };
  const lines = raw.split('\n');
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    if (CREATION_METADATA_KEY_RE.test(line.trim())) continue;
    // One quantifier per side of the colon keeps this linear: the former
    // `:\s*(.*)$` backtracked quadratically over a long whitespace run. The
    // value may not hold a line terminator after its leading whitespace, as
    // before, because `.` never matched one.
    const match = /^([a-z-]+):([^]*)$/.exec(line.trim());
    if (match && CREATION_FRONTMATTER_KEYS.has(match[1]!)) keyLines.set(match[1]!, index + firstLine);
    const passed = errors.check(() => readFrontmatterLine(line, match, index + firstLine, result), index + firstLine);
    if (!passed) {
      const key = match && CREATION_FRONTMATTER_KEYS.has(match[1]!) ? match[1]! : nearestFrontmatterKey(/^([A-Za-z0-9_-]+)\s*:/u.exec(line.trim())?.[1] ?? '');
      if (key !== undefined) failedKeys.add(key);
    }
  }
  // After the frontmatter's last line: the closing `---`.
  const end = lines.length + firstLine;
  if (!failedKeys.has('date') && !failedKeys.has('modified')) {
    errors.check(() => {
      if (result.date !== undefined && result.modified !== undefined && compareCreationTimestamps(result.modified, result.date) < 0) {
        throw makeCreationError('UNSUPPORTED_CREATION_FRONTMATTER', `modified (${result.modified}) must not be earlier than date (${result.date}).`, keyLines.get('modified'));
      }
    }, keyLines.get('modified') ?? end);
  }
  // Each running-text rule whose keys all parsed: a key that failed would show up again as missing.
  {
    const problems = runningTextKeyProblems({
      header: result.header,
      'header-align': result.headerAlign,
      'header-first': result.headerFirst,
      footer: result.footer,
      'footer-align': result.footerAlign,
      'footer-italic': result.footerItalic,
      'footer-layout': result.footerLayout,
      'footer-first': result.footerFirst,
      'page-numbers': result.pageNumbers,
      'page-number-align': result.pageNumberAlign,
      'page-number-format': result.pageNumberFormat,
    }, { pageNumbers: 'page-numbers: true', footer: 'footer: …', header: 'header: …' }, 'frontmatter');
    for (const { problem, reads } of problems) {
      if (reads.some((key) => failedKeys.has(key))) continue;
      errors.check(() => {
        throw new DocxMarkdocError('UNSUPPORTED_CREATION_FRONTMATTER', `${problem}.`);
      }, end);
    }
  }
  return { frontmatter: result, failedKeys };
}

/** Read one frontmatter line into `result`, or throw its error. */
function readFrontmatterLine(line: string, match: RegExpExecArray | null, lineNumber: number, result: CreationFrontmatter): void {
  const rawValue = match?.[2]!.trimStart() ?? '';
  if (!match || !CREATION_FRONTMATTER_KEYS.has(match[1]!) || /[\n\r\u2028\u2029]/u.test(rawValue)) {
    throw new DocxMarkdocError('UNSUPPORTED_CREATION_FRONTMATTER', unsupportedFrontmatterMessage(line.trim(), lineNumber));
  }
  const key = match[1]!;
  // A value error names its key's line (#1830), as body errors do.
  const valueError = (message: string) => makeCreationError('UNSUPPORTED_CREATION_FRONTMATTER', message, lineNumber);
  let value = rawValue.trim();
  if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
  if (key === 'fill-ins') {
    if (!(FILL_IN_MODES as readonly string[]).includes(value)) {
      throw valueError(`fill-ins must be ${orList(FILL_IN_MODES)}, got '${value}'.`);
    }
    result.fillIns = value as FillInMode;
  } else if (key === 'notes') {
    if (!(NOTES_MODES as readonly string[]).includes(value)) {
      throw valueError(`notes must be ${orList(NOTES_MODES)}, got '${value}'.`);
    }
    result.notes = value as NotesMode;
  } else if (key === 'heading-numbers') {
    if (!(HEADING_NUMBER_SCHEMES as readonly string[]).includes(value)) {
      throw valueError(`heading-numbers must be ${HEADING_NUMBER_SCHEMES.join(' or ')}, got '${value}'.`);
    }
    result.headingNumbers = value as HeadingNumberScheme;
  } else if (key === 'auto-xref') {
    if (value !== 'true' && value !== 'false') {
      throw valueError(`auto-xref must be true or false, got '${value}'.`);
    }
    result.autoXref = value === 'true';
  } else if (key === 'page-numbers' || key === 'footer-italic') {
    if (value !== 'true' && value !== 'false') {
      throw valueError(`${key} must be true or false, got '${value}'.`);
    }
    result[key === 'page-numbers' ? 'pageNumbers' : 'footerItalic'] = value === 'true';
  } else if (key in RUNNING_TEXT_VALUES) {
    const allowed = RUNNING_TEXT_VALUES[key]!;
    if (!allowed.includes(value)) {
      throw valueError(`${key} must be ${orList(allowed)}, got '${value}'.`);
    }
    (result as Record<string, string>)[camelKey(key)] = value;
  } else if (key === 'header' && (value === 'true' || value === 'false')) {
    throw valueError(`header is the header text, not ${value}; leave the key out for no header.`);
  } else if (key === 'header-first' || key === 'footer-first') {
    if (!value) throw valueError(`${key} must be the first page's text, or none.`);
    result[key === 'header-first' ? 'headerFirst' : 'footerFirst'] = value;
  } else if (key === 'date' || key === 'modified') {
    if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d+)?Z)?$/.test(value) || Number.isNaN(Date.parse(value))) {
      throw valueError(`${key} must be YYYY-MM-DD or a UTC ISO timestamp, got '${value}'.`);
    }
    result[key] = value;
  } else if (key === 'last-modified-by') {
    if (!value) throw valueError(`${key} must not be empty.`);
    result.lastModifiedBy = value;
  } else if (key === 'application') {
    if (!value) throw valueError('application must be the application name, or none to leave it out.');
    result.application = value === 'none' ? null : value;
  } else {
    if (!value) throw valueError(`${key} must not be empty.`);
    (result as Record<string, string>)[key] = value;
  }
}

/** A frontmatter `date` or `modified` as the timestamp written to docProps: a bare date is midnight UTC. */
export function creationTimestamp(value: string): string {
  return value.includes('T') ? value : `${value}T00:00:00Z`;
}

/**
 * Order two `date` / `modified` values without losing precision. Both are
 * UTC and fixed-width up to the seconds, so those compare as text; any
 * fractional digits then compare zero-padded to the same length (Date.parse
 * would round them to milliseconds).
 */
export function compareCreationTimestamps(left: string, right: string): number {
  const split = (value: string): [string, string] => {
    const [seconds, fraction = ''] = creationTimestamp(value).replace(/Z$/u, '').split('.');
    return [seconds!, fraction];
  };
  const [leftSeconds, leftFraction] = split(left);
  const [rightSeconds, rightFraction] = split(right);
  if (leftSeconds !== rightSeconds) return leftSeconds < rightSeconds ? -1 : 1;
  const width = Math.max(leftFraction.length, rightFraction.length);
  const a = leftFraction.padEnd(width, '0');
  const b = rightFraction.padEnd(width, '0');
  return a === b ? 0 : a < b ? -1 : 1;
}

/** The closed value set of each running-text key that takes a word. */
const RUNNING_TEXT_VALUES: Record<string, readonly string[]> = {
  'header-align': RUNNING_TEXT_ALIGNMENTS,
  'footer-align': RUNNING_TEXT_ALIGNMENTS,
  'page-number-align': RUNNING_TEXT_ALIGNMENTS,
  'page-number-format': PAGE_NUMBER_FORMATS,
  'footer-layout': FOOTER_LAYOUTS,
};

function orList(values: readonly string[]): string {
  return values.length === 1 ? values[0]! : `${values.slice(0, -1).join(', ')} or ${values.at(-1)}`;
}

function andList(values: readonly string[]): string {
  return values.length === 1 ? values[0]! : `${values.slice(0, -1).join(', ')} and ${values.at(-1)}`;
}

function camelKey(key: string): string {
  return key.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase());
}

/**
 * What the running-text keys of one declaration (the frontmatter, or one
 * `{% section %}`) need from each other: a key that shapes text needs that
 * text in the same declaration, so it never silently formats nothing.
 * `header-align` needs header text (the header's or its first page's);
 * `footer-align` and `footer-italic` need footer text (likewise); `page-number-align` and
 * `page-number-format` need page numbers; `footer-layout: one-line` needs
 * both footer text and page numbers, and fixes where each sits, so it takes
 * neither `footer-align` nor `page-number-align`. `header-first: none` needs
 * a header and `footer-first: none` a footer in the same place (on
 * `{% section %}`, `header=false` and `page-numbers=false` declare an empty
 * one); first-page text alone declares an empty header or footer for the
 * other pages. Returns the
 * problem, or undefined. `spell` names the base keys as the declaration
 * writes them.
 */
export function checkRunningTextKeys(
  keys: Partial<Record<(typeof RUNNING_TEXT_KEYS)[number], unknown>>,
  spell: { pageNumbers: string; footer: string; header: string },
  where: 'frontmatter' | 'section' = 'section',
): string | undefined {
  return runningTextKeyProblems(keys, spell, where)[0]?.problem;
}

/** One unmet need among the running-text keys, with the keys the rule reads. */
export type RunningTextKeyProblem = { problem: string; reads: readonly (typeof RUNNING_TEXT_KEYS)[number][] };

/**
 * Every unmet need {@link checkRunningTextKeys} looks for, in the order it
 * looks, each with the keys its rule reads, so the frontmatter can report
 * each rule whose keys all parsed (#1746). Within a rule only the first key
 * is reported (one missing footer gives one error, not one per key that
 * needs it), and the one-line footer's placement rule applies only once it
 * has both footer text and page numbers.
 */
export function runningTextKeyProblems(
  keys: Partial<Record<(typeof RUNNING_TEXT_KEYS)[number], unknown>>,
  spell: { pageNumbers: string; footer: string; header: string },
  where: 'frontmatter' | 'section' = 'section',
): RunningTextKeyProblem[] {
  const problems: RunningTextKeyProblem[] = [];
  const hasHeader = typeof keys.header === 'string' && keys.header.trim() !== '';
  const hasFooter = typeof keys.footer === 'string' && keys.footer.trim() !== '';
  const hasPageNumbers = keys['page-numbers'] === true;
  const declaresHeader = hasHeader || (where === 'section' && keys.header === false);
  const declaresFooter = hasFooter || hasPageNumbers || (where === 'section' && keys['page-numbers'] === false);
  const firstText = (key: 'header-first' | 'footer-first') => typeof keys[key] === 'string' && keys[key] !== FIRST_PAGE_NONE;
  if (keys['header-align'] !== undefined && !hasHeader && !firstText('header-first')) {
    problems.push({ problem: `header-align needs header text (${spell.header} or header-first) in the same place`, reads: ['header-align', 'header', 'header-first'] });
  }
  if (keys['header-first'] === FIRST_PAGE_NONE && !declaresHeader) {
    problems.push({ problem: `header-first: none needs a header (${spell.header}) in the same place`, reads: ['header-first', 'header'] });
  }
  if (keys['footer-first'] === FIRST_PAGE_NONE && !declaresFooter) {
    problems.push({ problem: `footer-first: none needs a footer (${spell.footer} or ${spell.pageNumbers}) in the same place`, reads: ['footer-first', 'footer', 'page-numbers'] });
  }
  const footerKey = (['footer-align', 'footer-italic'] as const).find((key) => keys[key] !== undefined && !hasFooter && !firstText('footer-first'));
  if (footerKey) problems.push({ problem: `${footerKey} needs footer text (${spell.footer} or footer-first) in the same place`, reads: [footerKey, 'footer', 'footer-first'] });
  const pageNumberKey = (['page-number-align', 'page-number-format'] as const).find((key) => keys[key] !== undefined && !hasPageNumbers);
  if (pageNumberKey) problems.push({ problem: `${pageNumberKey} needs ${spell.pageNumbers} in the same place`, reads: [pageNumberKey, 'page-numbers'] });
  if (keys['footer-layout'] === 'one-line') {
    if (!hasFooter || !hasPageNumbers) {
      problems.push({ problem: `footer-layout one-line puts footer text and the page number on one line, so it needs both ${spell.footer} and ${spell.pageNumbers}`, reads: ['footer-layout', 'footer', 'page-numbers'] });
    } else {
      const placed = (['footer-align', 'page-number-align'] as const).find((key) => keys[key] !== undefined);
      if (placed) problems.push({ problem: `footer-layout one-line sets the text at the left margin and the number at the right, so it takes no ${placed}`, reads: ['footer-layout', placed, 'footer', 'page-numbers'] });
    }
  }
  return problems;
}

/** The block tag a paragraph stands for when its only content is one tag (`{% center %}x{% /center %}` on one line). */
export function soleInlineTag(paragraph: MarkdocNode): MarkdocNode | undefined {
  if (paragraph.type !== 'paragraph') return undefined;
  const inline = paragraph.children.length === 1 && paragraph.children[0]!.type === 'inline' ? paragraph.children[0]! : undefined;
  if (!inline) return undefined;
  const meaningful = inline.children.filter((child) => !(child.type === 'text' && !String(child.attributes.content ?? '').trim()));
  const only = meaningful.length === 1 ? meaningful[0]! : undefined;
  return only?.type === 'tag' && only.tag !== undefined && only.tag in CREATION_BLOCK_TAGS ? only : undefined;
}

/**
 * The spelling each canonical attribute was written in, for a tag whose
 * aliases were renamed, so an error names what the author wrote.
 */
const writtenAttributeNames = new WeakMap<MarkdocNode, Map<string, string>>();

/** An attribute's name as the author wrote it, with its canonical name when that differs (`keepNext (keep-with-next)`). */
function writtenName(node: MarkdocNode, name: string): string {
  const written = writtenAttributeNames.get(node)?.get(name);
  return written === undefined || written === name ? name : `${written} (${name})`;
}

/**
 * Rename each alias on `node` to its canonical name, in place, so validation
 * and the lowering read one spelling. Two spellings of one attribute
 * (`keepNext=true keep-with-next=true`) fail, even with equal values: the
 * source would say one thing twice, and `pull` could write back only one.
 */
function canonicalizeAttributes(node: MarkdocNode, described: { readonly invalidCode: string; readonly attributes: readonly CreationAttributeSpec[] }, line: number | undefined): void {
  const canonical = new Map<string, string>();
  for (const spec of described.attributes) for (const alias of spec.aliases ?? []) canonical.set(alias, spec.name);
  const written = new Map<string, string>();
  for (const key of Object.keys(node.attributes)) {
    const name = canonical.get(key) ?? key;
    const earlier = written.get(name);
    if (earlier !== undefined) {
      creationError(described.invalidCode, `${node.tag} gives ${name} twice, as ${earlier} and as ${key}; write it once, as ${name}.`, node, line);
    }
    written.set(name, key);
  }
  const renamed = [...written].filter(([name, key]) => name !== key);
  if (renamed.length === 0) return;
  for (const [name, key] of renamed) {
    node.attributes[name] = node.attributes[key];
    delete node.attributes[key];
  }
  writtenAttributeNames.set(node, written);
}

/** An attribute name with case, `-` and `_` set aside: `keep_with_next`, `keepWithNext` and `keep-with-next` are one. */
function attributeKey(name: string): string {
  return name.toLowerCase().replace(/[-_]/gu, '');
}

/**
 * Levenshtein distance between two short keys. With `transpositions`, two
 * swapped neighbouring letters count as one edit (optimal string alignment),
 * so `titel` is one edit from `title`.
 */
function editDistance(a: string, b: string, transpositions = false): number {
  let before: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (transpositions && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        current[j] = Math.min(current[j]!, before[j - 2]! + 1);
      }
    }
    before = previous;
    previous = current;
  }
  return previous[b.length]!;
}

/**
 * The frontmatter key an unknown one most likely means: one it equals once
 * case, `-` and `_` are set aside (`Title`, `last_modified_by`), or misses by
 * one edit (keys of 4 to 7 characters) or two (8 or more), a swap of two
 * neighbouring letters counting as one (`titel`). Keys under 4 characters
 * must match exactly. The first closest key in list order wins.
 */
function nearestFrontmatterKey(key: string): string | undefined {
  const typed = attributeKey(key);
  let best: { key: string; distance: number } | undefined;
  for (const candidate of CREATION_FRONTMATTER_KEYS) {
    const name = attributeKey(candidate);
    const tolerance = name.length >= 8 ? 2 : name.length >= 4 ? 1 : 0;
    const distance = editDistance(typed, name, true);
    if (distance <= tolerance && (best === undefined || distance < best.distance)) best = { key: candidate, distance };
  }
  return best?.key;
}

/**
 * The message for a frontmatter line that is neither an admitted key nor an
 * `x-` metadata key: the line, the key it most likely means when there is
 * one, the admitted keys, and how to keep the line as unrendered metadata.
 * A near miss is not offered the `x-` spelling, since it is most likely a
 * misspelled real key whose value would then be dropped silently, and the
 * `x-` spelling is offered only when it is itself a metadata key (`_owner`
 * gets the general rule, not `x-_owner`), as the whole rewritten line
 * (`version : 3` is told `x-version: 3`), so it can be pasted as is.
 */
function unsupportedFrontmatterMessage(line: string, lineNumber: number): string {
  // The key through the first colon; the value is sliced, not matched, since `.` would stop at U+2028 / U+2029.
  const parsed = /^([A-Za-z0-9_-]+)\s*:/u.exec(line);
  const key = parsed?.[1];
  const meant = key === undefined ? undefined : nearestFrontmatterKey(key);
  const head = `Unsupported frontmatter line ${lineNumber}: '${line}'.${meant ? ` Did you mean '${meant}'?` : ''}`;
  const allowed = `Allowed keys: ${[...CREATION_FRONTMATTER_KEYS].join(', ')}.`;
  const metadata = !meant && key !== undefined && !/^x-/iu.test(key) && CREATION_METADATA_KEY_RE.test(`x-${key}:`)
    ? `To keep it as metadata that is never rendered, write it as 'x-${key}: ${line.slice(parsed![0].length).trim()}'.`
    : 'Keys starting x- and an ASCII letter or digit (x-version: 3) are metadata that is never rendered.';
  return `${head} ${allowed} ${metadata}`;
}

/**
 * The attribute an unknown name most likely means: one whose canonical name,
 * alias or OOXML name it equals once case, `-` and `_` are set aside, or
 * misses by one edit (names of 4 to 7 characters) or two (8 or more). Names
 * under 4 characters (`jc`) must match exactly, so `id` is not taken for
 * `jc`. The first closest attribute in list order wins, so the answer is
 * deterministic.
 */
function nearestAttribute(key: string, specs: readonly CreationAttributeSpec[]): CreationAttributeSpec | undefined {
  const typed = attributeKey(key);
  let best: { spec: CreationAttributeSpec; distance: number } | undefined;
  for (const spec of specs) {
    for (const name of [spec.name, ...(spec.aliases ?? []), ...(spec.ooxmlNames ?? [])]) {
      const candidate = attributeKey(name);
      const tolerance = candidate.length >= 8 ? 2 : candidate.length >= 4 ? 1 : 0;
      const distance = editDistance(typed, candidate);
      if (distance <= tolerance && (best === undefined || distance < best.distance)) best = { spec, distance };
    }
  }
  return best?.spec;
}

/** An attribute's canonical name with its aliases, as diagnostics list it: `keep-with-next (or keepNext)`. */
function spelledWithAliases(spec: CreationAttributeSpec): string {
  return spec.aliases?.length ? `${spec.name} (or ${spec.aliases.join(' or ')})` : spec.name;
}

function checkAttributes(node: MarkdocNode, allowed: ReadonlySet<string>): void {
  const described = CREATION_ATTRIBUTE_SPECS[node.tag ?? ''];
  for (const key of Object.keys(node.attributes)) {
    if (allowed.has(key)) continue;
    const base = `Tag '${node.tag}' does not admit attribute '${key}'`;
    if (!described) creationError('UNSUPPORTED_CREATION_ATTRIBUTE', `${base}.`, node);
    const meant = nearestAttribute(key, described.attributes);
    creationError(
      'UNSUPPORTED_CREATION_ATTRIBUTE',
      meant
        ? `${base}; did you mean ${spelledWithAliases(meant)}? ${meant.hint}.`
        : `${base}; it admits ${andList(described.attributes.map(spelledWithAliases))}.`,
      node,
    );
  }
}

function inlineText(node: MarkdocNode, skipLiteral = false): string {
  if (node.type === 'text') return String(node.attributes.content ?? '');
  if (node.type === 'softbreak') return ' ';
  if (node.type === 'hardbreak') return '\n';
  if (skipLiteral && node.type === 'tag' && node.tag === 'literal') return '';
  // A cross-reference renders as its target's number: it is text, not an empty block.
  if (node.type === 'tag' && node.tag === 'xref') return '[xref]';
  return node.children.map((child) => inlineText(child, skipLiteral)).join('');
}

/** True while validating a document whose frontmatter opts into bracket fill-ins (v0.24 behaviour). */
let bracketFillIns = false;
/**
 * The text width of the document's page in twips while a source is
 * validated: Letter less the style profile's margins, the same in every
 * section of a created document. An indent must leave room for text in it.
 */
let documentTextWidthTwips = textWidthTwips(DEFAULT_CREATION_PROFILE);
/** The style profile's named paragraph styles while a source is validated, by name. */
let profileParagraphStyles: Readonly<Record<string, CreationParagraphStyle>> = {};
/**
 * The `headingFormats` levels (`"1"` for `##`, `"2"` for `###`) whose label
 * the style profile puts on a line of its own (`labelBreak: "line"`, #1783),
 * while a source with numbered headings is validated: each heading
 * paragraph of such a level starts with a line break.
 */
let labelBreakLevels: ReadonlySet<HeadingFormatLevel> = new Set();
/** True while validating the paragraphs of a `{% footnote %}` body. */
let inFootnoteBody = false;
/** The source's lines while a source is validated, when the caller passes the source. */
let sourceLines: readonly string[] = [];

/** The id of a `{% fnref %}` or `{% footnote %}`: a non-empty string, else INVALID_FOOTNOTE. */
function footnoteId(node: MarkdocNode, line: number | undefined): string {
  const id = node.attributes.id;
  if (typeof id !== 'string' || !id.trim()) {
    creationError('INVALID_FOOTNOTE', `{% ${node.tag} %} requires a non-empty id="…", such as id="1".`, node, line);
  }
  return id;
}

/**
 * Check one run of inline content: admitted node types, legacy markup, and
 * fill-ins. `highlight` is false where nothing may be highlighted (a legend).
 * Bare brackets are literal text unless the document opts into bracket
 * fill-ins, in which case they must balance.
 *
 * Each inline node is checked on its own (#1746): an error in one text run or
 * tag ends that node's checks, children included, and its siblings are still
 * checked. The checks of the whole run (an empty block, an unclosed bracket)
 * run only when every node passed, since a node that failed may be what they
 * would report again. Legacy markup is a whole-run problem and ends the run.
 */
function checkInline(children: MarkdocNode[], line: number | undefined, highlight: boolean): void {
  // Whole-paragraph legacy pseudo-HTML first: it gets a migration hint rather than a generic HTML error.
  const text = children.map((child) => inlineText(child)).join('').trim();
  // Legacy detection looks only at text outside {% literal %}: literal markup is content, not a migration leftover.
  const markupText = children.map((child) => inlineText(child, true)).join('').trim();
  for (const [pattern, hint] of LEGACY_HINTS) {
    if (markupText && pattern.test(markupText)) creationError('LEGACY_MARKUP', `Legacy markup '${markupText.slice(0, 40)}' is not supported; use ${hint}.`, undefined, line);
  }
  let depth = 0;
  let fillDepth = 0;
  // Bold, italic, underline or small caps around the current node.
  let formatted = 0;
  let failed = false;
  // Each child is checked on its own; the counters above stay balanced, since a node's own checks throw before it
  // counts itself and its children's errors are caught here.
  const visitEach = (nodes: MarkdocNode[], literal: boolean): void => {
    for (const child of nodes) {
      if (!independently(() => visit(child, literal))) failed = true;
    }
  };
  const visit = (node: MarkdocNode, literal: boolean): void => {
    switch (node.type) {
      case 'inline':
        visitEach(node.children, literal);
        return;
      case 'strong':
      case 'em':
        formatted += 1;
        visitEach(node.children, literal);
        formatted -= 1;
        return;
      case 'softbreak':
        return;
      case 'hardbreak':
        if (inFootnoteBody) creationError('INVALID_FOOTNOTE', 'A footnote cannot contain a line break; start a new paragraph instead.', node, line);
        return;
      case 'text': {
        const content = String(node.attributes.content ?? '');
        if (!literal && /<\/?[A-Za-z][A-Za-z0-9-]*(\s[^<>]*)?\/?>/.test(content)) {
          const html = content.match(/<[^>]*>/)![0];
          const hint = /^<\/?u\s*>$/i.test(html) ? 'use {% u %}…{% /u %} to underline' : 'use Markdoc';
          creationError('UNSUPPORTED_HTML', `HTML is not supported in created documents ('${html}'); ${hint}, or wrap literal text in {% literal %}.`, undefined, line);
        }
        // After a node of this run failed, the bracket count is missing what that node held, so no later bracket is
        // judged against it; the run's other checks go on.
        if (literal || !highlight || !bracketFillIns || failed) return;
        for (const char of String(node.attributes.content ?? '')) {
          if (char === '[') depth += 1;
          if (char === ']') {
            if (depth === 0) creationError('UNBALANCED_FILL_IN', `Unmatched ']' in fill-in text (fill-ins: brackets); wrap literal brackets in {% literal %}.`, undefined, line);
            depth -= 1;
          }
        }
        return;
      }
      case 'tag': {
        // Refused until its checks pass, so the document-wide pairing and target checks skip it (#1746).
        if (node.tag === 'xref' || node.tag === 'fnref') inlineTagChecks.set(node, false);
        if (inFootnoteBody && (node.tag === 'fnref' || node.tag === 'footnote')) {
          creationError('NESTED_FOOTNOTE', 'A footnote cannot contain another footnote or a footnote reference.', node, line);
        }
        const allowed = CREATION_INLINE_TAGS[node.tag ?? ''];
        if (!allowed && isIgnorableTagName(node.tag)) creationError('IGNORABLE_TAG_UNREAD', ignorableTagUnread(node.tag!), node, line);
        if (!allowed) creationError('UNSUPPORTED_CREATION_SYNTAX', `Tag '{% ${node.tag} %}' cannot appear inside text.`, node, line);
        checkAttributes(node, allowed);
        if (node.tag === 'fnref') {
          footnoteId(node, line);
          if (node.children.length > 0) creationError('INVALID_FOOTNOTE', '{% fnref /%} is self-closing; put the note text in a {% footnote %} block.', node, line);
          if (literal || fillDepth > 0) creationError('INVALID_FOOTNOTE', `{% fnref /%} cannot appear inside {% ${literal ? 'literal' : 'fill'} %}.`, node, line);
          inlineTagChecks.set(node, true);
          return;
        }
        if (node.tag === 'xref') {
          checkCrossReferenceTag(node, line, literal ? 'literal' : fillDepth > 0 ? 'fill' : null, formatted > 0);
          return;
        }
        if (node.tag === 'tc') {
          checkTableOfContentsEntryTag(node, line, literal ? 'literal' : fillDepth > 0 ? 'fill' : inFootnoteBody ? 'footnote' : null);
          return;
        }
        if (node.tag === 'fill') {
          if (literal) creationError('INVALID_FILL_IN', '{% fill %} cannot appear inside {% literal %}.', node, line);
          if (!highlight) creationError('INVALID_FILL_IN', '{% fill %} cannot appear in a legend, which is never highlighted.', node, line);
          if (!node.children.map((child) => inlineText(child)).join('').trim()) creationError('INVALID_FILL_IN', '{% fill %} needs text, such as {% fill %}Effective Date{% /fill %}.', node, line);
          fillDepth += 1;
          visitEach(node.children, false);
          fillDepth -= 1;
          return;
        }
        if (node.tag === 'esign-anchor') {
          const marker = inlineText(node);
          if (literal || fillDepth > 0 || depth > 0 || formatted > 0
              || node.children.length !== 1 || node.children[0]!.type !== 'text'
              || !/^[^\s<>]+$/u.test(marker)) {
            creationError('INVALID_ESIGN_ANCHOR', '{% esign-anchor %} requires one plain-text marker without spaces, outside inline formatting and fill-ins.', node, line);
          }
          return;
        }
        if (node.tag === 'ntd') {
          // Notes resolution checked the anchor (#1708); only comments mode leaves it in the tree.
          if (literal || fillDepth > 0 || inFootnoteBody) creationError('INVALID_NTD', `{% ntd %} cannot appear inside ${inFootnoteBody ? 'a footnote' : `{% ${literal ? 'literal' : 'fill'} %}`}.`, node, line);
          visitEach(node.children, literal);
          return;
        }
        if (FORMATTING_TAGS.has(node.tag ?? '')) {
          checkFormattingTag(node, line);
          formatted += 1;
          visitEach(node.children, literal);
          formatted -= 1;
          return;
        }
        visitEach(node.children, true);
        return;
      }
      default:
        creationError('UNSUPPORTED_CREATION_SYNTAX', `Unsupported inline syntax '${node.type}'.`, node, line);
    }
  };
  visitEach(children, false);
  if (failed) return;
  if (!text) creationError('EMPTY_CREATION_BLOCK', 'Empty block.', undefined, line);
  if (depth > 0) creationError('UNBALANCED_FILL_IN', `Unclosed '[' in fill-in text (fill-ins: brackets); wrap literal brackets in {% literal %}.`, undefined, line);
}

/** The inline formatting tags: each formats its text and keeps the context it sits in, as `**` and `*` do. */
export const FORMATTING_TAGS: ReadonlySet<string> = new Set(['u', 'smallcaps', 'b', 'i']);

/**
 * One `{% u %}`, `{% smallcaps %}`, `{% b %}` or `{% i %}` formatting tag: it
 * needs text. Each may sit in a footnote: creation verifies a footnote by
 * importing it back as an annotation, and annotation runs keep bold, italic,
 * underline and small caps (#1622). Attributes are checked by the caller.
 */
function checkFormattingTag(node: MarkdocNode, line: number | undefined): void {
  if (!node.children.map((child) => inlineText(child)).join('')) {
    if (node.tag === 'u') creationError('INVALID_UNDERLINE', '{% u %} needs text, such as {% u %}Purchase Price{% /u %}.', node, line);
    if (node.tag === 'b') creationError('INVALID_BOLD', '{% b %} needs text, such as {% b %}Note to Draft:{% /b %}.', node, line);
    if (node.tag === 'i') creationError('INVALID_ITALIC', '{% i %} needs text, such as {% i %}pro rata{% /i %}.', node, line);
    creationError('INVALID_SMALL_CAPS', '{% smallcaps %} needs text, such as {% smallcaps %}Certain Definitions{% /smallcaps %}.', node, line);
  }
}

/**
 * Each `{% xref /%}` and `{% fnref /%}` whose own checks in the text it sits
 * in passed (true) or failed (false) while a source is validated, so the
 * document-wide target and footnote-pairing checks neither report a second
 * error for a tag already reported nor trust options no check has read
 * (#1746). A tag missing here was never reached.
 */
let inlineTagChecks = new WeakMap<MarkdocNode, boolean>();

/** While {@link collectCreationAstErrors} runs with `acceptedCrossReferences`, each xref that passed its own and its target's checks. */
let acceptedCrossReferences: MarkdocNode[] | undefined;

/** One `{% xref /%}`: self-closing, outside literal text and fill-ins, with a well-formed id and options. */
function checkCrossReferenceTag(node: MarkdocNode, line: number | undefined, inside: 'literal' | 'fill' | null, formatted = false): void {
  inlineTagChecks.set(node, false);
  checkCrossReferenceTagOptions(node, line, inside, formatted);
  inlineTagChecks.set(node, true);
}

function checkCrossReferenceTagOptions(node: MarkdocNode, line: number | undefined, inside: 'literal' | 'fill' | null, formatted: boolean): void {
  if (node.children.length > 0) creationError('INVALID_CROSS_REFERENCE', '{% xref /%} is self-closing; its text is the target\'s number.', node, line);
  if (inside) creationError('INVALID_CROSS_REFERENCE', `{% xref /%} cannot appear inside {% ${inside} %}.`, node, line);
  const { to, show, number, format, style, label, suffix, lead } = node.attributes;
  if (typeof to !== 'string' || !TARGET_ID_RE.test(to)) {
    creationError('INVALID_CROSS_REFERENCE', `{% xref /%} needs to="…" naming a kebab-case id, such as to="purchase-price-adjustment"; got ${JSON.stringify(to ?? null)}.`, node, line);
  }
  if (show !== undefined && (typeof show !== 'string' || !XREF_SHOWS.has(show))) {
    creationError('INVALID_CROSS_REFERENCE', `{% xref /%} show must be "number" or "text", got ${JSON.stringify(show)}.`, node, line);
  }
  if (show === 'text' && (number !== undefined || format !== undefined)) {
    creationError('INVALID_CROSS_REFERENCE', `{% xref show="text" /%} shows the target's text, so it takes no ${number !== undefined ? 'number' : 'format'}; drop it, or use show="number".`, node, line);
  }
  if (show === 'text' && formatted) {
    // Word writes the result as the target's runs with their own formatting when it updates the field.
    creationError('INVALID_CROSS_REFERENCE', '{% xref show="text" /%} shows the target\'s text with the target\'s formatting, and Word drops bold, italic, underline or small caps around it when fields update; move it outside the emphasis.', node, line);
  }
  if (number !== undefined && (typeof number !== 'string' || !XREF_NUMBERS.has(number))) {
    creationError('INVALID_CROSS_REFERENCE', `{% xref /%} number must be "full", "paragraph", "relative" or "bare", got ${JSON.stringify(number)}.`, node, line);
  }
  if (number === 'relative' && format !== undefined) {
    // A relative number reads "(b)" in one place and "2(b)" in another, so one fixed word before it does not fit both.
    creationError('INVALID_CROSS_REFERENCE', '{% xref number="relative" /%} changes with where it sits ("(b)" here, "2(b)" elsewhere), so it takes no format; write the word before it yourself, or use number="full".', node, line);
  }
  if (number === 'bare' && format !== undefined) {
    // A bare number is for writing the word yourself, once before several numbers ("Sections 1.01 and 1.02").
    creationError('INVALID_CROSS_REFERENCE', '{% xref number="bare" /%} shows the number without its words so you can write the word yourself ("Sections 1.01 and 1.02"), so it takes no format; drop format, or use number="full".', node, line);
  }
  if (format !== undefined && (typeof format !== 'string' || !XREF_FORMATS.has(format))) {
    creationError('INVALID_CROSS_REFERENCE', `{% xref /%} format must be "section", got ${JSON.stringify(format)}.`, node, line);
  }
  if (style !== undefined && (typeof style !== 'string' || !XREF_STYLES.has(style))) {
    creationError('INVALID_CROSS_REFERENCE', `{% xref /%} style must be "none", which keeps the style profile's cross-reference style off it; got ${JSON.stringify(style)}.`, node, line);
  }
  if (show === 'text' && style !== undefined) {
    // Word writes a text reference's result with the target's formatting, so it never takes the cross-reference style.
    creationError('INVALID_CROSS_REFERENCE', '{% xref show="text" /%} shows the target\'s text with the target\'s formatting and never takes the cross-reference style, so it takes no style; drop it.', node, line);
  }
  if (label !== undefined) checkCrossReferenceLabel(node, line, label);
  if (suffix !== undefined) checkCrossReferenceSuffix(node, line, suffix);
  if (lead !== undefined && (typeof lead !== 'string' || !/^(?:sections?|articles?|schedules?)[ \u00A0]$/iu.test(lead)
    || show === 'text' || number === 'relative' || number === 'paragraph' || label !== undefined || format !== undefined || style !== undefined)) {
    creationError('INVALID_CROSS_REFERENCE', '{% xref lead="…" /%} needs a reference word and its trailing space, without label, format or style, on a full or bare number reference.', node, line);
  }
}

/**
 * An `{% xref suffix="…" /%}` (#1824): clause parts written just after a number reference's field, in the field's
 * character style, so "Section 2.01(a)" reads as one styled reference when "(a)" has no target of its own. The suffix
 * is text: it never renumbers. A text reference never takes the style, and with style="none" the suffix would be plain
 * text the author can type, so neither takes one; the suffix is one or more parenthesized letters or numbers.
 */
function checkCrossReferenceSuffix(node: MarkdocNode, line: number | undefined, suffix: unknown): void {
  const { show, style } = node.attributes;
  if (typeof suffix !== 'string' || !XREF_SUFFIX_RE.test(suffix)) {
    creationError('INVALID_CROSS_REFERENCE', `{% xref suffix="…" /%} is the clause parts written after the number, one or more letters or numbers in parentheses such as suffix="(a)(i)"; got ${JSON.stringify(suffix)}.`, node, line);
  }
  if (show === 'text') {
    creationError('INVALID_CROSS_REFERENCE', '{% xref show="text" /%} shows the target\'s text and never takes the cross-reference style, so it takes no suffix; write the clause parts as text.', node, line);
  }
  if (style !== undefined) {
    creationError('INVALID_CROSS_REFERENCE', '{% xref style="none" /%} keeps the cross-reference style off the reference, so a suffix would be plain text; drop suffix and write the clause parts as text, or drop style.', node, line);
  }
}

/**
 * An `{% xref label="…" /%}` (#1780): literal text written with one space
 * just before a bare number's field, in the field's character style, so
 * "Sections 1.01" reads as one styled reference. Only a bare number takes
 * one: every other number already shows its word ("Section 1.01", or "Section "
 * from format="section") or changes with where it sits (relative), a text
 * reference never takes the style, and with style="none" the label would be
 * plain text the author can type. The label must be text a run can show, on
 * one line, without edge whitespace (create writes the one space before the
 * number), without a Markdoc tag delimiter ("{%", "%}") and, with fill-ins:
 * brackets, without a bracket, which there opens a fill-in.
 */
function checkCrossReferenceLabel(node: MarkdocNode, line: number | undefined, label: unknown): void {
  const { show, number, style } = node.attributes;
  if (typeof label !== 'string' || label.trim() === '') {
    creationError('INVALID_CROSS_REFERENCE', `{% xref label="…" /%} needs the word to write before the number, such as label="Sections"; got ${JSON.stringify(label)}.`, node, line);
  }
  if (show === 'text' || number !== 'bare') {
    creationError(
      'INVALID_CROSS_REFERENCE',
      show === 'text'
        ? '{% xref show="text" /%} shows the target\'s text and never takes the cross-reference style, so it takes no label; write the word as text.'
        : `{% xref number="${String(number ?? 'full')}" /%} takes no label: label is for number="bare", whose number has no word ("1.01"); a full or paragraph number already shows it ("Section 1.01") and a relative one changes with where it sits. Use number="bare" label="Sections", or drop label.`,
      node,
      line,
    );
  }
  if (style !== undefined) {
    creationError('INVALID_CROSS_REFERENCE', '{% xref style="none" /%} keeps the cross-reference style off the reference, so a label would be plain text; drop label and write the word as text, or drop style.', node, line);
  }
  if (label !== label.trim()) {
    creationError('INVALID_CROSS_REFERENCE', `{% xref label=${JSON.stringify(label)} /%} starts or ends with whitespace; create writes the one space between the label and the number, so drop it.`, node, line);
  }
  const unshowable = XREF_LABEL_UNSHOWABLE.exec(label);
  if (unshowable) {
    creationError('INVALID_CROSS_REFERENCE', `{% xref label=${JSON.stringify(label)} /%} holds U+${unshowable[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}, which is not text a document can show on one line; a label is plain text such as "Sections".`, node, line);
  }
  if (label.includes('{%') || label.includes('%}')) {
    // Tag delimiters inside a quoted attribute read as the tag's own end to pull's source map.
    creationError('INVALID_CROSS_REFERENCE', `{% xref label=${JSON.stringify(label)} /%} holds a Markdoc tag delimiter ("{%" or "%}"); a label is plain text such as "Sections".`, node, line);
  }
  if (bracketFillIns && /[[\]]/u.test(label)) {
    creationError('INVALID_CROSS_REFERENCE', `{% xref label=${JSON.stringify(label)} /%} holds a bracket, which opens or closes a fill-in under fill-ins: brackets; a label is plain text.`, node, line);
  }
}

/**
 * One `{% tc level=N %}…{% /tc %}`: its content shows where it sits and is
 * also the text of a table-of-contents entry at `level` (a TC field). The
 * content is plain text, bold, italic, underlined or small caps, on one line, without a
 * double quote or backslash, which a TC instruction cannot carry.
 */
function checkTableOfContentsEntryTag(node: MarkdocNode, line: number | undefined, inside: 'literal' | 'fill' | 'footnote' | null): void {
  if (inside) creationError('INVALID_TOC_ENTRY', `{% tc %} cannot appear inside ${inside === 'footnote' ? 'a footnote' : `{% ${inside} %}`}.`, node, line);
  const level = node.attributes.level;
  if (!(TOC_ENTRY_LEVELS as readonly unknown[]).includes(level)) {
    creationError('INVALID_TOC_ENTRY', `{% tc %} needs level=1, 2 or 3, the table-of-contents level it lists at; got ${JSON.stringify(level ?? null)}.`, node, line);
  }
  const plain = (child: MarkdocNode): boolean => child.type === 'text' || ((child.type === 'strong' || child.type === 'em' || (child.type === 'tag' && FORMATTING_TAGS.has(child.tag ?? ''))) && child.children.every(plain));
  if (!node.children.every(plain)) creationError('INVALID_TOC_ENTRY', '{% tc %} content must be plain text, bold, italic, underlined or small caps: no fill, cross-reference, footnote or line break.', node, line);
  // Formatting tags inside the entry are not visited by checkInline, so they get the same checks here.
  const formattingTags = (child: MarkdocNode): void => {
    if (child.type === 'tag') {
      checkAttributes(child, CREATION_INLINE_TAGS[child.tag!]!);
      checkFormattingTag(child, line);
    }
    child.children.forEach(formattingTags);
  };
  node.children.forEach(formattingTags);
  const text = node.children.map((child) => inlineText(child)).join('');
  if (!text.trim()) creationError('INVALID_TOC_ENTRY', '{% tc %} needs text, such as {% tc level=1 %}Definitions{% /tc %}.', node, line);
  if (TOC_ENTRY_UNSUPPORTED_TEXT.test(text)) creationError('INVALID_TOC_ENTRY', `{% tc %} text '${text.slice(0, 40)}' holds a double quote or backslash, which a table-of-contents entry cannot carry.`, node, line);
}

function checkList(list: MarkdocNode, depth: number): void {
  if (depth > 2) creationError('LIST_TOO_DEEP', 'Lists may nest at most three levels.', list);
  // Each item, and each list nested in it, is checked on its own (#1746): an item's own text first, so a
  // problem in it ends that item's checks, nested lists included.
  for (const item of list.children) {
    independently(() => {
      if (item.type !== 'item') creationError('UNSUPPORTED_CREATION_SYNTAX', `Unexpected list child '${item.type}'.`, item);
      const text = item.children.filter((child) => child.type === 'inline' || child.type === 'paragraph');
      const nested = item.children.filter((child) => child.type === 'list');
      const other = item.children.find((child) => !['inline', 'paragraph', 'list'].includes(child.type));
      if (other) creationError('UNSUPPORTED_CREATION_SYNTAX', `List items may not contain '${other.type}'.`, other);
      if (text.length !== 1) creationError('UNSUPPORTED_CREATION_SYNTAX', 'Each list item must hold exactly one paragraph of text.', item);
      checkInline(text[0]!.type === 'paragraph' ? text[0]!.children : [text[0]!], lineOf(item), true);
      for (const child of nested) {
        independently(() => {
          if ((child.attributes.ordered === true) !== (list.attributes.ordered === true)) {
            creationError('MIXED_LIST_NESTING', 'A nested list must match its parent list type (ordered or bullet).', child);
          }
          if (child.attributes.ordered === true && Number.isInteger(child.attributes.start) && child.attributes.start !== 1) {
            creationError('NESTED_LIST_START', 'A nested list always numbers from (a) or (i); start it at 1.', child);
          }
          checkList(child, depth + 1);
        });
      }
    });
  }
}

function checkTable(node: MarkdocNode): void {
  const grid = node.children.find((child) => child.type === 'table');
  if (!grid || node.children.some((child) => child !== grid)) creationError('UNSUPPORTED_CREATION_SYNTAX', '{% table %} must contain one Markdoc table.', node);
  const rows = grid.children.flatMap((group) => group.children);
  const columns = rows[0]?.children.length ?? 0;
  if (columns === 0) creationError('EMPTY_CREATION_TABLE', 'A table needs at least one row and one column.', node);
  // Each row's shape, then each of its cells, is checked on its own (#1746).
  for (const row of rows) {
    independently(() => {
      if (row.type !== 'tr') creationError('UNSUPPORTED_CREATION_SYNTAX', `Unexpected table node '${row.type}'.`, row);
      if (row.children.length !== columns) creationError('RAGGED_CREATION_TABLE', `Every row must have ${columns} cells.`, row.children[0] ?? row, lineOf(row) ?? lineOf(node));
      for (const cell of row.children) {
        const content = cell.children.flatMap((child) => (child.type === 'paragraph' ? child.children : [child]));
        if (content.length > 0) independently(() => checkInline(content, lineOf(cell) ?? lineOf(node), true));
      }
    });
  }
  const widths = node.attributes.widths;
  if (widths !== undefined) {
    const parts = typeof widths === 'string' ? widths.split(',').map((part) => Number(part.trim())) : [];
    if (parts.length !== columns || parts.some((part) => !Number.isFinite(part) || part <= 0)) {
      creationError('INVALID_TABLE_WIDTHS', `widths must list ${columns} positive numbers, such as "30,70".`, node);
    }
  }
  const borders = node.attributes.borders;
  if (borders !== undefined && !(TABLE_BORDERS as readonly unknown[]).includes(borders)) {
    // w:val="nil" and "none" are the OOXML words for an edge with no line; both mean borders="none" here.
    const hint = borders === 'nil' ? ' (w:val="nil" is borders="none")' : '';
    creationError('INVALID_TABLE_BORDERS', `borders must be "all" (every edge and the rules between cells, the default), "outer" (the four edges only) or "none" (no lines); got ${JSON.stringify(borders)}${hint}.`, node);
  }
}

/**
 * The one change the grammar checks make to the tree: each described tag's attribute aliases become their
 * canonical names. A lowering that reuses a passed verdict (#1831) runs this alone, so it reads the tree the
 * checks would have left; on a source that passed, no rename can fail.
 */
export function canonicalizeCreationAttributes(children: MarkdocNode[]): void {
  const visit = (node: MarkdocNode): void => {
    const described = node.type === 'tag' ? CREATION_ATTRIBUTE_SPECS[node.tag ?? ''] : undefined;
    if (described) canonicalizeAttributes(node, described, lineOf(node));
    node.children.forEach(visit);
  };
  children.forEach(visit);
}

function checkBlockTag(node: MarkdocNode, topLevel: boolean, line: number | undefined): void {
  const allowed = CREATION_BLOCK_TAGS[node.tag ?? ''];
  if (!allowed && isIgnorableTagName(node.tag)) creationError('IGNORABLE_TAG_UNREAD', ignorableTagUnread(node.tag!), node, line);
  if (!allowed) creationError('UNSUPPORTED_CREATION_TAG', `Unsupported tag '{% ${node.tag} %}'.`, node, line);
  // Aliases become canonical names first, so every later check and the lowering read one spelling.
  const described = CREATION_ATTRIBUTE_SPECS[node.tag!];
  if (described) canonicalizeAttributes(node, described, line);
  checkAttributes(node, allowed);
  if (TOP_LEVEL_ONLY.has(node.tag!) && !topLevel) creationError('UNSUPPORTED_CREATION_SYNTAX', `{% ${node.tag} /%} must stand at the top level.`, node, line);
  switch (node.tag) {
    case 'signature-block':
      return creationError('INVALID_SIGNATURE_BLOCK', 'Use signature-block as a top-level block with its tags on separate lines.', node, line);
    case 'paragraph-layout':
      checkParagraphLayoutAttributes(node, line);
      if (node.children.length === 0) creationError('INVALID_PARAGRAPH_LAYOUT', '{% paragraph-layout %} needs text, such as {% paragraph-layout align="left" %}Notice address{% /paragraph-layout %}.', node, line);
      checkTextBlockContent(node, line);
      checkLineEdgeTabs(node);
      return;
    case 'center':
    case 'legend':
      checkTextBlockContent(node, line);
      return;
    case 'signer': {
      // The name is either name="…" (plain text) or the tag's inline content, which may hold {% fill %}.
      const { name, date } = node.attributes;
      const content = node.children.flatMap((child) => (child.type === 'paragraph' ? child.children : [child]));
      // The signature block renders one line of name (#1261): no line break in it, inline or block form, and in
      // block form exactly one paragraph with nothing beside it. Anything else (a tag on its own line after the
      // name, a block fill, a list) would never reach the page. These run before the generic syntax guard, so
      // every multi-line shape fails as INVALID_SIGNER.
      const lineBreak = (child: MarkdocNode): MarkdocNode | undefined =>
        child.type === 'softbreak' || child.type === 'hardbreak' ? child : child.children.map(lineBreak).find(Boolean);
      const broken = content.map(lineBreak).find(Boolean);
      if (broken) creationError('INVALID_SIGNER', '{% signer %} content must be one line of text; put the whole name on one line.', broken, line);
      if (node.children.filter((child) => child.type === 'paragraph').length > 1) creationError('INVALID_SIGNER', '{% signer %} content must be one paragraph.', node, line);
      if (!node.inline && (node.children.length > 1 || (node.children.length === 1 && node.children[0]!.type !== 'paragraph'))) {
        const stray = node.children.find((child) => child.type !== 'paragraph') ?? node.children[1]!;
        creationError('INVALID_SIGNER', `{% signer %} content must be one line of text, with nothing after it but {% /signer %}; found ${stray.type === 'tag' ? `{% ${stray.tag} %}` : `'${stray.type}'`} on its own line.`, stray, lineOf(stray) ?? line);
      }
      if (node.children.some((child) => child.type !== 'paragraph' && child.type !== 'inline' && child.type !== 'text' && child.type !== 'tag' && child.type !== 'strong' && child.type !== 'em')) {
        creationError('UNSUPPORTED_CREATION_SYNTAX', '{% signer %} content must be one line of text.', node, line);
      }
      if (name !== undefined && content.length > 0) creationError('INVALID_SIGNER', 'Give the signer name either as name="…" or as the tag content, not both.', node, line);
      if (name === undefined && content.length === 0) creationError('INVALID_SIGNER', '{% signer /%} requires a name: name="…" or {% signer %}Name{% /signer %}.', node, line);
      if (name !== undefined && (typeof name !== 'string' || !name.trim())) creationError('INVALID_SIGNER', '{% signer /%} requires a non-empty name="…".', node, line);
      if (date !== undefined && (typeof date !== 'string' || !date.trim())) creationError('INVALID_SIGNER', 'signer date="…" must be a non-empty string.', node, line);
      if (content.length > 0) checkInline(content, line, true);
      for (const value of [name, date]) {
        if (typeof value === 'string') checkInline([{ type: 'text', attributes: { content: value }, children: [] } as unknown as MarkdocNode], line, true);
      }
      return;
    }
    case 'page-break':
      if (node.children.length > 0) creationError('UNSUPPORTED_CREATION_SYNTAX', '{% page-break /%} takes no content.', node, line);
      return;
    case 'section': {
      if (node.children.length > 0) creationError('UNSUPPORTED_CREATION_SYNTAX', '{% section /%} is self-closing.', node, line);
      const { footer, header } = node.attributes;
      if (footer !== undefined && (typeof footer !== 'string' || !footer.trim())) creationError('INVALID_SECTION', 'section footer="…" must be a non-empty string.', node, line);
      if (header !== undefined && header !== false && (typeof header !== 'string' || !header.trim())) {
        creationError('INVALID_SECTION', 'section header="…" must be a non-empty string, or header=false for an empty header.', node, line);
      }
      for (const key of ['header-first', 'footer-first']) {
        const value = node.attributes[key];
        if (value !== undefined && (typeof value !== 'string' || !value.trim())) creationError('INVALID_SECTION', `section ${key}="…" must be the first page's text, or "none".`, node, line);
      }
      for (const key of ['page-numbers', 'footer-italic']) {
        const value = node.attributes[key];
        if (value !== undefined && typeof value !== 'boolean') creationError('INVALID_SECTION', `section ${key} must be true or false.`, node, line);
      }
      for (const [key, allowed] of Object.entries(RUNNING_TEXT_VALUES)) {
        const value = node.attributes[key];
        if (value !== undefined && (typeof value !== 'string' || !allowed.includes(value))) {
          creationError('INVALID_SECTION', `section ${key} must be ${orList(allowed.map((word) => `"${word}"`))}, got ${JSON.stringify(value)}.`, node, line);
        }
      }
      const start = node.attributes['page-number-start'];
      if (start !== undefined && (!Number.isInteger(start) || (start as number) < 1 || (start as number) > PAGE_NUMBER_START_MAX)) {
        creationError('INVALID_SECTION', `section page-number-start must be a whole number from 1 to ${PAGE_NUMBER_START_MAX}, such as page-number-start=1; got ${JSON.stringify(start)}.`, node, line);
      }
      const { 'page-number-start': _start, ...running } = node.attributes;
      void _start;
      const problem = checkRunningTextKeys(running, { pageNumbers: 'page-numbers=true', footer: 'footer="…"', header: 'header="…"' });
      if (problem) creationError('INVALID_SECTION', `${problem}.`, node, line);
      return;
    }
    case 'table':
      checkTable(node);
      return;
    case 'footnote':
      checkFootnoteBlock(node, line);
      return;
    case 'run-in-paragraph':
      checkRunInParagraphTag(node, line);
      return;
    case 'toc':
      if (node.children.length > 0) creationError('INVALID_TOC', '{% toc /%} is self-closing; its entries come from the headings, run-in paragraphs and {% tc %} entries.', node, line);
      if (node.attributes['page-numbers'] !== undefined && typeof node.attributes['page-numbers'] !== 'boolean') {
        creationError('INVALID_TOC', `{% toc page-numbers=… /%} takes true or false; got ${JSON.stringify(node.attributes['page-numbers'])}.`, node, line);
      }
      return;
  }
}

/**
 * One `{% run-in-paragraph level="…" heading="…" %}`: a level from
 * `RUN_IN_LEVELS`, a heading on one line (required for an article or a
 * section, which a table of contents lists), and at most one paragraph of
 * body text, which follows the heading in the same paragraph.
 */
function checkRunInParagraphTag(node: MarkdocNode, line: number | undefined): void {
  const { level, heading } = node.attributes;
  if (typeof level !== 'string' || !(RUN_IN_LEVELS as readonly string[]).includes(level)) {
    creationError('INVALID_RUN_IN_PARAGRAPH', `{% run-in-paragraph %} needs level=${orList(RUN_IN_LEVELS.map((word) => `"${word}"`))}; got ${JSON.stringify(level ?? null)}.`, node, line);
  }
  if (heading !== undefined && (typeof heading !== 'string' || !heading.trim() || /[\r\n]/u.test(heading))) {
    creationError('INVALID_RUN_IN_PARAGRAPH', 'run-in-paragraph heading="…" must be one line of text.', node, line);
  }
  if (heading === undefined && (level === 'article' || level === 'section')) {
    creationError('INVALID_RUN_IN_PARAGRAPH', `A run-in ${level} needs heading="…", such as heading="Engagement".`, node, line);
  }
  if (typeof heading === 'string') checkInline([{ type: 'text', attributes: { content: heading }, children: [] } as unknown as MarkdocNode], line, true);
  const paragraphs = node.children.filter((child) => child.type === 'paragraph');
  if (paragraphs.length === 0) {
    if (node.children.length > 0) checkInline(node.children, line, true);
    else if (heading === undefined) creationError('INVALID_RUN_IN_PARAGRAPH', 'A run-in clause needs a heading or text.', node, line);
    return;
  }
  const other = node.children.find((child) => child.type !== 'paragraph');
  if (other) creationError('UNSUPPORTED_CREATION_SYNTAX', `{% run-in-paragraph %} may contain only one paragraph, not '${other.type}'.`, other);
  if (paragraphs.length > 1) creationError('INVALID_RUN_IN_PARAGRAPH', '{% run-in-paragraph %} holds one paragraph; start another run-in paragraph or a plain paragraph after it.', paragraphs[1], lineOf(paragraphs[1]));
  checkInline(paragraphs[0]!.children, lineOf(paragraphs[0]), true);
}

/**
 * The content of a `center`, `legend` or `paragraph-layout` block: one line of inline
 * text, or paragraphs of it and nothing else. A legend is never highlighted.
 */
function checkTextBlockContent(node: MarkdocNode, line: number | undefined): void {
  const highlight = node.tag !== 'legend';
  const paragraphs = node.children.filter((child) => child.type === 'paragraph');
  if (paragraphs.length === 0) {
    checkInline(node.children, line, highlight);
    return;
  }
  const other = node.children.find((child) => child.type !== 'paragraph');
  if (other) creationError('UNSUPPORTED_CREATION_SYNTAX', `{% ${node.tag} %} may contain only paragraphs, not '${other.type}'.`, other);
  for (const paragraph of paragraphs) independently(() => checkInline(paragraph.children, lineOf(paragraph), highlight));
}

/**
 * The text a `{% paragraph-layout %}` holds, line by line: no TAB may start a
 * line of it (after other indentation) or end one (before trailing
 * whitespace). Markdown strips a paragraph line's leading and trailing
 * whitespace, so such a TAB would vanish without a trace, and the round trip,
 * which reads the same parsed text, could not see it go. Only text counts:
 * what follows the opening tag on its line and what precedes the closing tag
 * on its line, so a TAB right after the opening tag (`%}<TAB>By:`) or right
 * before the closing tag (`By:<TAB>{% /paragraph-layout %}`) is kept, and one
 * beside a tag that stands alone on its line is no text at all. A TAB before
 * a hard break (`By:<TAB>\`) is kept too. A line holding only whitespace is
 * a blank line, which separates paragraphs whatever it holds. Lines end at
 * LF, CRLF or a lone CR, as Markdown reads them.
 */
function checkLineEdgeTabs(node: MarkdocNode): void {
  const lines = node.lines ?? [];
  if (lines.length === 0 || sourceLines.length === 0) return;
  // Markdoc gives a block's lines as [start, end) pairs: the opening tag starts the first, the closing tag ends the last.
  const first = Math.min(...lines);
  const last = Math.max(first, Math.max(...lines) - 1);
  for (let index = first; index <= last && index < sourceLines.length; index += 1) {
    let text = sourceLines[index]!;
    let keepsStart = false;
    let keepsEnd = false;
    if (index === first) {
      // The text after the opening tag on its line starts right at the tag, which Markdown does not trim.
      const opening = /^[ \t]*\{%-?[\s\S]*?-?%\}/u.exec(text);
      if (opening) {
        text = text.slice(opening[0].length);
        keepsStart = true;
      }
    }
    if (index === last) {
      // The text before the closing tag on its line ends right at the tag.
      const closing = /\{%-?\s*\/paragraph-layout\s*-?%\}[ \t]*$/u.exec(text);
      if (closing) {
        text = text.slice(0, closing.index);
        keepsEnd = true;
      }
    }
    if (text.trim() === '') continue;
    // The spaces and TABs at each end of the line, found by a linear scan.
    let lead = 0;
    while (lead < text.length && (text[lead] === ' ' || text[lead] === '\t')) lead += 1;
    let trail = text.length;
    while (trail > lead && (text[trail - 1] === ' ' || text[trail - 1] === '\t')) trail -= 1;
    const atStart = !keepsStart && text.slice(0, lead).includes('\t');
    const atEnd = !keepsEnd && text.slice(trail).includes('\t');
    if (!atStart && !atEnd) continue;
    creationError(
      'INVALID_PARAGRAPH_LAYOUT',
      `a TAB at the ${atStart ? 'start' : 'end'} of a line in {% paragraph-layout %} would be dropped, since Markdown strips the whitespace around a line; indent with spaces, write the TAB as &#9;, or put a TAB that ends a paragraph before the closing tag on the same line ({% paragraph-layout tabs="3.5 left underscore" %}By:<TAB>{% /paragraph-layout %}) or before a line break (By:<TAB>\\).`,
      node,
      index + 1,
    );
  }
}

/**
 * `{% paragraph-layout %}` attributes (`PARAGRAPH_LAYOUT_ATTRIBUTE_SPECS`), aliases
 * already renamed: at least one, each from its closed list or a flag set to
 * `true`, and a `style` the style profile defines. The paragraph's indents,
 * its own over its style's, never combine a first-line and a hanging indent,
 * and a hanging indent is no larger than the left indent, so the first line
 * never starts in the left margin. Every line starts before the right margin
 * of the profile's page ({@link indentTextWidthProblem}), so the paragraph
 * keeps some text width. A value outside its list fails with the
 * attribute's hint, and with its reading as OOXML where it has one.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.12
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.27
 */
function checkParagraphLayoutAttributes(node: MarkdocNode, line: number | undefined): void {
  const given = PARAGRAPH_LAYOUT_ATTRIBUTE_SPECS.filter((spec) => node.attributes[spec.name] !== undefined);
  if (given.length === 0) creationError('INVALID_PARAGRAPH_LAYOUT', `{% paragraph-layout %} needs at least one of ${orList(PARAGRAPH_LAYOUT_ATTRIBUTE_SPECS.map((spec) => spec.name))}.`, node, line);
  let style: CreationParagraphStyle | undefined;
  for (const spec of given) {
    const raw = node.attributes[spec.name];
    const name = writtenName(node, spec.name);
    if (spec.values === 'true-only') {
      if (raw !== true) {
        const spelled = writtenAttributeNames.get(node)?.get(spec.name) ?? spec.name;
        creationError('INVALID_PARAGRAPH_LAYOUT', `paragraph-layout ${name} must be true (written ${spelled}=true), got ${JSON.stringify(raw)}; ${spec.hint}.`, node, line);
      }
      continue;
    }
    if (spec.values === 'profile-style') {
      style = profileParagraphStyle(raw, spec, node, line);
      continue;
    }
    if (spec.values === 'tab-stops') {
      const stops = typeof raw === 'string' ? parseParagraphLayoutTabs(raw) : 'it is not a quoted list';
      if (typeof stops === 'string') creationError('INVALID_PARAGRAPH_LAYOUT', `paragraph-layout ${name}=${JSON.stringify(raw)} is not a list of tab stops: ${stops}; ${spec.hint}.`, node, line);
      continue;
    }
    const value = paragraphLayoutValue(raw);
    if (value === undefined || !spec.values.includes(value)) {
      const reading = value === undefined ? undefined : spec.ooxmlValue?.(value);
      creationError('INVALID_PARAGRAPH_LAYOUT', `paragraph-layout ${name} must be ${spec.valuesInWords ? `one of ${spec.valuesInWords}` : orList(spec.values.map((word) => `"${word}"`))}, got ${JSON.stringify(raw)}; ${spec.hint}${reading ? `; ${reading}` : ''}.`, node, line);
    }
  }
  const own = (attribute: string) => paragraphLayoutValue(node.attributes[attribute]);
  const styled = (inches: number | undefined) => (inches === undefined ? undefined : String(inches));
  const left = own('indent-left') ?? styled(style?.indentLeftIn);
  const firstLine = own('indent-first') ?? styled(style?.indentFirstIn);
  const hanging = own('indent-hanging') ?? styled(style?.indentHangingIn);
  const from = (attribute: string) => (own(attribute) === undefined ? ` (from style "${String(node.attributes.style)}")` : '');
  // w:ind's firstLine and hanging are mutually exclusive: one paragraph's first line moves one way or the other.
  if (hanging !== undefined && firstLine !== undefined) {
    creationError('INVALID_PARAGRAPH_LAYOUT', `paragraph-layout cannot combine indent-first${from('indent-first')} and indent-hanging${from('indent-hanging')}: the first line is indented one way or the other, not both.`, node, line);
  }
  if (hanging !== undefined && (left === undefined || Number(left) < Number(hanging))) {
    creationError('INVALID_PARAGRAPH_LAYOUT', `paragraph-layout indent-hanging="${hanging}"${from('indent-hanging')} needs an indent-left of at least "${hanging}"${left === undefined ? '' : `, not "${left}"${from('indent-left')}`}, so the first line does not start in the margin.`, node, line);
  }
  // An indent from the vocabulary can still reach the right margin of the profile's page (#1785).
  const noRoom = indentTextWidthProblem({ ...(left === undefined ? {} : { left: Number(left) }), ...(firstLine === undefined ? {} : { first: Number(firstLine) }) }, documentTextWidthTwips);
  if (noRoom) {
    const written = [left === undefined ? '' : `indent-left="${left}"${from('indent-left')}`, firstLine === undefined ? '' : `indent-first="${firstLine}"${from('indent-first')}`].filter(Boolean).join(' and ');
    creationError('INVALID_PARAGRAPH_LAYOUT', `paragraph-layout ${written}: ${noRoom}.`, node, line);
  }
}

/**
 * The profile paragraph style a `style` attribute names: a string naming one
 * of the style profile's `paragraphStyles`, exactly as the profile spells it.
 * A name the profile does not define fails with `UNKNOWN_PARAGRAPH_STYLE`,
 * naming the styles it does define (and the one meant, when only case
 * differs), before anything is built.
 */
function profileParagraphStyle(raw: unknown, spec: CreationAttributeSpec, node: MarkdocNode, line: number | undefined): CreationParagraphStyle {
  if (typeof raw !== 'string' || raw === '') creationError('INVALID_PARAGRAPH_LAYOUT', `paragraph-layout style must be a quoted style name, got ${JSON.stringify(raw)}; ${spec.hint}.`, node, line);
  const style = Object.hasOwn(profileParagraphStyles, raw) ? profileParagraphStyles[raw] : undefined;
  if (style) return style;
  const names = Object.keys(profileParagraphStyles);
  const meant = names.find((name) => name.toLowerCase() === raw.toLowerCase() || name.replace(/ /gu, '').toLowerCase() === raw.replace(/ /gu, '').toLowerCase());
  creationError(
    'UNKNOWN_PARAGRAPH_STYLE',
    names.length === 0
      ? `paragraph-layout style="${raw}" names no style: the style profile defines no paragraphStyles. Define it in the profile passed with --style-profile, such as {"paragraphStyles": {"${raw}": {"indentLeftIn": 0.5, "indentHangingIn": 0.5}}}.`
      : `paragraph-layout style="${raw}" is not a paragraph style the style profile defines${meant ? `; did you mean "${meant}"?` : ''}; it defines ${andList(names.map((name) => `"${name}"`))}.`,
    node,
    line,
  );
}

/**
 * A footnote body: one line of text, or paragraphs of text. Each paragraph
 * may hold inline formatting, `{% u %}`, `{% smallcaps %}`, `{% b %}`, `{% i %}`, `{% fill %}` and
 * `{% literal %}`, but not a list, table, heading, line break, or another
 * footnote.
 */
function checkFootnoteBlock(node: MarkdocNode, line: number | undefined): void {
  footnoteId(node, line);
  if (node.children.length === 0) creationError('INVALID_FOOTNOTE', '{% footnote %} needs text, such as {% footnote id="1" %}See Section 2.{% /footnote %}.', node, line);
  const blockForm = node.children.some((child) => child.type !== 'inline' && child.type !== 'text' && child.type !== 'tag' && child.type !== 'strong' && child.type !== 'em' && child.type !== 'softbreak' && child.type !== 'hardbreak');
  inFootnoteBody = true;
  try {
    if (!blockForm) {
      checkInline(node.children, line, true);
      return;
    }
    for (const child of node.children) {
      independently(() => {
        if (child.type === 'tag' && child.tag === 'footnote') creationError('NESTED_FOOTNOTE', 'A footnote cannot contain another footnote.', child);
        if (child.type !== 'paragraph') creationError('INVALID_FOOTNOTE', `A footnote may contain only paragraphs of text, not '${child.type === 'tag' ? `{% ${child.tag} %}` : child.type}'.`, child);
        if (soleInlineTag(child)?.tag === 'footnote') creationError('NESTED_FOOTNOTE', 'A footnote cannot contain another footnote.', child);
        checkInline(child.children, lineOf(child), true);
      });
    }
  } finally {
    inFootnoteBody = false;
  }
}

type FootnoteSite = { id: string; line?: number };

/**
 * Every `{% fnref %}` under `node`, in document order, with the line of its
 * nearest block. A reference refused where it sits (an id that is not a
 * non-empty string, inside literal text or a fill-in) is reported there once
 * and pairs with nothing; its id goes in `refused`, so its body is not
 * reported again as never referenced (#1746).
 */
function collectReferences(node: MarkdocNode, line: number | undefined, out: FootnoteSite[], refused: Set<string>): void {
  const here = lineOf(node) ?? line;
  if (node.type === 'tag' && node.tag === 'fnref' && hasFootnoteId(node)) {
    if (inlineTagChecks.get(node) === false) refused.add(String(node.attributes.id));
    else out.push({ id: String(node.attributes.id), ...(here === undefined ? {} : { line: here }) });
  }
  for (const child of node.children) collectReferences(child, here, out, refused);
}

/**
 * Pair every reference with exactly one body: each id has one `{% footnote %}`
 * block and one `{% fnref /%}`. Word gives every reference its own note, so a
 * reference reused for a second mark is an error, as is an unused body.
 */
function hasFootnoteId(node: MarkdocNode): boolean {
  const id = node.attributes.id;
  return typeof id === 'string' && id.trim() !== '';
}

function checkFootnotePairs(children: MarkdocNode[]): void {
  const bodies = new Map<string, FootnoteSite>();
  const references: FootnoteSite[] = [];
  const refused = new Set<string>();
  for (const node of children) {
    const tag = node.type === 'tag' ? node : soleInlineTag(node);
    if (tag?.tag === 'footnote') {
      if (!hasFootnoteId(tag)) continue;
      const id = String(tag.attributes.id);
      const at = lineOf(node);
      // A second body is reported, and the first stays the one references pair with.
      if (bodies.has(id)) independently(() => creationError('DUPLICATE_FOOTNOTE_ID', `Footnote id="${id}" is defined twice (first at line ${bodies.get(id)!.line ?? '?'}).`, undefined, at));
      else bodies.set(id, { id, ...(at === undefined ? {} : { line: at }) });
    } else {
      collectReferences(node, undefined, references, refused);
    }
  }
  const referenced = new Map<string, FootnoteSite>();
  for (const reference of references) {
    independently(() => {
      if (referenced.has(reference.id)) {
        creationError('DUPLICATE_FOOTNOTE_REFERENCE', `Footnote id="${reference.id}" is referenced twice (first at line ${referenced.get(reference.id)!.line ?? '?'}); each reference needs its own footnote.`, undefined, reference.line);
      }
      referenced.set(reference.id, reference);
      if (!bodies.has(reference.id)) {
        creationError('FOOTNOTE_REFERENCE_WITHOUT_BODY', `{% fnref id="${reference.id}" /%} has no {% footnote id="${reference.id}" %} body.`, undefined, reference.line);
      }
    });
  }
  // A source of footnote bodies alone has no body to reference them from: that is reported once, as a source
  // with no blocks (#1832), not again for each body.
  const onlyFootnotes = children.every((node) => (node.type === 'tag' ? node : soleInlineTag(node))?.tag === 'footnote');
  for (const body of bodies.values()) {
    if (!onlyFootnotes && !referenced.has(body.id) && !refused.has(body.id)) {
      independently(() => creationError('FOOTNOTE_BODY_WITHOUT_REFERENCE', `{% footnote id="${body.id}" %} is never referenced; add {% fnref id="${body.id}" /%} where its mark belongs.`, undefined, body.line));
    }
  }
}

/**
 * Markdoc's own parse errors (for example an unclosed tag, or a duplicate
 * attribute, where Markdoc keeps the last value) fail before anything else.
 * Notes to draft run this on the source tree before rewriting it, so a
 * malformed rationale cannot be removed or reclassified first (#1708).
 */
export function checkParseErrors(node: MarkdocNode): void {
  const error = node.errors?.[0];
  if (error) creationError('INVALID_CREATION_MARKDOC', `Markdoc error: ${error.message}.`, node);
  node.children.forEach(checkParseErrors);
}

/** Record each node's first Markdoc parse error under `children`, as {@link checkParseErrors} reports it; true when there was one. */
export function collectParseErrors(children: MarkdocNode[], errors: CreationErrorCollector): boolean {
  let found = false;
  const visit = (node: MarkdocNode): void => {
    const error = node.errors?.[0];
    if (error) {
      found = true;
      errors.check(() => creationError('INVALID_CREATION_MARKDOC', `Markdoc error: ${error.message}.`, node));
    }
    node.children.forEach(visit);
  };
  children.forEach(visit);
  return found;
}

/** Validate every top-level block of a parsed creation document. */
/**
 * Characters XML 1.0 cannot hold: the C0 controls other than tab, line feed
 * and carriage return. A source holding one would produce a document Word
 * refuses, and the verification walker uses some of them as private
 * stand-ins, so they are refused before anything else.
 */
const XML_INVALID_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u;

export function checkCreationSourceCharacters(source: string): void {
  const match = XML_INVALID_CONTROL.exec(source);
  if (!match) return;
  const line = source.slice(0, match.index).split('\n').length;
  const code = match[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0');
  creationError('INVALID_CHARACTER', `The source holds control character U+${code}, which a Word document cannot hold.`, undefined, line);
}

/** Options for {@link validateCreationAst} and {@link collectCreationAstErrors}. */
export type CreationAstValidationOptions = {
  source?: string;
  fillIns?: 'markup' | 'brackets';
  headingNumbers?: HeadingNumberScheme;
  /**
   * The frontmatter's `heading-numbers` line failed, so whether headings are
   * numbered is unknown: the checks that depend on it do not run, and the
   * error says so, rather than checking as if headings were unnumbered.
   */
  headingNumbersUnread?: boolean;
  paragraphStyles?: Readonly<Record<string, CreationParagraphStyle>>;
  /** The text width of the profile's page in twips (Letter less its margins); the default profile's when not given. */
  textWidthTwips?: number;
  /** The `headingFormats` levels whose label the style profile puts on a line of its own (`labelBreak: "line"`). */
  labelBreakLevels?: readonly HeadingFormatLevel[];
  /**
   * Receives every `{% xref /%}` the grammar accepted, where it sits and
   * against its target (#1746), so a check that runs before the grammar's can
   * read the grammar's verdict.
   */
  acceptedCrossReferences?: MarkdocNode[];
  /**
   * Ids two targets claim before validation sees them (a literal heading
   * number's generated id that is also written elsewhere; its error is
   * reported where it was found). A reference to one names no single target,
   * so it is not checked against either (#1746).
   */
  collidedIds?: ReadonlySet<string>;
};

/** Validate a parsed creation document, throwing every error found as one {@link CreationValidationError}. */
export function validateCreationAst(children: MarkdocNode[], options: CreationAstValidationOptions = {}): void {
  const errors = new CreationErrorCollector();
  collectCreationAstErrors(children, options, errors);
  errors.throwIfFailed();
}

/**
 * Record in `errors` every error the closed creation grammar finds in a
 * parsed document (#1746). Each top-level block, list item, table cell and
 * quoted or footnote paragraph is checked on its own, then each document-wide
 * rule: heading numbering and the run-in outline (each stopping at its first
 * error, since what follows depends on the numbering before it), the table of
 * contents, footnote pairs, and each id and cross-reference. A Markdoc parse
 * error leaves a tree the grammar cannot be checked on, so only the parse
 * errors are recorded then, with a note that the grammar checks did not run.
 * Returns the top-level blocks the grammar refused, so a later pass over the
 * block sequence does not read them as what they failed to be.
 */
export function collectCreationAstErrors(children: MarkdocNode[], options: CreationAstValidationOptions, errors: CreationErrorCollector): ReadonlySet<MarkdocNode> {
  const refusedBlocks = new Set<MarkdocNode>();
  withCollector(errors, () => {
    if (collectParseErrors(children, errors)) {
      errors.notRun(PARSE_ERRORS_NOT_RUN);
      return;
    }
    bracketFillIns = options.fillIns === 'brackets';
    sourceLines = options.source?.split(/\r\n|\r|\n/u) ?? [];
    profileParagraphStyles = options.paragraphStyles ?? {};
    documentTextWidthTwips = options.textWidthTwips ?? textWidthTwips(DEFAULT_CREATION_PROFILE);
    labelBreakLevels = new Set(options.headingNumbers ? options.labelBreakLevels ?? [] : []);
    inlineTagChecks = new WeakMap();
    acceptedCrossReferences = options.acceptedCrossReferences;
    try {
      validateBlocks(children, refusedBlocks);
      if (options.headingNumbersUnread) errors.notRun(HEADING_NUMBERS_NOT_RUN);
      else if (options.headingNumbers) errors.check(() => checkHeadingNumbering(children));
      errors.check(() => checkRunInParagraphs(children, options.headingNumbers));
      checkTableOfContents(children);
      checkFootnotePairs(children);
      checkCrossReferenceTargets(children, options.headingNumbers !== undefined, options.headingNumbersUnread === true, options.collidedIds);
    } finally {
      bracketFillIns = false;
      inFootnoteBody = false;
      profileParagraphStyles = {};
      documentTextWidthTwips = textWidthTwips(DEFAULT_CREATION_PROFILE);
      labelBreakLevels = new Set();
      sourceLines = [];
      inlineTagChecks = new WeakMap();
      acceptedCrossReferences = undefined;
    }
  });
  return refusedBlocks;
}

/** Said when a Markdoc parse error stops the grammar checks. */
export const PARSE_ERRORS_NOT_RUN = 'Markdoc could not parse the source, so the creation grammar checks did not run; fix the Markdoc errors and validate again to see any others.';
/** Said when the frontmatter's heading-numbers line failed. */
const HEADING_NUMBERS_NOT_RUN = 'heading-numbers could not be read, so the checks that depend on heading numbering (numbered headings, list starts under them, and the numbers cross-references show) did not run.';

/** Check every top-level block, each on its own (#1746): an error in one block never stops the next. */
function validateBlocks(children: MarkdocNode[], refused: Set<MarkdocNode>): void {
  for (const node of children) {
    if (!independently(() => validateBlock(node), lineOf(node))) refused.add(node);
  }
}

function validateBlock(node: MarkdocNode): void {
  const line = lineOf(node);
  switch (node.type) {
    case 'heading': {
      const level = Number(node.attributes.level);
      if (level < 1 || level > 3) creationError('UNSUPPORTED_HEADING_LEVEL', `Heading level ${level} is not supported; use #, ## or ###.`, node);
      checkInline(node.children, line, true);
      break;
    }
    case 'paragraph': {
      const tag = soleInlineTag(node);
      if (tag) checkBlockTag(tag, true, line);
      else checkInline(node.children, line, true);
      break;
    }
    case 'blockquote':
      for (const child of node.children) {
        independently(() => {
          if (child.type !== 'paragraph') creationError('UNSUPPORTED_CREATION_SYNTAX', `Quotes may contain only paragraphs, not '${child.type}'.`, child);
          checkInline(child.children, lineOf(child), true);
        });
      }
      break;
    case 'list':
      checkList(node, 0);
      break;
    case 'tag':
      checkBlockTag(node, true, line);
      break;
    default:
      creationError('UNSUPPORTED_CREATION_SYNTAX', `Unsupported block syntax '${node.type}'.`, node);
  }
}

/**
 * A canonical upper-case Roman numeral (I to MMMCMXCIX), as `upperRoman`
 * writes it, that ends a word: no letter, combining mark or digit of any
 * script follows it, so "Légal" and "Même" are words, not "L" and "M".
 */
const ROMAN_NUMERAL = '(?=[IVXLCDM])M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})(?![\\p{L}\\p{M}\\p{N}])';
/**
 * Heading text that already starts with the number the heading definition
 * generates, the word in any case ("ARTICLE IV", "Article IV", "Section 2.04": an Article
 * number, a period and two digits ending the number). Ordinary words after
 * "Article" ("Article Civil Rights", "Article Integrity") and statutory
 * references ("Section 409A", "Section 1.409A", "Section 1.409") are not.
 */
const GENERATED_HEADING_NUMBER: Record<number, RegExp> = {
  2: new RegExp(`^[Aa][Rr][Tt][Ii][Cc][Ll][Ee]\\s+${ROMAN_NUMERAL}`, 'u'),
  3: /^Section\s+(\d+\.\d+)(?![\p{L}\p{M}\p{N}]|\.\p{N})/iu,
};

/**
 * Whether "Section <typed>" at the start of the `section`th `###` heading of
 * Article `article` is a Section number in the heading definition's sense
 * (#1798), rather than heading text such as a regulation number. Two digits
 * after the point are the definition's own form. One digit is that form
 * without its zero ("Section 1.2"), read as a number when it names the
 * current Article. Three or more digits are read as a number only once the
 * Article's Sections number from 100, so "Section 1.409 Regulations" early in
 * an Article is text. The reader of literal numbers and the check for an
 * unreadable one share this rule.
 */
export function readsAsSectionNumber(typed: string, article: number, section: number): boolean {
  const [articlePart, sectionPart] = typed.split('.') as [string, string];
  if (sectionPart.length === 2) return true;
  if (sectionPart.length === 1) return articlePart === String(article);
  return section >= 100;
}

/**
 * With `heading-numbers` on, `##` and `###` headings are numbered and the
 * ordered lists under them are their clauses. A `###` needs a `##` before it
 * (a Section number names its Article). A heading may start with its own
 * number ("ARTICLE IV — ", "Section 4.02 "), which `resolveLiteralHeadingNumbers`
 * checks and removes before validation (#1798); one still starting with a
 * number in a form it cannot read is refused. The clauses restart at `(a)` under each heading, so
 * the first ordered list under a heading starts at `1.` and a later one
 * continues the previous list under the same heading: the numbers Word
 * shows then equal the markers (`3.` is `(c)`).
 *
 * Clauses may sit directly under an Article only when no Section of that
 * Article follows them. Word counts a clause paragraph that skips the
 * Section level as if the Section level were at its start value, so the
 * next Section would read "Section 1.02" with no 1.01 (evidence:
 * scripts/oracle/word/evidence/issue-1254-word-16.114.json, levels 0, 2, 1;
 * and issue-1250-word-16.114.json).
 */
function checkHeadingNumbering(children: MarkdocNode[]): void {
  let articles = 0;
  let sections = 0;
  let next: number | null = null;
  // Line of an ordered list placed directly under the current Article, before any of its Sections.
  let articleClauses: number | undefined | null = null;
  // Whether the current heading is an Article (`##`) rather than a Section.
  let inArticleScope = false;
  for (const node of children) {
    if (node.type === 'heading') {
      const level = Number(node.attributes.level);
      // Levels past ### are refused by the block check (UNSUPPORTED_HEADING_LEVEL) and number nothing.
      if (level < 2 || level > 3) continue;
      if (level === 3 && articles === 0) {
        creationError('HEADING_NUMBER_SKIPS_LEVEL', 'A ### heading is a Section of the ## Article before it (heading-numbers: legal); put a ## heading first.', node);
      }
      if (level === 3 && articleClauses !== null) {
        creationError(
          'SECTION_AFTER_ARTICLE_CLAUSES',
          `This Section follows clauses placed directly under its Article (line ${articleClauses ?? '?'}); Word counts those clauses as the Article's first Section, so this heading would read Section N.02, not N.01. Put the clauses under a ### Section.`,
          node,
        );
      }
      if (level === 2) {
        articles += 1;
        sections = 0;
      } else {
        sections += 1;
      }
      articleClauses = null;
      inArticleScope = level === 2;
      const text = node.children.map((child) => inlineText(child)).join('').trim();
      const generated = GENERATED_HEADING_NUMBER[level]!.exec(text);
      if (generated && (level === 2 || readsAsSectionNumber(generated[1]!, articles, sections))) {
        creationError(
          'DUPLICATE_HEADING_NUMBER',
          `Heading '${text.slice(0, 40)}' starts with a number heading-numbers gives it, in a form create cannot read; write only the heading text, or start the heading with its own number as plain text followed by the text: ${level === 2 ? '"ARTICLE IV — Title" (after the number an em dash, en dash or colon, a hyphen or period and a space, or a space)' : '"Section 4.02 Title" (a space after the number)'}.`,
          node,
        );
      }
      next = 1;
      continue;
    }
    if (node.type !== 'list' || node.attributes.ordered !== true || next === null) continue;
    if (inArticleScope && articleClauses === null) articleClauses = lineOf(node);
    const start = Number.isInteger(node.attributes.start) ? Number(node.attributes.start) : 1;
    if (start !== next) {
      creationError(
        'HEADING_LIST_START',
        `Under a numbered heading, clauses number (a), (b), … and restart at each heading, so this list must start at ${next}. (${next === 1 ? 'the first list under the heading' : 'continuing the list before it under the same heading'}), not ${start}.`,
        node,
      );
    }
    next = start + node.children.length;
  }
}

/** A top-level block's tag: a block tag, or a paragraph holding only one. */
function topLevelTag(node: MarkdocNode): MarkdocNode | undefined {
  return node.type === 'tag' ? node : soleInlineTag(node);
}

/**
 * Run-in paragraphs number as one outline: an article, its sections, their
 * clauses and the clauses' subclauses. Each level needs the level above it
 * since the last paragraph of that level, as Word counts it: a section's
 * number names its article, and a clause placed with no section in its
 * article would make Word and LibreOffice show different full numbers
 * ("2(a)" or "2.01(a)", #1250 evidence), so it is refused, as is a section
 * before any article. Run-in paragraphs are an outline of their own, so they
 * do not mix with numbered `##`/`###` headings.
 */
function checkRunInParagraphs(children: MarkdocNode[], headingNumbers: HeadingNumberScheme | undefined): void {
  const above: Record<RunInLevel, RunInLevel | null> = { article: null, section: 'article', clause: 'section', subclause: 'clause' };
  const seen = new Set<RunInLevel>();
  for (const node of children) {
    const tag = topLevelTag(node);
    if (tag?.tag !== 'run-in-paragraph') continue;
    if (headingNumbers) {
      creationError('RUN_IN_WITH_HEADING_NUMBERS', 'Run-in paragraphs number their own outline; drop frontmatter heading-numbers, or write the Articles and Sections as ## and ### headings (the style profile\'s headingFormats {"2": {"runIn": true}} runs each ### heading in to the paragraph after it).', node);
    }
    const level = tag.attributes.level as RunInLevel;
    // A level outside RUN_IN_LEVELS is refused by the tag check (INVALID_RUN_IN_PARAGRAPH) and takes no place in the outline.
    if (!(RUN_IN_LEVELS as readonly unknown[]).includes(level)) continue;
    const needs = above[level];
    if (needs && !seen.has(needs)) {
      creationError('RUN_IN_SKIPS_LEVEL', `A run-in ${level} follows a run-in ${needs}; put a {% run-in-paragraph level="${needs}" %} before it${needs === 'section' ? ' in this article' : needs === 'clause' ? ' in this section' : ''}.`, node);
    }
    // A level restarts the levels below it.
    for (const lower of RUN_IN_LEVELS.slice(RUN_IN_LEVELS.indexOf(level) + 1)) seen.delete(lower);
    seen.add(level);
  }
}

/** The plain text of a heading's inline content, as its table-of-contents entry shows it. */
function headingEntryText(node: MarkdocNode): string {
  return node.children.map((child) => inlineText(child)).join('').trim();
}

/**
 * A document has at most one `{% toc /%}`, and it lists at least one entry:
 * a `##` or `###` heading, a run-in article or section, or a `{% tc %}`
 * entry. With a table of contents, each heading and run-in heading becomes
 * an entry (a TC field), so its text must be one a TC instruction can
 * carry: no cross-reference, double quote or backslash.
 */
function checkTableOfContents(children: MarkdocNode[]): void {
  const tocs = children.filter((node) => topLevelTag(node)?.tag === 'toc');
  if (tocs.length === 0) return;
  for (const extra of tocs.slice(1)) {
    independently(() => creationError('DUPLICATE_TOC', `A document has one {% toc /%}; the first is at line ${lineOf(tocs[0]) ?? '?'}.`, extra));
  }
  let entries = 0;
  for (const node of children) {
    const tag = topLevelTag(node);
    if (node.type === 'heading' && Number(node.attributes.level) >= 2) {
      entries += 1;
      const text = headingEntryText(node);
      if (holdsTag(node, 'xref') || TOC_ENTRY_UNSUPPORTED_TEXT.test(text)) {
        independently(() => creationError('TOC_ENTRY_TEXT_UNSUPPORTED', `Heading '${text.slice(0, 40)}' is a table-of-contents entry, which cannot hold a cross-reference, double quote or backslash.`, node));
      }
    } else if (tag?.tag === 'run-in-paragraph' && RUN_IN_TOC_LEVEL[tag.attributes.level as RunInLevel] !== undefined) {
      entries += 1;
      if (TOC_ENTRY_UNSUPPORTED_TEXT.test(String(tag.attributes.heading))) {
        independently(() => creationError('TOC_ENTRY_TEXT_UNSUPPORTED', `Run-in heading '${String(tag.attributes.heading).slice(0, 40)}' is a table-of-contents entry, which cannot hold a double quote or backslash.`, node));
      }
    }
    if (holdsTag(node, 'tc')) entries += 1;
  }
  if (entries === 0) {
    independently(() => creationError('TOC_WITHOUT_ENTRIES', '{% toc /%} has nothing to list; add ## or ### headings, run-in articles or sections, or {% tc level=1 %}…{% /tc %} entries.', tocs[0]));
  }
}

/**
 * Where a target's number comes from: `headingNumbered` marks a numbered
 * heading, or an ordered list item under one, numbered by the heading
 * definition ("Section 1.01", "Section 1.01(a)"); `articleClause` marks such
 * an item directly under an Article, before any Section.
 */
type TargetSite = { kind: 'heading' | 'numbered' | 'bullet'; line?: number; headingNumbered?: true; articleClause?: true; runIn?: RunInLevel; node: MarkdocNode };

/** Which numbered heading a top-level block sits under, with `heading-numbers` on. */
type HeadingScope = 'none' | 'article' | 'section';

/**
 * Every `{% #id %}` target, keyed by id: a heading, or a list item of an
 * ordered (numbered) or bullet list. An id anywhere else fails with
 * ID_PLACEMENT; tag attributes named `id` (`fnref`, `footnote`) are not
 * targets.
 */
function collectTargets(node: MarkdocNode, ordered: boolean, line: number | undefined, out: Map<string, TargetSite>, scope: HeadingScope = 'none', refused = new Set<string>()): void {
  const here = lineOf(node) ?? line;
  // Each id is checked on its own (#1746). An id refused for its place or spelling is remembered, so a
  // cross-reference to it is not reported again as naming no target; a duplicate leaves the first in place.
  if (node.type === 'tag' && node.tag === 'run-in-paragraph' && node.attributes.id !== undefined) {
    // A run-in paragraph is numbered by the run-in definition: "2.", "2.01", "(a)", "(i)".
    const id = node.attributes.id;
    independently(() => {
      if (typeof id !== 'string' || !TARGET_ID_RE.test(id)) {
        refused.add(String(id));
        creationError('INVALID_ID', `Id '${String(id)}' must be lowercase kebab-case starting with a letter, such as purchase-price-adjustment.`, undefined, here);
      }
      const earlier = out.get(id);
      if (earlier) creationError('DUPLICATE_ID', `Id '${id}' is used twice (first at line ${earlier.line ?? '?'}).`, undefined, here);
      out.set(id, { kind: 'numbered', node, runIn: node.attributes.level as RunInLevel, ...(here === undefined ? {} : { line: here }) });
    });
  }
  const id = node.type === 'tag' || node.type === 'document' ? undefined : node.attributes.id;
  if (id !== undefined) {
    independently(() => {
      if (node.type !== 'heading' && node.type !== 'item') {
        refused.add(String(id));
        creationError('ID_PLACEMENT', `An id ({% #${String(id)} %}) may mark only a heading or a list item, not '${node.type}'.`, undefined, here);
      }
      if (typeof id !== 'string' || !TARGET_ID_RE.test(id)) {
        refused.add(String(id));
        creationError('INVALID_ID', `Id '${String(id)}' must be lowercase kebab-case starting with a letter, such as purchase-price-adjustment.`, undefined, here);
      }
      const earlier = out.get(id);
      if (earlier) creationError('DUPLICATE_ID', `Id '${id}' is used twice (first at line ${earlier.line ?? '?'}).`, undefined, here);
      const kind = node.type === 'heading' ? 'heading' : ordered ? 'numbered' : 'bullet';
      const numberedByHeading = scope !== 'none' && (kind === 'numbered' || (kind === 'heading' && Number(node.attributes.level) >= 2));
      out.set(id, {
        kind,
        node,
        ...(here === undefined ? {} : { line: here }),
        ...(numberedByHeading ? { headingNumbered: true as const } : {}),
        ...(numberedByHeading && kind === 'numbered' && scope === 'article' ? { articleClause: true as const } : {}),
      });
    });
  }
  const childOrdered = node.type === 'list' ? node.attributes.ordered === true : ordered;
  for (const child of node.children) collectTargets(child, childOrdered, here, out, scope, refused);
}

/** Every `{% xref /%}` under `node`, in document order, with the line of its nearest block. */
type CrossReferenceSite = { to: string; show?: string; number?: string; format?: string; line?: number; node: MarkdocNode; inFootnote?: true };

function collectCrossReferences(node: MarkdocNode, line: number | undefined, out: CrossReferenceSite[], inFootnote = false): void {
  const here = lineOf(node) ?? line;
  if (node.type === 'tag' && node.tag === 'xref') {
    const { show, number, format } = node.attributes;
    out.push({
      node,
      to: String(node.attributes.to),
      ...(show === undefined ? {} : { show: String(show) }),
      ...(number === undefined ? {} : { number: String(number) }),
      ...(format === undefined ? {} : { format: String(format) }),
      ...(here === undefined ? {} : { line: here }),
      ...(inFootnote ? { inFootnote: true as const } : {}),
    });
  }
  const footnote = inFootnote || (node.type === 'tag' && node.tag === 'footnote');
  for (const child of node.children) collectCrossReferences(child, here, out, footnote);
}

/**
 * Ids are unique and map to distinct Word bookmark names; every
 * `{% xref /%}` names an id that marks a numbered list item or, with
 * `heading-numbers`, a numbered heading. The title, unnumbered headings and
 * bullets carry no number, so Word would show "0" or a bullet glyph for
 * them. A number the heading definition gives already reads "Section 1.01"
 * or "ARTICLE I", so `format="section"` does not apply to it.
 *
 * A clause directly under an Article (no Section of the Article before it)
 * may be referenced only by its own number: its full number is
 * "ARTICLE III(a)" in Word but "Section 3.01(a)" in LibreOffice, which
 * recalculates the field and shows the Section level at its start value.
 */
/**
 * The content of a heading or list item that a text reference shows: the
 * item's own paragraph, without its nested lists.
 */
function targetContent(target: MarkdocNode): MarkdocNode[] {
  return target.type === 'item' ? target.children.filter((child) => child.type !== 'list') : target.children;
}

function holdsTag(node: MarkdocNode, tag: string): boolean {
  return (node.type === 'tag' && node.tag === tag) || node.children.some((child) => holdsTag(child, tag));
}

function holdsType(node: MarkdocNode, type: string): boolean {
  return node.type === type || node.children.some((child) => holdsType(child, type));
}

/**
 * A text reference shows its target's text, so any heading or list item may
 * be its target, numbered or not. The target may hold text, emphasis, fills
 * and footnote references (Word leaves the reference mark out of the
 * result) and small caps, in body text and in footnotes alike. A
 * cross-reference or a line break in it is refused, because what Word shows
 * for one inside a REF result is not measured, and a target without text
 * would show nothing.
 */
function checkTextReferenceTarget(reference: CrossReferenceSite, target: TargetSite): void {
  const content = targetContent(target.node);
  const fail = (why: string) => creationError(
    'XREF_TEXT_TARGET_UNSUPPORTED',
    `{% xref to="${reference.to}" show="text" /%} names a target (line ${target.line ?? '?'}) that ${why}.`,
    undefined,
    reference.line,
  );
  if (content.some((node) => holdsTag(node, 'xref'))) fail('holds a cross-reference; a text reference shows text only, so point it at a target without one');
  if (content.some((node) => holdsType(node, 'hardbreak'))) fail('holds a line break; a text reference shows one line of text');
  const level = target.kind === 'heading' ? HEADING_FORMAT_LEVELS[Number(target.node.attributes.level) - 2] : undefined;
  if (level !== undefined && labelBreakLevels.has(level)) {
    fail(`is a ${'#'.repeat(Number(target.node.attributes.level))} heading whose label the style profile puts on a line of its own (headingFormats labelBreak "line"), so its paragraph starts with a line break; a text reference shows one line of text, so refer to its number instead`);
  }
  const text = content.map((node) => inlineText(node).replace(/\[xref\]/gu, '')).join('');
  if (!text.trim()) fail('has no text to show');
}

/**
 * Where each relative reference sits, as Word and LibreOffice number it, for
 * the rules in {@link checkRelativeReference}. Word numbers a `\r` field
 * relative to the last paragraph of its target's own list (`w:numId`) at or
 * before the field; LibreOffice relative to the last paragraph of any list
 * sharing the target's definition. A field in a footnote shows the full
 * number in both (scripts/oracle/word/evidence/issue-1258-word-16.114.json).
 *
 * The ordered lists outside numbered headings share one definition. A list
 * continues the one before it when its first marker is the next number,
 * and otherwise restarts as a new Word list (`list-numbering.ts`), so each
 * chain of continuing lists is one Word list. Under numbered headings, the
 * headings and their clauses are one list of their own definition.
 */
type RelativeSites = {
  /** The chain of continuing ordered lists each target outside numbered headings belongs to, by id. */
  targetChain: Map<string, number>;
  /** Per relative xref: the chain of the last ordered list item outside numbered headings at or before it (undefined before the first). */
  chainAt: Map<MarkdocNode, number | undefined>;
  /** Relative xrefs in a footnote. */
  inFootnote: Set<MarkdocNode>;
  /** Per relative xref sitting in or after clauses directly under an Article (before the next heading): that run of clauses, counted from 0. */
  articleClauseRunAt: Map<MarkdocNode, number>;
  /** Per id of a clause directly under an Article: its run of clauses. */
  articleClauseRunOf: Map<string, number>;
};

function relativeSites(children: MarkdocNode[], headingNumbers: boolean): RelativeSites {
  const sites: RelativeSites = { targetChain: new Map(), chainAt: new Map(), inFootnote: new Set(), articleClauseRunAt: new Map(), articleClauseRunOf: new Map() };
  let headingsBegun = false;
  let chain: number | undefined;
  let chains = 0;
  let next: number | null = null;
  let articleScope = false;
  let articleClauses: number | null = null;
  let articleClauseRuns = 0;
  const ids = (node: MarkdocNode, out: string[] = []): string[] => {
    if (node.type !== 'tag' && node.type !== 'document' && typeof node.attributes.id === 'string') out.push(node.attributes.id);
    for (const child of node.children) ids(child, out);
    return out;
  };
  const relativeXrefs = (node: MarkdocNode, out: MarkdocNode[] = []): MarkdocNode[] => {
    if (node.type === 'tag' && node.tag === 'xref' && node.attributes.number === 'relative') out.push(node);
    for (const child of node.children) relativeXrefs(child, out);
    return out;
  };
  for (const node of children) {
    const footnote = (node.type === 'tag' ? node : soleInlineTag(node))?.tag === 'footnote';
    if (headingNumbers && node.type === 'heading' && Number(node.attributes.level) >= 2) {
      headingsBegun = true;
      articleScope = node.attributes.level === 2;
      articleClauses = null;
    }
    if (node.type === 'list' && node.attributes.ordered === true) {
      if (!headingsBegun) {
        const start = Number.isInteger(node.attributes.start) ? Number(node.attributes.start) : 1;
        if (next === null || start !== next) chain = chains++;
        next = start + node.children.length;
        for (const id of ids(node)) sites.targetChain.set(id, chain!);
      } else if (articleScope) {
        if (articleClauses === null) articleClauses = articleClauseRuns++;
        for (const id of ids(node)) sites.articleClauseRunOf.set(id, articleClauses);
      }
    }
    for (const xref of relativeXrefs(node)) {
      if (footnote) {
        sites.inFootnote.add(xref);
        continue;
      }
      sites.chainAt.set(xref, chain);
      if (articleClauses !== null) sites.articleClauseRunAt.set(xref, articleClauses);
    }
  }
  return sites;
}

/**
 * A relative reference shows what Word shows only where Word and LibreOffice
 * (which renders the PDF) agree and Word's result is measured:
 *
 * - to an item of an ordered list outside numbered headings, it must sit
 *   before every such list, or after an item of its target's own list with
 *   no other such list starting in between. Elsewhere Word numbers it
 *   relative to the target's list ("2(b)") and LibreOffice relative to the
 *   latest list ("(b)");
 * - to a clause directly under an Article, it must sit in or after that
 *   Article's clauses (before the next heading), where both drop the
 *   Article and the start-value Section level they share ("(b)"); elsewhere
 *   Word shows "ARTICLE II(b)" and LibreOffice "Section 2.01(b)", as for the
 *   full number (`XREF_FULL_NUMBER_UNDER_ARTICLE`).
 *
 * A reference to any other numbered heading or clause may sit anywhere in
 * the body, also in or after clauses directly under an Article: Word
 * compares the Section level there at its start value
 * (scripts/oracle/word/evidence/issue-1284-word-16.114.json), and from such
 * a position every other target either shares no level but its Article
 * (the Article heading itself) or sits in another Article, so both readers
 * show the same number.
 *
 * In a footnote a relative reference shows the full number, in both.
 */
function checkRelativeReference(reference: CrossReferenceSite, target: TargetSite, sites: RelativeSites): void {
  if (reference.number !== 'relative' || sites.inFootnote.has(reference.node)) return;
  if (target.headingNumbered) return;
  const own = sites.targetChain.get(reference.to);
  const at = sites.chainAt.get(reference.node);
  if (at !== undefined && at !== own) {
    creationError(
      'XREF_RELATIVE_ACROSS_LISTS',
      `{% xref to="${reference.to}" number="relative" /%} sits after a numbered list other than its target's (line ${target.line ?? '?'}); Word numbers it relative to the target's list and LibreOffice relative to the latest list, so they show different numbers. Use number="full".`,
      undefined,
      reference.line,
    );
  }
}

function checkCrossReferenceTargets(children: MarkdocNode[], headingNumbers = false, headingNumbersUnread = false, collidedIds: ReadonlySet<string> = new Set()): void {
  const targets = new Map<string, TargetSite>();
  const refused = new Set<string>(collidedIds);
  let scope: HeadingScope = 'none';
  for (const node of children) {
    if (headingNumbers && node.type === 'heading' && node.attributes.level === 2) scope = 'article';
    if (headingNumbers && node.type === 'heading' && node.attributes.level === 3) scope = 'section';
    collectTargets(node, false, undefined, targets, headingNumbers && node.type === 'heading' && Number(node.attributes.level) >= 2 ? 'section' : scope, refused);
  }
  independently(() => {
    try {
      bookmarkNamesForSlugs(targets.keys());
    } catch (error) {
      if (!(error instanceof BookmarkNameError)) throw error;
      creationError('ID_COLLISION', `${error.message}.`, undefined, targets.get(error.slugs.at(-1)!)?.line);
    }
  });
  const references: CrossReferenceSite[] = [];
  for (const node of children) collectCrossReferences(node, undefined, references);
  const sites = relativeSites(children, headingNumbers);
  for (const reference of references) {
    // A tag its own check refused is reported once, there; one with a malformed id names no target to look up.
    const tagCheck = inlineTagChecks.get(reference.node);
    if (tagCheck === false || !TARGET_ID_RE.test(reference.to) || refused.has(reference.to)) continue;
    const passed = independently(() => checkCrossReference(reference, targets.get(reference.to), sites, tagCheck === true, headingNumbersUnread));
    if (passed && tagCheck === true) acceptedCrossReferences?.push(reference.node);
  }
}

/**
 * One cross-reference against its target. A tag whose own check did not run
 * (an earlier error in its block ended that block's checks) is looked up only
 * for its target, since its other options are unchecked; with
 * `headingNumbersUnread`, the checks that depend on heading numbering do not
 * run.
 */
function checkCrossReference(reference: CrossReferenceSite, target: TargetSite | undefined, sites: RelativeSites, optionsChecked: boolean, headingNumbersUnread: boolean): void {
  if (!target) {
    creationError('XREF_UNKNOWN_ID', `{% xref to="${reference.to}" /%} names no {% #${reference.to} %} target.`, undefined, reference.line);
  }
  if (!optionsChecked) return;
  if (target.runIn && (reference.show === 'text' || reference.number === 'relative')) {
    creationError(
      'XREF_RUN_IN_FORM_UNSUPPORTED',
      reference.show === 'text'
        ? `{% xref to="${reference.to}" show="text" /%} names a run-in paragraph (line ${target.line ?? '?'}), whose text runs on past its heading into the body; refer to its number instead.`
        : `{% xref to="${reference.to}" number="relative" /%} names a run-in paragraph (line ${target.line ?? '?'}); use number="full" or number="paragraph".`,
      undefined,
      reference.line,
    );
  }
  if (reference.show === 'text') {
    checkTextReferenceTarget(reference, target);
    return;
  }
  if (headingNumbersUnread) return;
  if (target.kind !== 'numbered' && !target.headingNumbered) {
    creationError(
      'XREF_TARGET_NOT_NUMBERED',
      target.kind === 'heading'
        ? `{% xref to="${reference.to}" /%} names an unnumbered heading (line ${target.line ?? '?'}); number ## and ### headings with frontmatter heading-numbers: legal, or point it at a numbered list item.`
        : `{% xref to="${reference.to}" /%} names a bullet item (line ${target.line ?? '?'}), which has no number in a created document; point it at a numbered list item.`,
      undefined,
      reference.line,
    );
  }
  if (reference.number === 'bare' && !target.headingNumbered) {
    // Only a heading label ("Section 1.01", "ARTICLE II") has a word for `\t` to drop.
    creationError(
      'XREF_BARE_WITHOUT_LABEL_WORD',
      `{% xref to="${reference.to}" number="bare" /%} names ${target.runIn ? 'a run-in paragraph' : 'a list item'} (line ${target.line ?? '?'}), whose number ("2(b)", "2.01") has no word for number="bare" to drop; use number="full". number="bare" is for Articles, Sections and clauses under a Section numbered by heading-numbers: legal ("1.01" for "Section 1.01").`,
      undefined,
      reference.line,
    );
  }
  if (reference.number === 'bare' && target.articleClause) {
    // Word was checked for clauses under a Section ("1.02(b)", #1759), not for a clause directly under an Article.
    creationError(
      'XREF_BARE_CLAUSE_UNSUPPORTED',
      `{% xref to="${reference.to}" number="bare" /%} names a clause directly under an Article, before any Section (line ${target.line ?? '?'}); number="bare" is for Articles, Sections and clauses under a Section ("1.02(b)" for "Section 1.02(b)"), since Word's result for a clause under an Article is not verified. Use number="full" or number="paragraph".`,
      undefined,
      reference.line,
    );
  }
  if (target.headingNumbered && reference.format === 'section') {
    creationError(
      'INVALID_CROSS_REFERENCE',
      `{% xref to="${reference.to}" format="section" /%} names a target numbered by heading-numbers, whose number already reads "Section 1.01" or "ARTICLE I"; drop format="section".`,
      undefined,
      reference.line,
    );
  }
  const sameArticleClauses = reference.number === 'relative' && !sites.inFootnote.has(reference.node)
    && sites.articleClauseRunAt.get(reference.node) !== undefined
    && sites.articleClauseRunAt.get(reference.node) === sites.articleClauseRunOf.get(reference.to);
  if (target.articleClause && reference.number !== 'paragraph' && !sameArticleClauses) {
    creationError(
      'XREF_FULL_NUMBER_UNDER_ARTICLE',
      `{% xref to="${reference.to}"${reference.number === 'relative' ? ' number="relative"' : ''} /%} names a clause directly under an Article (line ${target.line ?? '?'}), whose full number Word shows as "ARTICLE I(a)" and LibreOffice as "Section 1.01(a)"; use number="paragraph"${reference.number === 'relative' ? ', or place the reference in or after that Article\'s clauses' : ''}, or put the clause under a ### Section.`,
      undefined,
      reference.line,
    );
  }
  checkRelativeReference(reference, target, sites);
}

import { FOOTNOTE_NUMBER_SEPARATORS, type DocumentDefaultsSpec, type FootnoteNumberSeparator, type ParagraphSpec, type RunProps, type StyleSpec } from '@usejunior/docx-core';
import { DocxMarkdocError } from '../errors.js';
import {
  PARAGRAPH_LAYOUT_ALIGNMENTS,
  PARAGRAPH_LAYOUT_FIRST_LINE_INDENTS,
  PARAGRAPH_LAYOUT_HANGING_INDENTS,
  PARAGRAPH_LAYOUT_INDENT_RANGE,
  PARAGRAPH_LAYOUT_LEFT_INDENTS,
  indentTextWidthProblem,
  type ParagraphLayoutAlignment,
  parseParagraphLayoutTabs,
  type ParagraphLayoutTabStop,
} from './layout-vocabulary.js';

/**
 * House style for created documents. Plain JSON; every field is optional and
 * merges over {@link DEFAULT_CREATION_PROFILE}.
 */
export type CreationProfile = {
  /** Typeface pinned on all four w:rFonts channels through document defaults. */
  font: string;
  sizePt: number;
  spacingAfterPt: number;
  /** Line spacing as a multiple of single spacing (1.15 = 115%). */
  lineSpacing: number;
  /** Uniform page margin in inches. */
  marginsIn: number;
  titleSizePt: number;
  /** Left tab stop for the signer date column, in inches from the margin. */
  signatureTabIn: number;
  signatureRuleEndIn?: number;
  signatureNameIndentIn?: number;
  /** Justify body, quote and list text. */
  justify: boolean;
  /** Footnote notes mode: the text that opens each note to draft's footnote; empty for none. */
  noteLeadIn: string;
  /** Footnote notes mode: how the lead-in is set (bold, italic, bold-italic or plain). */
  noteLeadInStyle: 'bold' | 'italic' | 'bold-italic' | 'plain';
  /**
   * Named paragraph styles the document declares in styles.xml, by style
   * name: `{% paragraph-layout style="Definition" %}` applies one through
   * `w:pStyle`, and a reader can apply it in Word. Absent when the profile
   * defines none. See {@link CreationParagraphStyle}.
   */
  paragraphStyles?: Readonly<Record<string, CreationParagraphStyle>>;
  /**
   * The character style of every number cross-reference: its name (default
   * "Cross Reference") and its underline. Absent when the profile defines
   * none, and the cross-references then carry no style. See
   * {@link CreationCrossReferenceStyle}.
   */
  crossReference?: CreationCrossReferenceStyle;
  /**
   * The formatting of the `##` (level 1) and `###` (level 2) headings, by
   * level: bold, italic, capitals, underline (of the heading text, of its
   * `heading-numbers: legal` label, or both), alignment, left and first-line
   * indents, and whether the heading runs in to the paragraph after it;
   * and the formatting of the `#` headings, `"title"` for the first (the
   * document title) and `"unnumbered"` for every later one (RECITALS, an
   * exhibit caption). Absent when the profile sets none, and the headings
   * then keep the house formatting. See {@link CreationHeadingFormat} and
   * {@link CreationTitleHeadingFormat}.
   */
  headingFormats?: CreationHeadingFormats;
  /**
   * The formatting of every footnote's text, the source's own
   * `{% footnote %}` notes and the notes to draft footnote notes mode makes
   * alike (they share Word's "footnote text" style): its size, the space
   * after each note paragraph, and what follows the note's number. Absent
   * when the profile sets none, and the notes then keep the house formatting
   * (10 pt, no space after, a space after the number). See
   * {@link CreationFootnoteFormat}.
   */
  footnoteFormat?: CreationFootnoteFormat;
  /**
   * How create sets the characters of the text: `smartQuotes: true` turns
   * the source's straight quotes into curly ones (#1801). Absent when the
   * profile sets none, and the text is written as typed. See
   * {@link CreationTypography}.
   */
  typography?: CreationTypography;
  /**
   * How `**…**` (strong) and `*…*` (emphasis) format their text (#1801): each
   * names only the keys it changes from its default (strong sets bold,
   * emphasis sets italic). Absent when the profile changes neither. See
   * {@link CreationEmphasisFormats}.
   */
  emphasisFormats?: CreationEmphasisFormats;
};

/**
 * A profile's `typography`: `smartQuotes`, when true, curls each straight
 * `"` and `'` in the source's text by the rule of `smart-quotes.ts` (Word's
 * AutoFormat rule: opening after the start of the text, white space, an
 * opening bracket or a dash, closing otherwise). False or absent writes the
 * text as typed.
 */
export type CreationTypography = { smartQuotes?: boolean };

/** The keys a profile's `typography` admits. */
export const TYPOGRAPHY_KEYS = ['smartQuotes'] as const;

/**
 * One emphasis format: `bold` and `italic` (true or false) and `underline`
 * (`"single"` or `"none"`), each replacing that key of the formatting the text
 * already has. A key left out keeps it.
 */
export type CreationEmphasisFormat = { bold?: boolean; italic?: boolean; underline?: 'single' | 'none' };

/**
 * A profile's `emphasisFormats`: `strong` changes how `**…**` formats its
 * text from the default `{"bold": true}`, and `emphasis` how `*…*` does from
 * the default `{"italic": true}`. Each keeps the default's keys it does not
 * name, so `{"strong": {"underline": "single"}}` makes strong bold and
 * underlined. `***…***` is emphasis wrapping strong: emphasis's keys apply,
 * then strong's, so strong wins a key both name. `strongEmphasis` sets how
 * `***…***` formats its text where strong and emphasis cover the same text (an
 * emphasis whose only child is a strong, or the reverse): its keys replace
 * those of that combined result, so `{"strongEmphasis": {"bold": false,
 * "italic": false, "underline": "single"}}` makes it underlined only. Partial
 * nesting such as `*a **b** c*` keeps the combined result. `{% b %}` and
 * `{% i %}` always set bold and italic, whatever these say.
 */
export type CreationEmphasisFormats = { strong?: CreationEmphasisFormat; emphasis?: CreationEmphasisFormat; strongEmphasis?: CreationEmphasisFormat };

/** The kinds of emphasis `emphasisFormats` admits, and the keys and values of each. */
export const EMPHASIS_FORMAT_KINDS = ['strong', 'emphasis', 'strongEmphasis'] as const;
export const EMPHASIS_FORMAT_KEYS = ['bold', 'italic', 'underline'] as const;
export const EMPHASIS_FORMAT_UNDERLINES = ['single', 'none'] as const;

/** Each kind's default: the key it sets, which a profile naming it with the same value leaves as it was. */
export const DEFAULT_EMPHASIS_FORMAT: Readonly<Record<'strong' | 'emphasis', { key: 'bold' | 'italic' }>> = { strong: { key: 'bold' }, emphasis: { key: 'italic' } };

/**
 * The formats strong and emphasis render with under `profile`: each default
 * with the profile's keys over it; and `strongEmphasis` as the profile sets
 * it, absent when it does not.
 */
export function emphasisFormatsOf(profile: { emphasisFormats?: CreationEmphasisFormats } | undefined): { strong: CreationEmphasisFormat; emphasis: CreationEmphasisFormat; strongEmphasis?: CreationEmphasisFormat } {
  const strongEmphasis = profile?.emphasisFormats?.strongEmphasis;
  return {
    strong: { bold: true, ...profile?.emphasisFormats?.strong },
    emphasis: { italic: true, ...profile?.emphasisFormats?.emphasis },
    ...(strongEmphasis ? { strongEmphasis } : {}),
  };
}

/**
 * What follows a footnote's number at the start of its text: a space (the
 * house default, as Word writes it), a tab (the text starts at the next tab
 * stop, half an inch in), or nothing.
 */
export const FOOTNOTE_FORMAT_NUMBER_SEPARATORS = FOOTNOTE_NUMBER_SEPARATORS;
export type FootnoteFormatNumberSeparator = FootnoteNumberSeparator;

/**
 * A profile's `footnoteFormat`, in the profile's text-format vocabulary
 * (see {@link resolveTextFormat}): `sizePt`, the size of the note text in
 * points, and `spacingAfterPt`, the space after each note paragraph in
 * points, as `spacingAfterPt` is for the whole document and for a named
 * paragraph style, both written to the "footnote text" style
 * (`FootnoteText`), which stays single-spaced; and `numberSeparator`
 * ({@link FOOTNOTE_FORMAT_NUMBER_SEPARATORS}), what follows the number at the
 * start of each note. An omitted key keeps the house value. It covers every
 * footnote of the document: the source's `{% footnote %}` notes and, under
 * `--notes footnotes`, the notes to draft, whose lead-in `noteLeadIn` and
 * `noteLeadInStyle` still set.
 */
export type CreationFootnoteFormat = {
  sizePt?: number;
  spacingAfterPt?: number;
  numberSeparator?: FootnoteFormatNumberSeparator;
};

/**
 * The house footnote text: docx-core's built-in "footnote text" style,
 * Word's own (10 pt, single-spaced, no space after), and a space after the
 * number. A profile's `footnoteFormat` overrides it key by key.
 */
export const HOUSE_FOOTNOTE_FORMAT: Readonly<Required<CreationFootnoteFormat>> = Object.freeze({ sizePt: 10, spacingAfterPt: 0, numberSeparator: 'space' });

/**
 * The numbered heading levels of a profile's `headingFormats`: `"1"` is a
 * `##` heading (an Article, style Heading1), `"2"` a `###` (a Section,
 * style Heading2). Emission and the certificate map each to its heading
 * style and its legal numbering level; the `#` headings' keys
 * ({@link TITLE_HEADING_KINDS}) sit beside them and are styles only.
 */
export const HEADING_FORMAT_LEVELS = ['1', '2'] as const;
export type HeadingFormatLevel = (typeof HEADING_FORMAT_LEVELS)[number];

/**
 * The `#` heading keys of a profile's `headingFormats` (#1796): `"title"`
 * formats the first `#` heading of the source, the document title (style
 * Title), and `"unnumbered"` every later `#` heading (style Unnumbered
 * Heading, based on Title), such as RECITALS, AGREEMENT or an exhibit
 * caption. A `#` heading is never numbered, so these keys format a style
 * only: they admit no key that places or runs in a numbering label.
 */
export const TITLE_HEADING_KINDS = ['title', 'unnumbered'] as const;
export type TitleHeadingKind = (typeof TITLE_HEADING_KINDS)[number];

/** Every key a profile's `headingFormats` admits: the numbered levels, then the `#` heading kinds. */
export const HEADING_FORMATS_KEYS = [...HEADING_FORMAT_LEVELS, ...TITLE_HEADING_KINDS] as const;

/**
 * Where a heading level's underline falls: on the heading text only
 * (`"text"`), on its numbering label only (`"label"`, the live "Section
 * 1.01" of `heading-numbers: legal`), on both, or on neither (`"none"`, the
 * house default).
 */
export const HEADING_FORMAT_UNDERLINES = ['none', 'text', 'label', 'both'] as const;
export type HeadingFormatUnderline = (typeof HEADING_FORMAT_UNDERLINES)[number];

/**
 * What follows a heading level's `heading-numbers: legal` label: the house
 * space (or a run-in level's tab) on the same line (`"none"`, the default),
 * or a line break (`"line"`), so the label stands on a line of its own and
 * the heading text starts on the next line of the same paragraph.
 */
export const HEADING_FORMAT_LABEL_BREAKS = ['none', 'line'] as const;
export type HeadingFormatLabelBreak = (typeof HEADING_FORMAT_LABEL_BREAKS)[number];

/**
 * One heading level of a profile's `headingFormats`. `bold`, `italic` and
 * `caps` (shown in capitals, `w:caps`) are flags of the heading's paragraph
 * style, so the numbering label shows them too; an omitted flag keeps the
 * house value (level 1 bold, level 2 bold italic, neither in capitals).
 * `underline` places a single underline ({@link HeadingFormatUnderline}):
 * on the text through the style, and on or off the label through the
 * numbering level's own run properties, which Word applies over the
 * paragraph style's. `align` takes the words of `{% paragraph-layout %}`.
 * `indentLeftIn` and `indentFirstIn` take its closed lists of inches
 * (`indent-left`, `indent-first`): the heading paragraph's left and
 * first-line indents, written to the heading style and to the legal heading
 * level, so the label starts there.
 *
 * `runIn: true` runs each heading of the level in to the paragraph after
 * it (#1782): the heading text, a period unless it ends in punctuation, a
 * space, then that paragraph's text, in one paragraph that keeps the
 * heading's style, its live number and its bookmark. The label is followed
 * by a tab (`w:suff`), and the level takes the body's alignment unless it
 * sets `align`. A heading that cannot run in (one followed by anything but a
 * plain paragraph, or the target of a text cross-reference) stands alone,
 * with a `RUN_IN_HEADING_STANDS_ALONE` warning.
 *
 * `labelBreak: "line"` puts the level's numbering label on a line of its
 * own (#1783), the traditional "ARTICLE VII" over its title: the numbering
 * level's suffix becomes nothing (`w:suff w:val="nothing"`) and the heading
 * paragraph starts with a line break (`w:br`), so the heading text starts on
 * the next line of the same paragraph, which keeps one style, one number,
 * one bookmark and one table-of-contents entry. The entry reads as before,
 * the label, a space and the heading text, with no break. A Word numbering
 * suffix cannot hold a break, hence the break in the paragraph. It has
 * effect only where the source numbers its headings (`heading-numbers:
 * legal`), and a level cannot set it with `runIn: true`, whose label must be
 * followed by its heading on the same line.
 */
export type CreationHeadingFormat = {
  bold?: boolean;
  italic?: boolean;
  caps?: boolean;
  underline?: HeadingFormatUnderline;
  align?: ParagraphLayoutAlignment;
  indentLeftIn?: number;
  indentFirstIn?: number;
  runIn?: boolean;
  labelBreak?: HeadingFormatLabelBreak;
};

/**
 * The formatting of the `#` headings of one kind ({@link TitleHeadingKind})
 * in a profile's `headingFormats`: the text-format keys
 * ({@link resolveTextFormat}: `sizePt`, `spacingAfterPt`), the run flags
 * `bold`, `italic` and `caps` of a numbered level, `underline` `"single"`
 * or `"none"` (a `#` heading has no label, so its text takes the whole
 * underline, as the cross-reference style's does), and `align` in the words
 * of `{% paragraph-layout %}`. Each goes on the kind's paragraph style.
 * An omitted key keeps the house title's value (bold, centred, at
 * `titleSizePt`, the body's space after) for `"title"`, and the title's
 * value for `"unnumbered"`, whose style is based on Title.
 */
export type CreationTitleHeadingFormat = {
  sizePt?: number;
  spacingAfterPt?: number;
  bold?: boolean;
  italic?: boolean;
  caps?: boolean;
  underline?: TitleHeadingUnderline;
  align?: ParagraphLayoutAlignment;
};

/** The underline of a `#` heading's text: a single underline or none, as the cross-reference style takes it. */
export const TITLE_HEADING_UNDERLINES = ['single', 'none'] as const;
export type TitleHeadingUnderline = (typeof TITLE_HEADING_UNDERLINES)[number];

export type CreationHeadingFormats = Readonly<Partial<Record<HeadingFormatLevel, CreationHeadingFormat>> & Partial<Record<TitleHeadingKind, CreationTitleHeadingFormat>>>;

/**
 * The character style a profile's `crossReference` defines: written to
 * styles.xml under `styleName` (style ID: the name without its spaces), with
 * a single underline (`underline: "single"`, the default) or none
 * (`"none"`: the style carries no run properties, so a reader can still
 * restyle every cross-reference at once in Word). Applied through
 * `w:rStyle` to every run of each number `{% xref %}`'s REF field and to the
 * "Section " a `format="section"` reference, or the label and space a bare
 * number's `label` (#1780), writes before it, in the body and in footnotes,
 * unless the tag says `style="none"`.
 */
export type CreationCrossReferenceStyle = {
  styleName: string;
  underline: CrossReferenceUnderline;
  /** Include the typed label and space in the style of automatically linked references. */
  styleAutoLabel?: boolean;
};

/** The underline a profile's cross-reference style takes. */
export const CROSS_REFERENCE_UNDERLINES = ['single', 'none'] as const;
export type CrossReferenceUnderline = (typeof CROSS_REFERENCE_UNDERLINES)[number];

/** The name of a profile's cross-reference style when `crossReference` gives no `styleName`. */
export const DEFAULT_CROSS_REFERENCE_STYLE_NAME = 'Cross Reference';

/**
 * One named paragraph style of a style profile, in the vocabulary of
 * `{% paragraph-layout %}`: `align` takes its words, and the indents its
 * closed lists of inches (`indentLeftIn` is `indent-left`, `indentFirstIn`
 * `indent-first`, `indentHangingIn` `indent-hanging`), under the same rules
 * (a hanging indent at most the left indent, never with a first-line
 * indent). `tabs` takes the tag's list of tab stops (`"6.5 right dot"`), and a
 * paragraph's own `tabs` add to it. `keepWithNext` and `keepLines` are its flags. Spacing before and
 * after is in points, as `spacingAfterPt` is for the whole document.
 * `basedOn` is `"Body Text"` (the default: the house body style, so the
 * style keeps the body's alignment and spacing unless it sets its own) or
 * `"Normal"`.
 */
export type CreationParagraphStyle = {
  basedOn?: ParagraphStyleParent;
  align?: ParagraphLayoutAlignment;
  indentLeftIn?: number;
  indentFirstIn?: number;
  indentHangingIn?: number;
  /** Its tab stops, parsed from the profile's `tabs` string. */
  tabs?: readonly ParagraphLayoutTabStop[];
  spacingBeforePt?: number;
  spacingAfterPt?: number;
  keepWithNext?: boolean;
  keepLines?: boolean;
};

export const DEFAULT_CREATION_PROFILE: Readonly<CreationProfile> = Object.freeze({
  font: 'Times New Roman',
  sizePt: 11,
  spacingAfterPt: 8,
  lineSpacing: 1.15,
  marginsIn: 1,
  titleSizePt: 14,
  signatureTabIn: 4.25,
  justify: true,
  noteLeadIn: 'Note to Draft:',
  noteLeadInStyle: 'bold',
});

/** US Letter width in twips; created documents use Letter portrait. */
export const PAGE_WIDTH_TWIPS = 12240;
export const PAGE_HEIGHT_TWIPS = 15840;
export const SIGNATURE_LINE = '_'.repeat(30);
export const FIRST_SIGNER_BEFORE_PT = 42;
export const NEXT_SIGNER_BEFORE_PT = 30;
export const LEGEND_BEFORE_PT = 24;
export const HEADING_BEFORE_PT = 10;
export const QUOTE_INDENT_TWIPS = 720;

const POSITIVE_KEYS = ['sizePt', 'lineSpacing', 'titleSizePt'] as const;
/** Profile keys that are not scalars of the house style, so they have no default. */
const OPTIONAL_KEYS = ['signatureRuleEndIn', 'signatureNameIndentIn', 'paragraphStyles', 'crossReference', 'headingFormats', 'footnoteFormat', 'typography', 'emphasisFormats'] as const;
const NON_NEGATIVE_KEYS = ['spacingAfterPt', 'marginsIn', 'signatureTabIn'] as const;

export const twipsFromPt = (pt: number): number => Math.round(pt * 20);
export const twipsFromIn = (inches: number): number => Math.round(inches * 1440);

/** Validate a JSON profile and merge it over the default house style. */
export function resolveCreationProfile(input?: unknown): CreationProfile {
  if (input === undefined) return { ...DEFAULT_CREATION_PROFILE };
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', 'Creation profile must be a JSON object.');
  }
  const known = new Set<string>([...Object.keys(DEFAULT_CREATION_PROFILE), ...OPTIONAL_KEYS]);
  for (const key of Object.keys(input)) {
    if (!known.has(key)) throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `Unknown creation profile key '${key}'.`);
  }
  const profile = { ...DEFAULT_CREATION_PROFILE, ...(input as Partial<CreationProfile>) };
  if (typeof profile.font !== 'string' || !profile.font.trim()) {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', 'font must be a non-empty typeface name.');
  }
  for (const key of POSITIVE_KEYS) {
    if (typeof profile[key] !== 'number' || !Number.isFinite(profile[key]) || profile[key] <= 0) {
      throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${key} must be a positive number.`);
    }
  }
  for (const key of NON_NEGATIVE_KEYS) {
    if (typeof profile[key] !== 'number' || !Number.isFinite(profile[key]) || profile[key] < 0) {
      throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${key} must be a non-negative number.`);
    }
  }
  if (typeof profile.justify !== 'boolean') throw new DocxMarkdocError('INVALID_CREATION_PROFILE', 'justify must be a boolean.');
  if (typeof profile.noteLeadIn !== 'string' || /[\u0000-\u001f]/u.test(profile.noteLeadIn) || profile.noteLeadIn !== profile.noteLeadIn.trim()) {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', 'noteLeadIn must be one line of text without leading or trailing spaces (empty for no lead-in).');
  }
  if (!['bold', 'italic', 'bold-italic', 'plain'].includes(profile.noteLeadInStyle)) {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', 'noteLeadInStyle must be bold, italic, bold-italic or plain.');
  }
  if (2 * twipsFromIn(profile.marginsIn) >= PAGE_WIDTH_TWIPS) {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', 'marginsIn leaves no text width on a Letter page.');
  }
  for (const key of ['signatureRuleEndIn', 'signatureNameIndentIn'] as const) {
    if (key in profile) profile[key] = profileInches(profile[key], key, PARAGRAPH_LAYOUT_LEFT_INDENTS);
  }
  // Style names and IDs share one namespace across paragraph and character styles.
  const taken = new Set<string>();
  if ('paragraphStyles' in profile) {
    const paragraphStyles = resolveParagraphStyles(profile.paragraphStyles, taken, textWidthTwips(profile));
    if (paragraphStyles === undefined) delete profile.paragraphStyles;
    else profile.paragraphStyles = paragraphStyles;
  }
  if ('crossReference' in profile) profile.crossReference = resolveCrossReferenceStyle(profile.crossReference, taken);
  if ('headingFormats' in profile) {
    const headingFormats = resolveHeadingFormats(profile.headingFormats, textWidthTwips(profile));
    if (headingFormats === undefined) delete profile.headingFormats;
    else profile.headingFormats = headingFormats;
    // The title's size is set in one place: two different sizes are a conflict, not a precedence. The resolved
    // profile carries the size in both, so resolving it again finds them equal.
    const titleSize = headingFormats?.title?.sizePt;
    if (titleSize !== undefined) {
      if ('titleSizePt' in input && profile.titleSizePt !== titleSize) {
        throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `titleSizePt ${profile.titleSizePt} and headingFormats.title.sizePt ${titleSize} both set the document title's size; keep one of them.`);
      }
      profile.titleSizePt = titleSize;
    }
  }
  if ('footnoteFormat' in profile) {
    const footnoteFormat = resolveFootnoteFormat(profile.footnoteFormat);
    if (footnoteFormat === undefined) delete profile.footnoteFormat;
    else profile.footnoteFormat = footnoteFormat;
  }
  if ('typography' in profile) {
    const typography = resolveTypography(profile.typography);
    if (typography === undefined) delete profile.typography;
    else profile.typography = typography;
  }
  if ('emphasisFormats' in profile) {
    const emphasisFormats = resolveEmphasisFormats(profile.emphasisFormats);
    if (emphasisFormats === undefined) delete profile.emphasisFormats;
    else profile.emphasisFormats = emphasisFormats;
  }
  return profile;
}

/**
 * Validate a profile's `emphasisFormats`: an object of `strong` and
 * `emphasis`, each an object of `bold` and `italic` (booleans) and `underline`
 * (`"single"` or `"none"`). Any other key or value, an explicit `null`
 * included, fails. A key equal to its kind's default (`strong.bold: true`,
 * `emphasis.italic: true`) is dropped, and so is a `strongEmphasis` key equal
 * to what strong and emphasis already combine to, in either nesting order;
 * a kind or the whole setting left empty is dropped too, so a profile that
 * changes nothing resolves as one without the key.
 */
function resolveEmphasisFormats(input: unknown): CreationEmphasisFormats | undefined {
  const example = '{"strong": {"bold": false, "underline": "single"}}';
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `emphasisFormats must be an object, such as ${example}.`);
  }
  const out: CreationEmphasisFormats = {};
  for (const [kind, value] of Object.entries(input as Record<string, unknown>)) {
    if (!(EMPHASIS_FORMAT_KINDS as readonly string[]).includes(kind)) {
      throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `emphasisFormats has unknown key '${kind}'; it admits ${EMPHASIS_FORMAT_KINDS.join(', ')}.`);
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `emphasisFormats.${kind} must be an object of bold, italic and underline, such as {"bold": false, "underline": "single"}.`);
    }
    const format: CreationEmphasisFormat = {};
    for (const [key, setting] of Object.entries(value as Record<string, unknown>)) {
      if (!(EMPHASIS_FORMAT_KEYS as readonly string[]).includes(key)) {
        throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `emphasisFormats.${kind} has unknown key '${key}'; it admits ${EMPHASIS_FORMAT_KEYS.join(', ')}.`);
      }
      if (key === 'underline') {
        if (!(EMPHASIS_FORMAT_UNDERLINES as readonly unknown[]).includes(setting)) {
          throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `emphasisFormats.${kind}.underline must be one of ${EMPHASIS_FORMAT_UNDERLINES.map((u) => `"${u}"`).join(', ')}, got ${JSON.stringify(setting)}.`);
        }
        format.underline = setting as 'single' | 'none';
        continue;
      }
      if (typeof setting !== 'boolean') {
        throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `emphasisFormats.${kind}.${key} must be true or false, got ${JSON.stringify(setting)}.`);
      }
      // The kind's own key at its default value changes nothing.
      if (kind !== 'strongEmphasis' && key === DEFAULT_EMPHASIS_FORMAT[kind as 'strong' | 'emphasis'].key && setting) continue;
      format[key as 'bold' | 'italic'] = setting;
    }
    if (Object.keys(format).length > 0) out[kind as (typeof EMPHASIS_FORMAT_KINDS)[number]] = format;
  }
  if (out.strongEmphasis) {
    // A strongEmphasis key equal to the combined result, whichever of strong and emphasis is outer, changes nothing.
    const { strong, emphasis } = emphasisFormatsOf({ emphasisFormats: out });
    const format: CreationEmphasisFormat = {};
    for (const key of EMPHASIS_FORMAT_KEYS) {
      const setting = out.strongEmphasis[key];
      if (setting === undefined) continue;
      const strongWins = strong[key] ?? emphasis[key];
      const emphasisWins = emphasis[key] ?? strong[key];
      if (strongWins === setting && emphasisWins === setting) continue;
      (format as Record<string, unknown>)[key] = setting;
    }
    if (Object.keys(format).length > 0) out.strongEmphasis = format;
    else delete out.strongEmphasis;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Validate a profile's `typography`: an object whose only key is
 * `smartQuotes`, a boolean. Any other key or value, an explicit `null`
 * included, fails. Undefined for an empty object and for
 * `smartQuotes: false`, the default.
 */
function resolveTypography(input: unknown): CreationTypography | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', 'typography must be an object, such as {"smartQuotes": true}.');
  }
  const definition = input as Record<string, unknown>;
  for (const key of Object.keys(definition)) {
    if (!(TYPOGRAPHY_KEYS as readonly string[]).includes(key)) {
      throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `typography has unknown key '${key}'; it admits ${TYPOGRAPHY_KEYS.join(', ')}.`);
    }
  }
  if (!('smartQuotes' in definition)) return undefined;
  if (typeof definition.smartQuotes !== 'boolean') {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `typography.smartQuotes must be true or false, got ${JSON.stringify(definition.smartQuotes)}.`);
  }
  // Off is the default: the resolved profile, and so the certificate, is the same as without the key.
  return definition.smartQuotes ? { smartQuotes: true } : undefined;
}

export function textWidthTwips(profile: CreationProfile): number {
  return PAGE_WIDTH_TWIPS - 2 * twipsFromIn(profile.marginsIn);
}

/** Document defaults: the house font, size and paragraph spacing, declared once. */
export function creationDefaults(profile: CreationProfile): DocumentDefaultsSpec {
  return {
    run: { font: profile.font, sizePt: profile.sizePt },
    paragraph: {
      spacing: { afterTwips: twipsFromPt(profile.spacingAfterPt), lineTwips: Math.round(240 * profile.lineSpacing), lineRule: 'auto' },
    },
  };
}

/** Style IDs the lowering references; every one is declared by {@link creationStyles}. */
export const CREATION_STYLE = {
  title: 'Title',
  /** Every `#` heading after the first, when the profile sets `headingFormats.unnumbered` (#1796). */
  unnumberedHeading: 'UnnumberedHeading',
  heading1: 'Heading1',
  heading2: 'Heading2',
  body: 'BodyText',
  quote: 'Quote',
  centered: 'Centered',
  legend: 'Legend',
  signature: 'Signature',
  list: 'ListParagraph',
  table: 'TableText',
  footer: 'Footer',
  header: 'Header',
  toc1: 'TOC1',
  toc2: 'TOC2',
  toc3: 'TOC3',
} as const;

/** The paragraph style of each table-of-contents level, 1 to 3: Word's built-in "toc 1" to "toc 3". */
export const TOC_STYLES = [CREATION_STYLE.toc1, CREATION_STYLE.toc2, CREATION_STYLE.toc3] as const;

/**
 * The tab stop a page-numbered table of contents' styles carry: right
 * aligned, with a dot leader, at the right edge of the text area (the page
 * width less both margins; every section of a created document has the same
 * page and margins), so each page number ends at the right margin. A tab
 * position is measured from the page margin, not from the paragraph's
 * indent, so one stop serves every level.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.37
 * @see #1781
 */
export function tableOfContentsPageTab(profile: CreationProfile): { posTwips: number; align: 'right'; leader: 'dot' } {
  return { posTwips: textWidthTwips(profile), align: 'right', leader: 'dot' };
}

/**
 * Named paragraph styles over the document defaults. Built-in Word names
 * ("heading 1", "Title", "Quote", "footer") let Word and LibreOffice map
 * them to their own heading and quote semantics.
 */
export function creationStyles(profile: CreationProfile, options: { header?: boolean; tableOfContents?: boolean; tableOfContentsPageNumbers?: boolean } = {}): StyleSpec[] {
  const prose = profile.justify ? 'justify' : 'left';
  const style = (styleId: string, name: string, extra: Partial<StyleSpec>): StyleSpec => ({
    styleId,
    name,
    type: 'paragraph',
    basedOn: 'Normal',
    ...extra,
  });
  return [
    style(CREATION_STYLE.title, 'Title', titleStyleFormatting(profile, {
      next: CREATION_STYLE.body,
      paragraph: { alignment: 'center', keepNext: true },
      run: { bold: true, sizePt: profile.titleSizePt },
    })),
    // Declared only when the profile formats the later `#` headings apart, so a document without it is unchanged.
    ...unnumberedHeadingStyles(profile),
    style(CREATION_STYLE.heading1, 'heading 1', headingStyleFormatting(profile, '1', {
      next: CREATION_STYLE.body,
      paragraph: { keepNext: true, spacing: { beforeTwips: twipsFromPt(HEADING_BEFORE_PT) } },
      run: { bold: true },
    })),
    style(CREATION_STYLE.heading2, 'heading 2', headingStyleFormatting(profile, '2', {
      next: CREATION_STYLE.body,
      paragraph: { keepNext: true },
      run: { bold: true, italic: true },
    })),
    style(CREATION_STYLE.body, 'Body Text', { paragraph: { alignment: prose } }),
    style(CREATION_STYLE.quote, 'Quote', {
      paragraph: { alignment: prose, indent: { leftTwips: QUOTE_INDENT_TWIPS, rightTwips: QUOTE_INDENT_TWIPS } },
    }),
    style(CREATION_STYLE.centered, 'Centered', { paragraph: { alignment: 'center' } }),
    style(CREATION_STYLE.legend, 'Legend', {
      paragraph: { alignment: 'center', keepLines: true, spacing: { beforeTwips: twipsFromPt(LEGEND_BEFORE_PT) } },
      run: { italic: true },
    }),
    style(CREATION_STYLE.signature, 'Signature', {
      paragraph: {
        alignment: 'left',
        keepLines: true,
        spacing: { beforeTwips: twipsFromPt(NEXT_SIGNER_BEFORE_PT) },
        tabs: [{ posTwips: twipsFromIn(profile.signatureTabIn), align: 'left' }],
      },
    }),
    style(CREATION_STYLE.list, 'List Paragraph', { paragraph: { alignment: prose } }),
    style(CREATION_STYLE.table, 'Table Text', { paragraph: { alignment: 'left', spacing: { afterTwips: 0 } } }),
    style(CREATION_STYLE.footer, 'footer', { paragraph: { alignment: 'center', spacing: { afterTwips: 0 } } }),
    // Declared only when a section has a header, so a document without one keeps its styles part unchanged.
    ...(options.header ? [style(CREATION_STYLE.header, 'header', { paragraph: { alignment: 'center', spacing: { afterTwips: 0 } } })] : []),
    // Declared only with a {% toc /%}: one entry per line, each level indented a further quarter inch. With
    // page-numbers=true each also has a right tab with a dot leader at the right margin, where the page number sits.
    ...(options.tableOfContents
      ? TOC_STYLES.map((styleId, level) => style(styleId, `toc ${level + 1}`, {
        next: CREATION_STYLE.body,
        paragraph: {
          alignment: 'left',
          spacing: { afterTwips: 0 },
          indent: { leftTwips: 360 * level },
          ...(options.tableOfContentsPageNumbers ? { tabs: [tableOfContentsPageTab(profile)] } : {}),
        },
      }))
      : []),
    // The profile's own named styles come last, each declared whether or not the source uses it, so a reader can
    // apply one in Word to a paragraph the author adds there.
    ...profileStyles(profile),
  ];
}

/**
 * Every style the profile itself names, as style definitions: its
 * `paragraphStyles`, then the character style of its `crossReference`, each
 * name checked against the same reserved set (see {@link checkProfileStyleName}).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 */
export function profileStyles(profile: CreationProfile): StyleSpec[] {
  return [
    ...Object.entries(profile.paragraphStyles ?? {}).map(([name, style]) => paragraphStyleSpec(name, style)),
    ...(profile.crossReference ? [crossReferenceStyleSpec(profile.crossReference)] : []),
  ];
}

/** The style ID of the profile's cross-reference style, or undefined when it defines none. */
export function crossReferenceStyleId(profile: Pick<CreationProfile, 'crossReference'>): string | undefined {
  return profile.crossReference ? paragraphStyleId(profile.crossReference.styleName) : undefined;
}

/** Every style ID the profile defines: its paragraph styles, then its cross-reference style. */
export function profileStyleIds(profile: Pick<CreationProfile, 'paragraphStyles' | 'crossReference'>): string[] {
  const crossReference = crossReferenceStyleId(profile);
  return [...Object.keys(profile.paragraphStyles ?? {}).map(paragraphStyleId), ...(crossReference ? [crossReference] : [])];
}

/** The keys a profile's `crossReference` admits. */
const CROSS_REFERENCE_KEYS = ['styleName', 'underline', 'styleAutoLabel'] as const;

/**
 * Validate a profile's `crossReference`: an object with an optional
 * `styleName` (default "Cross Reference"), under the rules of every profile
 * style name and distinct from the paragraph styles' names and IDs (`taken`),
 * an optional `underline`, `"single"` (the default) or `"none"`, and an optional
 * boolean `styleAutoLabel`.
 */
function resolveCrossReferenceStyle(input: unknown, taken: Set<string>): CreationCrossReferenceStyle {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', 'crossReference must be an object, such as {"styleName": "Cross Reference", "underline": "single"}.');
  }
  const definition = input as Record<string, unknown>;
  for (const key of Object.keys(definition)) {
    if (!(CROSS_REFERENCE_KEYS as readonly string[]).includes(key)) {
      throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `crossReference has unknown key '${key}'; it admits ${CROSS_REFERENCE_KEYS.join(', ')}.`);
    }
  }
  // An omitted key takes its default; an explicit null is a value, and is refused below.
  const styleName = 'styleName' in definition ? definition.styleName : DEFAULT_CROSS_REFERENCE_STYLE_NAME;
  if (typeof styleName !== 'string') throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `crossReference.styleName must be a style name, got ${JSON.stringify(styleName)}.`);
  checkProfileStyleName(styleName, 'crossReference.styleName', taken);
  const underline = 'underline' in definition ? definition.underline : 'single';
  if (typeof underline !== 'string' || !(CROSS_REFERENCE_UNDERLINES as readonly string[]).includes(underline)) {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `crossReference.underline must be ${CROSS_REFERENCE_UNDERLINES.map((value) => JSON.stringify(value)).join(' or ')}, got ${JSON.stringify(underline)}.`);
  }
  const { styleAutoLabel } = definition;
  if ('styleAutoLabel' in definition && typeof styleAutoLabel !== 'boolean') {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `crossReference.styleAutoLabel must be a boolean, got ${JSON.stringify(styleAutoLabel)}.`);
  }
  return { styleName, underline: underline as CrossReferenceUnderline, ...(typeof styleAutoLabel === 'boolean' ? { styleAutoLabel } : {}) };
}

/**
 * A profile's cross-reference style as a character style definition: its
 * name and, for `underline: "single"`, a single underline in its own
 * `w:rPr`; for `"none"`, no run properties.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 */
function crossReferenceStyleSpec(style: CreationCrossReferenceStyle): StyleSpec {
  return {
    styleId: paragraphStyleId(style.styleName),
    name: style.styleName,
    type: 'character',
    ...(style.underline === 'single' ? { run: { underline: 'single' } } : {}),
  };
}

/** The style `basedOn` names, by the name a profile writes; `"Body Text"` is the default. */
export const PARAGRAPH_STYLE_PARENTS = { 'Body Text': CREATION_STYLE.body, Normal: 'Normal' } as const;
export type ParagraphStyleParent = keyof typeof PARAGRAPH_STYLE_PARENTS;

/** The keys a named paragraph style admits, in the order diagnostics list them. */
const PARAGRAPH_STYLE_KEYS = ['basedOn', 'align', 'indentLeftIn', 'indentFirstIn', 'indentHangingIn', 'tabs', 'spacingBeforePt', 'spacingAfterPt', 'keepWithNext', 'keepLines'] as const;

/** The largest `spacingBeforePt` or `spacingAfterPt` of a named style, in points. */
export const PARAGRAPH_STYLE_SPACING_MAX_PT = 72;

/**
 * A style name a profile may use: a letter, then letters and digits, with
 * single spaces between words ("Definition", "Recital Text"), at most 40
 * characters. Its style ID is the name without its spaces
 * ({@link paragraphStyleId}).
 */
const PROFILE_STYLE_NAME = /^[A-Za-z][A-Za-z0-9]*(?: [A-Za-z0-9]+)*$/u;
const PROFILE_STYLE_NAME_MAX = 40;

/**
 * Style names and IDs a profile style may not take, compared without case:
 * every style `create` declares itself, Normal, the footnote styles docx-core
 * adds, and Word's built-in heading and table-of-contents names, which Word
 * would read as its own built-in styles.
 */
const RESERVED_STYLE_NAMES: ReadonlySet<string> = new Set([
  'normal', 'title', 'unnumbered heading', 'body text', 'quote', 'centered', 'legend', 'signature', 'list paragraph', 'table text', 'footer', 'header',
  'footnote text', 'footnote reference', 'footnotetext', 'footnotereference',
  ...Object.values(CREATION_STYLE).map((id) => id.toLowerCase()),
]);
const RESERVED_STYLE_PATTERN = /^(?:heading|toc) ?[1-9]$/iu;

/** The style ID of a profile style name: the name without its spaces (`Recital Text` is `RecitalText`). */
export function paragraphStyleId(name: string): string {
  return name.replace(/ /gu, '');
}

/**
 * Check one profile style name against the name rules, the reserved names
 * and the names (and IDs) already taken, lower-cased, then take it. Shared by
 * every profile key that names a style, since Word keeps one namespace of
 * style names and IDs across paragraph and character styles.
 */
export function checkProfileStyleName(name: string, where: string, taken: Set<string>): void {
  if (!PROFILE_STYLE_NAME.test(name) || name.length > PROFILE_STYLE_NAME_MAX) {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where} name ${JSON.stringify(name)} must be letters and digits, starting with a letter, with single spaces between words, at most ${PROFILE_STYLE_NAME_MAX} characters.`);
  }
  for (const key of new Set([name.toLowerCase(), paragraphStyleId(name).toLowerCase()])) {
    if (RESERVED_STYLE_NAMES.has(key) || RESERVED_STYLE_PATTERN.test(key)) {
      throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where} name ${JSON.stringify(name)} is a style create or Word already defines; choose another name.`);
    }
    if (taken.has(key)) throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where} name ${JSON.stringify(name)} is the same style name or ID as another profile style, apart from case and spaces.`);
  }
  taken.add(name.toLowerCase());
  taken.add(paragraphStyleId(name).toLowerCase());
}

/** An indent in inches from the paragraph-layout vocabulary, as the list writes it ("0.5"), or a profile error. */
function profileInches(value: unknown, where: string, list: readonly string[]): number {
  if (typeof value !== 'number' || !list.includes(String(value))) {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where} must be one of ${PARAGRAPH_LAYOUT_INDENT_RANGE} (inches), got ${JSON.stringify(value)}.`);
  }
  return value;
}

/**
 * A profile error when an indent pair leaves no text width on the profile's
 * page, under the rule `{% paragraph-layout %}` applies
 * ({@link indentTextWidthProblem}).
 */
function checkIndentTextWidth(where: string, indents: { indentLeftIn?: number; indentFirstIn?: number }, textWidth: number): void {
  const problem = indentTextWidthProblem({
    ...(indents.indentLeftIn === undefined ? {} : { left: indents.indentLeftIn }),
    ...(indents.indentFirstIn === undefined ? {} : { first: indents.indentFirstIn }),
  }, textWidth);
  if (problem) {
    const written = [indents.indentLeftIn === undefined ? '' : `indentLeftIn ${indents.indentLeftIn}`, indents.indentFirstIn === undefined ? '' : `indentFirstIn ${indents.indentFirstIn}`].filter(Boolean).join(' and ');
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where} ${written}: ${problem}.`);
  }
}

/**
 * Validate a profile's `paragraphStyles`: an object of named styles, each an
 * object of {@link CreationParagraphStyle} keys with values from their closed
 * lists, under the indent rules `{% paragraph-layout %}` applies. Undefined
 * for an empty object.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.12
 */
function resolveParagraphStyles(input: unknown, taken: Set<string>, textWidth: number): Record<string, CreationParagraphStyle> | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', 'paragraphStyles must be an object of named paragraph styles, such as {"Definition": {"indentLeftIn": 0.5, "indentHangingIn": 0.5}}.');
  }
  const out: Record<string, CreationParagraphStyle> = {};
  for (const [name, raw] of Object.entries(input)) {
    const where = `paragraphStyles.${name}`;
    checkProfileStyleName(name, 'paragraphStyles', taken);
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where} must be an object.`);
    const definition = raw as Record<string, unknown>;
    for (const key of Object.keys(definition)) {
      if (!(PARAGRAPH_STYLE_KEYS as readonly string[]).includes(key)) {
        throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where} has unknown key '${key}'; a paragraph style admits ${PARAGRAPH_STYLE_KEYS.join(', ')}.`);
      }
    }
    const style: CreationParagraphStyle = {};
    if (definition.basedOn !== undefined) {
      if (typeof definition.basedOn !== 'string' || !Object.hasOwn(PARAGRAPH_STYLE_PARENTS, definition.basedOn)) {
        throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where}.basedOn must be ${Object.keys(PARAGRAPH_STYLE_PARENTS).map((parent) => JSON.stringify(parent)).join(' or ')}, got ${JSON.stringify(definition.basedOn)}.`);
      }
      style.basedOn = definition.basedOn as ParagraphStyleParent;
    }
    if (definition.align !== undefined) {
      if (typeof definition.align !== 'string' || !(PARAGRAPH_LAYOUT_ALIGNMENTS as readonly string[]).includes(definition.align)) {
        throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where}.align must be one of ${PARAGRAPH_LAYOUT_ALIGNMENTS.join(', ')}, got ${JSON.stringify(definition.align)}.`);
      }
      style.align = definition.align as ParagraphLayoutAlignment;
    }
    if (definition.indentLeftIn !== undefined) style.indentLeftIn = profileInches(definition.indentLeftIn, `${where}.indentLeftIn`, PARAGRAPH_LAYOUT_LEFT_INDENTS);
    if (definition.indentFirstIn !== undefined) style.indentFirstIn = profileInches(definition.indentFirstIn, `${where}.indentFirstIn`, PARAGRAPH_LAYOUT_FIRST_LINE_INDENTS);
    if (definition.indentHangingIn !== undefined) style.indentHangingIn = profileInches(definition.indentHangingIn, `${where}.indentHangingIn`, PARAGRAPH_LAYOUT_HANGING_INDENTS);
    if (definition.tabs !== undefined) {
      const stops = typeof definition.tabs === 'string' ? parseParagraphLayoutTabs(definition.tabs) : 'it is not a string';
      if (typeof stops === 'string') {
        throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where}.tabs ${JSON.stringify(definition.tabs)} is not a list of tab stops: ${stops}; write it as {% paragraph-layout tabs="…" %} takes it, such as "3 center, 6.5 right dot".`);
      }
      style.tabs = stops;
    }
    for (const key of ['spacingBeforePt', 'spacingAfterPt'] as const) {
      const value = definition[key];
      if (value === undefined) continue;
      style[key] = profileSpacingPt(value, `${where}.${key}`);
    }
    for (const key of ['keepWithNext', 'keepLines'] as const) {
      const value = definition[key];
      if (value === undefined) continue;
      if (typeof value !== 'boolean') throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where}.${key} must be true or false, got ${JSON.stringify(value)}.`);
      if (value) style[key] = true;
    }
    // w:ind's firstLine and hanging are mutually exclusive, and a hanging first line never starts in the margin.
    if (style.indentFirstIn !== undefined && style.indentHangingIn !== undefined) {
      throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where} cannot combine indentFirstIn and indentHangingIn: the first line is indented one way or the other, not both.`);
    }
    if (style.indentHangingIn !== undefined && (style.indentLeftIn ?? 0) < style.indentHangingIn) {
      throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where}.indentHangingIn ${style.indentHangingIn} needs an indentLeftIn of at least ${style.indentHangingIn}, so the first line does not start in the margin.`);
    }
    checkIndentTextWidth(where, style, textWidth);
    out[name] = style;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * A profile paragraph style as a style definition: its alignment, indents in
 * twips, spacing and keep flags in its own `w:pPr`, based on Body Text or
 * Normal. It names no next style, so a paragraph a reader adds after one in
 * Word takes the same style.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 */
function paragraphStyleSpec(name: string, style: CreationParagraphStyle): StyleSpec {
  const indent = {
    ...(style.indentLeftIn === undefined ? {} : { leftTwips: twipsFromIn(style.indentLeftIn) }),
    ...(style.indentFirstIn === undefined ? {} : { firstLineTwips: twipsFromIn(style.indentFirstIn) }),
    ...(style.indentHangingIn === undefined ? {} : { hangingTwips: twipsFromIn(style.indentHangingIn) }),
  };
  const spacing = {
    ...(style.spacingBeforePt === undefined ? {} : { beforeTwips: twipsFromPt(style.spacingBeforePt) }),
    ...(style.spacingAfterPt === undefined ? {} : { afterTwips: twipsFromPt(style.spacingAfterPt) }),
  };
  const paragraph: NonNullable<StyleSpec['paragraph']> = {
    ...(style.align ? { alignment: style.align } : {}),
    ...(Object.keys(indent).length > 0 ? { indent } : {}),
    ...(style.tabs ? { tabs: tabStopSpecs(style.tabs) } : {}),
    ...(Object.keys(spacing).length > 0 ? { spacing } : {}),
    ...(style.keepWithNext ? { keepNext: true } : {}),
    ...(style.keepLines ? { keepLines: true } : {}),
  };
  return {
    styleId: paragraphStyleId(name),
    name,
    type: 'paragraph',
    basedOn: PARAGRAPH_STYLE_PARENTS[style.basedOn ?? 'Body Text'],
    ...(Object.keys(paragraph).length > 0 ? { paragraph } : {}),
  };
}

/**
 * Tab stops in docx-core's terms: each position in twips (`w:pos`, from the
 * margin), its alignment as `w:val` and its leader as `w:leader`.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.37
 */
export function tabStopSpecs(stops: readonly ParagraphLayoutTabStop[]): NonNullable<ParagraphSpec['tabs']> {
  return stops.map((stop) => ({ posTwips: twipsFromIn(Number(stop.position)), align: stop.align, ...(stop.leader === 'none' ? {} : { leader: stop.leader }) }));
}

/** The largest `sizePt` of the text-format vocabulary, in points. */
export const TEXT_FORMAT_SIZE_MAX_PT = 72;

/** A paragraph's space before or after, in points from 0 to {@link PARAGRAPH_STYLE_SPACING_MAX_PT}, or a profile error. */
function profileSpacingPt(value: unknown, where: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > PARAGRAPH_STYLE_SPACING_MAX_PT) {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where} must be a number of points from 0 to ${PARAGRAPH_STYLE_SPACING_MAX_PT}, got ${JSON.stringify(value)}.`);
  }
  return value;
}

/**
 * A text size in points, from 1 to {@link TEXT_FORMAT_SIZE_MAX_PT} in
 * half-point steps (Word stores a size in half-points, `w:sz`, so 10.5 is
 * written exactly and 10.25 could not be), or a profile error.
 */
function profileTextSizePt(value: unknown, where: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > TEXT_FORMAT_SIZE_MAX_PT || !Number.isInteger(value * 2)) {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where} must be a number of points from 1 to ${TEXT_FORMAT_SIZE_MAX_PT} in half-point steps (such as 11 or 10.5), got ${JSON.stringify(value)}.`);
  }
  return value;
}

/** The keys of the profile's text-format vocabulary, shared by every key that formats a kind of text. */
export const TEXT_FORMAT_KEYS = ['sizePt', 'spacingAfterPt'] as const;
export type TextFormat = { sizePt?: number; spacingAfterPt?: number };

/**
 * Validate the text-format keys of one profile object (`where` names it):
 * `sizePt` ({@link profileTextSizePt}) and `spacingAfterPt` (points from 0 to
 * {@link PARAGRAPH_STYLE_SPACING_MAX_PT}, as for a named paragraph style).
 * Each key present must be valid (an explicit `null` fails); absent keys are
 * left out. A key that formats a kind of text (`footnoteFormat`, and later
 * others) admits these names, so one vocabulary serves them all.
 */
export function resolveTextFormat(definition: Readonly<Record<string, unknown>>, where: string): TextFormat {
  return {
    ...('sizePt' in definition ? { sizePt: profileTextSizePt(definition.sizePt, `${where}.sizePt`) } : {}),
    ...('spacingAfterPt' in definition ? { spacingAfterPt: profileSpacingPt(definition.spacingAfterPt, `${where}.spacingAfterPt`) } : {}),
  };
}

/** The keys a profile's `footnoteFormat` admits, in the order diagnostics list them. */
const FOOTNOTE_FORMAT_KEYS = [...TEXT_FORMAT_KEYS, 'numberSeparator'] as const;

/**
 * Validate a profile's `footnoteFormat`: an object of
 * {@link CreationFootnoteFormat} keys, the text-format keys
 * ({@link resolveTextFormat}) and `numberSeparator`, one of
 * {@link FOOTNOTE_FORMAT_NUMBER_SEPARATORS}. Any other key or value, an
 * explicit `null` included, fails. Undefined for an empty object.
 */
function resolveFootnoteFormat(input: unknown): CreationFootnoteFormat | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', 'footnoteFormat must be an object, such as {"sizePt": 11, "spacingAfterPt": 12, "numberSeparator": "tab"}.');
  }
  const definition = input as Record<string, unknown>;
  for (const key of Object.keys(definition)) {
    if (!(FOOTNOTE_FORMAT_KEYS as readonly string[]).includes(key)) {
      throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `footnoteFormat has unknown key '${key}'; it admits ${FOOTNOTE_FORMAT_KEYS.join(', ')}.`);
    }
  }
  const format: CreationFootnoteFormat = resolveTextFormat(definition, 'footnoteFormat');
  if ('numberSeparator' in definition) {
    const value = definition.numberSeparator;
    if (typeof value !== 'string' || !(FOOTNOTE_FORMAT_NUMBER_SEPARATORS as readonly string[]).includes(value)) {
      throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `footnoteFormat.numberSeparator must be ${FOOTNOTE_FORMAT_NUMBER_SEPARATORS.map((separator) => JSON.stringify(separator)).join(', ')}, got ${JSON.stringify(value)}.`);
    }
    format.numberSeparator = value as FootnoteFormatNumberSeparator;
  }
  return Object.keys(format).length > 0 ? format : undefined;
}

/** The footnote formatting the profile asks for: its `footnoteFormat` over {@link HOUSE_FOOTNOTE_FORMAT}, key by key. */
export function footnoteFormatting(profile: Pick<CreationProfile, 'footnoteFormat'>): Required<CreationFootnoteFormat> {
  return { ...HOUSE_FOOTNOTE_FORMAT, ...profile.footnoteFormat };
}

/** The text a note's number separator reads as: a space, a tab, or nothing. */
export const FOOTNOTE_SEPARATOR_TEXT: Readonly<Record<FootnoteFormatNumberSeparator, string>> = { space: ' ', tab: '\t', none: '' };

/**
 * The "footnote text" style a profile that sets `footnoteFormat.sizePt` or
 * `spacingAfterPt` declares in place of docx-core's built-in one, which a
 * declared style with its ID replaces: the same name and parent, single
 * spacing, and the profile's size and space after (the house value of the
 * one it leaves out). Undefined when the profile sets neither, so the styles
 * part keeps the built-in style byte for byte.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.10
 */
export function footnoteTextStyle(profile: Pick<CreationProfile, 'footnoteFormat'>): StyleSpec | undefined {
  if (profile.footnoteFormat?.sizePt === undefined && profile.footnoteFormat?.spacingAfterPt === undefined) return undefined;
  const { sizePt, spacingAfterPt } = footnoteFormatting(profile);
  return {
    styleId: FOOTNOTE_TEXT_STYLE_ID,
    name: 'footnote text',
    type: 'paragraph',
    basedOn: 'Normal',
    paragraph: { spacing: { afterTwips: twipsFromPt(spacingAfterPt), lineTwips: 240, lineRule: 'auto' } },
    run: { sizePt },
  };
}

/** The style ID of footnote text, which docx-core applies to every note paragraph. */
export const FOOTNOTE_TEXT_STYLE_ID = 'FootnoteText';

/** The house run formatting of each heading level, which a profile's `headingFormats` overrides flag by flag. */
export const HOUSE_HEADING_RUN: Readonly<Record<HeadingFormatLevel, Readonly<{ bold: boolean; italic: boolean }>>> = {
  1: { bold: true, italic: false },
  2: { bold: true, italic: true },
};

/** The keys one level of `headingFormats` admits, in the order diagnostics list them. */
const HEADING_FORMAT_KEYS = ['bold', 'italic', 'caps', 'underline', 'align', 'indentLeftIn', 'indentFirstIn', 'runIn', 'labelBreak'] as const;

/** The keys a `#` heading kind of `headingFormats` admits: the text-format keys, then a level's run flags and alignment. */
const TITLE_HEADING_FORMAT_KEYS = [...TEXT_FORMAT_KEYS, 'bold', 'italic', 'caps', 'underline', 'align'] as const;

/**
 * The keys of a numbered level that a `#` heading kind refuses: each places
 * the level's numbering label (its indents, the tab after it, the break
 * after it) or runs the heading in to the next paragraph, and a `#` heading
 * has no label and always stands alone.
 */
const NUMBERED_LEVEL_ONLY_KEYS: ReadonlySet<string> = new Set(['indentLeftIn', 'indentFirstIn', 'runIn', 'labelBreak']);

/** A `true` or `false` flag of one `headingFormats` entry, or a profile error. */
function headingFlag(definition: Readonly<Record<string, unknown>>, key: string, where: string): boolean {
  const value = definition[key];
  if (typeof value !== 'boolean') throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where}.${key} must be true or false, got ${JSON.stringify(value)}.`);
  return value;
}

/** An `align` of one `headingFormats` entry, in the words of `{% paragraph-layout %}`, or a profile error. */
function headingAlign(value: unknown, where: string): ParagraphLayoutAlignment {
  if (typeof value !== 'string' || !(PARAGRAPH_LAYOUT_ALIGNMENTS as readonly string[]).includes(value)) {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where}.align must be one of ${PARAGRAPH_LAYOUT_ALIGNMENTS.join(', ')}, got ${JSON.stringify(value)}.`);
  }
  return value as ParagraphLayoutAlignment;
}

/**
 * Validate a profile's `headingFormats`: an object keyed by heading level
 * (`"1"`, `"2"`) or `#` heading kind (`"title"`, `"unnumbered"`). A level is
 * an object of {@link CreationHeadingFormat} keys:
 * `bold`, `italic`, `caps` and `runIn` true or false, `underline` one of
 * {@link HEADING_FORMAT_UNDERLINES}, `align` one of the
 * `{% paragraph-layout %}` alignments, `indentLeftIn` and `indentFirstIn`
 * from its closed lists of inches, and `labelBreak` one of
 * {@link HEADING_FORMAT_LABEL_BREAKS}; a level that sets both `runIn: true`
 * and `labelBreak: "line"` fails. A `#` heading kind is an object of
 * {@link CreationTitleHeadingFormat} keys ({@link resolveTitleHeadingFormat}).
 * Any other key or value, an explicit `null` included, fails. Undefined when
 * no entry sets anything.
 */
function resolveHeadingFormats(input: unknown, textWidth: number): CreationHeadingFormats | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new DocxMarkdocError('INVALID_CREATION_PROFILE', 'headingFormats must be an object keyed by heading level, such as {"2": {"underline": "text", "bold": false, "italic": false}}.');
  }
  const out: Partial<Record<HeadingFormatLevel, CreationHeadingFormat> & Record<TitleHeadingKind, CreationTitleHeadingFormat>> = {};
  for (const [level, raw] of Object.entries(input)) {
    if (!(HEADING_FORMATS_KEYS as readonly string[]).includes(level)) {
      throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `headingFormats has unknown heading level '${level}'; it admits "1" (a ## heading), "2" (a ### heading), "title" (the first # heading) and "unnumbered" (every later # heading).`);
    }
    const where = `headingFormats.${level}`;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where} must be an object.`);
    const definition = raw as Record<string, unknown>;
    if ((TITLE_HEADING_KINDS as readonly string[]).includes(level)) {
      const format = resolveTitleHeadingFormat(definition, where);
      if (Object.keys(format).length > 0) out[level as TitleHeadingKind] = format;
      continue;
    }
    for (const key of Object.keys(definition)) {
      if (!(HEADING_FORMAT_KEYS as readonly string[]).includes(key)) {
        throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where} has unknown key '${key}'; a heading level admits ${HEADING_FORMAT_KEYS.join(', ')}.`);
      }
    }
    const format: CreationHeadingFormat = {};
    for (const key of ['bold', 'italic', 'caps', 'runIn'] as const) {
      if (key in definition) format[key] = headingFlag(definition, key, where);
    }
    if ('underline' in definition) {
      const value = definition.underline;
      if (typeof value !== 'string' || !(HEADING_FORMAT_UNDERLINES as readonly string[]).includes(value)) {
        throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where}.underline must be ${HEADING_FORMAT_UNDERLINES.map((underline) => JSON.stringify(underline)).join(', ')}, got ${JSON.stringify(value)}.`);
      }
      format.underline = value as HeadingFormatUnderline;
    }
    if ('align' in definition) format.align = headingAlign(definition.align, where);
    if ('indentLeftIn' in definition) format.indentLeftIn = profileInches(definition.indentLeftIn, `${where}.indentLeftIn`, PARAGRAPH_LAYOUT_LEFT_INDENTS);
    if ('indentFirstIn' in definition) format.indentFirstIn = profileInches(definition.indentFirstIn, `${where}.indentFirstIn`, PARAGRAPH_LAYOUT_FIRST_LINE_INDENTS);
    if ('labelBreak' in definition) {
      const value = definition.labelBreak;
      if (typeof value !== 'string' || !(HEADING_FORMAT_LABEL_BREAKS as readonly string[]).includes(value)) {
        throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where}.labelBreak must be ${HEADING_FORMAT_LABEL_BREAKS.map((labelBreak) => JSON.stringify(labelBreak)).join(' or ')}, got ${JSON.stringify(value)}.`);
      }
      format.labelBreak = value as HeadingFormatLabelBreak;
    }
    if (format.runIn === true && format.labelBreak === 'line') {
      throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where} sets both runIn: true and labelBreak: "line"; a run-in heading follows its label on the same line, so drop one of them.`);
    }
    checkIndentTextWidth(where, format, textWidth);
    if (Object.keys(format).length > 0) out[level as HeadingFormatLevel] = format;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Validate one `#` heading kind of `headingFormats` (`where` names it): the
 * text-format keys ({@link resolveTextFormat}), `bold`, `italic` and `caps`
 * true or false, `underline` one of {@link TITLE_HEADING_UNDERLINES}, and
 * `align` one of the `{% paragraph-layout %}` alignments. A key of a
 * numbered level that places its label or runs it in
 * ({@link NUMBERED_LEVEL_ONLY_KEYS}), the label underlines `"text"`,
 * `"label"` and `"both"`, any other key or value, and an explicit `null`,
 * fail.
 */
function resolveTitleHeadingFormat(definition: Readonly<Record<string, unknown>>, where: string): CreationTitleHeadingFormat {
  for (const key of Object.keys(definition)) {
    if (NUMBERED_LEVEL_ONLY_KEYS.has(key)) {
      throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where} cannot set '${key}': it places a numbered heading's label or runs the heading in, and a # heading is never numbered and stands alone; ${where} admits ${TITLE_HEADING_FORMAT_KEYS.join(', ')}.`);
    }
    if (!(TITLE_HEADING_FORMAT_KEYS as readonly string[]).includes(key)) {
      throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where} has unknown key '${key}'; a # heading admits ${TITLE_HEADING_FORMAT_KEYS.join(', ')}.`);
    }
  }
  const format: CreationTitleHeadingFormat = resolveTextFormat(definition, where);
  for (const key of ['bold', 'italic', 'caps'] as const) {
    if (key in definition) format[key] = headingFlag(definition, key, where);
  }
  if ('underline' in definition) {
    const value = definition.underline;
    if (typeof value !== 'string' || !(TITLE_HEADING_UNDERLINES as readonly string[]).includes(value)) {
      const label = typeof value === 'string' && (HEADING_FORMAT_UNDERLINES as readonly string[]).includes(value) ? ' (a # heading has no numbering label, so its text takes the whole underline)' : '';
      throw new DocxMarkdocError('INVALID_CREATION_PROFILE', `${where}.underline must be ${TITLE_HEADING_UNDERLINES.map((underline) => JSON.stringify(underline)).join(' or ')}, got ${JSON.stringify(value)}${label}.`);
    }
    format.underline = value as TitleHeadingUnderline;
  }
  if ('align' in definition) format.align = headingAlign(definition.align, where);
  return format;
}

/** The effective formatting of one kind of `#` heading: its run flags, size and alignment, and its space after. */
export type TitleHeadingFormatting = {
  bold: boolean;
  italic: boolean;
  caps: boolean;
  underline: boolean;
  sizePt: number;
  spacingAfterPt: number;
  align: ParagraphLayoutAlignment;
};

/**
 * Whether the profile formats the `#` headings after the first apart from
 * the title (`headingFormats.unnumbered`): then each takes the Unnumbered
 * Heading style; otherwise every `#` heading takes the Title style, as
 * without the key.
 */
export function unnumberedHeadingStyled(profile: Pick<CreationProfile, 'headingFormats'>): boolean {
  return profile.headingFormats?.unnumbered !== undefined;
}

/**
 * The effective formatting of a `#` heading of `kind` as the profile asks
 * for it. The title: the house title (bold, not italic, not in capitals, not
 * underlined, `titleSizePt`, centred, the document's space after) with
 * `headingFormats.title` over it, key by key. An unnumbered heading: the
 * title's with `headingFormats.unnumbered` over it, as its style is based on
 * Title; without that key it is the title's, as every `#` heading then takes
 * the Title style.
 */
export function titleHeadingFormatting(profile: Pick<CreationProfile, 'headingFormats' | 'titleSizePt' | 'spacingAfterPt'>, kind: TitleHeadingKind): TitleHeadingFormatting {
  const lay = (base: TitleHeadingFormatting, format: CreationTitleHeadingFormat | undefined): TitleHeadingFormatting => ({
    bold: format?.bold ?? base.bold,
    italic: format?.italic ?? base.italic,
    caps: format?.caps ?? base.caps,
    underline: format?.underline === undefined ? base.underline : format.underline === 'single',
    sizePt: format?.sizePt ?? base.sizePt,
    spacingAfterPt: format?.spacingAfterPt ?? base.spacingAfterPt,
    align: format?.align ?? base.align,
  });
  const house: TitleHeadingFormatting = { bold: true, italic: false, caps: false, underline: false, sizePt: profile.titleSizePt, spacingAfterPt: profile.spacingAfterPt, align: 'center' };
  const title = lay(house, profile.headingFormats?.title);
  return kind === 'title' ? title : lay(title, profile.headingFormats?.unnumbered);
}

/**
 * The paragraph style of the `#` heading at `index` among the source's `#`
 * headings in reading order (0 for the first): the first is the document
 * title, in Title; a later one is in Unnumbered Heading when the profile
 * sets `headingFormats.unnumbered`, and in Title otherwise.
 */
export function titleHeadingStyleId(profile: Pick<CreationProfile, 'headingFormats'>, index: number): string {
  return index > 0 && unnumberedHeadingStyled(profile) ? CREATION_STYLE.unnumberedHeading : CREATION_STYLE.title;
}

/**
 * The Title style with the profile's `headingFormats.title` over the house
 * one: the run flags it leaves true written in the style's `w:rPr` (a false
 * flag is left out, since Normal sets none), a single underline when the
 * text is underlined, the size (`titleSizePt`, which the title's `sizePt`
 * sets), the alignment as `w:jc`, and the space after when the title sets
 * one. It keeps with the next paragraph. Without a title format the house
 * definition is returned as is, so the styles part is unchanged.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.38
 */
function titleStyleFormatting(profile: CreationProfile, house: Partial<StyleSpec>): Partial<StyleSpec> {
  const format = profile.headingFormats?.title;
  if (!format) return house;
  const title = titleHeadingFormatting(profile, 'title');
  return {
    ...house,
    paragraph: {
      ...house.paragraph,
      alignment: title.align,
      ...(format.spacingAfterPt === undefined ? {} : { spacing: { afterTwips: twipsFromPt(format.spacingAfterPt) } }),
    },
    run: {
      ...(title.bold ? { bold: true } : {}),
      ...(title.italic ? { italic: true } : {}),
      ...(title.caps ? { caps: true } : {}),
      ...(title.underline ? { underline: 'single' as const } : {}),
      sizePt: title.sizePt,
    },
  };
}

/**
 * The Unnumbered Heading style (#1796) when the profile sets
 * `headingFormats.unnumbered`, else nothing: based on Title, so it keeps the
 * title's keep-with-next and every key the profile leaves out, followed by
 * Body Text, and its own `w:rPr` and `w:pPr` holding each key the profile
 * sets, a false flag included (`w:b w:val="0"` turns off the Title's bold),
 * as are an underline of `"none"` (`w:u w:val="none"`), the size, the
 * alignment as `w:jc` and the space after.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.38
 */
function unnumberedHeadingStyles(profile: CreationProfile): StyleSpec[] {
  const format = profile.headingFormats?.unnumbered;
  if (!format) return [];
  const run: RunProps = {
    ...(format.bold === undefined ? {} : { bold: format.bold }),
    ...(format.italic === undefined ? {} : { italic: format.italic }),
    ...(format.caps === undefined ? {} : { caps: format.caps }),
    ...(format.underline === undefined ? {} : { underline: format.underline }),
    ...(format.sizePt === undefined ? {} : { sizePt: format.sizePt }),
  };
  const paragraph: NonNullable<StyleSpec['paragraph']> = {
    ...(format.align === undefined ? {} : { alignment: format.align }),
    ...(format.spacingAfterPt === undefined ? {} : { spacing: { afterTwips: twipsFromPt(format.spacingAfterPt) } }),
  };
  return [{
    styleId: CREATION_STYLE.unnumberedHeading,
    name: 'Unnumbered Heading',
    type: 'paragraph',
    basedOn: CREATION_STYLE.title,
    next: CREATION_STYLE.body,
    ...(Object.keys(paragraph).length > 0 ? { paragraph } : {}),
    ...(Object.keys(run).length > 0 ? { run } : {}),
  }];
}

/**
 * The effective run formatting of one heading level's text and of its
 * numbering label, as the profile asks for them: the house flags with the
 * profile's over them, and the underline split between text and label; its
 * alignment (a run-in level without its own takes the body's); its indent
 * when the profile sets one (the side it leaves out is 0); whether its
 * headings run in; whether a line break follows its label; and the
 * numbering level's suffix after the label (a tab when they run in,
 * nothing when a line break follows it, a space otherwise).
 */
export function headingLevelFormatting(profile: Pick<CreationProfile, 'headingFormats'> & Partial<Pick<CreationProfile, 'justify'>>, level: HeadingFormatLevel): {
  text: { bold: boolean; italic: boolean; caps: boolean; underline: boolean };
  label: { bold: boolean; italic: boolean; caps: boolean; underline: boolean };
  align: ParagraphLayoutAlignment;
  indent?: { leftTwips: number; firstLineTwips: number };
  runIn: boolean;
  labelBreak: boolean;
  suffix: 'tab' | 'space' | 'nothing';
} {
  const format = profile.headingFormats?.[level] ?? {};
  const underline = format.underline ?? 'none';
  const flags = {
    bold: format.bold ?? HOUSE_HEADING_RUN[level].bold,
    italic: format.italic ?? HOUSE_HEADING_RUN[level].italic,
    caps: format.caps ?? false,
  };
  const runIn = format.runIn === true;
  const labelBreak = format.labelBreak === 'line';
  const indented = format.indentLeftIn !== undefined || format.indentFirstIn !== undefined;
  return {
    text: { ...flags, underline: underline === 'text' || underline === 'both' },
    label: { ...flags, underline: underline === 'label' || underline === 'both' },
    align: format.align ?? (runIn && profile.justify ? 'justify' : 'left'),
    ...(indented ? { indent: { leftTwips: twipsFromIn(format.indentLeftIn ?? 0), firstLineTwips: twipsFromIn(format.indentFirstIn ?? 0) } } : {}),
    runIn,
    labelBreak,
    suffix: runIn ? 'tab' : labelBreak ? 'nothing' : 'space',
  };
}

/**
 * A heading style's definition with the profile's `headingFormats` for its
 * level over the house one: the run flags it sets true written in the
 * style's `w:rPr` (a false flag is left out, since Normal sets none), a
 * single underline when the text is underlined, the alignment as `w:jc`
 * (a run-in level's default included), and the indent as `w:ind` (`w:left`
 * and `w:firstLine`). Without a format for the level the house definition
 * is returned as is, so the styles part is unchanged.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.12
 */
function headingStyleFormatting(profile: CreationProfile, level: HeadingFormatLevel, house: Partial<StyleSpec>): Partial<StyleSpec> {
  const format = profile.headingFormats?.[level];
  if (!format) return house;
  const { text, align, indent } = headingLevelFormatting(profile, level);
  const run: RunProps = {
    ...(text.bold ? { bold: true } : {}),
    ...(text.italic ? { italic: true } : {}),
    ...(text.caps ? { caps: true } : {}),
    ...(text.underline ? { underline: 'single' as const } : {}),
  };
  const { run: _houseRun, paragraph, ...rest } = house;
  void _houseRun;
  return {
    ...rest,
    paragraph: {
      ...paragraph,
      ...(format.align || format.runIn ? { alignment: align } : {}),
      ...(indent ? { indent: { leftTwips: indent.leftTwips, firstLineTwips: indent.firstLineTwips } } : {}),
    },
    ...(Object.keys(run).length > 0 ? { run } : {}),
  };
}

/**
 * The run properties of one heading level's numbering label (`w:lvl/w:rPr`)
 * under the profile's `headingFormats`: a single underline when the label is
 * underlined and the text is not, or an explicit `w:u w:val="none"` when the
 * text is underlined and the label is not, so the label does not take the
 * underline from the paragraph style. Undefined when the label follows the
 * style, so the numbering part is unchanged.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.9.24
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.40
 */
export function headingLabelRunProps(profile: Pick<CreationProfile, 'headingFormats'>, level: HeadingFormatLevel): RunProps | undefined {
  const { text, label } = headingLevelFormatting(profile, level);
  if (text.underline === label.underline) return undefined;
  return { underline: label.underline ? 'single' : 'none' };
}

/**
 * The paragraph properties of one heading level's numbering label
 * (`w:lvl/w:pPr/w:ind` and `w:suff`) under the profile's `headingFormats`:
 * the level's indent, the same as its heading style's, so the label starts
 * at the indent whichever of the two a reader lets win, and a tab after the
 * label when the level runs in, or nothing when a line break follows the
 * label (`labelBreak: "line"`). Undefined when the level keeps the house
 * label (no indent, a space), so the numbering part is unchanged.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.9.28
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.12
 */
export function headingLabelLayout(profile: Pick<CreationProfile, 'headingFormats'>, level: HeadingFormatLevel): { indentTwips?: { left: number; firstLine: number }; suffix?: 'tab' | 'nothing' } | undefined {
  const { indent, suffix } = headingLevelFormatting(profile, level);
  if (!indent && suffix === 'space') return undefined;
  return {
    ...(indent ? { indentTwips: { left: indent.leftTwips, firstLine: indent.firstLineTwips } } : {}),
    ...(suffix === 'space' ? {} : { suffix }),
  };
}

/**
 * Paragraph style IDs `create` declares itself (and Normal). A body
 * paragraph in any other style is in a profile style, which the read-back and
 * the layout projection name in its layout token.
 */
export const HOUSE_PARAGRAPH_STYLE_IDS: ReadonlySet<string> = new Set(['Normal', ...Object.values(CREATION_STYLE)]);

/**
 * A paragraph style's alignment through its `basedOn` chain among `styles`,
 * or undefined when none in the chain sets one (Normal: left).
 */
export function styleAlignment(styles: readonly StyleSpec[], styleId: string | undefined): ParagraphSpec['alignment'] {
  const seen = new Set<string>();
  for (let id = styleId; id !== undefined && !seen.has(id); id = styles.find((style) => style.styleId === id)?.basedOn) {
    seen.add(id);
    const alignment = styles.find((style) => style.styleId === id)?.paragraph?.alignment;
    if (alignment) return alignment;
  }
  return undefined;
}

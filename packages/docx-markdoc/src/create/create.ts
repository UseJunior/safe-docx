import { markdownFootnotes } from './markdown-footnotes.js';
import { expandSignatureBlocks } from './signature-block.js';
import { createHash } from 'node:crypto';
import Markdoc from '@markdoc/markdoc';
import JSZip from 'jszip';
import { DocxZip, bookmarkNameForSlug, checkGeneratedPackage, generateDocx, parseXml, readDocumentProperties, tableOfContentsInstruction, type DocumentProperties } from '@usejunior/docx-core';
import { DocxMarkdocError } from '../errors.js';
import { importDocxToMarkdoc } from '../import.js';
import { requireMarkdoc } from '../markdoc.js';
import { ORACLE_NORMALIZATION, PAGE_COUNT_FIELD, PAGE_NUMBER_FIELD, compareParagraphs, normalizeOracleText, projectSourceText, sourceCrossReferenceForm, type PageNumeral, type SequenceComparison, type SourceCrossReference, type SourceProjection } from './oracle.js';
import { bareCrossReferenceError } from './bare-references.js';
import { removeIgnorableTags } from './ignorable-tags.js';
import { CREATION_EPOCH_ISO, lowerCreationMarkdoc, type CreationLowering, type CreationLoweringOptions, type CreationProjection, type FirstPageProjection, type FooterProjection } from './lower.js';
import { readCreatedDocx, type CreationReadback, type HeadingRunReadback } from './readback.js';
import { CREATION_STYLE, FOOTNOTE_TEXT_STYLE_ID, HEADING_FORMAT_LEVELS, HOUSE_PARAGRAPH_STYLE_IDS, TITLE_HEADING_KINDS, TOC_STYLES, crossReferenceStyleId, footnoteFormatting, headingLevelFormatting, profileStyleIds, resolveCreationProfile, titleHeadingFormatting, titleHeadingStyleId, twipsFromPt, unnumberedHeadingStyled, type CreationProfile, type TitleHeadingKind } from './profile.js';
import { creationTimestamp, parseCreationFrontmatter, type CreationFrontmatter } from './validate.js';
import { emphasisFormatsCheck, type EmphasisFormatsCheck } from './emphasis-formats.js';
import { curlSourceQuotes, ruleQuoteOffsets, smartQuoteMismatch, smartQuotesOn, type SmartQuoteMismatch, type SmartQuoteParagraph } from './smart-quotes.js';
import { anchorCrossReferences, anchorShownText, noteFootnoteId, noteRendering, readSourceNotes, resolveNotesSettings, type CreationNotesOptions, type CreationNotesSettings, type NotesMode, type SourceAnchor } from './notes.js';

export type CreationCheck = { passed: boolean; detail?: string };

export type CreationCertificate = {
  version: 1;
  kind: 'markdoc-create';
  sourceSha256: string;
  profileSha256?: string;
  /** The legacy signer date stop in the resolved profile was implicit. */
  signatureBlockDefaultColumn?: true;
  docxSha256: string;
  textSha256: string;
  passed: boolean;
  checks: {
    package: CreationCheck & { issues: string[] };
    determinism: CreationCheck;
    /**
     * Body paragraph text read back against the lowering's projection. When
     * either side has a paragraph with direct alignment or indents (a
     * `{% paragraph-layout %}`), `layouts` records the comparison of every paragraph's
     * direct `w:jc` and `w:ind` too; its negative control drops the layout
     * of the first laid-out paragraph (or gives the first paragraph one).
     */
    readback: CreationCheck & { paragraphs: number; negativeControlDetected: boolean; layouts?: { paragraphs: number; negativeControlDetected: boolean } };
    footers: CreationCheck & { sections: number; negativeControlDetected: boolean };
    /**
     * Present when the lowering or the DOCX has a header: each section's
     * default header, and for each section with `w:titlePg` its first-page
     * header and footer, read back against the lowering's projection. The
     * negative control perturbs one expected header.
     */
    headers?: CreationCheck & {
      sections: number;
      firstPageSections: number;
      negativeControlDetected: boolean;
      /**
       * Present when a section has first-page slots (`w:titlePg`): one
       * control per slot of the first such section, each of which must be
       * detected, that changes the expected first-page header or footer by
       * one character. The default slots are compared separately.
       */
      firstPageNegativeControlDetected?: boolean;
    };
    /**
     * Footnotes read back from word/footnotes.xml, in reference order, and
     * where each reference sits, against the lowering's projection. The
     * negative control is 'not applicable' for a document without footnotes.
     */
    footnotes: CreationCheck & {
      notes: number;
      negativeControlDetected: boolean | 'not applicable';
      /**
       * Every `{% fnref /%}` in the source's syntax tree, found without the
       * text walker or the lowering, against the references the text walker
       * pairs with notes and the `w:footnoteReference` elements placed in the
       * body (#1261): a reference dropped on the way fails the build. The
       * negative control drops one placed reference; it is 'not applicable'
       * for a source without references.
       */
      references: { expected: number; actual: number; mismatches: string[]; negativeControlDetected: boolean | 'not applicable' };
    };
    brownfield: CreationCheck & { anchoredParagraphs: number };
    /**
     * The document properties read back from docProps/core.xml and
     * docProps/app.xml, against the values the frontmatter calls for, read
     * straight from it (never from the lowering): `dc:creator` (author),
     * `dcterms:created` (date), `dcterms:modified` (modified, else date),
     * `cp:lastModifiedBy`, `Application` (absent or a name), and `dc:title`
     * when the frontmatter sets one. Without a `date` both dates are
     * 2006-01-01T00:00:00Z. The controls vary Application, subject, description,
     * keywords and category independently.
     */
    properties: CreationCheck & { values: Record<string, string | null>; negativeControlDetected: boolean };
    /**
     * Present when the source or the DOCX has a cross-reference: each REF
     * field's instruction (bookmark name and number switch, or none for a
     * text reference), in reading order, against the `{% xref /%}` it came
     * from, and each named bookmark's paragraph text against the source text
     * of the item marked with that id, and where each field sits (story,
     * paragraph, and the text either side) against where its xref is. For a
     * text reference, the text the bookmark encloses (what Word shows after
     * updating the field) must also equal the target's source text, and the
     * field's cached result must equal it. A number reference's cached
     * result must equal the number the oracle reads from the source; for a
     * relative reference that number depends on where the xref sits. The
     * read-back and round trip also check the text each field shows.
     * Negative controls change one expected switch, point one expected
     * reference at another target, move one to the next paragraph, with a
     * text reference shorten its bookmark by one character, and with a
     * relative reference expect its full number instead.
     */
    crossReferences?: CrossReferenceCheck;
    /**
     * Present when the style profile defines a cross-reference style or a
     * REF field of the DOCX carries a character style (#1713): see
     * {@link crossReferenceStyleCheck}.
     */
    crossReferenceStyles?: CrossReferenceStyleCheck;
    /** Present when the source or the DOCX numbers a section's pages in roman numerals or restarts them (#1426). */
    pageNumbering?: PageNumberingCheck;
    /** Present when the DOCX has a table of contents (#1426). */
    tableOfContents?: TableOfContentsCheck;
    /** Present when the source has notes to draft or the DOCX has comments (#1708): see {@link NotesCheck}. */
    notes?: NotesCheck;
    /** Present when the style profile or the DOCX has a named style beyond create's own (#1712). */
    styles?: NamedStylesCheck;
    /**
     * Present when the style profile sets `headingFormats` or a heading's
     * numbering label reads back formatted unlike its text (#1758): see
     * {@link headingFormatsCheck}.
     */
    headingFormats?: HeadingFormatsCheck;
    /**
     * Present when the style profile sets `footnoteFormat`, or the DOCX has
     * footnotes whose text style or number separator is not the house one
     * (#1784): see {@link footnoteFormatCheck}.
     */
    footnoteFormat?: FootnoteFormatCheck;
    /**
     * Present when the style profile sets `typography.smartQuotes` (#1801):
     * see {@link smartQuotesCheck}.
     */
    smartQuotes?: SmartQuotesCheck;
    /**
     * Present when the style profile sets `emphasisFormats` (#1801): see
     * {@link emphasisFormatsCheck}.
     */
    emphasisFormats?: EmphasisFormatsCheck;
    /**
     * Independent round trip (#1185): the created DOCX re-imported through
     * `docx-markdoc import`, compared with plain text read straight from the
     * original Markdoc, never from the lowering or the DocumentSpec.
     */
    roundTrip: CreationCheck & {
      normalization: string;
      body: SequenceComparison;
      footers: StoryComparison[];
      /** Present when the source or the import has a header: each section's default header. */
      headers?: StoryComparison[];
      /**
       * Present when the source or the import has a section with a
       * first-page header (`header-first: none`): that section's first-page
       * header and footer.
       */
      firstPage?: Array<StoryComparison & { slot: 'header' | 'footer' }>;
      /**
       * `deletedHeaderText` is present with `headers`, and 'not applicable' when no header has text.
       * `changedFirstPageHeader` and `changedFirstPageFooter` are present with `firstPage`: in the first
       * section with first-page slots, a slot with content is expected empty (its text and page number
       * deleted), and an empty one is expected to show the section's own header or footer (the header
       * leaking onto a first page that drops it). 'not applicable' when neither has content.
       */
      negativeControls: Record<'deletedWord' | 'deletedParagraph' | 'deletedTableCell' | 'deletedFooterText', boolean | 'not applicable'> & {
        deletedHeaderText?: boolean | 'not applicable';
        changedFirstPageHeader?: boolean | 'not applicable';
        changedFirstPageFooter?: boolean | 'not applicable';
      };
      /**
       * Present when the source or the DOCX has a paragraph with direct
       * alignment or indents (#1424): each `{% paragraph-layout %}` paragraph's text and
       * the layout its attributes call for, read straight from the source,
       * against every body paragraph of the DOCX whose own `w:pPr` sets
       * `w:jc` or `w:ind`, in order. A missing, misplaced, changed or extra
       * layout fails. The negative controls change the first expected
       * layout and drop the first expected paragraph; each must be
       * detected ('not applicable' when the source has none).
       */
      paragraphLayout?: ParagraphLayoutComparison;
      /**
       * Present when the source or the import has footnotes: every note's
       * paragraphs, in reference order, against the imported footnote
       * annotations, with a negative control that deletes a word of a note.
       */
      footnotes?: {
        comparison: SequenceComparison;
        notes: { expected: number; actual: number };
        negativeControlDetected: boolean | 'not applicable';
        /**
         * Where each reference sits, in reference order: the text before and after it in its paragraph,
         * from the source against the imported annotation's anchor. The negative control moves one
         * reference to the other end of its paragraph and must be detected.
         */
        references: {
          passed: boolean;
          mismatches: Array<{ note: number; expected: string | null; actual: string | null }>;
          negativeControlDetected: boolean | 'not applicable';
        };
      };
    };
  };
  frontmatter: CreationLowering['frontmatter'];
  profile: CreationLowering['profile'];
  blocks: CreationLowering['blocks'];
  footers: FooterProjection[];
  /** Present when the DOCX has a header: each section's default header, as read back. */
  headers?: FooterProjection[];
  /** Present when a section has a first-page header: per section, as read back. */
  firstPage?: FirstPageProjection[];
  /**
   * Present with `{% toc page-numbers=true /%}` (#1781): the page number each table-of-contents entry caches, in
   * entry order, or null when none was measured (each is then empty). `pull` rebuilds the DOCX with these.
   */
  tableOfContentsPages?: string[] | null;
};

/**
 * Notes to draft against the source (#1708), read from a fresh parse of the
 * source, never from the lowering:
 *
 * - `placed`: in comments mode each rendered note is one comment whose range
 *   covers exactly its anchor's text, whose body is the note's text and whose
 *   reference is in the body; in footnote mode each rendered note is a
 *   footnote, in anchor order, whose reference follows its anchor's text and
 *   whose text is the lead-in and the note. No other comment exists, and the
 *   DOCX holds no footnote beyond the source's own and the notes'. The
 *   negative control drops the first expected note (or expects one more) and
 *   must be detected.
 * - `leak`: the text of every note that is not rendered (internal notes
 *   unless opted in, and every note in mode none) must appear in no part of
 *   the package: each part's text with its markup removed and its raw XML are
 *   searched. Text the source renders anyway (body, footnotes, headers,
 *   footers, the document properties the frontmatter writes, and rendered
 *   notes with their lead-in) is not
 *   secret: a note paragraph or sentence that is part of it, such as an
 *   internal note quoting the clause it discusses, is left out of the search
 *   and counted in `shownTexts`, and the rest of the note is still searched.
 *   `fullyShownNotes` counts dropped notes with nothing left to search. The
 *   negative controls plant searched text in word/document.xml and must find
 *   it. The check records which parts leaked, never the text.
 */
export type NotesCheck = CreationCheck & {
  mode: NotesMode;
  internalIncluded: boolean;
  anchors: number;
  notes: { external: number; internal: number; rendered: number; dropped: number; metadataAttributes: string[] };
  placed: { expected: number; actual: number; mismatches: string[]; negativeControlDetected: boolean };
  leak: { checkedTexts: number; shownTexts: number; fullyShownNotes: number; parts: number; leakedParts: string[]; negativeControlDetected: boolean | 'not applicable' };
};

/** Each section's `w:pgNumType` against the source: see {@link pageNumberingCheck}. */
export type PageNumberingCheck = CreationCheck & { sections: Array<{ format?: string; start?: number } | null>; negativeControlDetected: boolean };

/**
 * The style profile's named styles, and the styles they are based on, against
 * word/styles.xml: see {@link namedStylesCheck}. `styles` counts the styles
 * compared.
 */
export type NamedStylesCheck = CreationCheck & { styles: number; mismatches: Array<{ style: string; expected: string | null; actual: string | null }>; negativeControlDetected: boolean };

/**
 * The heading styles' text and label formatting against the style profile's
 * `headingFormats`: see {@link headingFormatsCheck}. `levels` counts the
 * heading styles compared, `labels` those with a numbering label.
 */
export type HeadingFormatsCheck = CreationCheck & {
  levels: number;
  labels: number;
  /** The `#` heading styles compared (Title, Unnumbered Heading), present when the profile sets `headingFormats.title` or `unnumbered` (#1796). */
  titleStyles?: number;
  mismatches: Array<{ level: string; part: 'text' | 'label' | 'align' | 'layout' | 'labelBreak' | 'size' | 'spacingAfter' | 'style' | 'placement'; expected: string; actual: string | null }>;
  negativeControlDetected: boolean;
};

/**
 * The footnote text against the style profile's `footnoteFormat`: see
 * {@link footnoteFormatCheck}. `notes` counts the notes compared.
 */
export type FootnoteFormatCheck = CreationCheck & {
  notes: number;
  mismatches: Array<{ note: number | null; part: 'style' | 'separator' | 'opening' | 'paragraphStyle' | 'direct'; expected: string; actual: string | null }>;
  negativeControlDetected: boolean;
};

/**
 * The quotes of a smartQuotes build against the rule: see {@link smartQuotesCheck}. `paragraphs` counts the body and
 * footnote paragraphs compared, `quotes` the straight quotes the rule curled.
 */
export type SmartQuotesCheck = CreationCheck & { paragraphs: number; quotes: number; mismatches: SmartQuoteMismatch[]; negativeControlDetected: boolean | 'not applicable' };

/** The cached table of contents against the document's TC entries: see {@link tableOfContentsCheck}. */
export type TableOfContentsCheck = CreationCheck & {
  entries: number;
  tcEntries: number;
  negativeControlDetected: boolean;
  /**
   * With `{% toc page-numbers=true /%}` (#1781): whether each entry's PAGEREF field names the `_Toc` bookmark of
   * the paragraph holding its TC entry and caches the page number the build supplied (`measured`), or caches
   * nothing because no page numbers were measured (`empty`).
   */
  pageNumbers?: 'measured' | 'empty';
};

/** Laid-out paragraphs from the source against those of the DOCX: see `roundTrip.paragraphLayout`. */
export type ParagraphLayoutComparison = {
  passed: boolean;
  paragraphs: { expected: number; actual: number };
  mismatches: Array<{ paragraph: number; expected: string | null; actual: string | null }>;
  negativeControls: Record<'changedLayout' | 'droppedParagraph' | 'movedLayout', boolean | 'not applicable'>;
};

/** One section's header or footer, from the source against the import. */
export type StoryComparison = { section: number; expected: string[] | null; actual: string[] | null; comparison?: SequenceComparison; passed: boolean };

export type CrossReferenceCheck = CreationCheck & {
  /** Tags in the source, fields placed in the DOCX, and how many of the tags are text and relative references. */
  references: { expected: number; actual: number; text: number; relative: number };
  mismatches: Array<{ reference: number; expected: string | null; actual: string | null }>;
  /**
   * `textExtent` is 'not applicable' for a source without text references;
   * `relativeContext` for a source without a relative reference whose
   * number differs from its full number.
   */
  negativeControls: Record<'switchChanged' | 'retargeted' | 'moved' | 'textExtent' | 'relativeContext', boolean | 'not applicable'>;
};

/** The number switch of each `{% xref number="…" %}` form. */
const NUMBER_SWITCHES: Record<SourceCrossReference['number'], string> = { full: '\\w', paragraph: '\\n', relative: '\\r', bare: '\\w \\t' };

/** The REF instruction an `{% xref /%}` must become: a number switch for a number, none for text. */
function expectedInstruction(xref: SourceCrossReference): string {
  const name = bookmarkNameForSlug(xref.to);
  if (xref.show === 'text') return ` REF ${name} \\h `;
  return ` REF ${name} ${NUMBER_SWITCHES[xref.number]} \\h `;
}

/** Index of `index` among the paragraphs that are not empty after normalization, or -1 for an empty one. */
function nonEmptyOrdinal(texts: readonly string[], index: number): number {
  if (!normalizeOracleText(texts[index] ?? '')) return -1;
  return texts.slice(0, index).filter((text) => normalizeOracleText(text)).length;
}

/** Where a number sits: its story, paragraph (non-empty paragraphs counted on each side) and the text either side. */
function siteKey(story: string, paragraph: number, text: string, offset: number, length: number): string {
  return `${story} paragraph ${paragraph + 1}: ${normalizeOracleText(text.slice(0, offset))}‸${normalizeOracleText(text.slice(offset + length))}`;
}

function expectedSiteKey(xref: SourceCrossReference, expected: SourceProjection, shift = 0): string {
  if (xref.story === 'body') {
    const texts = expected.body.map((entry) => entry.text);
    return siteKey('body', nonEmptyOrdinal(texts, xref.entry) + shift, texts[xref.entry] ?? '', xref.offset, xref.length);
  }
  const text = expected.footnotes?.[xref.note - 1]?.paragraphs[xref.paragraph] ?? '';
  return siteKey(`note ${xref.note}`, xref.paragraph + shift, text, xref.offset, xref.length);
}

/** Every REF field read back, body first and then the notes, with its place and cached result. */
function readbackSites(readback: CreationReadback): Array<{ instruction: string; key: string; result: string }> {
  return [
    ...(readback.crossReferences ?? []).map((site) => ({
      instruction: site.instruction,
      result: site.text,
      key: siteKey('body', nonEmptyOrdinal(readback.paragraphs, site.paragraph), readback.paragraphs[site.paragraph] ?? '', site.offset, site.text.length),
    })),
    ...(readback.footnoteCrossReferences ?? []).map((site) => ({
      instruction: site.instruction,
      result: site.text,
      key: siteKey(`note ${site.note}`, site.paragraph, readback.footnotes[site.note - 1]?.[site.paragraph] ?? '', site.offset, site.text.length),
    })),
  ];
}

/**
 * Mismatches between the source's cross-references and the fields and
 * bookmarks read back from the DOCX: each field's instruction, where it sits,
 * and the paragraph its bookmark opens in.
 */
function crossReferenceMismatches(
  xrefs: readonly SourceCrossReference[],
  expected: SourceProjection,
  readback: CreationReadback,
  shiftFirst = 0,
): CrossReferenceCheck['mismatches'] {
  const sites = readbackSites(readback);
  const targets = expected.crossReferenceTargets ?? {};
  const bookmarks = new Map((readback.bookmarks ?? []).map((bookmark) => [bookmark.name, bookmark]));
  const mismatches: CrossReferenceCheck['mismatches'] = [];
  for (let index = 0; index < Math.max(xrefs.length, sites.length); index += 1) {
    const xref = xrefs[index];
    const site = sites[index];
    const instruction = xref ? expectedInstruction(xref) : null;
    if (!xref || !site || instruction !== site.instruction) {
      mismatches.push({ reference: index + 1, expected: instruction, actual: site?.instruction ?? null });
      continue;
    }
    const key = expectedSiteKey(xref, expected, index === 0 ? shiftFirst : 0);
    if (key !== site.key) {
      mismatches.push({ reference: index + 1, expected: key, actual: site.key });
      continue;
    }
    const bookmark = bookmarks.get(bookmarkNameForSlug(xref.to));
    const want = normalizeOracleText(targets[xref.to] ?? '');
    const got = bookmark === undefined ? null : normalizeOracleText(readback.paragraphs[bookmark.paragraph] ?? '');
    if (want !== got) {
      mismatches.push({ reference: index + 1, expected: `bookmark on "${want}"`, actual: got === null ? null : `bookmark on "${got}"` });
      continue;
    }
    if (xref.show !== 'text') {
      // The number the oracle reads from the source, for a relative reference from where the xref sits.
      if (site.result !== xref.shown) mismatches.push({ reference: index + 1, expected: `cached result "${xref.shown}"`, actual: `cached result "${site.result}"` });
      continue;
    }
    // Word shows the text between the bookmark's start and end, so the
    // bookmark must enclose the whole target text and the cached result must
    // be that text.
    const enclosed = bookmark?.text;
    if (enclosed === undefined || normalizeOracleText(enclosed) !== want) {
      mismatches.push({ reference: index + 1, expected: `bookmark enclosing "${want}"`, actual: enclosed === undefined ? 'bookmark ending outside its paragraph' : `bookmark enclosing "${normalizeOracleText(enclosed)}"` });
    } else if (site.result !== enclosed) {
      mismatches.push({ reference: index + 1, expected: `cached result "${enclosed}"`, actual: `cached result "${site.result}"` });
    }
  }
  return mismatches;
}

/**
 * The profile's cross-reference character style against the DOCX: see
 * {@link crossReferenceStyleCheck}. `references` counts the number
 * references the source gives the style and the REF fields read back;
 * `characters` the characters of body and note text expected to carry the
 * style and found carrying it.
 */
export type CrossReferenceStyleCheck = CreationCheck & {
  styleId: string | null;
  references: { styled: number; fields: number };
  characters: { expected: number; actual: number };
  mismatches: Array<{ reference: number | null; expected: string | null; actual: string | null }>;
  negativeControls: Record<'styleDropped' | 'styleLeaked', boolean | 'not applicable'>;
};

/** The style an `{% xref /%}` must carry: the profile's cross-reference style for a number reference without `style="none"`. */
function expectedReferenceStyle(xref: SourceCrossReference, styleId: string | undefined): string | null {
  return styleId !== undefined && xref.show === 'number' && !xref.unstyled ? styleId : null;
}

/** How many characters the styled references show, each with the "Section " or the label and its space written before it, and its suffix after it. */
function expectedStyledCharacters(xrefs: readonly SourceCrossReference[], styleId: string | undefined): number {
  return xrefs.reduce((sum, xref) => sum + (expectedReferenceStyle(xref, styleId) === null ? 0 : xref.length + (xref.sectionPrefix ? 'Section '.length : 0) + (xref.lead?.length ?? (xref.label === undefined ? 0 : xref.label.length + 1)) + (xref.suffix?.length ?? 0)), 0);
}

/** Mismatches between the styles the source calls for and those read back, reference by reference and in total. */
function crossReferenceStyleMismatches(
  xrefs: readonly SourceCrossReference[],
  styleId: string | undefined,
  readback: Pick<CreationReadback, 'crossReferenceRunStyles' | 'characterStyleCharacters' | 'textlessRunStyles' | 'storyRunStyles'>,
): CrossReferenceStyleCheck['mismatches'] {
  const mismatches: CrossReferenceStyleCheck['mismatches'] = [];
  const sites = readback.crossReferenceRunStyles;
  for (let index = 0; index < Math.max(xrefs.length, sites.length); index += 1) {
    const xref = xrefs[index];
    const site = sites[index];
    const want = xref ? expectedReferenceStyle(xref, styleId) : null;
    if (!xref || !site) {
      mismatches.push({ reference: index + 1, expected: xref ? `field style ${want ?? 'none'}` : null, actual: site ? `field style ${site.field ?? 'none'}` : null });
      continue;
    }
    if (site.field !== want) mismatches.push({ reference: index + 1, expected: `field style ${want ?? 'none'}`, actual: `field style ${site.field ?? 'none'}` });
    // The "Section " a format="section" reference writes before the field takes the field's style.
    if (xref.sectionPrefix && site.prefix !== want) mismatches.push({ reference: index + 1, expected: `"Section " style ${want ?? 'none'}`, actual: `"Section " style ${site.prefix ?? 'none'}` });
    // So do a bare number's label and the space after it (#1780): every one of those characters, up to the field,
    // read exactly (a line break or tab in their place is not the label, though the text checks normalize it).
    if (xref.label !== undefined || xref.lead !== undefined) {
      const lead = xref.lead ?? `${xref.label} `;
      if (site.lead !== want || site.leadLength < lead.length) {
        mismatches.push({
          reference: index + 1,
          expected: `label "${lead}" style ${want ?? 'none'}`,
          actual: site.lead === want ? `only the last ${site.leadLength} character(s) before the field in style ${want ?? 'none'}` : `label style ${site.lead ?? 'none'}`,
        });
      } else if (!site.leadText.endsWith(lead)) {
        mismatches.push({ reference: index + 1, expected: `label ${JSON.stringify(lead)} before the field`, actual: `${JSON.stringify(site.leadText.slice(-lead.length))} before the field` });
      }
    }
    // And a suffix's clause parts just after the field (#1824), every one read exactly.
    if (xref.suffix !== undefined) {
      if (site.trail !== want || site.trailLength < xref.suffix.length) {
        mismatches.push({
          reference: index + 1,
          expected: `suffix "${xref.suffix}" style ${want ?? 'none'}`,
          actual: site.trail === want ? `only the first ${site.trailLength} character(s) after the field in style ${want ?? 'none'}` : `suffix style ${site.trail ?? 'none'}`,
        });
      } else if (!site.trailText.startsWith(xref.suffix)) {
        mismatches.push({ reference: index + 1, expected: `suffix ${JSON.stringify(xref.suffix)} after the field`, actual: `${JSON.stringify(site.trailText.slice(0, xref.suffix.length))} after the field` });
      }
    }
  }
  if (styleId !== undefined) {
    // No other text carries the style: its characters are exactly the styled references and their "Section ".
    const expected = expectedStyledCharacters(xrefs, styleId);
    const actual = readback.characterStyleCharacters[styleId] ?? 0;
    if (actual !== expected) mismatches.push({ reference: null, expected: `${expected} character(s) in ${styleId}`, actual: `${actual} character(s) in ${styleId}` });
    // Nor does a run that shows no text, such as a footnote reference mark.
    const textless = readback.textlessRunStyles[styleId] ?? 0;
    if (textless > 0) mismatches.push({ reference: null, expected: `no run outside a reference in ${styleId}`, actual: `${textless} run(s) showing no text in ${styleId}` });
    if (readback.storyRunStyles.includes(styleId)) mismatches.push({ reference: null, expected: `${styleId} in body and note text only`, actual: `${styleId} applied in a header, footer or endnote` });
  }
  return mismatches;
}

/**
 * The cross-reference character style (#1713): every number
 * `{% xref /%}` without `style="none"`, in the body and in notes, must be a
 * REF field all of whose runs (begin, instruction, separator, result, end)
 * carry the profile's style, with the "Section " of `format="section"`, or a
 * bare number's label and its space (#1780), before it; every other REF field (a text reference, `style="none"`, or
 * any reference when the profile defines no style) none. The characters of
 * body and note text carrying the style must be exactly those, and no
 * header, footer or endnote may apply it. The expectation is read from the
 * source and the profile, never from the lowering; the style's own
 * definition is compared by the named-style check. Undefined when the
 * profile defines no style, no REF field carries one and no reference has a label. Negative controls
 * expect the first styled reference unstyled, and the first unstyled one
 * styled.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.51
 */
export function crossReferenceStyleCheck(profile: Pick<CreationProfile, 'crossReference'>, expected: SourceProjection, readback: CreationReadback): CrossReferenceStyleCheck | undefined {
  const styleId = crossReferenceStyleId(profile);
  const xrefs = expected.crossReferences ?? [];
  // Without the style, a labelled reference still needs its label unstyled and exact (#1780), so the check runs; so
  // does a reference with a suffix (#1824).
  const labelled = xrefs.some((xref) => xref.label !== undefined || xref.lead !== undefined || xref.suffix !== undefined);
  if (styleId === undefined && !labelled && readback.crossReferenceRunStyles.every((site) => site.field === null)) return undefined;
  const mismatches = crossReferenceStyleMismatches(xrefs, styleId, readback);
  const styledIndex = xrefs.findIndex((xref) => expectedReferenceStyle(xref, styleId) !== null);
  const unstyledIndex = xrefs.findIndex((xref) => expectedReferenceStyle(xref, styleId) === null);
  // A number reference expected with style="none", or a text reference expected as a number reference, must be told apart.
  const flip = (index: number, change: (xref: SourceCrossReference) => SourceCrossReference) => xrefs.map((xref, at) => (at === index ? change(xref) : xref));
  const negativeControls: CrossReferenceStyleCheck['negativeControls'] = {
    styleDropped: styledIndex === -1 ? 'not applicable' : crossReferenceStyleMismatches(flip(styledIndex, (xref) => ({ ...xref, unstyled: true })), styleId, readback).length > 0,
    styleLeaked: unstyledIndex === -1 || styleId === undefined ? 'not applicable'
      : crossReferenceStyleMismatches(flip(unstyledIndex, (xref) => {
        const { unstyled: _unstyled, ...rest } = xref;
        void _unstyled;
        return { ...rest, show: 'number' };
      }), styleId, readback).length > 0,
  };
  const characters = styleId === undefined ? 0 : readback.characterStyleCharacters[styleId] ?? 0;
  const expectedCharacters = expectedStyledCharacters(xrefs, styleId);
  const controlsOk = Object.values(negativeControls).every((control) => control !== false);
  const passed = mismatches.length === 0 && controlsOk;
  return {
    passed,
    styleId: styleId ?? null,
    references: { styled: xrefs.filter((xref) => expectedReferenceStyle(xref, styleId) !== null).length, fields: readback.crossReferenceRunStyles.length },
    characters: { expected: expectedCharacters, actual: characters },
    mismatches,
    negativeControls,
    ...(passed ? {} : { detail: mismatches.length > 0 ? `${mismatches[0]!.reference === null ? 'document' : `reference ${mismatches[0]!.reference}`}: expected ${mismatches[0]!.expected}, read ${mismatches[0]!.actual}` : 'a negative control was not detected' }),
  };
}

/** Where the source's `{% fnref /%}` tags and the references placed in the DOCX (`placed` of them) disagree. */
function footnoteReferenceMismatches(expected: SourceProjection, placed: number): string[] {
  const inventory = expected.footnoteReferenceInventory ?? [];
  const walked = (expected.footnotes ?? []).map((note) => note.id).sort();
  const mismatches: string[] = [];
  if (JSON.stringify(walked) !== JSON.stringify(inventory)) mismatches.push(`source tags ${inventory.join(', ') || 'none'}; text walker reached ${walked.join(', ') || 'none'}`);
  if (placed !== inventory.length) mismatches.push(`source tags ${inventory.length} footnote reference(s); the DOCX places ${placed} w:footnoteReference element(s)`);
  return mismatches;
}

/** The read-back with bookmark `name` ending one character early: a bookmark that misses the last character of its target. */
function shortenBookmark(readback: CreationReadback, name: string): CreationReadback {
  return {
    ...readback,
    bookmarks: (readback.bookmarks ?? []).map((bookmark) => (bookmark.name === name && bookmark.text !== undefined ? { ...bookmark, text: bookmark.text.slice(0, -1) } : bookmark)),
  };
}

/** The `w:pgNumType w:fmt` of each page numeral. */
const PAGE_NUMERAL_FORMATS: Readonly<Record<PageNumeral, string | undefined>> = { decimal: undefined, 'lower-roman': 'lowerRoman', 'upper-roman': 'upperRoman' };

/**
 * Each section's `w:pgNumType` against the source (#1426): the format of
 * the footer it shows, roman or decimal, and the page number it restarts at.
 * Recorded when either side has one; the negative control expects the first
 * section's numbering changed and must fail.
 */
export function pageNumberingCheck(expected: SourceProjection, readback: CreationReadback): PageNumberingCheck | undefined {
  const want = readback.pageNumbering.map((_, section) => {
    const entry = expected.pageNumbering?.[section];
    const format = entry ? PAGE_NUMERAL_FORMATS[entry.numeral] : undefined;
    return format === undefined && entry?.start === undefined ? null : { ...(format ? { format } : {}), ...(entry?.start === undefined ? {} : { start: entry.start }) };
  });
  if ([...want, ...readback.pageNumbering].every((entry) => entry === null)) return undefined;
  const differs = (expectation: typeof want) => JSON.stringify(expectation) !== JSON.stringify(readback.pageNumbering);
  const negativeControlDetected = differs(want.map((entry, section) => (section === 0 ? (entry === null ? { format: 'lowerRoman' } : null) : entry)));
  const passed = !differs(want) && negativeControlDetected;
  return {
    passed,
    sections: want,
    negativeControlDetected,
    ...(passed ? {} : { detail: differs(want) ? `expected ${JSON.stringify(want)}, read ${JSON.stringify(readback.pageNumbering)}` : 'a negative control was not detected' }),
  };
}

/**
 * The table of contents against the TC entries it lists (#1426): its
 * instruction is the one create writes, and its cached result holds one
 * paragraph per TC entry of levels 1 to 3, in document order, with the
 * entry's text in the `toc n` style of its level. That is what Word and
 * LibreOffice list when they update the field, so a stale cached result
 * fails; the negative control expects a changed first entry and must fail.
 * The source oracle checks the entries themselves (the round trip).
 *
 * With `pageNumbers` (`{% toc page-numbers=true /%}`, #1781) the
 * instruction has no `\n`, and each entry reads its text, a tab and its
 * page number: a PAGEREF to the hidden `_Toc` bookmark of the paragraph
 * holding its TC entry, caching `pages[i]` (empty without pages). Whether
 * that number is the page the heading lands on is the PDF check's to say.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.68
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
 */
export function tableOfContentsCheck(readback: CreationReadback, options: { pageNumbers?: boolean; pages?: readonly string[] } = {}): TableOfContentsCheck | undefined {
  const toc = readback.tableOfContents;
  if (!toc?.instruction) return undefined;
  const pageNumbers = options.pageNumbers === true;
  const instruction = tableOfContentsInstruction({ levels: { from: 1, to: TOC_STYLES.length }, ...(pageNumbers ? { pageNumbers: true as const } : {}) });
  const listed = toc.tcEntries.filter((entry) => entry.level >= 1 && entry.level <= TOC_STYLES.length);
  const expected = listed.map((entry, index) => {
    const page = options.pages?.[index] ?? '';
    return pageNumbers
      ? { text: `${entry.text}\t${page}`, style: TOC_STYLES[entry.level - 1]!, pageReference: { bookmark: entry.bookmark ?? '(no _Toc bookmark on its paragraph)', result: page } }
      : { text: entry.text, style: TOC_STYLES[entry.level - 1]! };
  });
  const mismatchesOf = (want: typeof expected): string[] => {
    const out: string[] = [];
    if (toc.instruction !== instruction) out.push(`instruction ${JSON.stringify(toc.instruction)}, expected ${JSON.stringify(instruction)}`);
    if (pageNumbers && options.pages && options.pages.length !== listed.length) out.push(`${options.pages.length} page numbers for ${listed.length} entries`);
    for (let index = 0; index < Math.max(want.length, toc.entries.length); index += 1) {
      const entry = want[index];
      const read = toc.entries[index];
      if (!entry || !read || normalizeOracleText(entry.text) !== normalizeOracleText(read.text) || entry.style !== read.style
        || JSON.stringify(entry.pageReference ?? null) !== JSON.stringify(read.pageReference ?? null)) {
        out.push(`entry ${index + 1}: expected ${JSON.stringify(entry ?? null)}, cached ${JSON.stringify(read ?? null)}`);
      }
    }
    return out;
  };
  const mismatches = mismatchesOf(expected);
  const negativeControlDetected = expected.length === 0 ? false : mismatchesOf([{ ...expected[0]!, text: `${expected[0]!.text} x` }, ...expected.slice(1)]).length > 0;
  const passed = mismatches.length === 0 && negativeControlDetected;
  return {
    passed,
    entries: toc.entries.length,
    tcEntries: toc.tcEntries.length,
    negativeControlDetected,
    ...(pageNumbers ? { pageNumbers: options.pages ? 'measured' as const : 'empty' as const } : {}),
    ...(passed ? {} : { detail: mismatches.length > 0 ? mismatches.slice(0, 3).join('; ') : 'a negative control was not detected' }),
  };
}

export function crossReferenceCheck(expected: SourceProjection, readback: CreationReadback): CrossReferenceCheck | undefined {
  const xrefs = expected.crossReferences ?? [];
  const inventory = expected.crossReferenceInventory ?? [];
  const sites = (readback.crossReferences?.length ?? 0) + (readback.footnoteCrossReferences?.length ?? 0);
  if (xrefs.length === 0 && sites === 0 && inventory.length === 0) return undefined;
  const targets = expected.crossReferenceTargets ?? {};
  const mismatches = crossReferenceMismatches(xrefs, expected, readback);
  // Every tag in the source must have been placed: a tag the text walker never reached would otherwise drop
  // out of the expectation and the document together.
  const placed = xrefs.map((xref) => `${xref.to}|${sourceCrossReferenceForm(xref)}`).sort();
  if (JSON.stringify(placed) !== JSON.stringify(inventory)) {
    mismatches.push({ reference: 0, expected: `source tags ${inventory.join(', ')}`, actual: `placed ${placed.join(', ') || 'none'}` });
  }
  const detects = (mutated: SourceCrossReference[], shiftFirst = 0, against = readback) => crossReferenceMismatches(mutated, expected, against, shiftFirst).length > 0;
  const first = xrefs[0];
  const other = first ? Object.keys(targets).find((id) => id !== first.to && normalizeOracleText(targets[id]!) !== normalizeOracleText(targets[first.to] ?? '')) : undefined;
  // A number reference changes its number switch; a text reference gains one.
  const switched = (xref: SourceCrossReference): SourceCrossReference =>
    xref.show === 'text' ? { ...xref, show: 'number', number: 'full' } : { ...xref, number: xref.number === 'full' ? 'paragraph' : 'full' };
  const textReference = xrefs.find((xref) => xref.show === 'text');
  // A relative reference that shows less than its full number: expecting the full number must fail.
  const relativeIndex = xrefs.findIndex((xref) => xref.number === 'relative' && xref.show === 'number' && xref.fullNumber !== undefined && xref.fullNumber !== xref.shown);
  const negativeControls: CrossReferenceCheck['negativeControls'] = {
    switchChanged: first ? detects([switched(first), ...xrefs.slice(1)]) : 'not applicable',
    retargeted: first && other ? detects([{ ...first, to: other }, ...xrefs.slice(1)]) : 'not applicable',
    moved: first ? detects([...xrefs], 1) : 'not applicable',
    textExtent: textReference ? detects(xrefs, 0, shortenBookmark(readback, bookmarkNameForSlug(textReference.to))) : 'not applicable',
    relativeContext: relativeIndex === -1 ? 'not applicable'
      : detects(xrefs.map((xref, index) => (index === relativeIndex ? { ...xref, shown: xref.fullNumber! } : xref))),
  };
  const controlsOk = Object.values(negativeControls).every((value) => value !== false);
  const passed = mismatches.length === 0 && controlsOk;
  return {
    passed,
    references: {
      expected: inventory.length,
      actual: sites,
      text: inventory.filter((entry) => entry.endsWith('|text')).length,
      relative: inventory.filter((entry) => entry.endsWith('|relative')).length,
    },
    mismatches,
    negativeControls,
    ...(passed ? {} : { detail: `${mismatches.length} cross-reference mismatch(es)${controlsOk ? '' : '; a negative control was not detected'}` }),
  };
}

/** Whitespace runs collapsed and NFC: how note texts are compared and searched. */
const collapse = (value: string): string => value.normalize('NFC').replace(/[\s\u00a0]+/gu, ' ').trim();

/**
 * A part's text content and its attribute values, read through the DOM:
 * entities and character references decoded, whitespace collapsed, each
 * attribute value kept apart from the others. A part that does not parse as
 * XML (media, or a malformed part, which the package check refuses) has
 * neither; the raw search still covers it.
 */
function partViews(xml: string): { text: string; attributes: string } {
  if (!xml.trimStart().startsWith('<')) return { text: '', attributes: '' };
  try {
    const root = parseXml(xml).documentElement;
    if (!root) return { text: '', attributes: '' };
    const values: string[] = [];
    for (const element of [root, ...Array.from(root.getElementsByTagName('*'))]) {
      for (const attribute of Array.from(element.attributes)) values.push(collapse(attribute.value));
    }
    return { text: collapse(root.textContent ?? ''), attributes: values.join('\u0000') };
  } catch {
    return { text: '', attributes: '' };
  }
}

/**
 * What the leak check searches for, for one dropped note paragraph: the
 * paragraph, and each of its sentences of at least 16 characters, so a leak
 * of one sentence is caught as well as the whole. Shorter fragments are not
 * certified. The caller leaves out fragments the source renders anyway.
 */
const LEAK_FRAGMENT_MIN = 16;
function leakFragments(paragraph: string): string[] {
  const sentences = paragraph.split(/(?<=[.!?;:])\s+/u).map(collapse).filter((sentence) => sentence.length >= LEAK_FRAGMENT_MIN);
  return [paragraph, ...sentences];
}

const escapeXml = (value: string): string => value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;');

/** Each quote's family: the straight quote and its two curly ones. */
const QUOTE_FAMILY: Readonly<Record<string, readonly string[]>> = Object.fromEntries([['"', '\u201c', '\u201d'], ["'", '\u2018', '\u2019']].flatMap((family) => family.map((quote) => [quote, family])));

/** Every curly quote as its straight one, so a search finds text whatever smart quotes did to it (#1801). */
const foldQuotes = (value: string): string => value.replace(/[\u2018\u2019]/gu, "'").replace(/[\u201c\u201d]/gu, '"');

/**
 * Whether `view` holds `needle` where `folded` (the view read through the same quote folding as `needle`) does, at a
 * place whose own spelling in `view` is not one of `allowed` (every place counts without `allowed`).
 */
function holdsOtherSpelling(view: string, folded: string, needle: string, allowed: ReadonlySet<string> | undefined): boolean {
  if (!allowed) return folded.includes(needle);
  for (let at = folded.indexOf(needle); at !== -1; at = folded.indexOf(needle, at + 1)) {
    if (!allowed.has(view.slice(at, at + needle.length))) return true;
  }
  return false;
}

/** Raw XML with each entity or character reference for a straight or curly quote written as the quote itself. */
const decodeQuoteReferences = (raw: string): string => raw
  .replace(/&quot;/giu, '"')
  .replace(/&apos;/giu, "'")
  .replace(/&#(?:0*(34|39|8216|8217|8220|8221)|[xX]0*(22|27|2018|2019|201[cdCD]));/gu, (_, decimal: string | undefined, hex: string | undefined) => String.fromCodePoint(decimal === undefined ? Number.parseInt(hex!, 16) : Number(decimal)));

/**
 * The parts (by name) whose text, attribute values or raw XML hold one of `texts`. With `quotesFolded` (smart
 * quotes, #1801) both sides are searched with their curly quotes read as straight, so a note leaked with its quotes
 * curled, or not, is found either way, and the raw XML is also read with its straight quotes' references decoded, so
 * one written with escaped straight and literal curly quotes is found too. A text with `shownSpellings` (the
 * spellings the document shows of it) is found only where it is spelled otherwise, so the document's own text is
 * not reported.
 */
function leakingParts(parts: ReadonlyMap<string, string>, givenTexts: readonly string[], quotesFolded = false, shownSpellings: ReadonlyMap<string, ReadonlySet<string>> = new Map()): string[] {
  const leaked: string[] = [];
  const fold = quotesFolded ? foldQuotes : (value: string) => value;
  const searches = givenTexts.map((given) => {
    const secret = fold(given);
    const allowed = shownSpellings.get(given);
    // Folding is one character for one, so a place in a folded view is the same place in the view.
    const rawAllowed = allowed && new Set([...allowed].flatMap((spelling) => [collapse(escapeXml(spelling)), spelling]));
    return { secret, escaped: collapse(escapeXml(secret)), allowed, rawAllowed };
  });
  for (const [name, xml] of parts) {
    const views = partViews(xml);
    const raw = collapse(xml);
    const [text, attributes, foldedRaw] = [fold(views.text), fold(views.attributes), fold(raw)];
    const decoded = quotesFolded ? decodeQuoteReferences(raw) : undefined;
    const foldedDecoded = decoded === undefined ? undefined : fold(decoded);
    if (searches.some(({ secret, escaped, allowed, rawAllowed }) => holdsOtherSpelling(views.text, text, secret, allowed)
      || holdsOtherSpelling(views.attributes, attributes, secret, allowed)
      || holdsOtherSpelling(raw, foldedRaw, escaped, rawAllowed)
      || holdsOtherSpelling(raw, foldedRaw, secret, rawAllowed)
      || (decoded !== undefined && holdsOtherSpelling(decoded, foldedDecoded!, secret, allowed)))) leaked.push(name);
  }
  return leaked;
}

/** Every part of a package as text, by name. */
async function packageParts(docx: Buffer): Promise<Map<string, string>> {
  const zip = await JSZip.loadAsync(docx);
  const parts = new Map<string, string>();
  for (const name of Object.keys(zip.files).sort()) {
    const file = zip.files[name]!;
    if (!file.dir) parts.set(name, await file.async('string'));
  }
  return parts;
}

/** The notes check (#1708); undefined when the source has no notes and the DOCX no comments. */
export async function notesCheck(
  source: string,
  settings: CreationNotesSettings,
  expected: SourceProjection,
  readback: CreationReadback,
  docx: Buffer,
  smartQuotes = false,
): Promise<NotesCheck | undefined> {
  const ast = Markdoc.parse(source);
  // Under smart quotes (#1801) the notes read as the build curls them, on the same tree before notes are resolved.
  if (smartQuotes) curlSourceQuotes(ast);
  const notes = readSourceNotes(ast);
  if (notes.anchors.length === 0 && readback.comments.length === 0) return undefined;
  const rendered = notes.anchors.flatMap((anchor) => anchor.rationales.map((rationale) => ({ anchor, rationale, as: noteRendering(rationale, settings) })));
  // Where each anchor kept for comments sits in the source projection: paragraph (non-empty paragraphs counted) and
  // the text before, inside and after it, compared with where each comment range reads back (#1708).
  const bodyTexts = expected.body.map((entry) => entry.text);
  const anchorPlaces = new Map<string, { entry: number; paragraph: number; text: string; start: number; end: number }>();
  expected.body.forEach((entry, index) => (entry.noteAnchors ?? []).forEach((anchor) => {
    anchorPlaces.set(anchor.id, { entry: index, paragraph: nonEmptyOrdinal(bodyTexts, index), text: entry.text, start: anchor.start, end: anchor.end });
  }));
  // The text an anchor shows. One holding cross-references (#1776) shows their numbers, which the source projection
  // gives: they are the last ones of the anchor's paragraph before where its text ends, the end of its comment range
  // or, in footnote mode, its first note's reference mark (footnote marks and ids pair up in reference order). The
  // anchor then spans from where its comment range starts, or, in footnote mode, as far back as its text reaches; each
  // reference taken must lie in that span and the projection must read the same text there, so a reference before
  // the anchor never stands in for one the projection lacks, and each must sit where its tag does in the anchor.
  const marks = expected.body.flatMap((entry, index) => (entry.footnoteMarks ?? []).map((offset) => ({ entry: index, offset })));
  const markOf = new Map((expected.footnotes ?? []).map((note, index) => [note.id, marks[index]] as const));
  // Null when the projection does not place every one of them: the note is then reported as misplaced (fails closed).
  const anchorText = (anchor: SourceAnchor): string | null => {
    const count = anchorCrossReferences(anchor.node);
    if (count === 0) return collapse(anchor.text);
    const place = anchorPlaces.get(anchor.id);
    const end = place ? { entry: place.entry, offset: place.end } : markOf.get(noteFootnoteId(anchor.id, 0));
    if (end === undefined) return null;
    const taken = (expected.crossReferences ?? [])
      .filter((xref) => xref.story === 'body' && xref.entry === end.entry && xref.offset + xref.length <= end.offset)
      .slice(-count);
    if (taken.length !== count) return null;
    // The whitespace at an anchor's edges is outside its range and before its footnote reference (#1756).
    const shown = anchorShownText(anchor.node, taken.map((xref) => xref.shown));
    const text = shown.text.trim();
    const leading = shown.text.length - shown.text.trimStart().length;
    const start = place ? place.start : end.offset - text.length;
    if (start < 0 || taken.some((xref, index) => xref.offset !== start + shown.offsets[index]! - leading)) return null;
    if (normalizeOracleText(expected.body[end.entry]!.text.slice(start, end.offset)) !== normalizeOracleText(text)) return null;
    return collapse(text);
  };
  // A JSON tuple, so no character in the text can make two places read alike.
  const placeKey = (paragraph: number, text: string, start: number, end: number): string =>
    JSON.stringify([paragraph, normalizeOracleText(text.slice(0, start)), normalizeOracleText(text.slice(start, end)), normalizeOracleText(text.slice(end))]);
  const comments = rendered.filter((note) => note.as === 'comment').map(({ anchor, rationale }) => {
    const place = anchorPlaces.get(anchor.id);
    return {
      text: anchorText(anchor),
      body: collapse(rationale.paragraphs.join(' ')),
      place: place ? placeKey(place.paragraph, place.text, place.start, place.end) : null,
    };
  });
  const footnotes = rendered.filter((note) => note.as === 'footnote').map(({ anchor, rationale }) => ({
    anchor: anchorText(anchor),
    paragraphs: rationale.paragraphs.map((paragraph, index) => collapse(index === 0 ? `${settings.leadIn ? `${settings.leadIn} ` : ''}${paragraph}` : paragraph)),
  }));
  // Footnotes in reference order, read from the fresh parse: null for one of the source's own, else the index of the
  // note footnote, which follows its anchor. A note footnote is then matched by number, never by its text.
  // Walked children first, so a nested anchor's notes (#1755) come before those of the anchor holding it.
  const sequence: Array<number | null> = [];
  const footnoteSlot = new Map(rendered.filter((note) => note.as === 'footnote').map(({ rationale }, index) => [rationale, index]));
  const walk = (node: typeof ast): void => {
    if (node.type === 'tag' && (node.tag === 'footnote' || node.tag === 'rationale')) return;
    if (node.type === 'tag' && node.tag === 'fnref') {
      sequence.push(null);
      return;
    }
    node.children.forEach(walk);
    const anchor = node.type === 'tag' && node.tag === 'ntd' ? notes.anchors.find((candidate) => candidate.node === node) : undefined;
    for (const rationale of anchor?.rationales ?? []) {
      if (noteRendering(rationale, settings) === 'footnote') sequence.push(footnoteSlot.get(rationale)!);
    }
  };
  walk(ast);
  const authorFootnotes = sequence.filter((slot) => slot === null).length;

  // Mismatch messages name comments and footnotes by number and quote only source text that is rendered (anchor
  // text), never what was read back: a misplaced or leaked note must not be copied into errors or the certificate.
  const placementMismatches = (wantComments: typeof comments, wantFootnotes: typeof footnotes): string[] => {
    const out: string[] = [];
    if (readback.comments.length !== wantComments.length) out.push(`expected ${wantComments.length} comment(s), read ${readback.comments.length}`);
    wantComments.forEach((want, index) => {
      const got = readback.comments[index];
      if (!got) return;
      if (want.text === null) out.push(`comment ${index + 1} is on an anchor whose cross-references the source projection does not place`);
      if (got.text === null || collapse(got.text) !== want.text) out.push(`comment ${index + 1} does not cover exactly its anchor ${JSON.stringify(want.text)}`);
      else if (got.text !== got.text.trim()) out.push(`comment ${index + 1} covers space outside its anchor ${JSON.stringify(want.text)}`);
      const gotPlace = got.start && got.end && got.start.paragraph === got.end.paragraph
        ? placeKey(nonEmptyOrdinal(readback.paragraphs, got.start.paragraph), readback.paragraphs[got.start.paragraph] ?? '', got.start.offset, got.end.offset)
        : null;
      if (want.place === null || gotPlace !== want.place) out.push(`comment ${index + 1} is not on its anchor ${JSON.stringify(want.text)} where the source places it`);
      if (collapse(got.body.join(' ')) !== want.body) out.push(`comment ${index + 1} does not read as its note`);
      // A field's result reads back at the field's end, so a marker inside a field reads like one beside it (#1776).
      if (got.insideField) out.push(`comment ${index + 1} opens, closes or is referenced inside a field instead of around it`);
      if (!got.reference) out.push(`comment ${index + 1} has no reference in the body`);
      else if (!got.end || got.reference.paragraph !== got.end.paragraph || got.reference.offset !== got.end.offset) out.push(`comment ${index + 1} is referenced away from the end of its anchor`);
    });
    if (readback.footnotes.length !== authorFootnotes + wantFootnotes.length) {
      out.push(`expected ${authorFootnotes} footnote(s) of the source and ${wantFootnotes.length} note footnote(s), read ${readback.footnotes.length}`);
    }
    sequence.forEach((slot, index) => {
      if (slot === null) return;
      const want = wantFootnotes[slot];
      const paragraphs = readback.footnotes[index];
      if (!want || !paragraphs) return;
      // The first paragraph opens with what follows the note's number, as the read-back finds it: a space, a tab or nothing.
      const separator = { space: ' ', tab: '\t' }[readback.footnoteSeparators?.[index] ?? ''] ?? '';
      const got = paragraphs.map((paragraph, p) => collapse(p === 0 && separator !== '' && paragraph.startsWith(separator) ? paragraph.slice(separator.length) : paragraph));
      if (JSON.stringify(got) !== JSON.stringify(want.paragraphs)) out.push(`footnote ${index + 1} does not read as note ${slot + 1} with its lead-in`);
      const reference = readback.footnoteReferences[index];
      const before = reference ? collapse((readback.paragraphs[reference.paragraph] ?? '').slice(0, reference.offset)) : '';
      if (want.anchor === null) out.push(`footnote ${index + 1} (note ${slot + 1}) is on an anchor whose cross-references the source projection does not place`);
      else if (!before.endsWith(want.anchor)) out.push(`footnote ${index + 1} (note ${slot + 1}) is not referenced right after its anchor ${JSON.stringify(want.anchor)}`);
    });
    return out;
  };
  const mismatches = placementMismatches(comments, footnotes);
  // Placement negative controls, each of which must be detected: a missing comment, the first comment expected on the
  // same text one paragraph on (a range moved to an identical span elsewhere), and the first note footnote expected
  // without its lead-in and text. With no rendered note, a fake expected comment.
  const movedPlace = (place: string | null): string => {
    const [paragraph = 0, ...rest] = place === null ? [] : JSON.parse(place) as [number, string, string, string];
    return JSON.stringify([paragraph + 1, ...rest]);
  };
  const controls = [
    ...(comments.length > 0 ? [
      placementMismatches(comments.slice(1), footnotes),
      placementMismatches(comments.map((comment, index) => (index === 0 ? { ...comment, place: movedPlace(comment.place) } : comment)), footnotes),
    ] : []),
    ...(footnotes.length > 0 ? [placementMismatches(comments, footnotes.map((note, index) => (index === 0 ? { ...note, paragraphs: ['x'] } : note)))] : []),
    ...(comments.length === 0 && footnotes.length === 0 ? [placementMismatches([{ text: 'x', body: 'x', place: null }], footnotes)] : []),
  ];
  const placedControl = controls.every((found) => found.length > 0);

  // Leak check: the text of every note that is not rendered. Text the source renders anyway is not secret (#1747): an
  // internal note often quotes the clause it discusses. A fragment (the paragraph or one of its sentences) that lies
  // within one rendered text, after `collapse`, is left out of the search; everything else of the note is searched,
  // including the whole paragraph when it holds anything beyond the quote. Matching is exact and case-sensitive, like
  // the search itself, so a quote in other letter case is still searched. A body entry's text leaves out its footnote
  // reference marks, as a quote typed from the page does: text that differs from what the reader sees only by a
  // reference mark (or by whitespace) holds nothing the document does not show, so it is not secret.
  const shown = [
    ...expected.body.map((entry) => entry.text),
    ...(expected.footnotes ?? []).flatMap((note) => note.paragraphs),
    ...expected.footers.flatMap((story) => story ?? []),
    ...(expected.headers ?? []).flatMap((story) => story ?? []),
    ...(expected.firstPage ?? []).flatMap((entry) => [...(entry?.header ?? []), ...(entry?.footer ?? [])]),
    // Of the frontmatter, only the document properties it writes, which the properties check verifies in docProps.
    // Settings such as `heading-numbers: legal` or `notes: none` are never written as text, so they shield nothing;
    // the running header and footer text is in the stories above.
    ...Object.values(expectedCreationProperties(parseCreationFrontmatter(ast.attributes.frontmatter as string | undefined))).filter((value): value is string => typeof value === 'string'),
    ...comments.map((comment) => comment.body),
    ...footnotes.flatMap((note) => note.paragraphs),
    // A header or footer line holds the oracle's page-field markers (`Page \u0000PAGE of \u0000NUMPAGES`), which the
    // DOCX shows as numbers: each marker is a boundary between literal spans, so its field name shields nothing.
  ].map((text) => text.replaceAll(PAGE_NUMBER_FIELD, '\u0000').replaceAll(PAGE_COUNT_FIELD, '\u0000')).map(collapse).filter(Boolean).join('\u0000');
  const isShown = (fragment: string): boolean => shown.includes(fragment);
  // Under smart quotes (#1801) a note's quotes are curled where it was written and a {% literal %} keeps its straight
  // ones, so a fragment with quotes the document shows, with these quotes or others, is shown in its words, and
  // searching for it with quotes folded would find the document's own text. Such a fragment is searched for with quotes
  // folded, and found wherever it is spelled otherwise than the document shows it.
  const shownFolded = smartQuotes ? foldQuotes(shown) : shown;
  const isRespelled = (fragment: string): boolean => smartQuotes && /["'\u2018\u2019\u201c\u201d]/u.test(fragment) && shownFolded.includes(foldQuotes(fragment));
  const droppedNotes = rendered.filter((note) => note.as === null).map(({ rationale }) => rationale.paragraphs.map(collapse).filter(Boolean));
  const droppedParagraphs = [...new Set(droppedNotes.flat())];
  const fragments = [...new Set(droppedParagraphs.flatMap(leakFragments))];
  const respelled = fragments.filter(isRespelled);
  const secrets = fragments.filter((fragment) => !isShown(fragment) && !isRespelled(fragment));
  const checked = [...secrets, ...respelled];
  const shownSpellings = new Map(respelled.map((fragment) => {
    const spellings = new Set<string>();
    const folded = foldQuotes(fragment);
    for (let at = shownFolded.indexOf(folded); at !== -1; at = shownFolded.indexOf(folded, at + 1)) spellings.add(shown.slice(at, at + fragment.length));
    return [fragment, spellings] as const;
  }));
  const shownTexts = fragments.length - checked.length;
  // A paragraph within rendered text has every sentence within it too, so such a note has nothing left to search.
  const fullyShownNotes = droppedNotes.filter((paragraphs) => paragraphs.every(isShown)).length;
  const parts = await packageParts(docx);
  const search = (from: ReadonlyMap<string, string>): string[] => {
    const found = new Set([...(secrets.length === 0 ? [] : leakingParts(from, secrets, smartQuotes)), ...(respelled.length === 0 ? [] : leakingParts(from, respelled, true, shownSpellings))]);
    return [...from.keys()].filter((name) => found.has(name));
  };
  const leakedParts = checked.length === 0 ? [] : search(parts);
  // Leak negative controls, one per channel, each of which must be detected in word/document.xml: a dropped note
  // split over two runs; the same as an attribute value whose first character is a character reference; and the
  // shortest certified fragment alone, in a paragraph with other text.
  let leakControl: boolean | 'not applicable' = 'not applicable';
  if (checked.length > 0) {
    const plant = (markup: string): boolean => {
      const planted = new Map(parts);
      planted.set('word/document.xml', (parts.get('word/document.xml') ?? '').replace('</w:body>', `${markup}</w:body>`));
      return search(planted).includes('word/document.xml');
    };
    // A fragment the document shows (under smart quotes) is planted in a spelling the document does not show, as a
    // leak of it would be: itself, or itself with one quote changed to another of its family. One with no such spelling
    // has none a leak could take that this search can find in one change, and is not planted.
    const leaked = (text: string): string | undefined => {
      const allowed = shownSpellings.get(text);
      if (!allowed || !allowed.has(text)) return text;
      for (let at = 0; at < text.length; at += 1) {
        const family = QUOTE_FAMILY[text[at]!];
        for (const quote of family ?? []) {
          const spelling = `${text.slice(0, at)}${quote}${text.slice(at + 1)}`;
          if (!allowed.has(spelling)) return spelling;
        }
      }
      return undefined;
    };
    // The first dropped paragraph still searched (one exists whenever any fragment is, since a paragraph within
    // rendered text has every sentence within it), never a paragraph left out as rendered text.
    const plantable = (texts: readonly string[]): string | undefined => texts.map(leaked).find((text) => text !== undefined);
    const secret = plantable([...droppedParagraphs.filter((paragraph) => checked.includes(paragraph)), ...checked]);
    const fragment = plantable([...checked].sort((a, b) => a.length - b.length));
    if (secret !== undefined && fragment !== undefined) {
      const half = Math.max(1, Math.floor(secret.length / 2));
      leakControl = plant(`<w:p><w:r><w:t xml:space="preserve">${escapeXml(secret.slice(0, half))}</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${escapeXml(secret.slice(half))}</w:t></w:r></w:p>`)
        && plant(`<w:p><w:bookmarkStart w:id="999999" w:name="&#${secret.codePointAt(0)!};${escapeXml(secret.slice(String.fromCodePoint(secret.codePointAt(0)!).length))}"/></w:p>`)
        && plant(`<w:p><w:r><w:t xml:space="preserve">Before. ${escapeXml(fragment)} After.</w:t></w:r></w:p>`);
    }
  }
  const leakOk = leakedParts.length === 0 && leakControl !== false;
  const passed = mismatches.length === 0 && placedControl && leakOk;
  const details = [
    ...mismatches,
    ...(placedControl ? [] : ['the placement negative control was not detected']),
    ...(leakedParts.length > 0 ? [`text of a note that is not rendered appears in ${leakedParts.join(', ')}`] : []),
    ...(leakControl === false ? ['the leak negative control was not detected'] : []),
  ];
  const all = notes.rationales;
  return {
    passed,
    mode: settings.mode,
    internalIncluded: settings.includeInternal && rendered.some((note) => note.as !== null && note.rationale.visibility === 'internal'),
    anchors: notes.anchors.length,
    notes: {
      external: all.filter((rationale) => rationale.visibility === 'external-facing').length,
      internal: all.filter((rationale) => rationale.visibility === 'internal').length,
      rendered: rendered.filter((note) => note.as !== null).length,
      dropped: rendered.filter((note) => note.as === null).length,
      metadataAttributes: [...new Set(all.flatMap((rationale) => Object.keys(rationale.metadata)))].sort(),
    },
    placed: { expected: comments.length + footnotes.length, actual: readback.comments.length + Math.max(0, readback.footnotes.length - authorFootnotes), mismatches, negativeControlDetected: placedControl },
    leak: { checkedTexts: checked.length, shownTexts, fullyShownNotes, parts: parts.size, leakedParts, negativeControlDetected: leakControl },
    ...(passed ? {} : { detail: details.slice(0, 4).join('; ') }),
  };
}

export type CreateDocumentOptions = {
  /** Parsed JSON house-style profile; merged over the default. */
  profile?: unknown;
  /** Exact profile bytes when it came from a file, for the certificate hash. */
  profileSource?: string | Buffer;
  /** Banner line for the text mirror (for example the output file name). */
  mirrorLabel?: string;
  /**
   * Diagnostics and tests only: rewrite the lowering before generation. It
   * lets a test corrupt the lowering (drop a paragraph from both the spec and
   * its projection) to prove the round-trip oracle does not depend on it.
   */
  transformLowering?: (lowering: CreationLowering) => CreationLowering;
  /**
   * `--warn-on-bare-xref` (#1741): scan the source for section and article references
   * typed as plain text and report each as an `XREF_BARE_TEXT` warning in
   * `lowering.bareReferences`. Off by default: without it nothing is scanned
   * and `bareReferences` is empty. Warnings never change the outputs.
   */
  warnOnBareXref?: boolean;
  /**
   * Throw `XREF_BARE_TEXT` (#1711) when the source holds a section reference
   * typed as plain text, before anything is generated or verified. Implies
   * `warnOnBareXref`.
   */
  failOnBareXref?: boolean;
  /**
   * Notes to draft (#1708): the mode, overriding the frontmatter's `notes:`
   * (default comments), and the opt-in that also renders internal notes as
   * comments.
   */
  notes?: CreationNotesOptions;
  /**
   * With `{% toc page-numbers=true /%}` (#1781): the page number each table-of-contents entry caches, one per entry
   * in entry order (see {@link CreationLoweringOptions.tableOfContentsPages}). The create command measures them
   * from its LibreOffice render; without them each entry's page number is empty until the reader updates fields.
   */
  tableOfContentsPages?: readonly string[];
};

export type CreatedDocument = {
  docx: Buffer;
  /** Text mirror built from the read-back, never from the source. */
  text: string;
  readback: CreationReadback;
  lowering: CreationLowering;
  certificate: CreationCertificate;
};

const sha256 = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');

/** Footer (or header) paragraphs of each section from re-imported Markdoc: the story bound to `<section>:<slot>`. */
function importedFooters(ir: ReturnType<typeof requireMarkdoc>, sections: number, kind: 'header' | 'footer' = 'footer', slot: 'default' | 'first' = 'default'): Array<string[] | null> {
  const stories = ir.stories ?? [];
  const storyParagraphs = ir.storyScaffold ?? [];
  return Array.from({ length: sections }, (_, section) => {
    const story = stories.find((entry) => entry.kind === kind && entry.bindings.includes(`${section}:${slot}`));
    return story ? storyParagraphs.filter((paragraph) => paragraph.story === story.id).map((paragraph) => paragraph.originalText) : null;
  });
}

/**
 * Compare each section's expected header or footer with the imported one. A
 * section without a reference on one side passes only when the other side has
 * no text either.
 */
function compareStories(expected: ReadonlyArray<string[] | null>, actual: ReadonlyArray<string[] | null>, sections: number): StoryComparison[] {
  return Array.from({ length: Math.max(sections, expected.length) }, (_, section) => {
    const want = expected[section] ?? null;
    const got = actual[section] ?? null;
    if (want === null || got === null) {
      const passed = (want === null || want.every((line) => !normalizeEmpty(line))) && (got === null || got.every((line) => !normalizeEmpty(line)));
      return { section, expected: want, actual: got, passed };
    }
    const comparison = compareParagraphs(want.map((text) => ({ text })), got);
    return { section, expected: want, actual: got, comparison, passed: comparison.passed };
  });
}

/** True when some section's expected story disagrees with the imported one (both present). */
function storiesDiffer(expected: ReadonlyArray<string[] | null>, actual: ReadonlyArray<string[] | null>): boolean {
  return expected.some((want, section) => {
    const got = actual[section] ?? null;
    return want !== null && got !== null && !compareParagraphs(want.map((text) => ({ text })), got).passed;
  });
}

/** A header or footer line with its own text removed and only its field markers kept ("Page \u0000PAGE" → "\u0000PAGE"). */
function fieldsOnly(line: string): string {
  return (line.match(/\u0000[A-Z]+/gu) ?? []).join(' ');
}

/** The first section whose header or footer has text of its own, and that story with the text deleted. */
function withoutStoryText(stories: ReadonlyArray<string[] | null>): { index: number; stories: Array<string[] | null> } {
  const index = stories.findIndex((story) => story?.some((line) => line.trim() && fieldsOnly(line) !== line.trim()));
  return { index, stories: stories.map((story, i) => (i === index ? story!.map(fieldsOnly).filter(Boolean) : story)) };
}

/** Note paragraphs in order, each note closed by a separator entry so a paragraph cannot move between notes unseen. */
function footnoteParagraphSequence(notes: ReadonlyArray<readonly string[]>): Array<{ text: string }> {
  return notes.flatMap((paragraphs, index) => [...paragraphs.map((text) => ({ text })), { text: `\u0000end of note ${index + 1}` }]);
}

/**
 * Where a reference sits: which non-empty body paragraph holds it (counted in document order, so empty
 * paragraphs, which import may omit or keep, do not shift it), and the text before and after it in that
 * paragraph, whitespace runs collapsed (the boundary space is kept, so "Alpha¹ beta" and "Alpha ¹beta" differ).
 */
type ReferencePlace = { paragraph: number; before: string; after: string };

function referencePlace(paragraph: number, text: string, offset: number): ReferencePlace {
  const collapse = (value: string) => value.normalize('NFC').replace(/[\s ]+/gu, ' ');
  return { paragraph, before: collapse(text.slice(0, offset)).trimStart(), after: collapse(text.slice(offset)).trimEnd() };
}

/** For each paragraph, the count of non-empty paragraphs before it: an occurrence index both sides derive alike. */
function paragraphOccurrences(texts: readonly string[]): number[] {
  let seen = 0;
  return texts.map((text) => {
    const index = seen;
    if (normalizeOracleText(text)) seen += 1;
    return index;
  });
}

const samePlace = (a: ReferencePlace | null, b: ReferencePlace | null) =>
  a === b || (a !== null && b !== null && a.paragraph === b.paragraph && a.before === b.before && a.after === b.after);

/** A printable form for diagnostics only; places are compared field by field, never as this string. */
const showPlace = (place: ReferencePlace | null) => (place ? `paragraph ${place.paragraph + 1}: ${place.before}‸${place.after}` : null);

function compareReferencePlaces(expected: readonly ReferencePlace[], actual: ReadonlyArray<ReferencePlace | null>): Array<{ note: number; expected: string | null; actual: string | null }> {
  return Array.from({ length: Math.max(expected.length, actual.length) }, (_, index) => ({ note: index + 1, expected: expected[index] ?? null, actual: actual[index] ?? null }))
    .filter((entry) => !samePlace(entry.expected, entry.actual))
    .map((entry) => ({ note: entry.note, expected: showPlace(entry.expected), actual: showPlace(entry.actual) }));
}

/** Compare the source's footnotes, and where they are referenced, with the footnote annotations re-imported from the DOCX. */
function footnoteRoundTrip(expected: SourceProjection, ir: ReturnType<typeof requireMarkdoc>): NonNullable<CreationCertificate['checks']['roundTrip']['footnotes']> | undefined {
  const want = (expected.footnotes ?? []).map((note) => note.paragraphs);
  const imported = ir.annotations.filter((annotation) => annotation.sourcePresentation === 'footnote');
  const got = imported.map((annotation) => annotation.body.map((paragraph) => paragraph.runs.map((run) => run.text).join('')));
  // Reference places straight from the source text, and from each imported anchor's paragraph and offset. The
  // paragraph occurrence is derived on each side independently: from the source body and from the imported scaffold.
  const sourceOccurrences = paragraphOccurrences(expected.body.map((entry) => entry.text));
  const sourceReferences = expected.body.flatMap((entry, index) => (entry.footnoteMarks ?? []).map((offset) => ({ paragraph: sourceOccurrences[index]!, text: entry.text, offset })));
  const wantPlaces = sourceReferences.map(({ paragraph, text, offset }) => referencePlace(paragraph, text, offset));
  const scaffoldOccurrences = paragraphOccurrences(ir.scaffold.map((paragraph) => paragraph.originalText));
  const gotPlaces = imported.map((annotation) => {
    if (annotation.anchor.kind !== 'point') return null;
    const { paragraphId, offset } = annotation.anchor.point;
    const index = ir.scaffold.findIndex((candidate) => candidate.id === paragraphId);
    return index === -1 ? null : referencePlace(scaffoldOccurrences[index]!, ir.scaffold[index]!.originalText, offset);
  });
  const referenceMismatches = compareReferencePlaces(wantPlaces, gotPlaces);
  // Two negative controls, each of which must be detected: the first reference in a non-empty paragraph moved to
  // the other end of its paragraph, and the first reference moved to a neighbouring paragraph occurrence.
  const movable = sourceReferences.findIndex(({ text }) => text.trim().length > 0);
  const moved = wantPlaces.map((place, index) => {
    if (index !== movable) return place;
    const { paragraph, text, offset } = sourceReferences[index]!;
    const other = referencePlace(paragraph, text, offset === 0 ? text.length : 0);
    return samePlace(other, place) ? referencePlace(paragraph, text, offset === text.length ? 0 : text.length) : other;
  });
  const shifted = wantPlaces.map((place, index) => (index === 0 ? { ...place, paragraph: place.paragraph === 0 ? 1 : place.paragraph - 1 } : place));
  const referenceControl = movable === -1 ? 'not applicable' as const
    : compareReferencePlaces(moved, gotPlaces).length > 0 && compareReferencePlaces(shifted, gotPlaces).length > 0;
  if (want.length === 0 && got.length === 0) return undefined;
  const actual = footnoteParagraphSequence(got).map((entry) => entry.text);
  const comparison = compareParagraphs(footnoteParagraphSequence(want), actual);
  const wordNote = want.findIndex((note) => note.some((paragraph) => paragraph.trim().split(/\s+/u).length >= 2));
  const mutated = want.map((note, index) => (index === wordNote
    ? note.map((paragraph, p) => (p === note.findIndex((text) => text.trim().split(/\s+/u).length >= 2) ? paragraph.trim().split(/\s+/u).slice(1).join(' ') : paragraph))
    : note));
  const negativeControlDetected = wordNote === -1 ? 'not applicable' as const : !compareParagraphs(footnoteParagraphSequence(mutated), actual).passed;
  return {
    comparison,
    notes: { expected: want.length, actual: got.length },
    negativeControlDetected,
    references: { passed: referenceMismatches.length === 0, mismatches: referenceMismatches, negativeControlDetected: referenceControl },
  };
}

/** A body paragraph as compared: its layout token (null for none), then its normalized text. */
type BodyLayout = { layout: string | null; text: string; generatedKeepNext?: true };

/**
 * Position by position over the non-empty body paragraphs: a layout must sit on the same paragraph on both sides,
 * and a laid-out paragraph must carry the same text. Text without a layout is the body comparison's job.
 */
function bodyLayoutMismatches(expected: readonly BodyLayout[], actual: readonly BodyLayout[]): ParagraphLayoutComparison['mismatches'] {
  const show = (entry: BodyLayout | undefined) => (entry ? `${entry.layout ?? 'no layout'} | ${entry.text}` : null);
  const out: ParagraphLayoutComparison['mismatches'] = [];
  for (let index = 0; index < Math.max(expected.length, actual.length); index += 1) {
    const a = expected[index];
    const b = actual[index];
    const layoutDiffers = (a?.layout ?? null) !== (b?.layout ?? null) || (a === undefined) !== (b === undefined);
    const textDiffers = (a?.layout != null || b?.layout != null) && a?.text !== b?.text;
    if (layoutDiffers || textDiffers) out.push({ paragraph: index + 1, expected: show(a), actual: show(b) });
  }
  return out;
}

/**
 * Each body paragraph's layout as the source calls for it (from `{% paragraph-layout %}`)
 * against the layout its own `w:pPr` sets (`w:jc`, `w:ind`) in the DOCX, position by
 * position over the non-empty paragraphs, or undefined when neither side has a
 * layout. The expectation never comes from the lowering. Empty paragraphs are left
 * out on both sides (create generates them after a table and as section breaks).
 */
function paragraphLayoutRoundTrip(expected: SourceProjection, readback: CreationReadback): ParagraphLayoutComparison | undefined {
  const kept = (entry: BodyLayout) => entry.text !== '' || entry.layout !== null;
  const wanted: BodyLayout[] = expected.body.map((entry) => ({ layout: entry.layout ?? null, text: normalizeOracleText(entry.text), ...(entry.generatedKeepNext ? { generatedKeepNext: true as const } : {}) })).filter(kept);
  const raw: BodyLayout[] = readback.paragraphs.map((text, index) => ({ layout: readback.layouts[index] ?? null, text: normalizeOracleText(text) })).filter(kept);
  // Create sets keep-with-next by its own rules (before a legend or a first signer, on a run-in article), which the
  // source does not spell out but the source oracle marks: a read-back keepNext the source does not ask for is set
  // aside only on a paragraph the oracle marks, so an authored keep that is missing and a keep anywhere else both fail.
  const found: BodyLayout[] = raw.map((entry, index) => {
    if (entry.layout === null || !wanted[index]?.generatedKeepNext || wanted[index]?.layout?.split(' ').includes('keepNext')) return entry;
    const rest = entry.layout.split(' ').filter((part) => part !== 'keepNext');
    // Read-back counts tab runs only beside another layout part, so with the keep set aside a count alone goes too
    // (a page-numbered contents entry kept with a signer, #1781).
    return { ...entry, layout: rest.every((part) => part.startsWith('tabRuns=')) ? null : rest.join(' ') };
  });
  const laidOut = (entries: readonly BodyLayout[]) => entries.filter((entry) => entry.layout !== null).length;
  if (laidOut(wanted) === 0 && laidOut(found) === 0) return undefined;
  const mismatches = bodyLayoutMismatches(wanted, found);
  // Three negative controls, each of which must be detected: the first layout changed, its paragraph dropped, and
  // its layout swapped with the nearest paragraph that lays out differently (the same text there or not).
  const first = wanted.findIndex((entry) => entry.layout !== null);
  // The nearest paragraph, either way, whose layout differs from the first layout.
  const neighbour = first === -1 ? undefined : Array.from({ length: wanted.length }, (_, distance) => [first + distance, first - distance]).flat()
    .find((index) => index >= 0 && index < wanted.length && wanted[index]!.layout !== wanted[first]!.layout);
  const detects = (mutated: BodyLayout[]) => bodyLayoutMismatches(mutated, found).length > 0;
  const negativeControls: ParagraphLayoutComparison['negativeControls'] = {
    changedLayout: first === -1 ? 'not applicable' : detects(wanted.map((entry, index) => (index === first ? { ...entry, layout: `${entry.layout} ind.right=1` } : entry))),
    droppedParagraph: first === -1 ? 'not applicable' : detects(wanted.filter((_, index) => index !== first)),
    movedLayout: first === -1 || neighbour === undefined ? 'not applicable'
      : detects(wanted.map((entry, index) => (index === first ? { ...entry, layout: wanted[neighbour]!.layout } : index === neighbour ? { ...entry, layout: wanted[first]!.layout } : entry))),
  };
  return {
    passed: mismatches.length === 0 && Object.values(negativeControls).every((value) => value !== false),
    paragraphs: { expected: laidOut(wanted), actual: laidOut(found) },
    mismatches,
    negativeControls,
  };
}

/** Run the independent round-trip comparison, with negative controls that must each be detected. */
function roundTripCheck(expected: SourceProjection, importedMarkdoc: string, sections: number, readback: CreationReadback): CreationCertificate['checks']['roundTrip'] {
  const ir = requireMarkdoc(importedMarkdoc);
  const paragraphLayout = paragraphLayoutRoundTrip(expected, readback);
  const footnotes = footnoteRoundTrip(expected, ir);
  const footnotesOk = !footnotes || (footnotes.comparison.passed && footnotes.notes.expected === footnotes.notes.actual && footnotes.negativeControlDetected !== false
    && footnotes.references.passed && footnotes.references.negativeControlDetected !== false);
  const actualBody = ir.scaffold.map((paragraph) => paragraph.originalText);
  const actualFooters = importedFooters(ir, sections);
  const actualHeaders = importedFooters(ir, sections, 'header');
  const actualFirst = { header: importedFooters(ir, sections, 'header', 'first'), footer: importedFooters(ir, sections, 'footer', 'first') };
  const body = compareParagraphs(expected.body, actualBody);
  const footers = compareStories(expected.footers, actualFooters, sections);
  const expectedHeaders = expected.headers ?? [];
  const headersRecorded = [...expectedHeaders, ...actualHeaders].some((story) => story !== null);
  const headers = compareStories(expectedHeaders, actualHeaders, sections);
  // A first-page slot is compared for every section that has one on either side.
  const expectedFirst = (slot: 'header' | 'footer') => Array.from({ length: Math.max(sections, expected.firstPage?.length ?? 0) }, (_, section) => expected.firstPage?.[section]?.[slot] ?? null);
  const firstSections = Array.from({ length: Math.max(sections, expected.firstPage?.length ?? 0) }, (_, section) => section)
    .filter((section) => expected.firstPage?.[section] || actualFirst.header[section] !== null || actualFirst.footer[section] !== null);
  const firstPage = (['header', 'footer'] as const).flatMap((slot) => {
    const compared = compareStories(expectedFirst(slot), actualFirst[slot], sections);
    return firstSections.map((section) => ({ ...compared[section]!, slot }));
  }).sort((a, b) => a.section - b.section);
  const detects = (mutated: SourceProjection) => {
    const mutatedBody = compareParagraphs(mutated.body, actualBody);
    const firstDiffers = (['header', 'footer'] as const).some((slot) => storiesDiffer(
      Array.from({ length: Math.max(sections, mutated.firstPage?.length ?? 0) }, (_, section) => mutated.firstPage?.[section]?.[slot] ?? null),
      actualFirst[slot],
    ));
    return !mutatedBody.passed || storiesDiffer(mutated.footers, actualFooters) || storiesDiffer(mutated.headers ?? [], actualHeaders) || firstDiffers;
  };
  // The first section with first-page slots. A slot with content is expected empty; an empty slot is expected
  // to show what the section's other pages show (its own header or footer, declared or inherited).
  const firstIndex = (expected.firstPage ?? []).findIndex((entry) => entry !== null);
  const hasContent = (lines: readonly string[] | null | undefined) => (lines ?? []).some((line) => normalizeEmpty(line) !== '');
  const runningOf = (stories: ReadonlyArray<string[] | null>) => stories.slice(0, firstIndex + 1).reverse().find((story) => story !== null) ?? null;
  const firstPageControl = (slot: 'header' | 'footer'): boolean | 'not applicable' => {
    const entry = expected.firstPage![firstIndex]!;
    const running = runningOf(slot === 'header' ? expectedHeaders : expected.footers);
    const changed = hasContent(entry[slot]) ? [] : hasContent(running) ? running : undefined;
    if (changed === undefined) return 'not applicable';
    return detects({ ...expected, firstPage: expected.firstPage!.map((other, i) => (i === firstIndex ? { ...entry, [slot]: changed } : other)) });
  };
  const wordIndex = expected.body.findIndex((entry) => entry.text.trim().split(/\s+/u).length >= 2);
  const cellIndex = expected.body.findIndex((entry) => entry.cell && entry.text.trim());
  const withoutFooterText = withoutStoryText(expected.footers);
  const withoutHeaderText = withoutStoryText(expectedHeaders);
  const negativeControls: CreationCertificate['checks']['roundTrip']['negativeControls'] = {
    deletedWord: wordIndex === -1 ? 'not applicable' : detects({ ...expected, body: expected.body.map((entry, i) => (i === wordIndex ? { ...entry, text: entry.text.trim().split(/\s+/u).slice(1).join(' ') } : entry)) }),
    deletedParagraph: expected.body.length === 0 ? 'not applicable' : detects({ ...expected, body: expected.body.filter((entry) => entry.text.trim()).slice(1) }),
    deletedTableCell: cellIndex === -1 ? 'not applicable' : detects({ ...expected, body: expected.body.filter((_, i) => i !== cellIndex) }),
    deletedFooterText: withoutFooterText.index === -1 ? 'not applicable' : detects({ ...expected, footers: withoutFooterText.stories }),
    ...(headersRecorded ? { deletedHeaderText: withoutHeaderText.index === -1 ? 'not applicable' as const : detects({ ...expected, headers: withoutHeaderText.stories }) } : {}),
    ...(firstPage.length > 0 && firstIndex !== -1 ? { changedFirstPageHeader: firstPageControl('header'), changedFirstPageFooter: firstPageControl('footer') } : {}),
  };
  const controlsOk = Object.values(negativeControls).every((value) => value !== false);
  const stories = [...footers, ...headers, ...firstPage];
  const footersOk = stories.every((story) => story.passed);
  const mismatchCount = body.mismatches.length + stories.reduce((sum, story) => sum + (story.comparison?.mismatches.length ?? (story.passed ? 0 : 1)), 0)
    + (footnotes?.comparison.mismatches.length ?? 0) + (footnotes?.references.mismatches.length ?? 0);
  const layoutOk = paragraphLayout?.passed !== false;
  const passed = body.passed && footersOk && controlsOk && footnotesOk && layoutOk;
  return {
    passed,
    normalization: ORACLE_NORMALIZATION,
    body,
    footers,
    ...(headersRecorded ? { headers } : {}),
    ...(firstPage.length > 0 ? { firstPage } : {}),
    negativeControls,
    ...(paragraphLayout ? { paragraphLayout } : {}),
    ...(footnotes ? { footnotes } : {}),
    ...(passed ? {} : { detail: `${mismatchCount + (paragraphLayout?.mismatches.length ?? 0)} round-trip mismatch(es)${layoutOk ? '' : `; paragraph layout: ${paragraphLayout!.mismatches.length > 0 ? `expected ${JSON.stringify(paragraphLayout!.mismatches[0]!.expected)}, read ${JSON.stringify(paragraphLayout!.mismatches[0]!.actual)}` : 'a negative control was not detected'}`}${controlsOk && footnotes?.negativeControlDetected !== false && footnotes?.references.negativeControlDetected !== false ? '' : '; a negative control was not detected'}${footnotes && footnotes.notes.expected !== footnotes.notes.actual ? `; expected ${footnotes.notes.expected} footnote(s), imported ${footnotes.notes.actual}` : ''}` }),
  };
}

function normalizeEmpty(text: string): string {
  return text.replace(/[\s\u00a0]+/gu, '');
}

/** First index where two paragraph lists differ, or -1 when they are equal. */
export function firstParagraphMismatch(expected: readonly string[], actual: readonly string[]): number {
  const length = Math.max(expected.length, actual.length);
  for (let index = 0; index < length; index += 1) {
    if (expected[index] !== actual[index]) return index;
  }
  return -1;
}

function footnotesEqual(expected: Pick<CreationProjection, 'footnotes' | 'footnoteReferences'>, actual: Pick<CreationReadback, 'footnotes' | 'footnoteReferences'>): boolean {
  return JSON.stringify([expected.footnotes, expected.footnoteReferences]) === JSON.stringify([actual.footnotes, actual.footnoteReferences]);
}

/** One-character perturbation of the last note, to prove the footnote comparison can fail. */
function perturbFootnotes(projection: CreationProjection): CreationProjection {
  const footnotes = projection.footnotes.map((note) => [...note]);
  const last = footnotes.at(-1);
  if (last) last[last.length - 1] = `${last.at(-1) ?? ''}x`;
  return { ...projection, footnotes };
}

/**
 * The first-page controls of the read-back check, or undefined when no section has first-page slots: the
 * first such section's first-page header and footer, each changed by one character (a slot without a
 * reference is expected to have one). Each changed projection must differ from the read-back.
 */
function firstPageControls(projection: CreationProjection, readback: CreationReadback): boolean | undefined {
  const index = projection.firstPage.findIndex((entry) => entry !== null);
  if (index === -1) return undefined;
  const entry = projection.firstPage[index]!;
  const changed = (lines: FooterProjection) => (lines ? [`${lines[0] ?? ''}x`, ...lines.slice(1)] : ['x']);
  const variants: FirstPageProjection[] = [{ ...entry, header: changed(entry.header) }, { ...entry, footer: changed(entry.footer) }];
  return variants.every((variant) => JSON.stringify(projection.firstPage.map((other, i) => (i === index ? variant : other))) !== JSON.stringify(readback.firstPage));
}

/** `w:jc` values of the profile's `align` words, duplicated on purpose from the lowering. */
const STYLE_JC: Readonly<Record<string, string>> = { left: 'left', center: 'center', right: 'right', justify: 'both' };
/** The style ID each profile `basedOn` name stands for, duplicated on purpose from the profile. */
const STYLE_PARENT_IDS: Readonly<Record<string, string>> = { 'Body Text': 'BodyText', Normal: 'Normal' };

/** The label a document defaults mismatch carries; compared apart from the style IDs, so no style ID can collide with it. */
const DOCUMENT_DEFAULTS = '(document defaults)';

/**
 * The document defaults the profile calls for, as the read-back's token
 * ({@link documentDefaultsReadback}) should read them: the house font on all
 * four channels and its size in half-points, then the spacing after and the
 * line spacing (240 is single). Duplicated on purpose from the profile's
 * defaults.
 */
function expectedDocumentDefaults(profile: CreationProfile): string {
  const font = profile.font;
  const halfPoints = Math.round(profile.sizePt * 2);
  return `rPr(rFonts(ascii=${font} cs=${font} eastAsia=${font} hAnsi=${font}) sz(val=${halfPoints}) szCs(val=${halfPoints})) `
    + `pPr(spacing(after=${Math.round(profile.spacingAfterPt * 20)} line=${Math.round(240 * profile.lineSpacing)} lineRule=auto))`;
}

/** Style IDs docx-core declares beyond create's own: the footnote styles. */
const GENERATED_STYLE_IDS: ReadonlySet<string> = new Set(['FootnoteText', 'FootnoteReference']);

/**
 * The style IDs create may declare without a profile, given what the source
 * declares: its house styles, the header style only with a header, the
 * table of contents styles only with a `{% toc /%}`, and docx-core's
 * footnote styles only with a footnote. Read from the source projection, never from the
 * lowering, so a lowering that declares a style the source does not call
 * for fails the styles check.
 */
function allowedHouseStyleIds(source: Pick<SourceProjection, 'headers' | 'tableOfContents' | 'footnotes'>): Set<string> {
  const allowed = new Set([...HOUSE_PARAGRAPH_STYLE_IDS, ...(source.footnotes?.length ? GENERATED_STYLE_IDS : [])]);
  if (source.headers === undefined) allowed.delete(CREATION_STYLE.header);
  if (!source.tableOfContents) for (const styleId of TOC_STYLES) allowed.delete(styleId);
  return allowed;
}

/**
 * Each named style the style profile defines, as the read-back's token
 * ({@link namedStyleReadback}) should read it, by style ID (the name without
 * its spaces), the cross-reference character style with its run properties
 * read property by property, and each paragraph style one is based on: Normal, the default paragraph
 * style, which carries no properties, and Body Text, which carries only the profile's body alignment,
 * and the document defaults under them all. A named style shows what it
 * inherits, so a parent that changes changes it. Computed from the profile,
 * never from the lowering's style definitions.
 */
function expectedNamedStyles(profile: CreationProfile): Record<string, string> {
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  const parents: Readonly<Record<string, string>> = {
    Normal: 'type=paragraph name="Normal" default',
    BodyText: `type=paragraph name="Body Text" basedOn=Normal jc=${profile.justify ? 'both' : 'left'}`,
  };
  for (const [name, style] of Object.entries(profile.paragraphStyles ?? {})) {
    // Body Text is itself based on Normal, so both are compared for a style based on it.
    for (const parent of style.basedOn === 'Normal' ? ['Normal'] : ['BodyText', 'Normal']) out[parent] = parents[parent]!;
    const parts = ['type=paragraph', `name=${JSON.stringify(name)}`, `basedOn=${STYLE_PARENT_IDS[style.basedOn ?? 'Body Text']}`];
    if (style.align) parts.push(`jc=${STYLE_JC[style.align]}`);
    if (style.indentLeftIn !== undefined) parts.push(`ind.left=${Math.round(style.indentLeftIn * 1440)}`);
    if (style.indentFirstIn !== undefined) parts.push(`ind.firstLine=${Math.round(style.indentFirstIn * 1440)}`);
    if (style.indentHangingIn !== undefined) parts.push(`ind.hanging=${Math.round(style.indentHangingIn * 1440)}`);
    for (const stop of style.tabs ?? []) parts.push(`tab.${stop.align}=${Math.round(Number(stop.position) * 1440)}${stop.leader === 'none' ? '' : `/${stop.leader}`}`);
    if (style.keepWithNext) parts.push('keepNext');
    if (style.keepLines) parts.push('keepLines');
    // The read-back lists w:spacing's attributes alphabetically: after, then before.
    if (style.spacingAfterPt !== undefined) parts.push(`spacing.after=${Math.round(style.spacingAfterPt * 20)}`);
    if (style.spacingBeforePt !== undefined) parts.push(`spacing.before=${Math.round(style.spacingBeforePt * 20)}`);
    out[name.replace(/ /gu, '')] = parts.join(' ');
  }
  // The cross-reference character style: its name and, underlined, exactly a single underline (no basedOn).
  if (profile.crossReference) {
    const { styleName, underline } = profile.crossReference;
    out[styleName.replace(/ /gu, '')] = `type=character name=${JSON.stringify(styleName)}${underline === 'single' ? ' rPr(u(val=single))' : ''}`;
  }
  return out;
}

function namedStyleMismatches(expected: Readonly<Record<string, string>>, actual: Readonly<Record<string, string>>): NamedStylesCheck['mismatches'] {
  return [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort()
    .filter((style) => expected[style] !== actual[style])
    .map((style) => ({ style, expected: expected[style] ?? null, actual: actual[style] ?? null }));
}

/**
 * Every named style the style profile defines, read back from styles.xml:
 * each must be there with its name, its parent and exactly the paragraph
 * properties the profile gives it, its parents and the document defaults
 * must carry only what create gives them, and styles.xml must hold no other
 * style beyond create's own (the document defaults are compared apart
 * from the style IDs).
 * Undefined when neither side has one. The negative control gives the first
 * expected style one more property and must be detected.
 */
function namedStylesCheck(profile: CreationProfile, readback: CreationReadback, source: SourceProjection): NamedStylesCheck | undefined {
  const expected = expectedNamedStyles(profile);
  const allowed = allowedHouseStyleIds(source);
  const actual: Record<string, string> = Object.assign(
    Object.create(null) as Record<string, string>,
    Object.fromEntries(Object.entries(readback.styles).filter(([id]) => Object.hasOwn(expected, id) || !allowed.has(id))),
  );
  if (Object.keys(expected).length === 0 && Object.keys(actual).length === 0 && readback.duplicateStyleIds.length === 0) return undefined;
  // The document defaults sit under every named style, so they are compared whenever the profile defines one.
  const defaults = profileStyleIds(profile).length > 0 ? expectedDocumentDefaults(profile) : undefined;
  const mismatches = [
    ...(defaults !== undefined && readback.documentDefaults !== defaults ? [{ style: DOCUMENT_DEFAULTS, expected: defaults, actual: readback.documentDefaults }] : []),
    ...namedStyleMismatches(expected, actual),
    // create declares each style once; a second definition of any ID, a house style's included, is a lowering bug.
    ...readback.duplicateStyleIds.filter((styleId) => !Object.hasOwn(expected, styleId))
      .map((styleId) => ({ style: styleId, expected: 'one definition', actual: readback.styles[styleId] ?? null })),
    // The source applies a profile style only to body paragraphs; one applied in a header, footer or note is a lowering bug.
    ...Object.keys(profile.paragraphStyles ?? {}).map((name) => name.replace(/ /gu, ''))
      .filter((styleId) => readback.storyParagraphStyles.includes(styleId))
      .map((styleId) => ({ style: styleId, expected: 'body paragraphs only', actual: 'applied in a header, footer or note' })),
  ];
  const first = profileStyleIds(profile)[0];
  const negativeControlDetected = namedStyleMismatches(first === undefined ? { '': '' } : { ...expected, [first]: `${expected[first]} keepLines` }, actual).length > 0;
  const passed = mismatches.length === 0 && negativeControlDetected;
  return {
    passed,
    styles: Object.keys(actual).length + (defaults !== undefined && readback.documentDefaults !== null ? 1 : 0),
    mismatches,
    negativeControlDetected,
    ...(passed ? {} : { detail: mismatches.length > 0 ? `style ${mismatches[0]!.style}: expected ${JSON.stringify(mismatches[0]!.expected)}, read ${JSON.stringify(mismatches[0]!.actual)}` : 'a negative control was not detected' }),
  };
}

/** A heading's run formatting as one word list, such as "bold underline", or "plain". */
function headingRunToken(format: HeadingRunReadback): string {
  const flags = (['bold', 'italic', 'caps', 'underline'] as const).filter((flag) => format[flag]);
  return flags.length > 0 ? flags.join(' ') : 'plain';
}

type HeadingExpectation = Record<string, { text: string; label: string; align: string; layout: string; labelBreak: 'line' | 'none' }>;

/**
 * Whether the heading paragraphs in `styleId` start with a line break (a
 * `w:br` of no type or `textWrapping`), as read back: `line` when every one
 * does, `none` when none starts with any break (or the document has none in
 * the style), else how many start with a line break and which other breaks
 * there are, so a page or column break never counts as the label's line.
 */
function headingLabelBreaks(readback: CreationReadback, styleId: string): string {
  // A text starting with a newline that no leading w:br wrote (a newline inside w:t, or a w:cr before the break) is no label break.
  const kinds = readback.paragraphs.flatMap((text, index) => (readback.paragraphStyleIds[index] === styleId ? [text.startsWith('\n') ? readback.leadingBreaks?.[index] ?? 'newline not from a leading w:br' : null] : []));
  const lines = kinds.filter((kind) => kind === 'textWrapping').length;
  const others = kinds.filter((kind) => kind !== null && kind !== 'textWrapping');
  if (lines === 0 && others.length === 0) return 'none';
  if (lines === kinds.length) return 'line';
  return [`line in ${lines} of ${kinds.length}`, ...others.map((kind) => (kind === 'newline not from a leading w:br' ? kind : `${kind} break`))].join(', ');
}

/** What a heading level's label must read as when the source does not number its headings: no label at all. */
const NO_LABEL = 'no label';

function headingFormatMismatches(expected: HeadingExpectation, readback: CreationReadback): HeadingFormatsCheck['mismatches'] {
  return Object.entries(expected).flatMap(([level, want]) => {
    const read = readback.headingFormatting[level === '1' ? CREATION_STYLE.heading1 : CREATION_STYLE.heading2];
    const out: HeadingFormatsCheck['mismatches'] = [];
    const text = read ? headingRunToken(read.text) : null;
    if (text !== want.text) out.push({ level, part: 'text', expected: want.text, actual: text });
    // A label is read where a numbering level links to the style; the source decides whether one must.
    const label = read?.label ? headingRunToken(read.label) : want.label === NO_LABEL ? NO_LABEL : null;
    if (label !== want.label) out.push({ level, part: 'label', expected: want.label, actual: label });
    if ((read?.align ?? null) !== want.align) out.push({ level, part: 'align', expected: want.align, actual: read?.align ?? null });
    // The label's indent and suffix are compared where a label is both expected and read; its presence is the label part's.
    const layout = read && read.label !== null && want.label === NO_LABEL ? read.layout.replace(/ label\.ind\(.*$/u, '') : read?.layout ?? null;
    const wanted = read && read.label === null && want.label !== NO_LABEL ? want.layout.replace(/ label\.ind\(.*$/u, '') : want.layout;
    if (layout !== wanted) out.push({ level, part: 'layout', expected: wanted, actual: layout });
    // A level with no heading paragraph reads as none whatever it asks for.
    const styleId = level === '1' ? CREATION_STYLE.heading1 : CREATION_STYLE.heading2;
    const breaks = headingLabelBreaks(readback, styleId);
    const present = readback.paragraphStyleIds.includes(styleId);
    if (present && breaks !== want.labelBreak) out.push({ level, part: 'labelBreak', expected: want.labelBreak, actual: breaks });
    return out;
  });
}

/**
 * What the `#` heading styles must read as (#1796): for Title, and for
 * Unnumbered Heading when the profile sets `headingFormats.unnumbered`, the
 * run flags as one word list, the alignment, the size in half-points and the
 * space after in twips, from {@link titleHeadingFormatting}; and whether the
 * later `#` headings take Unnumbered Heading.
 */
type TitleHeadingExpectation = {
  styles: Record<string, { level: TitleHeadingKind; text: string; align: string; size: number; spacingAfter: number }>;
  unnumbered: boolean;
};

function expectedTitleHeadings(profile: CreationProfile): TitleHeadingExpectation {
  const unnumbered = unnumberedHeadingStyled(profile);
  const styles: TitleHeadingExpectation['styles'] = {};
  for (const level of unnumbered ? TITLE_HEADING_KINDS : (['title'] as const)) {
    const format = titleHeadingFormatting(profile, level);
    styles[titleHeadingStyleId(profile, level === 'title' ? 0 : 1)] = {
      level,
      text: headingRunToken(format),
      align: format.align,
      size: Math.round(format.sizePt * 2),
      spacingAfter: twipsFromPt(format.spacingAfterPt),
    };
  }
  return { styles, unnumbered };
}

/**
 * Where the source's `#` headings are in the build, for the placement part of
 * the `headingFormats` check (#1796): `nodes`, the index among the source's
 * top-level blocks of each `#` heading, in reading order, and
 * `paragraphEntries`, the block each body paragraph of the build came from
 * (the lowering's record, which `pull` maps by too).
 */
export type TitleHeadingSites = { nodes: readonly number[]; paragraphEntries: readonly number[] };

/**
 * The `#` heading styles read back against {@link expectedTitleHeadings}:
 * each style's formatting, Unnumbered Heading declared only when the profile
 * sets `unnumbered`, and, given where the `#` headings are (`sites`), the
 * style of every body paragraph: the paragraph of the first `#` heading in
 * Title, that of every later one in Unnumbered Heading (or Title without
 * `unnumbered`), and no other paragraph (a table-of-contents entry, a table
 * cell, a body paragraph) in either, so a heading whose style was swapped or
 * moved to another paragraph fails.
 */
function titleHeadingMismatches(expected: TitleHeadingExpectation, readback: CreationReadback, sites: TitleHeadingSites | undefined): HeadingFormatsCheck['mismatches'] {
  const out: HeadingFormatsCheck['mismatches'] = [];
  for (const [styleId, want] of Object.entries(expected.styles)) {
    const read = readback.headingFormatting[styleId];
    const level = want.level;
    const text = read ? headingRunToken(read.text) : null;
    if (text !== want.text) out.push({ level, part: 'text', expected: want.text, actual: text });
    if ((read?.align ?? null) !== want.align) out.push({ level, part: 'align', expected: want.align, actual: read?.align ?? null });
    if ((read?.size ?? null) !== want.size) out.push({ level, part: 'size', expected: String(want.size), actual: read ? String(read.size) : null });
    if ((read?.spacingAfter ?? null) !== want.spacingAfter) out.push({ level, part: 'spacingAfter', expected: String(want.spacingAfter), actual: read ? String(read.spacingAfter) : null });
  }
  if (!expected.unnumbered && readback.headingFormatting[CREATION_STYLE.unnumberedHeading] !== undefined) {
    out.push({ level: 'unnumbered', part: 'style', expected: 'not declared', actual: 'declared' });
  }
  if (sites !== undefined) {
    const titleStyles: ReadonlySet<string> = new Set([CREATION_STYLE.title, CREATION_STYLE.unnumberedHeading]);
    // Every position either side has, so a heading paragraph missing from the end of the build fails too.
    Array.from({ length: Math.max(readback.paragraphStyleIds.length, sites.paragraphEntries.length) }, (_, index) => readback.paragraphStyleIds[index] ?? null).forEach((styleId, index) => {
      const heading = sites.nodes.indexOf(sites.paragraphEntries[index] ?? -1);
      const want = heading === -1 ? null : heading > 0 && expected.unnumbered ? CREATION_STYLE.unnumberedHeading : CREATION_STYLE.title;
      if (want === null ? styleId !== null && titleStyles.has(styleId) : styleId !== want) {
        out.push({ level: want === CREATION_STYLE.title || (want === null && styleId === CREATION_STYLE.title) ? 'title' : 'unnumbered', part: 'placement', expected: `paragraph ${index + 1} in ${want ?? 'neither Title nor UnnumberedHeading'}`, actual: styleId });
      }
    });
  }
  return out;
}

/**
 * The heading styles read back against the style profile (#1758): for each
 * heading level, the effective run formatting of heading text in its style,
 * its alignment and its indent, and, when a numbering level links to the
 * style, the effective run formatting of its label and the level's indent
 * and suffix (#1782), each resolved from the DOCX as Word
 * resolves it ({@link CreationReadback.headingFormatting}), and whether its
 * heading paragraphs start with the line break of a label on its own line
 * (#1783: every one when the profile's `labelBreak` is `"line"` and the
 * source numbers its headings, none otherwise), compared with
 * what the profile's `headingFormats` (over the house formatting) asks for.
 * Both levels must read a label when the source numbers its headings
 * (`numbered`: `heading-numbers: legal` and a `##` or `###` heading), and
 * neither may otherwise, so a lost label binding (a heading style missing
 * altogether included), a label that keeps the text's underline, or a text that loses it, fails.
 * Computed from the profile and the source, never from the lowering.
 * Undefined when the profile sets no `headingFormats`, every label reads as
 * its text and the labels are where the source numbers its headings. The
 * negative control expects the first level's text underlined the other way,
 * and must be detected.
 */
export function headingFormatsCheck(profile: CreationProfile, readback: CreationReadback, numbered: boolean, titleHeadings?: TitleHeadingSites): HeadingFormatsCheck | undefined {
  const read = [CREATION_STYLE.heading1, CREATION_STYLE.heading2].flatMap((styleId) => readback.headingFormatting[styleId] ?? []);
  const labelDiffers = read.some((entry) => entry.label !== null && headingRunToken(entry.label) !== headingRunToken(entry.text));
  // A numbered source whose heading lost its label, or an unnumbered one whose heading has one, is checked too.
  // Both heading styles are checked by ID, so a numbered source whose heading style is missing altogether fails too.
  const labelBinding = [CREATION_STYLE.heading1, CREATION_STYLE.heading2].some((styleId) => ((readback.headingFormatting[styleId]?.label ?? null) === null) === numbered);
  if (profile.headingFormats === undefined && !labelDiffers && !labelBinding) return undefined;
  const expected: HeadingExpectation = {};
  for (const level of HEADING_FORMAT_LEVELS) {
    const { text, label, align, indent, suffix, labelBreak } = headingLevelFormatting(profile, level);
    // The style's indent and the level's are the profile's; without one the style has none and the level starts at the margin.
    const ind = indent ? `firstLine=${indent.firstLineTwips} left=${indent.leftTwips}` : undefined;
    const layout = [`ind(${ind ?? 'none'})`, ...(numbered ? [`label.ind(${ind ?? 'firstLine=0 left=0'})`, `suff=${suffix}`] : [])].join(' ');
    // A level whose label stands on its own line starts each numbered heading paragraph with a line break (#1783).
    expected[level] = { text: headingRunToken(text), label: numbered ? headingRunToken(label) : NO_LABEL, align, layout, labelBreak: numbered && labelBreak ? 'line' : 'none' };
  }
  // The `#` heading styles are compared when the profile formats them (#1796), so a certificate without them is unchanged.
  const titles = profile.headingFormats?.title !== undefined || profile.headingFormats?.unnumbered !== undefined ? expectedTitleHeadings(profile) : undefined;
  const mismatches = [...headingFormatMismatches(expected, readback), ...(titles ? titleHeadingMismatches(titles, readback, titleHeadings) : [])];
  const { text: firstText } = headingLevelFormatting(profile, '1');
  const control: HeadingExpectation = { ...expected, 1: { ...expected[1]!, text: headingRunToken({ ...firstText, underline: !firstText.underline }) } };
  // Each compared `#` heading style must also show a size half a point off its expected one.
  const titleControlDetected = !titles || Object.keys(titles.styles).every((styleId) => titleHeadingMismatches({ ...titles, styles: { ...titles.styles, [styleId]: { ...titles.styles[styleId]!, size: titles.styles[styleId]!.size + 1 } } }, readback, titleHeadings).length > 0);
  const negativeControlDetected = headingFormatMismatches(control, readback).length > 0 && titleControlDetected;
  const passed = mismatches.length === 0 && negativeControlDetected;
  return {
    passed,
    levels: read.length,
    labels: read.filter((entry) => entry.label !== null).length,
    ...(titles ? { titleStyles: Object.keys(titles.styles).length } : {}),
    mismatches,
    negativeControlDetected,
    ...(passed ? {} : { detail: mismatches.length > 0 ? `heading level ${mismatches[0]!.level} ${mismatches[0]!.part}: expected ${JSON.stringify(mismatches[0]!.expected)}, read ${JSON.stringify(mismatches[0]!.actual)}` : 'a negative control was not detected' }),
  };
}

/** What the footnote check expects: the "footnote text" style as {@link footnoteTextFormatReadback} reads it, and each note's separator. */
type FootnoteExpectation = { style: string; separator: string };

/** The footnote text the profile asks for, as the read-back reads it: the size in half-points (Latin and complex script), the space after in twips, single spacing. */
function expectedFootnoteFormat(profile: CreationProfile): FootnoteExpectation {
  const { sizePt, spacingAfterPt, numberSeparator } = footnoteFormatting(profile);
  const halfPoints = Math.round(sizePt * 2);
  return { style: `sz=${halfPoints} szCs=${halfPoints} spacing.after=${Math.round(spacingAfterPt * 20)} spacing.line=240 spacing.lineRule=auto`, separator: numberSeparator };
}

/** The white space a note's first paragraph opens with (the separator's and the note's own), as one string. */
const openingSpace = (paragraph: string | undefined): string => /^[\s\u00a0]*/u.exec(paragraph ?? '')![0];

/**
 * `projected`: each note's first paragraph as the projection reads it (the separator the profile asks for, then the
 * note's text). Its opening white space must be the read-back's, so no tab or space is added or lost around the
 * separator; and with no separator, a first run that is a lone space is the note's own when its text opens with one.
 */
function footnoteFormatMismatches(expected: FootnoteExpectation, readback: CreationReadback, projected?: ReadonlyArray<string | undefined>): FootnoteFormatCheck['mismatches'] {
  const out: FootnoteFormatCheck['mismatches'] = [];
  const style = readback.footnoteTextFormat ?? null;
  if (style !== expected.style) out.push({ note: null, part: 'style', expected: expected.style, actual: style });
  readback.footnotes.forEach((paragraphs, index) => {
    const separator = readback.footnoteSeparators?.[index] ?? null;
    const authoredSpace = expected.separator === 'none' && separator === 'space' && (projected?.[index] ?? '').startsWith(' ');
    if (separator !== expected.separator && !authoredSpace) out.push({ note: index + 1, part: 'separator', expected: expected.separator, actual: separator });
    if (projected) {
      const [want, got] = [openingSpace(projected[index]), openingSpace(paragraphs[0])];
      if (want !== got) out.push({ note: index + 1, part: 'opening', expected: JSON.stringify(want), actual: JSON.stringify(got) });
    }
    // Every note paragraph is footnote text, so the style above is what it shows.
    const styles = readback.footnoteParagraphStyles?.[index] ?? [];
    const other = styles.find((styleId) => styleId !== FOOTNOTE_TEXT_STYLE_ID);
    if (styles.length === 0 || other !== undefined) out.push({ note: index + 1, part: 'paragraphStyle', expected: FOOTNOTE_TEXT_STYLE_ID, actual: styles.length === 0 ? null : other ?? null });
    // Nor does any note paragraph or run set its own size or spacing over the style's.
    const direct = (readback.footnoteDirectFormats?.[index] ?? []).find((format) => format !== '');
    if (direct !== undefined) out.push({ note: index + 1, part: 'direct', expected: 'none', actual: direct });
  });
  return out;
}

/**
 * The footnotes' text formatting read back against the style profile
 * (#1784): the "footnote text" style as Word resolves it for a note
 * paragraph (its size, space after and line spacing, through its `basedOn`
 * chain and the document defaults), each note paragraph in that style, and
 * what follows each note's number (the run after its `w:footnoteRef` mark:
 * one space, one tab, or the text at once), and that no note paragraph or
 * run sets its own size or spacing, compared with what the profile's
 * `footnoteFormat`, over the house footnote text, asks for. Computed from
 * the profile, never from the lowering; `projection` (the notes' texts the
 * footnotes check compares with the read-back) gives the white space each
 * note opens with, separator and the note's own, which the read-back's
 * must match.
 * Undefined when the DOCX has no footnote, or when the profile sets no
 * `footnoteFormat` and the footnotes read as the house ones. The negative
 * control expects the text half a point larger, and must be detected.
 */
export function footnoteFormatCheck(profile: CreationProfile, readback: CreationReadback, projection?: Pick<CreationProjection, 'footnotes'>): FootnoteFormatCheck | undefined {
  if (readback.footnotes.length === 0) return undefined;
  const expected = expectedFootnoteFormat(profile);
  const projected = projection?.footnotes.map((note) => note[0]);
  const mismatches = footnoteFormatMismatches(expected, readback, projected);
  if (profile.footnoteFormat === undefined && mismatches.length === 0) return undefined;
  const control = expectedFootnoteFormat({ ...profile, footnoteFormat: { ...profile.footnoteFormat, sizePt: footnoteFormatting(profile).sizePt + 0.5 } });
  const negativeControlDetected = footnoteFormatMismatches(control, readback, projected).length > 0;
  const passed = mismatches.length === 0 && negativeControlDetected;
  const first = mismatches[0];
  return {
    passed,
    notes: readback.footnotes.length,
    mismatches,
    negativeControlDetected,
    ...(passed ? {} : { detail: first ? `${first.note === null ? 'footnote text style' : `footnote ${first.note}`} ${first.part}: expected ${JSON.stringify(first.expected)}, read ${JSON.stringify(first.actual)}` : 'a negative control was not detected' }),
  };
}

/** First index where two layout lists differ, or -1 when they are equal. */
function firstLayoutMismatch(expected: ReadonlyArray<string | null>, actual: ReadonlyArray<string | null>): number {
  const length = Math.max(expected.length, actual.length);
  for (let index = 0; index < length; index += 1) {
    if ((expected[index] ?? null) !== (actual[index] ?? null) || (index >= expected.length) !== (index >= actual.length)) return index;
  }
  return -1;
}

/** Drop the first expected layout, or give the first paragraph one when none has a layout, to prove the comparison can fail. */
function perturbLayouts(layouts: ReadonlyArray<string | null>): Array<string | null> {
  const copy = [...layouts];
  const index = copy.findIndex((layout) => layout !== null);
  if (index === -1) copy[0] = 'jc=left';
  else copy[index] = null;
  return copy;
}

function footersEqual(expected: readonly FooterProjection[], actual: readonly FooterProjection[]): boolean {
  return JSON.stringify(expected) === JSON.stringify(actual);
}

/** One-character perturbation used to prove the comparator can fail. */
function perturbParagraphs(paragraphs: readonly string[]): string[] {
  const copy = [...paragraphs];
  const index = copy.length - 1;
  copy[index] = `${copy[index] ?? ''}x`;
  return copy;
}

function perturbFooters(footers: readonly FooterProjection[]): FooterProjection[] {
  const copy = footers.map((footer) => (footer ? [...footer] : null));
  const index = copy.findIndex((footer) => footer !== null && footer.length > 0);
  if (index === -1) copy[0] = ['x'];
  else copy[index]![0] = `${copy[index]![0]}x`;
  return copy;
}

/**
 * The smart-quotes check (#1801), present when the style profile sets `typography.smartQuotes`. The round trip and
 * the PDF word check compare the DOCX with the source projection, whose quotes are curled on the syntax tree as the
 * lowering curls them; this check holds that projection to the rule itself. The source is projected a second time
 * with each straight quote the rule reads marked instead (`markSourceQuotes`, which decides only which quotes are
 * the rule's: text outside `{% literal %}` and `{% esign-anchor %}`), and every body and footnote paragraph of the
 * two must agree: the same length, every marked quote curled the way the rule reads it from the character the
 * paragraph shows before it, every other character unchanged, so a straight quote left in text, a quote turned the
 * wrong way, a curled attribute value or literal, and any other changed character all fail. The text of a
 * `show="text"` cross-reference copies its target's quotes as the target's own paragraph curls them, so there only
 * the family is checked. The negative control turns the first curled quote back to straight and must be detected.
 */
export function smartQuotesCheck(source: string, options: { notes?: CreationNotesOptions; profile?: unknown; tableOfContentsPages?: readonly string[] }, curled: SourceProjection): SmartQuotesCheck {
  const plain = projectSourceText(source, { ...options, quotes: 'straight' });
  const marked = projectSourceText(source, { ...options, quotes: 'marked' });
  // Each paragraph's cross-references, read once: a text reference copies quotes its target curls, and the
  // character before a quote right after any reference's field reads as a word.
  const references = new Map<string, { copied: Array<[number, number]>; fieldEnds: Set<number> }>();
  for (const xref of curled.crossReferences ?? []) {
    const key = xref.story === 'body' ? `b${xref.entry}` : `f${xref.note}.${xref.paragraph}`;
    const entry = references.get(key) ?? { copied: [], fieldEnds: new Set<number>() };
    if (xref.show === 'text') entry.copied.push([xref.offset, xref.offset + xref.length]);
    entry.fieldEnds.add(xref.offset + xref.length);
    references.set(key, entry);
  }
  const pairs: SmartQuoteParagraph[] = [];
  const bodyCount = Math.max(plain.body.length, marked.body.length, curled.body.length);
  for (let index = 0; index < bodyCount; index += 1) {
    const text = curled.body[index]?.text ?? '';
    const here = references.get(`b${index}`);
    pairs.push({
      where: `body paragraph ${index + 1}`,
      plain: plain.body[index]?.text ?? '',
      marked: marked.body[index]?.text ?? '',
      curled: text,
      // A table-of-contents entry copies the text of its heading or {% tc %}, whose quotes are curled where it stands.
      copied: curled.body[index]?.tableOfContents ? [[0, text.length]] : here?.copied ?? [],
      fieldEnds: here?.fieldEnds ?? new Set(),
    });
  }
  const noteCount = Math.max(plain.footnotes?.length ?? 0, marked.footnotes?.length ?? 0, curled.footnotes?.length ?? 0);
  for (let note = 0; note < noteCount; note += 1) {
    const plainNote = plain.footnotes?.[note]?.paragraphs ?? [];
    const markedNote = marked.footnotes?.[note]?.paragraphs ?? [];
    const curledNote = curled.footnotes?.[note]?.paragraphs ?? [];
    for (let paragraph = 0; paragraph < Math.max(plainNote.length, markedNote.length, curledNote.length); paragraph += 1) {
      const here = references.get(`f${note}.${paragraph}`);
      pairs.push({
        where: `footnote ${note + 1} paragraph ${paragraph + 1}`,
        plain: plainNote[paragraph] ?? '',
        marked: markedNote[paragraph] ?? '',
        curled: curledNote[paragraph] ?? '',
        copied: here?.copied ?? [],
        fieldEnds: here?.fieldEnds ?? new Set(),
      });
    }
  }
  const mismatchesOf = (list: readonly SmartQuoteParagraph[]) => list.flatMap((pair) => {
    const mismatch = smartQuoteMismatch(pair);
    return mismatch ? [mismatch] : [];
  });
  const mismatches = mismatchesOf(pairs);
  const offsets = pairs.map(ruleQuoteOffsets);
  const quotes = offsets.reduce((sum, list) => sum + list.length, 0);
  // The control: the first quote the rule curled, written straight again.
  const first = offsets.findIndex((list) => list.length > 0);
  let negativeControlDetected: boolean | 'not applicable' = 'not applicable';
  if (first !== -1) {
    const pair = pairs[first]!;
    const at = offsets[first]![0]!;
    const perturbed = { ...pair, curled: `${pair.curled.slice(0, at)}${pair.plain[at]!}${pair.curled.slice(at + 1)}`, copied: [] };
    negativeControlDetected = mismatchesOf([perturbed]).length > 0;
  }
  const passed = mismatches.length === 0 && negativeControlDetected !== false;
  const shown = (mismatch: SmartQuoteMismatch) => `${mismatch.where} at ${mismatch.offset + 1}: expected ${JSON.stringify(mismatch.expected)}, read ${JSON.stringify(mismatch.actual)}`;
  return {
    passed,
    paragraphs: pairs.length,
    quotes,
    mismatches,
    negativeControlDetected,
    ...(passed ? {} : { detail: mismatches.length > 0 ? `${mismatches.length} paragraph(s) not curled by the rule; first: ${shown(mismatches[0]!)}` : 'a negative control was not detected' }),
  };
}

export function creationTextMirror(readback: CreationReadback, label = 'document.docx'): string {
  // Footnotes follow the body, each opening with its number; a note's text
  // already starts with the space that follows the number mark.
  const footnotes = readback.footnotes.length === 0
    ? []
    : ['Footnotes:', '', readback.footnotes.map((paragraphs, index) => `[${index + 1}]${paragraphs.join('\n')}`).join('\n\n'), ''];
  return [`# Read back from ${label} by docx-markdoc create. Generated; do not edit.`, '', readback.paragraphs.join('\n\n'), '', ...footnotes].join('\n');
}

/**
 * Create a new DOCX from creation Markdoc and prove it: package structure,
 * byte determinism, read-back text and footers against an independent source
 * projection (each with a negative control), and brownfield import anchoring.
 * Throws CREATION_VERIFICATION_FAILED, with the certificate as details, when
 * any check fails.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1162
 */
/** The document properties a source's frontmatter calls for, by `core.<name>` / `app.<name>`. */
export function expectedCreationProperties(frontmatter: CreationFrontmatter): Record<string, string | null> {
  const created = frontmatter.date ? creationTimestamp(frontmatter.date) : CREATION_EPOCH_ISO;
  return {
    ...(frontmatter.title ? { 'core.title': frontmatter.title } : {}),
    'core.creator': frontmatter.author ?? null,
    'core.subject': frontmatter.subject ?? null,
    'core.description': frontmatter.description ?? null,
    'core.keywords': frontmatter.keywords ?? null,
    'core.category': frontmatter.category ?? null,
    'core.created': created,
    'core.modified': frontmatter.modified ? creationTimestamp(frontmatter.modified) : created,
    'core.lastModifiedBy': frontmatter.lastModifiedBy ?? null,
    'app.application': frontmatter.application === undefined ? 'safe-docx' : frontmatter.application,
  };
}

function propertyMismatches(expected: Record<string, string | null>, actual: DocumentProperties): string[] {
  return Object.entries(expected).flatMap(([key, value]) => {
    const [part, name] = key.split('.') as ['core' | 'app', string];
    const read = (actual[part] as Record<string, string | null>)[name] ?? null;
    return read === value ? [] : [`${key}: expected ${JSON.stringify(value)}, read ${JSON.stringify(read)}`];
  });
}

/** The read-back document properties against the frontmatter, with independent negative controls. */
function propertiesCheck(frontmatter: CreationFrontmatter, actual: DocumentProperties): CreationCertificate['checks']['properties'] {
  const expected = expectedCreationProperties(frontmatter);
  const mismatches = propertyMismatches(expected, actual);
  const negativeControlDetected = ['app.application', 'core.subject', 'core.description', 'core.keywords', 'core.category'].every(key => {
    const value = expected[key];
    return propertyMismatches({ [key]: value === null ? 'safe-docx' : value + 'x' }, actual).length === 1;
  });
  const passed = mismatches.length === 0 && negativeControlDetected;
  return {
    passed,
    values: expected,
    negativeControlDetected,
    ...(passed ? {} : { detail: mismatches.length > 0 ? mismatches.join('; ') : 'a negative control was not detected' }),
  };
}

export async function createDocumentFromMarkdoc(source: string, options: CreateDocumentOptions = {}): Promise<CreatedDocument> {
  const transform = options.transformLowering ?? ((value: CreationLowering) => value);
  const notesOptions = options.notes ?? {};
  const loweringOptions = { scanBareReferences: options.warnOnBareXref === true || options.failOnBareXref === true, ...(options.tableOfContentsPages ? { tableOfContentsPages: options.tableOfContentsPages } : {}) };
  const lowered = lowerCreationMarkdoc(source, options.profile, notesOptions, loweringOptions);
  // Before the diagnostic transform, which could otherwise drop the warnings.
  if (options.failOnBareXref && lowered.bareReferences.length > 0) throw bareCrossReferenceError(lowered.bareReferences);
  const lowering = transform(lowered);
  const docx = await generateDocx(lowering.spec);
  const again = await generateDocx(transform(lowerCreationMarkdoc(source, options.profile, notesOptions, loweringOptions)).spec);
  const structural = await checkGeneratedPackage(docx);
  const readback = await readCreatedDocx(docx);

  const mismatch = firstParagraphMismatch(lowering.projection.paragraphs, readback.paragraphs);
  const readbackControl = firstParagraphMismatch(perturbParagraphs(lowering.projection.paragraphs), readback.paragraphs) !== -1;
  // Direct paragraph layout: compared for every paragraph, recorded when either side has one.
  const layoutMismatch = firstLayoutMismatch(lowering.projection.layouts, readback.layouts);
  const layoutControl = firstLayoutMismatch(perturbLayouts(lowering.projection.layouts), readback.layouts) !== -1;
  const layoutsRecorded = [...lowering.projection.layouts, ...readback.layouts].some((layout) => layout !== null);
  const readbackPassed = mismatch === -1 && readbackControl && layoutMismatch === -1 && (!layoutsRecorded || layoutControl);
  const footersPassed = footersEqual(lowering.projection.footers, readback.footers);
  const footerControl = !footersEqual(perturbFooters(lowering.projection.footers), readback.footers);
  // Headers and first-page slots are always compared; the check is recorded when either side has one.
  const firstPagePassed = JSON.stringify(lowering.projection.firstPage) === JSON.stringify(readback.firstPage);
  const headersPassed = footersEqual(lowering.projection.headers, readback.headers) && firstPagePassed;
  const headerControl = !footersEqual(perturbFooters(lowering.projection.headers), readback.headers);
  const firstPageControl = firstPageControls(lowering.projection, readback);
  const headersRecorded = [...lowering.projection.headers, ...readback.headers, ...lowering.projection.firstPage, ...readback.firstPage].some((entry) => entry !== null);
  const footnotesPassed = footnotesEqual(lowering.projection, readback);
  const footnoteControl = lowering.projection.footnotes.length === 0 ? 'not applicable' as const : !footnotesEqual(perturbFootnotes(lowering.projection), readback);
  // Brownfield import anchors every paragraph with text and every table-cell
  // paragraph (a blank cell is still an editable slot); an empty body
  // paragraph (the break after a section-ending table) is not anchored.
  const imported = await importDocxToMarkdoc(docx);
  const anchored = imported.source.paragraphs;
  const editable = readback.paragraphs.filter((paragraph, index) => paragraph.length > 0 || readback.inTableCell[index]).length;

  // The source as create reads it, ignorable x- tags (#1800) removed; the certificate still hashes the file as given.
  const expanded = markdownFootnotes(source).source;
  const readSource = expandSignatureBlocks(removeIgnorableTags(expanded).source, options.profile).source;
  const sourceProjection = projectSourceText(source, { notes: notesOptions, profile: options.profile, ...(options.tableOfContentsPages ? { tableOfContentsPages: options.tableOfContentsPages } : {}) });
  const roundTrip = roundTripCheck(sourceProjection, imported.markdoc, readback.footers.length, readback);
  const crossReferences = crossReferenceCheck(sourceProjection, readback);
  const pageNumbering = pageNumberingCheck(sourceProjection, readback);
  // Whether the table of contents shows page numbers, from the source's own tag; the pages are the caller's.
  const tableOfContents = tableOfContentsCheck(readback, { pageNumbers: sourceProjection.tableOfContentsPageNumbers !== undefined, ...(options.tableOfContentsPages ? { pages: options.tableOfContentsPages } : {}) });
  const resolvedProfile = resolveCreationProfile(options.profile);
  const styles = namedStylesCheck(resolvedProfile, readback, sourceProjection);
  const crossReferenceStyles = crossReferenceStyleCheck(resolvedProfile, sourceProjection, readback);
  // The source alone decides whether headings are numbered: its frontmatter and a `##` or `###` heading.
  const sourceAst = Markdoc.parse(readSource);
  const headingsNumbered = parseCreationFrontmatter(sourceAst.attributes.frontmatter as string | undefined).headingNumbers === 'legal'
    && sourceAst.children.some((node) => node.type === 'heading' && (node.attributes.level === 2 || node.attributes.level === 3));
  // The source's `#` headings, every one a top-level block, and the block each paragraph came from (#1796).
  const titleHeadings: TitleHeadingSites = {
    nodes: sourceAst.children.flatMap((node, index) => (node.type === 'heading' && node.attributes.level === 1 ? [index] : [])),
    paragraphEntries: lowering.paragraphEntries,
  };
  const headingFormats = headingFormatsCheck(resolvedProfile, readback, headingsNumbered, titleHeadings);
  const footnoteFormat = footnoteFormatCheck(resolvedProfile, readback, lowering.projection);
  const smartQuotes = smartQuotesOn(resolvedProfile)
    ? smartQuotesCheck(source, { notes: notesOptions, profile: options.profile, ...(options.tableOfContentsPages ? { tableOfContentsPages: options.tableOfContentsPages } : {}) }, sourceProjection)
    : undefined;
  const emphasisFormats = resolvedProfile.emphasisFormats ? await emphasisFormatsCheck(expanded, resolvedProfile, options.profile, lowering, docx) : undefined;
  const placedReferences = readback.footnoteReferences.length;
  const referenceMismatches = footnoteReferenceMismatches(sourceProjection, placedReferences);
  const referenceControl = (sourceProjection.footnoteReferenceInventory?.length ?? 0) === 0
    ? 'not applicable' as const
    : footnoteReferenceMismatches(sourceProjection, placedReferences - 1).length > 0;
  const footnoteDetail = [
    ...(footnotesPassed ? [] : [`expected ${JSON.stringify({ footnotes: lowering.projection.footnotes, references: lowering.projection.footnoteReferences })}, read ${JSON.stringify({ footnotes: readback.footnotes, references: readback.footnoteReferences })}`]),
    ...referenceMismatches,
    ...(footnoteControl === false || referenceControl === false ? ['a negative control was not detected'] : []),
  ];

  // The expected properties come from the source's own frontmatter, never from the lowering.
  const sourceFrontmatter = parseCreationFrontmatter(Markdoc.parse(readSource).attributes.frontmatter as string | undefined);
  const properties = propertiesCheck(sourceFrontmatter, await readDocumentProperties(await DocxZip.load(docx)));

  // The notes settings straight from the source's frontmatter, the caller's options and the profile, never from the lowering.
  const notes = await notesCheck(readSource, resolveNotesSettings(sourceFrontmatter.notes, notesOptions, resolveCreationProfile(options.profile)), sourceProjection, readback, docx, smartQuotesOn(resolvedProfile));

  const text = creationTextMirror(readback, options.mirrorLabel);
  const checks: CreationCertificate['checks'] = {
    package: {
      passed: structural.issues.length === 0,
      issues: structural.issues.map((issue) => JSON.stringify(issue)),
    },
    determinism: { passed: Buffer.compare(docx, again) === 0 },
    readback: {
      passed: readbackPassed,
      paragraphs: readback.paragraphs.length,
      negativeControlDetected: readbackControl,
      ...(layoutsRecorded ? { layouts: { paragraphs: readback.layouts.filter((layout) => layout !== null).length, negativeControlDetected: layoutControl } } : {}),
      ...(mismatch !== -1 ? {
        detail: `paragraph ${mismatch + 1}: expected ${JSON.stringify(lowering.projection.paragraphs[mismatch] ?? null)}, read ${JSON.stringify(readback.paragraphs[mismatch] ?? null)}`,
      } : layoutMismatch !== -1 ? {
        detail: `paragraph ${layoutMismatch + 1} layout: expected ${JSON.stringify(lowering.projection.layouts[layoutMismatch] ?? null)}, read ${JSON.stringify(readback.layouts[layoutMismatch] ?? null)}`,
      } : readbackPassed ? {} : { detail: 'a negative control was not detected' }),
    },
    footers: {
      passed: footersPassed && footerControl,
      sections: readback.footers.length,
      negativeControlDetected: footerControl,
      ...(footersPassed ? {} : { detail: `expected ${JSON.stringify(lowering.projection.footers)}, read ${JSON.stringify(readback.footers)}` }),
    },
    ...(headersRecorded ? {
      headers: {
        passed: headersPassed && headerControl && firstPageControl !== false,
        sections: readback.headers.length,
        firstPageSections: readback.firstPage.filter((entry) => entry !== null).length,
        negativeControlDetected: headerControl,
        ...(firstPageControl === undefined ? {} : { firstPageNegativeControlDetected: firstPageControl }),
        ...(headersPassed ? {} : { detail: `expected ${JSON.stringify({ headers: lowering.projection.headers, firstPage: lowering.projection.firstPage })}, read ${JSON.stringify({ headers: readback.headers, firstPage: readback.firstPage })}` }),
      },
    } : {}),
    footnotes: {
      passed: footnoteDetail.length === 0,
      notes: readback.footnotes.length,
      negativeControlDetected: footnoteControl,
      references: {
        expected: sourceProjection.footnoteReferenceInventory?.length ?? 0,
        actual: placedReferences,
        mismatches: referenceMismatches,
        negativeControlDetected: referenceControl,
      },
      ...(footnoteDetail.length === 0 ? {} : { detail: footnoteDetail.join('; ') }),
    },
    roundTrip,
    brownfield: {
      passed: anchored === editable,
      anchoredParagraphs: anchored,
      ...(anchored === editable ? {} : { detail: `import anchored ${anchored} paragraphs; read-back has ${editable} anchorable paragraphs` }),
    },
    properties,
    ...(crossReferences ? { crossReferences } : {}),
    ...(crossReferenceStyles ? { crossReferenceStyles } : {}),
    ...(pageNumbering ? { pageNumbering } : {}),
    ...(tableOfContents ? { tableOfContents } : {}),
    ...(notes ? { notes } : {}),
    ...(styles ? { styles } : {}),
    ...(headingFormats ? { headingFormats } : {}),
    ...(footnoteFormat ? { footnoteFormat } : {}),
    ...(smartQuotes ? { smartQuotes } : {}),
    ...(emphasisFormats ? { emphasisFormats } : {}),
  };
  const certificate: CreationCertificate = {
    version: 1,
    kind: 'markdoc-create',
    sourceSha256: sha256(source),
    ...(options.profileSource === undefined ? {} : { profileSha256: sha256(options.profileSource) }),
    docxSha256: sha256(docx),
    textSha256: sha256(text),
    passed: Object.values(checks).every((check) => check.passed),
    checks,
    frontmatter: lowering.frontmatter,
    profile: lowering.profile,
    ...(source.includes('signature-block') && !Object.hasOwn(options.profile ?? {}, 'signatureTabIn')
      ? { signatureBlockDefaultColumn: true as const } : {}),
    blocks: lowering.blocks,
    footers: readback.footers,
    ...(readback.headers.some((entry) => entry !== null) ? { headers: readback.headers } : {}),
    ...(readback.firstPage.some((entry) => entry !== null) ? { firstPage: readback.firstPage } : {}),
    ...(lowering.tableOfContentsPages ? { tableOfContentsPages: lowering.tableOfContentsPages.cached } : {}),
  };
  if (!certificate.passed) {
    if (notes && notes.leak.leakedParts.length > 0) {
      // A note that is not rendered reached the package. Every other check's diagnostics quote read-back text, which
      // would repeat it in the error, the failure report and the terminal; only check names and the notes check
      // (which names parts and numbers, never read-back text) are reported (#1708).
      const failedNames = Object.entries(checks).filter(([, check]) => !check.passed).map(([name]) => name);
      const withheld = {
        version: certificate.version,
        kind: certificate.kind,
        sourceSha256: certificate.sourceSha256,
        docxSha256: certificate.docxSha256,
        passed: false,
        withheld: 'Text of a note that is not rendered appears in the package, so the read-back diagnostics are withheld.',
        checks: Object.fromEntries(Object.entries(checks).map(([name, check]) => [name, name === 'notes' ? check : { passed: check.passed }])),
      };
      throw new DocxMarkdocError(
        'CREATION_VERIFICATION_FAILED',
        `Created document failed verification: text of a note that is not rendered appears in ${notes.leak.leakedParts.join(', ')}; other diagnostics are withheld so the note is not repeated (failed checks: ${failedNames.join(', ')}).`,
        withheld,
      );
    }
    const failed = Object.entries(checks).filter(([, check]) => !check.passed).map(([name, check]) => `${name}${check.detail ? ` (${check.detail})` : ''}`);
    throw new DocxMarkdocError('CREATION_VERIFICATION_FAILED', `Created document failed verification: ${failed.join('; ')}.`, certificate);
  }
  return { docx, text, readback, lowering, certificate };
}

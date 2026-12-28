import { WORD_HIGHLIGHTS } from './cli-options.js';
import { HEADING_NUMBER_SCHEMES, RUN_IN_LEVELS } from './create/list-numbering.js';
import {
  CREATION_BLOCK_TAGS,
  CREATION_FRONTMATTER_KEYS,
  CREATION_INLINE_TAGS,
  FILL_IN_MODES,
  NOTES_MODES,
  FIRST_PAGE_NONE,
  FOOTER_LAYOUTS,
  PAGE_NUMBER_FORMATS,
  PARAGRAPH_LAYOUT_ALIGNMENTS,
  PARAGRAPH_LAYOUT_ATTRIBUTE_SPECS,
  PARAGRAPH_LAYOUT_INDENT_RANGE,
  PARAGRAPH_LAYOUT_TAB_ALIGNMENTS,
  PARAGRAPH_LAYOUT_TAB_LEADERS,
  RUNNING_TEXT_ALIGNMENTS,
  TABLE_BORDERS,
  XREF_FORMATS,
  XREF_STYLES,
  XREF_NUMBERS,
  XREF_SHOWS,
  PAGE_NUMBER_START_MAX,
  TOC_ENTRY_LEVELS,
} from './create/validate.js';

/**
 * The help of one `docx-markdoc` subcommand. `docx-markdoc <command> --help`
 * prints it, and the top-level usage lists every command's synopsis, so a new
 * subcommand registers here once and both stay in step.
 */
export type CommandHelp = {
  /** Each way to call the command, after `docx-markdoc `. */
  synopsis: readonly string[];
  summary: string;
  arguments: ReadonlyArray<readonly [string, string]>;
  options: ReadonlyArray<readonly [string, string]>;
  outputs: readonly string[];
  /** Further sections, such as the creation grammar of `create`. */
  more?: () => string[];
};

const HELP_OPTION = ['-h, --help', 'Print this help and exit.'] as const;

/** Every subcommand, in the order the top-level usage lists them. */
export const COMMAND_HELP: Readonly<Record<string, CommandHelp>> = {
  import: {
    synopsis: ['import <source.docx> <anchored.docx> <document.mdoc>'],
    summary: 'Import an existing Word document as hash-pinned brownfield Markdoc. The source is only read.',
    arguments: [
      ['<source.docx>', 'The Word document to import.'],
      ['<anchored.docx>', 'New file: a copy of the source with a bookmark on every editable paragraph.'],
      ['<document.mdoc>', 'New file: the readable Markdoc revision file pinned to the anchored copy.'],
    ],
    options: [HELP_OPTION],
    outputs: [
      '<anchored.docx> and <document.mdoc>; both must be new paths.',
      'stderr: one XREF_KEPT_AS_TEXT warning per cross-reference imported as its cached text.',
    ],
  },
  validate: {
    synopsis: ['validate <document.mdoc> [anchored.docx]', 'validate --create <document.mdoc> [--style-profile profile.json] [--notes comments|footnotes|none] [--warn-on-bare-xref] [--fail-on-bare-xref]'],
    summary: 'Lint a Markdoc file without writing anything. By default the file is brownfield Markdoc from import; with --create it is a creation source for create.',
    arguments: [
      ['<document.mdoc>', 'The Markdoc file to lint.'],
      ['[anchored.docx]', 'Brownfield only: also check the edits against the anchored source from import.'],
    ],
    options: [
      ['--create', 'Lint a creation source with the checks create runs before it renders: the frontmatter, the closed tag grammar and the section structure. Nothing is generated or written.'],
      ['--style-profile <profile.json>', 'With --create: check the source under this style profile, as create would.'],
      ['--notes <mode>', 'With --create: check the source in this notes mode, as create --notes would.'],
      ['--warn-on-bare-xref', 'With --create: also report each section or article reference typed as plain text ("Section 1.01", "Article II") as warning XREF_BARE_TEXT, including local numbers skipped in partly auto-linked lists; exit code stays 0. Off by default: typed references are not checked.'],
      ['--fail-on-bare-xref', 'With --create: like --warn-on-bare-xref, but each XREF_BARE_TEXT is an error and the exit code is 1.'],
      HELP_OPTION,
    ],
    outputs: [
      'stdout: the parsed document as JSON (brownfield), or a summary with sections, blocks and frontmatter (--create), with a warnings array when --warn-on-bare-xref found any.',
      'stderr: one ERROR <code>: <message> (line N) line per problem, the same lines compile or create would print; exit code 1. With --create every error is reported in one run, in source order, then a NOTE CREATION_CHECKS_NOT_RUN: <message> line for each check an earlier error kept from running (a Markdoc parse error stops the grammar checks).',
      'stderr (--create --warn-on-bare-xref): one warning XREF_BARE_TEXT: <message> (line N) line per "Section 1.01" or "Article II" typed as plain text instead of an {% xref %}, naming the {% #id %} whose number it matches; exit code 0. With --fail-on-bare-xref each is an ERROR line instead.',
      'No file is written.',
    ],
  },
  inspect: {
    synopsis: ['inspect <anchored.docx> [paragraph-id ...]'],
    summary: 'Print diagnostic records for the paragraphs of an anchored source. The output is for reading and cannot be compiled.',
    arguments: [
      ['<anchored.docx>', 'An anchored source written by import.'],
      ['[paragraph-id ...]', 'Only these paragraph ids (bookmark names); default every paragraph.'],
    ],
    options: [HELP_OPTION],
    outputs: ['stdout: one JSON record per paragraph. No file is written.'],
  },
  compile: {
    synopsis: ['compile <anchored.docx> <document.mdoc> <output-dir> [options]'],
    summary: 'Apply the edits in a brownfield Markdoc file to its anchored source, derive native tracked changes, and verify that reject-all equals the source and accept-all equals the clean document.',
    arguments: [
      ['<anchored.docx>', 'The anchored source written by import.'],
      ['<document.mdoc>', 'The edited Markdoc revision file.'],
      ['<output-dir>', 'Directory for the outputs; created when missing. Each output file must be new.'],
    ],
    options: [
      ['--external-comments', 'Include external-facing rationales as Word comments (the default unless the Markdoc says otherwise).'],
      ['--no-external-comments', 'Leave external-facing rationales out of the redline.'],
      ['--dangerously-include-internal-comments', 'Also write internal rationales as comments; requires --internal-output.'],
      ['--internal-output <path.docx>', 'Where the redline with internal comments goes; its name gets an INTERNAL COMMENTS INCLUDED suffix.'],
      ['--note-profile <profile.json>', 'How each note audience is presented, as a JSON profile.'],
      ['--external-notes <mode>', 'preserve, comment, footnote or omit external-facing notes (not with --note-profile).'],
      ['--internal-notes <mode>', 'preserve, comment, footnote or omit internal notes (not with --note-profile).'],
      ['--unspecified-notes <mode>', 'preserve, comment, footnote or omit notes with no audience (not with --note-profile).'],
      ['--max-paragraphs <n>', 'With a new table column, refuse a document past n paragraphs (DOCUMENT_TOO_LARGE; default 5,000); raise the heap with NODE_OPTIONS=--max-old-space-size=<MB>.'],
      HELP_OPTION,
    ],
    outputs: [
      '<output-dir>/clean.docx: the edited document without tracked changes.',
      "<output-dir>/redline.docx, or 'redline - EXTERNAL COMMENTS INCLUDED.docx' when external comments are included: the tracked-change redline.",
      '<output-dir>/verification.json: the verification certificate, also printed on stdout.',
      'Exit code 1 with DELIVERY_NOT_READY when draft completeness blocks delivery.',
    ],
    more: () => [
      'Add a table column with {% insert-table-column anchor="..." width-twips=1800 edit="responses" %} and one {% column-cell text="..." /%} per source row.',
      'Omit column-index to append, or set a zero-based grid boundary. A column-cell body accepts multiple plain paragraphs. landscape=true rotates the containing section in clean output.',
    ],
  },
  verify: {
    synopsis: ['verify <anchored.docx> <document.mdoc> [options]'],
    summary: 'Run every compile check without writing any output.',
    arguments: [
      ['<anchored.docx>', 'The anchored source written by import.'],
      ['<document.mdoc>', 'The edited Markdoc revision file.'],
    ],
    options: [
      ['--external-comments', 'Verify with external-facing rationales as comments.'],
      ['--no-external-comments', 'Verify with external-facing rationales left out.'],
      ['--note-profile <profile.json>', 'How each note audience is presented, as a JSON profile.'],
      ['--external-notes <mode>', 'preserve, comment, footnote or omit external-facing notes.'],
      ['--internal-notes <mode>', 'preserve, comment, footnote or omit internal notes.'],
      ['--unspecified-notes <mode>', 'preserve, comment, footnote or omit notes with no audience.'],
      ['--max-paragraphs <n>', 'With a new table column, refuse a document past n paragraphs (DOCUMENT_TOO_LARGE; default 5,000); raise the heap with NODE_OPTIONS=--max-old-space-size=<MB>.'],
      HELP_OPTION,
    ],
    outputs: [
      'stdout: the verification certificate as JSON. No file is written.',
      'Exit code 2 when the projection verifies but draft completeness blocks delivery.',
    ],
  },
  'compile-greenfield': {
    synopsis: ['compile-greenfield <template.docx> <document.mdoc> <output-dir> [--style-profile profile.json]'],
    summary: 'Create a new clean form in a one-section house template from tag-free Markdoc: the template supplies styles, page setup and any headers or footers; the Markdoc supplies every body paragraph.',
    arguments: [
      ['<template.docx>', 'The template to build from.'],
      ['<document.mdoc>', 'The greenfield Markdoc body.'],
      ['<output-dir>', 'A directory that must not exist yet.'],
    ],
    options: [
      ['--style-profile <profile.json>', 'Map Markdoc block kinds to template styles.'],
      HELP_OPTION,
    ],
    outputs: [
      '<output-dir>/clean.docx: the filled document.',
      '<output-dir>/verification.json: the certificate, also printed on stdout.',
    ],
  },
  create: {
    synopsis: ['create <document.mdoc> <output-dir> [--style-profile profile.json] [--notes comments|footnotes|none] [--dangerously-include-internal-comments] [--no-pdf | --pdf | --require-pdf] [--pdf-words fail|warn] [--warn-on-bare-xref] [--fail-on-bare-xref] [--replace | --dangerously-overwrite-edited-docx]'],
    summary: 'Build a new Word document from creation Markdoc, with no template, and verify it before publishing anything. Lint a source first with validate --create.',
    arguments: [
      ['<document.mdoc>', 'The creation source; its file name (without .mdoc) is the <stem> of the outputs.'],
      ['<output-dir>', 'Directory for the outputs; created when missing.'],
    ],
    options: [
      ['--style-profile <profile.json>', 'Override font, sizePt, spacingAfterPt, lineSpacing, marginsIn, titleSizePt, signatureTabIn, justify, noteLeadIn or noteLeadInStyle, define named paragraphStyles for {% paragraph-layout style="..." %}, a crossReference character style ({"styleName": "Cross Reference", "underline": "single"|"none", "styleAutoLabel": true|false}) for every number {% xref %}; styleAutoLabel also styles automatic labels and their typed spaces (default false), and headingFormats for ## (level "1") and ### (level "2") headings ({"2": {"bold": false, "italic": false, "caps": false, "underline": "none"|"text"|"label"|"both", "align": "left"|"center"|"right"|"justify", "indentLeftIn": 0.5, "indentFirstIn": 1, "runIn": true, "labelBreak": "none"|"line"}}; underline "text" leaves the heading-numbers label plain; runIn joins each heading of the level and the paragraph after it into one paragraph, "Section 1.01<tab>Access. Body text", and a heading followed by anything else stands alone with warning RUN_IN_HEADING_STANDS_ALONE; labelBreak "line" puts the heading-numbers label on a line of its own, "ARTICLE I" over the heading text in one paragraph, not with runIn; "title" formats the first # heading and "unnumbered" every later # heading, such as RECITALS or an exhibit caption, in its own Unnumbered Heading style based on Title: {"title": {"sizePt": 16}, "unnumbered": {"sizePt": 12, "spacingAfterPt": 12, "bold": false, "italic": false, "caps": true, "underline": "single"|"none", "align": "center"}}, a key left out taking the title\'s value; title.sizePt stands for titleSizePt and may not differ from it), and footnoteFormat for the text of every footnote, the source\'s own and notes to draft under --notes footnotes ({"sizePt": 11, "spacingAfterPt": 12, "numberSeparator": "space"|"tab"|"none"}; house: 10 pt, no space after, a space after the number), and typography ({"smartQuotes": true} curls the straight quotes of the source\'s text: opening at the start, after white space, (, [, {, a dash or an opening quote, closing otherwise; {% literal %} text and attribute values stay as typed), and emphasisFormats ({"strong": {"bold": false, "underline": "single"}, "emphasis": {"italic": true}} sets how **text** and *text* format their text, each naming only the bold, italic and underline ("single"|"none") it changes from its default, strong bold and emphasis italic; in ***text*** strong wins a key both name, and "strongEmphasis" ({"bold": false, "italic": false, "underline": "single"}) replaces those keys where strong and emphasis cover the same text, as in ***Purchase Price***; {% b %} and {% i %} always set bold and italic).'],
      ['--notes <mode>', 'What notes to draft become: comments (default), footnotes or none; overrides the notes: frontmatter key.'],
      ['--dangerously-include-internal-comments', 'Comments mode only: also write internal notes as comments; every output is named <stem> - INTERNAL COMMENTS INCLUDED.'],
      ['--no-pdf', 'Skip PDF rendering and verification (default).'],
      ['--pdf', 'Render and check a PDF when LibreOffice and pdftotext are available. Missing tools skip this step.'],
      ['--require-pdf', 'Render and check a PDF. Fail if LibreOffice or pdftotext is missing.'],
      ['--pdf-words <mode>', 'Requests PDF rendering. fail (default for PDF builds) refuses a PDF whose text layer does not match the source word for word (CREATION_PDF_WORDS_MISMATCH); warn publishes it with warning PDF_WORDS_MISMATCH listing each mismatch, and marks the certificate "pdfWordsVerified": false. The required-text and contents page checks still refuse. Not with --no-pdf.'],
      ['--warn-on-bare-xref', 'Also report each section or article reference typed as plain text ("Section 1.01", "Article II") as warning XREF_BARE_TEXT, including local numbers skipped in partly auto-linked lists. Off by default: typed references are not checked.'],
      ['--fail-on-bare-xref', 'Like --warn-on-bare-xref, but fail before writing anything when there is an XREF_BARE_TEXT.'],
      ['--replace', 'Rebuild over existing outputs, only when <stem>.docx is the DOCX the last build certified.'],
      ['--dangerously-overwrite-edited-docx', 'Rebuild over an edited or uncertified DOCX, keeping its bytes in .<stem>.create-overwritten-<uuid>/.'],
      HELP_OPTION,
    ],
    outputs: [
      '<output-dir>/<stem>.docx: the document.',
      '<output-dir>/<stem>.txt: its text, read back from the DOCX.',
      '<output-dir>/<stem>.pdf: only when requested and rendered.',
      '<output-dir>/<stem>.verification.json: the certificate of every check.',
      '<output-dir>/<stem>.failed-verification.json: written instead when a check fails; nothing is published.',
      'stdout: a one-line summary of the checks.',
      'stderr: on a source that fails its checks, every error at once, as validate --create prints them, before the output directory is made; nothing is written; exit code 1.',
      'stderr (--pdf-words warn): when the PDF word check fails, one warning PDF_WORDS_MISMATCH: <message> line listing the mismatches; the outputs are published, and the certificate says the PDF words are not verified.',
      'stderr (--warn-on-bare-xref): one warning XREF_BARE_TEXT: <message> (line N) line per "Section 1.01" or "Article II" typed as plain text instead of an {% xref %}, naming the {% #id %} whose number it matches. Warnings never change the outputs.',
      'stderr (frontmatter auto-xref: true): one warning XREF_AUTO_UNRESOLVED or XREF_AUTO_UNLINKED: <message> (line N) line per typed reference left as text: no {% #id %} renders its number, or it cannot be linked where it stands. A reference auto-xref linked is not reported by --warn-on-bare-xref.',
    ],
    more: creationGrammarHelp,
  },
  pull: {
    synopsis: ['pull <edited.docx> <document.mdoc> [--apply [--output new.mdoc]] [--certificate stem.verification.json] [--style-profile profile.json] [--json]'],
    summary: 'Bring Word edits on a create output back into its creation .mdoc. Compares the edited DOCX with the build its certificate records and reports each change against source lines; with --apply, writes the changes into a new .mdoc that keeps the creation markup. The inputs are only read.',
    arguments: [
      ['<edited.docx>', 'A create output edited in Word (or elsewhere). Tracked changes must be accepted or rejected first.'],
      ['<document.mdoc>', 'The creation source the last build was made from; its SHA-256 must match the certificate.'],
    ],
    options: [
      ['--apply', 'Write the changes pull can express into a new .mdoc; the original is never overwritten.'],
      ['--output <new.mdoc>', 'With --apply: where to write it (default <stem>.pulled.mdoc beside the source); must be a new path.'],
      ['--certificate <path>', 'The build\'s <stem>.verification.json (default: beside the edited DOCX, named after it).'],
      ['--style-profile <profile.json>', 'The style profile the build used, when the certificate records one; default the certificate\'s own profile.'],
      ['--json', 'Print the report as JSON instead of text.'],
      HELP_OPTION,
    ],
    outputs: [
      'stdout: one line per change (changed, deleted or added paragraph with its source line, header or footer per section) and one DIAGNOSTIC <code> line per edit create cannot express or pull could not place.',
      'With --apply: the pulled .mdoc. When it reproduces the edited DOCX in full (no diagnostic), also <stem>.pull.json beside the certificate, which lets create --replace replace that edited DOCX with the build of exactly this pulled source.',
      'Exit code 0: no changes; 2: changes or diagnostics reported; 1: an error (an argument problem, a missing or mismatched certificate, tracked changes).',
    ],
  },
  'export-edits': {
    synopsis: ['export-edits <document.mdoc> <output.json>'],
    summary: 'Export the before/after pairs of the edits in a brownfield Markdoc file.',
    arguments: [
      ['<document.mdoc>', 'A brownfield Markdoc revision file whose edits all carry their before state.'],
      ['<output.json>', 'New file for the edit pairs.'],
    ],
    options: [HELP_OPTION],
    outputs: ['<output.json>: the edit pairs as JSON.'],
  },
  'comments-to-footnotes': {
    synopsis: ['comments-to-footnotes <input.docx> <output.docx> [options]'],
    summary: 'Turn the Word comments of a document into footnotes at their anchors.',
    arguments: [
      ['<input.docx>', 'The document whose comments are converted. It is only read.'],
      ['<output.docx>', 'New file for the converted document.'],
    ],
    options: [
      ['--prefix <text>', 'Text before each footnote body, such as a reviewer label.'],
      ['--prefix-separator <text>', 'Text between the prefix and the body.'],
      ['--bold-prefix', 'Make the prefix bold.'],
      ['--prefix-color <RRGGBB>', 'Colour of the prefix.'],
      ['--prefix-highlight <color>', `Highlight of the prefix: ${WORD_HIGHLIGHTS.join(', ')}.`],
      ['--body-color <RRGGBB>', 'Colour of the footnote body (alias --color).'],
      ['--body-highlight <color>', `Highlight of the footnote body (alias --highlight): ${WORD_HIGHLIGHTS.join(', ')}.`],
      ['--flatten-threads', 'Also convert comments that have replies, folding the thread into one footnote (lossy); without it such a comment is refused.'],
      HELP_OPTION,
    ],
    outputs: [
      '<output.docx>: the converted document.',
      'stdout: the conversion report as JSON.',
    ],
  },
};

/** The top-level usage: every command's synopsis. */
export function topLevelUsage(): string {
  return [
    'Usage:',
    ...Object.values(COMMAND_HELP).flatMap((help) => help.synopsis.map((line) => `  docx-markdoc ${line}`)),
    '',
    "Run 'docx-markdoc <command> --help' for a command's arguments, options and outputs.",
  ].join('\n');
}

function table(rows: ReadonlyArray<readonly [string, string]>): string[] {
  const width = Math.max(...rows.map(([name]) => name.length));
  return rows.map(([name, text]) => `  ${name.padEnd(width)}  ${text}`);
}

/** The help of one subcommand, or undefined for an unknown command. */
export function commandHelp(command: string): string | undefined {
  const help = Object.hasOwn(COMMAND_HELP, command) ? COMMAND_HELP[command] : undefined;
  if (!help) return undefined;
  return [
    'Usage:',
    ...help.synopsis.map((line) => `  docx-markdoc ${line}`),
    '',
    help.summary,
    '',
    'Arguments:',
    ...table(help.arguments),
    '',
    'Options:',
    ...table(help.options),
    '',
    'Outputs:',
    ...help.outputs.map((line) => `  ${line}`),
    ...(help.more ? ['', ...help.more()] : []),
  ].join('\n');
}

/** Marks a grammar entry this file has no description for; a test fails on it. */
export const UNDOCUMENTED = '(undocumented)';

const alignments = RUNNING_TEXT_ALIGNMENTS.join(' | ');
const either = (values: readonly string[]): string => values.join(' | ');

/**
 * The value each creation frontmatter key takes. The key set and the closed
 * value sets come from `create/validate.ts`, so a value added there shows up
 * here; a key added there without an entry here prints {@link UNDOCUMENTED}.
 */
const CREATION_KEY_VALUES: Readonly<Record<string, string>> = {
  title: '<text>: the document title property, not a visible paragraph (write a # heading for that); default the first # heading',
  author: '<text>: the document author property (dc:creator)',
  subject: '<text>: the document subject property (dc:subject)',
  description: '<text>: the document description property (dc:description)',
  keywords: '<text>: the document keywords property (cp:keywords)',
  category: '<text>: the document category property (cp:category)',
  date: 'YYYY-MM-DD or a UTC ISO timestamp: the created date, and the modified date unless modified is set; default 2006-01-01T00:00:00Z',
  modified: 'YYYY-MM-DD or a UTC ISO timestamp: the modified date, not earlier than date; default date',
  'last-modified-by': '<text>: the last-modified-by property',
  application: '<text> | none: the Application property in docProps/app.xml (default safe-docx; none leaves it out)',
  header: `<text>: the running header (on {% section %}, header=false for an empty one)`,
  'header-align': `${alignments} (default center); needs header text`,
  'header-first': `<text> | ${FIRST_PAGE_NONE}: the first page's header (${FIRST_PAGE_NONE} for no header on page 1)`,
  footer: '<text>: the footer text',
  'footer-align': `${alignments}; needs footer text`,
  'footer-italic': 'true (default) | false: italic or upright footer text',
  'footer-layout': `${either(FOOTER_LAYOUTS)} (default ${FOOTER_LAYOUTS[0]}); one-line puts the text left and the number right and needs both`,
  'footer-first': `<text> | ${FIRST_PAGE_NONE}: the first page's footer text (${FIRST_PAGE_NONE} for an empty footer)`,
  'page-numbers': 'true | false: a page number in the footer',
  'page-number-align': `${alignments}; needs page-numbers`,
  'page-number-format': `${either(PAGE_NUMBER_FORMATS)} (default ${PAGE_NUMBER_FORMATS[0]}): "1", "- 1 -", "Page 1 of N", "i" or "I"; needs page-numbers`,
  'fill-ins': `${either(FILL_IN_MODES)} (default ${FILL_IN_MODES[0]}): only {% fill %} is a fill-in, or every [...] is`,
  'heading-numbers': `${either(HEADING_NUMBER_SCHEMES)}: ## is ARTICLE I, ### is Section 1.01; a heading may start with its own number ("## ARTICLE IV — Title", "### Section 4.02 Title"), which must be the computed one (HEADING_NUMBER_MISMATCH), is not repeated in the output and gives the heading the id art-4 or s-4-02 unless it has one`,
  notes: `${either(NOTES_MODES)} (default ${NOTES_MODES[0]}): notes to draft become comments over their anchor, footnotes after it (external-facing only), or nothing; create --notes overrides it`,
  'auto-xref': 'true | false (default false): link plain-text references to this document\'s parts at build time, in body text, footnotes and note-to-draft anchors, where the field shows exactly the typed text: "Section 2.01" and "ARTICLE II" become one {% xref %}; "Article II" the word and a number=bare xref; "Section 2.01(a)" an xref to the list item numbered so, else to Section 2.01 with suffix="(a)"; "Sections 1.01, 1.02 and 2.01", "Articles I and II" and a list after a singular word ("Section 2.01 or 2.02") a label xref (or one full field) then number=bare xrefs, separators as text; "Schedule 2.01" the word and a number=bare xref to Section 2.01; a reference inside a parenthetical after another is linked by its own rules when only qualifiers ("other than", "subject to", "see", "to the extent", "apply", ...) stand around it ("(under the Credit Agreement, see Section 1.01)" stays text); in a paragraph that names a document other than after "this" ("the Credit Agreement", "the Master Confirmation", "under the third amendment"), in a section (from one heading to the next) any of whose blocks or headings, or any section above it, does, a singular word links its first number only and parentheticals are not read into. A reference followed by "of" and anything but "this" ("Section 3.02 of the Master Agreement", "Sections 1.01 and 1.02, both of the Credit Agreement") stays text; after a sharing word other than "respectively", "of" and a lone "which" or "whom" or the parties ("each of the Parties hereby agrees") do not make it another document\'s. A number no {% #id %} renders warns XREF_AUTO_UNRESOLVED; one that cannot be linked where it stands warns XREF_AUTO_UNLINKED; both stay text and never fail the build. The source file is not changed',
};

/** What each creation tag does and, where one is closed, the values of its attributes. */
const CREATION_TAG_HELP: Readonly<Record<string, string>> = {
  'esign-anchor': '{% esign-anchor %}{{sig:Alice}}{% /esign-anchor %}: place a white 1-point text marker for e-signature field placement on a white page',
  center: '{% center %}...{% /center %}: a centred paragraph',
  legend: '{% legend %}...{% /legend %}: a legend, such as a signature-page notice, kept with the block before it',
  'signature-block': '{% signature-block party="SELLER:" %} ... {% /signature-block %}: put tags on separate lines. Blank lines are kept. By: ____ draws a rule. Profile signatureTabIn sets the column, signatureRuleEndIn the right edge and signatureNameIndentIn the offset for Name, Title, Its and Date.',
  'paragraph-layout': `{% paragraph-layout ... %}...{% /paragraph-layout %}: body paragraphs with their own layout; align=${either(PARAGRAPH_LAYOUT_ALIGNMENTS)}, indent-left, indent-first and indent-hanging each ${PARAGRAPH_LAYOUT_INDENT_RANGE} (inches; indent-first moves the first line only, not with indent-hanging; indent-hanging is at most indent-left; every line must start before the right margin, at 6.5 with the default 1-inch margins, so indent-left="3.5" indent-hanging="3.5" puts a label at the margin and wraps the rest in a column at 3.5), tabs="<stops>" (tab stops, comma-separated, each a position 0.25 to 7.5 in steps of 0.25 (inches from the margin, left to right), an alignment ${either(PARAGRAPH_LAYOUT_TAB_ALIGNMENTS)} and an optional leader ${either(PARAGRAPH_LAYOUT_TAB_LEADERS)}, such as tabs="0.5 left, 6.5 right dot"; a TAB typed in the text moves to the next stop, and may not start or end a source line), keep-with-next=true (stay on the page of the next paragraph), keep-lines=true (keep all lines on one page), style="<name>" (a paragraph style the style profile defines under paragraphStyles, written as w:pStyle; the other attributes override it); OOXML aliases ${PARAGRAPH_LAYOUT_ATTRIBUTE_SPECS.flatMap((spec) => (spec.aliases ?? []).map((alias) => `${alias}=true for ${spec.name}`)).join(', ')} (not both spellings on one tag); indents are inches, never twips (w:ind 720 is 0.5), and align=justify is w:jc both`,
  signer: '{% signer name="..." date="..." /%}: a signature block',
  'page-break': '{% page-break /%}: start the next block on a new page',
  section: `{% section ... /%}: start a new section; takes the running-text keys above as attributes for the next section (header=false, page-numbers=true), and page-number-start=1 to ${PAGE_NUMBER_START_MAX} to restart its page numbers`,
  'run-in-paragraph': `{% run-in-paragraph level="..." heading="..." %}...{% /run-in-paragraph %}: a paragraph that starts with a live legal number and a run-in heading ("2.01 Engagement. Text"); level=${either(RUN_IN_LEVELS)} ("2.", "2.01", "(a)", "(i)"); heading is required for an article or a section; a {% #id %} on it is an xref target ("2.01(a)"); not with frontmatter heading-numbers, where ### headings run in under the style profile's headingFormats {"2": {"runIn": true}} ("Section 2.01 Engagement. Text")`,
  toc: '{% toc /%}: a table of contents (a TOC field with its entries already written, no page numbers) listing ## and ### headings, run-in articles and sections, and {% tc %} entries; page-numbers=true adds each entry\'s page number after a dot leader, a PAGEREF field whose cached number create measures from its LibreOffice PDF render and checks against the page each heading is printed on (by default or without PDF tools the numbers are left empty, with warning TOC_PAGE_NUMBERS_NOT_CACHED, until the reader updates fields)',
  table: `{% table widths="..." borders="..." %}: a table; widths="30,70" sets the column widths (relative numbers, one per column), borders=${either(TABLE_BORDERS)} (default ${TABLE_BORDERS[0]}) draws every edge and the rules between cells, the four outer edges only, or no lines (a layout table, such as side-by-side signature blocks)`,
  footnote: '{% footnote id="..." %}...{% /footnote %}: the body of the footnote whose {% fnref %} has the same id',
  literal: '{% literal %}...{% /literal %}: literal text, no markup',
  fill: '{% fill %}...{% /fill %}: a fill-in',
  u: '{% u %}...{% /u %}: underlined text',
  smallcaps: '{% smallcaps %}...{% /smallcaps %}: text in small capitals',
  b: '{% b %}...{% /b %}: bold text, whatever the style profile\'s emphasisFormats make of **',
  i: '{% i %}...{% /i %}: italic text, whatever the style profile\'s emphasisFormats make of *',
  fnref: '{% fnref id="..." /%}: a footnote reference mark',
  ntd: '{% ntd id="..." %}...{% /ntd %}: a note-to-draft anchor; its text stays in the body and the {% rationale for="..." %} blocks with its id attach notes to it; an anchor may sit inside another, giving overlapping comments or a footnote at the end of each anchor; an anchor may hold an {% xref /%}, which stays a live field under the comment or before the footnote',
  tc: `{% tc level=${TOC_ENTRY_LEVELS.join(' | ')} %}...{% /tc %}: text that also lists in the table of contents at that level`,
  xref: `{% xref to="..." /%}: a cross-reference to a {% #id %} heading, list item or run-in paragraph; show=${either([...XREF_SHOWS])}, number=${either([...XREF_NUMBERS])}, format=${either([...XREF_FORMATS])}, style=${either([...XREF_STYLES])} (keeps the style profile's crossReference character style off a number reference; a text reference never takes it); number=bare shows the number of an Article, a Section or a clause under a Section without its word ("Sections {% xref number=bare /%} and …" reads "Sections 1.01 and 1.02"; it is Word's REF \\t switch, which LibreOffice ignores, so create renders the PDF from a copy in which those fields hold their cached text); label="…" (number=bare only) writes its literal text and one space before the number in the same cross-reference style ({% xref number=bare label="Sections" /%} and {% xref number=bare /%} reads "Sections 1.01 and 1.02", "Sections 1.01" styled as one reference; the label never renumbers or pluralizes); lead="Schedule " preserves an automatic label and its space on a full or bare number; suffix="(a)" (a number reference without style="none") writes clause parts, one or more letters or numbers in parentheses, just after the number in the same style, for a clause with no {% #id %} of its own ({% xref to="s-2-01" suffix="(a)" /%} reads "Section 2.01(a)" styled as one reference; the suffix never renumbers); a reference may also be typed as plain text, which --warn-on-bare-xref reports as warning XREF_BARE_TEXT ({% literal %} silences it) and frontmatter auto-xref: true links at build time`,
};

function attributes(allowed: ReadonlySet<string>): string {
  return allowed.size === 0 ? '' : ` (${[...allowed].join(', ')})`;
}

/**
 * The creation grammar `create` admits, derived from the constants in
 * `create/validate.ts`: every frontmatter key with its values, every block
 * and inline tag with its attributes.
 */
export function creationGrammarHelp(): string[] {
  const keys = [...CREATION_FRONTMATTER_KEYS];
  const keyWidth = Math.max(...keys.map((key) => key.length));
  const tagLine = (tag: string, allowed: ReadonlySet<string>) => `  ${tag}${attributes(allowed)}: ${CREATION_TAG_HELP[tag] ?? UNDOCUMENTED}`;
  return [
    'Frontmatter keys (key: value lines between --- fences; they set the first section):',
    ...keys.map((key) => `  ${key.padEnd(keyWidth)}  ${CREATION_KEY_VALUES[key] ?? UNDOCUMENTED}`),
    `  ${'x-<name>'.padEnd(keyWidth)}  <one-line text, or empty>: metadata for your own bookkeeping (x-version: 3, x-description: ...); x- or X- then an ASCII letter or digit, then ASCII letters, digits, - or _; never rendered or checked against the keys above (only the source-wide character check applies), so the document is the same bytes without it`,
    '',
    `{% section %} attributes: ${[...CREATION_BLOCK_TAGS.section!].join(', ')}`,
    '',
    'Block tags:',
    ...Object.entries(CREATION_BLOCK_TAGS).map(([tag, allowed]) => tagLine(tag, allowed)),
    '',
    'Inline tags:',
    ...Object.entries(CREATION_INLINE_TAGS).map(([tag, allowed]) => tagLine(tag, allowed)),
    '',
    'Ignorable tags: a tag named x- or X- then an ASCII letter or digit, then ASCII letters, digits, - or _ (the x- frontmatter rule) is never rendered, at block level or inline, in any text (headings, lists, table cells, footnotes, notes to draft): {% x-<name> ... /%} goes with its attributes, which are not checked; {% x-<name> %}...{% /x-<name> %} keeps its content. Each tag is removed before anything reads the source, taking the spaces after it when it follows a space or starts its line, or those before it at the end of its line; a line left holding nothing between two lines of text is joined to them (one paragraph) unless that changes how the source reads, next to a blank line it stays empty. The document is the same bytes as the build of the source without the tags; an unclosed or mismatched pair is a Markdoc parse error; if the tags cannot all be removed without changing how the rest reads, none is and each fails IGNORABLE_TAG_UNREAD; pull does not write them back and says so.',
    '',
    'Notes to draft: {% rationale for="<ntd id>" visibility="internal|external-facing" %}...{% /rationale %} at the top level attaches a note to the {% ntd %} with that id; visibility is required and exact-case, other attributes (such as precedent="...") are metadata, never rendered. Internal notes are never rendered unless create runs with --dangerously-include-internal-comments in comments mode.',
    '',
    'Also: # ## ### headings, paragraphs, **bold**, *italic*, ordered and bullet lists, > quotes, and {% #id %} targets. See the README for the full grammar.',
  ];
}

import { z } from 'zod';

type ToolAnnotations = {
  readOnlyHint: boolean;
  destructiveHint: boolean;
};

/**
 * Contract-surface classification for a tool's writes (#118 / #122).
 *
 * - `revisionable` — AI-attributed writes land as native OOXML tracked-change
 *   markup (Table A of SUPPORT.md). Enforced by the write-time emitter (#120)
 *   and validator (#121); exercised by the revisionable-surface property test.
 * - `package-mutation` — writes mutate package-level parts with no native
 *   revision wrapper (Table B). Recorded in the session non-revision change
 *   manifest and surfaced in the save report rather than tracked.
 * - `internal` — outside the AI-authoring contract: read-only utilities,
 *   tracked-change consumers (accept_changes), and derived-output tools
 *   (export, convert_to_odt). Matches SUPPORT.md's "Internal / non-contract".
 *
 * A tool may be primarily `revisionable` yet also touch package parts; those
 * set `emitsNonRevisionChanges` and record manifest entries for the untracked
 * portion (e.g. add_comment tracks the body reference but writes comment text
 * to comments.xml).
 *
 * @see packages/docx-core/SUPPORT.md for the ratified per-tool inventory (#119).
 */
type ToolSurface = 'revisionable' | 'package-mutation' | 'internal';

type ToolCatalogEntry = {
  name: string;
  description: string;
  input: z.ZodTypeAny;
  annotations: ToolAnnotations;
  /** Contract-surface classification of this tool's writes (#122). */
  surface: ToolSurface;
  /** True when a revisionable tool also records non-revision manifest entries. */
  emitsNonRevisionChanges?: boolean;
};

const FILE_FIELD = {
  file_path: z.string().describe('Path to the DOCX or ODT file.'),
};

const FILE_FIELD_OPTIONAL = {
  file_path: z.string().optional().describe('Path to the DOCX or ODT file.'),
};

// DOCX-only tools reject `.odt` paths with UNSUPPORTED_FOR_ODF, so their
// file_path description must not advertise ODT support.
const FILE_FIELD_OPTIONAL_DOCX_ONLY = {
  file_path: z.string().optional().describe('Path to the DOCX file.'),
};

const GOOGLE_DOC_ID_FIELD = {
  google_doc_id: z.string().optional().describe(
    'Google Doc ID or URL (alternative to file_path). ' +
    'Extract from URL: docs.google.com/document/d/{ID}/edit',
  ),
};

/** A settable document-property text value: a string sets it, null removes it. */
const CORE_TEXT_PROPERTY = z.string().min(1).nullable().optional();

export const SAFE_DOCX_TOOL_CATALOG = [
  {
    name: 'read_file',
    surface: 'internal',
    description: 'Read document content (DOCX, ODT, or Google Doc). Output is token-limited (~14k tokens) by default with pagination metadata (has_more, next_offset). Use offset/limit to paginate.',
    input: z.object({
      ...FILE_FIELD_OPTIONAL,
      ...GOOGLE_DOC_ID_FIELD,
      offset: z.number().optional().describe('1-based paragraph offset for pagination. Negative values count from end.'),
      limit: z.number().optional().describe('Max paragraphs to return. When omitted, output is token-limited to ~14k tokens with pagination.'),
      node_ids: z
        .array(z.string())
        .optional()
        .describe(
          'Paragraph selectors. Each accepts a safe-docx `_bk_*` id, or (DOCX only) any other bookmark name — e.g. a host application\'s own stable paragraph bookmark — whose w:id-paired range covers exactly one paragraph. Exact name match; a point bookmark or a multi-paragraph range is refused. Returned rows always report the paragraph\'s canonical `_bk_*` id, even when selected by another bookmark name; results are de-duplicated and returned in document order.',
        ),
      format: z.enum(['toon', 'json', 'simple']).optional(),
      comment_rendering: z
        .enum(['none', 'paragraph_notes', 'endnotes', 'inline_markers'])
        .optional()
        .describe(
          'How to render comments in read_file output. Use "paragraph_notes" (default) for paragraph-local comment threads, "inline_markers" to add `[cm-start:N]`/`[cm-end:N]` milestones in TOON output (combined with the thread blocks), "endnotes" to collect threaded comments into a trailing #COMMENTS block in TOON output, or "none" for the legacy output with no comment rendering. A reply whose thread parent link cannot be followed and that has no paragraph anchor of its own is reported in a document-wide unanchored_orphan_comments field instead of being omitted.',
        ),
      show_formatting: z
        .boolean()
        .optional()
        .describe(
          'When true (default), shows inline formatting tags (<b>, <i>, <u>, <highlighting>, <a>). When false, emits plain text with no inline tags.',
        ),
      include_fingerprint: z
        .boolean()
        .optional()
        .describe(
          'When true and format="json", include a portable content_fingerprint ("sha256:nfkc:<16hex>") on each paragraph. Read-only metadata derived from the paragraph\'s normalized visible text; NOT an edit anchor. Edit tools accept a `_bk_*` ID, or (DOCX only) any other bookmark name whose w:id-paired range covers exactly that one paragraph. No effect on TOON/simple output. Ignored for Google Docs and ODT.',
        ),
      include_fingerprint_ordinal: z
        .boolean()
        .optional()
        .describe(
          'When true together with include_fingerprint and format="json", add duplicate-disambiguation metadata to each paragraph: `content_fingerprint_ordinal` (1-based document-order position among paragraphs sharing the same content_fingerprint), `content_fingerprint_count_in_document` (total paragraphs sharing it, document-wide even under pagination), and `portable_paragraph_ref` ("<content_fingerprint>#<ordinal>"). Read-only disambiguator, NOT an edit anchor; reordering duplicates may change ordinals. No effect without include_fingerprint, and no effect on TOON/simple output. Ignored for Google Docs and ODT. Default: false.',
        ),
      include_footnotes: z
        .boolean()
        .optional()
        .describe(
          'Single-call body + footnotes retrieval. When true and format="json", the response gains a document-wide TOP-LEVEL `footnotes` array — each entry is {id, display_number, ref_paragraph_ids (an ARRAY of the paragraph ids that reference it), paragraphs[] ({text, tagged_text with run-level formatting tags, style})} — preserving multi-paragraph bodies and footnote-internal bold/italic/citation formatting. This top-level array is NOT inlined into content[], so the 1:1 content[] index invariant is preserved. For backward compatibility a lightweight per-node `footnotes` array ({id, display_number, text}) is ALSO attached to each paragraph node it anchors, windowed to the returned slice. When true and format="toon", a trailing `#FOOTNOTES` sidecar block is appended (symmetric with `#COMMENTS`). Footnotes with an empty body or display_number 0 are excluded. No effect on simple output. Ignored for Google Docs and ODT. Default: false.',
        ),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'get_document_outline',
    surface: 'internal',
    description:
      'Get a compact structural map of a document\'s headings (DOCX only). Each entry is `{paragraph_id, text, level, source}`, plus `list_label` (e.g. "Section 1.01") when the heading is numbered; Markdown puts the label before the text. Deterministic sources are `word_style`, `list_metadata`, and `outline_level`, selected in that precedence order and included by default. Heuristic sources are `run_in_header`, `title_with_period`, `title_with_colon`, `title_caps_centered`, and `title_bare`; set include_heuristic_headings=true to include them. JSON preserves levels 1-9; Markdown clamps visual ATX depth to 6. Read-only.',
    input: z.object({
      ...FILE_FIELD_OPTIONAL_DOCX_ONLY,
      format: z
        .enum(['json', 'markdown'])
        .optional()
        .describe("Output format: 'json' (default, structured outline array) or 'markdown' (indented ATX outline under `content`)."),
      include_heuristic_headings: z
        .boolean()
        .optional()
        .describe('When true, also include heuristic title/run-in/centered-caps headings alongside deterministic word_style, list_metadata, and outline_level headings. Default: false (all deterministic sources only).'),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'get_sections',
    surface: 'internal',
    description:
      'Read DOCX main-document sections in document order. Returns zero-based session-relative section_index values, paragraph/body boundary metadata, page numbering, page size, margins, and header/footer relationship references. Call again after any operation that changes section topology. Read-only.',
    input: z.object({
      ...FILE_FIELD_OPTIONAL,
      ...GOOGLE_DOC_ID_FIELD,
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'get_headers_footers',
    surface: 'internal',
    description:
      'Read DOCX headers and footers per section, in document order. For each section_index (as in get_sections) it returns the default, first and even header and footer: relationship_id, part_name (e.g. word/footer1.xml), inherited (true when the section has no reference of that type and takes the previous section\'s, ECMA-376 Part 1 § 17.10.5), source_section_index, displayed (first needs title_page on the section, even needs even_and_odd_headers in settings) and paragraphs as {id, text}. Paragraph ids are the same session-relative `_bk_*` anchors as read_file, so replace_text and insert_paragraph edit header/footer text with them. A part shared by several sections is one story. Read-only apart from assigning paragraph ids. DOCX only.',
    input: z.object({
      ...FILE_FIELD_OPTIONAL_DOCX_ONLY,
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'get_document_properties',
    surface: 'internal',
    description:
      'Read DOCX document properties: core properties from the Core Properties part (docProps/core.xml: title, subject, creator, keywords, description, category, content_status, language, identifier, version, last_modified_by, revision, created, modified, last_printed) and extended properties from the Extended File Properties part (docProps/app.xml: application, app_version, company, manager, template). Each value is the element text, or null when the element or the part is absent; core_part and app_part name the parts (null when the package has none). Read-only.',
    input: z.object({
      ...FILE_FIELD_OPTIONAL,
      ...GOOGLE_DOC_ID_FIELD,
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'grep',
    surface: 'internal',
    description: 'Search paragraphs with regex. Use file_path for session-based search, file_paths for stateless multi-file search, or google_doc_id for Google Docs. ODT supported via file_path (single-file) only.',
    input: z.object({
      ...FILE_FIELD_OPTIONAL,
      ...GOOGLE_DOC_ID_FIELD,
      file_paths: z.array(z.string()).optional().describe('Multiple file paths for stateless multi-file search. No session created.'),
      patterns: z.array(z.string()).optional(),
      pattern: z.string().optional(),
      case_sensitive: z.boolean().optional(),
      whole_word: z.boolean().optional(),
      max_results: z.number().optional(),
      context_chars: z.number().optional(),
      dedupe_by_paragraph: z.boolean().optional(),
      search_xml: z.boolean().optional().describe('When true, search raw XML (word/document.xml) instead of paragraph text.'),
      include_context: z.boolean().optional().describe('When false, skip document view context (list labels, headers) for faster results. Default: true.'),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'batch_edit',
    surface: 'revisionable',
    description:
      'Single-agent front door for applying multiple edit steps (replace_text, insert_paragraph) to a document in one call. Validates all steps first, rejects conflicts before applying anything, then executes valid steps sequentially. Two source-proven bonded heading/body insertions may share an anchor and position when both declare the same bonded_pair_id and distinct style_source_id values; unrelated same-slot inserts remain conflicts. Accepts inline steps or a plan_file_path JSON array. Surface: revisionable — every applied step emits native OOXML tracked changes.',
    input: z.object({
      ...FILE_FIELD,
      steps: z
        .array(z.object({}).catchall(z.unknown()))
        .optional()
        .describe('JSON array of edit steps. Each step needs step_id, operation, and operation-specific fields. DOCX replace_text steps accept formatting_mode and preserve_references.'),
      plan_file_path: z
        .string()
        .optional()
        .describe('Path to a .json file containing an array of edit steps. Mutually exclusive with steps.'),
      on_empty_numbered_paragraph: z
        .enum(['warn', 'error', 'remove_paragraph', 'ignore'])
        .optional()
        .describe('What to do with paragraphs that replace_text steps leave numbered but empty, judged after the last step: "warn" (default) adds a warning carrying the step_id of the step that emptied the paragraph; "error" refuses the whole batch before any step is applied; "remove_paragraph" removes them once after the last step, so later steps can still anchor on them; "ignore" reports nothing. When edits are tracked, deleting a paragraph\'s entire text also deletes its paragraph mark as a tracked change, so the list item is removed once the change is accepted and this setting does not apply; it still applies when the mark is kept, as for a paragraph holding a bookmark, comment anchor or section break, or one a table cell requires.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'replace_text',
    surface: 'revisionable',
    description:
      'Replace text in a paragraph by provider paragraph id, preserving formatting where supported. Supports DOCX, ODT, and Google Docs. To delete an ordinary DOCX body paragraph, pass its complete visible text as old_string and an empty new_string; a clean save removes the paragraph and a tracked save keeps the deletion for review. Do not use this shortcut for paragraphs that carry section properties, are structurally required by a table cell, or own bookmark/comment anchors without inspecting the structure first. Surface: revisionable — DOCX edits emit native OOXML tracked changes (w:ins/w:del/w:rPrChange).',
    input: z.object({
      ...FILE_FIELD_OPTIONAL,
      ...GOOGLE_DOC_ID_FIELD,
      target_paragraph_id: z
        .string()
        .describe(
          'Paragraph anchor. Accepts a safe-docx `_bk_*` id (a header/footer paragraph id from get_headers_footers edits that header or footer; plain text only, tracked in a tracked session), or (DOCX only) any other bookmark name — e.g. a host application\'s own stable paragraph bookmark — whose w:id-paired range covers exactly this one paragraph. Exact name match; a point bookmark or a multi-paragraph range is refused.',
        ),
      old_string: z.string(),
      new_string: z.string(),
      instruction: z.string(),
      formatting_mode: z.enum(['inherit', 'explicit']).optional()
        .describe('DOCX body only. Inherit template emphasis by default. In explicit mode use `<b>`, `<i>`, `<u>` and `<strike>` per segment. Omitted emphasis is disabled.'),
      preserve_references: z.boolean().optional()
        .describe('DOCX body only. Refuse to remove a footnote or endnote reference inside the changed text. Default false.'),
      normalize_first: z
        .boolean()
        .optional()
        .describe('Merge format-identical adjacent runs before searching. Useful when text is fragmented across runs.'),
      on_empty_numbered_paragraph: z
        .enum(['warn', 'error', 'remove_paragraph', 'ignore'])
        .optional()
        .describe('DOCX only. What to do when the edit leaves the target paragraph numbered but empty, so Word shows a bare list label: "warn" (default) adds a warning naming the paragraph; "error" refuses the edit and leaves the document unchanged; "remove_paragraph" also deletes the remaining whitespace and the paragraph (tracked when edits are tracked), including local bookmarks wholly inside it; spanning bookmarks, comments, fields, section breaks and required table-cell paragraphs remain protected, and affected cross-references are reported; "ignore" reports nothing. Only fires when the paragraph had visible content before the edit. When edits are tracked, deleting a paragraph\'s entire text also deletes its paragraph mark as a tracked change, so the list item is removed once the change is accepted and this setting does not apply; it still applies when the mark is kept, as for a paragraph holding a bookmark, comment anchor or section break, or one a table cell requires.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'insert_paragraph',
    surface: 'revisionable',
    description: 'Insert a paragraph before/after an anchor paragraph by paragraph id. DOCX responses include structural_warnings when the placement may slice a hierarchy, mismatch list levels, or renumber a list. Supports DOCX, ODT, and Google Docs. ODT paragraph ids remain stable within the session; new paragraphs receive monotonically allocated ids, and reopening renumbers stored document order. Surface: revisionable — DOCX insertions emit native OOXML tracked changes.',
    input: z.object({
      ...FILE_FIELD_OPTIONAL,
      ...GOOGLE_DOC_ID_FIELD,
      positional_anchor_node_id: z
        .string()
        .describe(
          'Anchor paragraph. Accepts a safe-docx `_bk_*` id (a header/footer paragraph id from get_headers_footers inserts into that header or footer; plain text only), or (DOCX only) any other bookmark name — e.g. a host application\'s own stable paragraph bookmark — whose w:id-paired range covers exactly this one paragraph. Exact name match; a point bookmark or a multi-paragraph range is refused.',
        ),
      new_string: z.string(),
      instruction: z.string(),
      position: z.enum(['BEFORE', 'AFTER']).optional(),
      style_source_id: z
        .string()
        .optional()
        .describe(
          'Paragraph anchor to clone formatting (pPr and template run) from instead of the positional anchor. Accepts a `_bk_*` ID, or (DOCX only) any other bookmark name whose w:id-paired range covers exactly that one paragraph. Falls back to anchor with a warning if not found.',
        ),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'save',
    surface: 'revisionable',
    description:
      'Persist the current in-memory document session. For DOCX: saves clean and/or tracked changes output. For ODT: saves an .odt package. For Google Docs: checkpoint (default) returns revisionId, or snapshot exports as DOCX. Surface: revisionable — the save report lists both the AI revisions applied and a non-revision change manifest of any package-level mutations (comment/footnote side parts, relationships) that have no tracked-change wrapper.',
    input: z.object({
      ...FILE_FIELD_OPTIONAL,
      ...GOOGLE_DOC_ID_FIELD,
      save_to_local_path: z.string(),
      clean_bookmarks: z
        .boolean()
        .optional()
        .describe(
          "Controls removal of internal bookmarks from DOCX output. Behavior is intentionally three-way: OMIT (recommended for tracked/persistence saves) preserves the document's own bookmarks — only safe-docx paragraph anchors (`_bk_*`) are removed. Explicit `true` ALSO strips harness edit-span bookmarks (`edit-*`) to produce a clean deliverable; do NOT pass it when the tracked output feeds a redline pipeline, because that reproduces the pre-#609 loss of `edit-*` anchors. `false` keeps all bookmarks. Omitting is NOT equivalent to passing `true` — they differ precisely in whether original `edit-*` bookmarks survive.",
        ),
      save_format: z.enum(['clean', 'tracked', 'both']).optional(),
      allow_overwrite: z.boolean().optional(),
      allow_discard_preserved_revisions: z
        .boolean()
        .optional()
        .describe(
          'Explicitly allow a clean artifact to auto-accept remaining revisions by the session AI author after accept_ai_edits/reject_ai_edits selectively left revisions unresolved. Default: false.',
        ),
      tracked_save_to_local_path: z.string().optional(),
      tracked_changes_author: z.string().optional(),
      tracked_changes_engine: z
        .enum(['auto', 'atomizer'])
        .optional()
        .describe(
          'Deprecated and ignored (#126). The redline is now the session\'s write-time tracked markup, serialized directly — there is no comparison engine to select. Use the compare_documents tool for comparison-based redlines.',
        ),
      fail_on_rebuild_fallback: z
        .boolean()
        .optional()
        .describe(
          'Deprecated and ignored (#126). The default save no longer runs the comparison reconstruction engine, so there is no rebuild fallback to guard against; accepted for backward compatibility only.',
        ),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'export',
    surface: 'internal',
    description:
      'Export a document to a portable rendering (Markdown, semantic HTML, or plain text). Writes an output file (default: source path with the format extension, e.g. .md, .html, or .txt) and returns its path, byte count, and the rendered content (under `content`). Intentionally lossy (no round-trip); HTML is the semantic tier, not pixel-faithful. DOCX only — Google Docs is not supported.',
    input: z.object({
      ...FILE_FIELD_OPTIONAL,
      format: z
        .enum(['markdown', 'html', 'plaintext'])
        .optional()
        .describe("Output format: 'markdown' (default, writes .md), 'html' (writes .html), or 'plaintext' (writes .txt)."),
      output_path: z
        .string()
        .optional()
        .describe('Where to write the rendering. Defaults to the source path with the format extension.'),
      allow_overwrite: z
        .boolean()
        .optional()
        .describe('Overwrite output_path if it already exists. Default: false.'),
      include_markdown: z
        .boolean()
        .optional()
        .describe('Include the rendered content (under `content`) in the response. Default: true; set false for large documents.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'convert_to_odt',
    surface: 'internal',
    description:
      'Convert a DOCX document to OpenDocument Text (.odt) using the native model-to-model converter (no LibreOffice involved). Writes the .odt (default: source path with the .odt extension), validates ODF packaging safety before writing, and returns the output path plus a `lossiness` summary itemizing every downgraded construct. Conversion is semantic and intentionally lossy: text, headings, bold/italic/underline, hyperlinks, lists, and tables are mapped; richer styling, tracked changes, comments, and headers/footers are not. DOCX in, ODT out — Google Docs and .odt inputs are not supported.',
    input: z.object({
      ...FILE_FIELD_OPTIONAL,
      output_path: z
        .string()
        .optional()
        .describe('Where to write the .odt. Defaults to the source path with the .odt extension.'),
      allow_overwrite: z
        .boolean()
        .optional()
        .describe('Overwrite output_path if it already exists. Default: false.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'format_layout',
    surface: 'revisionable',
    description: 'Apply layout controls (paragraph spacing, paragraph alignment and pagination flags, table row height, cell padding). paragraph_properties sets alignment (w:jc) and sets (true) or removes (false) direct pageBreakBefore/keepNext/keepLines; requests that change nothing are no-ops. Google Docs supports paragraph spacing only. Surface: revisionable — DOCX geometry edits emit native property-change revisions (w:pPrChange/w:trPrChange/w:tcPrChange).',
    input: z.object({
      ...FILE_FIELD_OPTIONAL,
      ...GOOGLE_DOC_ID_FIELD,
      strict: z.boolean().optional(),
      paragraph_spacing: z
        .object({
          paragraph_ids: z.array(z.string()).optional(),
          before_twips: z.number().optional(),
          after_twips: z.number().optional(),
          line_twips: z.number().optional(),
          line_rule: z.enum(['auto', 'exact', 'atLeast']).optional(),
        })
        .optional(),
      paragraph_properties: z
        .object({
          paragraph_ids: z.array(z.string()).optional(),
          alignment: z.enum(['left', 'center', 'right', 'both']).optional(),
          page_break_before: z.boolean().optional(),
          keep_next: z.boolean().optional(),
          keep_lines: z.boolean().optional(),
        })
        .optional(),
      row_height: z
        .object({
          table_indexes: z.array(z.number()).optional(),
          row_indexes: z.array(z.number()).optional(),
          value_twips: z.number().optional(),
          rule: z.enum(['auto', 'exact', 'atLeast']).optional(),
        })
        .optional(),
      cell_padding: z
        .object({
          table_indexes: z.array(z.number()).optional(),
          row_indexes: z.array(z.number()).optional(),
          cell_indexes: z.array(z.number()).optional(),
          top_dxa: z.number().optional(),
          bottom_dxa: z.number().optional(),
          left_dxa: z.number().optional(),
          right_dxa: z.number().optional(),
        })
        .optional(),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'format_numbering',
    surface: 'revisionable',
    description:
      'Change one DOCX body paragraph’s direct numbering reference. Use remove=true to drop direct w:numPr, match_paragraph_id to adopt another paragraph’s explicit numbering, or num_id with ilvl to reference an existing numbering definition. This tool does not create numbering definitions or change style-inherited numbering. Effective edits emit a native w:pPrChange; identical requests are no-ops.',
    input: z.object({
      ...FILE_FIELD_OPTIONAL,
      ...GOOGLE_DOC_ID_FIELD,
      target_paragraph_id: z
        .string()
        .describe('Target paragraph anchor returned by read_file.'),
      remove: z
        .boolean()
        .optional()
        .describe('Set true to remove the target paragraph’s direct w:numPr.'),
      match_paragraph_id: z
        .string()
        .optional()
        .describe('Copy this paragraph’s complete direct num_id and ilvl to the target.'),
      num_id: z
        .string()
        .optional()
        .describe('Existing positive decimal w:numId from this DOCX; requires ilvl.'),
      ilvl: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe('Existing numbering level for num_id; requires num_id.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'format_section',
    surface: 'revisionable',
    description:
      'Partially update one DOCX section’s page-number restart, page dimensions/orientation, or margins using a zero-based section_index from get_sections. Effective calls emit one native w:sectPrChange and preserve section topology, page-number format, columns, break type, and header/footer references. Orientation is literal and does not automatically swap dimensions. This tool does not create sections or edit header/footer content; use set_header_footer for that.',
    input: z.object({
      ...FILE_FIELD_OPTIONAL,
      ...GOOGLE_DOC_ID_FIELD,
      section_index: z
        .number()
        .int()
        .nonnegative()
        .describe('Zero-based session-relative index returned by get_sections.'),
      page_number_start: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe('Non-negative page number at which this section starts.'),
      page_size: z
        .object({
          width_twips: z
            .number()
            .int()
            .positive()
            .optional()
            .describe('Positive page width in twentieths of a point.'),
          height_twips: z
            .number()
            .int()
            .positive()
            .optional()
            .describe('Positive page height in twentieths of a point.'),
          orientation: z
            .enum(['portrait', 'landscape'])
            .optional()
            .describe('Literal OOXML orientation; dimensions are not auto-swapped.'),
        })
        .strict()
        .optional()
        .describe('Partial page-size update. Both dimensions are required when w:pgSz is absent.'),
      margins: z
        .object({
          top_twips: z.number().int().optional(),
          right_twips: z.number().int().nonnegative().optional(),
          bottom_twips: z.number().int().optional(),
          left_twips: z.number().int().nonnegative().optional(),
          header_twips: z.number().int().nonnegative().optional(),
          footer_twips: z.number().int().nonnegative().optional(),
          gutter_twips: z.number().int().nonnegative().optional(),
        })
        .strict()
        .optional()
        .describe('Partial margin update in twips. All seven values are required when w:pgMar is absent.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'insert_section_break',
    surface: 'revisionable',
    description:
      'Insert a tracked DOCX section break after a stable direct-body paragraph. The new boundary preserves the containing section’s page setup and header/footer relationship references. The following section inherits current properties by default; set inherit_properties=false to reset non-relationship properties, and optionally provide page-number/page-size/margin overrides in new_section. Call get_sections again after success because section indexes change.',
    input: z.object({
      ...FILE_FIELD_OPTIONAL,
      paragraph_id: z
        .string()
        .min(1)
        .describe('Stable paragraph id returned by read_file; must identify a direct main-body paragraph that does not already end a section.'),
      break_type: z
        .enum(['nextPage', 'nextColumn', 'continuous', 'evenPage', 'oddPage'])
        .describe('OOXML start behavior for the following section.'),
      inherit_properties: z
        .boolean()
        .optional()
        .describe('Whether the following section retains current non-relationship properties. Default: true. Header/footer references are always preserved.'),
      new_section: z
        .object({
          page_number_start: z.number().int().nonnegative().optional(),
          page_size: z
            .object({
              width_twips: z.number().int().positive().optional(),
              height_twips: z.number().int().positive().optional(),
              orientation: z.enum(['portrait', 'landscape']).optional(),
            })
            .strict()
            .optional(),
          margins: z
            .object({
              top_twips: z.number().int().optional(),
              right_twips: z.number().int().nonnegative().optional(),
              bottom_twips: z.number().int().optional(),
              left_twips: z.number().int().nonnegative().optional(),
              header_twips: z.number().int().nonnegative().optional(),
              footer_twips: z.number().int().nonnegative().optional(),
              gutter_twips: z.number().int().nonnegative().optional(),
            })
            .strict()
            .optional(),
        })
        .strict()
        .optional()
        .describe('Optional page-number and page-setup overrides for the following section. Complete page size/margins are required when reset removes those elements.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'set_header_footer',
    surface: 'package-mutation',
    description:
      'Give one DOCX section its own header or footer. With paragraphs, create a new part (word/headerN.xml or word/footerN.xml) with its document relationship and content-type override and point the section\'s headerReference/footerReference of the given type at it; with existing_relationship_id, point the section at a part get_headers_footers already reported; with link_to_previous=true, remove the section\'s own reference so it inherits from the previous section. Other sections keep the header/footer they show: when the change would alter what the next section inherits, that section gets an explicit reference to its previous part (or a new empty part when it had none), reported in pinned_sections. type="first" also sets w:titlePg on the section; type="even" is shown only when even_and_odd_headers is on (the tool reports it and warns, and does not change settings). Paragraph content is text and PAGE/NUMPAGES fields with left/center/right/both alignment, using the document\'s Header/Footer paragraph style when it has one. Surface: package-mutation + tracked section change — new parts, relationships, content types and the header/footer references themselves are untracked and listed in the save report non-revision change manifest (w:sectPrChange cannot hold references, so rejecting revisions does not restore them); in a tracked session each changed sectPr records w:sectPrChange for its other properties, and a section with another author\'s pending sectPrChange is refused. Call get_sections first to find section_index (insert_section_break creates sections). DOCX only.',
    input: z.object({
      ...FILE_FIELD_OPTIONAL_DOCX_ONLY,
      kind: z.enum(['header', 'footer']).describe('Header or footer.'),
      section_index: z.number().int().nonnegative().describe('Zero-based session-relative index returned by get_sections or get_headers_footers.'),
      type: z.enum(['default', 'first', 'even']).optional().describe('Which header/footer of the section: default (all pages unless first/even apply), first (first page; sets w:titlePg) or even (even pages). Default: default.'),
      paragraphs: z
        .array(z.object({
          text: z.string().optional().describe('Plain paragraph text (shorthand for runs: [{text}]).'),
          runs: z.array(z.union([
            z.object({ text: z.string() }).strict(),
            z.object({ field: z.enum(['PAGE', 'NUMPAGES']) }).strict(),
          ])).optional().describe('Text and field runs in order, e.g. [{"text": "Page "}, {"field": "PAGE"}, {"text": " of "}, {"field": "NUMPAGES"}].'),
          alignment: z.enum(['left', 'center', 'right', 'both']).optional().describe('Paragraph alignment (w:jc).'),
        }).strict())
        .min(1)
        .optional()
        .describe('Content of a new part. Exactly one of paragraphs, existing_relationship_id or link_to_previous=true.'),
      existing_relationship_id: z.string().optional().describe('Reuse the header/footer part of this word/document.xml relationship id.'),
      link_to_previous: z.boolean().optional().describe('true: remove the section\'s own reference of this type so it inherits from the previous section (not allowed for section 0).'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'set_document_properties',
    surface: 'package-mutation',
    description:
      'Set or remove DOCX document properties from a closed set: core (title, subject, creator, keywords, description, category, content_status, language, last_modified_by, revision, created, modified) and extended (application, app_version, company, manager, template). A string sets a property, null removes its element, and an omitted key is left unchanged. created and modified must be W3CDTF dates (e.g. 2026-01-02 or 2026-01-02T03:04:05Z) and are written with xsi:type="dcterms:W3CDTF"; revision is a non-negative integer; app_version has the form XX.YYYY. Only the named elements change: other elements, namespaces and extensions in the parts are kept. A document without docProps/core.xml or docProps/app.xml gets the part, its package relationship and its content-type override when a value is set in it. Surface: package-mutation — document properties have no tracked-change form, so an effective change is untracked and listed in the save report non-revision change manifest. A call whose values already hold reports changed=false and records no edit. DOCX only.',
    input: z.object({
      ...FILE_FIELD_OPTIONAL,
      ...GOOGLE_DOC_ID_FIELD,
      core: z
        .object({
          title: CORE_TEXT_PROPERTY.describe('dc:title.'),
          subject: CORE_TEXT_PROPERTY.describe('dc:subject.'),
          creator: CORE_TEXT_PROPERTY.describe('dc:creator (author).'),
          keywords: CORE_TEXT_PROPERTY.describe('cp:keywords; replaces any existing keyword values.'),
          description: CORE_TEXT_PROPERTY.describe('dc:description (comments).'),
          category: CORE_TEXT_PROPERTY.describe('cp:category.'),
          content_status: CORE_TEXT_PROPERTY.describe('cp:contentStatus, such as Draft or Final.'),
          language: CORE_TEXT_PROPERTY.describe('dc:language, a language tag such as en-US.'),
          last_modified_by: CORE_TEXT_PROPERTY.describe('cp:lastModifiedBy.'),
          revision: z.number().int().nonnegative().nullable().optional().describe('cp:revision, a non-negative integer; null removes it.'),
          created: CORE_TEXT_PROPERTY.describe('dcterms:created, a W3CDTF date.'),
          modified: CORE_TEXT_PROPERTY.describe('dcterms:modified, a W3CDTF date.'),
        })
        .strict()
        .optional()
        .describe('Core properties (docProps/core.xml). identifier, version and last_printed are read-only.'),
      app: z
        .object({
          application: CORE_TEXT_PROPERTY.describe('Application: the name of the producing application; null leaves it out.'),
          app_version: CORE_TEXT_PROPERTY.describe('AppVersion, of the form XX.YYYY such as 16.0000.'),
          company: CORE_TEXT_PROPERTY.describe('Company.'),
          manager: CORE_TEXT_PROPERTY.describe('Manager.'),
          template: CORE_TEXT_PROPERTY.describe('Template, the attached template name.'),
        })
        .strict()
        .optional()
        .describe('Extended properties (docProps/app.xml).'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'accept_changes',
    surface: 'internal',
    description: 'Accept every supported tracked change in the document body, including inserted and deleted table-row revisions. Returns acceptance stats; unresolvedRowRevisions remains 0 for supported row markers.',
    input: z.object({
      ...FILE_FIELD,
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'accept_ai_edits',
    surface: 'internal',
    description:
      'Selectively accept tracked changes by revision id or author in the in-memory session, leaving all other (e.g. third-party reviewer) revisions byte-untouched. This does not write file_path; call save to persist the mutation. Provide revision_ids (array of w:id values) to target specific revisions, or author to accept every revision by one actor. Sweeps document.xml and supported side-story parts (footnotes, endnotes, comments). An ambiguous overlap — a targeted revision structurally containing, or contained by, a non-targeted revision (nested ins/del/move) — hard-errors with code AMBIGUOUS_REVISION_OVERLAP and a structured `overlaps` list unless normalize_first is set (best-effort, no byte-identical promise).',
    input: z.object({
      ...FILE_FIELD,
      revision_ids: z
        .array(z.union([z.string(), z.number()]))
        .optional()
        .describe('w:id values of the revisions to accept. Mutually preferred over author.'),
      author: z
        .string()
        .optional()
        .describe('Accept every revision authored by this w:author. Convenience alternative to revision_ids.'),
      normalize_first: z
        .boolean()
        .optional()
        .describe('Attempt best-effort resolution on an ambiguous (overlapping) revision graph instead of hard-erroring. No byte-identical guarantee. Default: false.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'reject_ai_edits',
    surface: 'internal',
    description:
      'Selectively reject tracked changes by revision id or author in the in-memory session (restoring their pre-edit state), leaving all other revisions byte-untouched. This does not write file_path; call save to persist the mutation. Symmetric to accept_ai_edits: provide revision_ids or author, sweeps document.xml and supported side-story parts, and hard-errors on an ambiguous overlap (code AMBIGUOUS_REVISION_OVERLAP with a structured `overlaps` list) unless normalize_first is set.',
    input: z.object({
      ...FILE_FIELD,
      revision_ids: z
        .array(z.union([z.string(), z.number()]))
        .optional()
        .describe('w:id values of the revisions to reject. Mutually preferred over author.'),
      author: z
        .string()
        .optional()
        .describe('Reject every revision authored by this w:author. Convenience alternative to revision_ids.'),
      normalize_first: z
        .boolean()
        .optional()
        .describe('Attempt best-effort resolution on an ambiguous (overlapping) revision graph instead of hard-erroring. No byte-identical guarantee. Default: false.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'has_tracked_changes',
    surface: 'internal',
    description:
      'Check whether the document contains tracked-change markers (insertions, deletions, moves, cell and custom XML range revisions, and property-change records including table-grid and cell-merge changes): the revision kinds accept_changes / reject_changes resolve, plus custom XML ranges that cross structure, which accept/reject leave in place and which therefore still count after accepting. Checks every story accept_changes / reject_changes resolve: the body, the headers and footers a section selects, footnotes, endnotes, comments and the glossary (scope "all_stories"; before #1643 only the body was checked, so counts now cover all stories). Style-definition and numbering-level property changes are not counted unless include_definition_changes is true; when they are skipped, definition_parts_not_checked and definition_changes_skipped say so, so false never means the package has no revisions. Reports parts_checked and per-part totals in parts_with_changes. Read-only.',
    input: z.object({
      ...FILE_FIELD,
      include_definition_changes: z
        .boolean()
        .optional()
        .describe('Also check property-change records in the style definitions (word/styles.xml) and numbering levels (word/numbering.xml), which accept/reject also resolve. Default: false (definition edits are usually formatting noise; the skipped count is still reported).'),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'get_file_status',
    surface: 'internal',
    description: 'Get file/session metadata including edit count, normalization stats, and cache info. Supports DOCX, ODT, and Google Docs.',
    input: z.object({
      ...FILE_FIELD_OPTIONAL,
      ...GOOGLE_DOC_ID_FIELD,
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'close_file',
    surface: 'internal',
    description: 'Close an open file session, or close all sessions with explicit confirmation. Supports DOCX, ODT, and Google Docs.',
    input: z.object({
      ...FILE_FIELD_OPTIONAL,
      ...GOOGLE_DOC_ID_FIELD,
      clear_all: z.boolean().optional(),
      confirm: z.boolean().optional(),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'add_comment',
    surface: 'revisionable',
    emitsNonRevisionChanges: true,
    description:
      'Add a comment or threaded reply to a document. Provide target_paragraph_id + anchor_text for root comments, or parent_comment_id for replies. Supports DOCX and ODT (ODT backs comments with office:annotation; threaded replies are DOCX-only). Surface: revisionable + package-mutation — the body-story comment reference is tracked (w:ins), while comment text and author metadata are recorded in the save report non-revision change manifest.',
    input: z.object({
      ...FILE_FIELD,
      target_paragraph_id: z.string().optional().describe('Paragraph ID to anchor the comment to (for root comments).'),
      anchor_text: z.string().optional().describe('Text within the paragraph to anchor the comment to. If omitted, anchors to entire paragraph.'),
      parent_comment_id: z.number().optional().describe('Parent comment ID for threaded replies.'),
      author: z.string().describe('Comment author name.'),
      text: z.string().describe('Comment body text.'),
      initials: z.string().optional().describe('Author initials (defaults to first letter of author name).'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'get_comments',
    surface: 'internal',
    description:
      'Get all comments from the document with IDs, authors, dates, text, and anchored paragraph IDs. Range-anchored DOCX comments also expose optional end_paragraph_id, start_run_index, start_char_offset, end_run_index, and end_char_offset fields describing the covered span. Includes threaded replies (DOCX); a reply whose commentsExtended.xml parent link cannot be followed (missing, self-referencing, or cyclic) is listed at the top level with an unresolved_thread_parent diagnostic instead of being dropped. Supports DOCX and ODT. Read-only.',
    input: z.object({
      ...FILE_FIELD,
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'delete_comment',
    surface: 'package-mutation',
    description:
      'Delete a comment and all its threaded replies from the document. Cascade-deletes all descendants. Surface: package-mutation — the deletion is not a tracked change and rejecting changes does not restore the comment; it is recorded in the save report non-revision change manifest.',
    input: z.object({
      ...FILE_FIELD,
      comment_id: z.number().describe('Comment ID to delete.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'compare_documents',
    surface: 'revisionable',
    description:
      'Compare two documents and produce a tracked-changes output document. Provide original_file_path + revised_file_path for standalone comparison, or file_path to compare session edits against the original. DOCX and ODF (.odt) support both modes. DOCX output always uses the revised archive as its package base and publishes tagged revisions; engine, strategy, reconstruction, premerge, and refinement selectors are not exposed. Accept All must reproduce revised text and formatting. Reject All must restore original text and structure. Located original formatting differences are reported in warnings and unrepresented_changes (scope formatting, projection reject), one per affected paragraph regardless of count. DOCX stats count insertions/deletions as contiguous ranges, expose tagged-token-v1 totals as insertedAtoms/deletedAtoms with atomMetricVersion, report formatChanges separately from modifiedParagraphs, and report detected moves as moves/movedParagraphs with moveFromRanges/moveToRanges (moved content is not also counted as insertions or deletions, so a pure move reports moves > 0 with zero insertions/deletions), and count formatting-change records written into style definitions as styleDefinitionChanges (numberingLevelChanges is always 0: a list-definition change is listed in unrepresented_changes), so a redline whose only difference is a style\'s paragraph or run formatting reports styleDefinitionChanges > 0 with every story count, formatChanges included, at zero. When a DOCX input difference is preserved in the output without tracked-change markup (for example a removed section\'s header or footer, or an unsupported header/footer topology), the response includes `unrepresented_changes` (objects with scope, kind, sectionIndex, for header/footer scopes role, and for the contentControl scope a contentControl identity: a changed `w:sdtPr`/`w:sdtEndPr` is published as the revised properties without markup, because CT_SdtPr admits no revision elements; for the settings scope a setting object {name, partPath, projection?}: when the documents differ in `w:evenAndOddHeaders`, which the settings part cannot track, the output keeps it on as Word does and compares the even headers and footers under it, and the entry (kind added or removed, name `w:evenAndOddHeaders`) names the projection whose even pages differ from its source document, Reject All for a switch turned on and Accept All for one turned off) plus one `warnings` string per entry, and the message carries a WARNING. Both fields are absent when no reportable unrepresented change was detected; the detector covers section properties, selected header/footer stories, content-control properties, list definitions (scope `numbering`, with a numbering identity naming the definition, level and differing elements such as `w:lvlText`, or `w:pPr` for a level\'s indent), and style definitions (scope `style`, with a style identity naming the style and differing elements: a style defined in one document only, a changed `w:basedOn`, `w:next` or table-style property, or changed document defaults (type `documentDefaults`); a style\'s paragraph and run properties are tracked as `w:pPrChange`/`w:rPrChange` instead), the even/odd page header switch (scope `settings`), and footnote and endnote separators and continuation notices (scope `noteSeparator`, with a noteSeparator object {partPath, type}: the output carries the revised document\'s entry, which Reject All keeps), stored text that can be inserted, such as an AutoText entry (scope `buildingBlock`, with a buildingBlock object {partPath, name, gallery}), and a deleted or changed reply to a comment that stays (scope `comment`, with a comment object {partPath, id, author, text}: the output keeps the old reply, and so does Accept All, because Word would remove the whole thread with it; an entry with resolved names a comment that the revised document resolved, or opened again when false, which Word cannot track), so absence is not a guarantee about differences outside that scope. ODF compares at inline granularity (a modified paragraph is marked up in place — only the changed spans are struck or inserted).',
    input: z.object({
      original_file_path: z.string().optional().describe('Path to the original DOCX or .odt file.'),
      revised_file_path: z.string().optional().describe('Path to the revised DOCX or .odt file.'),
      ...FILE_FIELD_OPTIONAL,
      save_to_local_path: z.string().describe('Path to save the tracked-changes output (DOCX or .odt).'),
      author: z.string().optional().describe("Author name for track changes. Default: 'Comparison' (DOCX) or the configured AI author (ODF)."),
      ignore_formatting: z.boolean().optional().describe('Ignore formatting differences (DOCX only). Default: false.'),
      compare_moves: z.boolean().optional().describe('Detect moved content (DOCX only). Default: true.'),
      revision_grouping: z
        .enum(['readable-semantic', 'token-minimal'])
        .optional()
        .describe(
          "How DOCX revisions are grouped. 'readable-semantic' (default) shows each rewritten passage as one deletion followed by one insertion, absorbing short unchanged words, spaces and punctuation between changes; runs keep their own formatting, and moves, fields, bookmarks, comment ranges and note references are never absorbed. 'token-minimal' emits the smallest word-level deletion/insertion set, which alternates word by word in heavily rewritten paragraphs. Accept All and Reject All results are the same either way. DOCX only.",
        ),
      revision_date: z
        .string()
        .optional()
        .describe(
          "Timestamp (w:date) on the revisions this comparison creates. 'now' (default) uses the current time; 'none' omits w:date from every revision where ECMA-376 makes it optional; move-range start markers (w:moveFromRangeStart/w:moveToRangeStart), where the schema requires w:date, get the fixed placeholder 1970-01-01T00:00:00Z, which records nothing about when the comparison ran; an ISO 8601 date-time such as '2026-01-15T09:30:00Z' uses that time. Revisions already present in the inputs keep their own dates. DOCX only.",
        ),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'get_footnotes',
    surface: 'internal',
    description: 'Get all footnotes from the document with IDs, display numbers, text, and anchored paragraph IDs. Read-only.',
    input: z.object({
      ...FILE_FIELD,
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'add_footnote',
    surface: 'revisionable',
    emitsNonRevisionChanges: true,
    description:
      'Add a footnote anchored to a paragraph. Optionally position the reference after specific text using after_text. Note: [^N] markers in read_file output are display-only and not part of the editable text used by replace_text. Surface: revisionable + package-mutation — the footnote reference and note text are tracked (w:ins), while footnote-part creation and registration are recorded in the save report non-revision change manifest.',
    input: z.object({
      ...FILE_FIELD,
      target_paragraph_id: z.string().describe('Paragraph ID to anchor the footnote to.'),
      after_text: z.string().optional().describe('Text after which to insert the footnote reference. If omitted, appends at end of paragraph.'),
      text: z.string().describe('Footnote body text.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'update_footnote',
    surface: 'revisionable',
    description: 'Update the text content of an existing footnote. Surface: revisionable — note-text changes emit native OOXML tracked changes (w:ins/w:del) inside the footnote body.',
    input: z.object({
      ...FILE_FIELD,
      note_id: z.number().describe('Footnote ID to update.'),
      new_text: z.string().describe('New footnote body text.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'delete_footnote',
    surface: 'revisionable',
    description: 'Delete a footnote and its reference from the document. Surface: revisionable — the reference and note text are removed as native OOXML tracked deletions (w:del).',
    input: z.object({
      ...FILE_FIELD,
      note_id: z.number().describe('Footnote ID to delete.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'clear_formatting',
    surface: 'revisionable',
    description:
      'Clear specific run-level formatting (bold, italic, underline, highlight, color, font) from paragraphs. Surface: revisionable — clearing emits a native run-property-change revision (w:rPrChange).',
    input: z.object({
      ...FILE_FIELD,
      paragraph_ids: z.array(z.string()).optional().describe('Paragraph IDs to clear formatting from. If omitted, clears from all paragraphs.'),
      clear_highlight: z.boolean().optional().describe('Remove highlight formatting.'),
      clear_bold: z.boolean().optional().describe('Remove bold formatting.'),
      clear_italic: z.boolean().optional().describe('Remove italic formatting.'),
      clear_underline: z.boolean().optional().describe('Remove underline formatting.'),
      clear_color: z.boolean().optional().describe('Remove font color.'),
      clear_font: z.boolean().optional().describe('Remove font family and size.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'extract_revisions',
    surface: 'internal',
    description:
      'Extract tracked changes as structured JSON with before/after text per paragraph, revision details, and comments. Covers every story accept_changes / reject_changes resolve: the body, the headers and footers a section selects, footnotes, endnotes, comments and the glossary (before #1643 only the body). Each record names its part (e.g. "word/footer1.xml") and story (body, header, footer, footnote, endnote, comment, glossary); a side-story paragraph the session has not indexed has para_id null. Table rows inserted or deleted as a whole, and row property changes (w:trPr > w:ins / w:del / w:trPrChange), are reported as records with scope "row", keyed by the row\'s first paragraph (para_id null when the row has none), whose revisions are ROW_INSERTION / ROW_DELETION / FORMAT_CHANGE entries carrying the revision id, author and date. Other revisions outside a paragraph are reported too: cell insertions, deletions, merges and property changes (scope "cell", CELL_INSERTION / CELL_DELETION / FORMAT_CHANGE), table property and grid changes (scope "table"), body-level section property changes (scope "section"), insertion/deletion/move wrappers and run property changes that no paragraph owns, such as block-level math or a content control\'s end properties, including directly inside a text box (scope "block") and custom XML range revisions (scope "range"; a range that crosses structure is still listed after accept_changes, which leaves it in place). Style-definition and numbering-level property changes are included only with include_definition_changes, as scope "definition" records naming the style or level; otherwise definition_parts_not_checked and definition_changes_skipped report what was skipped. Supports pagination via offset and limit. Read-only - does not modify the document.',
    input: z.object({
      ...FILE_FIELD,
      offset: z.number().optional().describe('0-based offset for pagination. Default: 0.'),
      limit: z.number().optional().describe('Max entries per page (1-500). Default: 50.'),
      include_definition_changes: z
        .boolean()
        .optional()
        .describe('Also report property-change records in the style definitions (word/styles.xml) and numbering levels (word/numbering.xml), which accept/reject also resolve, after the story records. Default: false (definition edits are usually formatting noise; the skipped count is still reported).'),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
] as const satisfies readonly ToolCatalogEntry[];

function toJsonObjectSchema(schema: z.ZodTypeAny, name: string): Record<string, unknown> {
  const jsonSchema = z.toJSONSchema(schema);
  if (typeof jsonSchema !== 'object' || Array.isArray(jsonSchema) || jsonSchema === null) {
    throw new Error(`Expected JSON schema object for tool '${name}'.`);
  }
  return jsonSchema as Record<string, unknown>;
}

export const SAFE_DOCX_MCP_TOOLS = SAFE_DOCX_TOOL_CATALOG.map((tool: ToolCatalogEntry) => ({
  name: tool.name,
  description: tool.description,
  inputSchema: toJsonObjectSchema(tool.input, tool.name),
  annotations: tool.annotations,
  // #122: contract-surface classification, advertised alongside the tool so
  // clients can distinguish tracked (revisionable) writes from untracked
  // package mutations without reading SUPPORT.md.
  surface: tool.surface,
  emitsNonRevisionChanges: tool.emitsNonRevisionChanges ?? false,
}));

/**
 * Programmatic index of the contract surface each tool writes to (#122),
 * mirroring the ratified inventory in `packages/docx-core/SUPPORT.md`.
 * Consumed by the revisionable-surface property test and by the classification
 * coverage test.
 */
export const TOOL_SURFACE_INDEX: Record<string, { surface: ToolSurface; emitsNonRevisionChanges: boolean }> =
  Object.fromEntries(
    SAFE_DOCX_TOOL_CATALOG.map((tool: ToolCatalogEntry) => [
      tool.name,
      { surface: tool.surface, emitsNonRevisionChanges: tool.emitsNonRevisionChanges ?? false },
    ]),
  );

export type SafeDocxToolName = (typeof SAFE_DOCX_TOOL_CATALOG)[number]['name'];

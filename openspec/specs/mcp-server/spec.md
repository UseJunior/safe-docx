# mcp-server Specification

## Purpose
Define behavior guarantees for the Safe-Docx MCP server: stable paragraph identity, deterministic download contracts, robust session entry/control, and resilient text-matching fallbacks for document edits.
## Requirements
### Requirement: Persisted Intrinsic Node IDs

The MCP server SHALL use persisted intrinsic paragraph/node identifiers (`_bk_*`) as canonical anchor identity.

The identifier strategy SHALL NOT use absolute sequential indexes as anchor identity.

#### Scenario: Re-opening unchanged document yields same IDs
- **GIVEN** a document opened in two independent MCP sessions with no content changes
- **WHEN** `read_file` is called in both sessions
- **THEN** equivalent paragraphs receive the same `_bk_*` identifiers

#### Scenario: Inserting new paragraph does not renumber unrelated IDs
- **GIVEN** an existing session with stable `_bk_*` IDs
- **WHEN** a new paragraph is inserted
- **THEN** existing untouched paragraphs retain their prior `_bk_*` IDs
- **AND** only new/edited paragraphs receive newly minted intrinsic IDs as needed

#### Scenario: Two identical signature-block paragraphs remain uniquely addressable
- **GIVEN** a document containing duplicate text blocks such as:
- **AND** `Supplier / By: / Name: / Title:` and `Customer / By: / Name: / Title:`
- **WHEN** IDs are assigned and `read_file` is called
- **THEN** each paragraph instance has a distinct `_bk_*` identifier
- **AND** those identifiers remain stable for subsequent edits and downloads

#### Scenario: Missing intrinsic IDs are backfilled once
- **GIVEN** a document paragraph without a `_bk_*` identifier
- **WHEN** the document is opened
- **THEN** the server mints and persists a new `_bk_*` identifier for that paragraph
- **AND** future reads use that same identifier

### Requirement: Dual-Variant Download by Default

The `save` tool SHALL return both `clean` and `redline` outputs by default when no variant override is provided.

#### Scenario: Default download returns both variants
- **GIVEN** a session with applied edits
- **WHEN** `save` is called without variant override
- **THEN** the response includes both `clean` and `redline` artifacts

#### Scenario: Explicit variant override returns subset
- **GIVEN** a session with applied edits
- **WHEN** `save` is called with an explicit variant override for only `clean`
- **THEN** only the clean artifact is returned
- **AND** no redline artifact is generated for that request

### Requirement: Session-Based Re-Download Without Re-Editing

The MCP server SHALL allow users to re-download previously generated artifacts by `session_id` without replaying edit operations.

#### Scenario: Repeat download reuses cached artifacts
- **GIVEN** a session and edit revision with previously generated `clean` and `redline` outputs
- **WHEN** `save` is called again for the same session and revision
- **THEN** the server returns cached artifacts
- **AND** the response indicates a cache hit
- **AND** no edit replay is performed

#### Scenario: New edit invalidates previous revision cache
- **GIVEN** cached artifacts for edit revision N
- **WHEN** a new edit creates revision N+1
- **THEN** subsequent downloads for the current state use revision N+1 artifacts
- **AND** stale revision N artifacts are not returned as current outputs

### Requirement: Download Operations Preserve Anchor Stability

Artifact generation for `save` SHALL NOT mutate the active session's paragraph anchor mapping.

#### Scenario: Anchors unchanged after dual download
- **GIVEN** a session with known paragraph IDs
- **WHEN** `save` is called with default dual-variant behavior
- **THEN** a subsequent `read_file` call returns the same paragraph IDs for unchanged paragraphs

#### Scenario: Generating clean artifact does not invalidate redline anchors
- **GIVEN** a session with applied edits
- **WHEN** a clean artifact is generated
- **THEN** paragraph anchor mappings remain valid for redline generation in the same session

### Requirement: Explicit Download Contract Metadata

The MCP server SHALL expose download defaults and re-download behavior in tool metadata and responses.

#### Scenario: Open response advertises download defaults
- **GIVEN** a successful `open_document` call
- **WHEN** tool metadata is returned
- **THEN** metadata states that default `save` behavior returns both `clean` and `redline`
- **AND** metadata describes override support

#### Scenario: Download response reports variant and cache details
- **GIVEN** any `save` invocation
- **WHEN** the response is returned
- **THEN** it includes returned variant list
- **AND** includes cache hit/miss status
- **AND** includes an edit revision marker

### Requirement: Tool Session Entry for Safe-Docx MCP
The Safe-Docx MCP server SHALL support file-first entry for document tools while preserving explicit session semantics.

#### Scenario: document tools accept file-first entry without pre-open
- **WHEN** any document tool (`read_file`, `grep`, `replace_text`, `insert_paragraph`, `save`, `get_session_status`) is called with `file_path` and without `session_id`
- **THEN** the server SHALL resolve a session for that file (reusing an active one or creating a new one)
- **AND** return `resolved_session_id` and `resolved_file_path` in response metadata

### Requirement: WML Strict Documents Are Refused With a Typed Tool Error
Document tools SHALL surface docx-core's conformance-class refusal as a structured tool error with code `UNSUPPORTED_CONFORMANCE_CLASS`, the document-level message naming "WML Strict", and the re-save hint. Tools SHALL NOT report a generic read failure, return empty content, or leak a stack trace for such a file, and the CLI SHALL print the same structured error without a stack.

#### Scenario: [SDX-CONF-04] Document tools refuse a WML Strict file with UNSUPPORTED_CONFORMANCE_CLASS
- **GIVEN** a `.docx` whose `word/document.xml` root element is in the Strict WordprocessingML namespace
- **WHEN** `read_file`, `open_document`, `grep`, or two-file `compare_documents` is called on it
- **THEN** the response SHALL be `success: false` with `error.code` `UNSUPPORTED_CONFORMANCE_CLASS`
- **AND** `error.message` SHALL name "WML Strict" and `error.hint` SHALL say how to re-save as Transitional
- **AND** multi-file `grep` SHALL report the refusal per file with `error_code`
- **AND** no session SHALL remain open for the refused file

### Requirement: CLI Mutating Subcommands Never Report Success For A Discarded Edit
The `safe-docx` CLI SHALL NOT report success for an edit that is discarded when its one-shot process exits. Every tool subcommand whose catalog entry is not read-only, other than those that write their own output or end the session (`save`, `export`, `convert-to-odt`, `close-file`), SHALL accept `-o, --output <path>` and save the edited document there, with an optional `--save-format <clean|tracked|both>` passed to the save. When such a subcommand, or `safe-docx edit`, finishes with unsaved in-memory edits and no output path, it SHALL exit non-zero and print `success: false` with error code `UNSAVED_EDITS_DISCARDED` and a hint naming the output-path option. It SHALL NOT print `success: true` alongside a warning. Google Docs sessions, whose edits are applied remotely, are exempt.

#### Scenario: [SDX-CLI-01] A mutating subcommand without an output path is refused and the file is unchanged
- **GIVEN** a `.docx` on disk
- **WHEN** `safe-docx replace-text` (or another mutating subcommand, or `safe-docx edit`) applies an edit to it without `-o/--output`
- **THEN** the process SHALL exit non-zero
- **AND** stderr SHALL carry `success: false` with `error.code` `UNSAVED_EDITS_DISCARDED` and a hint naming `--output <path>`
- **AND** no `success: true` SHALL be printed, including when a requested save fails
- **AND** the input file SHALL be byte-for-byte unchanged

#### Scenario: [SDX-CLI-02] A mutating subcommand with an output path saves the edit
- **GIVEN** a `.docx` on disk
- **WHEN** `safe-docx replace-text` applies an edit with `--output <path>`
- **THEN** the command SHALL succeed and the file at `<path>` SHALL contain the edit
- **AND** with `--save-format tracked`, a selective `accept-ai-edits` SHALL persist its accepted revision while keeping the others
- **AND** the input file SHALL be unchanged

#### Scenario: [SDX-CLI-03] Read-only subcommands are unaffected
- **WHEN** a read-only subcommand (`read-file`, `grep`, `get-*`, `extract-revisions`, `has-tracked-changes`) runs without an output path
- **THEN** it SHALL succeed and print its result as before

#### Scenario: [SDX-CLI-04] Help states the output-path requirement
- **WHEN** top-level help or a mutating subcommand's `--help` is shown
- **THEN** it SHALL document `-o, --output <path>` and the `UNSAVED_EDITS_DISCARDED` refusal

### Requirement: Matching Fallback Parity
The Safe-Docx MCP matching behavior SHALL retain Python-compatible fallback semantics for robust in-paragraph targeting.

#### Scenario: quote-normalized fallback matches smart quotes and ASCII quotes
- **GIVEN** paragraph text containing smart quotes
- **WHEN** `smart_edit` is called with equivalent ASCII-quote `old_string`
- **THEN** the server SHALL resolve a unique fallback match and apply the edit

#### Scenario: flexible-whitespace fallback ignores spacing variance
- **GIVEN** paragraph text containing repeated/mixed whitespace
- **WHEN** `smart_edit` is called with normalized spacing in `old_string`
- **THEN** the server SHALL resolve a unique fallback match and apply the edit

#### Scenario: quote-optional fallback matches quoted and unquoted term references
- **GIVEN** paragraph text containing quoted term occurrences
- **WHEN** `smart_edit` is called with unquoted equivalent `old_string`
- **THEN** the server SHALL resolve a unique fallback match and apply the edit

#### Scenario: quote-normalization scenarios are test-mapped in Allure coverage
- **WHEN** safe-docx Allure tests and spec-coverage validation run in CI
- **THEN** each quote-normalization fallback scenario SHALL be mapped to OpenSpec scenario IDs
- **AND** the validation step SHALL fail when mappings are missing

### Requirement: Explicit Session Control
The Safe-Docx MCP server SHALL provide explicit tools to clear session state without waiting for TTL expiry.

#### Scenario: close file by path
- **WHEN** `close_file` is called with `file_path`
- **THEN** the server SHALL remove the session for that file
- **AND** the response SHALL report the cleared path

#### Scenario: close all files requires explicit confirmation
- **WHEN** `close_file` is called with `clear_all=true`
- **THEN** the server SHALL require explicit confirmation input
- **AND** reject the call if confirmation is missing

### Requirement: Deprecated Explicit Open Step
The Safe-Docx MCP server SHALL deprecate `open_document` as the primary entrypoint in favor of file-first tool calls.

#### Scenario: open_document remains callable with deprecation warning
- **WHEN** `open_document` is called
- **THEN** the server SHALL continue returning a valid `session_id`
- **AND** SHALL include deprecation guidance directing callers to file-first usage

### Requirement: Tool Feature Parity
The TypeScript Safe-Docx MCP server SHALL match the Python editing pipeline’s formatting fidelity for core editing operations, not merely structural validity.

#### Scenario: read_file returns TOON schema with structure columns
- **WHEN** `read_file` is called for a session
- **THEN** the server SHALL return TOON output using the schema:
  - `#SCHEMA id | list_label | header | style | text`
- **AND** each row SHALL include:
  - `id` as `_bk_*`
  - `list_label` derived programmatically (empty for non-list paragraphs)
  - `header` derived programmatically for run-in headers (empty otherwise)
  - `style` as a stable, fingerprint-derived style ID (e.g., `body_1`, `section`)
  - `text` as the paragraph’s LLM-visible text (with header stripped when header column is populated)

#### Scenario: smart_edit preserves mixed-run formatting
- **GIVEN** a paragraph whose visible text spans multiple runs with different formatting (e.g., underline on one run, plain on the next)
- **WHEN** `smart_edit` replaces a substring spanning those runs
- **THEN** the output paragraph SHALL preserve the original mixed formatting structure as closely as possible
- **AND** SHALL NOT flatten the entire replacement span to a single run’s formatting template

#### Scenario: smart_insert preserves header/definition semantics
- **WHEN** `smart_insert` inserts content that includes explicit definitions and/or a run-in header
- **THEN** the inserted paragraph(s) SHALL preserve formatting conventions via role models
- **AND** run-in headers SHALL populate the `header` column rather than being duplicated inline

### Requirement: DocumentView IR and JSON Mode
The TypeScript Safe-Docx MCP server SHALL build and cache a DocumentView IR per session and support a machine-readable JSON output mode for parity testing and downstream tooling.

#### Scenario: read_file JSON mode returns node metadata
- **WHEN** `read_file` is called with `format="json"`
- **THEN** the server SHALL return a JSON payload containing nodes with:
  - `id`, `list_label`, `header`, `style`, `text`
  - `style_fingerprint` (raw stable fingerprint)
  - `header_formatting` (bold/italic/underline metadata when applicable)
  - numbering metadata (e.g., `numId`, `ilvl`) when applicable

### Requirement: Style Fingerprinting and Stable Style IDs
The server SHALL compute a deterministic, stable style fingerprint for each paragraph and map fingerprints to stable style IDs suitable for LLM consumption.

#### Scenario: fingerprint ignores volatile attributes
- **GIVEN** two documents that differ only by volatile OOXML attributes (e.g., `w:rsid*`, revision IDs/dates)
- **WHEN** the server computes style fingerprints for corresponding paragraphs
- **THEN** the fingerprints SHALL be equal
- **AND** the derived `style` IDs in TOON output SHALL be equal

#### Scenario: stable style IDs within a session
- **WHEN** `read_file` is called multiple times within a session
- **THEN** the same paragraph SHALL retain the same `style` value unless its paragraph/run properties meaningfully change

### Requirement: Header Column Detection and De-Duplication
The server SHALL detect run-in headers programmatically and represent them in the dedicated `header` column, without duplicating the header text in the `text` column.

#### Scenario: formatting-based header detection
- **GIVEN** a paragraph beginning with a short bold/underlined span ending in punctuation (e.g., `“Security Incidents:”`)
- **WHEN** the document is ingested to DocumentView
- **THEN** the server SHALL extract `Security Incidents` into the `header` column
- **AND** SHALL strip the header span from the `text` column
- **AND** SHALL record `header_formatting` metadata for edit rendering

### Requirement: Semantic Tags and Role Model Rendering
The server SHALL support semantic tags in inserted/replacement text and render them into concrete OOXML formatting using role models discovered in the document.

#### Scenario: header semantics accepted via tags for backward compatibility
- **WHEN** an edit includes `<RunInHeader>Header</RunInHeader>` or `<header>Header</header>`
- **THEN** the server SHALL render the header into the `header` column representation
- **AND** apply stored header formatting metadata when writing OOXML runs

### Requirement: Font Tag Support in Replacement Strings
The server SHALL support `<font>` tags in `replace_text` and `insert_paragraph` `new_string` parameters to control font color, size, and face on sub-runs. The `size` attribute uses points (e.g., `<font size="14">` = 14pt). The `color` attribute is a hex string (e.g., `"FF0000"`). The `face` attribute is a font family name.

Nonempty `size` attributes SHALL be finite positive numbers whose half-point conversion remains finite. Invalid sizes SHALL be rejected before document mutation. Positive fractional sizes SHALL be preserved without rounding. Nested font tags with omitted or empty sizes SHALL inherit the enclosing size; closing a nested tag SHALL restore the enclosing font properties.

#### Scenario: font tag applies color, size, and face to OOXML runs
- **WHEN** an edit includes `<font color="FF0000" size="14" face="Arial">text</font>`
- **THEN** the server SHALL produce OOXML runs with `<w:color w:val="FF0000"/>`, `<w:sz w:val="28"/>`, and `<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>`
- **AND** the saved `.docx` SHALL NOT contain the literal `<font>` tag text

#### Scenario: invalid font sizes leave replacement and insertion sessions unchanged
- **WHEN** `replace_text` or `insert_paragraph` receives a font size that is NaN, infinite, zero, negative, or overflows during half-point conversion
- **THEN** the server SHALL return a tag parse error
- **AND** the document content and edit counters SHALL remain unchanged, including when invalid markup occurs after valid text or in a later inserted paragraph

#### Scenario: fractional font sizes preserve nested inheritance
- **WHEN** replacement or insertion text contains an outer fractional font size, a nested size override, and a nested font tag without a size
- **THEN** the server SHALL preserve the fractional size, inherit omitted sizes, and restore the outer size after the override

### Requirement: Font Tag Emission in read_file Output
The server SHALL emit `<font>` tags in `read_file` output (with `show_formatting=true`) when font properties vary within a paragraph, using paragraph-local baselines.

#### Scenario: paragraph-local font baseline suppression
- **GIVEN** a paragraph where all runs share the same color, font size, and font name
- **WHEN** `read_file` is called with `show_formatting=true`
- **THEN** no `<font>` tags SHALL be emitted for that paragraph

#### Scenario: mixed-font paragraph emits font tags for deviations
- **GIVEN** a paragraph where one run has a different color from the modal baseline
- **WHEN** `read_file` is called with `show_formatting=true`
- **THEN** only the deviating run SHALL be wrapped in `<font color="...">` tags

### Requirement: Formatting Surgeon (Deterministic)
The server SHALL use a deterministic formatting surgeon for edits that require run splitting, multi-run replacements, and field-aware visible-text mapping.

#### Scenario: field-aware visible text does not destroy fields
- **GIVEN** a paragraph containing Word fields (e.g., `MERGEFIELD`, `REF`, etc.)
- **WHEN** a `smart_edit` targets visible text adjacent to fields
- **THEN** the server SHALL preserve field structure (`w:fldChar`, `w:instrText`, etc.)
- **AND** SHALL refuse edits that would require unsafe field rewrites

### Requirement: Hook Pipeline (Normalization + Invariants)
The server SHALL run a hook pipeline around tool execution to normalize inputs and enforce invariants comparable to the Python editing pipeline.

#### Scenario: pagination rules deterministic for zero offset
- **WHEN** `read_file` is called with `offset=0`
- **THEN** the server SHALL treat `offset=0` as start-of-document
- **AND** SHALL return the same window as `offset` omitted (subject to `limit`)

#### Scenario: post-edit invariants prevent empty paragraph stubs
- **WHEN** an edit operation splits runs or inserts/removes paragraph-level nodes
- **THEN** the server SHALL remove empty runs/paragraph stubs introduced by the operation
- **AND** the resulting document SHALL open cleanly in Microsoft Word

### Requirement: Accept Tracked Changes Tool

The Safe-Docx MCP server SHALL provide an `accept_changes` tool that accepts
every tracked change the acceptance engine can resolve across the document body
and supported revisionable side stories (`footnotes.xml`, `endnotes.xml`,
`comments.xml`, `glossary/document.xml`); headers and footers remain deferred.
Row-level markers (`w:trPr > w:ins|w:del`) SHALL resolve semantically: accepting
an inserted row keeps it, and accepting a deleted row removes it. Records the
engine cannot resolve SHALL remain preserved and reported rather than stripped.

#### Scenario: accept_changes produces clean document body with no revision markup
- **GIVEN** a document whose tracked changes (insertions, deletions, formatting changes, moves) are all of resolvable kinds
- **WHEN** `accept_changes` is called
- **THEN** the server SHALL return a document with those tracked changes accepted and no revision markup remaining
- **AND** the response SHALL include acceptance stats (insertions accepted, deletions accepted, moves resolved, property changes resolved)
- **AND** `unresolvedRowRevisions` SHALL be `0`
- **AND** tracked changes in headers and footers SHALL remain unmodified

#### Scenario: accepted document opens cleanly in Microsoft Word
- **GIVEN** a document whose tracked changes are all of resolvable kinds, processed by `accept_changes`
- **WHEN** the resulting document is opened in Microsoft Word
- **THEN** the document SHALL open without errors or repair prompts
- **AND** no tracked changes SHALL appear in the review pane

#### Scenario: original document is not mutated
- **GIVEN** a source document with tracked changes
- **WHEN** `accept_changes` is called
- **THEN** the original source document SHALL remain unchanged
- **AND** the accepted output SHALL be written to a separate file or session working copy

#### Scenario: [SDX-ROWREV-MCP-01] accept_changes resolves a deleted table row
- **GIVEN** a document whose table row carries a `w:trPr > w:del` marker and deleted cell content
- **WHEN** `accept_changes` is called
- **THEN** the row SHALL be absent from the saved document
- **AND** the response SHALL report `unresolvedRowRevisions` as `0`
- **AND** `deletionsAccepted` SHALL count the row marker once and SHALL NOT separately count removed inner records

#### Scenario: [SDX-ROWREV-MCP-02] accepted output has no row marker and remains structurally valid
- **GIVEN** a document processed by `accept_changes` whose input carried row-level markers
- **WHEN** the output is inspected
- **THEN** no `w:trPr > w:ins|w:del` marker SHALL remain
- **AND** every remaining table cell SHALL end in a direct `w:p`
- **AND** the output SHALL remain well-formed

### Requirement: Automatic Document Normalization
The Safe-Docx MCP server SHALL automatically normalize documents on open by running merge_runs and simplify_redlines preprocessing, improving text matching accuracy and read_file context efficiency.

#### Scenario: document is normalized on open by default
- **WHEN** a document is opened via `open_document` or file-first entry without `skip_normalization`
- **THEN** the server SHALL run merge_runs and simplify_redlines on the working copy
- **AND** SHALL report normalization stats (`runs_merged`, `redlines_simplified`) in session metadata

#### Scenario: skip_normalization bypasses preprocessing
- **WHEN** a document is opened with `skip_normalization=true`
- **THEN** the server SHALL NOT run merge_runs or simplify_redlines
- **AND** session metadata SHALL report `normalization_skipped=true`

#### Scenario: normalization stats in session metadata
- **GIVEN** a document that has been normalized on open
- **WHEN** `get_session_status` is called
- **THEN** the response SHALL include `runs_merged`, `redlines_simplified`, and `normalization_skipped` fields

#### Scenario: _bk_* IDs stable across normalization
- **GIVEN** a document opened with normalization enabled
- **AND** the same document opened with normalization disabled
- **WHEN** `read_file` is called in both sessions
- **THEN** unchanged paragraphs SHALL receive the same `_bk_*` identifiers regardless of normalization

### Requirement: Revision Extraction Returns Structured Per-Paragraph Diffs

The `extract_revisions` tool SHALL walk tracked-change markup in a session document and return a JSON array of per-paragraph revision records, each containing before text, after text, individual revision details, and associated comments. Paragraph matching uses `_bk_*` bookmark IDs as primary keys across accepted/rejected clones, not positional traversal. Table-row revisions carried by `w:tr/w:trPr` (`w:ins`, `w:del`, `w:trPrChange`) SHALL be reported as records with `scope: "row"`, keyed by the row's first paragraph, in document order with the paragraph records.

#### Scenario: [SDX-ER-003] row-level revisions are reported with their identity
- **GIVEN** a session containing a table whose rows carry `w:trPr > w:del`, `w:trPr > w:ins`, or `w:trPr > w:trPrChange`
- **WHEN** `extract_revisions` is called
- **THEN** each such row yields one entry with `scope: "row"` and a `para_id` of the row's first paragraph
- **AND** a deleted row yields a `ROW_DELETION` revision, an inserted row a `ROW_INSERTION` revision, and a row property change a `FORMAT_CHANGE` revision
- **AND** each such revision carries the marker's `id`, `author`, and `date`
- **AND** `before_text` / `after_text` are the row's cell texts (tab-joined), empty on the side where the row does not exist
- **AND** `total_changes` counts the row entries

#### Scenario: [SDX-ER-001] extracting revisions from a document with insertions and deletions
- **GIVEN** a session containing a document with `w:ins` and `w:del` tracked changes
- **WHEN** `extract_revisions` is called with that session
- **THEN** the response contains a `changes` array with one entry per changed paragraph
- **AND** each entry has `para_id`, `before_text`, `after_text`, and `revisions[]`
- **AND** `before_text` reflects the document state with all changes rejected (deleted text restored via `w:delText` → `w:t` conversion)
- **AND** `after_text` reflects the document state with all changes accepted
- **AND** each revision has `type` (one of `INSERTION`, `DELETION`, `MOVE_FROM`, `MOVE_TO`, `FORMAT_CHANGE`), `text`, and `author`

#### Scenario: [SDX-ER-002] extracting revisions from a document with no tracked changes
- **GIVEN** a session containing a clean document with no tracked changes
- **WHEN** `extract_revisions` is called
- **THEN** the response has `total_changes: 0` and an empty `changes` array

#### Scenario: extracting revisions includes associated comments
- **GIVEN** a session containing a document with tracked changes and comments anchored to changed paragraphs
- **WHEN** `extract_revisions` is called
- **THEN** each changed paragraph entry includes a `comments[]` array
- **AND** each comment has `author`, `text`, and `date` (ISO 8601 string or null)
- **AND** threaded replies are nested under their parent comment

#### Scenario: property-only changes are included in extraction
- **GIVEN** a session containing a document with `w:rPrChange` or `w:pPrChange` elements
- **WHEN** `extract_revisions` is called
- **THEN** paragraphs with only formatting changes appear in the `changes` array
- **AND** the revision `type` is `FORMAT_CHANGE`

#### Scenario: inserted-only paragraph has empty before text
- **GIVEN** a session containing a document where a paragraph was entirely inserted (tracked)
- **WHEN** `extract_revisions` is called
- **THEN** the entry for that paragraph has `before_text: ""` and a non-empty `after_text`

#### Scenario: deleted-only paragraph has empty after text
- **GIVEN** a session containing a document where a paragraph was entirely deleted (tracked)
- **WHEN** `extract_revisions` is called
- **THEN** the entry for that paragraph has a non-empty `before_text` and `after_text: ""`

#### Scenario: changed paragraphs inside table cells are extracted
- **GIVEN** a session containing a document with tracked changes inside `w:tc` table cells
- **WHEN** `extract_revisions` is called
- **THEN** the changes array includes entries for those table-cell paragraphs

#### Scenario: structurally-empty inserted paragraphs are filtered out
- **GIVEN** a session containing a document with an empty paragraph bearing only a paragraph-level insertion marker (`w:pPr/w:rPr/w:ins`) and no text content
- **WHEN** `extract_revisions` is called
- **THEN** that paragraph is NOT included in the `changes` array
- **AND** `total_changes` does not count it

#### Scenario: real DOCX redline with tracked changes extracts correctly
- **GIVEN** a session opened from a real DOCX file containing tracked changes (insertions and deletions across multiple paragraphs)
- **WHEN** `extract_revisions` is called
- **THEN** `total_changes` is greater than zero
- **AND** each change has a non-empty `para_id`, at least one revision entry, and at least one of `before_text` or `after_text` non-empty
- **AND** revision types are all valid (`INSERTION`, `DELETION`, `MOVE_FROM`, `MOVE_TO`, `FORMAT_CHANGE`, `ROW_INSERTION`, or `ROW_DELETION`)

### Requirement: Revision Extraction Supports Pagination

The `extract_revisions` tool SHALL support 0-based `offset` and `limit` parameters for paginating large revision sets. Results are ordered by document position for deterministic pagination.

#### Scenario: paginating through revisions with offset and limit
- **GIVEN** a session containing a document with more than 10 changed paragraphs
- **WHEN** `extract_revisions` is called with `limit: 5` and no offset
- **THEN** the response contains at most 5 entries in `changes`
- **AND** `total_changes` reflects the full count
- **AND** `has_more` is `true`

#### Scenario: retrieving subsequent pages with offset
- **GIVEN** a first call returned `has_more: true` with 5 results
- **WHEN** `extract_revisions` is called with `offset: 5, limit: 5`
- **THEN** the response contains the next page of results
- **AND** entries do not overlap with the first page

#### Scenario: offset beyond total returns empty page
- **GIVEN** a document with 3 changed paragraphs
- **WHEN** `extract_revisions` is called with `offset: 10`
- **THEN** the response has an empty `changes` array and `has_more: false`

#### Scenario: invalid limit is rejected
- **GIVEN** `extract_revisions` is called with `limit: 0` or `limit: 501`
- **WHEN** the tool validates the input
- **THEN** the response is an `INVALID_LIMIT` error with hint about valid range (1–500)

#### Scenario: invalid offset is rejected
- **GIVEN** `extract_revisions` is called with `offset: -1`
- **WHEN** the tool validates the input
- **THEN** the response is an `INVALID_OFFSET` error

### Requirement: Revision Extraction Is Read-Only and Cached

The `extract_revisions` tool SHALL NOT mutate the session document. The cloned accept/reject operations used to derive before/after text operate on ephemeral copies. Extraction results SHALL be cached per session by `edit_revision` to avoid recomputation during pagination.

#### Scenario: session document is unchanged after extraction
- **GIVEN** a session with tracked changes and a known `edit_revision`
- **WHEN** `extract_revisions` is called
- **THEN** the session's `edit_revision` is unchanged
- **AND** a subsequent `read_file` returns the same content as before extraction

#### Scenario: repeated extraction at same revision uses cache
- **GIVEN** an extraction was already computed for the current `edit_revision`
- **WHEN** `extract_revisions` is called again (e.g. for page 2)
- **THEN** the response is served from cache without recomputing
- **AND** `total_changes` is consistent with the first call

#### Scenario: new edit invalidates extraction cache
- **GIVEN** an extraction was cached for `edit_revision` N
- **WHEN** an edit creates `edit_revision` N+1
- **THEN** the next `extract_revisions` call recomputes from the updated document

### Requirement: Revision Extraction Requires Session Context

The `extract_revisions` tool SHALL require a session (via `session_id` or `file_path`) to provide the document with tracked changes.

#### Scenario: missing session context returns error
- **GIVEN** no `session_id` or `file_path` is provided
- **WHEN** `extract_revisions` is called
- **THEN** the response is `MISSING_SESSION_CONTEXT` error

#### Scenario: two-file comparison then extraction workflow
- **GIVEN** a redline DOCX produced by `compare_documents` and saved to disk
- **WHEN** `extract_revisions` is called with `file_path` pointing to the redline
- **THEN** the revisions are extracted from the redline document
- **AND** the response contains the structured diff

### Requirement: Formatting-Preserving Replacement with Run Normalization
The Safe-Docx MCP server SHALL support formatting-preserving text replacement via `smart_edit`, with an optional `normalize_first` flag to merge fragmented runs before searching.

#### Scenario: replace_text performs formatting-preserving replacement
- **GIVEN** a document paragraph targeted by stable `_bk_*` identity
- **WHEN** `smart_edit` is called with a unique `old_string` and `new_string`
- **THEN** the server SHALL apply the replacement deterministically
- **AND** SHALL preserve surrounding run formatting as closely as possible

#### Scenario: replace_text can normalize fragmented runs before search
- **GIVEN** matching text is fragmented across adjacent format-identical runs
- **WHEN** `smart_edit` is called with `normalize_first` enabled
- **THEN** the server SHALL normalize mergeable runs before search
- **AND** SHALL apply replacement only after post-normalization uniqueness is confirmed

### Requirement: Comment and Reply Authoring
The Safe-Docx MCP server SHALL provide an `add_comment` helper tool that supports root comments and threaded replies with deterministic OOXML wiring.

#### Scenario: add root comment to target range
- **GIVEN** a document and a caller-provided comment body and author metadata
- **WHEN** `add_comment` is called for a target paragraph/range
- **THEN** the server SHALL create a comment entry and anchor markers in OOXML
- **AND** the saved document SHALL display the comment in Microsoft Word

#### Scenario: add threaded reply linked to parent comment
- **GIVEN** an existing parent comment ID
- **WHEN** `add_comment` is called with `parent_comment_id`
- **THEN** the server SHALL create a reply comment linked to that parent
- **AND** thread linkage metadata SHALL be persisted in the appropriate comment extension part

#### Scenario: comment parts are bootstrapped when missing
- **GIVEN** a DOCX file with no existing comment parts
- **WHEN** `add_comment` is called
- **THEN** the server SHALL create required comment XML parts from packaged templates
- **AND** SHALL add required relationship/content-type entries for those parts

### Requirement: Run Consolidation and Redline Simplification (Internal Primitives)
The Safe-Docx MCP server SHALL apply run consolidation and redline simplification as internal primitives during normalize-on-open, ensuring clean document state for downstream tools.

#### Scenario: merge_runs consolidates adjacent format-identical runs
- **WHEN** a document containing mergeable adjacent runs is opened
- **THEN** the server SHALL merge adjacent runs whose effective run properties are equivalent
- **AND** SHALL preserve visible text order and paragraph structure

#### Scenario: simplify_redlines merges adjacent same-author tracked wrappers
- **GIVEN** adjacent tracked-change wrappers (`w:ins` or `w:del`) from the same author
- **WHEN** a document is opened with normalization enabled
- **THEN** the server SHALL merge adjacent wrappers of the same change type and revision ID
- **AND** distinct revision IDs SHALL remain independently selectable and reserved when allocating new IDs
- **AND** SHALL NOT merge across different change types or non-whitespace separators

#### Scenario: simplify_redlines reports tracked-change author summary
- **WHEN** a document with tracked changes is opened
- **THEN** the server SHALL return normalization statistics including tracked-change consolidation counts
- **AND** SHALL provide normalization metadata in the open response

### Requirement: Document Validation and Auto-Repair (Internal Primitives)
The Safe-Docx MCP server SHALL apply document validation as an internal primitive during download, and auto-repair as an internal primitive during normalize-on-open.

#### Scenario: validate packed or unpacked DOCX inputs
- **WHEN** a document is downloaded via the `save` tool
- **THEN** the server SHALL validate the document before output
- **AND** SHALL return structured pass/fail diagnostics on validation failure

#### Scenario: redline validation runs when original baseline is provided
- **GIVEN** an edited document with a baseline (original file retained in session)
- **WHEN** the document is downloaded in clean format
- **THEN** the server SHALL run validation checks against the edited content
- **AND** SHALL produce a valid output file

#### Scenario: auto-repair fixes known safe issues
- **GIVEN** a document containing known safe issues (e.g., proofErr elements, fragmented runs)
- **WHEN** the document is opened with normalization enabled
- **THEN** the server SHALL repair supported issue classes during normalization
- **AND** the repaired content SHALL remain accessible through standard read operations

### Requirement: Deterministic Layout Formatting Tool
The Safe-Docx MCP server SHALL provide a deterministic `format_layout` tool to mutate document layout geometry without changing paragraph text content.

#### Scenario: format paragraph spacing by paragraph ID
- **GIVEN** an active Safe-Docx session with known `_bk_*` IDs
- **WHEN** `format_layout` is called with `paragraph_spacing` targeting one or more paragraph IDs
- **THEN** the server SHALL set OOXML paragraph spacing values on those paragraphs
- **AND** SHALL return the count of affected paragraphs

#### Scenario: format table row height and cell padding
- **GIVEN** an active session containing one or more tables
- **WHEN** `format_layout` is called with `row_height` and/or `cell_padding` selectors
- **THEN** the server SHALL set the requested table geometry values in OOXML
- **AND** SHALL return affected row/cell counts

#### Scenario: invalid layout values are rejected with structured error
- **WHEN** `format_layout` receives invalid enum values, negative geometry units, or malformed selectors
- **THEN** the server SHALL reject the request with a structured error response
- **AND** SHALL include remediation guidance in the error hint

### Requirement: Layout Mutations Preserve Document Identity
Layout formatting operations SHALL preserve paragraph identity and text structure.

#### Scenario: no spacer paragraphs are introduced
- **GIVEN** a document with N paragraphs before layout formatting
- **WHEN** `format_layout` is applied
- **THEN** the document SHALL still contain N paragraphs
- **AND** no empty spacer paragraph SHALL be inserted as a layout workaround

#### Scenario: paragraph IDs remain stable after layout formatting
- **GIVEN** a document with existing `_bk_*` identifiers
- **WHEN** `format_layout` mutates paragraph spacing or table geometry
- **THEN** existing paragraph IDs SHALL remain addressable and unchanged for untouched paragraphs

### Requirement: Runtime Dependency Boundary for Safe-Docx
Safe-Docx runtime distribution SHALL remain Node/TypeScript-only and SHALL NOT require Aspose/Python runtime dependencies for layout formatting.

#### Scenario: npx runtime remains Python-free
- **WHEN** a user installs and runs `npx @usejunior/safe-docx`
- **THEN** layout formatting functionality SHALL be available without Python or Aspose runtime installation

#### Scenario: format_layout does not invoke external process tooling at runtime
- **GIVEN** a running Safe-Docx MCP session
- **WHEN** `format_layout` is called
- **THEN** the operation SHALL complete without invoking external process execution APIs
- **AND** no Python/Aspose runtime process SHALL be required

### Requirement: Canonical Edit and Insert Naming Only
The Safe-Docx MCP surface SHALL expose canonical mutation tool names and SHALL NOT expose legacy smart aliases. (The former `merge_plans` plan-operation alias-rejection scenario is removed together with the `merge_plans` tool; alias rejection for batch steps is covered by the Batch Edit Tool requirement.)

#### Scenario: canonical names are advertised
- **WHEN** clients request the MCP tool catalog
- **THEN** canonical names `replace_text` and `insert_paragraph` are listed

#### Scenario: legacy aliases are unavailable
- **WHEN** clients inspect the MCP tool catalog
- **THEN** `smart_edit` and `smart_insert` are not listed

### Requirement: MCP Tool Catalog Uses File-First Entry Without open_document
The MCP-exposed tool surface SHALL rely on file-first session entry and SHALL NOT expose `open_document` as a callable MCP tool.

#### Scenario: MCP catalog omits open_document
- **WHEN** clients request the MCP tool catalog
- **THEN** `open_document` is not listed
- **AND** file-first document tools remain available for session auto-resolution

#### Scenario: open_document call is rejected as unsupported
- **WHEN** a client attempts to call `open_document` via MCP
- **THEN** the server returns an unknown/unsupported tool error
- **AND** error guidance directs callers to file-first tool calls (`read_file`, `grep`, `replace_text`, `insert_paragraph`, `save`, `get_session_status`)

### Requirement: Table Structure in read_file Output

The `read_file` tool SHALL render table structure in all output formats:

- **Toon format**: Emit `#TABLE`/`#END_TABLE` markers around table content with `th(r,c)`/`td(r,c)` styles. Budget-aware rendering SHALL use `formatToonDataLine()` directly and track table boundary state. `#TABLE`/`#END_TABLE` lines SHALL count toward token budget but NOT toward `paragraphsReturned`.
- **Simple format**: Emit `#TABLE`/`#END_TABLE` markers around table content. Cell text is rendered normally.
- **JSON format**: Include `table_context` field on nodes inside tables (automatic via serialization).

If budget truncation cuts mid-table, `#END_TABLE` SHALL be appended before returning. `#TABLE` and `#END_TABLE` markers SHALL always be balanced within a single response.

#### Scenario: [SDX-TABLE-09] Toon format includes table markers
- **WHEN** `read_file` is called on a document with tables in toon format
- **THEN** output contains `#TABLE _tbl_N | {rows} rows × {cols} cols` and `#END_TABLE`, with column headers in `th(0,N)` rows only

#### Scenario: [SDX-TABLE-10] Table markers do not inflate paragraph count
- **WHEN** a table with 2 rows is rendered
- **THEN** `paragraphs_returned` equals 2 (not 2 + marker lines)

#### Scenario: [SDX-TABLE-11] Simple format includes table markers
- **WHEN** `read_file` is called with `format=simple` on a document with tables
- **THEN** output contains `#TABLE` and `#END_TABLE` markers

#### Scenario: [SDX-TABLE-12] JSON format includes table_context
- **WHEN** `read_file` is called with `format=json` on a document with tables
- **THEN** each table cell node has a `table_context` object with `table_id`, `row_index`, `col_index`, etc.

### Requirement: Comment and Reply Retrieval
The Safe-Docx MCP server SHALL provide a `get_comments` read-only tool that returns all
comments from the document as a threaded tree structure.

#### Scenario: get_comments returns comment metadata and text
- **GIVEN** a document containing comments
- **WHEN** `get_comments` is called
- **THEN** each comment SHALL include `id`, `author`, `date` (string or null), `initials`,
  `text`, and `anchored_paragraph_id` (string or null)
- **AND** the response SHALL include `session_id`

#### Scenario: threaded replies are nested under parent comments
- **GIVEN** a document with reply threads on comments
- **WHEN** `get_comments` is called
- **THEN** replies SHALL appear in the parent comment's `replies` array
- **AND** each reply SHALL have the same fields as root comments

#### Scenario: document with no comments returns empty array
- **GIVEN** a document with no comments
- **WHEN** `get_comments` is called
- **THEN** the response SHALL contain an empty `comments` array
- **AND** SHALL NOT return an error

#### Scenario: get_comments supports session-or-file resolution
- **WHEN** `get_comments` is called with `file_path` and no `session_id`
- **THEN** the server SHALL resolve a session per standard resolution rules
- **AND** return `session_id` in the response

#### Scenario: missing session context returns error
- **WHEN** `get_comments` is called without `session_id` or `file_path`
- **THEN** the response SHALL be a `MISSING_SESSION_CONTEXT` error

#### Scenario: get_comments does not mutate session state
- **GIVEN** a session with edit revision N
- **WHEN** `get_comments` is called
- **THEN** the session edit revision SHALL remain N
- **AND** no edit count increment SHALL occur

### Requirement: Comment Range Metadata Exposure

The Safe-Docx MCP server `get_comments` tool SHALL expose the structural range metadata
resolved from `commentRangeStart`/`commentRangeEnd` markers as optional snake_case fields
on each comment: `end_paragraph_id` (string or null), `start_run_index`, `start_char_offset`,
`end_run_index`, and `end_char_offset` (numbers). Comments without range markers SHALL leave
these fields undefined so the existing response shape is unchanged for legacy documents.

#### Scenario: single-paragraph range comment exposes range metadata
- **GIVEN** a document with a comment whose range markers cover a span within one paragraph
- **WHEN** `get_comments` is called
- **THEN** the comment SHALL include `end_paragraph_id` equal to `anchored_paragraph_id`
- **AND** SHALL include numeric `start_run_index`, `start_char_offset`, `end_run_index`,
  and `end_char_offset` describing the covered span

#### Scenario: multi-paragraph range comment exposes start and end paragraph ids
- **GIVEN** a document with a comment whose range starts in one paragraph and ends in a later paragraph
- **WHEN** `get_comments` is called
- **THEN** the comment's `anchored_paragraph_id` SHALL identify the paragraph containing
  `commentRangeStart`
- **AND** `end_paragraph_id` SHALL identify the distinct paragraph containing `commentRangeEnd`

#### Scenario: comment without range markers leaves range fields undefined
- **GIVEN** a document with a comment that has a `commentReference` but no
  `commentRangeStart`/`commentRangeEnd` markers
- **WHEN** `get_comments` is called
- **THEN** `end_paragraph_id`, `start_run_index`, `start_char_offset`, `end_run_index`,
  and `end_char_offset` SHALL be absent from the serialized comment
- **AND** all previously specified fields SHALL be unchanged

#### Scenario: threaded replies pass range metadata through
- **GIVEN** a document with a reply nested under a range-anchored root comment
- **WHEN** `get_comments` is called
- **THEN** each entry in `replies` SHALL carry the same optional range fields as root
  comments, populated from the reply's own resolved range metadata when present

### Requirement: Inline footnote bodies in read_file

The `read_file` tool SHALL accept an opt-in `include_footnotes` boolean (default `false`).
When true and `format` is `json`, each returned paragraph node SHALL carry a `footnotes`
array of `{id, display_number, text}` objects for the footnotes anchored to that paragraph.
The payload SHALL be windowed to the returned paragraph slice and SHALL count toward the
existing read token budget. Bootstrap scaffolding (display number 0 or empty body) and
orphaned footnotes (no anchored paragraph) SHALL be excluded from inline output;
`get_footnotes` remains the authoritative whole-document enumeration. The flag SHALL have
no effect on simple content. TOON content SHALL be unchanged except for the trailing
`#FOOTNOTES` sidecar defined by "Single-Call Body and Footnotes Retrieval in read_file".

#### Scenario: include_footnotes attaches anchored footnote bodies to json paragraph nodes
- **GIVEN** a document whose paragraphs carry footnotes
- **WHEN** `read_file` is called with `format` `json` and `include_footnotes` true
- **THEN** each anchoring paragraph node SHALL include a `footnotes` array
- **AND** each entry SHALL carry `id`, `display_number`, and the footnote body `text`
- **AND** paragraphs without footnotes SHALL NOT carry a `footnotes` key

#### Scenario: include_footnotes defaults off and existing json output is unchanged
- **GIVEN** a document whose paragraphs carry footnotes
- **WHEN** `read_file` is called with `format` `json` and no `include_footnotes`
- **THEN** no returned node SHALL carry a `footnotes` key

#### Scenario: a paginated json walk returns each inline footnote exactly once
- **GIVEN** a document with footnotes anchored to different paragraphs
- **WHEN** the document is read as `json` with `include_footnotes` true across multiple
  `offset`/`limit` slices
- **THEN** each footnote SHALL appear only on the slice containing its anchor paragraph
- **AND** a full paginated walk SHALL surface each eligible footnote exactly once

#### Scenario: inline footnote payload counts toward the read token budget
- **GIVEN** a paragraph whose anchored footnote body alone exceeds the default read budget
- **WHEN** `read_file` is called with `format` `json`, `include_footnotes` true, and no
  explicit pagination
- **THEN** the footnote payload SHALL count toward the budget like any other node content
- **AND** the response SHALL truncate the slice and signal pagination exactly as today

#### Scenario: scaffolding and orphaned footnotes are excluded from inline output
- **GIVEN** a footnotes part containing a referenced footnote with an empty body and a
  footnote no paragraph references
- **WHEN** `read_file` is called with `format` `json` and `include_footnotes` true
- **THEN** neither footnote SHALL appear in any node's `footnotes` array
- **AND** `get_footnotes` SHALL still return both

#### Scenario: include_footnotes leaves simple output unchanged and adds only a toon sidecar
- **GIVEN** a document whose paragraphs carry at least one renderable footnote
- **WHEN** `read_file` is called with `include_footnotes` true and `format` `toon` or `simple`
- **THEN** the simple content SHALL be identical to the same read without the flag
- **AND** the toon content SHALL be the same read without the flag followed only by a trailing `#FOOTNOTES` block

#### Scenario: footnote markers stay single-rendered when bodies are inlined
- **GIVEN** a real-document paragraph containing inline footnote references
- **WHEN** `read_file` renders it as `json` with `include_footnotes` true
- **THEN** each `[^N]` marker derived from `footnote_refs` SHALL appear exactly once in
  `text` and exactly once in `clean_text`

#### Scenario: the NVCA fixture round-trips all anchored footnotes inline
- **GIVEN** the NVCA SPA regression fixture with over one hundred anchored footnotes
- **WHEN** the document is fully walked as `json` with `include_footnotes` true
- **THEN** the union of inline `footnotes` entries SHALL equal the eligible set reported by
  `get_footnotes`, each appearing exactly once

### Requirement: Optional Fingerprint Ordinal Disambiguation on read_file JSON

The `read_file` tool SHALL accept an optional `include_fingerprint_ordinal` boolean parameter
(default `false`). When `include_fingerprint_ordinal=true` AND `include_fingerprint=true` AND
`format="json"` for a DOCX session, the server SHALL emit three additional fields on each
paragraph node alongside `content_fingerprint`:

- `content_fingerprint_ordinal`: a 1-based integer giving the paragraph's position, in
  document order, among all paragraphs in the document that share its `content_fingerprint`.
- `content_fingerprint_count_in_document`: an integer giving the total number of paragraphs in
  the document that share that `content_fingerprint`.
- `portable_paragraph_ref`: the convenience composite string
  `"<content_fingerprint>#<content_fingerprint_ordinal>"`.

Ordinals and counts SHALL be computed over the **entire document** in document order, not over
the returned (paginated, `offset`/`limit`, or `node_ids`-filtered) slice. A paragraph in a
returned slice SHALL report the same ordinal and count it would report in a full read of the
document.

For a paragraph whose `content_fingerprint` is unique in the document, the ordinal SHALL be `1`
and the count SHALL be `1`.

The ordinal is a read-only disambiguator, NOT an edit anchor. Reordering duplicate paragraphs
MAY change ordinals. Edit tools SHALL NOT accept a `content_fingerprint`, an ordinal or a
`portable_paragraph_ref` as an anchor; they SHALL continue to accept the paragraph identifiers
they accepted before (a `_bk_*` ID or, for DOCX, another bookmark name whose `w:id`-paired range
covers exactly that one paragraph), and the paragraph `id` SHALL remain unchanged. The `content_fingerprint` algorithm SHALL remain
unchanged (NFKC normalization, Cf/invisible stripping, whitespace collapse + trim,
`sha256:nfkc:<16hex>`).

The flag SHALL have no effect unless `include_fingerprint=true` is also set: when
`include_fingerprint_ordinal=true` is passed without `include_fingerprint=true`, no ordinal
fields SHALL be emitted.

When `include_fingerprint_ordinal=true` is passed with `format="toon"` or `format="simple"`,
the flag SHALL have no effect (TOON and simple outputs are unchanged). When passed with a
Google Docs session (`google_doc_id`), the server SHALL silently ignore the flag.

#### Scenario: opt-in ordinal adds disambiguation fields on JSON output
- **GIVEN** a DOCX session
- **WHEN** `read_file` is called with `format="json"`, `include_fingerprint=true`, and `include_fingerprint_ordinal=true`
- **THEN** each paragraph object SHALL include integer `content_fingerprint_ordinal` and `content_fingerprint_count_in_document` fields
- **AND** a `portable_paragraph_ref` string of the form `<content_fingerprint>#<ordinal>`

#### Scenario: unique paragraph fingerprint reports ordinal 1 and count 1
- **GIVEN** a DOCX session whose paragraphs all have distinct normalized text
- **WHEN** `read_file` is called with `format="json"`, `include_fingerprint=true`, and `include_fingerprint_ordinal=true`
- **THEN** every paragraph SHALL report `content_fingerprint_ordinal` of `1`
- **AND** `content_fingerprint_count_in_document` of `1`

#### Scenario: duplicate normalized text receives deterministic document-order ordinals
- **GIVEN** a DOCX session with the same normalized paragraph text appearing three times
- **WHEN** `read_file` is called with `format="json"`, `include_fingerprint=true`, and `include_fingerprint_ordinal=true`
- **THEN** the three duplicate paragraphs SHALL receive `content_fingerprint_ordinal` values `1`, `2`, `3` in document order
- **AND** each SHALL report `content_fingerprint_count_in_document` of `3`

#### Scenario: whitespace-only variants share fingerprint and get distinct ordinals
- **GIVEN** a DOCX session with two paragraphs whose visible text differs only by collapsible whitespace
- **WHEN** `read_file` is called with `format="json"`, `include_fingerprint=true`, and `include_fingerprint_ordinal=true`
- **THEN** the two paragraphs SHALL share the same `content_fingerprint`
- **AND** SHALL receive distinct `content_fingerprint_ordinal` values `1` and `2`

#### Scenario: ordinal fields require include_fingerprint
- **GIVEN** a DOCX session
- **WHEN** `read_file` is called with `format="json"` and `include_fingerprint_ordinal=true` but without `include_fingerprint`
- **THEN** paragraph objects SHALL NOT contain `content_fingerprint_ordinal`, `content_fingerprint_count_in_document`, or `portable_paragraph_ref`

#### Scenario: portable_paragraph_ref composes fingerprint and ordinal
- **GIVEN** a DOCX session
- **WHEN** `read_file` is called with `format="json"`, `include_fingerprint=true`, and `include_fingerprint_ordinal=true`
- **THEN** each `portable_paragraph_ref` SHALL equal that node's `content_fingerprint` followed by `#` and its `content_fingerprint_ordinal`

#### Scenario: counts are document-wide across paginated windows
- **GIVEN** a DOCX session with a duplicated paragraph appearing three times across the document
- **WHEN** `read_file` is called with a `limit`/`node_ids` window that returns only some of the duplicates plus `include_fingerprint=true` and `include_fingerprint_ordinal=true`
- **THEN** the returned duplicate paragraphs SHALL report `content_fingerprint_count_in_document` of `3`
- **AND** their `content_fingerprint_ordinal` values SHALL match their document-order positions

#### Scenario: default JSON output omits ordinal fields
- **GIVEN** a DOCX session
- **WHEN** `read_file` is called with `format="json"` and `include_fingerprint=true` but no `include_fingerprint_ordinal`
- **THEN** paragraph objects SHALL contain `content_fingerprint` but NOT `content_fingerprint_ordinal`, `content_fingerprint_count_in_document`, or `portable_paragraph_ref`

#### Scenario: TOON format ignores include_fingerprint_ordinal
- **GIVEN** a DOCX session
- **WHEN** `read_file` is called with `format="toon"`, `include_fingerprint=true`, and `include_fingerprint_ordinal=true`
- **THEN** the TOON output SHALL be identical to the output produced without the flags

#### Scenario: simple format ignores include_fingerprint_ordinal
- **GIVEN** a DOCX session
- **WHEN** `read_file` is called with `format="simple"`, `include_fingerprint=true`, and `include_fingerprint_ordinal=true`
- **THEN** the simple output SHALL be identical to the output produced without the flags

#### Scenario: Google Docs ignores include_fingerprint_ordinal
- **GIVEN** a Google Docs session
- **WHEN** `read_file` is dispatched with `google_doc_id`, `format="json"`, `include_fingerprint=true`, and `include_fingerprint_ordinal=true`
- **THEN** the call SHALL succeed
- **AND** gdocs nodes SHALL NOT contain `content_fingerprint_ordinal`, `content_fingerprint_count_in_document`, or `portable_paragraph_ref`

### Requirement: Document Outline Tool
The Safe-Docx MCP server SHALL provide a read-only `get_document_outline` tool that returns a compact structural map of a document's headings, each carrying the stable paragraph id so an agent can follow up with a targeted read or edit. The tool SHALL operate on DOCX sessions.

#### Scenario: word-style headings are projected with level and paragraph id
- **WHEN** `get_document_outline` is called on a document containing Word `HeadingN`-styled paragraphs
- **THEN** the response SHALL include an `outline` array with one entry per heading paragraph
- **AND** each entry SHALL include the heading `text`, the outline `level`, the heading `source`, and the stable `paragraph_id`

#### Scenario: heuristic headings are excluded by default and included on opt-in
- **WHEN** `get_document_outline` is called on a document whose only headings are heuristic (manual title / run-in / centered-caps, not Word styles)
- **THEN** the default response SHALL omit those headings from `outline`
- **AND** WHEN the same call sets `include_heuristic_headings=true` the response SHALL include those headings with their heuristic `source`

#### Scenario: markdown format renders an indented outline
- **WHEN** `get_document_outline` is called with `format="markdown"`
- **THEN** the response SHALL return a `content` string rendering the headings as an indented Markdown outline
- **AND** the depth of each heading SHALL reflect its outline level

### Requirement: Contract Surface Classification

Every MCP tool SHALL declare a contract-surface classification of its writes:
`revisionable` (AI-attributed writes emit native OOXML tracked-change markup),
`package-mutation` (writes mutate package-level parts with no native revision
wrapper), or `internal` (read-only utilities, tracked-change consumers, and
derived-output tools). The classification SHALL be advertised in the tool's
description and in the exported tool metadata, and SHALL mirror the ratified
inventory in `packages/docx-core/SUPPORT.md`.

A tool MAY be `revisionable` and also mutate package parts; such tools SHALL set
`emitsNonRevisionChanges` and record manifest entries for the untracked portion.

#### Scenario: every tool declares a contract surface
- **GIVEN** the MCP tool catalog is loaded
- **WHEN** each tool is inspected
- **THEN** every tool SHALL declare a surface of `revisionable`, `package-mutation`, or `internal`
- **AND** the dual-surface tools that also record non-revision changes SHALL be exactly `add_comment`, `delete_comment`, and `add_footnote`

#### Scenario: revisionable edit tools emit valid AI tracked changes
- **GIVEN** an AI-authored session over a document
- **WHEN** a fresh-emission revisionable edit tool performs a write
- **THEN** the write SHALL succeed
- **AND** the resulting document SHALL contain at least one AI-authored tracked-change element
- **AND** AI revision validation SHALL report no errors

#### Scenario: revisionable edits produce no untracked AI body content
- **GIVEN** an AI-authored session over a single paragraph
- **WHEN** `replace_text` rewrites text under the AI actor
- **THEN** the inserted text SHALL appear only inside a `w:ins` tracked-change wrapper
- **AND** no AI-introduced text SHALL remain as a bare untracked run in the body

### Requirement: Non-Revision Change Manifest

The MCP server SHALL maintain a per-session manifest of package-level
(non-revision) mutations — writes whose effect is not, and cannot be, captured by
OOXML tracked-change markup. Dual-surface tools SHALL record an entry naming the
package parts they mutated, and the `save` report SHALL surface the manifest as
`non_revision_changes` so those mutations are accounted for rather than landing
silently.

#### Scenario: comment side-part writes are recorded in the save manifest
- **GIVEN** an AI-authored session in which a comment has been added
- **WHEN** the document is saved
- **THEN** the save report SHALL include a non-revision change entry for `add_comment`
- **AND** the entry SHALL name `word/comments.xml` among the mutated parts

#### Scenario: footnote part creation is recorded in the save manifest
- **GIVEN** an AI-authored session in which a footnote has been added
- **WHEN** the document is saved
- **THEN** the save report SHALL include a non-revision change entry for `add_footnote`
- **AND** the entry SHALL name `word/footnotes.xml` among the mutated parts

#### Scenario: tracked-only edits report no non-revision changes
- **GIVEN** an AI-authored session in which only a body text edit was performed
- **WHEN** the document is saved
- **THEN** the save report SHALL NOT include a non-revision change manifest

#### Scenario: comment reply mode is package-only with no tracked element
- **GIVEN** an AI-authored session containing a root comment
- **WHEN** a threaded reply is added
- **THEN** the reply SHALL NOT emit any new tracked-change element
- **AND** the reply SHALL record a non-revision change entry naming comment side parts only, never `word/document.xml`

#### Scenario: comment reply deletion is package-only
- **GIVEN** an AI-authored session containing a root comment and a threaded reply
- **WHEN** the reply is deleted
- **THEN** the deletion SHALL record a non-revision change entry naming comment side parts only, never `word/document.xml`

### Requirement: Selective Accept/Reject by Revision Identity

The MCP server SHALL provide `accept_ai_edits` and `reject_ai_edits` tools that
resolve tracked changes only within a target set — named by explicit
`revision_ids` (`w:id` values) or by `author` — and leave every non-targeted
revision byte-untouched across document.xml and supported side-story parts.

`accept_ai_edits` SHALL apply the targeted revisions (insertions promoted,
deletions removed, property/paragraph-mark changes resolved). `reject_ai_edits`
SHALL revert them (insertions removed, deletions restored, properties reverted).
Each SHALL require at least one of `revision_ids` or `author`.

#### Scenario: accept ai edits by author preserves foreign revisions
- **GIVEN** a session document with interleaved AI-authored and reviewer-authored revisions
- **WHEN** `accept_ai_edits` is called with the AI author
- **THEN** the AI revisions SHALL be accepted
- **AND** the reviewer's revisions SHALL remain present and unchanged

#### Scenario: reject ai edits by author preserves foreign revisions
- **GIVEN** a session document with interleaved AI-authored and reviewer-authored revisions
- **WHEN** `reject_ai_edits` is called with the AI author
- **THEN** the AI revisions SHALL be reverted
- **AND** the reviewer's revisions SHALL remain present and unchanged

#### Scenario: accept ai edits by explicit revision ids
- **GIVEN** a session document containing several AI revisions
- **WHEN** `accept_ai_edits` is called with a subset of `revision_ids`
- **THEN** only the listed revisions SHALL be accepted
- **AND** the response SHALL report the `selected_revision_ids` actually resolved

#### Scenario: missing selector is rejected
- **GIVEN** a session document
- **WHEN** `accept_ai_edits` is called with neither `revision_ids` nor `author`
- **THEN** the server SHALL reject the request with error code `MISSING_PARAMETER`

#### Scenario: ambiguous overlap hard-errors with structured overlaps
- **GIVEN** a session document where an AI revision structurally contains a reviewer revision
- **WHEN** `accept_ai_edits` is called for the AI author without `normalize_first`
- **THEN** the server SHALL fail with error code `AMBIGUOUS_REVISION_OVERLAP`
- **AND** the response SHALL include a structured `overlaps` list naming the offending revision pair

#### Scenario: normalize first bypasses the ambiguity error
- **GIVEN** a session document with an ambiguous revision overlap
- **WHEN** `accept_ai_edits` is called with `normalize_first` set
- **THEN** the operation SHALL succeed on a best-effort basis
- **AND** the non-targeted revision SHALL still be present

### Requirement: Write-Time Canonical Redline on Save
The `save` tool SHALL produce its redline artifact by serializing the session document's write-time tracked markup directly, without comparison or reconstruction. Comparison-based redlining SHALL be available only through the `compare_documents` tool. The clean artifact SHALL be produced by accepting the AI author's tracked edits, preserving pre-existing third-party revisions and leaving body blocks the AI never touched byte-identical to the source.

#### Scenario: default save serializes write-time tracked markup without comparison
- **GIVEN** a tracked session whose AI author has edited a paragraph
- **WHEN** `save` is called with tracked (or both) output
- **THEN** the redline artifact SHALL contain the write-time `w:ins`/`w:del` markup as authored
- **AND** the response SHALL report `tracked_changes_source` as `write-time`
- **AND** no comparison or reconstruction engine SHALL be invoked

#### Scenario: clean artifact accepts AI edits and preserves untouched blocks
- **GIVEN** a tracked session with an edit to one paragraph among several
- **WHEN** the clean artifact is generated
- **THEN** the edited paragraph SHALL carry the accepted final text with no residual tracked-change markup
- **AND** paragraphs the AI never touched SHALL remain byte-identical to the source document (issue #408)

#### Scenario: comparison-only fields are absent from the save report
- **WHEN** `save` completes on a tracked session
- **THEN** the response SHALL NOT include `tracked_reconstruction_mode`, `tracked_fallback_reason`, or `tracked_blocks_restored`
- **AND** the `tracked_changes_engine` and `fail_on_rebuild_fallback` parameters, if supplied, SHALL be accepted without affecting the output

### Requirement: Deterministic Paragraph Numbering Formatting Tool
The Safe-DOCX MCP server SHALL provide a DOCX-only `format_numbering` tool that targets one main-document paragraph by anchor and changes its direct `w:numPr` without changing visible paragraph text.

#### Scenario: Remove direct paragraph numbering
- **GIVEN** a target paragraph with a direct `w:numPr`
- **WHEN** `format_numbering` is called with `remove: true`
- **THEN** the server SHALL remove the target's direct `w:numPr`
- **AND** SHALL preserve its text, anchor, and unrelated paragraph properties

#### Scenario: Match another paragraph's explicit numbering
- **GIVEN** source and target paragraph anchors in the same DOCX
- **AND** the source has a complete direct `w:numPr`
- **WHEN** `format_numbering` is called with the source as `match_paragraph_id`
- **THEN** the target SHALL receive the source's explicit `w:numId` and `w:ilvl`
- **AND** `word/numbering.xml` SHALL remain unchanged

#### Scenario: Set an existing numbering reference directly
- **GIVEN** a DOCX whose numbering part defines the requested numbering instance
  and level
- **WHEN** `format_numbering` is called with that `num_id` and `ilvl`
- **THEN** the target SHALL receive a schema-ordered `w:numPr` containing
  `w:ilvl` followed by `w:numId`
- **AND** no numbering definition SHALL be created or modified

#### Scenario: Identical direct numbering is a deterministic no-op
- **GIVEN** the target already has the requested direct `w:numId` and `w:ilvl`
- **WHEN** the same `format_numbering` request is repeated
- **THEN** the server SHALL report that no mutation occurred
- **AND** SHALL NOT increment edit accounting or add another property revision

### Requirement: Paragraph Numbering Validation Is Transactional
The paragraph numbering tool SHALL resolve and validate the complete request before mutating the document.

#### Scenario: Mutually exclusive operation forms are enforced
- **WHEN** a request supplies zero operation forms or combines remove, match, or
  direct-reference forms
- **THEN** the server SHALL reject it with a structured validation error
- **AND** SHALL include remediation guidance describing the accepted forms

#### Scenario: Match source must have complete direct numbering
- **GIVEN** a source paragraph that is unnumbered or numbered only through style
  inheritance
- **WHEN** it is supplied as `match_paragraph_id`
- **THEN** the server SHALL reject the request with a structured error
- **AND** the target paragraph SHALL remain unchanged

#### Scenario: Dangling numbering references are rejected before mutation
- **WHEN** a direct or matched `numId` instance, abstract definition, or `ilvl`
  cannot be resolved in `word/numbering.xml`
- **THEN** the server SHALL reject the request with a structured error and hint
- **AND** the serialized document XML SHALL remain unchanged

#### Scenario: Removing absent direct numbering is explicit
- **GIVEN** a target paragraph without a direct `w:numPr`
- **WHEN** `format_numbering` is called with `remove: true`
- **THEN** the server SHALL return a successful no-op with a warning
- **AND** SHALL NOT claim that style-inherited numbering was removed

#### Scenario: Unsupported providers are rejected
- **WHEN** `format_numbering` targets an ODT file or Google Doc
- **THEN** the server SHALL return a structured unsupported-provider error
- **AND** SHALL NOT mutate the source

### Requirement: Paragraph Numbering Changes Are Reviewable
An effective direct-numbering mutation SHALL be represented as a native paragraph-property tracked change using the session revision context.

#### Scenario: Effective numbering change emits prior properties
- **GIVEN** a target whose direct numbering differs from the requested state
- **WHEN** `format_numbering` applies the change
- **THEN** the target `w:pPr` SHALL contain one `w:pPrChange` with the prior
  paragraph properties
- **AND** its revision ID, author, and date SHALL come from the session revision
  context

#### Scenario: Clean and tracked saves represent the same numbering edit
- **GIVEN** a successful direct-numbering mutation
- **WHEN** the session is saved in clean and tracked forms
- **THEN** the clean output SHALL contain the requested current `w:numPr` state
- **AND** the tracked output SHALL retain a reviewable `w:pPrChange`

#### Scenario: Standard accept and reject semantics cover numbering changes
- **GIVEN** a numbering mutation recorded as `w:pPrChange`
- **WHEN** that property revision is accepted or rejected through supported
  revision workflows
- **THEN** acceptance SHALL keep the requested numbering state
- **AND** rejection SHALL restore the prior direct numbering state

### Requirement: Paragraph Numbering Mutation Preserves Document Identity
The paragraph numbering tool SHALL limit its mutation to the selected paragraph's direct numbering property and revision record.

#### Scenario: Text and paragraph anchors remain stable
- **GIVEN** a document with stable paragraph anchors
- **WHEN** one paragraph's direct numbering is changed
- **THEN** paragraph count and visible text SHALL remain unchanged
- **AND** every pre-existing paragraph anchor SHALL remain addressable

#### Scenario: Non-target package content remains unchanged
- **WHEN** `format_numbering` changes one paragraph
- **THEN** unrelated paragraph properties and non-target paragraphs SHALL remain
  unchanged
- **AND** numbering definitions and non-body package parts SHALL remain unchanged

### Requirement: Compare CLI output option

The Safe-DOCX CLI SHALL allow a comparison output path to be supplied with either `-o <path>` or `--output <path>`, while preserving the existing third positional output argument for compatibility. It SHALL reject ambiguous output declarations and SHALL report unrecognized single-dash options as options rather than absorbing them as positional arguments.

#### Scenario: [CLI-OUTPUT-01] Compare accepts the short output option

- **WHEN** a user runs `safe-docx compare original.docx revised.docx -o result.docx`
- **THEN** the comparison output path is `result.docx`

#### Scenario: [CLI-OUTPUT-02] Compare accepts the long output option

- **WHEN** a user runs `safe-docx compare --output result.docx original.docx revised.docx`
- **THEN** the comparison output path is `result.docx`

#### Scenario: [CLI-OUTPUT-03] Compare rejects conflicting output forms

- **WHEN** a user supplies both the positional output and `-o` or `--output`
- **THEN** the command fails with an error identifying the conflicting output forms

#### Scenario: [CLI-OUTPUT-04] Compare rejects unknown single-dash options

- **WHEN** a user supplies an unrecognized single-dash token such as `-x`
- **THEN** the command fails with an unknown-option error that names the token

### Requirement: Outline Entries Carry List Labels
Each `get_document_outline` entry SHALL carry the heading paragraph's list label, as the document view computes it, when the paragraph has one, including numbering the paragraph inherits from its paragraph style.

#### Scenario: numbered headings carry their list label
- **GIVEN** a document whose Heading 1 / Heading 2 styles are linked to an "ARTICLE %1" level and a legal "Section %1.%2" level
- **WHEN** `get_document_outline` is called
- **THEN** each heading entry SHALL include `list_label` with the number Word displays ("ARTICLE I", "Section 1.01", "Section 1.02", "ARTICLE II", "Section 2.01")
- **AND** the Markdown format SHALL prefix each heading with its label

#### Scenario: unnumbered headings omit the list label
- **GIVEN** a document whose headings carry no list numbering
- **WHEN** `get_document_outline` is called
- **THEN** its entries SHALL NOT include a `list_label` field

### Requirement: Paragraph Alignment and Pagination Layout Controls

The `format_layout` tool SHALL accept a `paragraph_properties` group for DOCX
sessions that targets one or more paragraph ids and sets the direct paragraph
alignment (`left`, `center`, `right` or `both`, written as `w:jc`) and sets
(`true`) or removes (`false`) the direct `w:pageBreakBefore`, `w:keepNext`
and `w:keepLines` properties, without changing paragraph text or count.

#### Scenario: Center an existing paragraph as a tracked property change

- **GIVEN** a two-paragraph document whose first paragraph is centered and whose second is left-aligned
- **WHEN** `format_layout` is called with `paragraph_properties.alignment` set to `center` for the second paragraph
- **THEN** the second paragraph SHALL carry `w:jc w:val="center"`
- **AND** it SHALL carry one `w:pPrChange` whose snapshot holds the prior paragraph properties

#### Scenario: Remove a redundant page break before a new section

- **GIVEN** a paragraph with a direct `w:pageBreakBefore` that a `nextPage` section break now precedes
- **WHEN** `format_layout` is called with `paragraph_properties.page_break_before` set to `false`
- **THEN** the paragraph SHALL no longer carry a direct `w:pageBreakBefore`
- **AND** its `w:pPrChange` snapshot SHALL still hold the removed property

#### Scenario: Accept keeps and reject restores paragraph properties

- **WHEN** a tracked alignment or pagination change is accepted
- **THEN** the new properties SHALL remain and the `w:pPrChange` SHALL be removed
- **WHEN** the same change is rejected instead
- **THEN** the prior paragraph properties SHALL be restored

#### Scenario: Existing paragraph-property revisions keep a sound baseline

- **GIVEN** a paragraph whose alignment the same AI author already changed in a tracked `w:pPrChange`
- **WHEN** a later `format_layout` call changes its spacing or pagination flags
- **THEN** the paragraph SHALL keep one `w:pPrChange` whose snapshot is the state before the first change
- **AND** rejecting the AI edits SHALL restore that state
- **WHEN** the existing `w:pPrChange` belongs to a different author
- **THEN** a `paragraph_properties` request for that paragraph, alone or combined with `paragraph_spacing`, SHALL fail with `FOREIGN_PARAGRAPH_REVISION` without mutating the session

#### Scenario: Pagination flags are set in schema order

- **WHEN** `keep_next`, `keep_lines` and `page_break_before` are set on a paragraph that already has a style, spacing and alignment
- **THEN** the paragraph properties SHALL follow the `CT_PPrBase` child sequence

#### Scenario: Unchanged paragraph properties are a no-op

- **WHEN** every requested property already has the requested direct value, including an explicit on value such as `w:val="1"`
- **THEN** the tool SHALL report zero affected paragraphs
- **AND** it SHALL emit no revision markup and leave edit accounting unchanged

#### Scenario: Invalid paragraph property input is rejected

- **WHEN** `paragraph_properties` has an unsupported alignment, a non-boolean flag, no property, or a missing paragraph id in strict mode
- **THEN** the tool SHALL return a structured error without mutating the session
- **AND** Google Docs sessions SHALL receive `UNSUPPORTED_FOR_PROVIDER`

### Requirement: Finalized session publication and artifact retirement
The manager SHALL publish only prepared, finalized sessions. Failed candidate preparation SHALL preserve the prior active session. Successful publication SHALL remain successful even if retiring old artifacts fails, retaining cleanup information for retry. Expiry SHALL retire artifacts idempotently and exclude expired sessions from all lookups and listings. Clear-all SHALL drain scheduled cleanup and retry failed removals.

#### Scenario: Finalized DOCX publication
- **WHEN** a DOCX candidate is created
- **THEN** normalization according to the caller's initial policy and paragraph anchoring SHALL complete before publication
- **AND** repeated finalization SHALL preserve that policy and paragraph identity
- **AND** comparison baselines SHALL remain lazy

#### Scenario: Failed candidate preserves prior resource
- **WHEN** loading, writing or finalizing a replacement fails
- **THEN** the prior active session and its artifacts SHALL remain usable
- **AND** any candidate artifacts SHALL be retired

#### Scenario: Retirement failure after publication
- **WHEN** removing the prior session's directory fails after replacement publication
- **THEN** creation SHALL return the usable replacement
- **AND** the old directory SHALL remain available for cleanup retry

#### Scenario: Expiry and repeated cleanup
- **WHEN** a session expires and is looked up or sessions are listed
- **THEN** it SHALL be excluded immediately and its artifacts SHALL be scheduled for removal
- **AND** clear-all SHALL drain pending removals safely even after repeated calls

### Requirement: Provider opening and closure coordination
The manager SHALL coordinate provider single-flight work by canonical session key, registering pending work before execution and removing it only by identity. Closing a path or all sessions SHALL permanently invalidate affected opening tickets, including opens without published sessions. A cancelled opener SHALL NOT publish a session and SHALL retire candidate artifacts without removing a newer session or pending entry. Cancellation SHALL survive close/reopen sequences without reusing ticket identity.

#### Scenario: Close during provider opening
- **WHEN** close targets an in-flight DOCX, ODF, or Google Docs open, or clears all sessions
- **THEN** the opener SHALL return `SESSION_CLOSED` and no cancelled candidate SHALL become active
- **AND** local candidate artifacts SHALL be retired
- **AND** cancellation during canonical key resolution SHALL be retained for the matching key without cancelling unrelated paths

#### Scenario: Reopen survives late old completion
- **WHEN** an old open is invalidated, a new open starts, and the old open completes or fails last
- **THEN** the new pending entry and published session SHALL survive
- **AND** concurrent new callers SHALL share that new open

#### Scenario: Immediate provider failure permits retry
- **WHEN** provider work fails immediately or throws synchronously
- **THEN** its pending entry SHALL be removed
- **AND** a later open SHALL execute fresh work

#### Scenario: Explicit local open respects closure
- **WHEN** close invalidates an explicit `open_document` during loading or finalization
- **THEN** it SHALL return `SESSION_CLOSED`, retire its candidate, and preserve a later reopened session

### Requirement: Save Artifacts Match Selected Format and Generation
The save implementation SHALL discriminate clean, tracked and both artifacts,
requiring every selected buffer and tracked statistics before writing outputs.
Outputs, validation, statistics, edit metadata and revision-policy reporting SHALL
describe one captured document generation. Format precedence, aliases, bookmark
policy and existing response fields SHALL remain compatible.

#### Scenario: Requested cached artifact is missing
- **GIVEN** a cache entry whose selected redline buffer or statistics are absent
- **WHEN** a tracked or both save reuses that entry
- **THEN** save fails with SAVE_ERROR before writing any output
- **AND** no successful response silently omits a requested artifact

#### Scenario: Mutation overlaps artifact generation
- **GIVEN** a save captures revision N and begins isolated serialization
- **WHEN** a mutation advances the session to N+1 before export completes
- **THEN** all returned artifacts and statistics describe N
- **AND** edit metadata and the package-change manifest describe N
- **AND** the in-flight export does not repopulate the invalidated current cache
- **AND** a subsequent save captures N+1

#### Scenario: Format compatibility and cache reuse
- **WHEN** saves select clean, tracked or both using explicit formats or aliases
- **THEN** explicit format wins over tracked path, which wins over the boolean alias
- **AND** the default remains both with the existing warning and response fields
- **AND** repeated saves at the same revision reuse byte-identical artifacts

### Requirement: Atomic local mutation publication
The server SHALL serialize local session mutations and publish document changes, revision allocation, edit counters, cache invalidation and attribution together only after validating that the same unexpired session is active.

#### Scenario: Precommit candidate remains invisible
- **WHEN** a local mutation pauses before commit or fails after editing its candidate
- **THEN** active reads and temporary resources remain unchanged

#### Scenario: Retired generation cannot commit
- **WHEN** a session closes, expires or is replaced during a mutation
- **THEN** that candidate cannot publish into the active registry

#### Scenario: No-op preserves bookkeeping
- **WHEN** an operation leaves package contents unchanged
- **THEN** counters, caches, revision allocator and attribution remain unchanged

#### Scenario: ODF identity across transaction forks
- **WHEN** insertion is followed by a transaction fork in an ODF session
- **THEN** the fork preserves current session paragraph identities, allocator state and insertion response keys, with no existing IDs invalidated (see `preserve-odf-session-paragraph-ids`)

### Requirement: Confirmed remote mutation accounting
The server SHALL serialize Google mutations and retain bookkeeping for confirmed remote writes even when refresh fails, while marking the structure stale until successful refresh.

#### Scenario: Remote write succeeds and refresh fails
- **WHEN** batchUpdate succeeds but the subsequent structure fetch fails
- **THEN** the edit is counted and the provider reports stale structure without claiming rollback

### Requirement: Shared pagination admission accounting
Read pagination SHALL share admission accounting across equivalent local and
Google modes, separately tracking consumed input and rendered output. Every
nonempty budgeted page SHALL admit at least one node and every nonterminal budgeted page
SHALL return the exact next one-based input offset. Explicit offset, limit or
nonempty node_ids SHALL continue to disable implicit budgeting.

#### Scenario: First node exceeds the budget
- **GIVEN** the first node exceeds the implicit content budget
- **WHEN** a local read renders it
- **THEN** it is returned with budget_exceeded_by_first_node
- **AND** continuation resumes after exactly the consumed input

#### Scenario: A table spans pages
- **GIVEN** a contiguous table exceeds the remaining text budget
- **WHEN** the page stops inside that table
- **THEN** admitted cells appear once in document order with one closing marker
- **AND** the continuation starts at the first unconsumed cell

#### Scenario: Google formats and explicit selectors
- **GIVEN** a Google document read using toon, simple or json
- **WHEN** implicit budgeting is active
- **THEN** the requested format is rendered using shared admission accounting
- **AND** explicit pagination or targeting continues to bypass that budget

### Requirement: Recoverable save publication
The save tool SHALL preflight all requested destinations before requested output writes, reject aliased outputs, stage on each destination filesystem and recover original contents after ordinary publication failures. It SHALL preserve existing inode/security metadata semantics or refuse before destination mutation if preservation is unsupported. It SHALL report exact remaining recovery paths if rollback fails. It SHALL NOT claim crash atomicity across filesystems.

#### Scenario: Destination preflight
- **WHEN** either destination fails policy or filesystem checks, or outputs alias by canonical path, inode or filesystem name comparison for missing targets/parents
- **THEN** neither requested artifact is written
- **AND** existing symlink write-through and POSIX modes are preserved on supported targets; multiply linked targets are rejected before writing
- **AND** safe private probes are cleaned before publication and distinct names remain supported on case-sensitive filesystems

#### Scenario: Staging and publication recovery
- **WHEN** staging, backup, either publication or output-handle closing fails
- **THEN** existing files are restored and newly published files removed if recovery succeeds
- **AND** even a partially written target whose write rejects SHALL be restored through its existing inode using verified complete original bytes
- **AND** unused staging files and private empty staging directories are cleaned

#### Scenario: Recovery needs attention
- **WHEN** restoration, removal or staging cleanup fails
- **THEN** the error identifies exact destination and surviving recovery paths
- **AND** a backup that could not be restored is retained

#### Scenario: Successful paired publication
- **WHEN** publication succeeds
- **THEN** both outputs contain the selected bytes from the same captured generation
- **AND** existing destination inode, ownership/group, ACL and xattr write-through semantics are retained; new outputs use exclusive creation
- **AND** cleanup failures after commit are reported with exact paths without claiming rollback

### Requirement: Google write planning owns current structure
Google document helpers SHALL serialize writes and explicit refreshes per document. The cached structure SHALL distinguish unloaded, current and stale-after-write states. Index-based edits and MCP layout request construction SHALL refresh stale structure before computing indexes while owning the write queue. Normal edits SHALL retain their post-edit refreshes. A rejected remote write SHALL NOT count as an acknowledged mutation. An acknowledged user write SHALL remain recorded even when a subsequent refresh fails; stale local state SHALL NOT be treated as a rollback of that remote write.

#### Scenario: Raw write precedes cached-index planning
- **WHEN** an acknowledged raw write shifts paragraph indexes
- **THEN** a subsequent edit or MCP layout plan refreshes before resolving its target range
- **AND** no request based on the stale cached indexes reaches the provider

#### Scenario: Refresh fails after remote success
- **WHEN** Google acknowledges an edit and the normal post-edit refresh fails
- **THEN** confirmed-write and edit accounting remain recorded and structure remains stale
- **AND** later index-based writes require a successful refresh before sending

#### Scenario: Concurrent writes and refreshes
- **WHEN** multiple writes and explicit refreshes target the same document concurrently
- **THEN** request planning, acknowledgement and normal refresh complete in queue order
- **AND** a failed operation releases the queue for recovery

### Requirement: User-facing Google reads own current structure
Google MCP `read_file` and `grep` SHALL await current structure before returning content or matches. If refresh of known-stale structure fails, they SHALL return the existing structured read/search error rather than stale success. Current structure SHALL NOT trigger an extra fetch. Reads and searches SHALL NOT increment confirmed-write or session edit accounting and SHALL preserve existing response fields, selectors and budget semantics.

#### Scenario: Known-stale Google reads refresh before returning content
- **WHEN** a remote edit is acknowledged but its normal refresh fails
- **THEN** subsequent read_file and grep refresh and return the acknowledged document content or matches
- **AND** the confirmed write and session edit counts do not change

#### Scenario: Known-stale Google reads fail rather than serve old content
- **WHEN** the freshness retry fails before read_file or grep uses a stale snapshot
- **THEN** the tool returns READ_ERROR or SEARCH_ERROR respectively without stale content or matches
- **AND** the snapshot stays stale and the acknowledged edit remains recorded

#### Scenario: Current Google reads do not refetch
- **WHEN** read_file or grep reads already-current structure, including after a successful normal edit refresh
- **THEN** it returns its usual response without another API fetch or write

### Requirement: Managed revision allocation readiness
The server SHALL seed managed revision allocators once from supported stories
before allocation, share concurrent seed attempts, and retry failed attempts.
It SHALL preserve synchronous core emitter APIs and the established logical
revision grouping policy.

#### Scenario: Shared first seed and retry
- **WHEN** concurrent tracked-edit callers first request revision contexts
- **THEN** they share a seed and ready counter
- **AND** a failed seed permits a later successful retry

#### Scenario: Candidate allocation publication
- **WHEN** a tracked mutation allocates IDs on an unpublished candidate
- **THEN** failure, retirement or a no-op leaves active allocations unchanged
- **AND** changed live candidates publish only if no conflicting direct allocation occurred
- **AND** existing direct contexts continue to allocate beyond published IDs

#### Scenario: Supported story maxima
- **WHEN** supported current side stories contain higher revision identifiers
- **THEN** the first tracked mutation allocates above those identifiers
- **AND** non-revision identifiers do not affect seeding

### Requirement: Paired comparison baseline publication
The session manager SHALL lazily prepare normalized clean and bookmarked comparison baselines as one resource from the immutable original source, independently of live-session normalization options. It SHALL share one attempt among concurrent callers, publish only a complete pair, and permit retries after failure. Retired sessions or superseded sources SHALL NOT publish a pending pair.

#### Scenario: Shared paired success
- **WHEN** concurrent callers request original comparison baselines
- **THEN** they SHALL receive the same complete pair from one preparation attempt
- **AND** legacy fields SHALL reflect that pair only after both buffers are prepared

#### Scenario: Shared failure and retry
- **WHEN** any preparation stage fails
- **THEN** all waiting callers SHALL reject and neither half SHALL become ready
- **AND** later callers SHALL share a fresh attempt

#### Scenario: Retirement or source replacement during preparation
- **WHEN** a session expires, closes, is replaced, or its source is superseded during preparation
- **THEN** the old attempt SHALL reject without publishing
- **AND** it SHALL NOT disturb a newer attempt

#### Scenario: Original baseline isolation
- **WHEN** the live document was opened without normalization or has been edited
- **THEN** both comparison baselines SHALL still contain the normalized immutable original
- **AND** baseline preparation SHALL preserve live document, ZIP, cache and serialization history

### Requirement: ODF session paragraph identity
The ODF provider SHALL assign initial `p0..pN-1` paragraph IDs in stored document order, retain existing element identities throughout a session, and allocate new IDs monotonically. Internal transaction forks SHALL preserve both identity maps and allocator state. No paragraph identity markup SHALL be added to ODF. Actual reopen SHALL deterministically renumber stored order.

ODF `insert_paragraph` SHALL retain existing response keys and report `invalidates_paragraph_ids_after: null` and `requires_reread_before_next_edit: false`. Reads, grep, comments and edits SHALL use the same session mapping.

#### Scenario: [OSID-01] Retained anchors survive transactional insertions
- **WHEN** paragraphs are inserted before and after existing anchors and subsequent MCP mutations fork the document
- **THEN** reads, grep, comments and edits still resolve every retained ID to its original paragraph and new IDs increase monotonically

#### Scenario: [OSID-02] Failed insertion leaves active identities intact
- **WHEN** a mutation fails after allocating candidate paragraph IDs
- **THEN** the active contents, identities and allocator remain unchanged and the next successful insertion uses the next active ID

#### Scenario: [OSID-03] Reopen renumbers only stored order
- **WHEN** an edited ODF document is saved and opened in a new session
- **THEN** paragraphs and comments receive IDs in stored document order without identity markup being added to the file

### Requirement: Session selective revision preservation policy
The server SHALL model ordinary mode and selective-preservation mode explicitly,
separating policy from last-action diagnostics. Only a successful selective
resolution that changes document contents SHALL publish preservation mode and its
action together with the changed document. Ordinary edits, non-revision edits,
global acceptance and exports SHALL retain preservation mode for the session.
A genuinely new or reopened session SHALL start in ordinary mode; the policy
SHALL NOT add persisted DOCX metadata.

#### Scenario: Selective preservation remains sticky across later edits and saves
- **WHEN** a selective resolution changes the document and later ordinary edits or saves occur
- **THEN** clean or both export SHALL require allow_discard_preserved_revisions when remaining AI revisions exist in the captured document
- **AND** tracked export SHALL preserve the remaining human and AI revision set
- **AND** acknowledgement SHALL affect only that export, leaving live policy and XML unchanged

#### Scenario: Complete resolution and subsequent AI edits
- **WHEN** all AI revisions have been resolved but third-party revisions remain
- **THEN** clean export SHALL succeed while preserving third-party history
- **AND** subsequent AI revisions SHALL again require acknowledgement for clean export

#### Scenario: Failed and no-op selections do not publish policy
- **WHEN** selective resolution fails, resolves no IDs, or selects only unresolved markup without changing XML
- **THEN** document, counters, policy, extraction cache and save cache SHALL remain unchanged

#### Scenario: Save captures policy and document generation together
- **WHEN** a mutation overlaps a cached or fresh save export
- **THEN** the response and artifacts SHALL use the captured generation and policy
- **AND** stale exports SHALL NOT repopulate the live save cache
- **AND** selective_revision_action SHALL retain only tool, selector, selectedRevisionIds and editRevision

### Requirement: Empty Numbered Paragraph Check After Edits
The server SHALL apply the `on_empty_numbered_paragraph` policy, which
defaults to `warn`, when a DOCX `replace_text` edit leaves the paragraph it
targeted displaying a list label (its own `w:numPr` or numbering inherited
through its paragraph style) with no visible content after the label, and
that paragraph had visible content before the edit. Visible
content SHALL be judged as the paragraph reads once its tracked changes are
accepted: non-whitespace text, a symbol glyph, a drawing, picture, object or
equation, or a footnote or endnote reference counts; whitespace, tabs,
breaks, range markers, field instructions and text inside `w:del` do not. A
paragraph whose tracked mark deletion removes it on accept SHALL NOT be
reported. Under `warn`, the response SHALL carry a warning naming the
paragraph id, its list label and its text before the edit.

#### Scenario: An edit that leaves only whitespace in a list item is reported
- **GIVEN** a numbered list item whose text ends with a space
- **WHEN** `replace_text` replaces the item text without that trailing space with an empty string, in tracked or untracked mode
- **THEN** the edit SHALL succeed
- **AND** `warnings` SHALL contain one entry naming the paragraph id, its list label and its text before the edit

#### Scenario: A pre-existing empty numbered paragraph is not reported
- **GIVEN** a document that already has an empty numbered paragraph
- **WHEN** `replace_text` edits that paragraph or another paragraph without emptying it
- **THEN** the response SHALL NOT carry an empty numbered paragraph warning

#### Scenario: A whole-paragraph tracked deletion is not reported
- **GIVEN** the default tracked mode
- **WHEN** `replace_text` blanks the complete text of a numbered list item, so its text moves into `w:delText` and its paragraph mark is deleted
- **THEN** the response SHALL NOT carry an empty numbered paragraph warning

#### Scenario: An image-only list item is not reported
- **GIVEN** a numbered list item holding text and a drawing
- **WHEN** `replace_text` blanks the text
- **THEN** the response SHALL NOT carry an empty numbered paragraph warning

#### Scenario: A list item kept for an anchor is reported with the reason
- **GIVEN** a numbered list item whose text is wrapped in a comment range
- **WHEN** `replace_text` blanks its complete text
- **THEN** the warning SHALL say the paragraph is kept because it holds a comment anchor

#### Scenario: A style-numbered heading is checked
- **GIVEN** a heading numbered only through its paragraph style that holds a bookmark
- **WHEN** `replace_text` blanks its complete text
- **THEN** the warning SHALL name the heading list label

### Requirement: Empty Numbered Paragraph Policy Values
`replace_text` and `batch_edit` SHALL accept an optional
`on_empty_numbered_paragraph` parameter with the values `warn` (default),
`error`, `remove_paragraph` and `ignore`. `error` SHALL refuse the edit with
error code `EMPTY_NUMBERED_PARAGRAPH` and leave the document unchanged.
`ignore` SHALL report nothing. `remove_paragraph` SHALL delete the
paragraph's remaining whitespace through the same rules as blanking its
complete text: untracked, the paragraph SHALL be removed; tracked, its
remaining text and its paragraph mark SHALL be deleted as tracked changes.
Under explicit `remove_paragraph`, local bookmarks wholly contained in an emptied numbered paragraph SHALL NOT keep it alive; their targeting REF fields SHALL be reported. Bookmarks spanning outside the paragraph and all other protected holders SHALL remain protected. A paragraph those rules keep SHALL NOT be removed, and the response SHALL
say what keeps it. Any other value SHALL be rejected with `INVALID_PARAMS`
before the document is changed.

#### Scenario: error refuses the edit and leaves the document unchanged
- **WHEN** `replace_text` with `on_empty_numbered_paragraph` `error` would leave an empty numbered paragraph
- **THEN** the call SHALL fail with `EMPTY_NUMBERED_PARAGRAPH`
- **AND** the session document and its edit count SHALL be unchanged

#### Scenario: ignore reports nothing
- **WHEN** `replace_text` with `on_empty_numbered_paragraph` `ignore` leaves an empty numbered paragraph
- **THEN** the edit SHALL succeed without a warning and the paragraph SHALL remain

#### Scenario: remove_paragraph removes the list item untracked
- **GIVEN** untracked mode and a three-item numbered list
- **WHEN** `replace_text` with `on_empty_numbered_paragraph` `remove_paragraph` leaves the middle item holding only whitespace
- **THEN** the middle paragraph SHALL be removed and the list SHALL number the remaining items consecutively
- **AND** the response SHALL say the paragraph was removed

#### Scenario: remove_paragraph deletes the list item as a tracked change
- **GIVEN** tracked mode and a three-item numbered list
- **WHEN** `replace_text` with `on_empty_numbered_paragraph` `remove_paragraph` leaves the middle item holding only whitespace
- **THEN** the remaining whitespace and the paragraph mark SHALL be tracked deletions
- **AND** accepting all changes SHALL leave two numbered items, and rejecting all changes SHALL restore the original item text

#### Scenario: remove_paragraph removes a local bookmarked numbered paragraph
- **GIVEN** a numbered list item holding a bookmark wholly contained in the paragraph
- **WHEN** `replace_text` with `on_empty_numbered_paragraph` `remove_paragraph` blanks its complete text
- **THEN** the paragraph SHALL be removed and any fields targeting its bookmark SHALL be reported

#### Scenario: An unknown policy value is rejected
- **WHEN** `replace_text` or `batch_edit` is called with an `on_empty_numbered_paragraph` value outside the four
- **THEN** the call SHALL fail with `INVALID_PARAMS` and the document SHALL be unchanged

### Requirement: Batch Edit Empty Numbered Paragraph Policy
`batch_edit` SHALL apply `on_empty_numbered_paragraph` to the end state of
the batch, to the paragraphs its `replace_text` steps emptied. Each warning
or removal notice SHALL be a `{ step_id, warning }` entry whose `step_id` is
the step that emptied the paragraph. A paragraph a later step fills again
SHALL NOT be reported. `remove_paragraph` SHALL run once after the last
step, so every step's paragraph-id anchors resolve against the paragraphs
validation checked. `error` SHALL refuse the whole batch with
`EMPTY_NUMBERED_PARAGRAPH` before any step is applied.

#### Scenario: A batch warning carries the step_id of the step that emptied the paragraph
- **GIVEN** a batch of three `replace_text` steps of which only the second leaves a numbered list item holding only whitespace
- **WHEN** `batch_edit` is called
- **THEN** `warnings` SHALL contain exactly one empty numbered paragraph entry, with the second step's `step_id`

#### Scenario: A paragraph a later step fills again is not reported
- **GIVEN** a batch whose first step leaves a list item holding only whitespace and whose second step replaces that whitespace with new text
- **WHEN** `batch_edit` is called
- **THEN** the response SHALL NOT carry an empty numbered paragraph warning

#### Scenario: remove_paragraph in a batch runs after the last step
- **GIVEN** a batch whose first step leaves a list item holding only whitespace and whose second step inserts a paragraph after that item
- **WHEN** `batch_edit` is called with `on_empty_numbered_paragraph` `remove_paragraph`
- **THEN** both steps SHALL succeed
- **AND** the emptied list item SHALL be removed after the second step, with a notice carrying the first step's `step_id`

#### Scenario: error refuses the whole batch before any step is applied
- **GIVEN** a batch whose second step leaves a list item holding only whitespace
- **WHEN** `batch_edit` is called with `on_empty_numbered_paragraph` `error`
- **THEN** the call SHALL fail with `EMPTY_NUMBERED_PARAGRAPH`, naming the second step's `step_id`
- **AND** no step SHALL be applied to the session document

### Requirement: Compare surfaces share one revision-grouping default

Every compare surface SHALL default to `readable-semantic` revision grouping: the library `compareDocuments`, the `docx-comparison` CLI, the `safe-docx compare` CLI and the MCP `compare_documents` tool, with the default defined once as `DEFAULT_COMPARE_REVISION_GROUPING`.
Both compare CLIs SHALL accept `--grouping <readable-semantic|token-minimal>` and
`--no-moves`, SHALL pass them to the comparator, and SHALL reject any other
`--grouping` value with an error naming the accepted values before reading inputs.

#### Scenario: Every compare surface gives the same default redline

- **GIVEN** a paragraph in which a three-word phrase is replaced by four words
- **WHEN** the pair is compared through the library, both CLIs and the MCP tool with no grouping option
- **THEN** every surface SHALL produce byte-identical document XML
- **AND** the change SHALL be one deletion followed by one insertion

#### Scenario: The grouping flag selects token-minimal output

- **GIVEN** the same pair
- **WHEN** either CLI runs with `--grouping token-minimal`
- **THEN** the output SHALL equal the library's explicit `token-minimal` output

#### Scenario: An unknown grouping value fails cleanly

- **GIVEN** either compare CLI
- **WHEN** it runs with `--grouping` set to an unsupported value
- **THEN** it SHALL fail with an error naming the accepted values
- **AND** no output file SHALL be written

#### Scenario: The no-moves flag suppresses move markup

- **GIVEN** a pair whose paragraphs are reordered and compare with moves by default
- **WHEN** either CLI runs with `--no-moves`
- **THEN** the output SHALL contain no `w:moveFrom` or `w:moveTo` markup

### Requirement: Editing tools surface structural placement warnings

Applicable paragraph insertion and restructuring tools SHALL expose structural diagnostics derived from the same product-neutral validators used by Markdoc.

#### Scenario: Unsafe insertion returns corrective guidance

- **GIVEN** an insertion request that would slice a parent from existing descendants
- **WHEN** the tool resolves the requested anchor and intended hierarchy
- **THEN** the tool response SHALL identify the unsafe relationship
- **AND** SHALL include a deterministic suggested anchor when available

#### Scenario: Atomic bonded pair shares one insertion slot

- **GIVEN** exactly two batch insertion steps declare one bonded-pair identity, one anchor and position, and distinct source-proven heading/body peers
- **WHEN** the requested operation order yields heading followed by body
- **THEN** the batch SHALL permit the shared slot and apply both steps atomically
- **AND** an unrelated third insertion at that slot SHALL remain a hard conflict

### Requirement: Compare documents revision grouping parameter

The `compare_documents` tool SHALL accept an optional `revision_grouping`
parameter with the values `readable-semantic` and `token-minimal`. DOCX
comparisons SHALL default to `readable-semantic`, pass the value to the
comparator, and report the applied value as `revision_grouping` in the response.
An unsupported value SHALL fail with `INVALID_PARAMS` before any comparison or
file write.

#### Scenario: compare_documents defaults to readable semantic grouping

- **GIVEN** an original and a heavily rewritten DOCX paragraph
- **WHEN** `compare_documents` runs without `revision_grouping`
- **THEN** the response SHALL report `revision_grouping: "readable-semantic"`
- **AND** the rewrite SHALL be saved as one deletion followed by one insertion with exact Accept All and Reject All text

#### Scenario: compare_documents honors token-minimal grouping on request

- **GIVEN** the same document pair
- **WHEN** `compare_documents` runs with `revision_grouping: "token-minimal"`
- **THEN** the response SHALL report `revision_grouping: "token-minimal"`
- **AND** the saved redline SHALL contain the word-level deletion/insertion alternation

#### Scenario: compare_documents rejects an unsupported revision grouping

- **GIVEN** a valid document pair
- **WHEN** `compare_documents` runs with an unsupported `revision_grouping` value
- **THEN** the tool SHALL fail with `INVALID_PARAMS`
- **AND** no output file SHALL be written

### Requirement: Document Export

The Safe-Docx MCP server SHALL provide an `export` tool that renders a DOCX document to a
portable text format (Markdown initially) and writes the result to a file. The tool is not
read-only: it writes an output file and returns the written path, the byte count, and — by
default — the rendered content.

#### Scenario: markdown export writes a file and returns its path and content
- **GIVEN** an open DOCX session
- **WHEN** `export` is called with `format` `markdown`
- **THEN** the response SHALL be successful
- **AND** it SHALL include `format`, `output_path`, `bytes_written`, and `markdown`
- **AND** the file at `output_path` SHALL exist and contain the returned Markdown

#### Scenario: default output path derives from the source path
- **GIVEN** an open DOCX session for a file ending in `.docx`
- **WHEN** `export` is called without `output_path`
- **THEN** `output_path` SHALL be the source path with its extension replaced by `.md`

#### Scenario: explicit output_path is honored
- **WHEN** `export` is called with an `output_path`
- **THEN** the Markdown SHALL be written to that path
- **AND** `output_path` in the response SHALL reflect it

#### Scenario: overwrite of an existing output file is blocked by default
- **GIVEN** a file already exists at the target `output_path`
- **WHEN** `export` is called without `allow_overwrite`
- **THEN** the response SHALL be an `OVERWRITE_BLOCKED` error
- **AND** the existing file SHALL be left unchanged

#### Scenario: allow_overwrite permits replacing an existing output file
- **GIVEN** a file already exists at the target `output_path`
- **WHEN** `export` is called with `allow_overwrite` true
- **THEN** the response SHALL be successful
- **AND** the file SHALL contain the freshly rendered Markdown

#### Scenario: unknown export format is rejected
- **WHEN** `export` is called with a `format` other than a supported value
- **THEN** the response SHALL be an `INVALID_FORMAT` error

#### Scenario: include_markdown false omits the rendered content
- **WHEN** `export` is called with `include_markdown` false
- **THEN** the response SHALL still include `output_path` and `bytes_written`
- **AND** the response SHALL NOT include the `markdown` content

#### Scenario: export resolves a session from file_path
- **WHEN** `export` is called with `file_path` and no `session_id`
- **THEN** the server SHALL resolve a session per standard resolution rules and export it

#### Scenario: export rejects a Google Docs source
- **WHEN** `export` is called with a `google_doc_id`
- **THEN** the response SHALL be an `UNSUPPORTED_FOR_PROVIDER` error

### Requirement: HTML Export Format

The Safe-Docx MCP server's `export` tool SHALL support rendering a DOCX document to semantic
HTML in addition to Markdown. When `format` is `html` the tool writes an `.html` file and
returns the rendered HTML under a format-agnostic `content` key. The tool remains DOCX only and
is not read-only.

#### Scenario: html export writes a file and returns its path and content
- **GIVEN** an open DOCX session
- **WHEN** `export` is called with `format` `html`
- **THEN** the response SHALL be successful
- **AND** it SHALL include `format` `html`, `output_path`, `bytes_written`, and `content`
- **AND** the file at `output_path` SHALL exist and contain the returned HTML

#### Scenario: default html output path derives from the source path
- **GIVEN** an open DOCX session for a file ending in `.docx`
- **WHEN** `export` is called with `format` `html` and no `output_path`
- **THEN** `output_path` SHALL be the source path with its extension replaced by `.html`

#### Scenario: html overwrite of an existing output file is blocked by default
- **GIVEN** a file already exists at the target `.html` `output_path`
- **WHEN** `export` is called with `format` `html` and without `allow_overwrite`
- **THEN** the response SHALL be an `OVERWRITE_BLOCKED` error
- **AND** the existing file SHALL be left unchanged

#### Scenario: include_markdown false omits the rendered html content
- **WHEN** `export` is called with `format` `html` and `include_markdown` false
- **THEN** the response SHALL still include `output_path` and `bytes_written`
- **AND** the response SHALL NOT include the `content` value

#### Scenario: html export rejects a Google Docs source
- **WHEN** `export` is called with `format` `html` and a `google_doc_id`
- **THEN** the response SHALL be an `UNSUPPORTED_FOR_PROVIDER` error

### Requirement: Plain Text Export Format

The Safe-Docx MCP server's `export` tool SHALL support a `plaintext` format that renders a
DOCX document to plain text (no markup) and writes it to a `.txt` file. The rendered content
is returned under a generic `content` field (the canonical rendered-content key for every
format); for the `plaintext` format the deprecated `markdown` alias is NOT present. As with
other formats, the tool is not read-only and is subject to the existing overwrite and write-
path guards. DOCX only.

#### Scenario: plaintext export writes a .txt file and returns its content
- **GIVEN** an open DOCX session
- **WHEN** `export` is called with `format` `plaintext`
- **THEN** the response SHALL be successful
- **AND** it SHALL include `format`, `output_path`, `bytes_written`, and `content`
- **AND** the file at `output_path` SHALL exist and contain the returned content

#### Scenario: plaintext export does not return a markdown field
- **GIVEN** an open DOCX session
- **WHEN** `export` is called with `format` `plaintext`
- **THEN** the response SHALL include `content`
- **AND** the response SHALL NOT include a `markdown` field

#### Scenario: plaintext default output path swaps the extension for .txt
- **GIVEN** an open DOCX session for a file ending in `.docx`
- **WHEN** `export` is called with `format` `plaintext` and no `output_path`
- **THEN** `output_path` SHALL be the source path with its extension replaced by `.txt`

#### Scenario: plaintext export strips inline formatting
- **GIVEN** an open DOCX session
- **WHEN** `export` is called with `format` `plaintext`
- **THEN** the returned content SHALL carry no inline formatting tags

#### Scenario: plaintext overwrite is blocked by default
- **GIVEN** a `.txt` file already exists at the target `output_path`
- **WHEN** `export` is called with `format` `plaintext` and without `allow_overwrite`
- **THEN** the response SHALL be an `OVERWRITE_BLOCKED` error
- **AND** the existing file SHALL be left unchanged

### Requirement: Transactional AI Revision Guard

The MCP server SHALL validate AI-authored revision markup before committing write-tool mutations to a live DOCX session.

Write-tool validation SHALL run on a cloned mutation result. If validation fails, the live session document, edit revision, cached document view, and download cache SHALL remain unchanged.

#### Scenario: invalid AI revision mutation is rejected
- **GIVEN** a write tool would produce malformed AI-authored tracked-change markup
- **WHEN** the tool is invoked
- **THEN** the server SHALL reject the request with error code `AI_REVISION_VALIDATION_FAILED`
- **AND** the response SHALL include structured validator diagnostics

#### Scenario: failed validation leaves session unchanged
- **GIVEN** a session with a known edit revision and document content
- **WHEN** a write tool mutation fails AI revision validation
- **THEN** the session edit revision SHALL remain unchanged
- **AND** subsequent `read_file` output SHALL match the pre-call session content
- **AND** no stale save artifacts SHALL be invalidated or regenerated

#### Scenario: foreign revision anomalies do not block AI writes
- **GIVEN** a session document contains malformed foreign-authored revision markup
- **WHEN** an AI write operation produces valid AI-authored revision markup
- **THEN** the write SHALL succeed
- **AND** the validation diagnostics MAY include warnings for the foreign-authored anomalies

### Requirement: Save Rejects Invalid AI Revisions

The `save` tool SHALL run AI revision validation before writing redline artifacts from a DOCX session.

#### Scenario: save fails on invalid AI revisions
- **GIVEN** a session containing malformed AI-authored revision markup
- **WHEN** `save` is called for a redline artifact
- **THEN** the server SHALL fail the request with error code `INVALID_AI_REVISIONS`
- **AND** no malformed redline artifact SHALL be written

#### Scenario: save reports foreign revision warnings
- **GIVEN** a session containing valid AI-authored revisions and malformed foreign-authored revisions
- **WHEN** `save` is called
- **THEN** the save SHALL NOT fail solely because of the foreign-authored revisions
- **AND** the response SHALL include validator warnings when diagnostics are returned

### Requirement: Batch Edit Tool
The Safe-Docx MCP server SHALL provide a `batch_edit` tool that applies multiple edit steps to the session document in a single call. It validates all steps up front, runs a conflict pre-flight over the validated steps, then executes them sequentially. It is the single-agent front door for multi-edit batches; the server SHALL NOT expose `init_plan`, `merge_plans`, or `apply_plan`.

#### Scenario: batch_edit applies all valid steps in order
- **GIVEN** a session with a document and a batch of N valid edit steps
- **WHEN** `batch_edit` is called with those steps
- **THEN** the server SHALL validate all steps first
- **AND** SHALL execute all N steps sequentially on the session document
- **AND** SHALL return `success: true` with per-step results and `completed_count` equal to N

#### Scenario: batch_edit validation failure applies zero steps
- **GIVEN** a batch containing one or more invalid steps (missing target id, non-unique `old_string` match, or unsupported operation)
- **WHEN** `batch_edit` is called
- **THEN** the server SHALL report validation diagnostics for all invalid steps
- **AND** SHALL NOT apply any step to the session document
- **AND** SHALL return `success: false`

#### Scenario: batch_edit conflict pre-flight rejects overlapping replace ranges
- **GIVEN** two `replace_text` steps targeting the same paragraph whose resolved `[start,end)` ranges overlap
- **WHEN** `batch_edit` is called
- **THEN** the server SHALL run the conflict pre-flight after validation resolves each `old_string` to a concrete range
- **AND** SHALL report an `OVERLAPPING_REPLACE_RANGE` conflict
- **AND** SHALL NOT apply any step

#### Scenario: batch_edit conflict pre-flight rejects duplicate step ids
- **GIVEN** a batch where two steps share the same `step_id`
- **WHEN** `batch_edit` is called
- **THEN** the server SHALL report a `DUPLICATE_STEP_ID` conflict
- **AND** SHALL NOT apply any step

#### Scenario: batch_edit conflict pre-flight rejects insert-slot collision
- **GIVEN** two `insert_paragraph` steps targeting the same anchor paragraph and the same insertion position
- **WHEN** `batch_edit` is called
- **THEN** the server SHALL report an `INSERT_SLOT_COLLISION` conflict
- **AND** SHALL NOT apply any step

#### Scenario: batch_edit preserves run formatting on replace
- **GIVEN** a paragraph whose target text is split across multiple runs
- **WHEN** `batch_edit` applies a `replace_text` step over that text
- **THEN** the replacement SHALL preserve the surrounding run formatting

#### Scenario: batch_edit execution failure stops at first failing step
- **GIVEN** a batch that passes validation and conflict pre-flight but whose step at index k fails during execution
- **WHEN** `batch_edit` is called
- **THEN** the server SHALL stop at the first failing step and SHALL NOT attempt later steps
- **AND** the response SHALL include `completed_step_ids`, `failed_step_id`, and `failed_step_index`
- **AND** the contract SHALL be partial-on-execution-failure, NOT all-or-nothing

#### Scenario: batch_edit reads steps from plan_file_path json array
- **WHEN** `batch_edit` is called with `plan_file_path` pointing to a JSON file containing an array of steps
- **THEN** the server SHALL validate the path with `enforceReadPathPolicy()`
- **AND** SHALL reject files without a `.json` extension or exceeding 1 MB
- **AND** SHALL parse the file as a JSON array of steps and apply them as if provided inline

#### Scenario: batch_edit rejects both steps and plan_file_path together
- **WHEN** `batch_edit` is called with both `steps` and `plan_file_path`
- **THEN** the server SHALL return an error without applying any step

#### Scenario: batch_edit rejects unsupported operations and legacy aliases
- **GIVEN** a step whose `operation` is not `replace_text` or `insert_paragraph` (including legacy `smart_edit` / `smart_insert`)
- **WHEN** `batch_edit` is called with that step
- **THEN** the batch SHALL be rejected without applying any step
- **AND** the diagnostic SHALL name the offending operation and suggest using `replace_text` or `insert_paragraph`

### Requirement: Document outline includes all deterministic heading sources by default

`get_document_outline` SHALL include `word_style`, `list_metadata`, and
`outline_level` headings without an inference opt-in. Existing heuristic
heading sources SHALL remain excluded by default and included only when
`include_heuristic_headings=true`.

#### Scenario: [HEAD-OUTLINE-01] Default outline includes mixed deterministic sources

- **GIVEN** a DOCX with headings sourced from a built-in style, active list
  metadata, and effective outline level
- **WHEN** `get_document_outline` is called with default options
- **THEN** all three headings SHALL appear in document order
- **AND** each entry SHALL expose its exact `source`, `level`, text, and stable
  paragraph id

#### Scenario: [HEAD-OUTLINE-02] Heuristic boundary remains opt-in

- **GIVEN** a DOCX containing deterministic and heuristic headings
- **WHEN** `get_document_outline` is called without
  `include_heuristic_headings`
- **THEN** only deterministic headings SHALL appear
- **AND** when `include_heuristic_headings=true`, the existing heuristic
  headings SHALL also appear with their existing source values

#### Scenario: [HEAD-OUTLINE-03] Structured levels exceed Markdown syntax safely

- **GIVEN** a deterministic Heading 7 through Heading 9
- **WHEN** JSON output is requested
- **THEN** the exact level 7 through 9 SHALL be returned
- **AND** when Markdown output is requested, rendering SHALL clamp the visual
  ATX depth to 6 without changing the underlying structured heading level

### Requirement: MCP reference documents heading provenance

Generated MCP reference material SHALL document the `HeadingValue` fields, all
deterministic and heuristic source values, first-match precedence, default
outline filtering, and the Markdown depth clamp.

#### Scenario: [HEAD-OUTLINE-04] Generated reference lists the complete taxonomy

- **WHEN** the generated MCP tool reference is rebuilt
- **THEN** it SHALL list `word_style`, `list_metadata`, `outline_level`,
  `run_in_header`, `title_with_period`, `title_with_colon`,
  `title_caps_centered`, and `title_bare`
- **AND** it SHALL distinguish default deterministic sources from opt-in
  heuristic sources

### Requirement: DOCX Section Discovery Tool
The Safe-DOCX MCP server SHALL provide a read-only DOCX `get_sections` tool that
returns canonical main-document section properties in document order.

#### Scenario: Section discovery returns selectable boundaries
- **WHEN** `get_sections` is called for a DOCX session
- **THEN** each section SHALL include its zero-based `section_index`,
  `location`, and nullable `anchor_paragraph_id`
- **AND** each section SHALL project its existing page-number, page-size,
  margin, and header/footer-reference metadata

#### Scenario: File-first and session reuse are supported
- **WHEN** `get_sections` is called with a DOCX `file_path`
- **THEN** the server SHALL resolve or reuse a session under the standard
  file-first contract
- **AND** repeated reads SHALL NOT increment edit accounting

### Requirement: DOCX Section Page Number Formatting Tool
The Safe-DOCX MCP server SHALL provide a revisionable DOCX `format_section` tool
that sets `page_number_start` on one section selected by `section_index`.

#### Scenario: Page numbering restarts at the requested value
- **GIVEN** a valid section index and non-negative safe integer
- **WHEN** `format_section` sets `page_number_start`
- **THEN** the resulting section SHALL report that restart
- **AND** an effective edit SHALL be represented by `w:sectPrChange`

#### Scenario: Identical restart does not create an edit
- **GIVEN** a section already using the requested restart
- **WHEN** `format_section` is called
- **THEN** the response SHALL report `changed: false`
- **AND** session edit accounting SHALL remain unchanged

#### Scenario: Invalid input is transactional
- **WHEN** `section_index` is absent, negative, unsafe, or out of range, or
  `page_number_start` is not a non-negative safe integer
- **THEN** the server SHALL return a structured validation or not-found error
- **AND** serialized document XML SHALL remain unchanged

#### Scenario: Unsupported providers are rejected
- **WHEN** `get_sections` or `format_section` targets ODT or Google Docs
- **THEN** the server SHALL return a structured unsupported-provider error
- **AND** SHALL NOT mutate the source

### Requirement: Section Formatting Preserves Untargeted Content
The section formatting tool SHALL limit its live-document mutation to the
selected section's requested properties (its page-number restart, plus any page
size or margins the request also sets) and tracked prior-properties record.

#### Scenario: Page setup and references survive formatting
- **GIVEN** a selected section with page size, margins, page-number format,
  columns, and header/footer references
- **WHEN** `format_section` changes its restart
- **THEN** all those untargeted settings and relationships SHALL remain unchanged
- **AND** section count, paragraph count, anchors, and visible text SHALL remain
  unchanged

#### Scenario: Clean and tracked saves agree on current state
- **GIVEN** a successful section restart mutation
- **WHEN** the session is saved in clean and tracked forms
- **THEN** both outputs SHALL contain the requested current restart
- **AND** only the tracked output SHALL retain the reviewable prior-properties
  record

### Requirement: DOCX Section Page Setup Formatting
The Safe-DOCX MCP server SHALL extend `format_section` with atomic partial
`page_size` and `margins` inputs while retaining `page_number_start`.

#### Scenario: Mixed page setup request is revisionable
- **GIVEN** a valid section index and page-setup leaf values
- **WHEN** `format_section` changes page numbering, page size, orientation, or
  margins in one call
- **THEN** the response SHALL return previous and resulting section projections
- **AND** one effective edit SHALL be represented by one `w:sectPrChange`

#### Scenario: Page setup objects support partial updates
- **GIVEN** a selected section with existing `w:pgSz` and `w:pgMar`
- **WHEN** `page_size` or `margins` supplies only selected leaf values
- **THEN** the supplied values SHALL change
- **AND** unspecified values SHALL remain unchanged

#### Scenario: Empty or invalid requests are transactional
- **WHEN** no writable leaf is provided, an object is empty, a value is outside
  its accepted integer domain, orientation is invalid, or a missing element
  cannot be created completely
- **THEN** the server SHALL return a structured validation error with a
  corrective hint
- **AND** serialized document XML and edit accounting SHALL remain unchanged

#### Scenario: Identical mixed request does not create an edit
- **GIVEN** every requested section property already has the supplied value
- **WHEN** `format_section` is called
- **THEN** the response SHALL report `changed: false`
- **AND** no revision or edit count SHALL be added

#### Scenario: Existing page-number-only calls remain compatible
- **WHEN** `format_section` is called with only `page_number_start`
- **THEN** it SHALL retain the existing restart behavior and response fields

#### Scenario: Unsupported providers remain rejected
- **WHEN** page setup formatting targets ODT or Google Docs
- **THEN** the server SHALL return a structured unsupported-provider error
- **AND** SHALL NOT mutate the source

### Requirement: DOCX Page Setup Formatting Preserves Document Topology
The extended section formatting tool SHALL preserve document topology and all
untargeted section content.

#### Scenario: Page setup and relationships remain narrowly scoped
- **GIVEN** a selected section with page-number format, columns, break type,
  page borders, and header/footer references
- **WHEN** page size or margins change
- **THEN** all untargeted settings and relationships SHALL remain unchanged
- **AND** section count, paragraph count, anchors, and visible text SHALL remain
  unchanged

#### Scenario: Clean and tracked saves agree on current page setup
- **GIVEN** a successful page-setup mutation
- **WHEN** the session is saved in clean and tracked forms
- **THEN** both outputs SHALL contain the requested current page setup
- **AND** only the tracked output SHALL retain the reviewable prior-properties
  record

### Requirement: DOCX Section Break Insertion Tool

The MCP server SHALL expose `insert_section_break` for DOCX sessions. The tool
SHALL target a stable paragraph id, require a supported break type, optionally
control following-section property inheritance, and optionally apply the same
page-number/page-size/margin fields supported by `format_section`.

#### Scenario: Insert and project a section break

- **WHEN** a caller inserts a section break after a current direct body paragraph
- **THEN** the response SHALL return the inserted boundary paragraph id
- **AND** it SHALL return the old and new section indexes and before/after section and paragraph counts
- **AND** `get_sections` SHALL immediately expose the new topology

#### Scenario: Invalid input does not mutate the session

- **WHEN** the paragraph id, break type, inheritance flag, or following-section properties are invalid
- **THEN** the tool SHALL return a structured actionable error
- **AND** the live session SHALL remain unchanged

#### Scenario: AI mutation policy is enforced

- **WHEN** the tool is invoked in an AI-attributed session
- **THEN** revision preflight SHALL verify that the mutation produces supported tracked markup
- **AND** the live mutation SHALL use the same revision context

### Requirement: Refuse revision-fidelity violations before publication
Tracked mutation and comparison tools SHALL return structured fidelity failures without publishing candidate session state or writing output files.

#### Scenario: Broken edit preserves active state
- **WHEN** an edit preview fails revision fidelity
- **THEN** the active document, revision allocations and source file remain unchanged

#### Scenario: Compare refuses before writing output
- **WHEN** final comparison output fails revision fidelity
- **THEN** the tool returns structured diagnostics and writes no output

### Requirement: DOCX Document Properties Read Tool
The Safe-DOCX MCP server SHALL provide a read-only DOCX `get_document_properties`
tool that returns the core properties of the Core Properties part and the
extended properties of the Extended File Properties part, each part located
through the package relationships.

#### Scenario: Document properties are read from the related parts
- **WHEN** `get_document_properties` is called for a DOCX whose parts are related from `_rels/.rels`
- **THEN** the response SHALL list every core property (title, subject, creator, keywords, description, category, content_status, language, identifier, version, last_modified_by, revision, created, modified, last_printed) and extended property (application, app_version, company, manager, template) with its text, or null when absent
- **AND** it SHALL name the parts in `core_part` and `app_part`, null for a part the package does not have
- **AND** reading SHALL NOT change the package or the session's edit count

### Requirement: DOCX Document Properties Write Tool
The Safe-DOCX MCP server SHALL provide a DOCX `set_document_properties` tool
that sets or removes properties from a closed set: core title, subject,
creator, keywords, description, category, content_status, language,
last_modified_by, revision, created and modified, and extended application,
app_version, company, manager and template. A string SHALL set a property,
null SHALL remove its element, and an omitted key SHALL leave it unchanged.

#### Scenario: Properties are set and removed in place
- **GIVEN** a DOCX with core and extended property parts
- **WHEN** `set_document_properties` sets core and extended values and removes `application`
- **THEN** the parts SHALL hold the new values, `created` and `modified` with `xsi:type="dcterms:W3CDTF"`, and no `Application` element
- **AND** a value with XML markup characters SHALL be stored escaped and read back unchanged
- **AND** the response SHALL report `changed: true` with the previous and resulting properties

#### Scenario: Unknown content in the parts is preserved
- **GIVEN** property parts with elements and namespace declarations outside the closed set, and an extended-properties root written with a prefix
- **WHEN** `set_document_properties` changes one property
- **THEN** every other element, attribute and namespace declaration SHALL remain, and new elements SHALL use the part's existing prefixes
- **AND** no package part other than the changed property parts SHALL change

#### Scenario: Missing property parts are created with relationship and content type
- **GIVEN** a DOCX with no core or extended property part
- **WHEN** `set_document_properties` sets a core and an extended value
- **THEN** the package SHALL gain `docProps/core.xml` and `docProps/app.xml`, each with one package relationship of its type and one content-type override of its media type
- **AND** the saved package SHALL pass the package and schema checks and open again with the values set

#### Scenario: Matching values are a no-op
- **WHEN** `set_document_properties` is called with values the document already has, or removes properties it does not have
- **THEN** the response SHALL report `changed: false`
- **AND** no part SHALL be written and the session's edit count SHALL NOT change

#### Scenario: Invalid property values are refused before writing
- **WHEN** a date is not a W3CDTF date, revision is not a non-negative integer, app_version does not have the form XX.YYYY, a string is empty or holds a control character, a property is read-only or unknown, or no property is given
- **THEN** the server SHALL return a structured validation error
- **AND** the package SHALL remain unchanged

#### Scenario: Effective property writes appear in the save report
- **WHEN** `set_document_properties` changes a property and the session is saved
- **THEN** the save report's non-revision change manifest SHALL list the change and the parts it touched
- **AND** the saved clean and tracked outputs SHALL both carry the new properties

#### Scenario: Unsupported providers are rejected for document properties
- **WHEN** `get_document_properties` or `set_document_properties` targets ODT or Google Docs
- **THEN** the server SHALL return a structured unsupported-provider error
- **AND** SHALL NOT mutate the source

### Requirement: Provider-Aware Local Resolution for `.odt`

The MCP server SHALL treat `.odt` as a first-class local provider via a parallel
resolver lane, leaving the DOCX and Google Docs resolution paths unchanged. An
`OdfSession` SHALL be a member of the session union. A `.odt` `file_path` SHALL
auto-open an ODF session on first use (parity with `.docx`), and a `.odt` `file_path`
that resolves to an existing `OdfSession` SHALL reuse it. (Provider dispatch keys on
the `.odt` file extension for race-free, synchronous routing; reusing an open ODF
session via an aliased path whose spelling does not end in `.odt` is a Phase-2
refinement.) The `read_file`,
`replace_text`, `save`, `get_file_status`, and `close_file` tools SHALL service ODF
sessions, and later requirements MAY give other tools an ODF handler; every tool without
an ODF handler that is invoked against an ODF session (or a `.odt` `file_path`)
SHALL return an `UNSUPPORTED_FOR_ODF` error rather than running DOCX logic — enforced
by a provider-check chokepoint in the shared session resolver so unsupported tools
never reach DOCX-only fields. Genuinely unsupported extensions SHALL still return
`INVALID_FILE_TYPE`.

#### Scenario: [OPLR-01] Open a local `.odt`
- **WHEN** `open_document` (or any auto-opening tool) is called with a `.odt` path
- **THEN** an ODF session is created and a paragraph count / read result is returned

#### Scenario: [OPLR-02] Unsupported extensions still rejected
- **WHEN** a local-file tool is called with an unsupported extension (e.g. `.rtf`)
- **THEN** `INVALID_FILE_TYPE` is returned

#### Scenario: [OPLR-03] Supported tools route to the ODF handler
- **WHEN** `read_file` / `replace_text` / `save` / `get_file_status` / `close_file` is invoked against a path bound to an ODF session
- **THEN** the ODF handler services it and the DOCX/gdocs handlers are not invoked

#### Scenario: [OPLR-04] Unsupported tools are guarded for ODF
- **WHEN** a tool outside the ODF supported set (e.g. `format_layout`) is invoked against an ODF session
- **THEN** an `UNSUPPORTED_FOR_ODF` error is returned and no DOCX logic runs

#### Scenario: [OPLR-05] File-first `.odt` auto-opens
- **WHEN** `read_file` is called with a `.odt` path and no prior `open_document`
- **THEN** the ODF session is auto-opened and the read succeeds (DOCX resolver untouched)

### Requirement: Extended ODF Tool Support (`grep`, `insert_paragraph`)

The MCP server SHALL service `grep` and `insert_paragraph` for ODF sessions via the
provider-aware `.odt` lane, in addition to the Phase-1 tools (`read_file`, `replace_text`,
`save`, `get_file_status`, `close_file`). Both SHALL route to the ODF handler when the
`file_path` ends in `.odt` (or resolves to an existing `OdfSession`); the DOCX and Google
Docs paths SHALL remain unchanged, and every still-unsupported tool SHALL continue to return
`UNSUPPORTED_FOR_ODF`.

ODF `grep` SHALL operate in single-file session mode (a `.odt` `file_path`); multi-file
`file_paths` search remains a DOCX-lane capability. ODF paragraphs carry no list-label /
header context, so those fields SHALL be empty strings.

ODF `insert_paragraph` SHALL insert one or more `text:p` blocks before or after the anchor
paragraph (blank lines splitting `new_string` into separate paragraphs; single newlines
mapping to `text:line-break`), inheriting the anchor's paragraph style only when the anchor
is a body paragraph (never propagating a heading style). ODF paragraph IDs SHALL remain
stable within the session; inserted blocks SHALL receive monotonically allocated IDs.
The response SHALL retain `invalidates_paragraph_ids_after` and
`requires_reread_before_next_edit` with values `null` and `false`, respectively, as
specified in `preserve-odf-session-paragraph-ids`. Actual reopen renumbers stored order.

#### Scenario: [OPLR-06] `grep` searches an ODF session
- **WHEN** `grep` is invoked with a `.odt` `file_path` and a pattern
- **THEN** the ODF handler returns matches with paragraph IDs, 1-based indices, and context, and the DOCX/gdocs handlers are not invoked

#### Scenario: [OPLR-07] `insert_paragraph` inserts into an ODF session
- **WHEN** `insert_paragraph` is invoked with a `.odt` `file_path`, an anchor paragraph ID, and `new_string`
- **THEN** a new paragraph is inserted before/after the anchor, the response returns new session paragraph ID(s) with no existing IDs invalidated, and re-reading reflects the inserted text under the same retained IDs

#### Scenario: [OPLR-08] Still-unsupported tools remain guarded
- **WHEN** a tool outside the ODF supported set (e.g. `extract_revisions`) is invoked against a `.odt` path or ODF session
- **THEN** an `UNSUPPORTED_FOR_ODF` error is returned and no DOCX logic runs

### Requirement: ODF Comment Support (`add_comment`, `get_comments`)

The MCP server SHALL service `add_comment` and `get_comments` for ODF sessions via the
provider-aware `.odt` lane, in addition to the existing ODF tools. Both SHALL route to the ODF
handler when the `file_path` ends in `.odt` (or resolves to an existing `OdfSession`); the DOCX and
Google Docs paths SHALL remain unchanged, and every still-unsupported tool SHALL continue to return
`UNSUPPORTED_FOR_ODF`.

ODF `add_comment` SHALL insert an `office:annotation` carrying `dc:creator` (the required `author`),
`dc:date`, and a `text:p` comment body. When `anchor_text` is omitted the annotation SHALL bracket
the whole anchor paragraph; when `anchor_text` is provided the annotation SHALL bracket the matched
substring, returning `TEXT_NOT_FOUND` / `MULTIPLE_MATCHES` when the substring is absent or ambiguous
and `MATCH_SPANS_MULTIPLE_NODES` when the match crosses inline node boundaries. Inserting an
annotation SHALL NOT alter the document's session paragraph IDs.

ODF `get_comments` SHALL return every annotation in document order in the same shape as the DOCX
tool (`id`, `author`, `date`, `initials`, `text`, `anchored_paragraph_id`, `replies`), with
`replies` always empty for ODF. Comment **replies** are not supported for ODF: an `add_comment`
invocation carrying `parent_comment_id` against a `.odt` SHALL return `UNSUPPORTED_FOR_ODF`.

#### Scenario: [OPCM-01] `add_comment` annotates a whole ODF paragraph
- **WHEN** `add_comment` is invoked with a `.odt` `file_path`, a `target_paragraph_id`, an `author`, and `text` (no `anchor_text`)
- **THEN** the ODF handler inserts an `office:annotation` bracketing that paragraph and returns `mode: 'root'` with the anchor paragraph id, and the DOCX/gdocs handlers are not invoked

#### Scenario: [OPCM-02] `add_comment` annotates a substring via `anchor_text`
- **WHEN** `add_comment` is invoked with a `.odt` `file_path`, `target_paragraph_id`, `anchor_text`, `author`, and `text`
- **THEN** the annotation brackets the matched substring (`office:annotation` … `office:annotation-end`) and the response echoes the `anchor_text`

#### Scenario: [OPCM-03] `get_comments` returns ODF annotations
- **WHEN** `get_comments` is invoked with a `.odt` `file_path` after a comment has been added
- **THEN** the response lists the comment with its author, date, body text, and anchored paragraph id, and `replies` is empty

#### Scenario: [OPCM-04] Replies are unsupported for ODF
- **WHEN** `add_comment` is invoked with a `.odt` `file_path` and a `parent_comment_id`
- **THEN** an `UNSUPPORTED_FOR_ODF` error is returned and no DOCX logic runs

#### Scenario: [OPCM-05] Missing or ambiguous `anchor_text` is rejected
- **WHEN** `add_comment` is invoked with an `anchor_text` that is absent from (or matches multiple times in) the target paragraph
- **THEN** a `TEXT_NOT_FOUND` or `MULTIPLE_MATCHES` error is returned and no annotation is inserted

### Requirement: DOCX to ODT conversion tool (`convert_to_odt`)

The MCP server SHALL provide a `convert_to_odt` tool that converts a DOCX document to an
OpenDocument Text file using odf-core's native converter. The tool SHALL accept `file_path`
(resolving or auto-opening the DOCX session by canonical path), an optional `output_path`
(defaulting to the source path with an `.odt` extension), and `allow_overwrite`. The tool's
description SHALL state that conversion is semantic and intentionally lossy.

The tool SHALL refuse to write over the source document, SHALL refuse to overwrite an existing
output file unless `allow_overwrite` is set, SHALL validate the converted package with
`validateOdfArchiveSafety` before writing (refusing to write on failure), and SHALL reach odf-core
only through the lazy `loadOdfCore()` provider loader, returning a structured `ODF_UNAVAILABLE`
error when the provider cannot be loaded. On success it SHALL return the written path, bytes
written, and the converter's lossiness summary.

#### Scenario: [OCNV-01] convert_to_odt writes a valid .odt and reports lossiness
- **WHEN** `convert_to_odt` is invoked with the `file_path` of a `.docx` and an `output_path`
- **THEN** a valid `.odt` passing `validateOdfArchiveSafety` is written there and the response carries `output_path`, `bytes_written`, and the `lossiness` summary

#### Scenario: [OCNV-02] convert_to_odt defaults the output path to the source with .odt
- **WHEN** `convert_to_odt` is invoked without `output_path`
- **THEN** the output is written next to the source with the `.docx` extension replaced by `.odt` and the response echoes that path

#### Scenario: [OCNV-03] convert_to_odt refuses to overwrite without allow_overwrite
- **WHEN** `convert_to_odt` targets an existing output file without `allow_overwrite`
- **THEN** a structured error is returned, the file is untouched, and retrying with `allow_overwrite: true` succeeds

#### Scenario: [OCNV-04] convert_to_odt refuses to clobber the source document
- **WHEN** `convert_to_odt` is invoked with an `output_path` that resolves to the source document itself
- **THEN** a structured error is returned and the source file is untouched

#### Scenario: [OCNV-05] convert_to_odt returns ODF_UNAVAILABLE when the provider is missing
- **WHEN** `convert_to_odt` is invoked while `loadOdfCore()` resolves to null
- **THEN** the tool returns a structured `ODF_UNAVAILABLE` error instead of throwing

### Requirement: Nested field comment coordinates
The reader SHALL calculate inline comment coordinates with tolerant nested field
traversal across paragraphs in each story, ignoring text in any open field code
region. It SHALL isolate text boxes from the containing document story.

#### Scenario: nested field results do not shift inline comment markers
- **WHEN** read_file renders inline comments after a nested field
- **THEN** the markers SHALL wrap the intended visible text

#### Scenario: comment coordinate traversal spans paragraphs without crossing stories
- **WHEN** comment coordinates are indexed over multiple paragraphs and text boxes
- **THEN** field state SHALL persist within each story and remain isolated from other stories

### Requirement: Single-Call Body and Footnotes Retrieval in read_file

The server SHALL, when `read_file` is called with `include_footnotes=true` and
`format="json"`, return the full-fidelity footnote bodies alongside the body
content in the same call, without requiring a separate `get_footnotes` call and manual stitching.
For `format="json"`, the response SHALL include a document-wide TOP-LEVEL
`footnotes` array when the document has at least one renderable footnote, and
SHALL omit the field when it has none; each entry SHALL contain `id`, `display_number`,
`ref_paragraph_ids` (an ARRAY of the paragraph ids that reference the footnote),
and `paragraphs` (each with `text`, a run-formatting-preserving `tagged_text`,
and `style`). This top-level array SHALL NOT be inlined into `content[]`, so the
1:1 `content[]` index invariant is preserved. For backward compatibility the
server MAY also attach a lightweight per-node `footnotes` array
(`{id, display_number, text}`) to each anchoring paragraph node. For
`format="toon"`, the server SHALL append a trailing plain-text `#FOOTNOTES`
sidecar block, symmetric with the `#COMMENTS` block, when the document has at
least one renderable footnote, leaving the lines above it unchanged; with no
renderable footnote the TOON content SHALL be unchanged. `format="simple"`
content SHALL be unchanged by the parameter. Footnotes with an empty body or
`display_number` 0 SHALL be excluded. When `include_footnotes` is absent or
false, output SHALL be byte-identical to output produced without the parameter.
A footnote part that fails to load SHALL degrade to a `footnote_load_error`
metadata field and SHALL NOT fail the read. The parameter SHALL be a no-op for
Google Docs and ODT sessions.

#### Scenario: JSON top-level footnotes array

- **GIVEN** a document with at least one renderable footnote
- **WHEN** `read_file` is called with `format="json"` and `include_footnotes=true`
- **THEN** the response SHALL contain a top-level `footnotes` array
- **AND** each entry SHALL carry `id`, `display_number`, `ref_paragraph_ids` (array), and `paragraphs`
- **AND** the top-level `footnotes` SHALL NOT appear inside any `content[]` node

#### Scenario: multi-paragraph footnote body reported with node-level fidelity

- **GIVEN** a footnote whose body spans multiple paragraphs with bold/italic runs
- **WHEN** `read_file` is called with `format="json"` and `include_footnotes=true`
- **THEN** the footnote's `paragraphs` SHALL contain one entry per paragraph
- **AND** each entry's `tagged_text` SHALL preserve the run-level formatting tags

#### Scenario: toon FOOTNOTES sidecar

- **GIVEN** a document with at least one renderable footnote
- **WHEN** `read_file` is called with `format="toon"` and `include_footnotes=true`
- **THEN** the output SHALL end with a `#FOOTNOTES` block listing each renderable footnote

#### Scenario: default output is byte-identical

- **WHEN** `read_file` is called without `include_footnotes` and again with `include_footnotes=false`
- **THEN** both outputs SHALL be byte-identical to the output produced before the parameter existed
- **AND** no top-level `footnotes` field SHALL be present

#### Scenario: scale document enumerates every footnote

- **GIVEN** a document with over 100 footnotes
- **WHEN** `read_file` is called with `format="json"` and `include_footnotes=true`
- **THEN** the read SHALL exit cleanly with every renderable footnote represented in the top-level `footnotes` array

### Requirement: Compare surfaces can omit revision dates

Both compare CLIs SHALL accept `--no-date`, and the MCP `compare_documents`
tool SHALL accept `revision_date` (`'now'` default, `'none'`, or an ISO 8601
date-time) and echo the applied value. `--no-date` and `revision_date: 'none'`
SHALL produce the library `date: null` output, whose generated move-range start
markers keep the neutral date `1970-01-01T00:00:00Z`.

#### Scenario: Every compare surface can omit revision dates

- **GIVEN** a pair with replaced and reordered text
- **WHEN** it is compared with `--no-date` on both CLIs and `revision_date: 'none'` on the MCP tool
- **THEN** every output SHALL equal the library `date: null` output
- **AND** no revision the comparison generated SHALL carry a `w:date`, except the neutral date on generated move-range start markers
- **AND** revisions retained from an input SHALL keep their own `w:date`

#### Scenario: An invalid revision_date fails cleanly

- **GIVEN** the MCP `compare_documents` tool
- **WHEN** `revision_date` is neither `'now'`, `'none'` nor an ISO 8601 date-time
- **THEN** it SHALL fail with `INVALID_PARAMS` and write no output

### Requirement: ODF two-file `compare_documents` (tracked-changes redline)

The MCP server SHALL service `compare_documents` for ODF inputs in **two-file mode**
(`original_file_path` + `revised_file_path` both ending in `.odt`) via the provider-aware lane,
in addition to the existing ODF tools. The DOCX and Google Docs paths SHALL remain unchanged,
and every still-unsupported tool SHALL continue to return `UNSUPPORTED_FOR_ODF`.

Because two-file `compare_documents` carries no `file_path`, it SHALL dispatch to a stateless
ODF compare handler directly (NOT through the session-resolution chokepoint, which requires
`file_path`). The handler SHALL load both `.odt`s, produce a tracked-changes redline
`.odt` with `compareOdf`, write it to `save_to_local_path`, and return `mode: 'two_file'`,
`provider: 'odf'`,
`original_file_path`, `revised_file_path`, `saved_to`, `size_bytes`, `author`,
`granularity: 'inline'`, `stats: { insertions, deletions, modifications }`, and a `message`.
The response SHALL NOT carry `engine` or `reconstruction_mode`.

The stats and `message` SHALL follow "ODF two-file `compare_documents` reports inline
granularity": a whole-paragraph insertion or deletion counts one each, and each successfully emitted
modify pair counts once in `modifications`.

The ODF handler SHALL apply the same output-path safety as the DOCX tool: it SHALL reject when
`save_to_local_path` resolves to either source file, and SHALL enforce the write-path policy
before writing the redline.

ODF **session-mode** `compare_documents` (a `.odt` on `file_path`) is specified by "ODF
session-mode `compare_documents`"; tools still outside the ODF supported set SHALL continue to
return `UNSUPPORTED_FOR_ODF`.

#### Scenario: [OPCD-01] Two-file `.odt` compare produces a redline
- **WHEN** `compare_documents` is invoked with `.odt` `original_file_path` and `revised_file_path` that differ by whole paragraphs, plus `save_to_local_path`
- **THEN** the ODF handler writes a tracked-changes `.odt` to `save_to_local_path` and returns `mode: 'two_file'`, `granularity: 'inline'`, and non-zero `stats`, and the DOCX/gdocs handlers are not invoked

#### Scenario: [OPCD-02] Inserted and deleted paragraphs are counted
- **WHEN** the revised `.odt` adds one paragraph and removes a dissimilar one, so no modify pair forms
- **THEN** `stats.insertions` and `stats.deletions` are each at least 1 and `stats.modifications` is 0

#### Scenario: [OPCD-03] DOCX two-file compare is unchanged
- **WHEN** `compare_documents` is invoked with two `.docx` paths
- **THEN** the existing DOCX comparison runs and returns its DOCX response shape (including `package_base`), and no ODF logic runs

#### Scenario: [OPCD-04] Still-unsupported tools remain guarded for ODF sessions
- **WHEN** a tool outside the ODF supported set (e.g. `accept_changes`) is invoked against an open `.odt` session
- **THEN** an `UNSUPPORTED_FOR_ODF` error is returned and no DOCX logic runs

#### Scenario: [OPCD-05] The redline reopens with the changes preserved
- **WHEN** the redline `.odt` produced by a two-file compare is reloaded
- **THEN** its `text:tracked-changes` regions and in-body change markers are present, the unchanged paragraphs' visible text is preserved, and the package is mimetype-first STORED

#### Scenario: [OPCD-06] Output path may not overwrite a source
- **WHEN** `compare_documents` is invoked with `.odt` sources and a `save_to_local_path` that resolves to one of the source files
- **THEN** an error is returned and neither source file is overwritten

### Requirement: ODF session-mode `compare_documents` (redline a `.odt` session against its original)

The MCP server SHALL service `compare_documents` for a `.odt` `file_path` (session mode) by
dispatching through the standard ODF session-resolution lane (`dispatchOdf`), opening or reusing
the `.odt` session, and comparing the session's current edited state against the original document
the session was opened from. The original SHALL be the `content.xml` extracted from the session's
immutable open-time `originalBuffer` (via a freshly loaded archive — the live session archive is
stamped with edited content on save and SHALL NOT be used as the baseline source or mutated by
comparison), and the revised SHALL be the live session document's serialization. The comparison
SHALL use the same `compareOdf` engine as two-file mode and SHALL report the same granularity.

Mode precedence SHALL be two-file first for ALL providers: when both `original_file_path` and
`revised_file_path` are present, the request SHALL be handled in two-file mode (the stateless ODF
handler when an input is `.odt`, the DOCX tool otherwise) even if a `file_path` is also supplied.

The redline SHALL be packaged on the original package (valid because ODF session edit tools
currently mutate only `content.xml`) and written to `save_to_local_path` with the same output-path
safety as two-file mode: the server SHALL reject a `save_to_local_path` resolving to the session's
original file with no `allow_overwrite` escape, and SHALL enforce the write-path policy before
writing. Comparison SHALL NOT mutate the live session's document or archive (it MAY update
the session's access time): a subsequent `save` SHALL produce the edited document without
tracked-changes markup.

The response SHALL carry `mode: 'session'`, `provider: 'odf'`, `original_file_path`, `saved_to`,
`size_bytes`, `author`, `granularity: 'inline'`, `stats: { insertions, deletions,
modifications }`, a `message`, and the standard session-resolution metadata
(`session_resolution`, `resolved_file_path`, and `reused_session_context` when reused). The
response SHALL NOT carry `engine` or `reconstruction_mode`. A session with no edits SHALL succeed
with zero stats (an empty change set), not an error.

#### Scenario: [OPCS-01] Session edits produce a tracked-changes redline
- **WHEN** a `.odt` session has accumulated edits and `compare_documents` is invoked with that `file_path` plus `save_to_local_path`
- **THEN** a tracked-changes `.odt` is written to `save_to_local_path` and the response reports `mode: 'session'`, `provider: 'odf'`, `granularity: 'inline'`, and non-zero `stats`

#### Scenario: [OPCS-02] An unedited session produces an empty redline
- **WHEN** `compare_documents` is invoked on a freshly opened, unedited `.odt` session — including one whose content uses serialization-sensitive constructs (`text:s`, `text:tab`, `text:line-break`, `text:h`, entity-escaped text, `office:annotation`)
- **THEN** the call succeeds with `stats` of zero insertions, zero deletions, zero modifications, and no phantom changes appear in the output

#### Scenario: [OPCS-03] The session redline reopens with deleted content out-of-line
- **WHEN** the redline produced by a session-mode compare is reloaded
- **THEN** the revised (edited) text is present in the body and the deleted original text does not leak into the visible content

#### Scenario: [OPCS-04] Output path may not overwrite the session's original
- **WHEN** session-mode `compare_documents` is invoked with a `save_to_local_path` that resolves to the session's original file
- **THEN** an `OVERWRITE_BLOCKED` error is returned and the original file is untouched

#### Scenario: [OPCS-05] Session-resolution metadata is attached
- **WHEN** session-mode `compare_documents` opens a fresh `.odt` session, or reuses one created by a prior edit
- **THEN** the response carries `session_resolution: 'opened'` for the fresh path, or `session_resolution: 'reused'` plus `reused_session_context` for the reused path

#### Scenario: [OPCS-06] Comparison does not mutate the live session
- **WHEN** a session-mode compare runs and the session is subsequently saved
- **THEN** the saved document contains the session's edits and no tracked-changes markup

#### Scenario: [OPCS-07] Two-file mode keeps precedence over a stray `file_path`
- **WHEN** `compare_documents` is invoked with two `.docx` input paths and a stray `.odt` `file_path`
- **THEN** the DOCX two-file comparison runs and no ODF session is opened

### Requirement: ODF two-file `compare_documents` reports inline granularity

The ODF two-file `compare_documents` handler SHALL report `granularity: 'inline'` and the
`compareOdf` stats, whose three counters are defined in "ODF intra-paragraph comparison": each
successfully modified paragraph pair counts once in `modifications`, each inline span inside
it counts once in `insertions` or `deletions`, and each whole inserted or deleted paragraph
counts once, even where consecutive deleted paragraphs share one tracked-change region. The
`message` SHALL state that per-paragraph rule; it SHALL NOT claim that a modified paragraph
counts as one deletion plus one insertion, or that counts run higher than the DOCX path. (The
shipped message calls these counts "changed-regions"; the per-paragraph rule it then states is
the contract.)

All other two-file surface behavior (dispatch, output-path safety, DOCX path untouched) SHALL be
unchanged.

#### Scenario: [OPDI-01] Two-file `.odt` compare reports inline granularity and meaningful modifications
- **WHEN** `compare_documents` runs on two `.odt`s where one paragraph has a one-word edit, and that paragraph forms a modify pair whose spans map cleanly onto the document
- **THEN** the response carries `granularity: 'inline'` and `stats.modifications` of at least 1

#### Scenario: [OPDI-02] Whole-paragraph-only diffs still report zero modifications
- **WHEN** `compare_documents` runs on two `.odt`s that differ only by added and removed paragraphs (no similar pair)
- **THEN** `stats.modifications` is 0 while `stats.insertions`/`stats.deletions` count the changed paragraphs

### Requirement: get_footnotes Tool
The `get_footnotes` MCP tool SHALL return all footnotes with their IDs, display numbers, text, and anchored paragraph IDs.

#### Scenario: read all footnotes
- **GIVEN** a document with 2 footnotes
- **WHEN** `get_footnotes` is called
- **THEN** the response SHALL include 2 footnote entries with id, display_number, text, and anchored_paragraph_id

#### Scenario: empty document returns empty array
- **GIVEN** a document with no footnotes
- **WHEN** `get_footnotes` is called
- **THEN** the response SHALL include an empty footnotes array

### Requirement: add_footnote Tool
The `add_footnote` MCP tool SHALL create a footnote anchored to a target paragraph with optional text positioning.

#### Scenario: add footnote successfully
- **GIVEN** a document and the ID of one of its paragraphs
- **WHEN** `add_footnote` is called with target_paragraph_id and text
- **THEN** the response SHALL include the allocated `note_id` and the document's `file_path`

#### Scenario: error when anchor paragraph not found
- **WHEN** `add_footnote` is called with a non-existent target_paragraph_id
- **THEN** the response SHALL have error code `ANCHOR_NOT_FOUND`

#### Scenario: error when after_text not found
- **WHEN** `add_footnote` is called with after_text that does not exist in the paragraph
- **THEN** the response SHALL have error code `TEXT_NOT_FOUND`

### Requirement: update_footnote Tool
The `update_footnote` MCP tool SHALL update the text content of an existing footnote.

#### Scenario: update footnote successfully
- **GIVEN** a document with a footnote
- **WHEN** `update_footnote` is called with note_id and new_text
- **THEN** the response SHALL confirm success
- **AND** a subsequent `get_footnotes` SHALL return the new text

#### Scenario: update_footnote errors when the note is not found
- **WHEN** `update_footnote` is called with a non-existent note_id
- **THEN** the response SHALL have error code `NOTE_NOT_FOUND`

### Requirement: delete_footnote Tool
The `delete_footnote` MCP tool SHALL remove a footnote and its reference from the document.

#### Scenario: delete footnote successfully
- **GIVEN** a document with a footnote
- **WHEN** `delete_footnote` is called with note_id
- **THEN** the response SHALL confirm success

#### Scenario: delete_footnote errors when the note is not found
- **WHEN** `delete_footnote` is called with a non-existent note_id
- **THEN** the response SHALL have error code `NOTE_NOT_FOUND`

#### Scenario: error when deleting reserved type
- **WHEN** `delete_footnote` is called for a reserved footnote (separator/continuationSeparator)
- **THEN** the response SHALL have error code `RESERVED_TYPE`

### Requirement: Inline Footnote Markers in read_file
The `read_file` output SHALL show `[^N]` markers where footnote references appear in paragraph text.

#### Scenario: markers present in document view
- **GIVEN** a document with footnote references in paragraphs
- **WHEN** `read_file` is called
- **THEN** the output SHALL include `[^N]` tokens at the reference positions

#### Scenario: markers absent from edit matching
- **GIVEN** a paragraph containing a footnote reference
- **WHEN** `replace_text` is called on that paragraph
- **THEN** the matching SHALL NOT include `[^N]` markers in the searchable text

### Requirement: Comment Deletion Tool
The Safe-Docx MCP server SHALL provide a `delete_comment` tool that removes a comment
(and all its descendants, if any) from the document.

#### Scenario: delete comment successfully
- **GIVEN** a document with a comment (ID N) and no replies
- **WHEN** `delete_comment` is called with `comment_id` N
- **THEN** the response SHALL include `comment_id` and `resolved_file_path`
- **AND** `success` SHALL be true
- **AND** subsequent `get_comments` SHALL NOT include the deleted comment

#### Scenario: delete comment with replies cascades
- **GIVEN** a root comment with threaded replies (possibly multi-level)
- **WHEN** `delete_comment` is called with the root comment's ID
- **THEN** the root comment AND all descendant replies SHALL be removed
- **AND** subsequent `get_comments` SHALL return neither parent nor any descendants

#### Scenario: delete a single leaf reply
- **GIVEN** a root comment with a reply
- **WHEN** `delete_comment` is called with the reply's ID
- **THEN** only the reply SHALL be removed
- **AND** the parent comment SHALL remain with an empty replies array

#### Scenario: delete a non-leaf reply cascades to descendants
- **GIVEN** a root comment with a reply that itself has a nested reply
- **WHEN** `delete_comment` is called with the middle reply's ID
- **THEN** the middle reply AND its nested reply SHALL be removed
- **AND** the root comment SHALL remain intact

#### Scenario: missing comment_id returns error
- **WHEN** `delete_comment` is called without `comment_id`
- **THEN** the response SHALL be a `MISSING_PARAMETER` error

#### Scenario: comment not found returns error
- **WHEN** `delete_comment` is called with a `comment_id` that does not exist
- **THEN** the response SHALL be a `COMMENT_NOT_FOUND` error

#### Scenario: delete_comment resolves its session from file_path
- **WHEN** `delete_comment` is called with `file_path`
- **THEN** the server SHALL resolve the session for that file per the file-first resolution rules
- **AND** the response SHALL include `resolved_file_path`

#### Scenario: missing file_path returns error
- **WHEN** `delete_comment` is called without `file_path`
- **THEN** the response SHALL be a `MISSING_FILE_PATH` error


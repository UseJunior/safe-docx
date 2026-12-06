# docx-primitives Specification

## Purpose
Define behavior guarantees for the docx-primitives-ts library: deterministic text matching with fallback modes, list label extraction, semantic tag handling, OOXML layout mutations, XML round-trip fidelity, and paragraph bookmark identity.
## Requirements
### Requirement: Unique Substring Matching with Fallback Modes
The matching engine SHALL find a unique substring match in paragraph text using a prioritized chain of fallback modes: exact → quote_normalized → flexible_whitespace → quote_optional.

#### Scenario: exact match found for literal substring
- **GIVEN** paragraph text containing the needle as a literal substring exactly once
- **WHEN** `findUniqueSubstringMatch` is called
- **THEN** the result SHALL have status `unique` and mode `exact`
- **AND** `matchedText` SHALL equal the needle verbatim

#### Scenario: not_found when needle is absent
- **WHEN** `findUniqueSubstringMatch` is called with a needle not present in any fallback mode
- **THEN** the result SHALL have status `not_found`

#### Scenario: multiple when needle appears more than once
- **GIVEN** paragraph text containing the needle more than once
- **WHEN** `findUniqueSubstringMatch` is called
- **THEN** the result SHALL have status `multiple` with an accurate `matchCount`

#### Scenario: not_found for empty needle
- **WHEN** `findUniqueSubstringMatch` is called with an empty string needle
- **THEN** the result SHALL have status `not_found`

#### Scenario: quote_normalized matches curly quotes against straight quotes
- **GIVEN** paragraph text containing curly double or single quotes
- **WHEN** the needle uses straight quote equivalents and no exact match exists
- **THEN** the result SHALL have status `unique` and mode `quote_normalized`

#### Scenario: exact mode preferred over quote_normalized when both match
- **GIVEN** paragraph text that matches the needle exactly AND via quote normalization
- **WHEN** `findUniqueSubstringMatch` is called
- **THEN** the result SHALL have mode `exact`

#### Scenario: flexible_whitespace matches across spacing variance
- **GIVEN** paragraph text with extra spaces, tabs, or newlines between words
- **WHEN** the needle uses single-space equivalents and no higher-priority mode matches uniquely
- **THEN** the result SHALL have status `unique` and mode `flexible_whitespace`

#### Scenario: quote_optional matches quoted and unquoted term references
- **GIVEN** paragraph text containing quoted terms
- **WHEN** the needle omits the quotes and no higher-priority mode matches uniquely
- **THEN** the result SHALL have status `unique` and mode `quote_optional`

### Requirement: List Label Extraction and Stripping
The list label engine SHALL detect and extract structured list labels from paragraph text, supporting letter, roman, number, section, article, and numbered heading patterns.

#### Scenario: extract parenthesized letter labels
- **GIVEN** paragraph text starting with a parenthesized letter like `(a)` or `(A)`
- **WHEN** `extractListLabel` is called
- **THEN** the result SHALL have `label_type` of `LETTER` and the full label including parentheses

#### Scenario: single-char roman-like letters classified as LETTER not ROMAN
- **GIVEN** paragraph text starting with `(i)` or `(v)`
- **WHEN** `extractListLabel` is called
- **THEN** the result SHALL have `label_type` of `LETTER`

#### Scenario: extract multi-char roman numeral labels
- **GIVEN** paragraph text starting with a multi-character roman numeral like `(ii)`, `(iv)`, `(xiii)`
- **WHEN** `extractListLabel` is called
- **THEN** the result SHALL have `label_type` of `ROMAN`

#### Scenario: extract section labels with sub-paragraph support
- **GIVEN** paragraph text starting with `Section 1`, `Section 1.2`, or `Section 3.1(a)`
- **WHEN** `extractListLabel` is called
- **THEN** the result SHALL have `label_type` of `SECTION` with the full section reference
- **AND** matching SHALL be case-insensitive

#### Scenario: extract article labels with roman numeral support
- **GIVEN** paragraph text starting with `Article 1` or `Article IV`
- **WHEN** `extractListLabel` is called
- **THEN** the result SHALL have `label_type` of `ARTICLE`
- **AND** matching SHALL be case-insensitive

#### Scenario: extract numbered heading labels
- **GIVEN** paragraph text starting with `1.`, `1.1`, or `2.3.1` followed by a space
- **WHEN** `extractListLabel` is called
- **THEN** the result SHALL have `label_type` of `NUMBERED_HEADING`

#### Scenario: null label for plain text without list patterns
- **GIVEN** paragraph text without any recognized list label pattern
- **WHEN** `extractListLabel` is called
- **THEN** `label` and `label_type` SHALL be `null`

#### Scenario: stripListLabel removes label and leading whitespace
- **GIVEN** paragraph text with a recognized list label
- **WHEN** `stripListLabel` is called
- **THEN** the result SHALL contain `stripped_text` with the label and leading whitespace removed
- **AND** `result.label` SHALL contain the extracted label

### Requirement: Semantic Tag Emission and Stripping
The semantic tag engine SHALL emit/strip `<highlighting>` and `<font>` tags for formatting visibility and support `stripAllInlineTags` for removing all known inline tags.

#### Scenario: strip highlight tags leaves content intact
- **GIVEN** text containing `<highlighting>` tags
- **WHEN** `stripHighlightTags` is called
- **THEN** the tag wrappers SHALL be removed and the inner content preserved

### Requirement: OOXML Layout Mutations
The layout engine SHALL perform deterministic OOXML mutations for paragraph spacing, table row height, and table cell padding, creating missing container elements as needed.

#### Scenario: setParagraphSpacing creates missing pPr and spacing containers
- **GIVEN** a paragraph element without `w:pPr` or `w:spacing` children
- **WHEN** `setParagraphSpacing` is called with `beforeTwips`, `afterTwips`, `lineTwips`, and `lineRule`
- **THEN** the engine SHALL create `w:pPr` and `w:spacing` elements
- **AND** SHALL set the requested attributes in twip units

#### Scenario: setParagraphSpacing preserves unrelated formatting nodes
- **GIVEN** a paragraph with existing `w:pPr` children (e.g., `w:jc` for justification)
- **WHEN** `setParagraphSpacing` is called
- **THEN** existing `w:pPr` children SHALL be preserved
- **AND** a `w:spacing` element SHALL be added or updated

#### Scenario: setTableRowHeight reports missing indexes
- **WHEN** `setTableRowHeight` is called with table or row indexes that do not exist in the document
- **THEN** the result SHALL report `missingTableIndexes` and `missingRowIndexes`
- **AND** SHALL only apply mutations to existing rows

#### Scenario: setTableCellPadding creates tcPr and tcMar containers
- **GIVEN** a table cell without `w:tcPr` or `w:tcMar` children
- **WHEN** `setTableCellPadding` is called with directional padding values
- **THEN** the engine SHALL create the container elements and set padding in `dxa` units
- **AND** untargeted cells SHALL NOT be modified

### Requirement: XML Round-Trip Fidelity
The XML engine SHALL parse and serialize OOXML without data loss, preserving elements, attributes, namespaces, and text content through round-trips.

#### Scenario: parse and serialize preserves element structure
- **WHEN** valid XML is parsed and immediately serialized
- **THEN** the output SHALL contain all original elements, attributes, and text content

#### Scenario: namespaced XML preserved through round-trip
- **GIVEN** XML using OOXML namespaces (e.g., `w:document`, `w:body`)
- **WHEN** the XML is parsed and serialized
- **THEN** namespace prefixes and URIs SHALL be preserved

#### Scenario: textContent returns concatenated text of nested elements
- **GIVEN** an element containing nested child elements with text
- **WHEN** `textContent` is called
- **THEN** the result SHALL be the concatenated text content of all descendants

#### Scenario: textContent returns empty string for null or undefined input
- **WHEN** `textContent` is called with `null` or `undefined`
- **THEN** the result SHALL be an empty string

### Requirement: WML Conformance-Class Gate at Load
`DocxDocument.load` SHALL refuse a package whose main document root element is in the ISO/IEC 29500 Strict WordprocessingML namespace (`http://purl.oclc.org/ooxml/wordprocessingml/main`) by throwing `UnsupportedConformanceClassError` (code `UNSUPPORTED_CONFORMANCE_CLASS`) whose message names the conformance class. Strict consumption is out of scope; the gate exists so a Strict document is never read as empty text.

#### Scenario: [SDX-CONF-01] Loading a WML Strict package throws a typed conformance-class error
- **GIVEN** a package whose `word/document.xml` root element is in the Strict WordprocessingML namespace
- **WHEN** `DocxDocument.load` is called
- **THEN** it SHALL reject with `UnsupportedConformanceClassError`
- **AND** the error SHALL carry code `UNSUPPORTED_CONFORMANCE_CLASS`, `conformanceClass: 'strict'`, the Strict namespace URI, a message naming "WML Strict", and a hint on re-saving as Transitional

#### Scenario: [SDX-CONF-02] A Transitional control package loads and reads its body text
- **GIVEN** the same package in the Transitional namespace, including one that merely declares the Strict URI as an unused prefix
- **WHEN** it is loaded and rendered as plain text
- **THEN** loading SHALL succeed and the body text SHALL be present

### Requirement: Paragraph Bookmark Identity
The bookmark engine SHALL mint and persist stable `_bk_*` identifiers for paragraphs, ensuring unique addressability and idempotent allocation. Newly minted identifiers SHALL use 10 lowercase hexadecimal characters. Existing `_bk_*` identifiers, including the prior 12-hex form, SHALL remain canonical and resolvable.

#### Scenario: insertParagraphBookmarks mints IDs matching expected pattern
- **WHEN** `insertParagraphBookmarks` is called on a document with paragraphs lacking bookmarks
- **THEN** each paragraph SHALL receive a `_bk_*` identifier matching the pattern `_bk_[0-9a-f]{10}`

#### Scenario: Legacy identifiers remain canonical
- **GIVEN** a paragraph carrying a previously minted 12-hex `_bk_*` bookmark
- **WHEN** the document is reopened and paragraph bookmarks are allocated
- **THEN** the existing bookmark SHALL remain unchanged and resolvable

#### Scenario: getParagraphBookmarkId retrieves minted ID
- **GIVEN** a paragraph with a previously minted `_bk_*` bookmark
- **WHEN** `getParagraphBookmarkId` is called
- **THEN** the result SHALL return the stable identifier

### Requirement: Comparator Round-Trip Semantic Invariants

The comparator SHALL enforce semantic round-trip invariants using the package read-text surface and structural diagnostics.

#### Scenario: Accept-all and reject-all preserve semantic read-text parity
- **GIVEN** a comparison output document with tracked changes
- **WHEN** `Accept All` is applied to the output
- **THEN** the read-text output SHALL match the revised input document
- **AND** when `Reject All` is applied, the read-text output SHALL match the original input document

#### Scenario: Structural diagnostics remain equivalent across round-trip projections
- **GIVEN** a comparison output document with numbering, notes, and bookmarks
- **WHEN** `Accept All` and `Reject All` projections are computed
- **THEN** numbering, footnote/endnote, and bookmark integrity diagnostics SHALL remain equivalent to the revised and original baselines respectively

### Requirement: Inplace Bookmark Safety Uses Semantic Parity

The inplace reconstruction safety gate SHALL compare bookmark semantics rather than strict bookmark ID identity.

#### Scenario: Inplace remains valid when bookmark IDs are remapped but semantics are preserved
- **GIVEN** a corpus pair where bookmark IDs may differ after reconstruction
- **WHEN** bookmark names, bookmark-reference targets, unresolved-reference sets, and start/end integrity diagnostics match
- **THEN** inplace reconstruction SHALL be accepted
- **AND** the comparator SHALL NOT downgrade to rebuild mode for bookmark-ID mismatch alone

#### Scenario: Inplace downgrades when semantic bookmark parity fails
- **GIVEN** a corpus pair where round-trip checks fail
- **WHEN** semantic bookmark parity or other round-trip safety checks do not hold
- **THEN** the comparator SHALL downgrade from inplace to rebuild mode
- **AND** the fallback reason SHALL be `round_trip_safety_check_failed`

### Requirement: Inplace Paragraph-Boundary Bookmark Preservation

When inplace reconstruction creates paragraphs for deleted or moved-source atoms, paragraph-boundary bookmark markers SHALL be preserved.

#### Scenario: Created inplace paragraphs retain bookmark boundary markers
- **GIVEN** source paragraphs that contain boundary `w:bookmarkStart` and `w:bookmarkEnd` markers
- **WHEN** inplace reconstruction emits created paragraphs for deleted or moved-source content
- **THEN** leading and trailing bookmark markers SHALL be preserved in the created output paragraphs
- **AND** bookmark start/end integrity diagnostics SHALL remain valid after reconstruction

### Requirement: Tracked Change Acceptance Engine
The docx-primitives library SHALL programmatically accept all tracked changes in OOXML document body content, resolving each revision type into its accepted state.

#### Scenario: accept insertions by unwrapping w:ins wrappers
- **GIVEN** a document body containing `w:ins` elements wrapping inserted content
- **WHEN** the acceptance engine processes the document
- **THEN** all `w:ins` wrapper elements SHALL be removed
- **AND** their child content SHALL be promoted to the parent element in place

#### Scenario: accept deletions by removing w:del elements and content
- **GIVEN** a document body containing `w:del` elements wrapping deleted content
- **WHEN** the acceptance engine processes the document
- **THEN** all `w:del` elements and their children SHALL be removed entirely

#### Scenario: accept property changes by removing change records
- **GIVEN** a document body containing property change records (`w:rPrChange`, `w:pPrChange`, `w:sectPrChange`, `w:tblPrChange`, `w:trPrChange`, `w:tcPrChange`)
- **WHEN** the acceptance engine processes the document
- **THEN** the change record elements SHALL be removed
- **AND** the current formatting properties SHALL be preserved

#### Scenario: accept moves by keeping destination and removing source
- **GIVEN** a document body containing `w:moveFrom` and `w:moveTo` pairs
- **WHEN** the acceptance engine processes the document
- **THEN** `w:moveFrom` elements and their children SHALL be removed
- **AND** `w:moveTo` wrapper elements SHALL be removed with child content promoted to the parent

#### Scenario: bottom-up processing resolves nested revisions
- **GIVEN** nested tracked changes (e.g., a `w:del` inside a `w:ins`)
- **WHEN** the acceptance engine processes the document
- **THEN** inner revisions SHALL be resolved before outer revisions
- **AND** no orphaned elements SHALL remain

#### Scenario: orphaned moves handled with safe fallback
- **GIVEN** a `w:moveFrom` without a corresponding `w:moveTo` (or vice versa)
- **WHEN** the acceptance engine processes the document
- **THEN** orphaned `w:moveFrom` SHALL be treated as `w:del` (removed)
- **AND** orphaned `w:moveTo` SHALL be treated as `w:ins` (unwrapped)

### Requirement: Run Merging with Safety Barriers
The docx-primitives library SHALL merge adjacent format-identical runs to reduce XML fragmentation, while enforcing safety barriers that prevent merges across structural boundaries.

#### Scenario: merge adjacent runs with equivalent formatting
- **GIVEN** a paragraph containing adjacent runs with identical effective run properties
- **WHEN** `merge_runs` is called
- **THEN** the adjacent runs SHALL be consolidated into a single run
- **AND** the merged run SHALL preserve the original visible text and formatting

#### Scenario: never merge across field boundaries
- **GIVEN** a paragraph containing runs separated by `fldChar` or `instrText` elements
- **WHEN** `merge_runs` is called
- **THEN** the runs SHALL NOT be merged across the field boundary
- **AND** field structure SHALL remain intact

#### Scenario: never merge across comment range boundaries
- **GIVEN** a paragraph containing runs separated by `commentRangeStart` or `commentRangeEnd` markers
- **WHEN** `merge_runs` is called
- **THEN** the runs SHALL NOT be merged across comment range boundaries

#### Scenario: never merge across bookmark boundaries
- **GIVEN** a paragraph containing runs separated by `bookmarkStart` or `bookmarkEnd` markers
- **WHEN** `merge_runs` is called
- **THEN** the runs SHALL NOT be merged across bookmark boundaries

#### Scenario: never merge across tracked-change wrapper boundaries
- **GIVEN** a paragraph containing runs inside different tracked-change wrappers (`w:ins`, `w:del`, `w:moveFrom`, `w:moveTo`)
- **WHEN** `merge_runs` is called
- **THEN** runs in different tracked-change wrappers SHALL NOT be merged

### Requirement: Redline Simplification with Author Constraint
The docx-primitives library SHALL consolidate adjacent tracked-change wrappers of the same type and author to reduce XML verbosity, without altering document semantics.

#### Scenario: merge adjacent same-author same-type tracked-change wrappers
- **GIVEN** adjacent `w:ins` (or `w:del`) wrappers attributed to the same author
- **WHEN** `simplify_redlines` is called
- **THEN** the adjacent wrappers SHALL be consolidated into a single wrapper
- **AND** the merged wrapper SHALL preserve all child content

#### Scenario: never merge wrappers from different authors
- **GIVEN** adjacent tracked-change wrappers attributed to different authors
- **WHEN** `simplify_redlines` is called
- **THEN** the wrappers SHALL NOT be merged
- **AND** author attribution SHALL be preserved

#### Scenario: never merge across different change types
- **GIVEN** adjacent tracked-change wrappers of different types (e.g., `w:ins` followed by `w:del`)
- **WHEN** `simplify_redlines` is called
- **THEN** the wrappers SHALL NOT be merged

### Requirement: Table Context in Document View

The document view pipeline SHALL derive table structure context for each paragraph inside a body-level table. The `TableContext` type SHALL include: `table_id` (body-level index string like `_tbl_0`), `table_index` (0-based), `row_index`, `col_index` (grid-aware, accounting for `gridSpan`), `col_header` (text from header row), `total_rows`, `total_cols`, `is_header_row` (true for row index 0), `para_in_cell`, and `cell_para_count`.

Table context derivation SHALL use ancestor-based DOM walking from each paragraph to find the enclosing `w:tc`, `w:tr`, and `w:tbl` elements. Only body-level tables (direct children of `w:body`) SHALL be indexed. Paragraphs inside nested tables SHALL receive the context of their enclosing body-level table cell.

The paragraph set and ordering produced by `buildDocumentView()` SHALL remain identical to the existing `getParagraphs()` traversal. Empty table cell paragraphs SHALL be preserved (not skipped) to maintain structural completeness.

#### Scenario: [SDX-TABLE-01] Simple table produces correct table context
- **WHEN** a document contains a 2-row x 3-column table
- **THEN** each cell paragraph has `table_context` with correct `row_index`, `col_index`, `total_rows`, `total_cols`, and `is_header_row`

#### Scenario: [SDX-TABLE-02] gridSpan produces grid-aware column indices
- **WHEN** a table cell has `w:gridSpan val="2"`
- **THEN** subsequent cells in the row have `col_index` offset by the span value

#### Scenario: [SDX-TABLE-03] Tracked-change wrapped rows are included
- **WHEN** a `w:tr` element is wrapped in `w:ins`
- **THEN** paragraphs in the wrapped row receive table context with the correct `row_index`

#### Scenario: [SDX-TABLE-04] Nested table paragraphs get outer cell context
- **WHEN** a cell contains a nested `w:tbl`
- **THEN** paragraphs inside the nested table receive the context of the outer body-level table cell

#### Scenario: [SDX-TABLE-05] Empty cells are preserved
- **WHEN** a table cell contains only an empty `w:p`
- **THEN** the empty paragraph is included in document view nodes with `table_context` set

### Requirement: Table-Aware Toon Rendering

`renderToon()` SHALL emit `#TABLE` and `#END_TABLE` structural markers around table content. The `#TABLE` marker format SHALL be: `#TABLE {table_id} | {rows} rows × {cols} cols`. Column headers are NOT repeated in the marker — they appear exactly once in the `th(0,N)` data rows which carry editable `_bk_*` IDs. The `#END_TABLE` marker SHALL be emitted when leaving a table.

Table cell paragraphs SHALL use `th(row,col)` (header row) or `td(row,col)` (data rows) in the style column instead of the paragraph style.

`formatToonDataLine()` SHALL be exported as a standalone helper for per-node rendering with table-aware styles.

#### Scenario: [SDX-TABLE-06] Toon output includes table markers
- **WHEN** `renderToon()` is called with nodes containing `table_context`
- **THEN** `#TABLE` appears before the first table node and `#END_TABLE` after the last

#### Scenario: [SDX-TABLE-07] Style column uses th/td notation
- **WHEN** a node has `table_context` with `is_header_row=true`
- **THEN** the style column shows `th(row_index,col_index)` instead of the paragraph style

### Requirement: Shared DOM Helpers

`isW()` and `getDirectChildrenByName()` SHALL be exported from `dom-helpers.ts` for namespace-aware element checks and direct-child queries across primitives modules.

#### Scenario: [SDX-TABLE-08] isW checks namespace and localName
- **WHEN** `isW(el, 'tbl')` is called on a WordprocessingML element
- **THEN** it returns true only if the element has the correct namespace URI and local name

### Requirement: Evidence-backed paragraph merge formatting

Accept and Reject paragraph-mark resolution SHALL treat paragraph-break removal and surviving paragraph formatting as separately verified concerns. Changes to the formatting-selection rule SHALL be supported by a documented decision table and conformance evidence, with independent reader measurements and their limitations recorded. A paragraph SHALL NOT be deleted solely because all of its run content disappears under projection.

#### Scenario: Merge formatting differs from the existing following-mark assumption

- **GIVEN** a tracked paragraph break whose measured formatting differs from the existing following-paragraph rule
- **WHEN** a replacement rule is implemented
- **THEN** the affected content-survival cases SHALL have regression tests in core and comparison projections
- **AND** the rule SHALL NOT be generalized to unmeasured cases solely to make a reader test pass

#### Scenario: Untracked empty paragraph remains

- **GIVEN** all run content disappears under projection but the paragraph mark is not removed in that projection
- **WHEN** Accept or Reject resolves the revisions
- **THEN** the paragraph SHALL remain, including its applicable formatting

#### Scenario: Selective merge retains following pending property history

- **GIVEN** the leading formatting owner has no property history and the following paragraph carries another author's pending property revisions
- **WHEN** only the paragraph break author's revisions are accepted or rejected
- **THEN** the following author's pending property history SHALL remain unresolved on the merged paragraph
- **AND** selected property revisions SHALL resolve before merged formatting is chosen in unfiltered Reject projections

#### Scenario: Reader evidence does not establish Word behavior

- **GIVEN** a projection has been checked only in LibreOffice
- **WHEN** the repair's evidence is reported
- **THEN** Word projection behavior SHALL remain explicitly unverified
- **AND** any unresolved normative or reader conflict SHALL block a claimed general formatting correction

### Requirement: Rectangular body-level table rows are structurally editable

The docx-primitives library SHALL insert a row before or after the body-level
table row identified by an anchored paragraph and SHALL delete an identified
row. Before allocating revision IDs or mutating the DOM, it SHALL validate the
complete target table as rectangular and unmerged, with direct rows/cells,
trailing direct cell paragraphs, and no unsupported topology revisions.
Unsupported or malformed topology SHALL fail transactionally with a typed
diagnostic containing the anchor, table/row/cell coordinate, and feature.

#### Scenario: [SDX-TABLEROW-01] clean insertion uses an anchored formatting shell
- **GIVEN** an anchored paragraph in an admitted body-level table row
- **WHEN** a caller inserts a row before or after it with one text value per grid column
- **THEN** the new row SHALL occupy the requested position and contain the supplied text
- **AND** its row, cell, paragraph, and run formatting SHALL use the explicit safe-property subset defined by the design
- **AND** each new cell SHALL end in one direct `w:p` with a fresh deterministic bookmark
- **AND** the result SHALL return `{ rowIndex, cellParagraphIds }` so another insertion can target the new row
- **AND** unrelated table content SHALL remain unchanged

#### Scenario: [SDX-TABLEROW-02] inserted rows do not duplicate authored content or semantic properties
- **GIVEN** an admitted anchor row carrying bookmarks and formatting properties that the safe-shell contract excludes
- **WHEN** a row is inserted from that row's formatting shell
- **THEN** source bookmarks, fields, comments, drawings, content controls, authored blocks, and revision records SHALL not be copied
- **AND** `cnfStyle`, `tblHeader`, `hidden`, `divId`, `hideMark`, `numPr`, and section/revision properties SHALL not be copied
- **AND** the output bookmark inventory SHALL remain valid

#### Scenario: [SDX-TABLEROW-03] clean deletion preserves table and range validity
- **GIVEN** an admitted table with at least two direct rows
- **WHEN** a caller deletes the row identified by an anchored paragraph
- **THEN** exactly that row SHALL be removed while grid columns and other rows remain unchanged
- **AND** every removed paragraph anchor SHALL become unresolvable
- **AND** a range with exactly one endpoint in the removed row SHALL have its surviving endpoint removed
- **AND** deleting the final direct row SHALL fail before mutation

### Requirement: Ambiguous table topology fails closed

Row operations SHALL reject `w:gridSpan`, `w:vMerge`, `w:gridBefore`,
`w:gridAfter`, nested tables, `w:tblPrEx`, wrapped row/cell containers,
heterogeneous direct occupancy, missing trailing cell paragraphs, and topology
revision records. Ordinary content revisions and row-level markers SHALL remain
admissible; phase one SHALL reject tracked deletion of a row already marked
inserted or deleted. Failed tracked operations SHALL leave both serialized XML
and `ctx.idState.nextId` unchanged.

#### Scenario: [SDX-TABLEROW-07] merge, wrapper, and nested-table guards are table-wide
- **GIVEN** a target table containing a span, vertical merge, row offset, nested table, `w:tblPrEx`, or wrapped row/cell anywhere
- **WHEN** insertion or deletion is requested against any row in that table
- **THEN** the operation SHALL fail before mutation
- **AND** `SafeDocxError` code SHALL be `UNSUPPORTED_EDIT`
- **AND** its detail SHALL identify the unsupported feature and row/cell or child coordinate

#### Scenario: [SDX-TABLEROW-08] malformed and topology-revised tables are transactional
- **GIVEN** heterogeneous occupancy, a cell not ending in a direct paragraph, a topology revision, an invalid value count, or final-row deletion
- **WHEN** insertion or deletion is requested
- **THEN** the operation SHALL fail without changing serialized document XML
- **AND** the error SHALL distinguish `UNSUPPORTED_EDIT` topology from `INVALID_ARGUMENT` input
- **AND** `ctx.idState.nextId` SHALL be unchanged

### Requirement: Row-Level Revision Resolution

Accept and reject SHALL resolve row-level revision markers (`w:tr > w:trPr >
w:ins|w:del`) wherever the engine runs, including body, side-story, and nested
tables. A selected marker removes or retains its enclosing row according to
ECMA-376 5th edition Part 1 §§17.13.5.17 and 17.13.5.12, rather than being
treated as an empty content wrapper. Content inside a removed row disappears
with that row even when it carries an unselected revision; those inner records
SHALL not be reported as separately resolved. Foreign row markers SHALL remain
untouched, including through sibling `w:trPrChange` restoration. Removing the
final physical row SHALL remove its now-empty `w:tbl` container.
Row resolution SHALL count direct `w:tr` and `w:sdt`/`w:customXml` row
containers before removing a table. It SHALL resolve marked rows inside those
containers and preserve other wrapped rows and their content.

Tracked row mutation SHALL also mark paragraph marks and run contents under
§§17.13.5.20/17.13.5.18 and §§17.13.5.15/17.13.5.14 respectively. Projection
checks SHALL compare reject-all output with reject-all source and accept-all
output with accept-all clean output, so pre-existing content revisions remain
composable. `unresolvedRowRevisions` remains required for result-shape
compatibility and SHALL be `0`; the field no longer represents any admitted
row-marker class.

#### Scenario: [SDX-TABLEROW-04] tracked insertion has inverse projections
- **GIVEN** an admitted source table and a requested row insertion
- **WHEN** tracked output is produced with row, paragraph-mark, and run-content insertion records
- **THEN** accept-all SHALL keep the inserted row and remove its revision records
- **AND** reject-all SHALL remove the inserted row
- **AND** reject-all SHALL equal reject-all of the source
- **AND** accept-all SHALL equal accept-all of the clean insertion

#### Scenario: [SDX-TABLEROW-05] tracked deletion has inverse projections and valid ranges
- **GIVEN** an admitted source table with at least two rows and a requested row deletion
- **WHEN** tracked output is produced with row, paragraph-mark, and run-content deletion records
- **THEN** accept-all SHALL remove the row and repair any cross-row range whose other endpoint would be orphaned
- **AND** reject-all SHALL keep the row and remove its revision records
- **AND** reject-all SHALL equal reject-all of the source
- **AND** accept-all SHALL equal accept-all of the clean deletion

#### Scenario: [SDX-TABLEROW-06] selective row resolution is explicit and honest
- **GIVEN** row markers in any story processed by the engine, with inner content revisions and a foreign row marker
- **WHEN** accept or reject runs with a filter selecting one row marker
- **THEN** the selected marker SHALL apply its whole-row semantic even if the row contains unselected content revisions
- **AND** the foreign row marker and row SHALL remain byte-for-byte unchanged
- **AND** surviving row markers SHALL remain intact through `w:trPrChange` restoration
- **AND** `unresolvedRowRevisions` SHALL be `0` for the supported selected marker

#### Scenario: [SDX-TABLEROW-09] wrapped row resolution preserves surviving content
- **GIVEN** a table with a direct marked row and a surviving `w:sdt`- or `w:customXml`-wrapped row, or a marked row inside either wrapper
- **WHEN** accept-all or reject-all resolves the selected row marker
- **THEN** the selected row SHALL be removed or retained according to its marker, and no resolved marker SHALL remain
- **AND** a surviving wrapped row and its content SHALL remain, including inside a nested table
- **AND** a table SHALL be removed only when resolution actually leaves it without direct or wrapped row containers; unrelated empty or adjacent tables SHALL remain unchanged

### Requirement: Scoped deterministic Word field refresh

The system SHALL expose a transactional main-story field refresh operation that
evaluates the bookmarked-text projection of an admitted REF complex field from
one unique, well-formed bookmark range, preserves the first cached-result run's
formatting, and returns a structured outcome for every encountered outer
complex field.

The operation SHALL NOT evaluate layout-dependent PAGE, NUMPAGES, PAGEREF, or
TOC results. When requested, it SHALL mark those fields dirty for host
recalculation without changing their cached result.

#### Scenario: [SDX-FIELD-EVAL-01] REF cache refreshes from bookmark text

- **GIVEN** a complete, untracked REF field with a stale cached result
- **AND** its target name resolves to exactly one ID-paired bookmark range
- **WHEN** scoped field refresh runs
- **THEN** the first cached-result text payload SHALL contain the bookmarked
  visible text
- **AND** the result run and its formatting SHALL remain in place
- **AND** the field outcome SHALL be `evaluated`

#### Scenario: [SDX-FIELD-EVAL-02] Layout-dependent field is marked dirty

- **GIVEN** a complete PAGE, NUMPAGES, PAGEREF, or TOC field
- **WHEN** scoped field refresh runs with layout-dependent dirty marking enabled
- **THEN** its begin field character SHALL carry `w:dirty="true"`
- **AND** its cached result SHALL remain unchanged
- **AND** the field outcome SHALL be `dirtied`

#### Scenario: [SDX-FIELD-EVAL-03] Unsupported REF projection is preserved

- **GIVEN** a REF instruction with a numbering, position, separator, unknown, or
  otherwise unsupported projection switch
- **WHEN** scoped field refresh runs
- **THEN** the field XML SHALL remain unchanged
- **AND** the field outcome SHALL be `unsupported` with a stable reason

#### Scenario: [SDX-FIELD-EVAL-04] Ambiguous bookmark does not retarget

- **GIVEN** a REF target with duplicate names, duplicate IDs, a missing paired
  end, a reversed range, or a self-reference
- **WHEN** scoped field refresh runs
- **THEN** the field SHALL remain unchanged
- **AND** the outcome SHALL identify the bookmark-resolution failure

#### Scenario: [SDX-FIELD-EVAL-05] Malformed field topology fails transactionally

- **GIVEN** a main story with stray, duplicated, unknown, or unclosed complex
  field markers
- **WHEN** scoped field refresh runs
- **THEN** the operation SHALL throw a typed structural error
- **AND** it SHALL return no mutated XML

### Requirement: Refresh refuses projections it cannot represent faithfully

The refresh operation SHALL cache a REF result only when the bookmarked
projection is a single run of characters. Word writes tabs, breaks, and
paragraph transitions structurally, so a projection containing them SHALL be
reported `unsupported` rather than flattened into literal control characters.

A `w:fldSimple` element and its descendants SHALL be opaque to complex-field
collection, and SHALL NOT be adopted as an enclosing field's instruction or
cached result.

#### Scenario: [SDX-FIELD-EVAL-08] Layout-bearing bookmark projection is refused

- **GIVEN** a deterministic REF whose bookmark range contains a tab, a break, or
  a paragraph transition
- **WHEN** scoped field refresh runs
- **THEN** the cached result SHALL remain unchanged
- **AND** the outcome SHALL be `unsupported` with reason `unsupported-bookmark-layout`

#### Scenario: [SDX-FIELD-EVAL-09] Simple field inside a cached result is opaque

- **GIVEN** a `w:fldSimple` element inside an outer complex field's result range
- **WHEN** scoped field refresh evaluates the outer field
- **THEN** the simple field's cached text SHALL remain unchanged

### Requirement: Revision state and story scope are reported honestly

Instruction text carried inside a deletion revision SHALL NOT be concatenated
with surviving instruction text. Classification SHALL read the surviving
instruction, falling back to the deleted instruction only when no surviving
instruction remains.

The DOCX-buffer refresh operation SHALL name every field-bearing part it did
not read. A field locator SHALL omit its paragraph ordinal rather than report a
sentinel when the field has no paragraph ancestor.

#### Scenario: [SDX-FIELD-EVAL-10] Revised instruction classifies from the surviving text

- **GIVEN** a REF field whose instruction was retargeted under tracked changes
- **WHEN** scoped field refresh runs
- **THEN** the reported instruction SHALL be the surviving instruction alone
- **AND** the outcome SHALL be `unsupported` with reason `field-contains-revisions`

#### Scenario: [SDX-FIELD-EVAL-11] Unread field-bearing stories are named

- **GIVEN** a DOCX package containing headers, footers, or footnotes
- **WHEN** DOCX-buffer field refresh runs
- **THEN** the result SHALL list those parts as skipped stories

### Requirement: Prevent Double Elevation on Reference Styles
The system SHALL detect and fix double-elevation defects on allowlisted reference styles (`FootnoteReference`, `EndnoteReference`) where both `w:vertAlign="superscript"` and a positive `w:position` are present. The effective property values SHALL be resolved using nearest-in-chain-wins semantics along the `basedOn` inheritance chain. Parent/ancestor styles SHALL never be mutated.

#### Scenario: [SDX-DE-001] remove position when vertAlign superscript is present on same style
- **GIVEN** a `FootnoteReference` style with `w:vertAlign="superscript"` and `w:position="6"` in its rPr
- **WHEN** `preventDoubleElevation()` is called
- **THEN** `w:position` SHALL be removed from the style's rPr
- **AND** `w:vertAlign` SHALL be preserved
- **AND** `doubleElevationsFixed` SHALL be 1

#### Scenario: [SDX-DE-002] no-op when only vertAlign is present
- **GIVEN** a `FootnoteReference` style with only `w:vertAlign="superscript"`
- **WHEN** `preventDoubleElevation()` is called
- **THEN** the style SHALL be unchanged
- **AND** `doubleElevationsFixed` SHALL be 0

#### Scenario: [SDX-DE-003] no-op when only position is present
- **GIVEN** a `FootnoteReference` style with `w:position="6"` but no `w:vertAlign`
- **WHEN** `preventDoubleElevation()` is called
- **THEN** the style SHALL be unchanged
- **AND** `doubleElevationsFixed` SHALL be 0

#### Scenario: [SDX-DE-004] detect vertAlign through basedOn inheritance chain
- **GIVEN** a parent style with `w:vertAlign="superscript"` and a `FootnoteReference` style with `w:position="6"` based on that parent
- **WHEN** `preventDoubleElevation()` is called
- **THEN** the child's `w:position` SHALL be removed
- **AND** `doubleElevationsFixed` SHALL be 1

#### Scenario: [SDX-DE-005] child baseline overrides ancestor superscript (no fix)
- **GIVEN** a parent style with `w:vertAlign="superscript"` and a `FootnoteReference` style with `w:vertAlign="baseline"` + `w:position="6"` based on that parent
- **WHEN** `preventDoubleElevation()` is called
- **THEN** the style SHALL be unchanged (child baseline overrides ancestor superscript)
- **AND** `doubleElevationsFixed` SHALL be 0

#### Scenario: [SDX-DE-006] inherited position neutralized locally
- **GIVEN** a parent style with `w:position="6"` and a `FootnoteReference` style with `w:vertAlign="superscript"` based on that parent (no local position)
- **WHEN** `preventDoubleElevation()` is called
- **THEN** `w:position w:val="0"` SHALL be added to the `FootnoteReference` style's rPr
- **AND** the parent style's `w:position` SHALL be unchanged
- **AND** `doubleElevationsFixed` SHALL be 1

#### Scenario: [SDX-DE-007] shared parent not mutated (sibling safety)
- **GIVEN** a parent style with `w:position="6"`, a `FootnoteReference` child with `w:vertAlign="superscript"`, and a `SiblingStyle` child (no vertAlign), both based on the parent
- **WHEN** `preventDoubleElevation()` is called
- **THEN** `FootnoteReference` SHALL get `w:position="0"` locally
- **AND** parent's `w:position="6"` SHALL be preserved
- **AND** `SiblingStyle` SHALL be unaffected

#### Scenario: [SDX-DE-008] idempotent on already-fixed styles
- **GIVEN** a styles document that has already been fixed
- **WHEN** `preventDoubleElevation()` is called a second time
- **THEN** `doubleElevationsFixed` SHALL be 0

#### Scenario: [SDX-DE-009] preserve subscript with position
- **GIVEN** a `FootnoteReference` style with `w:vertAlign="subscript"` and `w:position="6"`
- **WHEN** `preventDoubleElevation()` is called
- **THEN** both properties SHALL be preserved
- **AND** `doubleElevationsFixed` SHALL be 0

#### Scenario: [SDX-DE-010] negative position preserved
- **GIVEN** a `FootnoteReference` style with `w:vertAlign="superscript"` and `w:position="-4"`
- **WHEN** `preventDoubleElevation()` is called
- **THEN** both properties SHALL be preserved
- **AND** `doubleElevationsFixed` SHALL be 0

#### Scenario: [SDX-DE-011] non-target style is not modified
- **GIVEN** a custom character style "MyStyle" with `w:vertAlign="superscript"` and `w:position="6"` (not in the default allowlist)
- **WHEN** `preventDoubleElevation()` is called with default options
- **THEN** the style SHALL be unchanged
- **AND** `doubleElevationsFixed` SHALL be 0

#### Scenario: [SDX-DE-012] handles both FootnoteReference and EndnoteReference
- **GIVEN** both `FootnoteReference` and `EndnoteReference` styles with double elevation
- **WHEN** `preventDoubleElevation()` is called
- **THEN** both SHALL be fixed
- **AND** `doubleElevationsFixed` SHALL be 2

### Requirement: Markdown serialization primitive

The docx-core primitives SHALL provide a serializer that converts a structured document view
(`DocumentViewNode[]` with inline formatting tags) and its footnotes into GitHub-Flavored
Markdown. The serialization is intentionally lossy: constructs without a Markdown equivalent
are downgraded as specified below rather than preserved for round-tripping. The inline-tag
tokenizer is the reusable core shared with future serializers (HTML, text).

#### Scenario: word-style headings become ATX headings
- **GIVEN** a node whose heading source is `word_style` with a numeric level N (1–6)
- **WHEN** the document is serialized to Markdown
- **THEN** the paragraph SHALL render as an ATX heading with N leading `#` characters

#### Scenario: heuristic headings remain paragraphs
- **GIVEN** a node with a heuristic heading (level null, e.g. a run-in bold prefix)
- **WHEN** the document is serialized to Markdown
- **THEN** the node SHALL render as a normal paragraph, not an ATX heading

#### Scenario: inline bold italic and link tags map to Markdown
- **GIVEN** tagged text containing `<b>`, `<i>`, and `<a href="...">` tags
- **WHEN** the text is converted with the inline tokenizer
- **THEN** `<b>` SHALL map to `**`, `<i>` to `*`, and `<a href="u">t</a>` to `[t](u)`

#### Scenario: underline passes through as raw HTML and font and highlight tags are stripped
- **GIVEN** tagged text containing `<u>`, `<font ...>`, and `<highlight>` tags
- **WHEN** the text is converted with the inline tokenizer
- **THEN** `<u>` SHALL be emitted verbatim as raw HTML
- **AND** `<font ...>` and `<highlight>` tags SHALL be removed while their inner text is kept

#### Scenario: nested ordered and bullet lists are indented by level
- **GIVEN** list nodes at increasing `list_level` values
- **WHEN** the document is serialized to Markdown
- **THEN** each item SHALL be indented in proportion to its level
- **AND** auto-numbered numeric items SHALL render as `1.` ordered items and unlabeled items as `-` bullets

#### Scenario: legal list labels are preserved
- **GIVEN** a list item carrying a literal label such as `Section 2.1`, `Article IV`, or `(a)`
- **WHEN** the document is serialized to Markdown
- **THEN** the literal label SHALL appear in the rendered item rather than being replaced by a bare `1.`

#### Scenario: a table renders as a GFM table
- **GIVEN** nodes sharing a `table_context.table_id` forming rows and columns
- **WHEN** the document is serialized to Markdown
- **THEN** they SHALL render as a GFM pipe table with a header separator row

#### Scenario: merged cell gaps are filled to preserve the grid
- **GIVEN** a table whose `col_index` values skip positions because of horizontally merged cells
- **WHEN** the document is serialized to Markdown
- **THEN** the missing grid positions SHALL be filled with empty cells so every row has the full column count

#### Scenario: footnote definitions are appended
- **GIVEN** a document with footnotes
- **WHEN** the document is serialized to Markdown
- **THEN** `[^n]: ...` definitions SHALL be appended, ordered by display number

#### Scenario: footnote markers are preserved when escaping text
- **GIVEN** text containing an injected `[^1]` footnote marker
- **WHEN** the text is escaped for Markdown
- **THEN** the `[^1]` marker SHALL remain intact and match its appended definition

#### Scenario: Markdown-significant characters in text are escaped
- **GIVEN** literal text containing characters such as `*`, `_`, `[`, or a leading `#`
- **WHEN** the text is serialized to Markdown
- **THEN** those characters SHALL be backslash-escaped so they render literally

### Requirement: HTML serialization primitive

The docx-core primitives SHALL provide a serializer that converts a structured document view
(`DocumentViewNode[]` with inline formatting tags) and its footnotes into semantic HTML. The
serialization is the semantic tier (structural elements wrapping inline formatting), not a
pixel-faithful rendering: constructs without a clean semantic mapping are downgraded as
specified below. The inline-tag tokenizer is the reusable core shared with the Markdown
serializer, so the two never re-derive the tag grammar.

#### Scenario: word-style headings become heading elements
- **GIVEN** a node whose heading source is `word_style` with a numeric level N (1–6)
- **WHEN** the document is serialized to HTML
- **THEN** the paragraph SHALL render as an `<hN>` element with the level clamped to 1–6

#### Scenario: heuristic headings remain paragraphs
- **GIVEN** a node with a heuristic heading (level null, e.g. a run-in bold prefix)
- **WHEN** the document is serialized to HTML
- **THEN** the node SHALL render as a `<p>` element, not a heading element

#### Scenario: inline bold italic underline and link tags map to HTML
- **GIVEN** tagged text containing `<b>`, `<i>`, `<u>`, and `<a href="...">` tags
- **WHEN** the text is converted with the inline tokenizer
- **THEN** `<b>`, `<i>`, `<u>` SHALL be emitted as HTML `<b>`, `<i>`, `<u>` elements
- **AND** `<a href="u">t</a>` SHALL render as an anchor whose `href` attribute is escaped

#### Scenario: highlight maps to mark and font maps to a styled span
- **GIVEN** tagged text containing `<highlight>` and `<font color=... size=... face=...>` tags
- **WHEN** the text is converted with the inline tokenizer
- **THEN** `<highlight>` SHALL render as a `<mark>` element
- **AND** `<font ...>` SHALL render as a `<span>` whose `style` carries the color, font-size
  (in points), and font-family, with every CSS value sanitized so it cannot break out of the
  attribute

#### Scenario: consecutive list nodes group into nested lists
- **GIVEN** consecutive list nodes at varying `list_level` values
- **WHEN** the document is serialized to HTML
- **THEN** they SHALL be grouped into nested `<ul>`/`<ol>` elements whose depth reflects the
  levels, and the lists SHALL be well-formed (every opened list is closed)

#### Scenario: auto-numbered lists render as ordered lists
- **GIVEN** a list node whose `is_auto_numbered` is true
- **WHEN** the document is serialized to HTML
- **THEN** it SHALL render inside an `<ol>` element regardless of how its label classifies

#### Scenario: legal list labels are preserved
- **GIVEN** a list item carrying a literal label such as `Section 2.1`, `Article IV`, or `(a)`
- **WHEN** the document is serialized to HTML
- **THEN** the literal label SHALL appear in the rendered `<li>`

#### Scenario: a table renders as an HTML table
- **GIVEN** nodes sharing a `table_context.table_id` forming rows and columns
- **WHEN** the document is serialized to HTML
- **THEN** they SHALL render as a `<table>` with a `<thead>` header row and a `<tbody>` of data rows

#### Scenario: merged cell gaps are filled to preserve the grid
- **GIVEN** a table whose `col_index` values skip positions because of horizontally merged cells
- **WHEN** the document is serialized to HTML
- **THEN** the missing grid positions SHALL be filled with empty cells so every row has the full
  column count

#### Scenario: footnotes render as anchors and a definitions section
- **GIVEN** a document with footnotes
- **WHEN** the document is serialized to HTML
- **THEN** each injected `[^n]` marker SHALL render as a superscript anchor linking to the
  definition, and a footnotes `<section>` SHALL list the definitions, each linking back to its
  reference

#### Scenario: text special characters are HTML-escaped
- **GIVEN** literal text containing characters such as `&`, `<`, `>`, or `"`
- **WHEN** the text is serialized to HTML
- **THEN** those characters SHALL be replaced with HTML entities so they render literally

#### Scenario: a full HTML document is emitted by default
- **GIVEN** a structured document view
- **WHEN** it is serialized to HTML without the fragment option
- **THEN** the output SHALL be a complete document with a doctype, a `<head>` (charset and
  title), and a `<body>`
- **AND** with the fragment option the output SHALL contain only the body-level elements

### Requirement: Plain text serialization primitive

The docx-core primitives SHALL provide a serializer that converts a structured document view
(`DocumentViewNode[]` with inline formatting tags) and its footnotes into plain text with no
markup. The serialization is intentionally lossy: all inline and semantic formatting is
stripped, and only block structure survives as whitespace separators.

#### Scenario: all inline and semantic tags are stripped
- **GIVEN** tagged text containing `<b>`, `<i>`, `<u>`, `<a href="...">`, `<highlight>`, `<font ...>`, and heading marker tags
- **WHEN** the document is serialized to plain text
- **THEN** every such tag SHALL be removed while its inner text is kept

#### Scenario: paragraphs are separated by a blank line
- **GIVEN** consecutive paragraph nodes
- **WHEN** the document is serialized to plain text
- **THEN** each paragraph's visible text SHALL appear with a blank line separating adjacent blocks

#### Scenario: headings render as plain paragraphs
- **GIVEN** a node whose heading source is `word_style` with a numeric level
- **WHEN** the document is serialized to plain text
- **THEN** it SHALL render as its plain text with no heading markup (no `#`)

#### Scenario: list items render as simple bullets indented by level
- **GIVEN** list nodes at increasing `list_level` values with no literal label
- **WHEN** the document is serialized to plain text
- **THEN** each item SHALL render as a `- ` bullet indented in proportion to its level

#### Scenario: literal list labels are preserved
- **GIVEN** a list item carrying a literal label such as `Section 2.1`, `Article IV`, or `(a)`
- **WHEN** the document is serialized to plain text
- **THEN** the literal label SHALL appear in the rendered bullet

#### Scenario: a table renders as tab-separated rows
- **GIVEN** nodes sharing a `table_context.table_id` forming rows and columns
- **WHEN** the document is serialized to plain text
- **THEN** each row SHALL render on its own line with cells separated by tab characters

#### Scenario: merged cell gaps are filled to keep the column count
- **GIVEN** a table whose `col_index` values skip positions because of horizontally merged cells
- **WHEN** the document is serialized to plain text
- **THEN** the missing grid positions SHALL render as empty tab-delimited fields so every row has the full column count

#### Scenario: empty cells at table boundaries are preserved
- **GIVEN** a document that starts or ends with a table row whose boundary cell is empty
- **WHEN** the document is serialized to plain text
- **THEN** the leading/trailing empty tab field SHALL be preserved (not stripped by document-level trimming) so the row keeps its full column count

#### Scenario: intra-cell newlines collapse to a space
- **GIVEN** a table cell whose text contains a line break
- **WHEN** the document is serialized to plain text
- **THEN** the line break SHALL be collapsed to a space rather than splitting the tab-delimited row

#### Scenario: footnote markers are preserved and definitions appended
- **GIVEN** a document with footnotes whose `[^n]` markers are injected into the text
- **WHEN** the document is serialized to plain text
- **THEN** the inline `[^n]` markers SHALL be preserved
- **AND** `[^n] ...` definitions SHALL be appended at the end, ordered by display number

### Requirement: Full-Mode Highlight Color Tags

When the document view is built with `formattingMode: 'full'`, TOON highlight tags SHALL carry
the source `w:highlight` value as a `color` attribute (`<highlight color="green">`), and the
shared tokenizer grammar (`TOON_INLINE_TAG_RE`) and highlight strip helpers SHALL accept the
attributed form. Compact-mode output SHALL remain byte-identical to the value-less form,
including the merging of adjacent highlight runs whose colors differ.

#### Scenario: [HLCOLOR-01] Full mode emits the highlight value, compact mode does not
- **WHEN** a paragraph with a `green`-highlighted run is rendered with `formattingMode: 'full'` and again with the default compact mode
- **THEN** the full-mode `tagged_text` contains `<highlight color="green">…</highlight>` while compact mode contains the value-less `<highlight>…</highlight>`, and `tokenizeToonInline` yields the attributed open tag as a single `tag` token

#### Scenario: [HLCOLOR-02] Adjacent different-color highlights stay merged in compact mode
- **WHEN** two adjacent runs highlighted with different colors are rendered in compact mode
- **THEN** the emitted tags collapse to one `<highlight>…</highlight>` span exactly as before the value plumbing existed

### Requirement: Style-Chain Run Formatting Extraction

`@usejunior/docx-core` SHALL export `extractStyleRunFormatting(styles, styleId)` resolving a
style's `basedOn` chain into tri-state run formatting (`bold`/`italic` as `boolean | null`,
`fontName`/`colorHex` as `string | null`, `fontSizePt` as `number | null`) where `null` means
the chain never specifies the property, and `DocxDocument` SHALL expose `getStylesModel()`
returning the parsed styles model of the loaded document.

#### Scenario: [STYLEFMT-01] Chain resolution distinguishes unspecified from false
- **WHEN** formatting is extracted for a style chain where `Heading1` is based on a `Heading` base that sets bold and a 20pt size, and `Heading1` itself sets only a color
- **THEN** the result carries `bold: true` and `fontSizePt: 20` from the base, the color from `Heading1`, and `italic: null` because no chain member specifies italics

### Requirement: AI Revision Validation

The docx-primitives library SHALL validate AI-authored tracked-change markup across DOCX story parts using the ECMA-376 tracked-change vocabulary supported by SafeDocX.

AI-authored revision anomalies SHALL be returned as errors. Foreign-authored revision anomalies SHALL be returned as warnings. The validator SHALL NOT hard-error solely because a valid-but-unemitted tracked-change element type appears.

#### Scenario: valid AI revision markup passes
- **GIVEN** a document containing AI-authored tracked changes with valid `w:id`, `w:author`, and `w:date` metadata
- **WHEN** AI revision validation runs for that AI author
- **THEN** the result SHALL contain no errors

#### Scenario: malformed AI revision metadata fails
- **GIVEN** a document containing an AI-authored tracked change with a missing author, non-integer `w:id`, or invalid `w:date`
- **WHEN** AI revision validation runs for that AI author
- **THEN** the result SHALL contain a hard validation error identifying the malformed revision

#### Scenario: malformed foreign revision metadata warns
- **GIVEN** a document containing a foreign-authored tracked change with malformed metadata
- **WHEN** AI revision validation runs for the configured AI author
- **THEN** the result SHALL report a warning
- **AND** the result SHALL NOT report a hard error for that foreign revision

#### Scenario: AI revision IDs are unique across story parts
- **GIVEN** a document containing two AI-authored revisions with the same `w:id` in different story parts
- **WHEN** AI revision validation runs
- **THEN** the result SHALL contain a hard validation error for duplicate AI revision IDs

#### Scenario: paired range markers are balanced
- **GIVEN** a document containing AI-touched range markers such as move, comment, permission, or custom XML start/end pairs
- **WHEN** AI revision validation runs
- **THEN** every start marker SHALL have a matching end marker with the same ID in the same story
- **AND** missing or mismatched AI-touched pairs SHALL be hard validation errors

#### Scenario: field structure remains valid
- **GIVEN** a document containing AI-authored tracked changes around Word fields
- **WHEN** AI revision validation runs
- **THEN** field begin/separate/end state SHALL remain valid per story
- **AND** deleted field code text SHALL use deletion-safe field text elements

#### Scenario: tracked-change placement rules are enforced
- **GIVEN** a document containing AI-authored tracked-change elements in structural locations
- **WHEN** AI revision validation runs
- **THEN** cell change records SHALL appear under `w:tcPr`
- **AND** table-grid change records SHALL appear under `w:tblGrid`
- **AND** section-property change records SHALL appear under `w:sectPr`
- **AND** numbering change records SHALL appear under paragraph or run properties

### Requirement: DOCX Package Revision Invariants

The docx-primitives library SHALL validate package-level invariants for AI-touched side effects associated with revision-bearing operations.

#### Scenario: relationship targets resolve to package parts
- **GIVEN** an AI-touched relationship whose target mode is not external
- **WHEN** package revision invariant validation runs
- **THEN** the relationship target SHALL resolve relative to the source `.rels` part
- **AND** the resolved target part SHALL exist in the DOCX package

#### Scenario: external relationship targets are exempt
- **GIVEN** a relationship with `TargetMode="External"`
- **WHEN** package revision invariant validation runs
- **THEN** the validator SHALL NOT require the target URI to exist as a package part

#### Scenario: created side parts are registered
- **GIVEN** an AI operation creates a side part such as comments, footnotes, or people metadata
- **WHEN** package revision invariant validation runs
- **THEN** the created side part SHALL have a matching `[Content_Types].xml` registration

### Requirement: Deterministic Locator Resolution
The system SHALL provide `resolveLocator(view, locator)` that resolves a `Locator` against a `DocumentViewNode[]` to at most one text span, deterministically. A `Locator` SHALL consist of an optional ordered `scope` (one or more `section` steps), a required single `primary` step, and optional ordered `assertions`. Resolution SHALL be total and reproducible: identical inputs SHALL always yield identical output, with no randomness, no scoring, no confidence weighting, and no fuzzy matching. The returned `match` offsets SHALL be **raw** paragraph-text offsets (consumable directly by `replaceParagraphTextRange`/`replaceTextAtRange`), translated from the `clean_text` match position via the offset map.

#### Scenario: primary resolves exactly one span
- **GIVEN** a view and a locator whose `primary` regex matches exactly one span in scope
- **WHEN** `resolveLocator` is called
- **THEN** `match` SHALL be `{ nodeId, start, end }` with raw-text offsets
- **AND** `unresolved` SHALL be `false`

#### Scenario: zero matches is unresolved
- **GIVEN** a locator whose `primary` step matches nothing in scope
- **WHEN** `resolveLocator` is called
- **THEN** `match` SHALL be `null`
- **AND** `unresolved` SHALL be `true`

#### Scenario: multiple matches is unresolved, never a guess
- **GIVEN** a locator whose `primary` step matches more than once in scope
- **WHEN** `resolveLocator` is called
- **THEN** `unresolved` SHALL be `true`
- **AND** the resolver SHALL NOT pick the first or any "best" match

#### Scenario: resolution is reproducible
- **GIVEN** the same view and locator
- **WHEN** `resolveLocator` is called twice
- **THEN** both calls SHALL return byte-identical results

### Requirement: Locator Scope Narrowing
A `section` scope step SHALL narrow resolution to a contiguous region of the view: from the single heading node it matches, up to (but excluding) the next heading at outline level `≤ untilLevel`. A `section` step SHALL match **exactly one** heading in the current scope; zero or multiple matching headings SHALL make the locator `unresolved`. Multiple `scope` steps SHALL apply in order, each narrowing within the previous region.

#### Scenario: section narrows to its region
- **GIVEN** a view with a heading "Preamble" followed by body paragraphs and a later heading
- **AND** a locator with `scope: [{ kind: 'section', headingText: 'Preamble' }]` and a `primary` regex present both inside and outside the region
- **WHEN** `resolveLocator` is called
- **THEN** only the occurrence inside the Preamble region SHALL be considered

#### Scenario: repeated heading is unresolved
- **GIVEN** a view containing two headings with identical text matched by a `section` step
- **WHEN** `resolveLocator` is called
- **THEN** `unresolved` SHALL be `true`
- **AND** the resolver SHALL NOT silently choose the first heading

### Requirement: Locator Step Kinds
The resolver SHALL support four deterministic step kinds. `section` SHALL match a heading by `headingText`/`headingRegex`/`headingStyleId` and SHALL be valid ONLY as a `scope` step — it SHALL NOT be used as a `primary` or assertion, because it denotes a region, not a span. `regex` SHALL match against node `clean_text` and report 0, 1, or many matches; a pattern that yields a zero-length match SHALL be treated as invalid and make the locator `unresolved` (no heuristic advance). `contextual` SHALL require a `contextPattern` to precede the `targetPattern` within a node, optionally gated by `rowLabelPattern` over `table_context.col_header`; its `targetPattern` SHALL likewise be non-zero-length. `fingerprint` SHALL select a whole node whose content fingerprint — computed from the node's raw visible text (`node.raw_text`, falling back to `node.text` when absent) via `computeContentFingerprint`, consistent with that function's existing definition — equals the given `sha256:nfkc:` value; it is a node-level anchor and SHALL NOT denote a sub-span.

#### Scenario: section is scope-only
- **GIVEN** a locator whose `primary` (or an assertion) is a `section` step
- **WHEN** `resolveLocator` is called
- **THEN** it SHALL be rejected as invalid because `section` does not produce a span

#### Scenario: zero-length regex is unresolved
- **GIVEN** a `regex` primary whose pattern can match an empty string
- **WHEN** `resolveLocator` is called
- **THEN** `unresolved` SHALL be `true`
- **AND** no zero-length span SHALL be returned

#### Scenario: contextual requires context before target
- **GIVEN** a node "by and among NewCo, Inc., a Delaware corporation and the Investors"
- **AND** a `contextual` step with `contextPattern: "by and among"` and `targetPattern: "[A-Z][\\w, .]+, a Delaware corporation"`
- **WHEN** `resolveLocator` is called
- **THEN** the span matching the target after the context SHALL be returned

#### Scenario: fingerprint selects a whole node
- **GIVEN** a `fingerprint` primary whose value equals one node's `computeContentFingerprint(node.raw_text)` (raw visible text)
- **WHEN** `resolveLocator` is called
- **THEN** the match SHALL span that whole node
- **AND** no sub-span offset narrowing SHALL be applied

### Requirement: Locator Assertions
Assertions SHALL corroborate, never select. A `regex` or `contextual` assertion SHALL be satisfied only when it resolves to the **same** `{ nodeId, start, end }` as `primary` (raw coordinate system, post-translation). A `fingerprint` assertion SHALL be satisfied when it matches the **same `nodeId`** as `primary` — span equality SHALL NOT apply to fingerprint assertions, since a fingerprint is a whole-node anchor. Each assertion result SHALL be reported in `assertionResults`; any failed assertion is a drift signal.

#### Scenario: span assertion must equal primary span
- **GIVEN** a resolved primary span and a `regex` assertion resolving to a different span in the same node
- **WHEN** `resolveLocator` is called
- **THEN** that assertion's result SHALL be `ok: false`

#### Scenario: fingerprint assertion matches node identity only
- **GIVEN** a resolved primary span and a `fingerprint` assertion whose value equals the primary node's fingerprint
- **WHEN** `resolveLocator` is called
- **THEN** that assertion's result SHALL be `ok: true`
- **AND** the whole-node fingerprint SHALL NOT be compared against the primary sub-span offsets

#### Scenario: failed assertion does not change the match
- **GIVEN** a resolved primary span and a failing assertion
- **WHEN** `resolveLocator` is called
- **THEN** `match` SHALL still be the primary span
- **AND** the failure SHALL be reported in `assertionResults`

### Requirement: Clean-to-Raw Offset Map
The system SHALL provide a per-node `clean_text → raw` offset map that translates a character offset in a node's `clean_text` to the corresponding offset in its raw visible text. The map SHALL account for the transforms `clean_text` actually applies: leading/trailing trim, CR/LF removal, and manual list-label stripping. It SHALL NOT assume internal whitespace collapse, because `clean_text` does not collapse internal whitespace (only `computeContentFingerprint` does). This map generalizes the scalar `visible_offset_correction` for offset translation and SHALL be the mechanism by which locator matches (authored against `clean_text`) become raw offsets for mutation.

#### Scenario: leading trim is mapped
- **GIVEN** a paragraph whose raw text has leading whitespace that `clean_text` trims
- **WHEN** a clean_text offset is translated
- **THEN** the resulting raw offset SHALL include the trimmed leading length

#### Scenario: stripped list label is mapped
- **GIVEN** a paragraph with a manual list label stripped from `clean_text`
- **WHEN** a clean_text offset is translated
- **THEN** the raw offset SHALL include the stripped-label length

#### Scenario: identity when clean equals raw
- **GIVEN** a paragraph whose `clean_text` equals its raw text
- **WHEN** any offset is translated
- **THEN** the raw offset SHALL equal the clean offset

### Requirement: Populated Free buildDocumentView
The free `buildDocumentView(params)` export SHALL return populated nodes equivalent to `DocxDocument.buildDocumentView()`, by sharing a common pure core. The previous behavior of returning an empty `nodes` array SHALL be removed. Both the method and the free function SHALL include only paragraphs carrying a `_bk_*` bookmark id, and neither SHALL insert bookmarks.

#### Scenario: free function returns populated nodes
- **GIVEN** a parsed document XML whose paragraphs carry `_bk_*` bookmark ids
- **WHEN** the free `buildDocumentView(params)` is called
- **THEN** it SHALL return one node per bookmarked paragraph (not an empty array)

#### Scenario: free function matches the method
- **GIVEN** the same bookmarked document loaded via `DocxDocument`
- **WHEN** both the free function and `DocxDocument.buildDocumentView()` run with equivalent options
- **THEN** their node lists SHALL be equivalent

### Requirement: Deterministic heading metadata carries explicit provenance

The document view SHALL classify explicit DOCX heading intent using the existing
`HeadingValue` object. It SHALL retain all existing source values and add
`list_metadata` and `outline_level`. Deterministic classification SHALL use
first-match precedence `word_style` → `list_metadata` → `outline_level` before
evaluating existing heuristic detectors.

#### Scenario: [HEAD-PROV-01] Effective outline level classifies a generic paragraph

- **GIVEN** a paragraph whose effective `w:outlineLvl` is 1 and whose paragraph
  style and active numbering level do not identify a built-in heading
- **WHEN** the document view is built
- **THEN** `heading.level` SHALL be 2
- **AND** `heading.source` SHALL be `outline_level`
- **AND** a direct paragraph outline level SHALL override a style-chain value

#### Scenario: [HEAD-PROV-02] Body-text and malformed outline values do not classify

- **GIVEN** a paragraph whose effective `w:outlineLvl` is body-text value 9,
  missing, malformed, negative, or outside the supported OOXML range
- **WHEN** no higher-precedence heading evidence or heuristic applies
- **THEN** the paragraph SHALL NOT receive a heading from `outline_level`

#### Scenario: [HEAD-PROV-03] Active numbering-level style association classifies

- **GIVEN** a paragraph on numbering level 1 whose active
  `w:lvl/w:pStyle` resolves to a recognized Heading 2 style
- **WHEN** the document view is built
- **THEN** `heading.level` SHALL be 2
- **AND** `heading.source` SHALL be `list_metadata`
- **AND** a heading association on a different numbering level SHALL NOT
  classify the paragraph

#### Scenario: [HEAD-PROV-04] Built-in heading style wins conflicting metadata

- **GIVEN** a paragraph with a recognized Heading 1 paragraph style, an active
  list level associated with Heading 2, and effective outline level 2
- **WHEN** the document view is built
- **THEN** `heading.level` SHALL be 1
- **AND** `heading.source` SHALL be `word_style`

### Requirement: Built-in heading recognition is localized and bounded

The document view SHALL recognize literal Heading 1 through Heading 9 style IDs
and a maintained built-in-name alias table covering at least English, French,
German, Spanish, and Japanese. Matching SHALL be exact after documented Unicode
and whitespace normalization and SHALL NOT use fuzzy similarity.

#### Scenario: [HEAD-PROV-05] Localized built-in name maps to its heading level

- **GIVEN** a paragraph style whose display name is the French built-in name
  `Titre 1`
- **WHEN** a paragraph uses that style
- **THEN** `heading.level` SHALL be 1
- **AND** `heading.source` SHALL be `word_style`

#### Scenario: [HEAD-PROV-06] TOC style is not a built-in heading alias

- **GIVEN** a paragraph using a `TOC 1` style and no other heading evidence
- **WHEN** the document view is built
- **THEN** the paragraph SHALL NOT receive a deterministic heading

#### Scenario: [HEAD-PROV-07] Nested deterministic headings retain order and levels

- **GIVEN** three document-order paragraphs classified at levels 1, 2, and 1
  through any deterministic sources
- **WHEN** the document view is built
- **THEN** the three headings SHALL retain document order
- **AND** their levels SHALL be 1, 2, and 1 respectively

### Requirement: Deterministic Main-Document Section Inventory
The DOCX primitives library SHALL enumerate canonically placed main-document
section properties in document order without treating nested revision snapshots
as live sections.

#### Scenario: Paragraph boundaries precede the final body section
- **GIVEN** a document with direct `w:p/w:pPr/w:sectPr` boundaries and a final
  direct `w:body/w:sectPr`
- **WHEN** the section inventory is read
- **THEN** paragraph-boundary sections SHALL appear in document order
- **AND** the final body section SHALL appear last

#### Scenario: Section inventory projects existing settings
- **GIVEN** section properties containing page numbering, page size, margins,
  and header/footer references
- **WHEN** the section inventory is read
- **THEN** the corresponding values and relationship roles SHALL be returned
- **AND** reading SHALL NOT mutate serialized document XML

#### Scenario: Revision snapshots are not live sections
- **GIVEN** a live `w:sectPr` containing `w:sectPrChange/w:sectPr`
- **WHEN** the section inventory is read
- **THEN** the nested prior-properties snapshot SHALL NOT receive a
  `section_index`

### Requirement: Section Page Number Restart Mutation
The DOCX primitives library SHALL set the page-number restart of one indexed
main-document section by changing only `w:sectPr/w:pgNumType/@w:start`.

#### Scenario: Missing page numbering settings are created in schema order
- **GIVEN** a valid section without `w:pgNumType`
- **WHEN** its restart is set
- **THEN** one `w:pgNumType` SHALL be inserted in the `CT_SectPr` schema slot
- **AND** its `w:start` SHALL equal the requested non-negative integer

#### Scenario: Existing page numbering attributes are preserved
- **GIVEN** `w:pgNumType` with format or chapter-number attributes
- **WHEN** its restart is changed
- **THEN** only `w:start` SHALL change
- **AND** `w:fmt`, `w:chapStyle`, and `w:chapSep` SHALL remain unchanged

#### Scenario: Unrelated section properties are preserved
- **GIVEN** a section with page size, margins, columns, and header/footer
  references
- **WHEN** its restart is changed
- **THEN** those untargeted properties and relationships SHALL remain unchanged
- **AND** section count, paragraph count, and visible text SHALL remain unchanged

#### Scenario: Identical page number restart is a deterministic no-op
- **GIVEN** a section whose `w:start` already equals the requested value
- **WHEN** the same restart is requested
- **THEN** the mutation SHALL report `changed: false`
- **AND** SHALL NOT allocate or append a section-property revision

### Requirement: Section Page Number Changes Are Reviewable
An effective section restart mutation SHALL be represented as a native
section-property tracked change.

#### Scenario: Prior section properties are captured
- **GIVEN** a section whose page-number restart changes
- **WHEN** the mutation receives a revision context
- **THEN** the live `w:sectPr` SHALL contain one `w:sectPrChange`
- **AND** its nested `w:sectPr` SHALL contain the prior section properties
- **AND** no `w:sectPrChange` SHALL be nested inside that snapshot

#### Scenario: Accept and reject preserve section semantics
- **GIVEN** a restart recorded as `w:sectPrChange`
- **WHEN** the revision is accepted or rejected
- **THEN** acceptance SHALL keep the requested restart
- **AND** rejection SHALL restore the prior restart and unrelated properties

### Requirement: Atomic Section Page Setup Mutation
The DOCX primitives library SHALL atomically apply a non-empty partial page
setup mutation to one indexed main-document section.

#### Scenario: Existing page size receives a partial update
- **GIVEN** a section with `w:pgSz` width, height, orientation, and paper code
- **WHEN** a subset of width, height, or orientation is changed
- **THEN** only the requested attributes SHALL change
- **AND** the paper code and unspecified page-size attributes SHALL remain
  unchanged

#### Scenario: Missing page size is created with explicit dimensions
- **GIVEN** a section without `w:pgSz`
- **WHEN** positive width and height plus an optional orientation are requested
- **THEN** one `w:pgSz` SHALL be inserted in its `CT_SectPr` schema slot
- **AND** a request lacking either dimension SHALL fail before mutation

#### Scenario: Existing margins receive a partial update
- **GIVEN** a section with a complete `w:pgMar`
- **WHEN** one or more margins are changed
- **THEN** only the requested margin attributes SHALL change
- **AND** unspecified margins SHALL remain unchanged

#### Scenario: Missing margins require the complete attribute set
- **GIVEN** a section without `w:pgMar`
- **WHEN** all seven required margins are requested
- **THEN** one complete `w:pgMar` SHALL be inserted in its `CT_SectPr` schema
  slot
- **AND** an incomplete margin request SHALL fail before mutation

#### Scenario: Page setup values follow their OOXML domains
- **WHEN** a page-setup mutation is validated
- **THEN** page dimensions SHALL be positive safe integers
- **AND** top and bottom margins SHALL be signed safe integers
- **AND** other margins SHALL be non-negative safe integers
- **AND** orientation SHALL be `portrait` or `landscape`

#### Scenario: Mixed page setup changes are atomic
- **GIVEN** a request changing page numbering, page size, and margins together
- **WHEN** the mutation succeeds with a revision context
- **THEN** all requested values SHALL be applied
- **AND** exactly one `w:sectPrChange` SHALL snapshot the section state before
  the request

#### Scenario: Identical page setup is a deterministic no-op
- **GIVEN** every requested page-setup value already matches the section
- **WHEN** the mutation is applied
- **THEN** it SHALL report `changed: false`
- **AND** serialized XML and revision allocation SHALL remain unchanged

### Requirement: Section Page Setup Preservation And Review
An effective page-setup mutation SHALL preserve untargeted section semantics and
remain reversible through native section-property revisions.

#### Scenario: Untargeted section properties survive page setup editing
- **GIVEN** a section with page-number format, break type, columns, page
  borders, and header/footer references
- **WHEN** its page setup changes
- **THEN** those untargeted settings and relationships SHALL remain unchanged
- **AND** section count, paragraph count, anchors, and visible text SHALL remain
  unchanged

#### Scenario: Accept and reject preserve page setup semantics
- **GIVEN** page setup changes recorded by one `w:sectPrChange`
- **WHEN** the revision is accepted or rejected
- **THEN** acceptance SHALL keep every requested current value
- **AND** rejection SHALL restore the complete prior page setup and unrelated
  properties

### Requirement: Anchored Main-Document Section Break Insertion

The DOCX primitive SHALL insert exactly one dedicated section-boundary paragraph
after a uniquely resolved direct `w:body/w:p` anchor. The boundary SHALL contain
a live `w:sectPr` cloned from the containing section, SHALL use the requested
section break type, and SHALL preserve all existing header/footer relationship
references.

#### Scenario: Insert a boundary inside the final section

- **GIVEN** a body paragraph inside a section terminated by a final body `w:sectPr`
- **WHEN** a `nextPage` section break is inserted after that paragraph
- **THEN** one dedicated boundary paragraph SHALL be inserted after the anchor
- **AND** the document SHALL expose one additional ordered section
- **AND** the new boundary SHALL preserve the containing section's page setup and relationship references

#### Scenario: Reject unsupported or stale anchors atomically

- **WHEN** the anchor is missing, ambiguous, nested outside the direct body, or already ends a section
- **THEN** the primitive SHALL return a typed error
- **AND** the document SHALL remain unchanged

### Requirement: Following Section Initialization

The primitive SHALL allow the following section to retain its existing
properties or reset its non-relationship properties before applying an optional
atomic page-number/page-setup override. Header/footer relationship references
SHALL remain live and unchanged in either mode.

#### Scenario: Inherit and override the following section

- **WHEN** insertion requests inherited properties and a page-number restart
- **THEN** the following section SHALL preserve untargeted properties and references
- **AND** it SHALL contain the requested restart

#### Scenario: Reset non-relationship properties

- **WHEN** insertion disables property inheritance
- **THEN** the following section SHALL retain direct header/footer references
- **AND** untargeted page and layout properties SHALL be removed
- **AND** requested explicit overrides SHALL be applied

### Requirement: Section Break Insertion Is Reviewable

When revision attribution is supplied, the inserted boundary SHALL be recorded
as an inserted paragraph mark. Any following-section property change SHALL be
recorded as one `w:sectPrChange`.

#### Scenario: Accept and reject restore topology

- **GIVEN** a tracked section-break insertion with following-section overrides
- **WHEN** tracked changes are accepted
- **THEN** the additional section and overrides SHALL remain without revision markup
- **WHEN** tracked changes are rejected
- **THEN** the original section count and original following-section properties SHALL be restored

### Requirement: Native Accept Removes Tracked Paragraph Section-Break Removals

When accepting a selected `w:sectPrChange` whose paragraph-owned `w:sectPr` has no other element child and whose snapshot records at least one prior section property, the acceptance engine SHALL remove that paragraph-owned `w:sectPr`, so no ghost section break remains. It SHALL NOT remove the body-level final `w:sectPr`, a paragraph-owned `w:sectPr` with any live section-property child, or an empty paragraph-owned `w:sectPr` whose snapshot is also empty (the shape of an added default-property break). A selective accept SHALL remove only containers whose `w:sectPrChange` the filter selects. Native `acceptChanges` and docx-compare's `acceptAllChanges` SHALL apply the same rule.

#### Scenario: native accept removes a tracked paragraph section-break removal

- **GIVEN** a paragraph-owned `w:sectPr` whose only child is a `w:sectPrChange` whose snapshot holds prior section properties
- **WHEN** all changes are accepted
- **THEN** no paragraph-owned `w:sectPr` remains for that break
- **AND** the body-level final section properties are unchanged

#### Scenario: native accept keeps an added default section break

- **GIVEN** a paragraph-owned `w:sectPr` whose only child is a `w:sectPrChange` with an empty `w:sectPr` snapshot
- **WHEN** all changes are accepted
- **THEN** the paragraph-owned `w:sectPr` remains without its change record

#### Scenario: native accept preserves live and final section properties

- **GIVEN** a paragraph-owned `w:sectPr` with a live property child and a body-level `w:sectPr`, each carrying a `w:sectPrChange`
- **WHEN** all changes are accepted
- **THEN** both section-properties containers remain with their live properties

#### Scenario: selective accept leaves foreign section-break history untouched

- **GIVEN** tracked section-break removals by a target author and a foreign author
- **WHEN** only the target author's revisions are accepted
- **THEN** the target break's paragraph-owned `w:sectPr` is removed
- **AND** the foreign paragraph, including its `w:sectPrChange`, is byte-identical

#### Scenario: native accept and comparison accept agree on section-break removals

- **GIVEN** a document with a tracked section-break removal and an added default section break
- **WHEN** it is accepted by native `acceptChanges` and by docx-compare's `acceptAllChanges`
- **THEN** both projections keep the same paragraph-owned section breaks

### Requirement: Removing a Section Boundary Carries Its Header/Footer References Forward

When accepting a deleted paragraph mark or rejecting an inserted paragraph mark removes a paragraph-owned `w:sectPr`, the acceptance and rejection engines SHALL treat the next section in document order as the survivor: the next paragraph-owned `w:sectPr`, or else the body-level `w:sectPr`. If the survivor has no `w:headerReference` or `w:footerReference`, the engines SHALL copy every header/footer reference of the removed `w:sectPr` onto it, ahead of its other children. If the survivor has any header/footer reference of its own, the engines SHALL leave its references unchanged. The survivor SHALL keep its own `w:titlePg` and page setup. Native `acceptChanges`/`rejectChanges` and docx-compare's `acceptAllChanges`/`rejectAllChanges` SHALL apply the same rule, matching Word's Accept All and Reject All.

#### Scenario: accepting a deleted section break carries its references to a linked final section

- **GIVEN** a paragraph whose deleted mark owns a `w:sectPr` with default, first-page and even-page header and footer references, followed by a body-level `w:sectPr` with no references
- **WHEN** all changes are accepted
- **THEN** one section remains
- **AND** it is bound to the removed section's six headers and footers

#### Scenario: rejecting an inserted section break carries its references to a linked final section

- **GIVEN** an empty paragraph whose inserted mark owns a `w:sectPr` with header and footer references, followed by a body-level `w:sectPr` with no references
- **WHEN** all changes are rejected
- **THEN** one section remains
- **AND** it is bound to the removed section's headers and footers

#### Scenario: a following paragraph-level section receives the references

- **GIVEN** a removed section boundary followed by a paragraph-owned `w:sectPr` with no references and a final section with its own references
- **WHEN** the boundary is removed by accept or reject
- **THEN** the paragraph-owned survivor is bound to the removed section's headers and footers
- **AND** the final section keeps its own references

#### Scenario: a following section with any reference of its own keeps only its own

- **GIVEN** a removed section boundary with every header and footer type, followed by a section that has only a default header, or only a default footer, or only a first-page header
- **WHEN** the boundary is removed by accept or reject
- **THEN** the survivor's references are unchanged

#### Scenario: the survivor keeps its own title-page setting

- **GIVEN** a removed section boundary with `w:titlePg` and a following section without it, and a removed boundary without `w:titlePg` and a following section with it
- **WHEN** the boundary is removed by accept or reject
- **THEN** each survivor keeps its own `w:titlePg` setting and page size

#### Scenario: a survivor bound to every header and footer is unchanged

- **GIVEN** a removed section boundary followed by a section bound to all six header and footer types
- **WHEN** the boundary is removed by accept or reject
- **THEN** the survivor's `w:sectPr` is unchanged

### Requirement: Resolving a Snapshot-less Section Property Change Keeps the Live Section

When a `w:sectPrChange` has no `w:sectPr` snapshot child, the acceptance and rejection engines SHALL resolve it by removing only the `w:sectPrChange` element. The live `w:sectPr` SHALL keep its page setup, `w:titlePg` and header/footer references, and a paragraph-owned `w:sectPr` SHALL remain a section break. No references SHALL be carried to the following section. A section break SHALL be removed only when its paragraph mark is itself a revision that the operation removes; its references then carry forward as for any removed section boundary. Native `acceptChanges`/`rejectChanges` and docx-compare's `acceptAllChanges`/`rejectAllChanges` SHALL apply the same rule, matching Word's Accept All and Reject All.

#### Scenario: rejecting a snapshot-less paragraph section change keeps the section break

- **GIVEN** a paragraph-owned landscape `w:sectPr` with `w:titlePg`, with or without header and footer references, whose `w:sectPrChange` has no snapshot, followed by a body-level `w:sectPr`
- **WHEN** all changes are rejected
- **THEN** both sections remain
- **AND** the paragraph section keeps its page setup, `w:titlePg` and references
- **AND** the body section's references are unchanged

#### Scenario: rejecting a snapshot-less body section change keeps the final section

- **GIVEN** a body-level landscape `w:sectPr` with `w:titlePg`, with or without references, whose `w:sectPrChange` has no snapshot
- **WHEN** all changes are rejected
- **THEN** the body section keeps its page setup, `w:titlePg` and references

#### Scenario: accepting a snapshot-less section change keeps the live section

- **GIVEN** a paragraph-owned or body-level `w:sectPr` whose `w:sectPrChange` has no snapshot
- **WHEN** all changes are accepted
- **THEN** only the record is removed

#### Scenario: a snapshot-less section change on a removed break still carries its references

- **GIVEN** a paragraph-owned `w:sectPr` with references and a snapshot-less `w:sectPrChange`, whose paragraph mark is inserted or deleted
- **WHEN** rejecting the inserted mark, or accepting the deleted mark
- **THEN** the break is removed and the following section receives its references
- **AND** accepting the inserted mark, or rejecting the deleted mark, keeps the break with its page setup and references

### Requirement: Document mutation history and versioned views
DocxDocument SHALL maintain a monotonically increasing, instance-local mutation
version covering body, selected story, and package-part edits. It SHALL expose
`markMutated(): void` for callers that mutate exposed DOM elements and
`getMutationVersion(): number` for observing history. Cached views SHALL be
reused only when their version and all rendering options match. Reads and
serialization SHALL NOT reset or decrease mutation history. Versions are
invalidation tokens, not exact counts of edits; conservative advancement after
a failed operation is allowed, and callers SHALL NOT infer transactional rollback
from a version.

#### Scenario: Reads preserve mutation history and valid cache identity
- **GIVEN** an edited document with a cached view
- **WHEN** the caller reads the view repeatedly or changes rendering options
- **THEN** the mutation version SHALL remain unchanged
- **AND** a view with matching options and version SHALL reuse its nodes.

#### Scenario: Built-in and notified edits invalidate older views
- **WHEN** a body, selected story, or package-part edit succeeds, or an exposed
  DOM edit is followed by `markMutated()`
- **THEN** the version SHALL increase and older cached views SHALL NOT be reused
- **AND** proofing-marker-only and rsid-only normalization SHALL count as edits.

#### Scenario: Temporary story contexts restore body state without rewinding history
- **WHEN** a synchronous temporary-story callback reads or mutates a story,
  including a callback that throws
- **THEN** the body DOM and bookmark reservation SHALL be restored
- **AND** a body cache SHALL NOT be served inside the temporary story
- **AND** the prior body cache SHALL be restored only if its version still matches
- **AND** an observed mutation version SHALL never decrease.

#### Scenario: Serialization failure preserves mutation history and baseline
- **WHEN** isolated serialization fails and is retried
- **THEN** the live cache, mutation version, and original minimal-reserialization
  baseline SHALL remain intact.

### Requirement: Shared semantic serializer boundaries

HTML, Markdown and DOCX-to-ODF serialization SHALL share document-order table
runs and list boundaries while preserving format-specific headings, empty
paragraphs, table-cell paragraph grouping, and nesting. The block iterator SHALL
be exported from docx-core without mutating its input. Tables SHALL take precedence
over heading and list metadata; format-specific heading predicates SHALL take
precedence over list predicates.

#### Scenario: repeated noncontiguous table IDs remain separate groups
- **WHEN** a table ID reappears after an intervening block
- **THEN** the iterator emits separate table runs in document order
- **AND** adjacent different table IDs also remain separate

#### Scenario: format-specific list interruptions preserve spacing and labels
- **WHEN** headings, paragraphs, tables, or an ODF spacing/manual-label boundary interrupt list items
- **THEN** each renderer closes the current list before the interruption
- **AND** nested levels and table-cell paragraphs retain their existing format-specific representation

#### Scenario: public iterator preserves input identity and empty paragraphs
- **WHEN** a package consumer iterates a readonly document view
- **THEN** it receives the original nodes exactly once in document order
- **AND** empty paragraphs remain explicit paragraph blocks

### Requirement: Replacement sibling-range preflight
Text replacement SHALL validate that its indexed endpoint runs are attached,
share a parent and form a forward-reachable inclusive sibling range before any
boundary split or other DOM write.

#### Scenario: Inconsistent endpoints fail without partial mutation
- **GIVEN** an indexed replacement range with reversed, detached, non-sibling or unreachable endpoint runs
- **WHEN** replacement is attempted
- **THEN** the operation fails before splitting runs
- **AND** the entire document DOM is unchanged

#### Scenario: A single-node range is reachable
- **GIVEN** an attached run that supplies both endpoints
- **WHEN** a valid text range or zero-length insertion is replaced
- **THEN** preflight accepts the range and existing replacement semantics apply

### Requirement: Local embedded-content deletion segments
Text replacement SHALL preserve embedded objects and sibling markers in their
original order and use private deletion-segment state that terminates at each
preserved boundary. Existing text-only revision grouping SHALL remain unchanged.

#### Scenario: Accept and reject survive DOCX serialization
- **GIVEN** text interleaved with embedded objects, including consecutive objects or mixed runs inside supported wrappers
- **WHEN** the text is replaced with tracked changes and saved/reopened
- **THEN** accepting reproduces the clean replacement's complete text/object order
- **AND** rejecting restores the original complete text/object order
- **AND** both projections survive another DOCX save/reopen

### Requirement: Ordered revision resolution passes
The accept/reject implementation SHALL express its established resolution order
as private named passes, preserving selectors, counters and supported revision
results. Unsupported structural records SHALL retain their existing policy.

#### Scenario: structural and nested revisions interact
- **WHEN** accept/reject resolves rows, nested content wrappers, property history and paragraph marks
- **THEN** row topology SHALL resolve before mark discovery, bookmark analysis before content removal, and property history before final paragraph merging
- **AND** surviving objects and text SHALL retain document order

#### Scenario: selective and deferred revisions survive
- **WHEN** a filter selects only some revisions
- **THEN** foreign revision subtrees and deferred structural records SHALL retain their established representation

#### Scenario: resolution fails on an unpublished mutation fork
- **WHEN** a later story resolution throws after earlier passes changed an unpublished document fork
- **THEN** the low-level operation SHALL propagate the failure without claiming atomicity
- **AND** session publication safety SHALL remain the caller's responsibility

### Requirement: Portable editing and comparison entry points
The core and comparison default entry points SHALL bundle and execute without Node built-ins or Node global polyfills. Node-only oracle and filesystem helpers SHALL be available through `/node` entry points. Existing digest outputs SHALL remain byte-identical.

#### Scenario: Browser execution without polyfills
- **WHEN** a browser bundle generates, edits, saves and compares DOCX bytes
- **THEN** it completes without Buffer, process, require or Node built-ins
- **AND** accepting and rejecting the comparison recovers the corresponding text

#### Scenario: Stable digest identity
- **WHEN** text or binary content is hashed in the portable runtime
- **THEN** SHA-256 and legacy SHA-1 hex digests match the previous Node implementation byte for byte

### Requirement: Runtime revision fidelity
The engine SHALL reject tracked output whose Reject All projection differs from its source projection or whose Accept All projection differs from the independent intended result. The failure SHALL carry `REVISION_FIDELITY_VIOLATION`, the failed side, part and location. Direct guard calls and MCP tools SHALL enable the check by default and MAY explicitly disable it for performance. The comparison library SHALL allow callers to opt into the check.

#### Scenario: Valid tracked edits preserve both projections
- **WHEN** a valid tracked insertion, deletion or formatting change is checked
- **THEN** both effective projections match and publication is allowed

#### Scenario: Broken revisions fail closed with a location
- **WHEN** a tracked candidate loses source or intended content
- **THEN** validation fails with the affected side, part and location

#### Scenario: Referenced notes and assets survive resolution
- **WHEN** an output drops a note reference, note body, drawing or embedded object payload
- **THEN** the guard refuses the output

#### Scenario: Explicit performance opt-out
- **WHEN** a caller explicitly disables revision fidelity
- **THEN** this round-trip check is skipped

### Requirement: Structured Footnote Model with Run-Level Fidelity

The footnote reader SHALL return each user footnote body with its
paragraph-node structure and run-level formatting retained at the same fidelity
as document-body paragraphs. The `Footnote` type SHALL expose a `paragraphs`
array — one entry per `<w:p>` in the footnote body — where each entry carries
the flattened `text`, an inline-tagged rendering (`tagged_text`) that preserves
run-level bold/italic/underline/highlight/color/font, and the paragraph
`w:pStyle` id. The reader SHALL also expose `refParagraphIds`, the ordered,
deduplicated list of every body paragraph that references the footnote. The
legacy fields `text` (a `\n`-joined flattening of the paragraph bodies),
`displayNumber`, and `anchoredParagraphId` (the first referencing paragraph, or
null) SHALL remain unchanged so existing consumers keep working.

#### Scenario: Multi-paragraph footnote body preserved

- **WHEN** a footnote body contains multiple `<w:p>` paragraphs
- **THEN** `paragraphs` SHALL contain one entry per paragraph in document order
- **AND** the flattened `text` SHALL equal the paragraph texts joined by `\n`

#### Scenario: Footnote-internal run formatting preserved

- **GIVEN** a footnote paragraph mixing plain, bold, and italic runs
- **WHEN** the footnote is read
- **THEN** the paragraph's `tagged_text` SHALL wrap the bold run in `<b>` and the italic run in `<i>`

#### Scenario: Reference paragraph ids are an array

- **WHEN** a footnote is referenced from a body paragraph
- **THEN** `refParagraphIds` SHALL be an array containing that paragraph's bookmark id
- **AND** when a malformed document references one footnote id from multiple paragraphs, `refParagraphIds` SHALL contain each distinct referencing paragraph id

#### Scenario: Zero user footnotes yields empty result

- **WHEN** a document has no user footnotes (only reserved separator entries, or no footnotes part)
- **THEN** the reader SHALL return an empty array

### Requirement: Footnote Part Bootstrapping
The system SHALL create `word/footnotes.xml` with reserved separator entries when missing from a DOCX archive. Bootstrapping SHALL be idempotent, update `[Content_Types].xml` and `word/_rels/document.xml.rels`, and preserve existing reserved entries.

#### Scenario: bootstrap creates footnotes.xml when missing
- **GIVEN** a DOCX archive without `word/footnotes.xml`
- **WHEN** `bootstrapFootnoteParts` is called
- **THEN** `word/footnotes.xml` SHALL be created with reserved separator and continuationSeparator entries
- **AND** `[Content_Types].xml` SHALL include the footnotes content type override
- **AND** `word/_rels/document.xml.rels` SHALL include the footnotes relationship

#### Scenario: bootstrap is idempotent
- **GIVEN** a DOCX archive that already has `word/footnotes.xml`
- **WHEN** `bootstrapFootnoteParts` is called
- **THEN** no parts SHALL be created
- **AND** the existing footnotes.xml SHALL be unchanged

#### Scenario: bootstrap preserves existing reserved entries
- **GIVEN** a DOCX archive with footnotes.xml containing reserved entries with real IDs -1/0
- **WHEN** `bootstrapFootnoteParts` is called
- **THEN** the reserved entries SHALL be preserved unchanged

### Requirement: Footnote Reading
The system SHALL parse footnotes from `word/footnotes.xml`, compute display numbers from document order, resolve anchored paragraph IDs, and handle both dedicated and mixed-run reference patterns.

#### Scenario: read footnotes from document with multiple footnotes
- **GIVEN** a DOCX with 3 user footnotes in footnotes.xml
- **WHEN** `getFootnotes` is called
- **THEN** 3 footnotes SHALL be returned with correct text, IDs, and sequential display numbers

#### Scenario: display numbers follow document order
- **GIVEN** a DOCX with footnote references in document.xml in a specific order
- **WHEN** `getFootnotes` is called
- **THEN** display numbers SHALL be assigned sequentially (1, 2, 3...) based on reference order in document.xml

#### Scenario: read from empty document returns empty array
- **GIVEN** a DOCX without footnotes.xml
- **WHEN** `getFootnotes` is called
- **THEN** an empty array SHALL be returned

#### Scenario: anchored paragraph IDs resolved
- **GIVEN** a DOCX with footnote references inside bookmarked paragraphs
- **WHEN** `getFootnotes` is called
- **THEN** each footnote SHALL include the `anchoredParagraphId` of its containing paragraph

#### Scenario: mixed-run references handled
- **GIVEN** a DOCX with `w:footnoteReference` inside a run that also contains text
- **WHEN** `getFootnotes` is called
- **THEN** the footnote SHALL be correctly read

### Requirement: Footnote Insertion
The system SHALL insert footnote references in document.xml and create Word-compatible footnote body entries in footnotes.xml.

#### Scenario: add footnote at end of paragraph
- **GIVEN** a paragraph element with no `after_text` specified
- **WHEN** `addFootnote` is called
- **THEN** a `w:footnoteReference` run SHALL be appended at the end of the paragraph
- **AND** a footnote body with `<w:footnoteRef/>` run SHALL be added to footnotes.xml

#### Scenario: add footnote after specific text with mid-run split
- **GIVEN** a paragraph containing "Hello World" in a single run
- **WHEN** `addFootnote` is called with `afterText: "Hello"`
- **THEN** the run SHALL be split at the boundary
- **AND** the `w:footnoteReference` run SHALL be inserted between "Hello" and " World"

#### Scenario: ID allocation skips reserved entries by type
- **GIVEN** a DOCX with reserved footnotes (type=separator, type=continuationSeparator)
- **WHEN** `addFootnote` is called
- **THEN** the allocated ID SHALL be max(existing IDs) + 1

#### Scenario: footnote body includes Word-compatible skeleton
- **WHEN** `addFootnote` creates a new footnote
- **THEN** the footnote body SHALL include FootnoteText paragraph style, FootnoteReference run style, and `<w:footnoteRef/>` element

### Requirement: Footnote Text Update
The system SHALL update footnote text content while preserving the `<w:footnoteRef/>` run and other footnotes.

#### Scenario: update changes text content
- **GIVEN** a footnote with ID N and text "old text"
- **WHEN** `updateFootnoteText` is called with newText "new text"
- **THEN** the footnote text SHALL be "new text"
- **AND** the `<w:footnoteRef/>` run SHALL be preserved

#### Scenario: update preserves other footnotes
- **GIVEN** a document with footnotes A and B
- **WHEN** `updateFootnoteText` is called for footnote A
- **THEN** footnote B SHALL be unchanged

### Requirement: Footnote Deletion
The system SHALL remove footnote entries from footnotes.xml and footnote reference elements from document.xml.

#### Scenario: delete removes footnoteReference from mixed run without losing text
- **GIVEN** a run containing text and a `w:footnoteReference` element
- **WHEN** `deleteFootnote` is called for that footnote
- **THEN** only the `w:footnoteReference` element SHALL be removed
- **AND** the run text SHALL be preserved

#### Scenario: delete removes dedicated reference run
- **GIVEN** a run containing only a `w:footnoteReference` element
- **WHEN** `deleteFootnote` is called
- **THEN** the entire run SHALL be removed

#### Scenario: delete refuses reserved type entries
- **GIVEN** a footnote with `w:type="separator"`
- **WHEN** `deleteFootnote` is called for that footnote
- **THEN** an error SHALL be thrown

### Requirement: Footnote Round-Trip Fidelity
The system SHALL preserve footnote data through serialize-reload cycles and coexist with comments and hyperlinks.

#### Scenario: round-trip preserves footnotes
- **GIVEN** a document with footnotes, comments, and hyperlinks
- **WHEN** the document is serialized and reloaded
- **THEN** all footnotes SHALL be readable with correct text and display numbers

### Requirement: Comment Deletion
The docx-primitives library SHALL provide a `deleteComment` function that removes a
comment and all its descendants from the document.

#### Scenario: delete root comment with no replies
- **GIVEN** a document with a root comment (ID N) and no replies
- **WHEN** `deleteComment` is called with commentId N
- **THEN** the `<w:comment w:id="N">` element SHALL be removed from comments.xml
- **AND** the `commentRangeStart`, `commentRangeEnd` elements with matching ID SHALL
  be removed from document.xml
- **AND** the `commentReference` element SHALL be removed from its containing run
- **AND** the containing run SHALL be removed only if it has no visible content afterward
- **AND** the matching `<w15:commentEx>` entry SHALL be removed from commentsExtended.xml
  if present

#### Scenario: delete root comment cascade-deletes all descendants
- **GIVEN** a root comment (ID N) with reply comments (possibly nested multi-level)
- **WHEN** `deleteComment` is called with commentId N
- **THEN** the root comment AND all descendant comments SHALL be removed from comments.xml
- **AND** all corresponding `<w15:commentEx>` entries SHALL be removed from
  commentsExtended.xml if present
- **AND** range markers for the root comment SHALL be removed from document.xml

#### Scenario: delete a leaf reply comment
- **GIVEN** a root comment with a reply (ID R) that has no children
- **WHEN** `deleteComment` is called with commentId R
- **THEN** only the reply SHALL be removed from comments.xml
- **AND** its `<w15:commentEx>` entry SHALL be removed from commentsExtended.xml if present
- **AND** the parent comment and its range markers SHALL remain intact

#### Scenario: delete a non-leaf reply cascades to its descendants
- **GIVEN** a root comment with reply (ID R1) which itself has a reply (ID R2)
- **WHEN** `deleteComment` is called with commentId R1
- **THEN** R1 AND R2 SHALL be removed from comments.xml
- **AND** their `<w15:commentEx>` entries SHALL be removed if present
- **AND** the root comment SHALL remain intact

#### Scenario: comment not found returns error
- **WHEN** `deleteComment` is called with a commentId that does not exist
- **THEN** the function SHALL throw an error indicating the comment was not found

### Requirement: Eligible comments convert to footnotes transactionally

The system SHALL convert selected root Word comments to footnotes after complete
preflight, place each reference at the comment range's visible endpoint, preserve
operative text and unselected content, and return a complete disposition report.

#### Scenario: [SDX-PRIM-210] Selected comments become footnotes
- **GIVEN** supported root comments selected explicitly or by an all-comments selector
- **WHEN** conversion succeeds
- **THEN** each selected comment SHALL produce one footnote reference and definition
- **AND** obsolete comment markers, references, and definitions SHALL be removed
- **AND** substantive footnotes and unselected comments SHALL remain unchanged

#### Scenario: [SDX-PRIM-211] Unsupported selection is atomic
- **GIVEN** a selected comment with an unsupported anchor or invalid presentation styling
- **WHEN** conversion is requested
- **THEN** preflight SHALL fail before publishing output
- **AND** no selected or unselected note SHALL be partially mutated

#### Scenario: [SDX-PRIM-212] Footnote markers render as superscript
- **GIVEN** a source whose `FootnoteReference` character style is absent or incomplete
- **WHEN** a converted footnote is emitted
- **THEN** its body reference and definition reference SHALL carry explicit superscript run properties

### Requirement: Thread flattening is explicit and reported as lossy

Threaded comments SHALL fail conversion by default and SHALL flatten only under
an explicit policy that preserves deterministic message order.

#### Scenario: [SDX-PRIM-213] Thread is rejected by default
- **GIVEN** a selected root comment with replies
- **WHEN** conversion is requested without flattening
- **THEN** conversion SHALL fail before mutation

#### Scenario: [SDX-PRIM-214] Explicit flattening is auditable
- **GIVEN** a selected thread and explicit flattening
- **WHEN** conversion succeeds
- **THEN** the root and replies SHALL appear in deterministic order
- **AND** the report SHALL mark the transformation as lossy


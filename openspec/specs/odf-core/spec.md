# odf-core Specification

## Purpose
TBD - created by archiving change update-docx-to-odf-style-fidelity. Update Purpose after archive.
## Requirements
### Requirement: DOCX to ODT conversion style fidelity

`convertDocxToOdt` SHALL map the style classes the phase 1+2 converter downgraded, removing
their lossiness entries on documents where the source data is available. Font face, size, and
color runs SHALL become deduped automatic text styles (`style:font-name`, `fo:font-size`,
`fo:color`) with every used font face declared in `office:font-face-decls`. Paragraph alignment
and indentation from the document view SHALL become deduped automatic paragraph styles
(`fo:text-align`, `fo:margin-left`, `fo:text-indent`); list-item paragraphs receive alignment
only. Named heading styles and `Standard` in `styles.xml` SHALL be seeded from the source
document's style definitions when present. Highlight runs SHALL carry the source highlight
color mapped from the ECMA-376 palette rather than normalizing to yellow. Table cell borders
SHALL honor an explicit `w:tblBorders` (including explicitly borderless tables) and
`table:table-column` widths SHALL follow `w:tblGrid`. Text-empty body-level paragraphs SHALL be
preserved as empty `text:p` elements; any paragraph the view fails to surface that is not a
text-empty body paragraph remains reported in the lossiness report.

#### Scenario: [CONV-14] Font face, size, and color runs become automatic text styles
- **WHEN** runs carrying `w:rFonts`/`w:sz`/`w:color` (e.g. 22pt Georgia, red text) are converted in full formatting mode
- **THEN** each run is wrapped in a `text:span` whose automatic style carries the matching `style:font-name`, `fo:font-size` (points), and `fo:color` (`#RRGGBB`), every used face is declared in `office:font-face-decls`, identical font tuples share one style, and no `font-formatting-dropped` lossiness entry is reported

#### Scenario: [CONV-15] Paragraph alignment and indentation become automatic paragraph styles
- **WHEN** paragraphs with center/right/justify alignment and left or first-line indents are converted
- **THEN** each emits a `text:p` referencing an automatic paragraph style with the mapped `fo:text-align` (`center`/`end`/`justify`) and `fo:margin-left`/`fo:text-indent` in points, deviating-format paragraphs share deduped styles, and default left-aligned unindented paragraphs keep the plain named style

#### Scenario: [CONV-16] Named styles are seeded from the source document
- **WHEN** a source whose `styles.xml` defines `Heading1` (e.g. 20pt, non-bold, colored) and `Normal` (e.g. 11pt Georgia) is converted
- **THEN** the output `styles.xml` `Heading_20_1` carries the source font size, weight, and color, `Standard` carries the source body font, and properties the source style chain does not specify fall back to the template defaults

#### Scenario: [CONV-17] Highlight colors are preserved
- **WHEN** runs highlighted `green` and `cyan` are converted
- **THEN** their `text:span` automatic styles carry `fo:background-color` `#00ff00` and `#00ffff` respectively instead of normalizing to yellow

#### Scenario: [CONV-18] Table borders and column widths follow the source
- **WHEN** a table with explicit `w:tblBorders` set to `none` and a `w:tblGrid` with unequal column widths is converted alongside a table with a declared 1pt border
- **THEN** the borderless table's cell style carries `fo:border="none"`, the bordered table's cell style carries the declared width and color, and `table:table-column` elements reference automatic styles whose `style:column-width` matches the source grid proportions in points

#### Scenario: [CONV-19] Text-empty body paragraphs are preserved as spacing
- **WHEN** a document with text-empty paragraphs between body paragraphs (leading, mid-document, and trailing) is converted
- **THEN** each body-level empty paragraph emits an empty `text:p` at its source position and no `unsurfaced-paragraphs-dropped` entry is reported

### Requirement: ODF Archive Handling

The system SHALL provide an `OdfArchive` that loads and saves `.odt` files as ODF
packages. `load()` SHALL reject a buffer missing `content.xml` or
`META-INF/manifest.xml`. `save()` SHALL emit the `mimetype` entry first and stored
uncompressed (no DEFLATE) — including across a load → modify → save round trip, which
requires rebuilding the archive rather than re-saving the loaded handle — and SHALL
preserve every entry the caller did not modify with byte-identical decompressed
content (the compressed container bytes may differ). The archive SHALL expose
part-path constants for `content.xml`, `styles.xml`, `meta.xml`, and
`META-INF/manifest.xml`.

#### Scenario: [OARCH-01] Load a valid `.odt`
- **WHEN** `OdfArchive.load(buffer)` is called with a real `.odt`
- **THEN** the archive loads and exposes `content.xml`

#### Scenario: [OARCH-02] Reject a non-ODF package
- **WHEN** `OdfArchive.load(buffer)` is called with a buffer lacking `content.xml` or `META-INF/manifest.xml`
- **THEN** loading fails with an invalid-ODF error

#### Scenario: [OARCH-03] mimetype is first and uncompressed after a load→save round trip
- **WHEN** an existing `.odt` is loaded, an entry is modified, and the archive is saved
- **THEN** the resulting ZIP's first entry is `mimetype`, stored uncompressed (method 0), with value `application/vnd.oasis.opendocument.text`

#### Scenario: [OARCH-04] Untouched entries are preserved
- **WHEN** only `content.xml` is modified and the archive is saved
- **THEN** every other entry (styles.xml, meta.xml, manifest, media) has decompressed content byte-identical to the input

### Requirement: ODF Archive Safety Guard

The system SHALL validate an ODF buffer before parsing using the format-agnostic
ZIP-entry inspection shared with DOCX (entry-count, single-entry size, total
uncompressed size, and compression-ratio limits), and SHALL additionally assert the
package declares the OpenDocument text mimetype. Unsafe or non-ODF archives SHALL be
rejected with an actionable error.

#### Scenario: [OSAFE-01] Reject a zip-bomb-shaped archive
- **WHEN** an ODF buffer exceeds the compression-ratio or uncompressed-size limits
- **THEN** the guard rejects it with an archive-safety error

#### Scenario: [OSAFE-02] Reject a ZIP without the ODF mimetype
- **WHEN** a ZIP without an `application/vnd.oasis.opendocument.text` mimetype is validated
- **THEN** the guard rejects it as not a valid `.odt`

### Requirement: ODF Document View and Stable Paragraph IDs

The system SHALL parse `content.xml` into a document-ordered list of block-level text
elements (`text:p` and `text:h`), including paragraphs nested inside
`table:table-cell`. Each element SHALL receive a deterministic structural paragraph
ID that is identical across reopens for identical stored bytes. The view SHALL return
a paragraph's visible text by ID.

#### Scenario: [ODV-01] Enumerate body paragraphs and headings
- **WHEN** a `.odt` with `text:p` and `text:h` blocks is parsed
- **THEN** all blocks appear in document order, each with a structural ID and its visible text

#### Scenario: [ODV-02] Include table-cell paragraphs
- **WHEN** the document contains a `table:table` with text in cells
- **THEN** the cell paragraphs are enumerated in document order alongside body paragraphs

#### Scenario: [ODV-03] IDs are deterministic across reopen
- **WHEN** the same stored `.odt` bytes are parsed twice
- **THEN** the structural paragraph IDs are identical

#### Scenario: [ODV-04] Read paragraph text by ID
- **WHEN** `getParagraphTextById(id)` is called with a valid ID
- **THEN** the visible text of that paragraph is returned

### Requirement: ODF Text Replacement

The system SHALL replace text within a paragraph identified by structural ID,
updating `content.xml` while preserving surrounding document structure. The
paragraph's visible text SHALL be computed by concatenating descendant text and
expanding `text:s` (to N spaces) and `text:tab` (to a tab). In Phase 1, replacement
SHALL be performed only when the matched region maps to a contiguous span within a
single `#text` node; a match that crosses node/element boundaries or includes an
expanded `text:s` / `text:tab` SHALL be rejected transactionally with
`MATCH_SPANS_MULTIPLE_NODES` and SHALL leave the document unchanged. The system SHALL
report `TEXT_NOT_FOUND` when the find text is absent and an anchor-not-found error
when the ID does not resolve.

#### Scenario: [OTR-01] Replace text contained in a single text node
- **WHEN** `replaceTextById(id, findText, replaceWith)` targets a body paragraph where `findText` lies within one `#text` node
- **THEN** the paragraph's text reflects the replacement and other paragraphs are unchanged

#### Scenario: [OTR-02] Replace text in a table cell
- **WHEN** `replaceTextById` targets a table-cell paragraph and the match lies within one `#text` node
- **THEN** the cell text is updated correctly

#### Scenario: [OTR-03] Missing find text is reported
- **WHEN** `findText` does not occur in the targeted paragraph's visible text
- **THEN** a `TEXT_NOT_FOUND` error is returned and the document is unchanged

#### Scenario: [OTR-04] Span-crossing match is rejected without mutation
- **WHEN** the match spans multiple `#text` nodes (e.g. across a `text:span`) or includes an expanded `text:s` / `text:tab`
- **THEN** a `MATCH_SPANS_MULTIPLE_NODES` error is returned and the document is unchanged

### Requirement: ODF Round-Trip Safety

After an open → replace_text → save → reopen cycle, the system SHALL guarantee
semantic and structural preservation (not byte equality): the `mimetype` remains
first and uncompressed, all unmodified entries are byte-identical, `content.xml`
remains well-formed, the edited paragraph reads back the expected text, and every
unchanged paragraph's text is preserved. A LibreOffice headless open SHALL be
exercised as compatibility evidence where `soffice` is available.

#### Scenario: [ORTS-01] Edited document reopens with expected text
- **WHEN** a `.odt` is opened, a paragraph is edited via `replace_text`, saved, and reopened
- **THEN** the edited paragraph reads the post-replace text and all other paragraphs are unchanged

#### Scenario: [ORTS-02] Saved `.odt` opens in LibreOffice
- **WHEN** `soffice` is available and the saved `.odt` is converted headlessly
- **THEN** the conversion succeeds with no error (skipped with a logged warning when `soffice` is absent)

### Requirement: ODF Paragraph Insertion

`OdfDocument` SHALL provide `insertParagraph(id, text, position)` that inserts one or more
block-level paragraphs (`text:p`) before or after the paragraph identified by `id`. The
method SHALL split `text` on blank lines (`\n{2,}`) into separate paragraphs and map a single
newline within a block to a `text:line-break`. It SHALL inherit the anchor paragraph's
`text:style-name` only when the anchor is itself a `text:p`; when the anchor is a heading
(`text:h`), the inserted blocks SHALL be default body paragraphs without the heading style.

Existing paragraph IDs SHALL remain stable; insertion SHALL rebuild document order and
return the inserted blocks' monotonically allocated session IDs in document order. A
non-resolving anchor `id` SHALL return an `ANCHOR_NOT_FOUND` result rather than throwing.

#### Scenario: [OINS-01] Insert after a body paragraph
- **WHEN** `insertParagraph(id, "New text", "AFTER")` is called for a `text:p` anchor
- **THEN** a new `text:p` carrying the anchor's style is inserted immediately after it, and its new session ID is returned

#### Scenario: [OINS-02] Insert before, heading anchor does not propagate heading style
- **WHEN** `insertParagraph(id, "Body", "BEFORE")` is called for a `text:h` anchor
- **THEN** a default body `text:p` (no heading style) is inserted immediately before it

#### Scenario: [OINS-03] Blank lines split into multiple paragraphs
- **WHEN** `text` contains a blank line (`\n\n`)
- **THEN** multiple `text:p` blocks are created and all of their new IDs are returned

#### Scenario: [OINS-04] Unknown anchor returns ANCHOR_NOT_FOUND
- **WHEN** `insertParagraph` is called with an id that does not resolve to a block
- **THEN** an `{ ok: false, code: 'ANCHOR_NOT_FOUND' }` result is returned (no throw)

### Requirement: ODF Annotations (read/write)

`OdfDocument` SHALL provide `addComment(params)` and `getComments()` backed by ODF
`office:annotation` markup inline in `content.xml`.

`addComment` SHALL insert an `office:annotation` carrying `dc:creator`, `dc:date`, and a `text:p`
body, with an `office:name` allocated so it collides with no existing annotation name. When a
visible `start`/`end` range is omitted, the annotation SHALL bracket the whole anchor paragraph by
structural insertion (annotation as the first inline child, `office:annotation-end` after the last
inline child) independent of text segmentation; an empty paragraph SHALL receive a single point
annotation. When a range is given, the annotation SHALL bracket exactly that range by splitting the
host `#text` node, and a range that crosses inline node boundaries SHALL return a
`MATCH_SPANS_MULTIPLE_NODES` result rather than throwing.

`getComments` SHALL return every annotation in document order with its id (parsed from
`office:name`), author (`dc:creator`), date (`dc:date` or null), body text, and the session id of
the anchor paragraph.

An annotation's body SHALL NOT appear in `getParagraphs()` visible text and SHALL NOT register as a
paragraph block: both `collectBlocks` and the visible-text walk SHALL skip `office:annotation` /
`office:annotation-end` subtrees.

#### Scenario: [OANN-01] addComment brackets a range
- **WHEN** `addComment` is called with a visible `start`/`end` range inside a single text node
- **THEN** an `office:annotation` is inserted at `start` and an `office:annotation-end` with the same `office:name` at `end`

#### Scenario: [OANN-02] getComments reads annotation metadata
- **WHEN** `getComments` is called on a document containing an annotation
- **THEN** the returned record carries the `dc:creator` author, the `dc:date` date, the body text, and the anchor paragraph's session id

#### Scenario: [OANN-03] Whole-paragraph anchoring survives spans and spaces
- **WHEN** `addComment` is called with no range on a paragraph containing `text:span` / `text:s` content
- **THEN** the annotation brackets the entire paragraph via structural insertion without a `MATCH_SPANS_MULTIPLE_NODES` failure

#### Scenario: [OANN-04] Cross-node ranged match is rejected
- **WHEN** `addComment` is called with a range that crosses inline node boundaries
- **THEN** an `{ ok: false, code: 'MATCH_SPANS_MULTIPLE_NODES' }` result is returned (no throw)

#### Scenario: [OANN-05] Annotation body does not leak into the paragraph stream
- **WHEN** a paragraph carries an `office:annotation` whose body is a `text:p`
- **THEN** `getParagraphs()` returns only the host paragraph's visible text (without the comment body) and creates no phantom block for the annotation body

### Requirement: DOCX to ODT conversion

`@usejunior/odf-core` SHALL export `convertDocxToOdt(docx: Buffer, options?)` returning
`{ odt: Buffer, lossiness: LossinessEntry[] }`. The conversion SHALL be native (no external binary
at runtime) and semantic: it traverses the docx-core document view
(`buildDocumentView({ showFormatting: true, formattingMode: 'full' })`) and emits a fresh ODT
package. Constructs without a mapped equivalent SHALL be downgraded and recorded in the lossiness
report, never dropped silently.

The produced package SHALL satisfy ODF packaging rules: `mimetype` first and STORED, a complete
`META-INF/manifest.xml`, `office:version="1.3"` document roots, and a passing
`validateOdfArchiveSafety`. Visible body text SHALL be preserved, including multi-space runs and
tabs (`text:s`/`text:tab`). Word-style headings SHALL become `text:h` with the mapped outline
level; bold/italic/underline runs SHALL become `text:span`s referencing deduped automatic styles;
hyperlinks SHALL become `text:a` with an XML-unescaped `xlink:href` vetted by the shared href
safety check. Auto-numbered and bullet lists SHALL become nested `text:list` structures with
synthesized `text:list-style`s; manually-labelled (legal-numbered) paragraphs SHALL keep their
literal label as plain paragraph text. Tables SHALL become `table:table` with a complete
rectangular grid.

#### Scenario: [CONV-01] Conversion produces a safe, valid ODT package
- **WHEN** a `.docx` buffer is converted
- **THEN** the output's first ZIP entry is an uncompressed `mimetype` of `application/vnd.oasis.opendocument.text`, `META-INF/manifest.xml` enumerates every part, and `validateOdfArchiveSafety` returns `ok: true`

#### Scenario: [CONV-02] Body paragraph visible text is preserved
- **WHEN** a `.docx` with plain body paragraphs (including multi-space runs and tabs) is converted
- **THEN** the `.odt` paragraphs' visible text (with `text:s`/`text:tab` expanded) matches the source paragraphs' visible text

#### Scenario: [CONV-03] Word-style headings become text:h with mapped outline level
- **WHEN** a paragraph styled `Heading1`..`Heading6` (and one heuristic title paragraph) is converted
- **THEN** the Word-style headings emit `<text:h text:outline-level="1..6">` referencing `Heading_20_N` styles while the heuristic title remains a `text:p`

#### Scenario: [CONV-04] Bold, italic, and underline runs become deduped text:span styles
- **WHEN** runs carrying bold, italic, underline, and nested combinations (e.g. bold+italic) are converted
- **THEN** each formatted run is wrapped in `text:span` referencing an automatic style whose `style:text-properties` carry the matching `fo:font-weight`/`fo:font-style`/`style:text-underline-style`, and identical format sets share one style name

#### Scenario: [CONV-05] Hyperlinks become text:a and unsafe schemes degrade
- **WHEN** a run inside a `w:hyperlink` with an `https:` target and another with a `javascript:` target are converted
- **THEN** the safe link becomes `<text:a xlink:type="simple" xlink:href="…">` with the URL not double-escaped, and the unsafe link degrades to plain text with a lossiness entry

#### Scenario: [CONV-06] Auto-numbered lists become nested text:list with mapped number formats
- **WHEN** auto-numbered paragraphs spanning multiple `ilvl` levels (including a level jump) and OOXML `numFmt` values `decimal`/`lowerLetter`/`upperRoman` are converted
- **THEN** the output nests `text:list`/`text:list-item` to the matching depth without malformed structure, and the synthesized `text:list-style` levels carry `style:num-format` `1`/`a`/`I` respectively

#### Scenario: [CONV-07] Bullet lists become text:list with a bullet list style
- **WHEN** bullet-list paragraphs are converted
- **THEN** they emit `text:list` items whose list style uses `text:list-level-style-bullet`

#### Scenario: [CONV-08] Manual and legal list labels stay literal paragraph text
- **WHEN** paragraphs with manual labels (e.g. `Section 2.1`, `(a)`) that are not auto-numbered are converted
- **THEN** they emit plain `text:p` elements whose visible text includes the literal label, and no `text:list` wraps them

#### Scenario: [CONV-09] Tables become a complete rectangular grid
- **WHEN** a table with header rows, a multi-paragraph cell, and grid gaps is converted
- **THEN** the output `table:table` declares the full column count, leading header rows sit in `table:table-header-rows`, grid gaps are filled with empty cells (recorded in the lossiness report), and the multi-paragraph cell keeps separate `text:p` children

#### Scenario: [CONV-10] Dropped constructs are reported, not silent
- **WHEN** a document containing unmappable constructs (e.g. grid gaps) is converted
- **THEN** the result's `lossiness` array names each downgraded construct with a count

#### Scenario: [CONV-11] Converted output reopens through odf-core with matching text
- **WHEN** the converted buffer is reloaded via `OdfArchive.load` and `OdfDocument.fromContentXml`
- **THEN** loading succeeds and `getParagraphs()` visible text matches the source document's visible text

#### Scenario: [CONV-12] A real contract document converts end-to-end
- **WHEN** the bundled NVCA `.docx` fixture (and the open-agreements NDA fixtures) are converted
- **THEN** each output passes `validateOdfArchiveSafety`, reopens via `OdfDocument`, and its visible text matches the source document view's visible text

#### Scenario: [CONV-13] Output structurally agrees with a LibreOffice-converted reference
- **WHEN** LibreOffice is available and usable (a trivial preflight oracle job succeeds) and the same `.docx` is converted both natively and via the LibreOffice oracle
- **THEN** the two `.odt` outputs agree on visible text and paragraph/heading/list/table structure; when soffice is absent or the preflight probe fails, the test skips with a logged warning instead of failing

### Requirement: Scoped inline conversion formatting
The ODF inline emitter SHALL restore each outer formatting scope after its inner
repeated tag closes, inherit omitted nested font attributes, and keep scope state
local to one appended paragraph. It SHALL tolerate extra closes and crossing tags.

#### Scenario: Repeated formatting and siblings
- **WHEN** bold, italic, underline, highlight, or font tags repeat inside an outer tag
- **THEN** closing an inner tag restores the outer value until its own closing tag
- **AND** following unformatted siblings use default formatting

#### Scenario: Malformed and empty scopes
- **WHEN** nested tags are empty, crossing tags close, or extra closing tags occur
- **THEN** each tag affects only its own scope without underflow or paragraph leakage

### Requirement: Safe nested hyperlink degradation
The ODF inline emitter SHALL activate only a sanitized outermost hyperlink, flatten
nested links into that scope, and report every nested link as `nested-hyperlink`.
Rejected URLs SHALL retain `unsafe-hyperlink-href` reporting.

#### Scenario: Safe outer link with nested links
- **WHEN** safe or rejected inner URLs occur within a safe outer link
- **THEN** all enclosed text remains in the outer link until the outer close
- **AND** following siblings are outside that link

#### Scenario: Rejected outer link
- **WHEN** a rejected outer URL encloses a safe inner URL at any depth
- **THEN** neither URL becomes active and following sibling links work normally

### Requirement: ODF paragraph comparison + tracked-changes emission (`compareOdf`)

`@usejunior/odf-core` SHALL provide `compareOdf(originalContentXml, revisedContentXml, opts)`
returning `{ contentXml, stats: { insertions, deletions, modifications } }`, where `contentXml`
is a redline `content.xml` carrying ODF tracked-changes markup and `stats` counts the
changes. `compareOdf` SHALL take `content.xml` **strings** and parse each exactly
once internally; it SHALL NOT require any DOM Element to cross the package boundary and SHALL
NOT add a public DOM accessor to `OdfDocument`.

The diff SHALL be a pure paragraph-level LCS over the two documents' block text (the same block
set `getParagraphs()` enumerates), kept in a separate module from emission and unit-tested in
isolation. A changed paragraph that is not paired as a modify pair by "ODF intra-paragraph
comparison" SHALL be emitted as a deletion plus an insertion.

The emitter SHALL write a `text:tracked-changes` container as the first child of `office:text`,
with one `text:changed-region` per change (unique `xml:id` + `text:id` allocated `ctN` by
scanning existing ids; `office:change-info` carrying `dc:creator` from `opts.author` and a
`dc:date`):
- An **inserted** paragraph with a following kept paragraph SHALL be bracketed by
  `text:change-start` (inline at the start of the inserted `text:p`) and `text:change-end`
  (inline at the start of the following kept paragraph), referencing a `text:insertion` region;
  the inserted content SHALL remain inline. An inserted paragraph at **end of document** (no
  following kept paragraph) SHALL instead place `text:change-start` at the **end of the
  preceding kept paragraph** and `text:change-end` at the **end of the inserted paragraph**,
  unless that preceding paragraph is inside a table (see the table-boundary rule below).
- A **run of one or more consecutive deleted** paragraphs SHALL be stored as a single
  `text:deletion` region (the deleted `text:p`s in document order plus one empty merge-artifact
  `text:p`, except in the table-boundary cases below) with a single inline `text:change` marker.
  Outside the table-boundary cases, the marker SHALL be placed in the nearest *surviving* (kept)
  paragraph — at the start of the following surviving paragraph (forward merge) or the end of
  the preceding surviving paragraph (backward merge for a run reaching end-of-document) —
  **skipping over other deleted paragraphs**; it SHALL NEVER anchor to a
  paragraph that is itself deleted. `text:change` SHALL NOT be emitted as a direct block child
  of `office:text` (it is an inline element). When a deletion run has no surviving paragraph to
  anchor to (every paragraph deleted), the emitter SHALL fail closed rather than emit
  schema-invalid markup.
- A **whole-paragraph replacement** (a changed paragraph that is not a modify pair, see "ODF
  intra-paragraph comparison") SHALL be emitted as a deletion of the old paragraph plus an
  insertion of the new one. When the deletion's inline `text:change`
  marker and the insertion's `text:change-start` target the same position (the start of the
  inserted replacement paragraph), the `text:change` (deletion) marker SHALL be emitted BEFORE
  the `text:change-start` (insertion) marker.
- A deletion run whose following paragraph belongs to an inserted run that itself reaches
  **end of document** (a whole-paragraph replacement of the LAST paragraph) SHALL anchor
  **backward** — empty merge artifact first, inline `text:change` marker at the end of the
  preceding surviving paragraph, BEFORE the insertion's end-anchored `text:change-start` — so
  the marker stays outside the insertion span and rejecting the insertion cannot remove the
  deletion's restore point. (A forward marker would sit inside the inserted paragraph, and
  reject-all would merge the preceding paragraph with the restored one and leave a trailing
  empty paragraph.) When no preceding paragraph exists (`revisedCursor` 0), the forward
  placement stands. When the preceding surviving paragraph is inside a table, the
  table-boundary rule applies instead.
- **Table boundary at end of document.** When the backward anchor for an end-of-document
  change would be a paragraph inside a table cell, the emitter SHALL NOT anchor there, and the
  table-cell paragraph SHALL carry no change markers:
  - An end-of-document insertion SHALL bracket only the inserted run (`text:change-start` at
    the start of its first paragraph, `text:change-end` at the end of its last).
  - A replacement of the last paragraphs (a deletion run followed by an inserted run reaching
    end-of-document) SHALL bracket only the inserted run, and SHALL place the deletion's
    `text:change` marker at the start of the first inserted paragraph, immediately before the
    insertion's `text:change-start`.
  - A pure end-of-document deletion SHALL anchor its `text:change` marker at the start of a
    residual empty body paragraph appended after the table.
  In the replacement and pure-deletion cases the `text:deletion` region SHALL store only the
  deleted paragraphs, without a merge artifact, because the residual empty paragraph left on
  reject is the merge slot.

`compareOdf` SHALL preserve the unchanged paragraphs' visible text and the rest of the revised
document (styles, manifest, untouched parts) so the redline round-trips.

An emitted redline's deleted content SHALL NOT appear in `getParagraphs()`: both `collectBlocks`
and the visible-text walk SHALL skip the `text:tracked-changes` subtree.

#### Scenario: [OCMP-01] Paragraph LCS yields an insert/delete/equal edit script
- **WHEN** the diff runs over an original and a revised paragraph-text array that differ by one added and one removed paragraph
- **THEN** the edit script marks the added paragraph `insert`, the removed paragraph `delete`, and the common paragraphs `equal`

#### Scenario: [OCMP-02] Inserted paragraph is bracketed by change-start/-end
- **WHEN** `compareOdf` emits an inserted paragraph
- **THEN** a `text:change-start` sits at the start of the inserted `text:p`, a `text:change-end` with the same `text:change-id` sits at the start of the following kept paragraph, and a matching `text:changed-region`/`text:insertion` exists

#### Scenario: [OCMP-03] Deleted middle paragraph uses a forward-merge anchor
- **WHEN** `compareOdf` deletes a paragraph that has a following kept paragraph
- **THEN** an inline `text:change` marker sits at the start of the following kept paragraph and the deleted content is stored in a `text:deletion` region (no `text:change` is a block child of `office:text`)

#### Scenario: [OCMP-04] Deleted last paragraph uses a backward-merge anchor
- **WHEN** `compareOdf` deletes the last paragraph (no following kept paragraph) and the preceding kept paragraph is a body paragraph, not one inside a table
- **THEN** an inline `text:change` marker sits at the end of the preceding kept paragraph and the deleted content is stored in a `text:deletion` region

#### Scenario: [OCMP-05] Change ids are unique and reserve the reader's id space
- **WHEN** `compareOdf` emits multiple changes
- **THEN** each `text:changed-region` carries a unique `xml:id`/`text:id` allocated by scanning existing ids, with no collisions

#### Scenario: [OCMP-06] Deleted content does not leak into the paragraph stream
- **WHEN** `getParagraphs()` is called on a redline document containing a `text:tracked-changes` container
- **THEN** it returns only the body paragraphs (with their visible text) and creates no phantom block for the deleted `text:p`s stored in `text:deletion`

#### Scenario: [OCMP-07] Consecutive deletions coalesce into one region
- **WHEN** `compareOdf` deletes two or more consecutive paragraphs that have a following surviving paragraph
- **THEN** a single `text:changed-region`/`text:deletion` stores all the deleted `text:p`s in order with one empty merge artifact, and a single inline `text:change` marker sits in the following surviving paragraph (none of the deleted paragraphs is used as an anchor)

#### Scenario: [OCMP-08] Consecutive deletion run at end of document
- **WHEN** `compareOdf` deletes the final two or more paragraphs (no following surviving paragraph) and the preceding surviving paragraph is a body paragraph, not one inside a table
- **THEN** a single `text:deletion` region stores the empty merge artifact first then the deleted `text:p`s, and a single inline `text:change` marker sits at the end of the preceding surviving paragraph

#### Scenario: [OCMP-09] Insertion at end of document brackets backward
- **WHEN** `compareOdf` inserts a paragraph after the last paragraph of the document, and that last paragraph is a body paragraph, not one inside a table
- **THEN** `text:change-start` sits at the end of the preceding kept paragraph and `text:change-end` sits at the end of the inserted paragraph

#### Scenario: [OCMP-10] Modified paragraph orders deletion before insertion markers
- **WHEN** `compareOdf` emits a whole-paragraph replacement whose deletion `text:change` and insertion `text:change-start` target the start of the same replacement paragraph
- **THEN** the `text:change` (deletion) marker precedes the `text:change-start` (insertion) marker in that paragraph

#### Scenario: [OCMP-11] Replaced last paragraph anchors the deletion backward, outside the insertion bracket
- **WHEN** `compareOdf` emits a whole-paragraph replacement of the LAST paragraph (a deletion run immediately followed by an inserted run reaching end-of-document) and the preceding surviving paragraph is a body paragraph, not one inside a table
- **THEN** the deletion stores the empty merge artifact first and its inline `text:change` marker sits at the end of the preceding surviving paragraph, BEFORE the insertion's end-anchored `text:change-start` (never inside the inserted replacement paragraph), so LibreOffice's reject-all restores the original paragraphs without merging or leaving a trailing empty paragraph

### Requirement: ODF intra-paragraph comparison (modify pairs + inline tracked changes)

`compareOdf` SHALL detect **modify pairs**: an aligned-but-differing original/revised paragraph
pair whose Jaccard word-overlap (lowercased, punctuation-stripped word sets) is at least
`opts.similarityThreshold` (default `0.25`). Pairing SHALL run as a post-pass over the
paragraph-level LCS, inside each gap (a run of deletes followed by a run of inserts between two
anchors), using an order-constrained, deterministic DP that maximizes the pair count and then
the total similarity; at ties, pairing beats skipping and skipping a delete beats skipping an
insert. Empty paragraphs SHALL never pair. Below-threshold pairs SHALL keep the
whole-paragraph delete+insert representation.

For a modify pair, the engine SHALL diff **within** the paragraph using a pure token-level LCS
over the two visible-text strings (tokens are maximal whitespace or non-whitespace runs — a
partition, so spans land on word boundaries and map losslessly to char offsets), with the
common token prefix/suffix trimmed before the DP. A replaced word SHALL surface as a `delete`
span immediately followed by an `insert` span sharing the same revised offset.

The emitter SHALL keep the modify pair's revised paragraph in place and emit inline markup:
- An **inserted span** SHALL remain inline, bracketed by `text:change-start` and
  `text:change-end` markers referencing a `text:insertion` changed-region.
- A **deleted span** SHALL leave a single inline `text:change` point marker at the deletion
  offset; its content SHALL move out-of-line into a `text:deletion` changed-region holding one
  block element **mirroring the host block** (`text:p` or `text:h`, carrying its
  `text:style-name` and, for headings, `text:outline-level`) with the deleted inline content —
  and NO empty merge-artifact paragraph, since no paragraph break was deleted. Inline
  formatting (`text:span`, hyperlinks) of the deleted content SHALL be preserved in the stored
  copy.
- Span boundaries SHALL be mapped onto the revised paragraph's DOM by splitting `#text` nodes
  and `text:s` runs (rebalancing `text:c`) at the visible offsets; `text:tab` and
  `text:line-break` are length-1 and SHALL only ever be covered whole. Markers SHALL sit at the
  split point's natural nesting depth.
- When a deleted span and an inserted span share an offset (a replacement), the insertion
  bracket SHALL come first and the `text:change` point marker SHALL follow the
  `text:change-end` — the LibreOffice-authored order. At a single offset the document order
  SHALL be `text:change-end`, then `text:change`, then `text:change-start`. When
  intra-paragraph markers and a whole-paragraph deletion marker share a paragraph start, the
  whole-paragraph `text:change` SHALL precede the intra-paragraph markers.

A modify pair whose spans cannot be mapped cleanly onto the DOM SHALL **degrade** to the
whole-paragraph delete+insert for that pair, decided before any of its markup is
written.

Stats SHALL keep three counters: each successful modify pair adds 1 to `modifications`, each
of its inserted spans adds 1 to `insertions`, and each of its deleted spans adds 1 to
`deletions`; each whole inserted or deleted paragraph adds 1 to `insertions` or `deletions`,
even where consecutive deleted paragraphs share one `text:deletion` region; a degraded pair
counts 1 insertion + 1 deletion and no modification.

The `compareOdf` no-leak invariant SHALL hold unchanged: content stored in `text:tracked-changes`
SHALL NOT appear in `getParagraphs()` or any visible-text walk.

#### Scenario: [OCMPI-01] Inner token diff yields word-boundary spans that reconstruct both strings
- **WHEN** the intra-paragraph diff runs over two visible-text strings differing by one word
- **THEN** it returns equal/delete/insert spans on word boundaries whose equal+delete spans concatenate to the original and equal+insert spans to the revised, with the delete ordered before the insert at the shared offset

#### Scenario: [OCMPI-02] Similar aligned paragraphs pair as modify; dissimilar fall back
- **WHEN** the post-pass examines a gap whose delete/insert pair shares at least the similarity threshold of words (and another whose pair shares almost none)
- **THEN** the similar pair becomes a single `modify` op and the dissimilar pair stays a whole-paragraph delete plus insert

#### Scenario: [OCMPI-03] Inline insertion is bracketed in the kept paragraph
- **WHEN** `compareOdf` processes a modify pair whose revised text adds a word mid-paragraph
- **THEN** the kept paragraph contains `text:change-start` and `text:change-end` around exactly the inserted word, referencing a `text:insertion` region, and the rest of the paragraph is untouched

#### Scenario: [OCMPI-04] Inline deletion leaves a point marker and stores content without a merge artifact
- **WHEN** `compareOdf` processes a modify pair whose revised text removes a word
- **THEN** the kept paragraph contains a single `text:change` point marker at the deletion offset, the `text:deletion` region stores one `text:p` containing exactly the deleted content, and no empty merge-artifact paragraph is added

#### Scenario: [OCMPI-05] A replaced word orders the insertion bracket before the deletion marker
- **WHEN** a modify pair replaces one word (delete span and insert span share an offset)
- **THEN** the `text:change` point marker appears immediately after the insertion's `text:change-end`, matching the LibreOffice-authored replace shape

#### Scenario: [OCMPI-06] Stored inline deletion content does not leak into the paragraph stream
- **WHEN** `getParagraphs()` runs over a redline containing inline modify markup
- **THEN** each modified paragraph's visible text is exactly the revised text and the deleted spans appear nowhere in the paragraph stream

#### Scenario: [OCMPI-07] Intra-paragraph markers compose with whole-paragraph changes at a shared anchor
- **WHEN** a document deletes paragraph N−1 entirely and also has a modify pair at paragraph N with an edit at offset 0
- **THEN** the whole-paragraph deletion's `text:change` marker precedes the intra-paragraph markers at the start of paragraph N and both changes accept/reject independently

#### Scenario: [OCMPI-08] Unmappable modify pairs degrade to whole-paragraph delete+insert
- **WHEN** a modify pair's span mapping fails
- **THEN** that pair is emitted as a whole-paragraph deletion plus insertion with no partial inline markup, and stats count it as one insertion plus one deletion

#### Scenario: [OCMPI-09] Stats count modify pairs, inline spans and whole paragraphs
- **WHEN** a compare produces one modify pair containing two deleted spans and one inserted span plus one whole-paragraph insertion
- **THEN** stats report `modifications: 1`, `deletions: 2`, `insertions: 2`

#### Scenario: [OCMPI-10] Edits touching virtual segments map onto the DOM correctly
- **WHEN** a deleted span covers part of a `text:s` run (or a whole `text:tab`/`text:line-break`)
- **THEN** the `text:s` count is rebalanced at the boundary (tab/line-break copied whole into the stored content) and the redline's visible text equals the revised text

#### Scenario: [OCMPI-11] Formatting spans are preserved in stored deletion content
- **WHEN** a deleted span covers text inside a `text:span` (or crosses its boundary)
- **THEN** the stored deletion content keeps the `text:span` structure for the covered portion and the kept paragraph's remaining formatting is unchanged

#### Scenario: [OCMPI-12] Heading modify pairs store a mirrored `text:h`
- **WHEN** a modify pair's host block is a `text:h` with a deleted span
- **THEN** the `text:deletion` region stores a `text:h` carrying the host's `text:style-name` and `text:outline-level`, and the kept heading carries the point marker inline

#### Scenario: [OCMPI-13] LibreOffice accept/reject round-trips the inline redline
- **WHEN** LibreOffice (when available) runs accept-all and reject-all over a generated redline containing a modify pair plus whole-paragraph changes
- **THEN** accept-all reproduces the revised document's visible paragraph texts and reject-all reproduces the original's

#### Scenario: [OCMPI-14] Adjacent word replacements group into one deletion and one insertion
- **WHEN** the intra-paragraph diff processes adjacent replaced words separated only by whitespace that the token LCS matches as equal (e.g. "Zephyr BioSystems" → "Acme Manufacturing")
- **THEN** the span script contains a single delete+insert pair covering the whole replacement (bridge whitespace absorbed into both sides) rather than interleaved per-word pairs, while delete-only and insert-only runs keep their bridging whitespace as equal


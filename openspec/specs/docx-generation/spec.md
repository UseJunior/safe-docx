# docx-generation Specification

## Purpose
TBD - created by archiving change add-docx-generation. Update Purpose after archive.
## Requirements
### Requirement: Declarative document specification

The library SHALL provide a `generateDocx(spec)` entry point that compiles a plain-data,
JSON-serializable `DocumentSpec` (sections → blocks → inline runs, with document-level
styles and numbering definitions) into a complete DOCX package in one pass. Spec features
whose emitters are not implemented SHALL be rejected with a typed error, never silently
ignored.

#### Scenario: [SDX-GEN-001] a minimal spec compiles to a loadable document
- **GIVEN** a `DocumentSpec` with one section containing one paragraph of plain text
- **WHEN** `generateDocx(spec)` is called
- **THEN** the returned buffer SHALL load via `DocxDocument.load` with the paragraph text intact
- **AND** `validateDocument()` SHALL report zero warnings

#### Scenario: [SDX-GEN-002] the spec is plain JSON-serializable data
- **GIVEN** any valid `DocumentSpec`
- **WHEN** the spec is round-tripped through `JSON.parse(JSON.stringify(spec))` and compiled
- **THEN** the output SHALL be byte-identical to compiling the original spec

#### Scenario: [SDX-GEN-003] unimplemented spec features are rejected loudly
- **GIVEN** a `DocumentSpec` using a spec feature without a shipped emitter — a declared feature whose phase has not landed yet, or an unrecognized block/inline kind arriving from a JSON caller
- **WHEN** `generateDocx(spec)` is called
- **THEN** compilation SHALL fail with a typed error naming the unsupported feature and its path in the spec

#### Scenario: [SDX-GEN-004] dangling references are rejected before emission
- **GIVEN** a paragraph referencing a `styleId` or `numId` absent from the document-level definitions
- **WHEN** `generateDocx(spec)` is called
- **THEN** compilation SHALL fail with a typed error identifying the dangling reference and its path

### Requirement: Package structural integrity

Generated packages SHALL satisfy the structural invariants that reading applications
require to open a document without repair or recovery dialogs: complete content-type
coverage, a closed relationship graph, well-formed parts, and exactly one body-level
`sectPr` positioned last.

#### Scenario: [SDX-GEN-010] the package relationship graph is closed
- **GIVEN** any generated package
- **WHEN** its parts and relationships are enumerated
- **THEN** every relationship target (resolved relative to the owning part, excluding `TargetMode="External"`) SHALL exist in the package
- **AND** every part SHALL be covered by a content-type Default or Override
- **AND** every `r:id` referenced in any part SHALL resolve in that part's relationships

#### Scenario: [SDX-GEN-011] every XML part carries an XML declaration
- **GIVEN** any generated package
- **WHEN** each XML part's bytes are inspected
- **THEN** every part SHALL begin with an `<?xml` declaration

#### Scenario: [SDX-GEN-012] exactly one body-level sectPr, positioned last
- **GIVEN** any generated package
- **WHEN** `word/document.xml` is parsed
- **THEN** the body SHALL contain exactly one body-level `w:sectPr` as its last child

#### Scenario: [SDX-GEN-013] generation is deterministic
- **GIVEN** any valid `DocumentSpec`
- **WHEN** it is compiled twice
- **THEN** the two buffers SHALL be byte-identical (no wall-clock or random inputs)

#### Scenario: [SDX-GEN-014] registered parts require content before assembly
- **GIVEN** a greenfield compilation context with a registered part
- **WHEN** the final file record is assembled before that part has content
- **THEN** assembly SHALL fail with `GenerationInternalError` naming the part
- **AND** supplying its content and retrying SHALL preserve relationship IDs and file ordering
- **AND** allocated but unregistered names SHALL reserve names without requiring content
- **AND** identical registrations SHALL be idempotent while conflicting content types or relationship types SHALL fail without consuming IDs

### Requirement: Sections, page setup, and headers/footers

The compiler SHALL emit per-section page size, margins, page-numbering properties, and
section breaks per ECMA-376 sectPr semantics, and SHALL wire distinct header/footer parts
(default, first-page, even-page) through relationships and content-type overrides so a
cover page can carry different furniture than the body.

#### Scenario: [SDX-GEN-020] page size and margins are emitted in the section properties
- **GIVEN** a section specifying page size and margins in twips
- **WHEN** the document is generated
- **THEN** the section's `w:sectPr` SHALL carry matching `w:pgSz` and `w:pgMar` values

#### Scenario: [SDX-GEN-021] non-final sections end with a dedicated break paragraph
- **GIVEN** a spec with two sections and the default break placement
- **WHEN** the document is generated
- **THEN** the first section SHALL end with a paragraph that has no runs and whose `w:pPr` holds, in order, `w:spacing` with zero before and after spacing and an exact one-twip line, a paragraph-mark `w:rPr` with `w:sz` and `w:szCs` 2, and that section's `w:sectPr`
- **AND** the final section's `w:sectPr` SHALL remain the body's last child

#### Scenario: [SDX-GEN-022] a distinct cover-page header uses the title-page switch
- **GIVEN** a section with a `first` header differing from its `default` header
- **WHEN** the document is generated
- **THEN** the `w:sectPr` SHALL contain `w:titlePg` and both `w:headerReference` entries with type `first` and `default`

#### Scenario: [SDX-GEN-023] header and footer parts are fully wired
- **GIVEN** a section declaring any header or footer
- **WHEN** the document is generated
- **THEN** each declared header/footer SHALL exist as its own part with a content-type override
- **AND** SHALL be referenced from the section via an `r:id` that resolves in the document's relationships

#### Scenario: [SDX-GEN-024] page numbering format and start are honored
- **GIVEN** a section specifying a page-number format and start value
- **WHEN** the document is generated
- **THEN** the section's `w:sectPr` SHALL carry a matching `w:pgNumType`

### Requirement: Field codes with cached results

PAGE and NUMPAGES fields SHALL be emitted as complete five-part field runs — begin,
instruction text, separate, cached result, end — with the cached result required by the
spec type, so reading applications display correct values without recomputation prompts.

#### Scenario: [SDX-GEN-030] a PAGE field is structurally complete
- **GIVEN** a footer paragraph containing a PAGE field with cached result "1"
- **WHEN** the document is generated
- **THEN** the footer SHALL contain, in order: `fldChar begin`, `w:instrText` with the PAGE instruction and preserved spacing, `fldChar separate`, a run whose text is "1", and `fldChar end`

#### Scenario: [SDX-GEN-031] a NUMPAGES field carries its cached result
- **GIVEN** a footer containing "Page X of Y" composed of PAGE and NUMPAGES fields with cached results
- **WHEN** the document is generated
- **THEN** both fields SHALL be complete five-part sequences whose cached result runs render the cached text

#### Scenario: [SDX-GEN-032] field pairing holds in every story part
- **GIVEN** any generated package containing fields in body, headers, or footers
- **WHEN** each story part is scanned
- **THEN** every `fldChar begin` SHALL be closed by a matching `end` in the same story, and fields MAY nest and span paragraphs within it
- **AND** a field SHALL have at most one `separate`, which is optional, so a field with no result (such as a TC entry) is begin, instruction text and end
- **AND** `w:instrText` SHALL appear only while at least one open field in the same story is still in its code region, that is, after its begin and before its `separate`, or before its end when it has no `separate`

### Requirement: Named styles and run formatting

The compiler SHALL emit a `styles.xml` part containing document defaults, a Normal style,
and every declared named style. It SHALL emit each supported direct run property (bold,
italic, underline, color, font, size) at most once and SHALL emit paragraph properties
(alignment, spacing, indentation, tabs) in the child order required by the WML schema.

#### Scenario: [SDX-GEN-040] declared styles are emitted into the style table
- **GIVEN** a spec declaring a named paragraph style based on Normal
- **WHEN** the document is generated
- **THEN** `word/styles.xml` SHALL contain document defaults, Normal, and the declared style with its `basedOn` link
- **AND** paragraphs referencing the style SHALL carry the matching `w:pStyle`

#### Scenario: [SDX-GEN-041] run properties are emitted at most once
- **GIVEN** a run specifying bold, italic, underline, color, font, and size
- **WHEN** the document is generated
- **THEN** each supported direct property SHALL occur at most once under the run's `w:rPr`
- **AND** the formatting SHALL survive a round-trip through the run-formatting reader

#### Scenario: [SDX-GEN-042] paragraph properties are emitted in schema order
- **GIVEN** a paragraph specifying alignment, spacing, indentation, and tab stops
- **WHEN** the document is generated
- **THEN** the paragraph's `w:pPr` children SHALL appear in the WML schema sequence

#### Scenario: [SDX-GEN-043] property constraints match the vendored schema
- **GIVEN** the emitter's ordered property tables
- **WHEN** they are compared against the vendored transitional WML schema
- **THEN** each table's relative order SHALL match the schema's declared sequence

### Requirement: Tables

The compiler SHALL emit tables with fixed layout, explicit column widths, table- and
cell-level borders, shading, vertical alignment, cell margins, and merged cells, while
preserving the structural invariants readers require (grid arithmetic, trailing paragraph
in every cell, no table as the body's final block).

#### Scenario: [SDX-GEN-050] a fixed-layout table carries its grid
- **GIVEN** a table specifying fixed layout and explicit column widths
- **WHEN** the document is generated
- **THEN** the table SHALL carry `w:tblLayout` fixed, a `w:tblGrid` matching the widths, and a `w:tblW` consistent with their sum

#### Scenario: [SDX-GEN-051] cell decoration is emitted
- **GIVEN** cells specifying borders, shading, vertical alignment, and margins
- **WHEN** the document is generated
- **THEN** each cell's `w:tcPr` SHALL carry the matching `w:tcBorders`, `w:shd`, `w:vAlign`, and `w:tcMar` in schema order

#### Scenario: [SDX-GEN-052] merged cells keep the grid arithmetic consistent
- **GIVEN** rows using `gridSpan` and vertical merges
- **WHEN** the spec is validated and the document generated
- **THEN** any row whose effective column count diverges from the grid SHALL be rejected at validation
- **AND** emitted rows SHALL carry the matching `w:gridSpan` and `w:vMerge` markers

#### Scenario: [SDX-GEN-053] table structural invariants hold
- **GIVEN** any generated package containing tables
- **WHEN** the body and cells are inspected
- **THEN** every cell SHALL end with a `w:p`
- **AND** the body SHALL NOT end with a table

### Requirement: Multi-level numbering

The compiler SHALL emit a `numbering.xml` part from declared numbering definitions and wire
list paragraphs through `w:numPr`, producing labels that match the read-side list-label
computation.

#### Scenario: [SDX-GEN-060] numbering definitions are emitted
- **GIVEN** a spec declaring a multi-level numbering definition
- **WHEN** the document is generated
- **THEN** `word/numbering.xml` SHALL contain a matching abstract definition and instance
- **AND** list paragraphs SHALL reference it via `w:numPr` with the declared level

#### Scenario: [SDX-GEN-061] generated labels match the read-side computation
- **GIVEN** a generated document with nested numbered lists
- **WHEN** the read-side list-label computation runs over the loaded document
- **THEN** the computed labels SHALL match the labels implied by the spec's numbering definition

#### Scenario: [SDX-GEN-062] bullet and ordinal formats are both supported
- **GIVEN** numbering definitions using bullet, decimal, and roman formats across levels
- **WHEN** the document is generated
- **THEN** each level SHALL carry the declared `w:numFmt` and level text

### Requirement: Separable drafting-note layer

Drafting notes SHALL be emitted as OOXML comments anchored beside content, such that the
layer is separable both at compile time and after the fact, and the body text layer is
identical with and without the layer.

#### Scenario: [SDX-GEN-080] a drafting note becomes an anchored comment
- **GIVEN** a paragraph carrying a drafting note
- **WHEN** the document is generated with notes enabled
- **THEN** the package SHALL contain a comments part and the paragraph SHALL carry comment range anchors and a comment reference

#### Scenario: [SDX-GEN-081] compile-time omission leaves the body identical
- **GIVEN** the same spec compiled with notes enabled and disabled
- **WHEN** the two outputs' body text layers are extracted
- **THEN** they SHALL be identical
- **AND** the disabled output SHALL contain no comment parts or anchors

#### Scenario: [SDX-GEN-082] notes can be stripped after generation
- **GIVEN** a generated document with drafting notes
- **WHEN** each comment is deleted through the existing comment-deletion path
- **THEN** the result SHALL contain no comment parts, anchors, or references and SHALL still pass structural validation

#### Scenario: [SDX-GEN-083] comment metadata is deterministic
- **GIVEN** a spec with drafting notes carrying explicit ISO dates
- **WHEN** it is compiled twice
- **THEN** the outputs SHALL be byte-identical, with comment ids and dates derived only from the spec and compile context

### Requirement: Cross-reader compatibility evidence

Generated documents SHALL be exercised against LibreOffice (load→save identity and PDF
conversion) where available, and a recorded manual compatibility matrix SHALL track
Word for Mac, Pages, and Google Docs observations for every published artifact class.

#### Scenario: [SDX-GEN-090] LibreOffice identity round-trip succeeds
- **GIVEN** a generated full-package document and a local LibreOffice installation
- **WHEN** the document is loaded and re-saved headlessly
- **THEN** the re-saved package SHALL load successfully with paragraph content and header/footer references preserved

#### Scenario: [SDX-GEN-091] headless PDF conversion succeeds
- **GIVEN** a generated document and a local LibreOffice installation
- **WHEN** the document is converted to PDF headlessly
- **THEN** the conversion SHALL produce a non-empty PDF

#### Scenario: [SDX-GEN-092] the manual compatibility matrix tracks every artifact class
- **GIVEN** the set of generated review artifacts
- **WHEN** the manual compatibility checklist is checked against the artifact set
- **THEN** every artifact class SHALL have a row covering Word for Mac, Pages, Google Docs, and LibreOffice observations

### Requirement: Opt-in compatibility settings

`generateDocx` SHALL accept `DocumentSpec.compatibility`, an object of named
boolean compatibility settings, and SHALL write each setting that is true
into the `w:compat` element of `word/settings.xml`. The only setting is
`doNotExpandShiftReturn`, written as an empty `w:doNotExpandShiftReturn`
element (ECMA-376 5th edition Part 1 §17.15.3.5). Settings SHALL precede the
`compatibilityMode` custom setting, in the `CT_Compat` sequence. A false or
absent setting SHALL write nothing, so a spec without the key compiles to the
same bytes as before. An unknown setting or a non-boolean value SHALL be
refused before compilation with a `GenerationSpecError`.

#### Scenario: [SDX-GEN-135] doNotExpandShiftReturn is written into w:compat only on request
- **GIVEN** a spec with `compatibility: { doNotExpandShiftReturn: true }` and the same spec without the key
- **WHEN** both are compiled
- **THEN** the first package's `w:compat` SHALL hold `w:doNotExpandShiftReturn`, with no attributes, followed by the `compatibilityMode` `w:compatSetting`
- **AND** the second package's `w:compat` SHALL hold only the `compatibilityMode` `w:compatSetting`, and a spec with the setting false SHALL compile to the same bytes
- **AND** both packages SHALL pass the structural checks and compile byte-identically across two runs
- **AND** a spec with an unknown compatibility setting, or with `doNotExpandShiftReturn` set to a non-boolean, SHALL be refused with a `GenerationSpecError`

### Requirement: Standard ancillary parts

Every package produced by `generateDocx` SHALL include the standard ancillary
parts that a Word-authored document carries — `word/theme/theme1.xml`,
`word/fontTable.xml`, and `word/webSettings.xml` — each registered with a
content-type Override and a document relationship that resolves, so authored
output is part-for-part comparable to genuine Word output and does not invite a
reader's repair/recovery prompt. The theme SHALL be a complete Office theme
(color scheme, font scheme, and a full format scheme); the font table SHALL
enumerate the fonts the document actually references; and the parts SHALL be
static so the determinism guarantee continues to hold.

#### Scenario: [SDX-GEN-093] standard ancillary parts are emitted and fully wired
- **GIVEN** any generated package
- **WHEN** its parts, content types, and relationships are enumerated
- **THEN** it SHALL contain `word/theme/theme1.xml`, `word/fontTable.xml`, and `word/webSettings.xml`
- **AND** each SHALL carry a content-type Override in `[Content_Types].xml` and a relationship in `word/_rels/document.xml.rels` whose target resolves to the part
- **AND** the theme SHALL contain a color scheme, a font scheme, and a format scheme, and the font table SHALL list every font the document references
- **AND** the package SHALL pass the structural checks (closed relationship graph) and compile byte-identically across two runs

### Requirement: Run highlight

`generateDocx` SHALL accept `RunProps.highlight` as a fixed enumerated text
highlight value and emit the corresponding run property without accepting
arbitrary fill colors through this field.

#### Scenario: [SDX-GEN-105] highlighted runs emit ordered highlight properties
- **GIVEN** a run authored with `highlight`
- **WHEN** the document spec is compiled
- **THEN** the run's `rPr` SHALL contain `w:highlight` with `w:val` equal to the authored value
- **AND** `w:highlight` SHALL appear in the run-property element order after size/color properties and before underline
- **AND** a `highlight` value outside the fixed enumeration (e.g. supplied by a JSON/JS caller bypassing the type) SHALL be rejected with a validation error before emission, so no out-of-enum `w:highlight` can be produced
- **AND** the generated package SHALL remain well-formed

### Requirement: Custom theme and theme-relative colors

`generateDocx` SHALL accept an optional partial document theme that overrides
canonical theme color slots and latin major/minor fonts, and SHALL allow runs
and table-cell shading to reference the supported theme color slots without
requiring literal hex colors at each authoring site.

#### Scenario: [SDX-GEN-107] custom theme slots drive theme-relative authoring
- **GIVEN** a document spec with `theme.colors.accent1` set to a custom six-digit hex value
- **WHEN** the document spec is compiled
- **THEN** `word/theme/theme1.xml` SHALL contain that value in the `accent1` color slot
- **AND** a run authored with `themeColor: "accent1"` SHALL emit `w:color` with `w:themeColor="accent1"`
- **AND** a table cell authored with a theme fill SHALL emit `w:shd` with the matching theme-fill attribute
- **AND** compiling without `spec.theme` SHALL preserve the canonical default theme output
- **AND** invalid theme color slots or specs that set both literal and theme-relative colors for the same run or cell SHALL be rejected before emission

### Requirement: Paragraph keep-lines pagination

`ParagraphSpec` SHALL support an optional `keepLines` flag that emits
`w:keepLines` in the paragraph properties so a paragraph's lines stay together
on one page, ordered immediately after `w:keepNext`, and SHALL omit the element
when the flag is unset.

#### Scenario: [SDX-GEN-108] keepLines emits w:keepLines after w:keepNext and is absent when unset
- **GIVEN** a paragraph with both `keepLines` and `keepNext`, a paragraph without either, and a paragraph style whose paragraph properties set `keepLines`
- **WHEN** the document is generated and parsed back
- **THEN** the keep-together paragraph's `w:pPr` SHALL contain `w:keepLines` immediately after `w:keepNext`
- **AND** the paragraph without the flag SHALL emit no `w:keepLines`
- **AND** the paragraph style SHALL also emit `w:keepLines` through the shared paragraph-property builder
- **AND** the generated package SHALL remain structurally valid and well-formed

### Requirement: Numbering level justification

`generateDocx` SHALL accept an optional `lvlJc` on each `NumberingSpec` level as
a fixed enumerated value (the transitional ST_Jc subset `left`/`center`/`right`)
and emit it as `w:lvlJc`, defaulting to `left` when omitted so existing output is
unchanged, without accepting values outside that enumeration.

#### Scenario: [SDX-GEN-063] level justification is authorable
- **GIVEN** a numbering definition whose levels declare `lvlJc` of `right` and `center`, plus a level that omits it
- **WHEN** the document spec is compiled
- **THEN** each level's `w:lvlJc` `w:val` SHALL equal the authored value, and `left` for the omitted level
- **AND** `w:lvlJc` SHALL keep its CT_Lvl position after `w:lvlText` and before any `w:pPr`
- **AND** a re-render of the same spec SHALL be byte-identical
- **AND** an `lvlJc` value outside the fixed enumeration (e.g. supplied by a JSON/JS caller bypassing the type) SHALL be rejected with a validation error before emission, so no out-of-enum `w:lvlJc` can be produced
- **AND** the generated package SHALL remain well-formed

### Requirement: Paragraph borders

The compiler SHALL accept paragraph borders on the top, bottom, left, right,
and between edges using the shared border value shape. It SHALL emit those
edges under `w:pBdr` in schema order and place `w:pBdr` in the schema-defined
`w:pPr` child position.

#### Scenario: [SDX-GEN-044] a paragraph border survives document workflows
- **GIVEN** a generated header containing a bottom-bordered paragraph
- **WHEN** the document is loaded, saved, and compared with an edited revision
- **THEN** the paragraph border SHALL remain present with the authored attributes

#### Scenario: [SDX-GEN-045] all paragraph border edges emit in schema order with defaults
- **GIVEN** a generated body paragraph declaring top, left, bottom, right, and between edges
- **WHEN** the emitted `word/document.xml` is inspected
- **THEN** the `w:pBdr` children SHALL appear in the order top, left, bottom, right, between
- **AND** an omitted size SHALL default to `w:sz="4"`, a `none` style SHALL emit `w:sz="0"`, and an omitted color SHALL default to `w:color="auto"`
- **AND** the emitted document SHALL pass the schema validation gate

### Requirement: Document defaults and four-slot fonts

`generateDocx` SHALL accept optional document-wide run and paragraph defaults
and SHALL emit them as `w:docDefaults`, so a house font, size and paragraph
spacing are declared once and inherited by every paragraph and run. An
explicit run font SHALL be written to all four `w:rFonts` channels (`ascii`,
`hAnsi`, `eastAsia`, `cs`) wherever generation emits run properties.

#### Scenario: [SDX-GEN-110] declared document defaults set the house font, size, and spacing once
- **GIVEN** a document spec whose `defaults.run` sets `font` to one typeface and `sizePt` to 11, whose `defaults.paragraph` sets spacing after and an auto line rule, and which also sets a direct run font and a numbering-level font
- **WHEN** the document spec is compiled
- **THEN** `w:rPrDefault` SHALL carry `w:rFonts` with that typeface on `ascii`, `hAnsi`, `eastAsia` and `cs`, and `w:sz`/`w:szCs` of 22 half-points
- **AND** `w:pPrDefault` SHALL carry the declared `w:spacing`
- **AND** a body paragraph without direct formatting SHALL carry no `w:rPr` or `w:pPr`
- **AND** the direct run font and the numbering-level font SHALL each emit `w:rFonts` with exactly the four channels `ascii`, `hAnsi`, `eastAsia` and `cs`
- **AND** omitting `defaults` SHALL emit the Calibri 11pt baseline on all four channels, and a partial `defaults.run` SHALL merge over that baseline
- **AND** `word/fontTable.xml` SHALL list the declared default typeface first
- **AND** an explicitly `undefined` default font or size SHALL fall back to the baseline rather than omit it
- **AND** a style or paragraph that sets `keepNext`, `keepLines` or `pageBreakBefore` to false SHALL emit the property with `w:val="0"`, overriding a true document default, while an omitted property SHALL emit nothing and inherit
- **AND** empty typeface names, non-positive sizes and negative before/after spacing SHALL be rejected before emission

### Requirement: Legal multilevel numbering

`generateDocx` SHALL let a numbering definition express US legal outline
numbering: the `decimalZero` format, per-level `isLgl`, `lvlRestart`, `pStyle`,
`firstLine` indentation and tab stops, and additional numbering instances that
restart the definition through `w:lvlOverride`/`w:startOverride`. Every new
field SHALL be optional, and a spec that uses none of them SHALL compile to the
same bytes as before.

#### Scenario: [SDX-GEN-112] legal outline level properties are authorable
- **GIVEN** numbering levels declaring `numFmt: 'decimalZero'`, `isLgl`, and `lvlRestart`
- **WHEN** the document is generated
- **THEN** each level SHALL carry the authored `w:numFmt`, a bare `w:isLgl` when `isLgl` is true (none when false), and `w:lvlRestart` with the authored value
- **AND** level children SHALL follow the CT_Lvl sequence of the vendored schema
- **AND** a spec using none of the new properties SHALL emit the pre-change `word/numbering.xml` byte for byte
- **AND** an `lvlRestart` that is not `0` and not below the level's `ilvl`, or a non-boolean `isLgl`, SHALL be rejected with a validation error before emission

#### Scenario: [SDX-GEN-113] numbering levels link to paragraph styles
- **GIVEN** levels whose `pStyle` names declared paragraph styles
- **WHEN** the document is generated
- **THEN** each such level SHALL carry `w:pStyle` with the style id
- **AND** each linked style SHALL carry `w:numPr` (`w:ilvl` then `w:numId`) naming the level and its definition's default instance, at its CT_PPrBase slot
- **AND** a `pStyle` naming an undeclared style, a character style, an empty id, or a style another level already links SHALL be rejected with a validation error

#### Scenario: [SDX-GEN-114] level indents take firstLine and tab stops
- **GIVEN** levels declaring `indentTwips.firstLine` and `tabs`
- **WHEN** the document is generated
- **THEN** the level `w:pPr` SHALL carry `w:tabs` before `w:ind`, and `w:ind` SHALL carry the authored `left` and `firstLine`
- **AND** tab stops without an indent SHALL emit a `w:pPr` holding only `w:tabs`
- **AND** `firstLine` together with `hanging`, a negative `firstLine`, or a malformed or non-object tab stop SHALL be rejected with a validation error

#### Scenario: [SDX-GEN-115] numbering instances restart a definition
- **GIVEN** a definition declaring additional `instances` with `levelOverrides`
- **WHEN** the document is generated
- **THEN** default instances SHALL keep numeric ids `1..N` in declaration order and additional instances SHALL follow from `N+1`, each referencing its definition's abstract id
- **AND** each additional instance SHALL carry one `w:lvlOverride` per override in ascending `ilvl`, each holding only `w:startOverride`
- **AND** paragraphs naming an instance handle SHALL reference that instance's numeric id
- **AND** a non-object instance or override, an instance with no overrides, a duplicate handle, an override of an undeclared or repeated level, or a non-integer `startOverride` SHALL be rejected with a validation error

#### Scenario: [SDX-GEN-116] a two-article agreement carries US legal outline numbering
- **GIVEN** a two-article agreement whose Article and Section headings only apply Heading 1 / Heading 2, linked to an `upperRoman` "ARTICLE %1" level and a legal `decimalZero` "Section %1.%2" level
- **WHEN** the agreement is generated
- **THEN** the Section level SHALL carry `w:isLgl`, `decimalZero`, and `w:pStyle` Heading2
- **AND** no level SHALL carry `w:lvlRestart`, so "(a)" restarts in each Section by the reader default
- **AND** the read-side labels SHALL read ARTICLE I, Section 1.01, (a), (i), (A), (B), (ii), (b), Section 1.02, (a), ARTICLE II, Section 2.01, (a), (i), Section 2.02
- **AND** a re-render of the same spec SHALL be byte-identical

#### Scenario: [SDX-GEN-117] read-side labels honor legal numbering and restart thresholds
- **GIVEN** a numbering part with `w:isLgl`, `decimalZero`, `w:lvlRestart`, and a `w:startOverride` instance
- **WHEN** list labels are computed for a paragraph sequence
- **THEN** an `isLgl` level SHALL print every placeholder as an Arabic numeral, keeping `decimalZero` padding (`1.09`, `1.10`) and bullet glyphs
- **AND** `lvlRestart` `0` SHALL never restart its level, and `lvlRestart` `r` SHALL restart it only when one of the first `r` levels is used
- **AND** a `startOverride` instance SHALL start its level at the override value
- **AND** a level starting at zero or below SHALL count up through zero, and `decimalZero` SHALL pad only one through nine

### Requirement: Footnotes in generated documents

`generateDocx` SHALL accept a `{ kind: 'footnote', blocks: ParagraphSpec[] }`
inline in the body story, table cells included, and emit it as a numbered
footnote. The reference SHALL be a `w:footnoteReference` run, and the note SHALL
be a `w:footnote` in `word/footnotes.xml`. A spec without footnotes SHALL
compile to the same bytes as before.

#### Scenario: [SDX-GEN-118] footnote inlines emit numbered references and FootnoteText note bodies
- **GIVEN** a body paragraph with a plain one-paragraph footnote, a paragraph with a two-paragraph footnote whose runs are bold, italic and underlined, and a table cell with a footnote
- **WHEN** the document is generated
- **THEN** each reference SHALL be a run carrying `w:rStyle` `FootnoteReference`, `w:vertAlign` `superscript` and `w:footnoteReference`, with ids 1, 2 and 3 in document order, in place among the paragraph's other runs
- **AND** each note SHALL be a `w:footnote` with the same id whose first paragraph opens with a `FootnoteReference` run holding `w:footnoteRef` and then a single-space run
- **AND** every note paragraph without a `styleId` SHALL carry `w:pStyle` `FootnoteText`, and note runs SHALL keep their formatting
- **AND** a declared `styleId` or list numbering on a note paragraph SHALL be kept
- **AND** the package SHALL pass the structural check, regenerate byte for byte, and its document, footnotes, styles and settings parts SHALL validate against the transitional WML schema

#### Scenario: [SDX-GEN-119] the footnotes part, settings and styles are added only when a footnote is used
- **GIVEN** a spec with footnotes and a spec without
- **WHEN** each is generated
- **THEN** the first SHALL register `word/footnotes.xml` with the footnotes content type and a footnotes relationship from the document part
- **AND** the part SHALL open with the separator note (id -1) and the continuation-separator note (id 0)
- **AND** `word/settings.xml` SHALL list both in `w:footnotePr`, before `w:compat`
- **AND** `word/styles.xml` SHALL define Word's built-in `FootnoteText` paragraph style (10 pt, single-spaced, no space after) and `FootnoteReference` character style (superscript), except where the spec declares a style with the same id
- **AND** the spec without footnotes SHALL produce no footnotes part, relationship, `w:footnotePr` or footnote styles

#### Scenario: [SDX-GEN-120] invalid footnote specs are rejected before emission
- **GIVEN** footnotes that are empty, nested in another footnote, hold a non-paragraph block, set `pageBreakBefore`, hold a page break or a drafting note, name an undeclared style, or sit in a header or footer, and declared `FootnoteText` or `FootnoteReference` styles of the wrong type
- **WHEN** each is generated
- **THEN** generation SHALL fail with a `GenerationSpecError` whose path names the offending node
- **AND** `FootnoteText` and `FootnoteReference` SHALL resolve as paragraph style ids only in a document that uses footnotes

#### Scenario: [SDX-GEN-121] generated footnotes read back through getFootnotes and accept add_footnote
- **GIVEN** a generated document with three footnotes
- **WHEN** it is loaded for editing
- **THEN** `getFootnotes` SHALL return each note with its id, display number, paragraph text, `FootnoteText` style, formatting and reference offset
- **AND** a footnote added with `add_footnote` SHALL take the next free id, and after saving the notes SHALL be numbered by document order
- **AND** every paragraph of a multi-paragraph note added with `add_footnote` SHALL carry `FootnoteText`

### Requirement: Cross-references in generated documents

`generateDocx` SHALL accept a `bookmark` name on a body paragraph and a
`{ kind: 'crossReference', bookmark, number?: 'fullContext' | 'paragraph' }`
inline. It SHALL emit the bookmark as `w:bookmarkStart`/`w:bookmarkEnd` around
the paragraph's content, and the reference as a REF field (`\w` or `\n`, with
`\h`) whose cached result is the number Word shows for the target after
updating fields. A spec without bookmarks or cross-references SHALL compile to
the same bytes as before.

#### Scenario: [SDX-GEN-122] bookmarked paragraphs wrap their content in a bookmark with an annotation id of its own
- **GIVEN** a bookmarked heading with a drafting note, a bookmarked paragraph in a table cell and an empty bookmarked list item
- **WHEN** the document is generated
- **THEN** each bookmark SHALL start after the paragraph properties and end after the content, enclosing the comment range
- **AND** bookmark and comment ids SHALL come from one sequence, so no annotation id repeats
- **AND** the package SHALL pass the structural check, including bookmark pairing, and regenerate byte for byte
- **AND** a spec without bookmarks SHALL keep its comment ids and write no bookmark

#### Scenario: [SDX-GEN-123] cross-references emit REF fields whose cached result is the target number
- **GIVEN** references before and after their targets, formatted, in both number forms, in a table cell and in a footnote, to legal-numbered targets
- **WHEN** the document is generated
- **THEN** each reference SHALL be a five-run complex field with the instruction ` REF <name> \w \h ` or ` REF <name> \n \h `
- **AND** each cached result SHALL be the number Word shows, such as `Section 2.02(b)`, `(b)`, `ARTICLE II` and `Section 2.02(b)(i)`
- **AND** every run of a formatted reference SHALL carry its formatting

#### Scenario: [SDX-GEN-124] cached results equal Word results for every recorded numbering shape
- **GIVEN** the spec and the Word 16.114 after-update results recorded in the #1236 oracle evidence
- **WHEN** the recorded spec is generated again
- **THEN** every field SHALL have the recorded instruction and a cached result equal to Word's
- **AND** the instructions SHALL include the ones Word itself writes for a hyperlinked full-context and no-context cross-reference
- **AND** letter numbers past `z` SHALL repeat the letter (`aa`, `bb`, `zz`, `aaa`) in both cases and both number forms, as Word shows them
- **AND** targets after skipped list levels SHALL carry the results recorded in the #1254 oracle evidence: an ancestor no paragraph has numbered shows its start value (`Section 1.01(a)` for a list that opens with a clause) and is passed over when a level above it has a paragraph (`ARTICLE II(a)`)
- **AND** a full-context number SHALL pass over a parent level whose level text names a deeper level, so the #1236 `deep2` target reads `(a)` in both number forms, as Word shows it

#### Scenario: [SDX-GEN-125] invalid bookmarks and cross-references are rejected
- **GIVEN** bookmark names that Word's Bookmark dialog refuses, names repeated without regard to case, bookmarks outside the body, references to undeclared bookmarks, references in a footer, unknown number forms, and number references to targets that are unnumbered, whose own level text names a deeper level (Word shows no number for it), whose number uses a placeholder past `%9`, or that render as empty text
- **WHEN** each is generated
- **THEN** generation SHALL fail with a `GenerationSpecError` whose path names the bookmark or the reference
- **AND** a reference to an undeclared bookmark SHALL fail with `dangling_bookmark_reference`

#### Scenario: [SDX-GEN-126] kebab-case ids map to Word bookmark names and colliding ids fail
- **GIVEN** short and long kebab-case ids
- **WHEN** they are mapped to bookmark names
- **THEN** hyphens SHALL become underscores, and an id longer than 40 characters SHALL keep 31 characters plus `_` and 8 hex digits of its SHA-256
- **AND** an id that cannot become a visible bookmark name SHALL be refused
- **AND** ids that map to one name, regardless of case, SHALL fail with both ids named

### Requirement: Text cross-references in generated documents

`generateDocx` SHALL accept `show: 'text'` on a cross-reference
(`CROSS_REFERENCE_SHOWS` is `number`, the default, and `text`). A text
cross-reference SHALL emit the REF field ` REF <name> \h `, with no number
switch, and its cached result SHALL be a copy of each text run the target's
bookmark encloses, with that run's own formatting. The result SHALL leave out
the target's list label and footnote reference marks, as Word does after
updating fields. A text cross-reference SHALL carry no run formatting of its
own and no `number`. Its target SHALL hold only text runs and footnote
references, with text that is not blank, and need not be numbered. A spec
without text cross-references SHALL compile to the same bytes as before.

#### Scenario: [SDX-GEN-127] text cross-references emit REF fields whose cached result is the target's text runs
- **GIVEN** text references, in the body, a table cell and a footnote, to a numbered Article, a numbered Section holding an italic word and a footnote, a clause and a paragraph in a table cell, beside a number reference
- **WHEN** the document is generated
- **THEN** each text reference SHALL be a complex field with the instruction ` REF <name> \h `
- **AND** its result SHALL be the target's text runs with their own formatting (the italic word stays italic), without "Section 1.01" and without a footnote reference
- **AND** the package SHALL pass the structural check and regenerate byte for byte
- **AND** docx-core's REF refresh, which reads the bookmarked text from the package, SHALL find every text result unchanged

#### Scenario: [SDX-GEN-128] text cross-reference results equal Word's after-update results
- **GIVEN** the spec and the Word 16.114 after-update results recorded in the #1259 oracle evidence
- **WHEN** the recorded spec is generated again
- **THEN** every field SHALL have the recorded instruction, and a cached result equal to Word's in text and in bold, italic and highlight
- **AND** Word's own "Bookmark text" cross-reference SHALL have the same instruction, and its "Heading text" cross-reference SHALL reuse the generated heading bookmark
- **AND** the evidence SHALL show that text typed at the start of or inside a target stays in its bookmark, text typed at its end or over its last word lands after the bookmark, and typing over the whole text deletes it

#### Scenario: [SDX-GEN-129] invalid text cross-references are rejected
- **GIVEN** an unknown `show` value, a text reference with a `number`, a text reference with run formatting, targets holding a tab, a break, a field or a cross-reference, and a target whose only text is blank
- **WHEN** each is generated
- **THEN** generation SHALL fail with a `GenerationSpecError` whose path names the reference
- **AND** a text reference to an unnumbered paragraph holding a footnote SHALL generate, showing the paragraph's text without the note's mark

### Requirement: Relative cross-references in generated documents

`generateDocx` SHALL accept `number: 'relative'` on a number cross-reference
and SHALL emit it as the REF field ` REF <name> \r \h `. Its cached result
SHALL be the full-context number less the leading levels whose values the
target shares with the last paragraph of the target's list (`w:numId`) at
or before the paragraph holding the field, keeping at least the target's
own level, as Word shows it after updating fields. With no paragraph of the
target's list before the field, and in a footnote, the cached result SHALL
be the full-context number. A list level shown at its start value, in the
target or at the position, SHALL be compared at that value and passed over
in the shown number as in the full-context number. Generation SHALL refuse
a relative reference in a footnote when a footnote paragraph is numbered by
the target's numbering definition (any of its instances). A spec without
relative cross-references SHALL compile to the same bytes as before.

#### Scenario: [SDX-GEN-130] relative cross-references emit REF fields with the relative switch whose cached results equal Word's
- **GIVEN** the probe specs and the Word 16.114 after-update results recorded in the #1258 oracle evidence, with fields in another Article, the same Section, a sibling clause, the target's own paragraph, numbered headings, plain paragraphs, table cells, footnotes, and lists of other definitions and instances
- **WHEN** each recorded spec is generated again
- **THEN** every field SHALL have the instruction ` REF <name> \r \h ` and a cached result equal to Word's
- **AND** the package SHALL pass the structural check and regenerate byte for byte
- **AND** the #1236 probe's recorded `\r` results at nine places SHALL equal a regenerated probe's

#### Scenario: [SDX-GEN-131] a relative number drops the levels it shares with the target list at the field
- **GIVEN** a target `2(b)(ii)` and positions in its list at `3(a)`, `2(a)`, `2(b)(i)`, `2(b)(ii)` and `2`, a position in another list, and no position
- **WHEN** the relative number is resolved
- **THEN** it SHALL read `2(b)(ii)`, `(b)(ii)`, `(ii)`, `(ii)`, `(b)(ii)`, `2(b)(ii)` and `2(b)(ii)`, and a reference to `2` from inside `2(b)(i)` SHALL read `2`
- **AND** a level shown at its start value in the target or the position SHALL be compared at that value (`2(i)` with the middle level at its start value reads `(i)` from `2(a)(ii)` at the same start value, and `2(i)` from `3`)
- **AND** generated references SHALL number from their own place in the body, a table cell included, and in a footnote in full

#### Scenario: [SDX-GEN-132] relative cross-references Word would show unmeasured numbers for are rejected
- **GIVEN** a relative reference in a footnote beside a footnote paragraph numbered by the target's definition (by list, by an additional instance, or by a style based on a linked style), and a text reference with `number: 'relative'`
- **WHEN** each is generated
- **THEN** generation SHALL fail with a `GenerationSpecError` whose path names the reference
- **AND** the same footnote reference without a numbered footnote paragraph, or beside one numbered by another definition, SHALL generate, showing the full number

#### Scenario: [SDX-GEN-133] a relative number compares a level shown at its start value at that value, as Word does
- **GIVEN** the start-value probe and the Word 16.114 after-update results recorded in the #1284 oracle evidence: clauses before any Article, clauses directly under an Article, sub-clauses directly under a Section or an Article, with fields among them and to and from ordinary targets
- **WHEN** the recorded spec is generated
- **THEN** every one of its 47 fields SHALL have a cached result equal to Word's (`(a)` for `ARTICLE II(a)` from the Article's next clause, `(i)` for `ARTICLE IV(i)` from `Section 4.02(a)`, the full number from another Article)
- **AND** the package SHALL pass the structural check

#### Scenario: [SDX-GEN-134] a relative reference in a footnote shows the full number unless a footnote paragraph is numbered by its target's list
- **GIVEN** the #1284 footnote probes: footnote paragraphs numbered by another definition, and footnote paragraphs numbered by the target's own heading list
- **WHEN** each recorded spec is generated
- **THEN** the first SHALL generate, every footnote field's cached result equal to Word's full number
- **AND** the second SHALL fail with a `GenerationSpecError` naming the reference and the numbered footnote paragraph, because Word numbers it relative to the footnotes' own count of the list (`(a)` for `Section 1.01(a)` after a footnote `(a)`)

### Requirement: Caller-chosen document properties

`generateDocx` SHALL accept `DocumentSpec.meta.modifiedIso`,
`meta.lastModifiedBy` and `meta.application` alongside `title`, `author` and
`createdIso`. `modifiedIso` SHALL be written as `dcterms:modified` in place
of `createdIso`; `lastModifiedBy` SHALL be written as `cp:lastModifiedBy`;
`application` SHALL be written as the `Application` element of
`docProps/app.xml`, and null SHALL leave that element out. Without
`application`, `Application` SHALL be `safe-docx`, so a spec without the new
keys compiles to the bytes it compiled to before. Each date SHALL be a
W3CDTF date and each string SHALL hold only characters XML can carry;
otherwise the spec SHALL be refused with a `GenerationSpecError` before
compilation.

#### Scenario: [SDX-GEN-136] meta writes the chosen modified date, last author and application, and null omits the application
- **GIVEN** a spec with `createdIso`, a later `modifiedIso`, `lastModifiedBy` and `application: "Acme Drafting"`, the same spec with `application: null`, and the same spec without the new keys
- **WHEN** each is compiled
- **THEN** the first package's `dcterms:created` and `dcterms:modified` SHALL carry the two dates with `xsi:type="dcterms:W3CDTF"`, its `cp:lastModifiedBy` the name, and its `Application` the chosen name
- **AND** the second package's `docProps/app.xml` SHALL have no `Application` element
- **AND** the third package SHALL have `dcterms:modified` equal to `dcterms:created` and `Application` `safe-docx`
- **AND** every package SHALL pass the structural checks and compile byte-identically across two runs
- **AND** a spec whose `modifiedIso` is not a W3CDTF date, or whose `application` is empty or holds a control character, SHALL be refused with a `GenerationSpecError`

### Requirement: Section break placement

`generateDocx` SHALL let a non-final section bind its `w:sectPr` to the
section's final paragraph instead of a dedicated empty break paragraph, and
SHALL keep the dedicated paragraph as the default.

#### Scenario: [SDX-GEN-111] a section break can bind to the section's last paragraph
- **GIVEN** three sections where the first sets `breakPlacement: 'lastParagraph'` and ends with a centred paragraph, and the second uses the default placement
- **WHEN** the document spec is compiled
- **THEN** the body SHALL contain exactly one empty paragraph, the second section's dedicated break paragraph
- **AND** the first section's `w:sectPr` SHALL be the last child of the centred paragraph's `w:pPr`, after its alignment, and SHALL carry its footer reference
- **AND** a paragraph with no properties of its own SHALL gain a `w:pPr` holding only the `w:sectPr`
- **AND** the section audit SHALL report two paragraph-level and one body-level `w:sectPr` with intact footer bindings, and `document.xml` SHALL validate against the transitional WML schema
- **AND** `'lastParagraph'` on a non-final section that is empty or ends with a table, or an unknown placement value, SHALL be rejected before emission

### Requirement: Nested field structural checks
The structural package checker SHALL support nested fields, optional separators,
and fields spanning paragraphs within a story part. It SHALL reject stray or
duplicate markers and unclosed fields independently in each story part, note,
comment, or text box.

#### Scenario: [SDX-FIELD-001] nested and spanning fields use strict story-local traversal
- **WHEN** generated package field structure is checked
- **THEN** valid nested fields and optional separators SHALL pass

#### Scenario: [SDX-FIELD-002] malformed field markers fail strictly
- **WHEN** a story contains stray or duplicate markers, an unknown marker, or an unclosed field
- **THEN** the structural checker SHALL report field pairing issues

#### Scenario: [SDX-FIELD-003] field stacks do not pair body markers with footer markers
- **WHEN** a field begins in the body and ends in a footer
- **THEN** the checker SHALL report field pairing issues for both parts

#### Scenario: [SDX-FIELD-004] notes and text boxes cannot close fields in another story
- **WHEN** unmatched field markers in notes, comments, or text boxes balance across independent stories
- **THEN** the checker SHALL report field pairing issues for each malformed story

### Requirement: Table of contents and TC entries

`generateDocx` SHALL accept an inline `{ kind: 'tableOfContentsEntry', text, level }`
and write it as a TC field (ECMA-376 5th edition Part 1 §17.16.5.63): fldChar
begin, the instruction `TC "<text>" \l <level>`, fldChar end, with no result.
TC entries SHALL follow every other inline of their paragraph and SHALL be
written after the paragraph's bookmark, so a text cross-reference to the
paragraph does not copy them. An entry's text SHALL be non-blank, on one
line, without a double quote or backslash, and its level an integer from 1
to 9; an entry SHALL sit only in a body paragraph.

`generateDocx` SHALL accept `ParagraphSpec.tableOfContents`, marking the
paragraphs that hold a TOC field's cached result (§17.16.5.68): the paragraph
that `opens` it carries fldChar begin, the instruction
`TOC \f \l "<from>-<to>" \n` and fldChar separate before its runs, and the
paragraph that `closes` it carries fldChar end after its runs (one paragraph
may do both). The paragraphs SHALL be consecutive top-level body paragraphs
of one section holding only text and tabs, with no bookmark, list or
drafting note, and tables of contents SHALL NOT nest. Any other shape SHALL
be refused before compilation with a `GenerationSpecError`.

#### Scenario: [SDX-GEN-137] a table of contents and its TC entries are written as complex fields
- **GIVEN** a spec with a bookmarked heading paragraph carrying a trailing TC entry, a second TC entry in a body paragraph, and two paragraphs marked as a table of contents with levels 1 to 3
- **WHEN** it is compiled
- **THEN** each TC entry SHALL be a begin/instruction/end field with `TC "<text>" \l <level>`, written after the paragraph's bookmark end
- **AND** the first table-of-contents paragraph SHALL open with begin, `TOC \f \l "1-3" \n` and separate before its text, and the last SHALL end with fldChar end after its text
- **AND** the package SHALL pass the structural checks and compile byte-identically across two runs
- **AND** a TC entry that is not last in its paragraph, a TC entry in a footer, text holding a double quote, a table of contents that never closes, nested tables of contents, and a table-of-contents paragraph holding a cross-reference SHALL each be refused with a `GenerationSpecError`

### Requirement: Author-to-compare round-trip guarantee

A document produced by `generateDocx` SHALL be a first-class citizen of the
`compareDocuments` redline workflow: authored output SHALL flow through comparison and
accept/reject reconstruction with no impedance mismatch. Self-comparison of an authored
document SHALL report no changes; a known authored edit SHALL produce exactly that
redline; accepting all changes SHALL reproduce the revised authored document and rejecting
all changes SHALL reproduce the original; and authored fields and tables SHALL survive the
round-trip. The guarantee SHALL be enforced against the real `generateDocx` and
`compareDocuments` (no mocks), and a deliberately malformed authored field SHALL be refused
by the tagged publication safety checks rather than published silently.

#### Scenario: [SDX-GEN-100] self-compare of an authored document is empty
- **GIVEN** a `DocumentSpec` compiled twice with `generateDocx` (deterministic, byte-identical output)
- **WHEN** the two buffers are passed to `compareDocuments`
- **THEN** the comparison SHALL report zero insertions, deletions, modifications, and format changes

#### Scenario: [SDX-GEN-101] a known single-paragraph edit produces exactly that redline
- **GIVEN** two authored documents differing by one paragraph's text (a word replacement)
- **WHEN** they are compared
- **THEN** the redline SHALL be confined to that one paragraph and report no spurious changes
- **AND** accepting all changes SHALL yield the revised text and rejecting all changes SHALL yield the original text

#### Scenario: [SDX-GEN-102] accept-all equals revised and reject-all equals original
- **GIVEN** an authored original and a revised authored document compared with the tagged-tree engine
- **WHEN** all tracked changes are accepted, and separately all are rejected
- **THEN** the accepted text SHALL match the revised authored document and the rejected text SHALL match the original authored document

#### Scenario: [SDX-GEN-103] authored fields and tables survive the compare round-trip
- **GIVEN** an authored document containing a `Page X of Y` field footer, a cover-terms table, and a signature block
- **WHEN** it is edited, compared, and round-tripped through accept/reject
- **THEN** field structure SHALL remain intact and table-cell text SHALL round-trip (accepted matches revised, rejected matches original)

#### Scenario: [SDX-GEN-104] a malformed authored field is caught by the round-trip guard
- **GIVEN** an authored document whose field is deliberately malformed (a dropped `fldChar` end marker)
- **WHEN** it is compared and reconstructed
- **THEN** the tagged publication safety checks SHALL refuse the comparison with a `fieldStructure` failure rather than publish it
- **AND** a well-formed revision of the same document SHALL compare without a safety failure


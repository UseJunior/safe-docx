## ADDED Requirements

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

## MODIFIED Requirements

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

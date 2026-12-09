## ADDED Requirements

### Requirement: Bare cross-reference numbers in created documents

`{% xref %}` SHALL admit `number="bare"`, which shows the number of an
Article or Section numbered by `heading-numbers: legal`, or of a clause under
such a Section, without the word of its label, so a writer can put one word before several numbers ("Sections
1.01 and 1.02"). It SHALL be written as the REF field
` REF <name> \w \t \h `, in the profile's cross-reference character style
like any number reference, with the cached result `1.01` for a Section,
`II` for an Article and `1.02(b)(iii)` for a clause under a Section.

A bare xref naming a list item or a run-in paragraph SHALL fail with
`XREF_BARE_WITHOUT_LABEL_WORD`, one naming a clause directly under an Article, before any Section, SHALL fail with
`XREF_BARE_CLAUSE_UNSUPPORTED`, and one with a `format` SHALL fail with
`INVALID_CROSS_REFERENCE`, before any output, in `create` and in
`validate --create` alike.

The round-trip oracle SHALL project the bare number from the source alone.
Because LibreOffice ignores `\t`, `create` SHALL render the PDF from a copy
of the DOCX in which each REF field carrying `\t` is replaced by its cached
result runs, leaving every other field and the delivered DOCX unchanged; the
PDF's required text and word check SHALL expect the bare number, and the
verification record and summary SHALL state how many fields were replaced. The
cross-reference check SHALL expect the `\w \t` instruction and the bare
cached result. `pull` SHALL keep `number="bare"` when it rewrites the words
around a reference.

#### Scenario: [SDX-MDOC-XREFBARE-01] grouped Section references read Sections 1.01 and 1.02 with live styled REF fields
- **GIVEN** the issue's source, `Sections {% xref to="s-org" number="bare" /%} and {% xref to="s-auth" number="bare" /%}` under `heading-numbers: legal`, and a style profile with `crossReference`
- **WHEN** the source is created
- **THEN** the document SHALL hold ` REF s_org \w \t \h ` and ` REF s_auth \w \t \h ` with cached results `1.01` and `1.02`, every run of each in the `CrossReference` style, and read "Sections 1.01 and 1.02"
- **AND** the cross-reference, style, read-back and round-trip checks SHALL pass with their negative controls detected
- **AND** the LibreOffice projection SHALL read "Sections 1.01 and 1.02", and the `create --help` grammar SHALL describe `number=bare`

#### Scenario: [SDX-MDOC-XREFBARE-02] bare references to Sections and Articles follow the numbering
- **GIVEN** a two-Article agreement with bare references to two Sections and two Articles beside full references to a sub-clause and a Section
- **WHEN** it is created, and created again with a Section inserted above the first referenced one
- **THEN** the cached results SHALL be `2.01`, `2.02`, `Section 2.02(b)(iii)`, `Section 2.03`, `I` and `II`
- **AND** after the insertion `2.02`, `2.03`, `Section 2.03(b)(iii)`, `Section 2.04`, `I` and `II`, every check passing

#### Scenario: [SDX-MDOC-XREFBARE-03] a bare reference to a list item, run-in paragraph or Article clause, or with a format, fails before any output
- **GIVEN** bare references to a list item, to a run-in paragraph, with `format="section"`, to a clause directly under an Article, and an unknown `number`
- **WHEN** each is created and validated with `validate --create`
- **THEN** they SHALL fail with `XREF_BARE_WITHOUT_LABEL_WORD`, `XREF_BARE_WITHOUT_LABEL_WORD`, `INVALID_CROSS_REFERENCE`, `XREF_BARE_CLAUSE_UNSUPPORTED` and `INVALID_CROSS_REFERENCE`, with no output written

#### Scenario: [SDX-MDOC-XREFBARE-04] verification fails when a bare reference loses its switch or shows its label word
- **GIVEN** the issue's created document, one whose first bare field lost `\t`, and one whose second cached result reads "Section 1.02"
- **WHEN** the cross-reference check reads each back
- **THEN** it SHALL pass for the first and fail for the others, naming the expected instruction and the expected text

#### Scenario: [SDX-MDOC-XREFBARE-05] pull keeps number="bare" when the words around it change
- **GIVEN** the issue's created document, unedited and with the words after the references changed in the DOCX
- **WHEN** each is pulled
- **THEN** both pulls SHALL be complete, the edited one keeping both `number="bare"` tags and building with every check passing
- **AND** importing the document as brownfield SHALL keep both fields as their text, reported as `unknown-switch`

#### Scenario: [SDX-MDOC-XREFBARE-06] bare references to clauses under a Section read the number without the word
- **GIVEN** the agreement with bare references to clause `(b)` and sub-clause `(b)(iii)` of Section 2.02
- **WHEN** it is created, and created again with a Section inserted above Section 2.01
- **THEN** the fields SHALL be ` REF c_action \w \t \h ` and ` REF c_lenders \w \t \h ` with cached results `2.02(b)` and `2.02(b)(iii)`, every check passing
- **AND** after the insertion `2.03(b)` and `2.03(b)(iii)`

#### Scenario: [SDX-MDOC-XREFBARE-07] the PDF is rendered from a copy whose bare reference fields hold their cached text
- **GIVEN** the agreement's created DOCX with four bare and two other REF fields, and the issue's source built by the `create` command
- **WHEN** the render copy is made, and the command renders the PDF
- **THEN** the copy SHALL hold only the two REF fields without `\t` and read back as the DOCX does, and a DOCX without bare references SHALL be handed over unchanged
- **AND** the delivered DOCX SHALL keep both bare fields live while the document LibreOffice renders holds none, the PDF check SHALL pass with "Sections 1.01 and 1.02", and the verification record and summary SHALL state that 2 bare reference fields were replaced by their cached text
- **AND** a source named after the copy SHALL still render the copy, and without the PDF tools the record and summary SHALL claim no substitution

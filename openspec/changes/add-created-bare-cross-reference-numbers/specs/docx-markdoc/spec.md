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

### Requirement: Labels on bare cross-reference numbers in created documents

`{% xref number="bare" %}` SHALL admit `label`, literal text that `create`
SHALL write with one space just before the REF field, in the same character
style as the field (the profile's cross-reference style, or none without
one), so `{% xref to="s-org" number="bare" label="Sections" /%} and
{% xref to="s-auth" number="bare" /%}` reads "Sections 1.01 and 1.02" with
"Sections 1.01" styled as one reference. The label SHALL be text outside the
field: it SHALL NOT change when the target renumbers, and SHALL NOT be
pluralized or otherwise rewritten.

A `label` on any other number form (full, paragraph or relative), on a text
reference, or with `style="none"`, and a label that is empty or only
whitespace, starts or ends with whitespace, holds a control character, tab,
line or paragraph separator, lone surrogate, U+FFFE or U+FFFF, a Markdoc tag
delimiter (`{%` or `%}`), or, under `fill-ins: brackets`, a bracket, SHALL
fail with `INVALID_CROSS_REFERENCE`
before any output, in `create` and in `validate --create` alike, whether the character is
written raw or as a Markdoc escape (`\n`, `\t`), with two exceptions that
fail earlier, also before any output: a raw control character a Word document
cannot hold (U+0000 to U+0008, U+000B, U+000C, U+000E to U+001F) is refused
for the whole source with `INVALID_CHARACTER`, and a raw tab, line feed or
carriage return inside the quoted label fails to parse with
`INVALID_CREATION_MARKDOC`.

Every check that rebuilds what the document shows SHALL read the label and
its space as text before the field: the round-trip oracle's projection, the
read-back and cross-reference checks, and the notes check for a note-to-draft
anchor holding the reference, which SHALL count them in the reference's
offset in comments, footnotes and none modes. The `crossReferenceStyles`
check SHALL expect every character of the label and its space in the
reference's style, read exactly (a line break or tab in their place fails),
and count them among the styled characters; it SHALL run for a source with a
labelled reference even when the profile defines no cross-reference style,
then expecting the label unstyled. Read-back SHALL record, for each REF field,
the style of the characters just before it, how many of them carry it, and
their text. `pull` SHALL keep the tag with its label when it
rewrites the words around it, and SHALL refuse an edit inside the label as
`PULL_EDIT_IN_GENERATED_TEXT`. The bare-reference text scan SHALL NOT read
the label, an attribute value, as typed text.

#### Scenario: [SDX-MDOC-XREFBARE-08] a labelled bare reference reads Sections 1.01 with the label in the cross-reference style
- **GIVEN** `{% xref to="s-org" number="bare" label="Sections" /%} and {% xref to="s-auth" number="bare" /%}` under `heading-numbers: legal` and a style profile with `crossReference`, and the same source without the profile
- **WHEN** each is created
- **THEN** the paragraph SHALL read "Sections 1.01 and 1.02", the run "Sections " just before the first REF field and every run of both fields SHALL carry the `CrossReference` style, and " and " none
- **AND** the read-back, cross-reference, round-trip and `crossReferenceStyles` checks SHALL pass, the last counting the label's nine characters among the styled ones
- **AND** without the profile no run SHALL carry a character style and every check SHALL pass, and the `create --help` grammar SHALL describe `label`

#### Scenario: [SDX-MDOC-XREFBARE-09] a label on another form, or one that is not one line of text, fails before any output
- **GIVEN** a label on a full, paragraph and relative number, on `show="text"` and with `style="none"`, and labels that are empty, whitespace, padded, hold a line break or tab written as an escape, a raw line separator or a tag delimiter, and a bracket under `fill-ins: brackets`, and a raw BEL (U+0007) in a label
- **WHEN** each is created and validated with `validate --create`
- **THEN** each SHALL fail with `INVALID_CROSS_REFERENCE`, with no output written, except the raw BEL, which SHALL fail with `INVALID_CHARACTER`
- **AND** a bracket in a label without `fill-ins: brackets` SHALL build

#### Scenario: [SDX-MDOC-XREFBARE-10] a labelled bare reference inside a note-to-draft anchor is placed in every notes mode
- **GIVEN** `{% ntd %}` anchors holding a labelled bare reference, alone and after text, under `heading-numbers: legal`
- **WHEN** each is created in comments, footnotes and none modes
- **THEN** every check SHALL pass and the paragraph SHALL read the label, its space and the number
- **AND** in comments mode the comment range SHALL open before the label and close after the field, and in footnotes mode the footnote reference SHALL follow the field

#### Scenario: [SDX-MDOC-XREFBARE-11] verification fails when a label loses its style or its text
- **GIVEN** the created document of SDX-MDOC-XREFBARE-08, one whose label run lost its `w:rStyle`, one whose label's space is a styled line break, one whose label reads "Section", and the source built without a cross-reference profile with its label run given another character style
- **WHEN** each is read back and checked
- **THEN** the first SHALL pass, the `crossReferenceStyles` check SHALL fail for the second and third naming the label, the round-trip check SHALL fail for the fourth, and the `crossReferenceStyles` check SHALL be present and fail for the last

#### Scenario: [SDX-MDOC-XREFBARE-12] pull, the bare-reference scan and the PDF render copy keep the label
- **GIVEN** the created document of SDX-MDOC-XREFBARE-08, with the words after the references changed in the DOCX, and with the label's text changed
- **WHEN** each is pulled, the source is scanned with `--warn-on-bare-xref`, and the render copy is made
- **THEN** the reworded pull SHALL be complete, keeping `label="Sections"`, and build with every check passing; the label edit SHALL be refused as `PULL_EDIT_IN_GENERATED_TEXT`
- **AND** the scan SHALL report no reference for the label, and the render copy SHALL read "Sections 1.01 and 1.02"

## ADDED Requirements

### Requirement: First-line indent on created paragraph layout

`{% paragraph-layout %}` SHALL admit `indent-first`, taking one of the values
`indent-left` takes (`0.25`, `0.5`, `0.75`, `1`, `1.25`, `1.5`, `1.75` or `2`
inches), written as `w:ind` `w:firstLine` in twips in the paragraph's own
`w:pPr`. It SHALL count as the attribute the tag needs, alone or with `align`,
`indent-left` and the keep flags; with `indent-left` both SHALL be written on
one `w:ind`. A tag with both `indent-first` and `indent-hanging`, or with an
`indent-first` outside its list, SHALL fail with `INVALID_PARAGRAPH_LAYOUT`
before any output, since ECMA-376 § 17.3.1.12 makes `w:firstLine` and
`w:hanging` mutually exclusive.

The read-back and the round trip SHALL compare the first-line indent as part
of each paragraph's layout, the round trip reading it straight from the
source. `pull` SHALL write a body paragraph's direct `w:firstLine` as
`indent-first` when it writes an added or retyped paragraph in a
`{% paragraph-layout %}` tag, and SHALL not write a tag for an added or
retyped paragraph that sets both `w:firstLine` and `w:hanging`. A paragraph
pull matches to its source by its words SHALL keep its source tag; when its
`w:ind` changed, pull SHALL report the formatting change and mark the pull
incomplete, as for any other indent.

#### Scenario: [SDX-MDOC-PARAFIRST-01] indent-first writes a first-line indent and is verified
- **GIVEN** an agreement whose body paragraph is in `{% paragraph-layout indent-first="0.5" %}`, an (a) clause in `{% paragraph-layout indent-first="1" %}`, and an (i) clause in `{% paragraph-layout align="left" indent-left="0.5" indent-first="1" %}`
- **WHEN** the source is created
- **THEN** the body paragraph SHALL carry `w:ind` `w:firstLine="720"` and no `w:hanging`, the (a) clause `w:firstLine="1440"`, and the (i) clause `w:jc="left"` and one `w:ind` with `w:left="720"` and `w:firstLine="1440"`
- **AND** the read-back and round-trip layout comparisons SHALL pass with their negative controls detected, the source oracle listing `ind.firstLine` in each layout token
- **AND** `create --help` SHALL list `indent-first` with its values

#### Scenario: [SDX-MDOC-PARAFIRST-02] verification fails when a first-line indent is lost
- **GIVEN** a lowering whose spec drops the body paragraph's first-line indent
- **WHEN** it is created
- **THEN** the build SHALL fail with `CREATION_VERIFICATION_FAILED`, the read-back and the round trip naming the paragraph

#### Scenario: [SDX-MDOC-PARAFIRST-03] indent-first with indent-hanging, or outside its list, fails closed
- **GIVEN** sources with `indent-first="0.5" indent-hanging="0.5"` (with and without an `indent-left`), `indent-first="0.3"` and `indent-first="3"`
- **WHEN** each is created
- **THEN** creation SHALL fail before writing any output with `INVALID_PARAGRAPH_LAYOUT`

#### Scenario: [SDX-MDOC-PARAFIRST-04] pull writes the first-line indent back
- **GIVEN** created documents whose `{% paragraph-layout %}` paragraphs carry `indent-first`, edited in Word to retype all of one paragraph's words and to change a word of another
- **WHEN** each edit is pulled and the pulled source is created again
- **THEN** the retyped paragraph SHALL be written in a tag with the same `indent-first` (and `indent-left` where it had one), the edited one SHALL keep its tag, each pull SHALL be complete, and the rebuilt document SHALL carry the same `w:firstLine`
- **AND** a retyped paragraph whose `w:ind` sets both `w:firstLine` and `w:hanging` SHALL not be written in a tag, and the pull SHALL report its formatting

## MODIFIED Requirements

### Requirement: Paragraph layout in created documents

The creation grammar SHALL admit a block tag `{% paragraph-layout %}…{% /paragraph-layout %}` whose
paragraphs are body paragraphs with their own direct alignment and indents,
from a closed vocabulary: `align` (`left`, `center`, `right` or `justify`,
written as `w:jc` `left`, `center`, `right` or `both`), `indent-left` and
`indent-hanging` (each `0.25`, `0.5`, `0.75`, `1`, `1.25`, `1.5`, `1.75` or
`2` inches, written as `w:ind` `w:left` and `w:hanging` in twips), plus
`indent-first` as the requirement "First-line indent on created paragraph
layout" defines it and the `keep-with-next` and `keep-lines` flags as the
requirement "Pagination flags on created paragraph layout" defines them. The tag
SHALL need at least one attribute and some text, and an `indent-hanging`
SHALL need an `indent-left` at least as large. Its content SHALL be what
`{% center %}` admits: one line of inline text, or paragraphs of it,
including line breaks. Each content paragraph SHALL become one paragraph in
the `BodyText` style carrying the tag's layout in its own `w:pPr`; no other
body paragraph SHALL carry direct `w:jc` or `w:ind`.

The build SHALL verify the layout twice. The read-back SHALL compare each
body paragraph's direct `w:jc` and `w:ind` with the lowering's projection,
with a negative control. The round trip SHALL compare each `{% paragraph-layout %}`
paragraph's text and the layout its attributes call for, read straight from
the source, with the layout each body paragraph of the DOCX sets in its own
`w:pPr`, position by position over the non-empty body paragraphs, with
negative controls that change, drop and move one expected layout. A missing, misplaced, changed or extra layout SHALL fail the
build with `CREATION_VERIFICATION_FAILED`.

#### Scenario: [SDX-MDOC-PARALAYOUT-01] a paragraph-layout tag gives each of its paragraphs its own alignment and indents
- **GIVEN** a justified agreement with a definitions list in `{% paragraph-layout indent-left="0.5" indent-hanging="0.5" %}`, an address block written with line breaks in `{% paragraph-layout align="left" indent-left=1 %}`, and a notice line in `{% paragraph-layout align="left" %}`
- **WHEN** the source is created
- **THEN** each definition paragraph SHALL carry `w:ind` `w:left="720"` `w:hanging="720"`, the address block `w:jc="left"` and `w:ind` `w:left="1440"`, and the notice line `w:jc="left"`, while the other body paragraphs carry neither
- **AND** the address block SHALL keep its line breaks and every paragraph SHALL stay a body paragraph
- **AND** the read-back layout comparison and the round-trip layout comparison SHALL pass with their negative controls detected
- **AND** each `align` word SHALL be written as its `w:jc` value, and `create --help` SHALL list the tag with its values

#### Scenario: [SDX-MDOC-PARALAYOUT-02] verification fails when a layout is lost, changed or added on the way
- **GIVEN** a lowering whose spec loses a hanging indent, a lowering that changes an alignment in both its spec and its projection, a lowering that adds an alignment to a paragraph the source never laid out, and a lowering that moves an alignment, in both its spec and its projection, to the next paragraph, which holds the same text
- **WHEN** each is created
- **THEN** the first SHALL fail the read-back and the round trip, naming the paragraph and both layouts
- **AND** the second SHALL pass the read-back and fail the round trip
- **AND** the third SHALL fail the round trip with an extra laid-out paragraph and its negative controls not applicable
- **AND** the fourth SHALL pass the read-back and fail the round trip at both paragraphs, while the same source built as written passes with its moved-layout negative control detected

#### Scenario: [SDX-MDOC-PARALAYOUT-03] a malformed paragraph-layout tag fails closed before any output
- **GIVEN** sources with a `{% paragraph-layout %}` without attributes, an `align` or `indent-left` outside its list, an `indent-hanging` larger than its `indent-left` or without one, no text, an unknown attribute, and a list inside the tag
- **WHEN** each is created
- **THEN** creation SHALL fail before writing any output with `INVALID_PARAGRAPH_LAYOUT` for the first six, `UNSUPPORTED_CREATION_ATTRIBUTE` for the unknown attribute, and `UNSUPPORTED_CREATION_SYNTAX` for the list

#### Scenario: [SDX-MDOC-PARALAYOUT-04] created documents do not stretch justified lines that end in a line break
- **GIVEN** a justified paragraph whose lines end in `\` line breaks, and a document built with `"justify": false`
- **WHEN** each is created
- **THEN** `word/settings.xml` SHALL hold `w:doNotExpandShiftReturn` before the `compatibilityMode` setting in `w:compat`, in both documents

#### Scenario: [SDX-MDOC-PARALAYOUT-05] pull carries a wording edit inside a paragraph-layout tag back into the tag
- **GIVEN** a created agreement holding `{% paragraph-layout %}` paragraphs, edited in Word to change the wording of one and, separately, to delete one paragraph of a two-paragraph tag, and one-paragraph tags whose every word is retyped
- **WHEN** each edit is pulled
- **THEN** the changed wording SHALL be written inside the tag, leaving its attributes unchanged, and the pull SHALL be complete
- **AND** the deleted paragraph SHALL be removed from the source while the tag keeps its other paragraph
- **AND** each retyped paragraph SHALL be written in a `{% paragraph-layout %}` tag with the same attributes, and the pull SHALL be complete

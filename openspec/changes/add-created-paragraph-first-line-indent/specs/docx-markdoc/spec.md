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

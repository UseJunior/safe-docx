# docx-markdoc Specification

## Purpose
Hash-pinned Markdoc authoring and replay for brownfield DOCX documents.
## Requirements
### Requirement: Edits are named by the edit attribute

The system SHALL read the name of an edit from the `edit` attribute on the
`change`, `replace-source`, `delete-source`, `insert-before`, `insert-after`,
`insert-table-rows` and `delete-table-row` tags, and optionally on
`annotation`, and SHALL read change-set membership from `edits`. Rationale
`for` and requirement `satisfied-by` references SHALL resolve against those
names. The `id` attribute of a source-anchored tag SHALL remain the source
paragraph identity and SHALL NOT be used as the edit name. The former
`operation` and `operations` spellings SHALL be rejected with a validation
error that names the replacement attribute.

#### Scenario: [SDX-MDOC-147] New spelling parses without warnings and compiles
- **GIVEN** canonical Markdoc whose edit tags use `edit=` and whose change sets use `edits=`
- **WHEN** the Markdoc is validated and compiled
- **THEN** validation SHALL succeed with no warnings
- **AND** rationale, annotation, requirement and change-set references SHALL resolve to the named edit
- **AND** the verification certificate SHALL carry no Markdoc warnings

#### Scenario: [SDX-MDOC-148] Removed `operation=` spelling fails with a migration message
- **GIVEN** Markdoc that names an edit with `operation=` on any edit tag or annotation, or lists change-set members with `operations=`
- **WHEN** the Markdoc is validated or compiled
- **THEN** validation SHALL fail
- **AND** each removed attribute SHALL produce one `REMOVED_EDIT_ATTRIBUTE` error whose message names the replacement attribute (`edit=` or `edits=`), with its line
- **AND** compilation SHALL refuse the Markdoc
- **AND** validating against the exported Markdoc schema configuration alone SHALL report the same `REMOVED_EDIT_ATTRIBUTE` error, not a generic attribute error
- **AND** renaming the attribute SHALL make the same Markdoc validate without warnings

#### Scenario: [SDX-MDOC-149] Removed spelling beside the new one is rejected
- **GIVEN** one tag that sets both `edit=` and `operation=`, or both `edits=` and `operations=`
- **WHEN** the Markdoc is validated
- **THEN** validation SHALL fail with `REMOVED_EDIT_ATTRIBUTE`

#### Scenario: [SDX-MDOC-150] Import emits only the new spelling
- **GIVEN** a DOCX imported to canonical Markdoc
- **WHEN** the emitted Markdoc is inspected and re-validated
- **THEN** it SHALL contain no `operation=` or `operations=` attribute
- **AND** it SHALL validate without warnings
- **AND** importing the same source again SHALL produce byte-identical Markdoc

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

### Requirement: Pagination flags on created paragraph layout

`{% paragraph-layout %}` SHALL admit two flags, each written only as `true`:
`keep-with-next`, written as `w:keepNext`, and `keep-lines`, written as
`w:keepLines`, in the paragraph's own `w:pPr` in the order the schema gives
them. A flag SHALL count as the attribute the tag needs, alone or with
`align`, `indent-left` and `indent-hanging`; any other value SHALL fail with
`INVALID_PARAGRAPH_LAYOUT` before any output. A paragraph that `create` also
keeps with the next one (before a legend or a first signer) SHALL carry one
`w:keepNext`.

The read-back SHALL compare each body paragraph's direct `w:keepNext` and
`w:keepLines`, with its `w:jc` and `w:ind`, against the lowering's
projection. The round trip SHALL compare them against the flags the source
writes: a `w:keepLines`, or a `w:keepNext` on a paragraph whose tag asks for
it, SHALL be part of the layout compared; a `w:keepNext` on a paragraph whose source
does not ask for one SHALL be set aside only where the source shows that
`create` sets it by its own rule (the last paragraph before a legend or a
first signer, or a run-in article), and SHALL fail the round trip anywhere
else. `pull` SHALL write a body paragraph's direct `w:keepNext`
and `w:keepLines` as the flags when it writes the paragraph in a
`{% paragraph-layout %}` tag, except a `w:keepNext` on a paragraph just before a legend or a signature block, which `create` sets again by its own rule.

#### Scenario: [SDX-MDOC-PARAKEEP-01] keep flags are written once, in schema order, and verified
- **GIVEN** a notices section whose caption is in `{% paragraph-layout align="left" indent-left="0.5" keep-with-next=true %}`, an address block in `{% paragraph-layout align="left" indent-left="1" keep-lines=true %}`, and a closing line in `{% paragraph-layout keep-with-next=true %}` just before a first signer
- **WHEN** the source is created
- **THEN** the caption SHALL carry `w:keepNext` before `w:jc` and `w:ind`, the address block `w:keepLines`, and the closing line exactly one `w:keepNext`
- **AND** the read-back and round-trip layout comparisons SHALL pass with their negative controls detected, and the source oracle SHALL list `keepNext` and `keepLines` in each layout token

#### Scenario: [SDX-MDOC-PARAKEEP-02] verification fails when an authored keep is lost
- **GIVEN** a lowering whose spec drops the caption's `keepNext`
- **WHEN** it is created
- **THEN** the build SHALL fail with `CREATION_VERIFICATION_FAILED`, the read-back and the round trip naming the caption
- **AND** a lowering that adds `keepNext` to an unrelated paragraph in both its spec and its projection SHALL pass the read-back and fail the round trip at that paragraph

#### Scenario: [SDX-MDOC-PARAKEEP-03] a keep flag with any value but true fails closed
- **GIVEN** sources with `keep-with-next="true"`, `keep-with-next=false` and `keep-lines="yes"`
- **WHEN** each is created
- **THEN** creation SHALL fail before writing any output with `INVALID_PARAGRAPH_LAYOUT`, while `{% paragraph-layout keep-lines=true %}` alone SHALL be accepted

#### Scenario: [SDX-MDOC-PARAKEEP-04] pull writes the keep flags back
- **GIVEN** created documents whose `{% paragraph-layout %}` paragraphs carry keep flags, edited in Word to retype all of one paragraph's words, and to change a word of another
- **WHEN** each edit is pulled and the pulled source is created again
- **THEN** the retyped paragraph SHALL be written in a tag with the same flags, the edited one SHALL keep its tag, each pull SHALL be complete, and the rebuilt document SHALL carry the same `w:keepNext` and `w:keepLines`
- **AND** a retyped plain paragraph just before a signer or a legend SHALL be written without a flag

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


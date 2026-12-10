## MODIFIED Requirements

### Requirement: Paragraph layout in created documents

The creation grammar SHALL admit a block tag `{% paragraph-layout %}…{% /paragraph-layout %}` whose
paragraphs are body paragraphs with their own direct alignment and indents,
from a closed vocabulary: `align` (`left`, `center`, `right` or `justify`,
written as `w:jc` `left`, `center`, `right` or `both`), `indent-left` and
`indent-hanging` (each `0.25` to `6.5` inches in steps of `0.25`, the list
the requirement "Indents up to the text width in created documents" defines,
written as `w:ind` `w:left` and `w:hanging` in twips), plus
`indent-first` as the requirement "First-line indent on created paragraph
layout" defines it and the `keep-with-next` and `keep-lines` flags as the
requirement "Pagination flags on created paragraph layout" defines them. The tag
SHALL need at least one attribute and some text, an `indent-hanging`
SHALL need an `indent-left` at least as large, and every line SHALL start
before the right margin as that requirement defines. Its content SHALL be what
`{% center %}` admits: one line of inline text, or paragraphs of it,
including line breaks. Each content paragraph SHALL become one paragraph in
the `BodyText` style carrying the tag's layout in its own `w:pPr`; no other
body paragraph SHALL carry direct `w:jc` or `w:ind`.

Each attribute of the tag SHALL be defined once, as one object holding its
canonical name, its closed list of values or the fact that it is a
`true`-only flag, the OOXML names it answers to, and a hint saying what the
value means and in which unit; the shared checks SHALL read aliases and hints
from those objects. Only an attribute whose values mean exactly what the OOXML
ones mean SHALL take an OOXML alias, as the requirement "Pagination flags on
created paragraph layout" defines for the flags: `indent-left`,
`indent-first` and `indent-hanging` (inches here, twips in `w:ind`) and
`align` (`justify` here, `both` in `w:jc`) SHALL take none. An attribute the
tag does not admit SHALL fail with `UNSUPPORTED_CREATION_ATTRIBUTE`. When its
name, with case, `-` and `_` set aside, equals an attribute's canonical name,
alias or OOXML name (`left` or `start` for `indent-left`, `firstLine`,
`hanging`, `jc` for `align`), or misses one by one edit (when that name, so set
aside, has four to seven characters) or two (eight or more), the message SHALL name
that attribute and repeat its hint; otherwise it SHALL list the attributes
the tag admits. A value outside an attribute's list SHALL fail with
`INVALID_PARAGRAPH_LAYOUT`, the message naming the list (an indent's in
words, `0.25 to 6.5 in steps of 0.25`, rather than value by value) and
repeating the hint and, when the value read the OOXML way is in the list (an indent in
twips, a `w:jc` value for `align`), what it would be written as. The error
codes SHALL be the ones a malformed tag failed with before; only the messages
say more.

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

#### Scenario: [SDX-MDOC-PARALIAS-03] an OOXML name or a near miss names the attribute meant
- **GIVEN** sources whose `{% paragraph-layout %}` writes `left="0.5"`, `firstLine="0.5"`, `hanging="0.5"`, `jc="left"`, `keepnext=true`, `keep_with_next=true`, `KeepLines=true` and `indent_left="0.5"`, and one that writes `id="x"`
- **WHEN** each is created
- **THEN** each SHALL fail before writing any output with `UNSUPPORTED_CREATION_ATTRIBUTE`, the message naming the attribute meant (`indent-left`, `indent-first`, `indent-hanging`, `align`, `keep-with-next`, `keep-with-next`, `keep-lines`, `indent-left`) and repeating its hint
- **AND** the `id` source SHALL not be taken for `jc`: its message SHALL list the attributes the tag admits, with the flags' aliases

#### Scenario: [SDX-MDOC-PARALIAS-04] a value outside its list says what the attribute means and its unit
- **GIVEN** sources with `indent-left="720"`, `indent-first="1440"`, `indent-hanging="0.3"` and `align="both"`
- **WHEN** each is created
- **THEN** each SHALL fail before writing any output with `INVALID_PARAGRAPH_LAYOUT`, the message naming the allowed values (for an indent, in words: 0.25 to 6.5 in steps of 0.25) and the attribute's hint
- **AND** the indent messages SHALL say the value is in inches, one of 0.25 to 6.5 in steps of 0.25, not twips, the `720` one SHALL add that `720` twips is `indent-left="0.5"` and the `1440` one that it is `indent-first="1"`, and the `both` message SHALL add that `w:jc="both"` is `align="justify"`

### Requirement: Pagination flags on created paragraph layout

`{% paragraph-layout %}` SHALL admit two flags, each written only as `true`:
`keep-with-next`, written as `w:keepNext`, and `keep-lines`, written as
`w:keepLines`, in the paragraph's own `w:pPr` in the order the schema gives
them. A flag SHALL count as the attribute the tag needs, alone or with
`align`, `indent-left` and `indent-hanging`; any other value SHALL fail with
`INVALID_PARAGRAPH_LAYOUT` before any output. A paragraph that `create` also
keeps with the next one (before a legend or a first signer) SHALL carry one
`w:keepNext`.

Each flag SHALL also be accepted under its OOXML name, which means exactly
what the flag means: `keepNext` for `keep-with-next` and `keepLines` for
`keep-lines`, each written only as `true`. An alias SHALL be renamed to its
canonical name before validation and lowering, so a source written with the
alias SHALL produce the same document as the source written with the
canonical name, and the source oracle SHALL read either spelling. A tag that
gives both spellings of one flag SHALL fail with `INVALID_PARAGRAPH_LAYOUT`
before any output, even when both are `true`; an alias with any value but
`true` SHALL fail as the canonical name does, the message naming the spelling
written. `create --help` SHALL list the aliases with the units of the
attributes that take none.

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
A tag `pull` writes anew, for an added or retyped paragraph, SHALL use the
canonical names only; a tag `pull` keeps around a wording edit SHALL keep
the spelling its source wrote, aliases included.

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

#### Scenario: [SDX-MDOC-PARALIAS-01] the OOXML flag names produce the same document
- **GIVEN** a notices clause whose caption is in `{% paragraph-layout align="left" indent-left="0.5" keepNext=true %}` and whose address block is in `{% paragraph-layout align="left" indent-left="1" keepLines=true %}`, and the same clause written with `keep-with-next=true` and `keep-lines=true`
- **WHEN** both sources are created
- **THEN** both builds SHALL pass verification and produce byte-identical DOCX files, the caption carrying `w:keepNext` and the address block `w:keepLines`
- **AND** the source oracle SHALL list `keepNext` and `keepLines` in the layout tokens of the alias source
- **AND** `create --help` SHALL list `keepNext` and `keepLines` as aliases and say the indents are inches, not twips

#### Scenario: [SDX-MDOC-PARALIAS-02] both spellings of one flag fail closed
- **GIVEN** sources with `keepNext=true keep-with-next=true`, `keep-lines=true keepLines=true` and `keepNext=false`
- **WHEN** each is created
- **THEN** creation SHALL fail before writing any output with `INVALID_PARAGRAPH_LAYOUT`, the first two naming both spellings and the third naming `keepNext` and saying it must be `true`

#### Scenario: [SDX-MDOC-PARALIAS-05] pull writes the canonical names back
- **GIVEN** a created document whose source writes a paragraph in `{% paragraph-layout keepNext=true keepLines=true %}`, edited in Word to retype all of that paragraph's words
- **WHEN** the edit is pulled and the pulled source is created again
- **THEN** the retyped paragraph SHALL be written in `{% paragraph-layout keep-with-next=true keep-lines=true %}`, with no alias in the pulled source, the pull SHALL be complete, and the rebuilt document SHALL carry the same `w:keepNext` and `w:keepLines`
- **AND** the same document edited in Word to change one word of that paragraph SHALL pull back complete with the tag as its source wrote it, `keepNext=true keepLines=true`, and the rebuilt document SHALL carry the same `w:keepNext` and `w:keepLines`

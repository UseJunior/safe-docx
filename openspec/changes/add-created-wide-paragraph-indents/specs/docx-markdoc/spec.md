## ADDED Requirements

### Requirement: Indents up to the text width in created documents

Every indent of the paragraph-layout vocabulary SHALL take one closed list
of inch values, `0.25` to `6.5` in steps of `0.25`: `indent-left`,
`indent-first` and `indent-hanging` on `{% paragraph-layout %}`,
`indentLeftIn`, `indentFirstIn` and `indentHangingIn` in the style
profile's `paragraphStyles`, and `indentLeftIn` and `indentFirstIn` in its
`headingFormats`. The list SHALL be defined
once and read by the tag's checks, the profile's checks, `pull` and
`create --help`, so the paths cannot take different values. `6.5` inches is
the text width of a Letter page with the default 1-inch margins, so a
signature block can put a party label at the margin and the party's lines
in a column at 3.5 inches with `indent-left="3.5" indent-hanging="3.5"`.

A created document is a Letter page whose margins come from the profile's
`marginsIn`, the same in every section, so its text width is 8.5 inches less
twice `marginsIn`. Every line of a paragraph SHALL start before the right
margin: the left indent, plus the first-line indent for the first line,
SHALL be less than the text width (a hanging first line starts left of the
others). A `{% paragraph-layout %}` whose indents, its own over its
style's, start a line at or past the right margin SHALL fail with
`INVALID_PARAGRAPH_LAYOUT`, and a `paragraphStyles` or `headingFormats`
entry that does SHALL fail with `INVALID_CREATION_PROFILE`, before any
output, the message naming the indents, where the line would start and the
text width. The hanging indent SHALL still be no larger than the left
indent.

The text-width rule is geometric: it guarantees each line some width, not
that every word fits on a line of it. A column narrower than a word makes
the renderer split the word across lines, so the PDF text no longer holds
it; the PDF check SHALL then refuse the build (`CREATION_PDF_FAILED` or
`CREATION_PDF_WORDS_MISMATCH`) and publish nothing, as for any other text
the PDF loses.

#### Scenario: [SDX-MDOC-WIDEINDENT-01] a 3.5-inch left and hanging indent sets a signature column and is verified
- **GIVEN** a source whose buyer block is `{% paragraph-layout indent-left="3.5" indent-hanging="3.5" %}BUYER:<TAB>…{% /paragraph-layout %}` and whose seller block is in a profile style with `"indentLeftIn": 3.5, "indentHangingIn": 3.5`, each with a party name that wraps past the right margin
- **WHEN** the source is created
- **THEN** the buyer paragraph SHALL carry `w:ind` `w:left="5040"` `w:hanging="5040"` and the seller's style the same `w:ind` in styles.xml, the certificate SHALL pass, and the read-back SHALL hold each label, TAB and party name
- **AND** an unchanged build SHALL pull complete with no diagnostics, and `create --help` SHALL state the list as 0.25 to 6.5 in steps of 0.25
- **AND** rendered to PDF with the 1-inch margins, the label SHALL sit at the margin, the party name SHALL start at 3.5 inches, and every wrapped line of it SHALL start at 3.5 inches, with the PDF word check passing

#### Scenario: [SDX-MDOC-WIDEINDENT-02] an indent that leaves no text width fails closed, on the tag and in the profile
- **GIVEN** sources with `indent-left="6.5"`, `indent-left="4" indent-first="2.5"`, `indent-first="6.5"`, `indent-left="6.75"`, `indent-left="3.5" indent-hanging="4"`, a `style` with an `indentLeftIn` of 3.5 under `indent-first="3"`, and `indent-left="5.5"` with `"marginsIn": 1.5`, and profiles whose `paragraphStyles` or `headingFormats` set the same widths
- **WHEN** each is created or its profile resolved
- **THEN** each source SHALL fail before any output with `INVALID_PARAGRAPH_LAYOUT` and each profile with `INVALID_CREATION_PROFILE`, the text-width messages naming where the line would start and the text width
- **AND** `indent-left="6.25"` under the default margins and `indent-left="6.5" indent-hanging="6.5"` with `"marginsIn": 0.75` SHALL be created with a passing certificate
- **AND** rendered to PDF, a paragraph whose quarter-inch column at `indent-left="6.25"` is narrower than its words SHALL fail the PDF check with `CREATION_PDF_FAILED` or `CREATION_PDF_WORDS_MISMATCH` and publish no output

#### Scenario: [SDX-MDOC-WIDEINDENT-03] pull writes a wide indent back
- **GIVEN** a created paragraph in `{% paragraph-layout indent-left="3.5" indent-hanging="3.5" %}` whose every word is retyped in Word
- **WHEN** the edit is pulled
- **THEN** the retyped paragraph SHALL be written in a tag with the same `indent-left` and `indent-hanging`, and the pull SHALL be complete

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

### Requirement: First-line indent on created paragraph layout

`{% paragraph-layout %}` SHALL admit `indent-first`, taking one of the values
`indent-left` takes (`0.25` to `6.5` inches in steps of `0.25`), written as `w:ind` `w:firstLine` in twips in the paragraph's own
`w:pPr`. It SHALL count as the attribute the tag needs, alone or with `align`,
`indent-left` and the keep flags; with `indent-left` both SHALL be written on
one `w:ind`. A tag with both `indent-first` and `indent-hanging`, or with an
`indent-first` outside its list, or one whose first line, `indent-left`
plus `indent-first`, would start at or past the right margin, SHALL fail with
`INVALID_PARAGRAPH_LAYOUT` before any output, since ECMA-376 § 17.3.1.12 makes `w:firstLine` and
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
- **GIVEN** sources with `indent-first="0.5" indent-hanging="0.5"` (with and without an `indent-left`), `indent-first="0.3"` and `indent-first=6.75`
- **WHEN** each is created
- **THEN** creation SHALL fail before writing any output with `INVALID_PARAGRAPH_LAYOUT`

#### Scenario: [SDX-MDOC-PARAFIRST-04] pull writes the first-line indent back
- **GIVEN** created documents whose `{% paragraph-layout %}` paragraphs carry `indent-first`, edited in Word to retype all of one paragraph's words and to change a word of another
- **WHEN** each edit is pulled and the pulled source is created again
- **THEN** the retyped paragraph SHALL be written in a tag with the same `indent-first` (and `indent-left` where it had one), the edited one SHALL keep its tag, each pull SHALL be complete, and the rebuilt document SHALL carry the same `w:firstLine`
- **AND** a retyped paragraph whose `w:ind` sets both `w:firstLine` and `w:hanging` SHALL not be written in a tag, and the pull SHALL report its formatting

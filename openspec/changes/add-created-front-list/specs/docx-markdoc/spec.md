## ADDED Requirements

### Requirement: Tabbed front-matter lists in created documents

The creation grammar SHALL admit a block tag `{% front-list %}…{% /front-list %}`
that writes an index of exhibits or schedules. Each source line of its
content SHALL be one entry: a label, one TAB character (U+0009) and a title.
In block form each content paragraph's lines SHALL be entries, a blank line
between them adding none; in one-line form the content SHALL be one entry.
The TAB SHALL be the literal character as written in the source; no escape
sequence SHALL stand for it, and a character reference such as `&#9;`, which
Markdown decodes to a TAB, SHALL fail.

The tag SHALL admit one attribute, `tab`: where the title column starts, in
inches from the left margin, one of `0.5`, `0.75`, `1`, `1.25`, `1.5`,
`1.75`, `2`, `2.25`, `2.5`, `2.75` or `3`, quoted or not, `1.5` when absent.
A value outside the list SHALL fail with `INVALID_FRONT_LIST`, the message
naming the list, saying the value is in inches and not twips, and, when the
value read as twips is in the list, what it would be written as
(`tab="2160"` is `tab="1.5"`). An unknown attribute SHALL fail with
`UNSUPPORTED_CREATION_ATTRIBUTE`; `pos` (the OOXML tab-stop attribute) SHALL
be named as meaning `tab`, not accepted as its alias.

An entry SHALL fail with `INVALID_FRONT_LIST`, with its source line, when it
has no TAB, more than one TAB, its TAB inside bold, italics or any tag, no
label text before the TAB or no title text after it, a line break, a TAB
written as a character reference, or text that runs onto a second source
line (inside bold, italics or a tag, or in the one-line form). The
tag SHALL fail the same way when it has no entries or holds anything but
lines of text (such as a list, which a line starting with a list marker
becomes). The label and the title SHALL otherwise admit the inline content a
body paragraph admits.

Each entry SHALL become one paragraph in the `BodyText` style whose runs are
the label, one `w:tab` and the title, and whose own `w:pPr` carries `w:jc`
`left`, `w:ind` with `w:left` and `w:hanging` both equal to `tab` in twips
(1440 to the inch), and `w:tabs` holding one left tab stop at that position.
The label SHALL start at the margin, the title at the tab stop, and a title
that wraps SHALL continue under the title column. A front-list entry is an
exception to the requirement "Paragraph layout in created documents" that no
body paragraph other than a `{% paragraph-layout %}` paragraph carries direct
`w:jc` or `w:ind`; no other body paragraph SHALL carry direct `w:tabs`.

The build SHALL verify each entry. The read-back SHALL compare each body
paragraph's text, a `w:tab` read as a TAB, and its direct `w:jc`, `w:ind` and
`w:tabs` with the lowering's projection, with negative controls; for a
paragraph with tab stops it SHALL also compare the number of `w:tab` elements
in its runs, since a TAB character inside `w:t` reads as the same text. The round
trip SHALL compare each entry's text and the layout the tag calls for, read
straight from the source with the oracle's own copy of the default `tab`,
with the layout each body paragraph of the DOCX sets in its own `w:pPr`,
position by position, with the negative controls of the paragraph-layout
comparison. A lost, changed, moved or extra tab stop, indent or alignment, or
a lost TAB or one written as a character inside `w:t` instead of a `w:tab`
run, SHALL fail the build with `CREATION_VERIFICATION_FAILED`.

`pull` SHALL map each block-form entry to its own source line. A word edit
in an entry's label or title SHALL be written in place; an edit that leaves
the entry without exactly one TAB SHALL be reported with
`PULL_UNEXPRESSIBLE_TEXT` and not written. A deleted entry SHALL delete its
source line, and the deletion of every entry SHALL delete the whole tag. A
paragraph added in the edited DOCX that is laid out as an entry (a body
paragraph with direct `w:jc` `left`, a left and a hanging indent of one size
in the `tab` list, one left tab stop there, and text of a label, one TAB and
a title) SHALL be written as a new source line of the adjacent block-form
front-list with the same `tab` that keeps an entry the edit does not delete,
or, when no such list is adjacent, as a new `{% front-list %}` block with that
`tab`; between two entries of one front-list with another `tab`, the list
SHALL be closed before it and reopened after it with its own opening tag, as
written, so every entry keeps its order and its layout, except that when the
edit deletes every entry on one side the new front-list SHALL go before or
after the list instead, leaving no empty list. Any other added paragraph holding a
TAB SHALL still be reported with `PULL_UNEXPRESSIBLE_TEXT`.

#### Scenario: [SDX-MDOC-FRONTLIST-01] a front-list writes aligned entries and is verified
- **GIVEN** a services agreement whose exhibits index is a `{% front-list %}` of "Exhibit A", a TAB and "Form of Statement of Work" and "Exhibit B", a TAB and "Form of Acceptance Certificate", and a schedule index in `{% front-list tab=2 %}`
- **WHEN** the source is created
- **THEN** each entry SHALL be one `BodyText` paragraph whose runs are the label, one `w:tab` and the title
- **AND** each exhibit entry SHALL carry `w:jc` `left`, `w:ind` `w:left="2160"` `w:hanging="2160"` and one left tab stop at 2160, and each schedule entry the same at 2880, while the other body paragraphs carry none of them
- **AND** the read-back SHALL keep each TAB, the read-back and round-trip layout comparisons SHALL pass with their negative controls detected, and `create --help` SHALL list the tag with its `tab` values

#### Scenario: [SDX-MDOC-FRONTLIST-02] a long title wraps under the title column
- **GIVEN** a front-list entry whose title is longer than one line of the text width
- **WHEN** the source is created and rendered
- **THEN** its paragraph's hanging indent SHALL equal its left indent and its tab-stop position, so every line of the title after the first starts at the title column
- **AND** in the rendered PDF the first word of the title's second line SHALL start at the same horizontal position as the first word of the title, to the right of the label

#### Scenario: [SDX-MDOC-FRONTLIST-03] verification fails when an entry's tab stop or TAB is lost
- **GIVEN** a lowering whose first entry loses its tab stop, whose first entry's `w:tab` run becomes a space, or whose first entry's `w:tab` run becomes a TAB character inside `w:t`
- **WHEN** the document is created
- **THEN** creation SHALL fail with `CREATION_VERIFICATION_FAILED`, the read-back naming the paragraph whose layout or text differs and the round-trip layout comparison recording the mismatch
- **AND** the TAB written inside `w:t` SHALL fail the round-trip layout comparison on its count of `w:tab` runs

#### Scenario: [SDX-MDOC-FRONTLIST-04] a malformed front-list fails closed
- **GIVEN** a front-list line without a TAB, with two TABs, with its TAB inside bold, with no label or no title, with a line break, with its TAB written `&#9;`, or with a bold title running onto the next source line; a one-line front-list running onto a second line; a front-list holding a list or nothing; or `tab` set to `0.3`, `4` or `2160`
- **WHEN** the source is created
- **THEN** creation SHALL fail with `INVALID_FRONT_LIST` and the entry's source line, before any output, the `tab` errors naming the list and the unit and `tab="2160"` reading as `tab="1.5"`
- **AND** `pos=2160` SHALL fail with `UNSUPPORTED_CREATION_ATTRIBUTE` naming `tab`

#### Scenario: [SDX-MDOC-FRONTLIST-05] pull writes front-list edits back
- **GIVEN** a create output with a front-list, edited in Word: a title reworded, an entry deleted, an entry added by copying an entry's paragraph, an entry-shaped paragraph added after an ordinary paragraph, an entry with another tab copied between two entries or retyped over the first entry, every entry of a list retyped as one new entry, and in another copy an entry's TAB replaced by a space
- **WHEN** each edited DOCX is pulled against the source
- **THEN** the reworded title SHALL be rewritten in place, the deleted entry's line removed, the copied entry written as a new line of the same front-list, and the paragraph after the ordinary paragraph written as a new `{% front-list %}` with its `tab`, the entry with another tab written as a front-list of its own between the two halves of the list it split, or before the list when it replaced the first entry, and the retyped list replaced by a front-list holding the new entry, each pull complete and its pulled source building to entries with the same layout
- **AND** the entry left without its TAB SHALL be reported with `PULL_UNEXPRESSIBLE_TEXT` and its line left as it was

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
body paragraph SHALL carry direct `w:jc` or `w:ind`, except a `{% front-list %}`
entry, whose alignment, indents and tab stop the requirement "Tabbed
front-matter lists in created documents" defines.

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
`INVALID_PARAGRAPH_LAYOUT`, the message naming the list and repeating the
hint and, when the value read the OOXML way is in the list (an indent in
twips, a `w:jc` value for `align`), what it would be written as. The error
codes SHALL be the ones a malformed tag failed with before; only the messages
say more.

The build SHALL verify the layout twice. The read-back SHALL compare each
body paragraph's direct `w:jc`, `w:ind` and `w:tabs` with the lowering's
projection, with a negative control. The round trip SHALL compare each `{% paragraph-layout %}`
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
- **THEN** each SHALL fail before writing any output with `INVALID_PARAGRAPH_LAYOUT`, the message listing the allowed values and the attribute's hint
- **AND** the indent messages SHALL say the value is in inches, one of 0.25–2, not twips, the `720` one SHALL add that `720` twips is `indent-left="0.5"` and the `1440` one that it is `indent-first="1"`, and the `both` message SHALL add that `w:jc="both"` is `align="justify"`

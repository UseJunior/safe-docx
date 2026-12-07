## ADDED Requirements

### Requirement: Tabbed front-matter lists in created documents

The creation grammar SHALL admit a block tag `{% front-list %}…{% /front-list %}`
that writes an index of exhibits or schedules. Each source line of its
content SHALL be one entry: a label, one TAB character (U+0009) and a title.
In block form each content paragraph's lines SHALL be entries, a blank line
between them adding none; in one-line form the content SHALL be one entry.
The TAB SHALL be the literal character as written in the source; no escape
sequence SHALL stand for it.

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
label text before the TAB or no title text after it, or a line break. The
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
`w:tabs` with the lowering's projection, with negative controls. The round
trip SHALL compare each entry's text and the layout the tag calls for, read
straight from the source with the oracle's own copy of the default `tab`,
with the layout each body paragraph of the DOCX sets in its own `w:pPr`,
position by position, with the negative controls of the paragraph-layout
comparison. A lost, changed, moved or extra tab stop, indent or alignment, or
a lost TAB, SHALL fail the build with `CREATION_VERIFICATION_FAILED`.

`pull` SHALL map each block-form entry to its own source line. A word edit
in an entry's label or title SHALL be written in place; an edit that leaves
the entry without exactly one TAB SHALL be reported with
`PULL_UNEXPRESSIBLE_TEXT` and not written. A deleted entry SHALL delete its
source line, and the deletion of every entry SHALL delete the whole tag. A
paragraph added in the edited DOCX that is laid out as an entry (a body
paragraph with direct `w:jc` `left`, a left and a hanging indent of one size
in the `tab` list, one left tab stop there, and text of a label, one TAB and
a title) SHALL be written as a new source line of the adjacent block-form
front-list with the same `tab`, or, when no such list is adjacent, as a new
`{% front-list %}` block with that `tab`. Any other added paragraph holding a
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
- **GIVEN** a lowering whose first entry loses its tab stop, or whose first entry's `w:tab` run becomes a space
- **WHEN** the document is created
- **THEN** creation SHALL fail with `CREATION_VERIFICATION_FAILED`, the read-back naming the paragraph whose layout or text differs and the round-trip layout comparison recording the mismatch

#### Scenario: [SDX-MDOC-FRONTLIST-04] a malformed front-list fails closed
- **GIVEN** a front-list line without a TAB, with two TABs, with its TAB inside bold, with no label or no title, or with a line break; a front-list holding a list or nothing; or `tab` set to `0.3`, `4` or `2160`
- **WHEN** the source is created
- **THEN** creation SHALL fail with `INVALID_FRONT_LIST` and the entry's source line, before any output, the `tab` errors naming the list and the unit and `tab="2160"` reading as `tab="1.5"`
- **AND** `pos=2160` SHALL fail with `UNSUPPORTED_CREATION_ATTRIBUTE` naming `tab`

#### Scenario: [SDX-MDOC-FRONTLIST-05] pull writes front-list edits back
- **GIVEN** a create output with a front-list, edited in Word: a title reworded, an entry deleted, an entry added by copying an entry's paragraph, an entry-shaped paragraph added after an ordinary paragraph, and in another copy an entry's TAB replaced by a space
- **WHEN** each edited DOCX is pulled against the source
- **THEN** the reworded title SHALL be rewritten in place, the deleted entry's line removed, the copied entry written as a new line of the same front-list, and the paragraph after the ordinary paragraph written as a new `{% front-list %}` with its `tab`, each pull complete and its pulled source building to entries with the same layout
- **AND** the entry left without its TAB SHALL be reported with `PULL_UNEXPRESSIBLE_TEXT` and its line left as it was

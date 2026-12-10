## ADDED Requirements

### Requirement: Footnote text formatting in created documents

The creation style profile SHALL admit `footnoteFormat`, an object of
`sizePt` (a number of points from 1 to 72 in half-point steps),
`spacingAfterPt` (a number of points from 0 to 72) and `numberSeparator`
(`"space"`, `"tab"` or `"none"`), each optional. Any other key or value, an
explicit `null` included, and a `footnoteFormat` that is not an object, SHALL
fail with `INVALID_CREATION_PROFILE` before any output, in `create` and in
`validate --create` alike. `sizePt` and `spacingAfterPt` SHALL be validated
by the profile's text-format vocabulary, under the same names and limits as
other profile keys that format a kind of text.

The format SHALL apply to every footnote of the document: the source's
`{% footnote %}` notes and, under `--notes footnotes`, the notes to draft,
which keep their `noteLeadIn` and `noteLeadInStyle`. With `sizePt` or
`spacingAfterPt`, a document with a footnote SHALL declare the paragraph
style `FootnoteText` named "footnote text", based on Normal, single-spaced
(`w:line` 240, `auto`), with the size and space after the profile asks for and
the house value (10 pt, no space after) of the one it leaves out. Each note's
first paragraph SHALL open with its number followed by a single-space run
(`"space"`, the house default), a run holding one `w:tab` (`"tab"`), or its
text at once (`"none"`). A profile without `footnoteFormat`, or whose
`footnoteFormat` is empty or sets only `numberSeparator: "space"`, SHALL build
the same bytes as before; one that sets only `numberSeparator` SHALL leave
styles.xml as without the key; and a document without footnotes SHALL build
as without the key.

The `footnoteFormat` check SHALL compare, with the profile over the house
footnote text: the `FootnoteText` style as Word resolves it for a note
paragraph (its `w:sz` and `w:szCs`, and `w:spacing`'s `after`, `line` and
`lineRule`, each from the nearest of its `basedOn` chain, else the document
defaults), each note paragraph's style, that no note paragraph or run but the
number sets its own `w:spacing`, `w:sz` or `w:szCs`, and the run after each
note's `w:footnoteRef` mark run (one `w:tab` alone, not followed by another,
for `"tab"`; a `w:t` of exactly one space for `"space"`; the note's text or a
field at once for `"none"`; a tab inside `w:t`, a break, two tabs, anything
but the mark in the mark's own run, or a missing separator SHALL NOT count).
It SHALL also compare the white space each note's first paragraph opens with
against the note's projected text, so a note whose own text opens with a
space, a no-break space or a tab SHALL pass under every separator and a tab
or space added beside the separator SHALL NOT. It SHALL be
present when the profile sets `footnoteFormat` or the notes do not read as the
house ones, absent for a document without footnotes, and its negative control
SHALL expect the text half a point larger. The read-back and text mirror
SHALL read a tab separator as a tab before the note's text; import SHALL
admit only that tab run of a note and read it as no note text, so the round
trip compares the notes' words alone. `pull` SHALL pull an unchanged build
with no change, a body edit as without the key, and SHALL report a separator
or footnote size changed in Word, a tab typed as text in place of the `w:tab`
included, as a footnote change it does not carry.

#### Scenario: [SDX-MDOC-FNFORMAT-01] footnoteFormat sets the size, the space after and a tab after the number for every footnote
- **GIVEN** a 12 pt profile with `{"footnoteFormat": {"sizePt": 11, "spacingAfterPt": 12, "numberSeparator": "tab"}}`, a source with two notes, and a source with a note and a note to draft under `--notes footnotes`
- **WHEN** each is created
- **THEN** every check of the certificate, `footnoteFormat` included, SHALL pass, `FootnoteText` SHALL be "footnote text" based on Normal with `w:sz` 22, `w:spacing` after 240, line 240, `auto`, and the body SHALL keep 12 pt
- **AND** each note SHALL open with its mark, a tab run and its text, the read-back SHALL read every note's words after a tab, the note to draft SHALL read its lead-in after the tab, and the round trip SHALL keep every note's words with no tab in the import
- **AND** `"none"` SHALL run the text on from the mark with styles.xml unchanged, and `sizePt` 10.5 alone SHALL give `w:sz` 21, no space after and the house space after the number
- **AND** a note whose own text opens with `&#32;`, `&nbsp;` or `&#9;` SHALL pass and keep that character under every separator

#### Scenario: [SDX-MDOC-FNFORMAT-02] without footnoteFormat the footnotes are unchanged, and invalid values fail closed
- **GIVEN** a profile without `footnoteFormat`, an empty `footnoteFormat`, `{"numberSeparator": "space"}`, a source without footnotes, and invalid values (a non-object, an unknown key, sizes 0, 10.25, 73, `"11"` and `null`, spacing -1, 73 and `null`, separators `"Tab"`, `" "` and `null`)
- **WHEN** each is created, and each invalid value is also linted
- **THEN** the house build SHALL carry no `footnoteFormat` check, no profile `FootnoteText` style and no `numberSeparator` in its spec, and SHALL keep the built-in 10 pt style and the single-space run
- **AND** the empty and `"space"` formats SHALL build the same bytes as the house build, as SHALL the source without footnotes under the full format
- **AND** every invalid value SHALL fail with `INVALID_CREATION_PROFILE` and the same message in `create` and in the lint

#### Scenario: [SDX-MDOC-FNFORMAT-03] verification reads the footnote text style and each separator back
- **GIVEN** a document built with the issue's format
- **WHEN** its `FootnoteText` size is removed or its complex-script size changed, its first separator becomes a space, a tab inside `w:t`, a page break, two tabs in one run or in two runs, a tab in the mark's run, or nothing, a tab is typed at the start of the note's text after the tab run, a second space run is added under `"none"` to a note that opens with a space, a note paragraph sets its own space after and a note run its own size, or a note paragraph's style becomes Normal
- **THEN** the `footnoteFormat` check SHALL report the style read through to the document's size, the separator as read, the opening white space against the projected note, the direct formatting, or the paragraph style
- **AND** read against a profile without `footnoteFormat`, the check SHALL be absent for a house build and SHALL report the style and every separator of the formatted build

#### Scenario: [SDX-MDOC-FNFORMAT-04] pull reads the formatted notes as built and reports a changed separator
- **GIVEN** a document built with the issue's format
- **WHEN** it is pulled unchanged, with a body edit, with its first tab separator replaced by a space, by a tab typed as text, or merged into the run of the note's text, and with its footnote size changed
- **THEN** the unchanged build SHALL pull with no change and the body edit SHALL pull into a source that builds the same notes
- **AND** each replaced separator SHALL be reported as `PULL_FOOTNOTES_CHANGED` and the changed size reported, neither carried

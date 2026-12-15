## ADDED Requirements

### Requirement: Emphasis formats and bold and italic tags in created documents

The creation grammar SHALL admit the inline tags `{% b %}` and `{% i %}`,
without attributes, which SHALL set their text bold and italic whatever the
style profile's `emphasisFormats` say. Like `{% u %}`, they SHALL nest with
`**`, `*`, `{% u %}`, `{% smallcaps %}`, fill-ins and `{% literal %}`, and may
sit in footnotes, `{% tc %}` entries and note-to-draft anchors. An empty
`{% b %}` SHALL fail with `INVALID_BOLD` and an empty `{% i %}` with
`INVALID_ITALIC`.

The creation style profile SHALL admit `emphasisFormats`, an object of
`strong` and `emphasis`, each an object of `bold` and `italic` (booleans)
and `underline` (`"single"` or `"none"`). Any other key or value, an explicit
`null` included, SHALL fail with `INVALID_CREATION_PROFILE` before any
output, in `create` and in `validate --create` alike. Strong (`**`) SHALL
default to `{"bold": true}` and emphasis (`*`) to `{"italic": true}`; a key a
format names SHALL replace that key of the formatting the text already has,
and a key it leaves out SHALL keep it, so that in `***text***` (emphasis
wrapping strong) strong wins a key both name. `emphasisFormats` SHALL also
admit `strongEmphasis`, with the same keys and values: where an emphasis's
only child is a strong, or a strong's only child is an emphasis, so both
cover the same text (`***text***`), the keys it names SHALL replace those of
the combined result; unset, or where the nesting is partial (`*a **b** c*`),
the combined result SHALL stand. The formats SHALL apply to the
body, headings, list items, quotes, table cells, footnotes and notes to
draft rendered as footnotes, as direct run formatting, and SHALL NOT change
the text. A key set to false or `"none"` SHALL be written as an explicit off,
so that it turns off what the paragraph's style sets. The
note-to-draft lead-in SHALL keep its `noteLeadInStyle`. A profile without
`emphasisFormats`, with an empty one or with formats equal to the defaults
SHALL build the same DOCX and certificate (but for the hash of the profile
file's bytes) as a profile without the key, and the resolved profile SHALL
carry no `emphasisFormats` unless it changes a format.

When the profile sets `emphasisFormats`, the certificate SHALL carry an
`emphasisFormats` check that maps the source onto the build's body and
footnotes and holds each non-space character in `**`, `*`, `{% b %}`,
`{% i %}` or `{% u %}` to the bold, italic and underline that markup sets,
`strongEmphasis` going over both in `***text***`, as
Word shows it through the run's direct formatting and the styles, and a
note's lead-in to its `noteLeadInStyle`. It SHALL count the paragraphs it
could not map, and among them those holding emphasis markup, and SHALL carry
a negative control.

`pull` SHALL keep the source's markup for text the source holds, and SHALL
write new bold and italic text as `**` and `*` where the profile leaves that
markup at its default and as `{% b %}` and `{% i %}` where it changes it,
and new underlined text as `{% u %}`. An edit inside `***text***` SHALL stay
in `***`. Where the profile sets `strongEmphasis`, new bold italic text SHALL
NOT be written as `***text***`.

#### Scenario: [SDX-MDOC-EMPH-01] {% b %} and {% i %} always set bold and italic
- **GIVEN** a source with `{% b %}`, `{% i %}` and both nested, in the body and in a footnote, built with no profile, with strong made underlined and not bold, and with strong and emphasis made plain
- **WHEN** each is created
- **THEN** the tagged words SHALL be bold, italic and both in every build, with the certificate passing
- **AND** the tags SHALL be accepted in a note-to-draft anchor and a `{% tc %}` entry, and an empty `{% b %}` or `{% i %}` SHALL fail with `INVALID_BOLD` or `INVALID_ITALIC`

#### Scenario: [SDX-MDOC-EMPH-02] emphasisFormats sets how strong and emphasis format their text everywhere
- **GIVEN** the issue's repro and strong, emphasis and both in a heading, a list item, a table's header and body rows and a footnote, with `{"strong": {"bold": false, "underline": "single"}}`
- **WHEN** it is created
- **THEN** strong text SHALL be underlined and not bold everywhere, `***text***` SHALL be italic and underlined, the text SHALL equal the house build's, and the `emphasisFormats` check SHALL pass with its negative control detected and no paragraph unmapped
- **AND** a format SHALL keep the default's keys it does not name, `"underline": "none"` SHALL take an enclosing `{% u %}` off and be written as `w:u w:val="none"` under an underlined heading style, while a `{% u %}` inside it still underlines, the check SHALL map a run-in heading, a note-to-draft anchor, a note's footnote and markup that opens a heading, list item, quote or table cell, the note-to-draft lead-in SHALL stay bold, a profile with `{}` or the defaults SHALL build the same bytes and certificate as the house build, and every invalid value SHALL fail with `INVALID_CREATION_PROFILE`

#### Scenario: [SDX-MDOC-EMPH-03] verification catches emphasis not formatted as the profile sets
- **GIVEN** a build under `{"strong": {"bold": false, "underline": "single"}}`
- **WHEN** a strong word is written bold, or a `{% b %}` word plain, in its DOCX
- **THEN** the `emphasisFormats` check SHALL fail and name the word, what its markup sets and what was read
- **AND** the same SHALL hold for a strong word in a footnote, a run-in heading's strong text and a note's lead-in written without the formatting they should show

#### Scenario: [SDX-MDOC-EMPH-04] pull reads the formats back as the source markup
- **GIVEN** a build under `{"strong": {"bold": false, "underline": "single"}}` of a source with `**` and `{% b %}` text
- **WHEN** it is pulled unchanged, with a word inside `**` changed, and with a paragraph added in Word holding a bold and an underlined run
- **THEN** the unchanged build SHALL pull with no change, the changed word SHALL stay in `**`, and the added paragraph SHALL be written with `{% b %}` and `{% u %}`
- **AND** under the house profile a bold run added in Word SHALL be written as `**`

#### Scenario: [SDX-MDOC-EMPH-05] strongEmphasis sets how strong emphasis formats its text
- **GIVEN** `"***Widget***" means the device. **Note:** see *see* below.` built with `{"strongEmphasis": {"bold": false, "italic": false, "underline": "single"}}`
- **WHEN** it is created and pulled
- **THEN** Widget SHALL be underlined and not bold or italic, Note SHALL stay bold and see SHALL stay italic, the `emphasisFormats` check SHALL pass and SHALL fail when Widget is written bold italic in the DOCX, and the unchanged build SHALL pull with no change
- **AND** partial nesting SHALL keep the combined bold italic, unset `strongEmphasis` or one equal to the combined result SHALL build the same bytes as the house build, an invalid value SHALL fail with `INVALID_CREATION_PROFILE`, an edit inside `***Widget***` SHALL stay in `***`, and a bold italic run added in Word SHALL NOT be written as `***`

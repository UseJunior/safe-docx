## ADDED Requirements

### Requirement: Heading formats in created documents

The creation style profile SHALL admit `headingFormats`, an object keyed by
heading level: `"1"` for a `##` heading (an Article under
`heading-numbers: legal`) and `"2"` for a `###` heading (a Section). A level
SHALL be an object with only `bold`, `italic` and `caps`, each `true` or
`false`, `underline`, one of `"none"`, `"text"`, `"label"` or `"both"`, and
`align`, one of `left`, `center`, `right` or `justify`. Any other level, key
or value, an explicit `null` included, SHALL fail with
`INVALID_CREATION_PROFILE` before any output, in `create` and in
`validate --create` alike.

An omitted flag SHALL keep the house formatting (level 1 bold, level 2 bold
italic, neither in capitals, neither underlined, both left-aligned). The
heading style of a level the profile formats (Heading1, Heading2) SHALL carry
in its own `w:rPr` the flags that are on (`w:b`, `w:i`, `w:caps`) and a
single underline when `underline` is `"text"` or `"both"`, and its alignment
as `w:jc`. The numbering label SHALL show the style's formatting, except that
when the label's underline differs from the text's, the legal heading
definition's level for that heading SHALL carry its own `w:rPr` with
`w:u w:val="none"` (`"text"`) or `w:u w:val="single"` (`"label"`), which
Word applies to the label over the paragraph style. When the profile sets no
`headingFormats`, or only empty levels, styles.xml and numbering.xml SHALL be
unchanged. Automatic numbering and cross-references to the headings SHALL
keep working. Capitals SHALL be display formatting only: the text mirror
and round trip keep the heading as written, while the PDF word check and the
PDF's required text expect its words and label in capitals, each character
in its one-character capital form; a letter without one (such as `ß`) is
expected as written, and its heading fails the PDF check closed.

The build SHALL read back, for each heading style, the effective run
formatting of text in the style (the nearest style in its `w:basedOn` chain
that declares each property, as Word resolves one chain without inverting
toggle properties, then the document defaults) and its alignment, and, for
the numbering level a paragraph in the style shows (the style chain's
`w:numPr`, honoured only when that level links back to the style), the
effective run formatting of the label (the level's own `w:rPr` over the style's), each independently. A
`headingFormats` check SHALL compare them with the profile and the source,
never the lowering: when the source numbers its headings (`heading-numbers:
legal` and a `##` or `###` heading) both levels SHALL read a label, and
otherwise neither, with a negative control that expects the first level's
text underlined the other way. It SHALL be present when the profile sets
`headingFormats`, a label reads back formatted unlike its text, or a label
is missing or present against the source.

`pull` SHALL report a change to a heading style as `PULL_STYLE_CHANGED`, and
SHALL resolve each paragraph's numbering as docx-core does (its own
`w:numPr`, else its style chain's, linked back to the style), so a change to
a style-numbered heading's label, its formatting included, or its loss is
reported as `PULL_NUMBERING_CHANGED`.

#### Scenario: [SDX-MDOC-HEADFMT-01] a Section label stays plain while only its heading text is underlined
- **GIVEN** the issue's source (`heading-numbers: legal`, `## Representations`, `### Tax Matters.`) and the profile `{"headingFormats": {"2": {"underline": "text", "bold": false, "italic": false}}}`
- **WHEN** it is created with `docx-markdoc create --style-profile`
- **THEN** the effective formatting of the label "Section 1.01", read from numbering.xml and styles.xml, SHALL be plain, and that of the text "Tax Matters." SHALL be underlined only
- **AND** the Article SHALL keep its house formatting, the `headingFormats` check SHALL pass with its negative control detected, and a cross-reference to the formatted Section SHALL read "Section 2.01" in a two-Article agreement whose cross-reference, read-back and round-trip checks pass
- **AND** `create --help` SHALL list `headingFormats` in the style profile

#### Scenario: [SDX-MDOC-HEADFMT-02] a centered Article in capitals and a label underlined on its own
- **GIVEN** a profile that centers level 1 with `caps: true`, and profiles that set level 2's `underline` to `"label"`, `"both"` and `"none"` with `align: "justify"`
- **WHEN** each is created
- **THEN** each Article SHALL be centered, its text and label bold in capitals, with the source text unchanged in the text mirror and the round trip
- **AND** the PDF word check SHALL expect a capitalised heading's words and label in capitals, as a rendered PDF shows them, and fail on them as written, and the text the PDF must contain SHALL take a capitalised first heading in capitals
- **AND** level 2's label SHALL be underlined exactly for `"label"` and `"both"` and its text exactly for `"both"`, justified
- **AND** without heading numbering the headings SHALL take the formats with no label read

#### Scenario: [SDX-MDOC-HEADFMT-03] a profile without heading formats leaves the document unchanged
- **GIVEN** a source with numbered headings created with no profile, with `{"headingFormats": {}}` and with empty levels
- **WHEN** each is created
- **THEN** the DOCX SHALL be byte-identical to the build without a profile, with no `headingFormats` check
- **AND** a level that asks only for the house formatting SHALL leave numbering.xml and document.xml unchanged

#### Scenario: [SDX-MDOC-HEADFMT-04] a malformed headingFormats profile fails before any output
- **GIVEN** `headingFormats` that is not an object, names a level other than "1" or "2", or gives a level an unknown key, a non-boolean flag, an underline outside the four values or an alignment outside the four words, `null` included
- **WHEN** the source is created or linted with `validate --create`
- **THEN** it SHALL fail with `INVALID_CREATION_PROFILE` naming the key, and `create` SHALL write no output directory

#### Scenario: [SDX-MDOC-HEADFMT-05] verification fails when a heading label or text loses its format
- **GIVEN** lowerings that drop the Section label's run properties, drop the Section style's underline, left-align the centered Article, make the Article label italic or unlink the Section level from its style
- **WHEN** each is created
- **THEN** it SHALL fail with `CREATION_VERIFICATION_FAILED` naming the heading level, the part (text, label or align) and the expected and read formatting
- **AND** a document built without the profile whose Section label is underlined in numbering.xml, whose Section level no longer links to its style, whose Heading2 style lost its `w:numPr`, or (for a numbered Article-only source) whose Heading2 style is missing, SHALL fail the `headingFormats` check, as SHALL labels read where the source numbers no heading

#### Scenario: [SDX-MDOC-HEADFMT-06] pull keeps heading formats and reports a change to them
- **GIVEN** a document created under heading formats
- **WHEN** it is pulled unedited, with a wording edit, with the underline taken off the Section style, with the Section label underlined in numbering.xml, and with the Section level linked to another style
- **THEN** the unedited and reworded pulls SHALL be complete without diagnostics and the pulled source SHALL build under the profile
- **AND** the style change SHALL be reported as `PULL_STYLE_CHANGED`, and the label change and the lost label as `PULL_NUMBERING_CHANGED`

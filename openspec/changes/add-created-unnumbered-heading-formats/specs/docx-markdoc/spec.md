## ADDED Requirements

### Requirement: Unnumbered heading formats in created documents

The creation style profile's `headingFormats` SHALL admit, beside the
numbered levels `"1"` and `"2"`, the `#` heading keys `"title"` (the first
`#` heading of the source, the document title) and `"unnumbered"` (every
later `#` heading). Each SHALL be an object of `sizePt` (points from 1 to 72
in half-point steps) and `spacingAfterPt` (points from 0 to 72), validated by
the profile's text-format vocabulary, `bold`, `italic` and `caps`, each
`true` or `false`, `underline`, `"single"` or `"none"`, and `align`, one of
`left`, `center`, `right` or `justify`. `indentLeftIn`, `indentFirstIn`,
`runIn` and `labelBreak`, the underlines `"text"`, `"label"` and `"both"`,
any other key or value, an explicit `null` included, and a `titleSizePt`
that differs from `title.sizePt`, SHALL fail with `INVALID_CREATION_PROFILE`
before any output, in `create` and in `validate --create` alike.

The Title style SHALL carry the title's effective formatting: the house title
(bold, not italic, not in capitals, not underlined, `titleSizePt`, centred,
kept with the next paragraph, the document's space after) with
`headingFormats.title` over it. With `"unnumbered"`, the document SHALL
declare the paragraph style `UnnumberedHeading` named "Unnumbered Heading",
based on Title and followed by Body Text, whose own properties are exactly
the keys `"unnumbered"` sets (a false flag written with `w:val="0"`, an
underline of `"none"` as `w:u w:val="none"`), and every `#` heading after the
first SHALL be in it; without `"unnumbered"` every `#` heading SHALL be in
Title. The first `#` heading SHALL be the title wherever it sits, with or
without `heading-numbers`. A `#` heading SHALL stay unnumbered, kept with the
next paragraph, SHALL take its `{% #id %}` bookmark, and SHALL go into the
table of contents through `{% tc %}`. "Unnumbered Heading" SHALL be a
reserved style name: a named paragraph style or a cross-reference style
named so, or with the ID `UnnumberedHeading`, SHALL fail with
`INVALID_CREATION_PROFILE`, with or without `"unnumbered"`. Any other
profile without `"title"` and `"unnumbered"`, or with both empty, SHALL build
the same bytes and the same certificate as before.

The `headingFormats` check SHALL, when the profile sets `"title"` or
`"unnumbered"`, resolve Title, and Unnumbered Heading with `"unnumbered"`,
through the `w:basedOn` chain and the document defaults (bold, italic,
capitals, underline, alignment, size and space after), compare them with the
profile, fail when Unnumbered Heading is declared without `"unnumbered"`, and
expect, paragraph by paragraph, the paragraph of the source's first `#`
heading in Title, that of each later `#` heading in Unnumbered Heading (in
Title without `"unnumbered"`), and no other paragraph (a table-of-contents
entry, a table cell, a body paragraph) in either. Its negative
controls SHALL include each such style half a point larger. The PDF word
check SHALL expect a `#` heading whose kind is in capitals in capitals.

`pull` SHALL read a paragraph in Unnumbered Heading as a `#` heading: an
unchanged build SHALL pull with no change, an edit to its text SHALL pull into
its `#` line (an edit inside a heading whose text is a `{% tc %}` tag SHALL be
reported as `PULL_PARAGRAPH_NOT_MAPPED`, as without the key), and a paragraph
added in the style SHALL pull as a new `#` heading. A heading's style changed by hand SHALL be reported as
`PULL_PARAGRAPH_FORMATTING`, direct formatting on it as
`PULL_DIRECT_FORMATTING`, and a changed Title or Unnumbered Heading style as
`PULL_STYLE_CHANGED`.

#### Scenario: [SDX-MDOC-UNNUMBERED-01] later # headings take the Unnumbered Heading style and keep Title-level behaviour
- **GIVEN** a source with `heading-numbers: legal`, a table of contents, a title, RECITALS with an id and a text cross-reference to it, AGREEMENT, an Article with a Section, and `# {% tc level=1 %}EXHIBIT A{% /tc %}`, and the profile `{"headingFormats": {"title": {"sizePt": 16, "bold": true}, "unnumbered": {"sizePt": 12, "bold": false, "underline": "single", "align": "center", "caps": true}}}`
- **WHEN** it is created
- **THEN** every check of the certificate SHALL pass, Title SHALL be 16 pt bold and centred, and the three later `#` headings SHALL be in Unnumbered Heading (based on Title, `w:b w:val="0"`, capitals, a single underline, 12 pt, centred), unnumbered, RECITALS with its bookmark and EXHIBIT A in the table of contents
- **AND** a document without `heading-numbers`, and one whose first `#` follows body text, SHALL put the first `#` in Title and the later ones in Unnumbered Heading, and a key `"unnumbered"` leaves out SHALL be the title's

#### Scenario: [SDX-MDOC-UNNUMBERED-02] a profile without the keys builds the house title unchanged
- **GIVEN** the same source with no profile, with empty `"title"` and `"unnumbered"`, with only numbered levels, and with only a `"title"` size
- **WHEN** each is created
- **THEN** the house build SHALL declare the house Title and no Unnumbered Heading, every `#` in Title, and the empty keys SHALL build the same bytes
- **AND** a `"title"` size alone SHALL leave document.xml unchanged and build the same bytes as the same `titleSizePt`

#### Scenario: [SDX-MDOC-UNNUMBERED-03] numbered-level keys, label underlines and a conflicting title size fail closed
- **GIVEN** `"title"` and `"unnumbered"` with `runIn`, `labelBreak`, `indentLeftIn`, `indentFirstIn`, the underlines `"text"`, `"label"`, `"both"` and `"double"`, out-of-range sizes and spacing, `null` values and an unknown key, an unknown `headingFormats` key, `titleSizePt` 14 with `title.sizePt` 16, and a named paragraph style or cross-reference style named "Unnumbered Heading"
- **WHEN** each is created or linted
- **THEN** each SHALL fail with `INVALID_CREATION_PROFILE`
- **AND** `titleSizePt` and `title.sizePt` of the same size SHALL be accepted, and resolving the resolved profile again SHALL give the same profile

#### Scenario: [SDX-MDOC-UNNUMBERED-04] verification reads the # heading styles and their placement from the profile
- **GIVEN** the build of SDX-MDOC-UNNUMBERED-01
- **WHEN** a style's size, bold or space after is changed, Unnumbered Heading is removed or declared without `"unnumbered"`, a `#` heading's style is swapped, or the style is moved from a caption to a table-of-contents entry or a body paragraph
- **THEN** the `headingFormats` check SHALL fail with the property, the style or the placement of each paragraph concerned, a `#` heading paragraph missing from the end of the build included
- **AND** the PDF word check SHALL expect `# Recitals` in capitals under `"unnumbered": {"caps": true}` and the title as written

#### Scenario: [SDX-MDOC-UNNUMBERED-05] pull reads an unnumbered heading as a # heading
- **GIVEN** a build with RECITALS and AGREEMENT in Unnumbered Heading
- **WHEN** it is pulled unchanged, with a heading's text edited, with a paragraph added in Unnumbered Heading, with a heading's style swapped, with direct formatting on a heading, with the style changed, and with the title deleted
- **THEN** the unchanged build SHALL pull with no change, the edit SHALL pull into its `#` line and rebuild in Unnumbered Heading, and the added paragraph SHALL pull as a new `#` heading
- **AND** the swap and the deleted title SHALL be reported as `PULL_PARAGRAPH_FORMATTING`, the direct formatting as `PULL_DIRECT_FORMATTING`, and the style change as `PULL_STYLE_CHANGED`

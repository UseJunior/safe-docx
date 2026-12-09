## ADDED Requirements

### Requirement: Heading labels on a line of their own in created documents

The creation style profile's `headingFormats` SHALL admit, for each level,
`labelBreak`, either `"none"` or `"line"`. Any other value, an explicit
`null` included, and a level that sets both `runIn: true` and
`labelBreak: "line"`, SHALL fail with `INVALID_CREATION_PROFILE` before any
output, in `create` and in `validate --create` alike. `"none"` SHALL leave
styles.xml and numbering.xml as they would be without the key.

Under `heading-numbers: legal`, a level with `labelBreak: "line"` SHALL have
`w:suff w:val="nothing"` on its legal heading level, and each heading
paragraph of the level SHALL start with a line break (`w:br`) inside its
bookmark, followed by the heading text, so the label stands on a line of its
own and the heading text starts on the next line of the same paragraph. The
paragraph SHALL keep its heading style, its live number, its `{% #id %}`
bookmark and its TC entry. The TC entry, and every table-of-contents entry
built from it (with page numbers or without), SHALL read the label, a space
and the heading as written, with no line break. Every number cross-reference
to the heading SHALL read as without the key. Without heading numbers the key
SHALL have no effect.

A `{% xref show="text" /%}` that names a heading of such a level SHALL fail
with `XREF_TEXT_TARGET_UNSUPPORTED` before any output.

The `headingFormats` check SHALL expect the level's `w:suff` to be `nothing`
and every heading paragraph in its style to start with a line break (a `w:br`
with no `w:type` or `textWrapping`, as the paragraph's first run content; a
page or column break, a newline inside `w:t`, or a break other run content
such as `w:cr` precedes, SHALL NOT count),
and SHALL expect no heading paragraph of a level without the key to start with
any break. The
PDF word check SHALL expect the label's words and the heading's words as
without the key, and a PDF showing the label run into the heading text SHALL
fail it.

`pull` SHALL read a line break directly after a label without a suffix as part
of the label: an unchanged build SHALL pull with no change, an edit to the
heading text SHALL pull as it does without the key, a break removed in Word
SHALL be reported as `PULL_PARAGRAPH_FORMATTING` and not carried, and a page
or column break, or a newline inside `w:t`, in its place SHALL NOT be read as
the label's and SHALL be reported, as SHALL a bookmark moved from before the
break to after it.

#### Scenario: [SDX-MDOC-LABELBREAK-01] an Article label stands on its own line over its heading text in one live paragraph
- **GIVEN** a source with `heading-numbers: legal`, a table of contents, two Articles with Sections and number cross-references to an Article and a Section, and the profile `{"headingFormats": {"1": {"align": "center", "caps": true, "bold": false, "labelBreak": "line"}}}`
- **WHEN** it is created
- **THEN** the Article level SHALL have `w:suff w:val="nothing"`, each Article paragraph SHALL read its bookmark start, a line break, its text and its bookmark end, and every check of the certificate SHALL pass
- **AND** the table of contents SHALL read "ARTICLE II Miscellaneous" with no break, with page numbers or without, and the cross-references SHALL read "ARTICLE II", "Section 2.01" and "I"

#### Scenario: [SDX-MDOC-LABELBREAK-02] invalid values, run-in levels and text cross-references fail closed; unnumbered headings are unchanged
- **GIVEN** `labelBreak` values `"yes"`, `true`, `null`, `"tab"` and `"Line"`, a level with `runIn: true` and `labelBreak: "line"`, and a text cross-reference to a heading of a label-break level
- **WHEN** each is created or linted
- **THEN** the profiles SHALL fail with `INVALID_CREATION_PROFILE` and the cross-reference with `XREF_TEXT_TARGET_UNSUPPORTED`
- **AND** `labelBreak: "none"` SHALL build the house numbering, and a source without heading numbers SHALL build no break and keep its text cross-reference to the heading

#### Scenario: [SDX-MDOC-LABELBREAK-03] verification expects the label words, the heading words and the break from the profile
- **GIVEN** a label-break Article in capitals
- **WHEN** the PDF word check and the `headingFormats` check are computed
- **THEN** a PDF showing "ARTICLE I" over "MISCELLANEOUS" SHALL pass and one showing "ARTICLE IMISCELLANEOUS" SHALL fail
- **AND** the `headingFormats` check SHALL fail when the level's suffix is a space, when an Article paragraph lacks the break or has a page or column break in its place, and when a level without the key has it

#### Scenario: [SDX-MDOC-LABELBREAK-04] pull reads the break as part of the label
- **GIVEN** a build with a label-break Article
- **WHEN** it is pulled unchanged, with its heading text edited, with its break removed, and with its break turned into a page or column break
- **THEN** the unchanged build SHALL pull with no change, the edit SHALL pull into the source as a changed `##` heading whose build has the break again
- **AND** the removed break SHALL be reported as `PULL_PARAGRAPH_FORMATTING`, a page or column break or a newline inside `w:t` in its place SHALL be reported, not carried, and a bookmark moved across the break SHALL be reported as `PULL_BOOKMARKS_CHANGED`

## ADDED Requirements

### Requirement: Run-in headings and heading indents in created documents

The creation style profile's `headingFormats` SHALL admit, for each level,
`indentLeftIn` and `indentFirstIn`, each one of the inch values
`{% paragraph-layout %}` admits for `indent-left` and `indent-first`, and
`runIn`, `true` or `false`. Any other value, an explicit `null` included,
SHALL fail with `INVALID_CREATION_PROFILE` before any output, in `create`
and in `validate --create` alike.

A level with an indent SHALL have it in its heading style's `w:ind`
(`w:left` and `w:firstLine`, a side the profile leaves out being 0), and,
under `heading-numbers: legal`, the same values in its legal heading level's
own `w:ind`. A level without an indent or `runIn` SHALL leave styles.xml and
numbering.xml as they were.

Under `runIn: true`, each heading of the level whose next block of the body
(a footnote body skipped) is a plain paragraph SHALL be built as one
paragraph in the heading's style holding, in order, the heading text, a
period unless the heading's written text ends in `.`, `:`, `;`, `?` or `!`
(a heading ending in a cross-reference takes the period), a space, and
every run of that paragraph; no word of either SHALL be lost or reordered.
The paragraph SHALL keep the heading's numbering through its style (its
label live), its `{% #id %}` bookmark and its table-of-contents entry, and
every number cross-reference to the heading SHALL keep resolving. The runs
after the heading text SHALL switch off each of bold, italic, capitals and
underline that the heading style turns on and the run does not set itself
(except an underline the profile's underlined `crossReference` character
style gives), and the paragraph SHALL carry `w:keepNext w:val="0"`. The
level's label SHALL be followed by a tab (`w:suff`), and the level SHALL take
the body's alignment unless it sets `align`.

A heading of a run-in level whose next block is not a plain paragraph (a
list, a table, a quotation, another heading, a block tag, or nothing), that
a `{% xref show="text" /%}` names, or whose paragraph holds a
`{% xref show="text" /%}` while the level's heading style turns on bold,
italic, capitals or underline, SHALL stand alone as without
`runIn`, and the build SHALL report a `RUN_IN_HEADING_STANDS_ALONE` warning
with its line on stderr (`validate --create`: in `warnings`); warnings SHALL
NOT change any output.

Verification SHALL expect the joined paragraph from the source and the
profile, never the lowering: the read-back, the round trip and the
paragraph-layout comparison (its `keepNext=off`), and the PDF word check and
required PDF text, where a run-in heading in capitals shows its label and
heading in capitals and its body text as written. The `headingFormats` check
SHALL compare each heading style's nearest `w:ind`, and the label level's own
`w:ind` and `w:suff`, with the profile.

#### Scenario: [SDX-MDOC-RUNINHEAD-01] a run-in Section reads label, tab, underlined heading, period and body in one live paragraph
- **GIVEN** a source with `heading-numbers: legal`, an Article, `### Access {% #sec-access %}` and `### Confidentiality {% #sec-conf %}` each followed by a paragraph cross-referring to the other, and the profile `{"headingFormats": {"2": {"underline": "text", "bold": false, "italic": false, "indentFirstIn": 1, "runIn": true}}}`
- **WHEN** it is created
- **THEN** each Section SHALL be one Heading2 paragraph reading "Access. From the date…" with its bookmark, the label level SHALL have a tab suffix and `w:ind w:firstLine="1440"` like the style, and the body runs SHALL switch the underline off
- **AND** both cross-references SHALL read "Section 1.01" and "Section 1.02", and every check of the certificate SHALL pass

#### Scenario: [SDX-MDOC-RUNINHEAD-02] heading indents without run-in, and invalid values fail closed
- **GIVEN** the profile `{"headingFormats": {"2": {"indentFirstIn": 1}}}` and a numbered Section followed by a paragraph
- **WHEN** it is created
- **THEN** the Section SHALL stand alone with the indent on its style and its label level, a space after the label, and no warning
- **AND** `indentFirstIn: 0.3`, `indentLeftIn: null` and `runIn: "yes"` SHALL each fail with `INVALID_CREATION_PROFILE`

#### Scenario: [SDX-MDOC-RUNINHEAD-03] a heading that cannot run in stands alone with a warning
- **GIVEN** run-in Sections followed by a list, by another heading, by nothing, one named by a text cross-reference, one whose paragraph holds a text cross-reference under a capitalised level, and one followed by a footnote body and then a paragraph
- **WHEN** the source is created and linted
- **THEN** each of the first five SHALL stand alone and give `RUN_IN_HEADING_STANDS_ALONE` with its line, the one over the footnote body SHALL run in, and the certificate SHALL pass
- **AND** a heading ending in a cross-reference SHALL take the period, in the build and in the oracle alike

#### Scenario: [SDX-MDOC-RUNINHEAD-04] verification expects the joined text, capitals only on the heading, and the label layout
- **GIVEN** a run-in level in capitals whose body text is not
- **WHEN** the PDF word check and the required PDF text are computed
- **THEN** they SHALL expect the label and heading in capitals and the body as written, and a PDF showing the body in capitals SHALL fail the word check
- **AND** the `headingFormats` check SHALL fail when the label level's suffix or indent differs from the profile's

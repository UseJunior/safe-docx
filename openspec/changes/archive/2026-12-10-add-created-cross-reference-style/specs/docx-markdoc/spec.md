## ADDED Requirements

### Requirement: Cross-reference character style in created documents

The creation style profile SHALL admit `crossReference`, an object with only
`styleName` and `underline`. `styleName` SHALL default to "Cross Reference"
and follow the name rules of `paragraphStyles` (its style ID the name without
its spaces); a name or ID that is reserved, or that equals a profile
paragraph style's name or ID apart from case and spaces, SHALL fail with
`INVALID_CREATION_PROFILE`. `underline` SHALL be `"single"` (the default) or
`"none"`; any other key or value, an explicit `null` included, SHALL fail
with `INVALID_CREATION_PROFILE`.

When the profile defines `crossReference`, styles.xml SHALL hold a character
style with that ID and name, no `w:basedOn`, and in its own `w:rPr` exactly
`w:u w:val="single"` for `"single"`, or no `w:rPr` for `"none"`. When the
profile does not define it, no such style SHALL be written and no run SHALL
carry it, so a document built without it is unchanged.

Every number `{% xref %}` (`number` full, paragraph or relative), in the
body and in footnotes, SHALL carry the style as `w:rStyle` on every run of its
REF field (begin, instruction, separator, result and end), and on the
"Section " a `format="section"` reference, or the label and space a bare
reference's `label` (see "Labels on bare cross-reference numbers in created
documents"), writes before the field. The REF
instruction SHALL be unchanged (no `\* MERGEFORMAT` switch). A text
reference (`show="text"`) SHALL carry no style, since Word rewrites its result
with the target's runs when fields update. `{% xref %}` SHALL admit
`style="none"`, which keeps the style off that reference; any other value,
and a `style` on a text reference, SHALL fail with `INVALID_CROSS_REFERENCE`
before any output, in `create` and in `validate --create` alike.

The build SHALL read back, for every REF field of the body and the notes, the
character style of all its runs and of the eight characters before it (and
the run of same-styled characters just before it, for a label), and
SHALL count the characters of body and note text carrying the profile's
style. A `crossReferenceStyles` check SHALL compare them with the source and
the profile, never the lowering: each styled reference's field (and its
"Section " or label) in the style, every other REF field in none, the styled
characters exactly those of the styled references, no body or note run
outside a REF field that shows no text (such as a footnote reference mark or
a run of another field) in the style, each REF field's style read from its
runs even when its result is empty, and the style applied in no header, footer or endnote; with negative controls that expect a styled
reference unstyled and an unstyled one styled. The named-style check SHALL
compare the character style's run properties property by property. The check
SHALL be present when the profile defines `crossReference` or a REF field
carries a character style.

Importing a created document SHALL restore each `{% xref %}` tag without a
`style` attribute. `pull` SHALL keep a source tag's `style="none"` when it
rewrites the wording around it, and SHALL report a change to the
cross-reference style's type, name or underline as `PULL_STYLE_CHANGED`.

#### Scenario: [SDX-MDOC-XREFSTYLE-01] number cross-references in the body and footnotes carry the Cross Reference style
- **GIVEN** a style profile with `"crossReference": {}` and a source with `heading-numbers: legal`, a number `{% xref %}` in the body, one in a footnote, a `format="section"` reference to a list item, a relative reference and a text reference
- **WHEN** the source is created
- **THEN** styles.xml SHALL hold a character style `CrossReference` named "Cross Reference" whose `w:rPr` is exactly `w:u w:val="single"`
- **AND** every run of each number reference's REF field, in the body and in the footnote, and the "Section " before the `format="section"` reference SHALL carry `w:rStyle w:val="CrossReference"`, with REF instructions unchanged, and the text reference's runs SHALL carry no `w:rStyle`
- **AND** the read-back, cross-reference, named-style and `crossReferenceStyles` checks SHALL pass with their negative controls detected
- **AND** `create --help` SHALL list `style` on `xref` and `crossReference` in the style profile

#### Scenario: [SDX-MDOC-XREFSTYLE-02] underline none, a per-tag override and a profile without the style
- **GIVEN** the same source under `"crossReference": {"styleName": "Section Reference", "underline": "none"}`, a source with `{% xref to="..." style="none" /%}` under `"crossReference": {}`, and the source under no profile
- **WHEN** each is created
- **THEN** the `SectionReference` style SHALL have no `w:rPr` and the references SHALL carry it
- **AND** the `style="none"` reference's runs SHALL carry no `w:rStyle` while the others carry the style
- **AND** without the profile no run SHALL carry a character style but the footnote reference mark's, styles.xml SHALL hold no cross-reference style, and the certificate SHALL have no `crossReferenceStyles` check

#### Scenario: [SDX-MDOC-XREFSTYLE-03] a malformed crossReference profile or style attribute fails before any output
- **GIVEN** profiles whose `crossReference` is not an object, has an unknown key, an `underline` other than single or none, a reserved or malformed `styleName`, or a `styleName` equal to a profile paragraph style's apart from case and spaces; and sources with `style="underline"` and with `style="none"` on a text reference
- **WHEN** each is created, and the sources are validated with `validate --create`
- **THEN** each profile SHALL fail with `INVALID_CREATION_PROFILE` and each source with `INVALID_CROSS_REFERENCE`, with no output written

#### Scenario: [SDX-MDOC-XREFSTYLE-04] verification fails when the cross-reference style is lost, leaks or changes
- **GIVEN** a lowering that drops the style from a reference, one that styles the `style="none"` reference, one that styles plain text, one that styles a header run, a DOCX whose field begin run lost its `w:rStyle`, a DOCX whose footnote reference mark, an empty run or a PAGE field's run takes the style, and a lowering that underlines the style twice
- **WHEN** each is created or read back
- **THEN** the build SHALL fail with `CREATION_VERIFICATION_FAILED`: the style changes in the `crossReferenceStyles` check (the partly styled field read as `mixed`), the double underline in the named-style check, each naming what it expected

#### Scenario: [SDX-MDOC-XREFSTYLE-05] import and pull keep the cross-references and their style
- **GIVEN** a created document with styled references and one `style="none"` reference
- **WHEN** it is imported, and pulled unedited, with a word changed in the paragraph holding the `style="none"` reference, and with the Cross Reference style's underline removed or its name changed
- **THEN** the import SHALL restore every `{% xref %}` tag without a `style` attribute
- **AND** the unedited and reworded pulls SHALL be complete, the reworded source keeping `style="none"` and building under the same profile with every check passing
- **AND** the style changes SHALL be reported as `PULL_STYLE_CHANGED`

#### Scenario: [SDX-MDOC-XREFSTYLE-06] the style survives a field update
- **GIVEN** a created document with styled references in the body and a footnote, whose cached results are replaced with a wrong value
- **WHEN** LibreOffice, where it can run, refreshes every field and saves the document as DOCX
- **THEN** each number reference's result SHALL be recomputed and its runs SHALL still carry the `CrossReference` style, which SHALL still underline single

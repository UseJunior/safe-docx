## ADDED Requirements

### Requirement: Named paragraph styles in created documents

The creation style profile SHALL admit `paragraphStyles`, an object of named
paragraph styles. Each style SHALL take only `basedOn` (`"Body Text"`, the
default, or `"Normal"`), `align` (`left`, `center`, `right` or `justify`),
`indentLeftIn`, `indentFirstIn` and `indentHangingIn` (each from the closed
list `{% paragraph-layout %}` takes for `indent-left`, `indent-first` and
`indent-hanging`), `spacingBeforePt` and `spacingAfterPt` (0 to 72 points),
and `keepWithNext` and `keepLines` (booleans). A style SHALL not combine a
first-line and a hanging indent, and its hanging indent SHALL not exceed its
left indent. A style name SHALL be letters and digits starting with a letter,
with single spaces between words, at most 40 characters; its style ID SHALL
be the name without its spaces. A name or ID that is a style `create`
declares itself, `Normal`, a footnote style, or Word's `heading 1`-`9` or
`toc 1`-`9`, or that equals another profile style's name or ID apart from
case, SHALL fail with `INVALID_CREATION_PROFILE`, as SHALL any other key or
value.

Every named style SHALL be written to styles.xml as a paragraph style,
whether or not the source uses it, with its name, its `w:basedOn`, no
`w:next`, and in its own `w:pPr` exactly its alignment as `w:jc`, its indents
as `w:ind` in twips, its spacing as `w:spacing` in twips and its keep flags
as `w:keepNext` and `w:keepLines`.

`{% paragraph-layout %}` SHALL admit `style`, naming one of the profile's
named paragraph styles exactly as the profile spells it. Each paragraph of
the tag SHALL then carry `w:pStyle` with that style's ID in place of Body
Text, and SHALL carry a direct `w:jc`, `w:ind`, `w:keepNext` or `w:keepLines`
only for an attribute the tag itself gives, which overrides the style, or
for a `w:keepNext` that `create` sets by its own rule (before a legend or a
first signer), as on any body paragraph. The space `create` puts above the
first paragraph after a table SHALL not be written on a paragraph whose style
sets `spacingBeforePt`, so the style's space before stands there too. The
indent rules SHALL apply to the paragraph's indents as a whole, each of the
tag's own over the style's: a first-line and a hanging indent SHALL not
combine, and a hanging indent SHALL not exceed the left indent, else the tag
SHALL fail with `INVALID_PARAGRAPH_LAYOUT`. A `style` the profile does not
define SHALL fail with `UNKNOWN_PARAGRAPH_STYLE` before any output, in
`create` and in `validate --create` alike.

The read-back and the round trip SHALL compare a styled paragraph's
`w:pStyle` as part of its layout, the round trip reading the style name
straight from the source; a keep flag written switched off, which cancels
the style's, SHALL read as such, not as absent. The build SHALL read back from styles.xml every
named style, the styles it inherits from (Normal always, and Body Text
when a named style is based on it, each of which SHALL carry only what
`create` gives it), the document defaults (the profile's
font, size and spacing) and every style `create` does not declare for
itself, and compare them with the profile, failing on a missing,
changed or extra style, with a negative control that must be detected.
The styles `create` declares for itself SHALL be read from the source,
not the lowering: the header style only when the source declares a
header, the table of contents styles only with a `{% toc /%}`, and the
footnote styles only with a footnote. The document defaults SHALL be
compared apart from the style IDs, so no style ID can stand in for them,
and a style ID defined twice, a house style's included, SHALL fail the
named-style check, so a second definition cannot replace the first unseen.
A named profile style applied (`w:pStyle`) in a header, footer or note
part SHALL fail the named-style check, since the source applies one only
to body paragraphs.
`pull` SHALL report `PULL_STYLE_CHANGED` when a reader changes a named
style's type, name, next style, linked style, default flag, hidden,
semi-hidden or locked flag, any other style-level setting but Word's
style-list metadata (priority, gallery membership, unhide-when-used,
revision IDs) or alignment, as for its other properties. Alignment is compared as `create` would
rebuild it: an explicit alignment equal to the inherited one is no change,
but a style's own `distribute` is not `both`, for any compared style,
Body Text included. The
named-style check SHALL read each style's default flag, next style,
linked style, hidden, semi-hidden and locked flags and any other
style-level child but Word's style-list metadata too. `pull` SHALL write an added paragraph in a
named profile style as `{% paragraph-layout style="<name>" %}`, with its
direct layout as further attributes; a paragraph pull matches to its source
by its words SHALL keep its source tag. A paragraph added between two
paragraphs of one block tag stays `PULL_UNMAPPED_INSERTION`, as for every
block tag. A second style definition with the ID of one the build
defines SHALL be reported as `PULL_STYLE_CHANGED`.

#### Scenario: [SDX-MDOC-PARASTYLE-01] a named style is declared in styles.xml and applied by pStyle
- **GIVEN** a style profile with `"paragraphStyles": {"Definition": {"basedOn": "Normal", "indentLeftIn": 0.5, "indentHangingIn": 0.5}, "Recital Text": {"align": "left"}}` and a source with two definitions in `{% paragraph-layout style="Definition" %}` and a plain paragraph
- **WHEN** the source is created
- **THEN** styles.xml SHALL hold a paragraph style `Definition` named "Definition", based on `Normal`, whose `w:pPr` has `w:ind` `w:left="720"` `w:hanging="720"`, and a style `RecitalText` named "Recital Text" based on `BodyText` though the source never uses it
- **AND** each definition SHALL carry `w:pStyle w:val="Definition"` and no direct `w:ind`, and the plain paragraph SHALL stay in Body Text
- **AND** the read-back, round-trip and named-style checks SHALL pass with their negative controls detected, the source oracle listing `pStyle=Definition` in each definition's layout token
- **AND** `create --help` SHALL list `style` on `paragraph-layout`

#### Scenario: [SDX-MDOC-PARASTYLE-02] direct attributes override a named style and the style vocabulary is complete
- **GIVEN** a profile style using every key (`align`, `indentLeftIn`, `indentFirstIn`, `spacingBeforePt`, `spacingAfterPt`, `keepWithNext`, `keepLines`) and a tag `{% paragraph-layout style="Definition" indent-left=1 keep-with-next=true %}`
- **WHEN** the source is created
- **THEN** the style's `w:pPr` SHALL hold exactly those properties in twips, and the overriding paragraph SHALL carry `w:pStyle` with a direct `w:ind w:left="1440"` and `w:keepNext`
- **AND** a section that ends on a paragraph in a style that inherits Body Text's justification SHALL put its section break in its own paragraph, as for a justified body paragraph
- **AND** after a table, a paragraph in a style with `spacingBeforePt` SHALL carry no direct spacing, while one in a style without it SHALL take the house space above it

#### Scenario: [SDX-MDOC-PARASTYLE-03] an unknown style name or an indent conflict with the style fails before any output
- **GIVEN** a `style` the profile does not define, a style written in another case, a profile with no `paragraphStyles`, a tag whose `indent-first` meets its style's hanging indent, and a tag whose `indent-left` is smaller than its style's hanging indent
- **WHEN** each is created, and validated with `validate --create`
- **THEN** each unknown name SHALL fail with `UNKNOWN_PARAGRAPH_STYLE`, naming the styles the profile defines (and the one meant when only case differs), and each indent conflict with `INVALID_PARAGRAPH_LAYOUT`
- **AND** `create` SHALL write no output for any of them

#### Scenario: [SDX-MDOC-PARASTYLE-04] a malformed paragraphStyles profile fails closed
- **GIVEN** profiles whose `paragraphStyles` is not an object, names a reserved or malformed style, repeats a name apart from case or spaces, has an unknown key, an indent outside its list, a hanging indent larger than the left indent, a first-line with a hanging indent, an unknown `basedOn`, spacing outside 0 to 72 points or a non-boolean flag
- **WHEN** a source is created with each
- **THEN** each SHALL fail with `INVALID_CREATION_PROFILE`

#### Scenario: [SDX-MDOC-PARASTYLE-05] verification fails when a named style is lost or changed
- **GIVEN** a lowering that writes a styled paragraph in Body Text, one that drops the hanging indent from the style's definition, one that adds an indent to Body Text, which a named style is based on, one that enlarges the default font size, one that switches a style's keep-with-next off on its paragraph, one that declares a style the profile does not define, and one that declares the header style, a table of contents style, a footnote style, or a style with the ID `__proto__` or `(document defaults)` in a source with no header, no `{% toc /%}` and no footnote
- **WHEN** each is created
- **THEN** the build SHALL fail with `CREATION_VERIFICATION_FAILED`: the styled paragraph in Body Text in the read-back and round-trip layout comparisons, the switched-off keep in the round-trip layout comparison, the others in the named-style check, each naming what it expected
- **AND** the same profile with a header, a `{% toc /%}` and a footnote in the source SHALL pass the named-style check, and a lowering that applies `Definition` to that header's paragraph SHALL fail it

#### Scenario: [SDX-MDOC-PARASTYLE-06] pull keeps a named style
- **GIVEN** a created document with definitions in `{% paragraph-layout style="Definition" %}`, edited in Word by changing a word of one definition, retyping another, and adding a paragraph in the Definition style
- **WHEN** the edits are pulled with the build's profile
- **THEN** the pulled source SHALL keep the tag around the edited definition, write the retyped and the added paragraph as `{% paragraph-layout style="Definition" %}`, and the pull SHALL be complete
- **AND** the pulled source SHALL build under the same profile with every check passing
- **AND** a change to the Definition style's type, name, next style, linked style or default flag, and Body Text's justification changed to `distribute`, SHALL be reported as `PULL_STYLE_CHANGED`, while Word's style metadata (`w:customStyle`, `w:uiPriority`, `w:rsid`), a next style naming the style itself, an explicit alignment equal to the inherited one (left from Normal, justified from Body Text) and a style whose ID is `(document defaults)` SHALL not, the document defaults being compared apart from the style IDs
- **AND** a paragraph added after a table in a profile style with its own spacing before, carrying Word's direct post-table spacing, SHALL be reported as `PULL_PARAGRAPH_FORMATTING`, since a rebuild leaves that spacing to the style

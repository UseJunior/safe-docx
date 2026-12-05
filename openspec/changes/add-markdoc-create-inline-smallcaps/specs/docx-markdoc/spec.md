## ADDED Requirements

### Requirement: Inline small caps in created documents

The creation grammar SHALL admit an inline `{% smallcaps %}…{% /smallcaps %}`
tag that sets exactly its content in small capitals (`w:smallCaps`). The
generic markdocx engine SHALL render the same tag itself, passing `smallCaps`
to the theme in the inline style, and its default preset SHALL set small caps
on the runs it builds. `pull` SHALL keep the tag around edited text and SHALL
write small-caps runs of an added paragraph back as the tag.

#### Scenario: [SDX-MDOC-SMALLCAPS-01] an article title in small caps sets only the tagged text in small capitals
- **GIVEN** a paragraph holding only `{% smallcaps %}Certain Definitions{% /smallcaps %}`, and a paragraph `ARTICLE I` then a tab then `{% smallcaps %}Certain Definitions{% /smallcaps %}.` followed by body text, and a plain paragraph
- **WHEN** each source is created
- **THEN** the runs holding "Certain Definitions" SHALL carry `w:smallCaps` and read back with the same text
- **AND** every other run, including the label, the tab, the following period and the plain paragraph, SHALL carry no `w:smallCaps`
- **AND** the build SHALL pass its verification checks

#### Scenario: [SDX-MDOC-SMALLCAPS-02] small caps nests with bold, italic and underline and passes the round trip
- **GIVEN** `{% smallcaps %}` around bold and italic text, inside bold text, inside and around `{% u %}` with bold and italic together, inside another `{% smallcaps %}`, around and inside a `{% fill %}`, inside `{% literal %}`, in a heading, a list item, a table cell, a legend and a signer name, a bracket fill-in that crosses the tag boundary under `fill-ins: brackets`, and a paragraph whose only content is `{% smallcaps %}`
- **WHEN** the source is created
- **THEN** each small-caps run SHALL also keep its bold, italic, underline and highlight formatting, with `w:smallCaps` in schema order among the run properties, and adjacent runs with the same formatting SHALL merge
- **AND** a bracket fill-in SHALL stay highlighted across the boundary while only the tagged text is small caps, and legend text SHALL be small caps but never highlighted
- **AND** the paragraph whose only content is `{% smallcaps %}` SHALL be a body paragraph with that text
- **AND** the round-trip comparison SHALL pass with the small-caps text read as plain text

#### Scenario: [SDX-MDOC-SMALLCAPS-03] malformed small caps fails closed
- **GIVEN** sources with an empty `{% smallcaps %}`, a self-closing `{% smallcaps /%}`, a `{% smallcaps %}` with an attribute, a `{% smallcaps %}` on its own lines as a block, a `{% xref show="text" /%}` inside `{% smallcaps %}`, and a `{% smallcaps %}` with an attribute and a self-closing one inside a `{% tc %}` entry
- **WHEN** each is created
- **THEN** creation SHALL fail before writing any output with `INVALID_SMALL_CAPS`, `INVALID_SMALL_CAPS`, `UNSUPPORTED_CREATION_ATTRIBUTE`, `UNSUPPORTED_CREATION_TAG`, `INVALID_CROSS_REFERENCE`, `UNSUPPORTED_CREATION_ATTRIBUTE` and `INVALID_SMALL_CAPS` respectively
- **AND** a `{% smallcaps %}` holding only spaces SHALL build a small-caps run of those spaces
- **AND** a valid `{% smallcaps %}` inside a `{% tc %}` entry, and a body `{% xref show="text" /%}` whose target holds `{% smallcaps %}`, SHALL build with the small-caps runs
- **AND** a `{% smallcaps %}` in a footnote, and a `{% xref show="text" /%}` in a footnote whose target holds `{% smallcaps %}`, SHALL build (change `admit-annotation-smallcaps`)

#### Scenario: [SDX-MDOC-SMALLCAPS-04] the generic engine passes small caps to the theme and the default preset sets it
- **GIVEN** a paragraph with `{% smallcaps %}` around bold text, a soft break and a code span, and a `{% field %}` inside `{% smallcaps %}` inside `{% u %}`
- **WHEN** it is rendered with `renderMarkdocxToDocumentSpec` and the default preset
- **THEN** the runs inside the tag SHALL carry `smallCaps` with their bold and underline formatting, and runs outside it SHALL carry no `smallCaps` key
- **AND** a custom theme SHALL receive `smallCaps` in the inline style passed to its `renderText` for text inside the tag, and none outside it

#### Scenario: [SDX-MDOC-SMALLCAPS-05] pull keeps small caps on edited text and writes it back for an added paragraph
- **GIVEN** a created document with a small-caps article title, edited in Word once by rewording the title and once by adding a paragraph whose runs are plain, small caps, and small caps with bold and single underline
- **WHEN** `pull` runs on each edit
- **THEN** it SHALL report no diagnostics and a complete result
- **AND** the reworded title SHALL stay inside `{% smallcaps %}`, and the added paragraph SHALL be written as `Plain, {% smallcaps %}small{% /smallcaps %} and {% u %}{% smallcaps %}**stressed**{% /smallcaps %}{% /u %} words.`
- **AND** the pulled source SHALL build again with `w:smallCaps` on exactly those runs

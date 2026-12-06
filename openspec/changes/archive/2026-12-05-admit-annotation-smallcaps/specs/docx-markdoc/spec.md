## ADDED Requirements

### Requirement: Small caps in annotation bodies

Annotation import SHALL admit `w:smallCaps` in comment and footnote body
runs and SHALL read each run's effective small caps from the source run,
keeping it on the canonical annotation run as on (`smallcaps=true` on
`{% annotation-run %}`) or, when it is off but the run turns it off directly
or its own character style chain would turn it on outside its paragraph, as
off (`smallcaps=false`). Comment and footnote projection SHALL write it back as
`w:smallCaps`, with `w:val="0"` for off. Text that looks like a formatting
tag SHALL import as text. Creation SHALL build a footnote holding
`{% smallcaps %}` and a footnote `{% xref show="text" /%}` whose target
holds small caps.

#### Scenario: [SDX-MDOC-NOTESMALLCAPS-01] a footnote holding small caps builds with w:smallCaps on exactly the tagged text
- **GIVEN** the source `Text{% fnref id="n" /%}.` with `{% footnote id="n" %}Plain {% smallcaps %}Note{% /smallcaps %}.{% /footnote %}`, and a footnote holding a text reference to a small-caps heading and small caps nested in bold and `{% u %}`
- **WHEN** each source is created
- **THEN** creation SHALL pass its verification checks
- **AND** the footnote runs in `word/footnotes.xml` holding the tagged text SHALL carry `w:smallCaps` with the same text, and every other run, body runs included, SHALL carry none
- **AND** a no-edit `pull` of the built document SHALL report no changes and no diagnostics

#### Scenario: [SDX-MDOC-NOTESMALLCAPS-02] annotation import keeps small caps and compile writes them back
- **GIVEN** a created footnote holding small caps, and a comment whose body holds small caps alone and with bold
- **WHEN** each is imported, its Markdoc parsed, and compiled with the annotation presented as a comment and as a footnote
- **THEN** the imported run holding the small-caps text SHALL carry `smallcaps=true` and no other run SHALL
- **AND** each projection SHALL write `w:smallCaps` on exactly the small-caps runs, and re-importing it SHALL keep small caps on the same runs

#### Scenario: [SDX-MDOC-NOTESMALLCAPS-03] inherited and explicitly-off small caps round-trip and literal tag text stays text
- **GIVEN** a footnote with a run whose character style turns small caps on and a run with the same style that turns small caps off directly, a footnote whose paragraph style and run character style both set small caps (which cancel as a toggle), and a comment whose text is `See <smallcaps>Note</smallcaps> end.`
- **WHEN** the first footnote is imported, projected as a comment, re-imported, projected as a footnote and re-imported, the second footnote is imported, projected as a comment and re-imported, and the comment is imported
- **THEN** each import of the first footnote SHALL keep the style identifier and carry small caps on for the first run and off for the second, and each projection SHALL write `w:smallCaps w:val="0"` on the second run
- **AND** the second footnote's run SHALL import as off and its comment projection SHALL write `w:smallCaps w:val="0"` beside the character style
- **AND** the footnote's `tagged_text` SHALL carry no `<smallcaps>` tag
- **AND** the comment SHALL import as that text in one run without small caps

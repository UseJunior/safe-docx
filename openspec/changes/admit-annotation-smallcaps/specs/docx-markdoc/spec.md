## ADDED Requirements

### Requirement: Small caps in annotation bodies

Annotation import SHALL admit `w:smallCaps` in comment and footnote body
runs, keep the run's effective small caps on the canonical annotation run
(`smallcaps=true` on `{% annotation-run %}`), and write it back as
`w:smallCaps` when projecting the body as a comment or a footnote. Comment
and footnote `tagged_text` SHALL carry small caps as `<smallcaps>`; the
body document view SHALL NOT emit that tag. Creation SHALL build a footnote
holding `{% smallcaps %}` and a footnote `{% xref show="text" /%}` whose
target holds small caps.

#### Scenario: [SDX-MDOC-NOTESMALLCAPS-01] a footnote holding small caps builds with w:smallCaps on exactly the tagged text
- **GIVEN** the source `Text{% fnref id="n" /%}.` with `{% footnote id="n" %}Plain {% smallcaps %}Note{% /smallcaps %}.{% /footnote %}`, and a footnote holding a text reference to a small-caps heading and small caps nested in bold and `{% u %}`
- **WHEN** each source is created
- **THEN** creation SHALL pass its verification checks
- **AND** the footnote runs in `word/footnotes.xml` holding the tagged text SHALL carry `w:smallCaps` with the same text, and every other run, body runs included, SHALL carry none
- **AND** a no-edit `pull` of the built document SHALL report no changes and no diagnostics

#### Scenario: [SDX-MDOC-NOTESMALLCAPS-02] annotation import keeps small caps and compile writes them back
- **GIVEN** a created footnote holding small caps, and a comment whose body holds small caps alone and with bold
- **WHEN** each is imported, its Markdoc parsed, and compiled with the annotation presented as a comment and as a footnote
- **THEN** the footnote's `tagged_text` SHALL wrap the small-caps text in `<smallcaps>` and the imported run SHALL carry `smallcaps=true`
- **AND** each projection SHALL write `w:smallCaps` on exactly the small-caps runs, and re-importing it SHALL keep small caps on the same runs

#### Scenario: [SDX-MDOC-NOTESMALLCAPS-03] inherited small caps import and body tagged text stays unchanged
- **GIVEN** a footnote run whose character style turns small caps on, and a body paragraph holding small caps
- **WHEN** the footnote is imported and the body document view is built in `full` formatting mode
- **THEN** the canonical run SHALL keep the style identifier and carry small caps
- **AND** the body view's `tagged_text` SHALL carry no `<smallcaps>` tag

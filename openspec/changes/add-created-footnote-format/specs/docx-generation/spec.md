## ADDED Requirements

### Requirement: Footnote number separators in generated documents

`generateDocx` SHALL accept `numberSeparator` on a footnote, one of
`'space'`, `'tab'` or `'none'`. The note's first paragraph SHALL open with its
`w:footnoteRef` mark run followed by a run holding a single space (`'space'`,
the default), a run holding one `w:tab` and nothing else (`'tab'`), or the
note's own content at once (`'none'`). Any other value SHALL fail with a
`GenerationSpecError` at the note's `numberSeparator` path. A spec that omits
the key or sets `'space'` SHALL compile to the same bytes as before.

#### Scenario: [SDX-GEN-141] a footnote opens with a space, a tab or nothing after its number, as its numberSeparator asks
- **GIVEN** a body paragraph with four notes: no `numberSeparator`, `'space'`, `'tab'` and `'none'`
- **WHEN** the document is generated
- **THEN** the notes SHALL open with the mark then a single-space run, the mark then a single-space run, the mark then a run holding only `w:tab`, and the mark then the note text
- **AND** the package SHALL pass the structural check, regenerate byte for byte, and its footnotes part SHALL validate against the transitional WML schema
- **AND** a spec saying `'space'` SHALL compile to the same bytes as one that omits it, and the values `'Tab'`, `'nbsp'`, `null` and `1` SHALL be refused at the note's `numberSeparator` path

## ADDED Requirements

### Requirement: Markdown footnotes in creation sources
Creation SHALL accept Markdown footnote references and definitions with labels made of ASCII letters, digits, underscores and hyphens. A four-space indent continues a definition, including a new paragraph after a blank line.

#### Scenario: [SDX-MDOC-MDFN-01] Markdown and tagged footnotes produce identical documents
- **WHEN** a source uses Markdown notes, including definitions in a different order from references
- **THEN** creation SHALL produce the same DOCX bytes as equivalent footnote tags in reference order

#### Scenario: [SDX-MDOC-MDFN-02] Footnote errors name authored lines
- **WHEN** references or bodies are missing, duplicated or nested
- **THEN** creation SHALL report the existing footnote errors on authored lines

#### Scenario: [SDX-MDOC-MDFN-03] Pull reports conversion to tags
- **WHEN** pull writes a changed source containing Markdown notes
- **THEN** it SHALL use the tag form and report the conversion

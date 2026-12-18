## ADDED Requirements

### Requirement: DOCX replacement formatting controls
The DOCX body replace_text tool, batch steps and CLI SHALL expose formatting_mode (inherit by default or explicit) and preserve_references (false by default).

#### Scenario: Explicit emphasis in a batch
- **WHEN** an explicit step contains adjacent bold and italic tags
- **THEN** each segment receives only the requested emphasis

#### Scenario: Protected replacement
- **WHEN** preserve_references is true and the changed range spans a live note
- **THEN** the tool returns REFERENCE_IN_REPLACEMENT_RANGE with recovery guidance and leaves the edit unapplied

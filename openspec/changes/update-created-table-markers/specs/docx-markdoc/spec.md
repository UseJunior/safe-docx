## ADDED Requirements

### Requirement: Ignorable marker lines within creation tables
The creation reader SHALL accept ignorable marker lines inside a table before parsing its rows.

#### Scenario: [SDX-MDOC-TABLEMARK-01] marker lines preserve table bytes
- **WHEN** standalone metadata markers occur between cells, beside row separators or at table boundaries, including pairs spanning rows
- **THEN** the DOCX SHALL equal the build without those lines byte for byte

#### Scenario: [SDX-MDOC-TABLEMARK-02] table errors and original lines survive removal
- **WHEN** a table contains misplaced layout tags, malformed metadata or errors after marker lines
- **THEN** creation SHALL report errors and preserve original source line numbers for later blocks

## ADDED Requirements

### Requirement: PDF generation is explicit when creating a Word document
The create CLI SHALL run the DOCX checks independently of the availability of PDF tools. It SHALL render only on an explicit PDF request.

#### Scenario: A default build skips PDF tools
- **WHEN** the user runs `create` without PDF options or with only `--no-pdf`
- **THEN** it SHALL skip tool discovery and rendering, record `pdf.status` as `skipped` and publish the verified DOCX, text mirror and certificate
- **AND** a page-numbered table of contents SHALL retain its fields with empty cached numbers and report `TOC_PAGE_NUMBERS_NOT_CACHED`

#### Scenario: A caller opts into PDF verification
- **WHEN** the user passes `--pdf`, `--require-pdf` or an explicit `--pdf-words` mode
- **THEN** the CLI SHALL attempt the existing rendering and verification checks
- **AND** missing tools SHALL record `not_run` unless `--require-pdf` requires failure
- **AND** combining any PDF request with `--no-pdf` SHALL be a usage error

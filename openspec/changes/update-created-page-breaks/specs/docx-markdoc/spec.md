## ADDED Requirements

### Requirement: Best-effort creation page breaks
Creation SHALL preserve the text of the following block. For a valid body, creation and validation SHALL warn at the source line of each dropped break.

#### Scenario: [SDX-MDOC-BREAK-01] redundant and trailing breaks are discarded
- **WHEN** a break precedes a section or follows the last body block
- **THEN** the DOCX SHALL equal the one with that break omitted, byte for byte
- **AND** the warning SHALL be PAGE_BREAK_BEFORE_SECTION or DANGLING_PAGE_BREAK respectively

#### Scenario: [SDX-MDOC-BREAK-02] consecutive breaks collapse to one
- **WHEN** consecutive page breaks precede a block
- **THEN** one break SHALL apply and each extra break SHALL yield DUPLICATE_PAGE_BREAK

#### Scenario: [SDX-MDOC-BREAK-03] a table starts on the next page
- **WHEN** a page break precedes a table
- **THEN** the first cell paragraph SHALL carry the break without a spacer or warning

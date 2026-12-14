## ADDED Requirements

### Requirement: Located Reject All formatting warnings
Comparison SHALL preserve original text and structure under Reject All and revised text, structure and formatting under Accept All. When the only discrepancy is located original formatting drift, comparison SHALL publish regardless of count and report each affected paragraph and its properties through unrepresented_changes, warnings and a warning summary. All other publication safeguards SHALL remain in force.

#### Scenario: Original paragraph formatting differs
- **WHEN** Reject All changes spacing and alignment in a paragraph and every other check passes
- **THEN** the redline is delivered with one warning locating that paragraph and naming both properties

#### Scenario: Revised formatting differs
- **WHEN** Accept All loses revised formatting
- **THEN** publication fails

#### Scenario: Original text differs
- **WHEN** Reject All loses text alongside a formatting discrepancy
- **THEN** publication fails

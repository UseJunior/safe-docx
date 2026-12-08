## ADDED Requirements

### Requirement: Comparison statistics report definition formatting changes

The comparison result SHALL report the formatting-change records it writes outside the stories in `CompareStats`: `styleDefinitionChanges` (one per `w:pPrChange` or `w:rPrChange` written into the styles part, for a style definition or the document defaults) and `numberingLevelChanges` (one per `w:pPrChange` or `w:rPrChange` written into a list level in the numbering part). Both SHALL be zero when format detection is disabled. `formatChanges` SHALL keep counting direct formatting in the stories only, and existing fields SHALL keep their meanings.

#### Scenario: A style-only redline reports its style definition changes

- **GIVEN** two documents whose only difference is the `Normal` style's font size
- **WHEN** the documents are compared
- **THEN** `styleDefinitionChanges` SHALL equal the `w:pPrChange` and `w:rPrChange` records in the output styles part, and be greater than zero
- **AND** every story field, `formatChanges` included, SHALL be zero

#### Scenario: A list-level indent change reports its numbering level changes

- **GIVEN** two documents whose only difference is a list level's indent
- **WHEN** the documents are compared
- **THEN** `numberingLevelChanges` SHALL equal the `w:pPrChange` and `w:rPrChange` records in the output numbering part, and be greater than zero
- **AND** `styleDefinitionChanges` SHALL be zero

#### Scenario: Definition fields are zero without definition changes

- **GIVEN** documents whose style and numbering definitions match, or a definition change compared with format detection disabled
- **WHEN** the documents are compared
- **THEN** `styleDefinitionChanges` and `numberingLevelChanges` SHALL be zero

## ADDED Requirements
### Requirement: Nested field structural checks
The structural package checker SHALL support nested fields, optional separators,
and fields spanning paragraphs within a story part. It SHALL reject stray or
duplicate markers and unclosed fields independently in each story part, note,
comment, or text box.

#### Scenario: [SDX-FIELD-001] nested and spanning fields use strict story-local traversal
- **WHEN** generated package field structure is checked
- **THEN** valid nested fields and optional separators SHALL pass

#### Scenario: [SDX-FIELD-002] malformed field markers fail strictly
- **WHEN** a story contains stray or duplicate markers, an unknown marker, or an unclosed field
- **THEN** the structural checker SHALL report field pairing issues

#### Scenario: [SDX-FIELD-003] field stacks do not pair body markers with footer markers
- **WHEN** a field begins in the body and ends in a footer
- **THEN** the checker SHALL report field pairing issues for both parts

#### Scenario: [SDX-FIELD-004] notes and text boxes cannot close fields in another story
- **WHEN** unmatched field markers in notes, comments, or text boxes balance across independent stories
- **THEN** the checker SHALL report field pairing issues for each malformed story

## MODIFIED Requirements

### Requirement: Field codes with cached results

PAGE and NUMPAGES fields SHALL be emitted as complete five-part field runs — begin,
instruction text, separate, cached result, end — with the cached result required by the
spec type, so reading applications display correct values without recomputation prompts.

#### Scenario: [SDX-GEN-030] a PAGE field is structurally complete
- **GIVEN** a footer paragraph containing a PAGE field with cached result "1"
- **WHEN** the document is generated
- **THEN** the footer SHALL contain, in order: `fldChar begin`, `w:instrText` with the PAGE instruction and preserved spacing, `fldChar separate`, a run whose text is "1", and `fldChar end`

#### Scenario: [SDX-GEN-031] a NUMPAGES field carries its cached result
- **GIVEN** a footer containing "Page X of Y" composed of PAGE and NUMPAGES fields with cached results
- **WHEN** the document is generated
- **THEN** both fields SHALL be complete five-part sequences whose cached result runs render the cached text

#### Scenario: [SDX-GEN-032] field pairing holds in every story part
- **GIVEN** any generated package containing fields in body, headers, or footers
- **WHEN** each story part is scanned
- **THEN** every `fldChar begin` SHALL be closed by a matching `end` in the same story, and fields MAY nest and span paragraphs within it
- **AND** a field SHALL have at most one `separate`, which is optional, so a field with no result (such as a TC entry) is begin, instruction text and end
- **AND** `w:instrText` SHALL appear only while at least one open field in the same story is still in its code region, that is, after its begin and before its `separate`, or before its end when it has no `separate`

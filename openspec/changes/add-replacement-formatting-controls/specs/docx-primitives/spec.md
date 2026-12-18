## ADDED Requirements

### Requirement: Guarded mixed-run replacement
DOCX replacement SHALL support explicit per-part emphasis and optional protection of live footnote and endnote references.

#### Scenario: Explicit emphasis replaces inherited emphasis
- **WHEN** a caller requests explicit formatting on a bold template with an italic-only part
- **THEN** the part is italic with bold, underline and strike off and retains unrelated font properties

#### Scenario: Protect interior notes
- **WHEN** a guarded replacement encloses a live note reference strictly inside the edited range
- **THEN** it fails before splitting runs with REFERENCE_IN_REPLACEMENT_RANGE and identifies each note

#### Scenario: Crossing a revision
- **WHEN** a replacement crosses an insertion boundary
- **THEN** UNSAFE_CONTAINER_BOUNDARY advises review before editing the revision

## ADDED Requirements

### Requirement: Formatting fidelity reads paragraph merges with the surviving mark

The publication gate's formatting-fidelity check SHALL read each Accept All and Reject All projection, and each source-side projection it measures against, with the properties of the paragraph mark that survives a merge: where the projection removes a paragraph mark, the merged paragraph SHALL take the following paragraph's `w:pPr` and paragraph-mark run properties, as the paragraph-property check does. Where the projection removes a mark only through a pending `w:rPrChange` snapshot that records it as inserted, the merged paragraph SHALL still take the surviving mark's run properties. The check SHALL leave out one extra empty paragraph at the very end of a projection only when the output's final body-level paragraph carries a paragraph-mark revision that the projection resolves by removing the mark, the same condition under which the paragraph topology check leaves it out, and only when that same paragraph is the one the projection leaves last. A formatting difference on a paragraph whose mark survives SHALL still fail the check. The comparator SHALL NOT encode a whole-paragraph revision on the preceding paragraph's mark when the two marks carry different run properties.

#### Scenario: [SDX-CMP-FIDMARK-01] An inserted paragraph before an empty original paragraph publishes

- **GIVEN** an original with an empty paragraph that has its own alignment, spacing and mark run properties, and a revised document that inserts a differently formatted paragraph immediately before it
- **WHEN** the pair is compared end to end
- **THEN** the comparison SHALL publish
- **AND** both formatting-fidelity scores SHALL be exactly 1.0

#### Scenario: [SDX-CMP-FIDMARK-02] Terminal paragraph-mark residue is not counted against fidelity

- **GIVEN** a candidate whose final body paragraph's mark is inserted, so Reject All leaves an empty final paragraph the original lacks
- **WHEN** formatting fidelity is measured against the original
- **THEN** the Reject All report SHALL have no unaligned paragraph and a score of 1.0
- **AND** the same trailing paragraph without a mark revision SHALL still be counted as unaligned

#### Scenario: [SDX-CMP-FIDMARK-03] A formatting difference on a surviving paragraph still fails

- **GIVEN** a candidate whose surviving paragraph carries different alignment or mark run properties from the original without a property-change revision
- **WHEN** formatting fidelity is measured against the original
- **THEN** the Reject All score SHALL be below 1.0 and report the divergence

#### Scenario: [SDX-CMP-FIDMARK-04] A deleted paragraph after a differently formatted mark keeps its own mark

- **GIVEN** an original whose heading paragraph mark is bold and italic, followed by an italic paragraph that the revised document deletes whole
- **WHEN** the pair is compared end to end
- **THEN** the comparison SHALL publish with an Accept All formatting-fidelity score of exactly 1.0
- **AND** the deleted paragraph's own mark SHALL carry the deletion, not the heading's mark

#### Scenario: [SDX-CMP-FIDMARK-05] Only the removed final mark own paragraph is excused as residue

- **GIVEN** a candidate with an untracked empty paragraph before a final paragraph whose mark and content are inserted, and an original with neither
- **WHEN** Reject All removes the final paragraph and formatting fidelity is measured against the original
- **THEN** the untracked paragraph SHALL be counted as unaligned and the Reject All score SHALL be below 1.0
- **AND** it SHALL still be counted when the input itself already carries the internal residue marker on that paragraph

#### Scenario: [SDX-CMP-FIDMARK-06] A merge driven by a pending mark snapshot reads the surviving mark

- **GIVEN** a candidate whose first paragraph mark is recorded as inserted and bold only in a pending `w:rPrChange` snapshot, followed by a paragraph with an italic mark
- **WHEN** Reject All fidelity is measured against a merged paragraph with an italic mark and against one with a bold mark
- **THEN** the italic reference SHALL score exactly 1.0 and the bold reference SHALL score below 1.0

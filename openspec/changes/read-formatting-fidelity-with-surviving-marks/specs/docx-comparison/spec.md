## ADDED Requirements

### Requirement: Formatting fidelity reads paragraph merges with the surviving mark

The publication gate's formatting-fidelity check SHALL read each Accept All and Reject All projection, and each source-side projection it measures against, with the properties of the paragraph mark that survives a merge: where the projection removes a paragraph mark, the merged paragraph SHALL take the following paragraph's `w:pPr` and paragraph-mark run properties, as the paragraph-property check does. Where the projection removes a mark only through a pending `w:rPrChange` snapshot that records it as inserted, the merged paragraph SHALL still take the surviving mark's run properties. The check SHALL leave out one extra empty paragraph at the very end of a projection only when the output's final body-level paragraph carries a paragraph-mark revision that the projection resolves by removing the mark, the same condition under which the paragraph topology check leaves it out, and only when that same paragraph is the one the projection leaves last. A formatting difference on a paragraph whose mark survives SHALL still fail the check. The comparator SHALL NOT encode a whole-paragraph revision on the preceding paragraph's mark when the two marks carry different run properties, except where the paragraph is followed by a table or a block content control (`w:sdt`) or ends its story. Before any other block, such as `w:customXml`, the paragraph SHALL keep its own mark revision. Before a table or block content control, the paragraph's mark SHALL take the preceding mark's run properties live and record its own in a `w:rPrChange`. At the end of the story, the last paragraph mark SHALL carry no revision, because Word's Accept All and Reject All resolve no revision on a story's last paragraph mark (Word 16.115: a deletion or a `w:rPrChange` there survives both). There the merged paragraph takes the last mark's run properties, and the formatting-fidelity check SHALL excuse only that paragraph's paragraph-mark run properties, identified by the paragraphs of that merge rather than by position, and only when the last mark carries no revision or format change of its own; its paragraph properties and run formatting SHALL still be measured. Block-level range markers between paragraphs SHALL NOT change whether a paragraph counts as followed by another paragraph or as ending its story.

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

#### Scenario: [SDX-CMP-FIDMARK-07] A deleted final paragraph after a differently formatted mark leaves the last mark without revisions

- **GIVEN** an original whose heading mark is bold, italic and 18 point, followed by a final italic paragraph that the revised document deletes whole
- **WHEN** the pair is compared end to end
- **THEN** the comparison SHALL publish with both formatting-fidelity scores exactly 1.0
- **AND** the heading's mark SHALL carry the deletion and the last paragraph mark SHALL carry no revision

#### Scenario: [SDX-CMP-FIDMARK-08] A deleted paragraph before a table moves its mark formatting through a w:rPrChange

- **GIVEN** an original whose heading mark is bold, italic and 18 point, followed by an italic paragraph and then a table, and a revised document that deletes the italic paragraph whole
- **WHEN** the pair is compared end to end
- **THEN** the comparison SHALL publish with both formatting-fidelity scores exactly 1.0
- **AND** the heading's mark SHALL carry the deletion and the deleted paragraph's mark SHALL record its own italic formatting in a `w:rPrChange`

#### Scenario: [SDX-CMP-FIDMARK-09] Only the paragraph merged into the last mark has its mark formatting excused

- **GIVEN** a candidate whose heading mark is deleted before a last paragraph whose whole content is deleted and whose mark formats differently
- **WHEN** Accept All formatting fidelity is measured against the heading alone
- **THEN** the score SHALL be exactly 1.0
- **AND** the same mark difference on another paragraph SHALL still count
- **AND** a paragraph-property difference on the merged paragraph SHALL still count
- **AND** an internal marker the input already carries SHALL exempt nothing
- **AND** a last mark that carries a format change of its own SHALL NOT be excused

#### Scenario: [SDX-CMP-FIDMARK-10] Range markers do not change what follows a deleted paragraph

- **GIVEN** a deleted paragraph followed by a bookmark end and then another paragraph, and a deleted final paragraph followed only by a permission end
- **WHEN** each pair is compared end to end
- **THEN** the first deletion SHALL stay on the deleted paragraph's own mark with no format change
- **AND** the final deletion SHALL move to the preceding mark and leave the last mark without revisions, with both formatting-fidelity scores exactly 1.0

#### Scenario: [SDX-CMP-FIDMARK-11] A deleted paragraph before a content control moves its mark formatting; before custom XML it keeps its own mark

- **GIVEN** for each of a block content control (`w:sdt`) and a custom XML block (`w:customXml`), an original whose heading mark is bold, italic and 18 point, followed by an italic paragraph and then that block, and a revised document that deletes the italic paragraph whole
- **WHEN** each pair is compared end to end
- **THEN** before the content control the heading's mark SHALL carry the deletion and the deleted paragraph's mark SHALL record its own formatting in a `w:rPrChange`
- **AND** before the custom XML block the deleted paragraph's own mark SHALL carry the deletion with no format change
- **AND** both comparisons SHALL publish with both formatting-fidelity scores exactly 1.0, Accept All keeping the heading's mark formatting and Reject All showing the deleted paragraph with its italic mark

## ADDED Requirements

### Requirement: A change of the even/odd page header switch is published and reported

The comparison SHALL publish a redline whose settings part has
`w:evenAndOddHeaders` (ECMA-376 Part 1 §17.10.1) on when the original and
revised documents differ in it, as Word's comparison does, since the settings
part has no revision markup. Every header and footer slot SHALL be compared
under that switch: each document's even pages read with even pages on, so an
even story present on one side only SHALL be tracked as a whole insertion or
deletion, and even stories on both sides SHALL pair by slot. The comparison
SHALL report the switch as one `unrepresentedChanges` entry with scope
`settings`, kind `added` when the revised document turns it on and `removed`
when it turns it off, `sectionIndex` 0, and a `setting` object naming
`evenAndOddHeaders`, the settings part, and the projection whose even pages
differ from its source document: `reject` for a switch turned on, `accept` for
one turned off. Every surface that writes a redline SHALL emit its `warnings`
string and the WARNING in the message. The publication checks SHALL excuse
only the even pages the reported switch moves: each projection SHALL show,
on every page, what its source document shows when read with even pages on,
and the first-page slots and each story's text SHALL be verified as for any
other comparison.

#### Scenario: [SDX-CMP-EVENODD-01] Turning different even pages on tracks the new even stories as inserted and reports the switch

- **GIVEN** a revision that turns `w:evenAndOddHeaders` on with a new even header or footer, possibly next to an edited default story, a text-box edit, a dormant even story in the original, or no even story at all
- **WHEN** the pair is compared
- **THEN** the redline SHALL keep the switch on and its settings part SHALL carry no revision markup
- **AND** a new even story SHALL be a tracked insertion, or pair with the original's dormant even story, and the default story SHALL carry its own edit
- **AND** every page SHALL show the revised story after Accept All and the original story after Reject All, each document read with even pages on, with both the comparison appliers and docx-core `acceptChanges`/`rejectChanges`, and only Reject All's even pages SHALL differ from the original read under its own switch
- **AND** `unrepresentedChanges` SHALL hold one `settings` entry with kind `added` and projection `reject` and no header or footer entry, and its warning SHALL name Reject All
- **AND** the output SHALL pass the emitted-document schema gate

#### Scenario: [SDX-CMP-EVENODD-02] Turning different even pages off tracks the original even stories as deleted and reports the switch

- **GIVEN** a revision that turns `w:evenAndOddHeaders` off and drops the even header or footer, possibly also dropping first-page stories with `w:titlePg`
- **WHEN** the pair is compared
- **THEN** the redline SHALL keep the switch on, and the original's even story SHALL be a tracked deletion
- **AND** Reject All SHALL show every original story on every page, and only Accept All's even pages SHALL differ from the revised document read under its own switch
- **AND** `unrepresentedChanges` SHALL hold one `settings` entry with kind `removed` and projection `accept` and no header or footer entry, and its warning SHALL name Accept All

#### Scenario: [SDX-CMP-EVENODD-03] A dormant even story on the side with the switch off pairs with the other side's even story

- **GIVEN** a revision that turns `w:evenAndOddHeaders` off but keeps a rewritten, now dormant, even story
- **WHEN** the pair is compared
- **THEN** the even story SHALL be tracked from the original even story to the revised dormant one, so Reject All shows the original even story on even pages
- **AND** no header or footer entry SHALL remain in `unrepresentedChanges`

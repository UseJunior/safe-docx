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
when it turns it off, `sectionIndex` 0, and a `setting` object with the
setting's qualified `name` (`w:evenAndOddHeaders`), the `partPath` of the
settings part the revised package's document relationship selects, and the
optional `projection` whose even pages differ from its source document:
`reject` for a switch turned on, `accept` for one turned off. The settings part
SHALL be found through the document relationship wherever it is, by every
reader, matching stored part names ignoring ASCII case as part names
compare, and a part no relationship selects SHALL NOT be read as the
document's settings; a redline that needs a settings part and has none
selected SHALL get a new one, at an unused name, with the relationship that
selects it. A switch held by `mc:AlternateContent` or another wrapper, at any
depth, SHALL be refused with a diagnostic naming it, and an inserted switch
SHALL keep the settings sequence valid whichever branch a reader selects; a
wrapper whose branches hold settings on both sides of the switch SHALL be
refused. The library
result SHALL carry the entry; the `compare_documents` tool SHALL add its
`warnings` string and a WARNING in its message, and the CLI SHALL print the
warning and include the entry and warning in its JSON output. The publication checks SHALL excuse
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

#### Scenario: [SDX-CMP-EVENODD-04] The switch is read and written in the settings part the document relationship selects

- **GIVEN** the turn-off case with the settings part of either document moved to another relative or package-absolute target, or left unselected at the usual name, or with a preceding setting or the switch itself inside `mc:AlternateContent` (nested or not) or a processed wrapper
- **WHEN** the pair is compared
- **THEN** a moved settings part SHALL yield the same projections on every page as the usual one, with both appliers, the report SHALL name the revised package's part, and revision fidelity SHALL accept the redline
- **AND** an unselected settings part SHALL be ignored, and the redline SHALL select a new settings part with the switch on, at a name no stored part matches ignoring ASCII case
- **AND** a relationship target that differs from the stored part name only in ASCII case SHALL select that part
- **AND** an inserted switch SHALL follow a preceding setting given through a wrapper, and the settings part every branch's reader sees SHALL validate against `CT_Settings`
- **AND** a wrapped switch, on or off, nested or not, and a wrapper whose branches straddle the switch's position SHALL be refused with a diagnostic naming the cause

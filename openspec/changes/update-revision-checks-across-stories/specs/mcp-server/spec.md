## ADDED Requirements

### Requirement: Revision Inspection Covers Every Story Accept and Reject Resolve
`has_tracked_changes` and `extract_revisions` SHALL inspect the document body
and every side story the accept/reject sweep visits (the header and footer
parts a section selects, footnotes, endnotes, comments and the glossary),
SHALL report the parts they inspected in `parts_checked`, and
`extract_revisions` SHALL tag every record with the `part` and `story` it
comes from. Both tools SHALL cover the revision kinds accept/reject resolve,
including ones outside a paragraph: cell insertions, deletions, merges and
property changes, table property and grid changes, row property exceptions,
body-level section property changes, insertion, deletion and move wrappers
and run property changes that no paragraph owns (including inside a text
box), and custom XML range revisions. A
custom XML range that crosses structure, which accept/reject leave in place,
SHALL still be reported.

#### Scenario: A tracked change only in a section-selected footer is detected and located
- **GIVEN** a DOCX whose only tracked change is in a footer part a section selects
- **WHEN** `has_tracked_changes` and `extract_revisions` are called
- **THEN** `has_tracked_changes` SHALL be true and `parts_checked` SHALL include the footer part
- **AND** the extracted revision SHALL carry the footer part name and `story: "footer"`

#### Scenario: A tracked change only in a footnote is detected and located
- **GIVEN** a DOCX whose only tracked change is inside a footnote
- **WHEN** `has_tracked_changes` and `extract_revisions` are called
- **THEN** `has_tracked_changes` SHALL be true
- **AND** the extracted revision SHALL carry `part: "word/footnotes.xml"` and `story: "footnote"`

#### Scenario: A tracked change only in a comment is detected and located
- **GIVEN** a DOCX whose only tracked change is inside a comment's text
- **WHEN** `has_tracked_changes` and `extract_revisions` are called
- **THEN** `has_tracked_changes` SHALL be true
- **AND** the extracted revision SHALL carry `part: "word/comments.xml"` and `story: "comment"`

#### Scenario: A table-grid change in a comment or the glossary is detected and cleared by accept
- **GIVEN** a DOCX whose only tracked change is a `w:tblGridChange` in a table inside a comment, or inside the glossary
- **WHEN** `has_tracked_changes` and `extract_revisions` are called
- **THEN** `has_tracked_changes` SHALL be true and `extract_revisions` SHALL return a `scope: "table"` record naming the part and story
- **AND** after `accept_changes` both tools SHALL report no changes

#### Scenario: A body-only document reports the body as before
- **GIVEN** a DOCX whose only tracked changes are in the body and which has no side stories
- **WHEN** `has_tracked_changes` and `extract_revisions` are called
- **THEN** the marker counts and records SHALL match the body's revisions
- **AND** `parts_checked` SHALL be `["word/document.xml"]` and every record SHALL carry `story: "body"`

#### Scenario: A comparison that differs only in a footer produces a redline reported as changed
- **GIVEN** two DOCX files that differ only in their footer text
- **WHEN** `compare_documents` writes a redline and `has_tracked_changes` is called on it
- **THEN** `has_tracked_changes` SHALL be true and `parts_with_changes` SHALL name the footer part

### Requirement: Definition-Part Revisions Are Opt-In and Always Accounted For
`has_tracked_changes` and `extract_revisions` SHALL exclude the
property-change records of the style-definitions and numbering-definitions
parts by default, and when excluded SHALL report the definition parts not
checked (`definition_parts_not_checked`) and the number of records skipped
(`definition_changes_skipped`). With `include_definition_changes: true` they
SHALL include those records, `extract_revisions` reporting each as a
`scope: "definition"` record that names the part, the story and the style or
numbering level revised.

#### Scenario: A style-definition change is skipped by default and reported with the opt-in
- **GIVEN** a DOCX whose only tracked change is a `w:rPrChange` in a style definition
- **WHEN** `has_tracked_changes` is called without options
- **THEN** it SHALL report false with `definition_parts_not_checked` naming the styles part and `definition_changes_skipped` of 1
- **AND** with `include_definition_changes: true` both tools SHALL report the change, `extract_revisions` as a `style_definitions` record naming the style id

#### Scenario: A numbering-level change is skipped by default and reported with the opt-in
- **GIVEN** a DOCX whose only tracked change is a `w:pPrChange` in a numbering level
- **WHEN** `has_tracked_changes` is called without options
- **THEN** it SHALL report false with `definition_parts_not_checked` naming the numbering part and `definition_changes_skipped` of 1
- **AND** with `include_definition_changes: true` both tools SHALL report the change, `extract_revisions` as a `numbering_definitions` record naming the abstract numbering id and level

## ADDED Requirements

### Requirement: Text beside inline content controls is editable

Compile SHALL admit an edit of a body or table-cell paragraph that holds
inline content controls (`w:sdt` children of the paragraph) when no hunk of
the edit reaches inside a control. Each such control SHALL be kept as one
opaque atom: its `w:sdt` element, including `w:sdtPr` (alias, tag,
placeholder and data binding) and its content, SHALL be byte-identical in the
clean output and the tracked output, which compile SHALL verify, failing
with `CONTENT_CONTROL_PROJECTION_FAILED` otherwise, and no revision SHALL be
written inside it. A pure insertion at a control's edge SHALL be written outside the
control, and the diff SHALL align each control as one unit rather than
by its tokens. Generated text SHALL take its run formatting from runs
outside every control, or from the paragraph mark when the paragraph has no
other text. An edit that changes a control's text, inserts strictly inside it,
removes text across its edge, deletes its paragraph or retains formatting
inside it SHALL fail before mutation, in compile and in validation against
the source, with `CONTENT_CONTROL_EDIT_UNSUPPORTED` naming the control's
alias and tag. A control nested in another inline container SHALL keep its
paragraph read-only. Import SHALL report each control compile protects and
each paragraph compile refuses, so import and compile agree on what is
editable.

#### Scenario: [SDX-MDOC-SDT-01] text before and after an inline control in a body paragraph compiles and the control is kept byte for byte
- **GIVEN** an imported paragraph "This Agreement is entered into by Acme Holdings, Inc. (the "Company") and the Investor named below." whose "Acme Holdings, Inc." is an inline plain-text control with alias, tag, placeholder and data binding
- **WHEN** canonical Markdoc changes words before the control, after it, or removes the whole run before it
- **THEN** the certificate SHALL pass, and the clean and tracked outputs SHALL hold the source's inline control byte for byte with no revision inside it
- **AND** the clean output and the accept-all projection SHALL hold the revised text, and the reject-all projection the source text
- **AND** an edit of plain text that shares a word with the control, or that repeats the control's text before or after it, or beside an empty control placed by its neighbours, SHALL compile the same way
- **AND** where a control's text repeats so often that placing the controls exceeds a fixed bound, compile and validate SHALL both refuse with `FORMATTING_ALIGNMENT_TOO_COMPLEX`
- **AND** where the tracked comparison rewrites a control's markup without changing its text or revisions, in an edited paragraph or an untouched one, the tracked output SHALL hold the source control instead
- **AND** a tracked output whose control differs from the source control in any other way SHALL fail with `CONTENT_CONTROL_PROJECTION_FAILED`

#### Scenario: [SDX-MDOC-SDT-02] an insertion at either edge of an inline control is written outside the control
- **GIVEN** the imported paragraph, and a signature line "By: " whose control ends the paragraph and is its longest run
- **WHEN** words are inserted right after the control, right before it, and after the control that ends the paragraph
- **THEN** each control SHALL be byte-identical in every output
- **AND** the inserted words SHALL sit in runs outside the control without the control's bold formatting

#### Scenario: [SDX-MDOC-SDT-03] an edit inside an inline control or across its edge is refused naming the control
- **GIVEN** the imported paragraph
- **WHEN** an edit replaces the control's text, inserts a word inside it, removes text spanning its edge, retains formatting inside it, or deletes the paragraph
- **THEN** compile and validation SHALL fail with `CONTENT_CONTROL_EDIT_UNSUPPORTED` and reason `inside`, `crosses-edge`, `retain-format` or `delete-paragraph`
- **AND** the diagnostic SHALL name the control as "Company Name" with tag "company_name" and carry its text

#### Scenario: [SDX-MDOC-SDT-04] an inline control in a table cell is kept while the text beside it changes, and block controls stay editable
- **GIVEN** a table cell paragraph "Name: Acme Holdings, Inc., a Delaware corporation" with an inline control, a neighbouring cell holding a block control, and a body block control around a whole paragraph
- **WHEN** text before and after the cell's control is edited, its text is edited, and text inside each block control is edited
- **THEN** the edits beside the inline control and inside the block controls SHALL compile with every control's properties preserved
- **AND** the edit of the inline control's text SHALL fail with `CONTENT_CONTROL_EDIT_UNSUPPORTED`
- **AND** deleting a table row whose cell holds an inline control SHALL compile: the clean output SHALL drop that control, the tracked output SHALL show it deleted with its source properties and text, and every other control SHALL stay byte for byte in both outputs
- **AND** inserting a table column beside cells that hold inline controls SHALL compile, with each control's properties and text the same in the clean output and in the accept-all and reject-all projections
- **AND** a tracked output that shows a different control deleted SHALL fail with `CONTENT_CONTROL_PROJECTION_FAILED`

#### Scenario: [SDX-MDOC-SDT-05] a paragraph inserted beside a paragraph with an inline control takes formatting from text outside the control
- **GIVEN** the imported paragraph and the signature line
- **WHEN** a paragraph is inserted after each of them
- **THEN** the inserted paragraph SHALL hold no content control and none of the control's run formatting, and every source control SHALL be byte-identical in the tracked output
- **AND** an insertion whose formatting source holds text only inside a control SHALL fail with `MIXED_FORMATTING_REQUIRES_DETAIL`

#### Scenario: [SDX-MDOC-SDT-06] import reports each inline control compile protects and each paragraph it cannot edit
- **GIVEN** the imported paragraph, and a paragraph whose control sits inside a smart tag
- **WHEN** each is imported and compiled
- **THEN** `ImportResult.contentControls.protected` SHALL list the first control with its paragraph, offsets, text, alias and tag
- **AND** `ImportResult.contentControls.readOnly` SHALL list the second paragraph with reason `nested-content-control`, an edit of it SHALL fail with `CONTENT_CONTROL_EDIT_UNSUPPORTED`, and the paragraph left unedited SHALL compile

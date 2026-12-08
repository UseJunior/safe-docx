## 1. Implementation

- [x] 1.1 Locate a paragraph's inline content controls in its projected text (`content-controls.ts`).
- [x] 1.2 Admit paragraphs with inline controls in compile; keep fields, hyperlinks and nested controls refused.
- [x] 1.3 Refuse hunks inside or across a control, paragraph deletion and retain-format inside one, in compile and `validate`, with `CONTENT_CONTROL_EDIT_UNSUPPORTED`.
- [x] 1.4 Write edge insertions outside the control and check every control is byte-identical after the edit.
- [x] 1.5 Take run formatting for replacements, insertions and inserted paragraphs from runs outside controls.
- [x] 1.6 Report protected controls and read-only paragraphs in `ImportResult.contentControls` and the CLI.

## 2. Verification

- [x] 2.1 Tests: inline control in a body paragraph and a table cell; edits before, after, at each edge, inside and across; paragraph deletion; insert-after; block controls; nested control; import report.
- [x] 2.2 README and CHANGELOG.

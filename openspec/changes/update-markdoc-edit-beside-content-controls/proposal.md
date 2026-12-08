# Change: Edit the text beside an inline content control in brownfield Markdoc

## Why

Brownfield compile refuses any edit to a paragraph that holds an inline
content control (`w:sdt` inside a paragraph), even an edit well away from the
control, with `UNSUPPORTED_EDIT_STRUCTURE`. `insert-after` anchored on such a
paragraph is refused too. Import gives the paragraph an ordinary editable
anchor, so the refusal appears only at compile. Lawyers automate documents
with content controls, for example a company name bound to a custom XML part,
so every paragraph naming the company becomes uneditable (#1748).

## What Changes

- Compile admits an edit of a body or table-cell paragraph holding inline
  content controls when every hunk lies outside them. Each control is an
  opaque atom: its `w:sdt`, `w:sdtPr` (alias, tag, placeholder, data binding)
  and content stay byte-identical in the clean and tracked outputs.
- A pure insertion at a control's edge is written in a run outside the
  control, never in the control's own run.
- An edit that would change a control's text, insert inside it, remove text
  across its edge, delete its paragraph or retain-format text inside it fails
  before mutation with `CONTENT_CONTROL_EDIT_UNSUPPORTED`, naming the
  control's alias and tag. `validate` against the source refuses the same
  edits.
- New text, inserted paragraphs and edge insertions take their run formatting
  from runs outside every control; a formatting source whose text is all
  inside controls is refused, and `format-source` must name text outside one.
- A control nested in another inline container (tracked change, hyperlink,
  smart tag, custom XML) keeps its paragraph read-only.
- `ImportResult.contentControls` lists each protected control (paragraph,
  offsets, text, alias, tag) and each paragraph compile will refuse, and the
  CLI prints a line for each, so import and compile agree on what is
  editable.
- Fields, hyperlinks and cross-reference paragraphs keep their current rules;
  block-level controls keep working.

## Impact

- Affected specs: `docx-markdoc`.
- Affected code: `packages/docx-markdoc/src/compile.ts`,
  `packages/docx-markdoc/src/content-controls.ts` (new),
  `packages/docx-markdoc/src/import.ts`, `packages/docx-markdoc/src/cli-run.ts`,
  `packages/docx-markdoc/src/types.ts`, README.
- Compatibility: additive. Edits that compiled before compile the same way.
  The one test that relied on the old refusal now sees the specific
  `CONTENT_CONTROL_EDIT_UNSUPPORTED` code.
- Out of scope: editing inside a control, updating its data binding, and
  deleting a paragraph that holds one.

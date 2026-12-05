# Change: First-line indent on created paragraph layout

## Why
Legal documents indent the first line of almost every paragraph: about 0.5"
on body and section paragraphs, 1" on (a) clauses and 1.5" on (i) clauses,
while the following lines wrap to the margin. `{% paragraph-layout %}` offers
`indent-left` and `indent-hanging` but no positive first-line indent, so a
recreation keeps the paragraphs that use a block indent and drops the ones
that use a first-line indent, and paragraphs of the same kind come out with
different layouts (issue #1605).

## What Changes
- `{% paragraph-layout %}` admits `indent-first`, from the same closed list
  of values as `indent-left` (`0.25` to `2` inches), written as
  `w:ind w:firstLine` in twips. It combines with `align`, `indent-left` and
  the keep flags.
- `indent-first` and `indent-hanging` on one tag fail with
  `INVALID_PARAGRAPH_LAYOUT`: ECMA-376 § 17.3.1.12 makes `w:firstLine` and
  `w:hanging` mutually exclusive.
- The read-back, the lowering and the source oracle carry `ind.firstLine` in
  each layout token; `pull` writes a body paragraph's direct `w:firstLine`
  back as `indent-first`.

## Impact
- Affected specs: docx-markdoc
- Affected code: `packages/docx-markdoc/src/create/{validate,theme,oracle,pull}.ts`, `cli-help.ts`, README

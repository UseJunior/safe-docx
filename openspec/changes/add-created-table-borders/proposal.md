# Change: borders on created tables

## Why
`{% table %}` always drew every edge and every rule between cells (issue
#1197). Agreements use tables for layout as well as for data: signature
blocks side by side, notice addresses, exhibit indexes. Those tables carry no
lines, and a fully ruled grid around a signature page reads as
machine-generated. Side-by-side signature blocks on tab stops (#1709) work
only while each line fits its column, and read back row by row instead of one
party after the other.

A dedicated `{% signers %}` tag would make the grammar take a view on how a
signature page looks. This change adds the general primitive instead, a
closed `borders` attribute on `{% table %}`; the signature page stays a
recipe.

## What Changes
- `{% table borders="…" %}` takes `all` (the default and the current output,
  byte for byte), `outer` (the top, left, bottom and right edges, no rules
  between cells) or `none` (no line).
- Every edge is written in `w:tblBorders`; an edge without a line is written
  as `w:val="none"` rather than left out, since an omitted edge takes the
  table style's border (ECMA-376 Part 1 §17.4.38, §17.18.2).
- Any other value fails with `INVALID_TABLE_BORDERS` before any output, the
  message listing the values (and reading `nil` as `none`).
- `pull` reads a table's borders as what each edge draws, so a table whose
  all-`none` borders Word dropped on save, with no table style drawing a
  border, is the same table; a border drawn in Word, or one the default table
  style (with the styles it is based on) would draw over the dropped edges or
  as cell borders, is still reported (`PULL_TABLE_STRUCTURE`). `pull` still writes no table layout.
- `create --help`, the README's grammar list, and a borderless-table variant
  of the README's signature-page recipe.
- `inner` (rules between cells, no frame) is left out: it has no common use
  in agreements and can be added later without changing the other values.

## Impact
- Affected specs: docx-markdoc (ADDED "Table borders in created documents")
- Affected code: `packages/docx-markdoc/src/create/{validate,theme,pull-docx}.ts`,
  `src/cli-help.ts`, README
- Out of scope: a signature page without a page number in a section of its
  own (#1200), and any `{% signers %}` tag.

# Table editing contract

Structural operations validate the table and resolve coordinates before writing.
They preserve unrelated package parts, nested tables and surviving cell content.
Unsafe coordinates or unsupported topology must leave the input unchanged.
Keep clean edits and tracked edits independently testable.

Tracked rows must project to the same result as the equivalent clean edit on
accept, and to the original text and table structure on reject. Preserve
foreign revisions when resolving a selected set. Keep coverage for grid
offsets, horizontal spans, vertical merge ownership and promotion, and cells
inside content controls.

## Open work

- Establish Word-authored insert and delete evidence for merged columns and
  cell operations, including shifts across row boundaries and vertical-merge
  restart deletion. Use the observed records to decide which native encodings
  to emit.
- Before expanding tracked column or cell editing, verify that unresolved
  foreign grid and cell revisions are disclosed to the caller. Require atomic
  table resolution, selective replay and checks against Transitional schemas.
- Verify clean column editing across grid offsets and whole vertical merge
  rectangles before broadening support. For cell shifting, document supported
  occupancy, content order, width rules and transactional rejection by case.

The original proposals, detailed examples and outstanding checklist entries are
in the repository history at
[`b28c8e6b`](https://github.com/UseJunior/safe-docx/tree/b28c8e6b/openspec/changes).

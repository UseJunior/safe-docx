## 1. Statistics

- [x] 1.1 Return the number of property-change records written from `styleDefinitionPass` (the pass behind `trackStyleDefinitionChanges`) and `trackNumberingDefinitionChanges`.
- [x] 1.2 Add `styleDefinitionChanges` and `numberingLevelChanges` to `CompareStats`, zero per story, aggregated across stories, and set from the definition passes.
- [x] 1.3 Document the fields in `compare-types.ts`, the docx-compare README, the `compare-two` CLI help, and the MCP `compare_documents` description.

## 2. Tests

- [x] 2.1 Public `compareDocuments` tests: a style-only redline, a list-level indent change, no definition changes, and format detection off.
- [x] 2.2 MCP `compare_documents` test for a style-only redline.
- [x] 2.3 Existing exhaustive stats assertions and the strategy-differential manifest carry the new fields at zero.

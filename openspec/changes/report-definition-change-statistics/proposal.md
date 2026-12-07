# Change: Report style and list-level definition changes in comparison statistics

## Why

Issue #1703: when the only difference between two documents is a style definition (for example the `Normal` style's font size) or a list level's indent, the comparison publishes a correct redline. The styles or numbering part carries `w:pPrChange` / `w:rPrChange` records, written by `trackStyleDefinitionChanges` and `trackNumberingDefinitionChanges`. But every `CompareStats` field is zero, so a caller reading the stats (including the MCP `compare_documents` response) concludes that nothing changed. `formatChanges` counts direct formatting in the stories, and leaving definition records out of it is consistent with that meaning; the gap is that no field counts them.

## What Changes

- Add two additive fields to `CompareStats`:
  - `styleDefinitionChanges`: property-change records written into the styles part, one per paragraph- or run-property container of a style definition or of `w:docDefaults` whose formatting differs.
  - `numberingLevelChanges`: property-change records written into the numbering part, one per paragraph- or number-text run-property container of a list level whose formatting differs.
- Both are zero when format detection is off, and when no definition formatting differs.
- A record counts when the comparison writes it, including an original's own record carried over (with its author) so that Reject All still shows the original; a record already in the revised document that the comparison leaves alone does not count.
- `formatChanges` and every other existing field keep their meanings. No metric unit changes, so `atomMetricVersion` is unchanged.
- The MCP `compare_documents` tool and the `compare-two` CLI pass `result.stats` through; their descriptions name the new fields.

## Impact

- Affected specs: `docx-comparison`.
- Affected code: `packages/docx-compare/src/compare-types.ts`, `tagged/pipeline.ts`, `tagged/taggedTreeShadow.ts`, `tagged/styleDefinitionRevisions.ts`, `tagged/numberingDefinitionRevisions.ts`, `cli/compare-two.ts`, `packages/docx-mcp/src/tool_catalog.ts`, and tests in `docx-compare` and `docx-mcp`.
- docx-compare is pre-1.0; the change is additive.
- References: #1578 (style definition records), #1644 (list-level records), #1703.

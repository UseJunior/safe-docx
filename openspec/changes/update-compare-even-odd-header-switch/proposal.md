# Change: Publish a change of the even/odd page header switch, as Word does

## Why

`w:evenAndOddHeaders` (ECMA-376 Part 1 §17.10.1) decides whether even pages
show the even header and footer. It lives in the settings part, which has no
revision markup, so no redline can carry a change of it. The comparison kept
the revised value and judged Reject All under it, so it refused every
revision that turned even pages on or off and moved an even page onto another
story: 13 neurotic_docx_bench pairs (#1665, #1678).

Word publishes such a comparison. Word for Mac 16.115.3
(`scripts/oracle/word/evidence/issue-1665-word-16.115.3.json`) keeps the switch
on when either document has it on and tracks the even header text as inserted
(switch turned on) or deleted (switch turned off). Word's own Reject All of a
switch turned on, and Accept All of a switch turned off, then show the even
header on even pages where the source document showed the default one: Word
cannot undo the setting either.

## What Changes

- Before anything else reads the inputs, the comparison turns
  `w:evenAndOddHeaders` on in the input that has it off, when the other input
  has it on (`evenAndOddHeadersAlignment.ts`). Every slot is then compared
  under the switch the redline carries: even stories pair by slot, and a story
  on one side only is tracked as a whole insertion or deletion (#1455).
- The switch change is reported as one `unrepresentedChanges` entry with scope
  `settings`, kind `added` (turned on) or `removed` (turned off), and a
  generic `setting` object: the setting's qualified `name`
  (`w:evenAndOddHeaders`), its `partPath`, and an optional `projection` whose
  display differs from its source document (Reject All for on, Accept All for
  off). #1697 is expected to reuse the shape for other settings. `warnings`
  and the WARNING in the message follow.
- Every reader finds the settings part through the main document's
  relationship (`settingsPart.ts`), so the switch the comparison writes is the
  one every page check reads; a part no relationship selects is not the
  document's settings. The inserted switch keeps the `CT_Settings` sequence
  around `mc:AlternateContent` and other wrappers at any depth; a wrapped
  switch, or a wrapper straddling the switch's position, is refused with a
  diagnostic naming it.
- The publication checks are unchanged: they compare each projection against
  its source document read under the published switch, so exactly the even
  pages the switch moves are excused, and every other page, each story's text
  and the first-page slots are still verified.
- `assertComparisonRevisionFidelity` reads both inputs under the published
  switch too.
- `compare_documents` documents the new scope.

## Impact

- Affected specs: docx-comparison (new requirement; the section-aligned
  pairing requirement drops SDX-CMP-SLOTPAIR-04 and -05, whose cases the new
  scenarios cover with the new outcome).
- Affected code: `packages/docx-compare/src/tagged/evenAndOddHeadersAlignment.ts`,
  `pipeline.ts`, `index.ts`, `compare-types.ts`,
  `unrepresented-change-warnings.ts`; `packages/docx-mcp/src/tool_catalog.ts`.
- Behavior change: a revision that turns different even pages on now tracks
  a new even story as inserted, instead of redlining it against the default
  story the original showed on even pages (former SDX-CMP-SLOTPAIR-04), and a
  revision that turns them off tracks the original even story as deleted
  instead of refusing or listing it (former SDX-CMP-SLOTPAIR-05, #1678).

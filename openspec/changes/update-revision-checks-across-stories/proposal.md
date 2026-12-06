# Change: Check every story accept/reject resolves in has_tracked_changes and extract_revisions

## Why
`has_tracked_changes` and `extract_revisions` read only the document body
(#1643). `accept_changes` and `reject_changes` also resolve the header and
footer parts a section selects (#1005), footnotes, endnotes, comments and the
glossary, plus the property-change records of the style definitions (#1635)
and numbering levels (#1644). Comparison records header/footer and definition
changes, so a redline whose only difference is a changed footer was reported
as having no tracked changes, and a caller that checks before accepting or
rejecting skipped a document that had revisions.

## What Changes
- Both tools inspect every content story the accept/reject sweep visits,
  taken from docx-core's own story enumeration, and report the parts they
  checked (`parts_checked`). `scope` becomes `all_stories` (was
  `document_body`). Existing counts (`marker_stats`, `total_changes`) now
  cover all checked stories.
- Both tools cover every revision kind accept/reject resolve. Revisions that
  sit outside a paragraph (cell insertions, deletions, merges and property
  changes; table property and grid changes; row property exceptions;
  body-level section property changes; block-level insertion, deletion and
  move wrappers; custom XML range revisions) were
  invisible to both tools even in the body; `extract_revisions` now reports
  them as `cell`, `table`, `row`, `section`, `block` and `range` records, and
  `has_tracked_changes` counts them. A custom XML range that crosses
  structure stays visible even though accept/reject leave it in place.
- A paragraph holding a text box no longer reports the text box's
  revisions a second time; each revision belongs to its nearest paragraph,
  table, row or cell.
- Every `extract_revisions` record names its `part` and `story` (`body`,
  `header`, `footer`, `footnote`, `endnote`, `comment`, `glossary`). A
  side-story paragraph the session has not indexed reports `para_id: null`.
- Definition-part records (style definitions, numbering levels) are excluded
  by default, because definition edits are usually formatting noise, and
  included when the caller passes `include_definition_changes: true`
  (`scope: all_stories_and_definitions`). When excluded, the response lists
  the definition parts not checked and how many records were skipped
  (`definition_parts_not_checked`, `definition_changes_skipped`), so `false`
  cannot be read as "the package has no revisions". Included definition
  records are `scope: "definition"` records describing the style or level
  revised.
- `has_tracked_changes` adds `parts_with_changes` (per-part marker totals).

## Impact
- Affected specs: mcp-server
- Affected code: `packages/docx-mcp/src/tools/has_tracked_changes.ts`,
  `packages/docx-mcp/src/tools/extract_revisions.ts`,
  `packages/docx-mcp/src/tools/revision_scope.ts`,
  `packages/docx-core/src/primitives/extract_revisions.ts`,
  `packages/docx-core/src/primitives/style_revisions.ts`,
  `packages/docx-core/src/primitives/document.ts` (two read-only accessors)

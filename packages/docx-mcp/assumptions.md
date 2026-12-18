# MCP runtime assumptions

| Behavior | Executable evidence |
| --- | --- |
| Layout edits preserve text, anchors, and unaffected formatting. Invalid selectors fail before mutation. | [Layout controls](src/tools/add_safe_docx_layout_format_controls.test.ts), [selector validation](src/tools/format_layout.validation.test.ts), and [paragraph properties](src/tools/format_layout_paragraph_properties.test.ts) |
| Opening and saving an unchanged DOCX preserve its content and package structure. | [Round-trip fidelity](src/tools/round_trip_fidelity.test.ts) |
| Failed mutations leave the session in its prior state. Concurrent tool calls and cleanup preserve consistent session state. | [Mutation transactions](src/session/mutation_transaction.test.ts), [concurrent resolution](src/tools/session_resolution_concurrency.test.ts), and [session cleanup](src/session/session_cleanup_bounds.test.ts) |
| Path policy applies to links and resolved paths. Archive checks bound malformed inputs before processing them. | [Symlink boundaries](src/tools/path_policy_symlink_bounds.test.ts), [archive guard](src/tools/docx_archive_guard.test.ts), and [archive limits](src/tools/archive_guard_limits.test.ts) |
| The document tools use stable anchors and report changes at the supported revision boundaries. | [Core bookmarks](../docx-core/src/primitives/bookmarks.test.ts), [publication verification](docs/save-publication.md), and the [tool reference](docs/tool-reference.generated.md) |

For a reader smoke test after a layout change, open a representative DOCX with
body text and a table. Record its paragraph IDs, apply spacing, row-height, and
cell-padding edits, then inspect the saved file in the target editor. Confirm
that the text and IDs are unchanged and the requested layout is visible. Use
the [trust and conformance guide](../../docs/trust-and-conformance.md) for
reader evidence boundaries.

The [historical verification table](https://github.com/UseJunior/safe-docx/blob/b28c8e6b7753836a844defae47a83ae2d4fd3335/packages/docx-mcp/assumptions.md)
remains available in Git.

# Supported Revisionable AI Editing Surface

This document defines the contract surface for the umbrella tracked-changes architecture in [#118](https://github.com/UseJunior/safe-docx/issues/118). It records which `@usejunior/docx-core` primitives and `@usejunior/docx-mcp` tools belong to the native OOXML revision guarantee, which ones fall under the separate package-mutation contract, and which files are internal/read-only helpers outside that contract. As stated in [#118](https://github.com/UseJunior/safe-docx/issues/118):

> For the supported revisionable AI editing surface, SafeDocX preserves first-class OOXML revision provenance at write time, validates AI-emitted revisions before they land, and supports selective accept/reject of the AI actor without re-diffing the whole document. Whole-document comparison remains available as an opt-in redlining tool but is removed from the default finalization path. Package-level mutations that have no native revision wrapper (theme replacement, side-part creation, relationship rewrites, content-type updates) are explicitly out of scope for this guarantee and are described to users under a separate contract.

Issue [#119](https://github.com/UseJunior/safe-docx/issues/119) ratifies the inventory below. The tables describe the intended contract surface, even where current implementation paths still mutate OOXML directly and therefore need follow-on canonical tracked-change emission work in [#120](https://github.com/UseJunior/safe-docx/issues/120).

## Table A: Revisionable surface

The "OOXML revision element" column uses ECMA-376 element names from the tracked-change vocabulary: `w:ins`, `w:del`, `w:moveFrom`, `w:moveTo`, `w:moveFromRangeStart`, `w:moveFromRangeEnd`, `w:moveToRangeStart`, `w:moveToRangeEnd`, `w:pPrChange`, `w:rPrChange`, `w:sectPrChange`, `w:tblPrChange`, `w:tblPrExChange`, `w:tblGridChange`, `w:trPrChange`, `w:tcPrChange`, `w:cellIns`, `w:cellDel`, `w:cellMerge`, and `w:numberingChange`. The current repo surface only exercises a subset of that list today.

| Primitive / tool | Source path | OOXML revision element | Notes |
| --- | --- | --- | --- |
| `text.ts` — `replaceParagraphTextRange` | `packages/docx-core/src/primitives/text.ts` | `w:ins`, `w:del`, paragraph-mark `w:pPr/w:rPr/w:del`, `w:rPrChange` | Run-level text replacement emits insertion/deletion wrappers, full-paragraph tracked deletion marks the paragraph break so acceptance removes the emptied paragraph, and formatting-aware replacements record the prior run properties with `w:rPrChange`. Explicit emphasis sets omitted toggles off. The optional reference guard refuses a live note anchor inside the edit before emitting revisions. **Verified by [120.8] (#143), #173, and #741 canonical-emission regressions.** |
| `text.ts` — `formatTrackedInsertionTextRange` | `packages/docx-core/src/primitives/text.ts` | `w:rPrChange` | Formatting-only edit of text that is already a tracked insertion (for example a row inserted under `w:trPr/w:ins`). Splits runs at the range edges and records the prior run properties with `w:rPrChange` inside the existing `w:ins`, with no delete and re-insert, so selective accept/reject stays resolvable. A same-author `w:rPrChange` is reused (and dropped when the edit reverts it); edits touch only live `w:rPr` children, never the snapshot. Declines (no mutation) when any run is outside `w:ins`, in a field result, holds non-text content, or carries another author's `w:rPrChange`. **Verified by #1225 regressions.** |
| `layout.ts` — `setParagraphSpacing` | `packages/docx-core/src/primitives/layout.ts` | `w:pPrChange` | Paragraph spacing mutations change paragraph properties, not spacer-paragraph structure. **Verified by [120.8] (#143) regression test.** |
| `layout.ts` — `setTableRowHeight` | `packages/docx-core/src/primitives/layout.ts` | `w:trPrChange` | Row geometry changes belong under row-property revisions. **Verified by [120.8] (#143) regression test.** |
| `layout.ts` — `setTableCellPadding` | `packages/docx-core/src/primitives/layout.ts` | `w:tcPrChange` | Cell padding changes belong under cell-property revisions. **Verified by [120.8] (#143) regression test.** |
| `table_rows.ts` — `insertTableRow`, `deleteTableRow` | `packages/docx-core/src/primitives/table_rows.ts` | `w:ins`, `w:del` row markers plus paragraph-mark and run-content revisions in comparison-derived output | Bounded whole-row topology changes for simple rectangular body tables. The primitives enforce grid, merge, nesting, revision, and final-row constraints; canonical Markdoc exposes them, while MCP row editing remains unsupported. **Verified by the #1001 structural primitive regressions and #998 Markdoc/comparison projection regressions.** |
| `paragraph_numbering.ts` — `setDirectParagraphNumbering` | `packages/docx-core/src/primitives/paragraph_numbering.ts` | `w:pPrChange` | Direct `w:numPr` assignment, replacement, and removal preserve the prior paragraph properties under a native property-change revision. **Verified by the #653 canonical-emission regression test.** |
| `sections.ts` — `setSectionPageNumberStart`, `updateSectionProperties`, `insertSectionBreak` | `packages/docx-core/src/primitives/sections.ts` | `w:ins` paragraph mark, `w:sectPrChange` | DOCX section page-number/page-setup mutations and anchored section splitting preserve unrelated section properties and header/footer bindings. Inserted topology is reviewable as a dedicated boundary paragraph; following-section overrides atomically capture the prior `w:sectPr`. **Verified by the #654 canonical-emission and accept/reject tests.** |
| `comments.ts` — `addComment` | `packages/docx-core/src/primitives/comments.ts` | `w:ins` | Only the body-story `w:commentReference` run is wrapped in `w:ins`; range markers and root-comment text in `comments.xml` are not revision-wrapped. Comment body text, author metadata, and package bootstrap are listed in Table B. **Verified by [120.8] (#143) regression test.** |
| `comments.ts` — `addCommentReply` | `packages/docx-core/src/primitives/comments.ts` | `w:ins` | Only the reply's `w:commentReference` run, placed after the last reference of its thread, is wrapped in `w:ins`. Word drops a reply without that reference. A comment that the reply answers and that has no reference gets one in the same way. Replies get no range markers. Reply text, thread link and author metadata are listed in Table B. |
| `comments.ts` — `deleteComment` | `packages/docx-core/src/primitives/comments.ts` | `w:del` | Only the removed body-story `w:commentReference` run is wrapped in `w:del`; range markers are removed structurally, and comment/reply text removal from `comments.xml` is a Table B side-part mutation. `commentsExtended.xml` cleanup is also the Table B companion. **Verified by [120.8] (#143) regression test.** |
| `footnotes.ts` — `addFootnote` | `packages/docx-core/src/primitives/footnotes.ts` | `w:ins` | The inserted `w:footnoteReference` in the body story and the new footnote text both belong to the revisionable surface. Companion package bootstrap is listed in Table B. **Verified by [120.8] (#143) regression test.** |
| `footnotes.ts` — `updateFootnoteText` | `packages/docx-core/src/primitives/footnotes.ts` | `w:ins`, `w:del` | Updating note text is a content revision inside the footnote body. **Verified by [120.8] (#143) regression test.** |
| `footnotes.ts` — `deleteFootnote` | `packages/docx-core/src/primitives/footnotes.ts` | `w:del` | Deleting a note removes both the body reference and the note text. **Verified by [120.8] (#143) regression test.** |
| `replace_text` | `packages/docx-mcp/src/tools/replace_text.ts` | `w:ins`, `w:del`, `w:rPrChange` | MCP wrapper over `text.ts`; the supported contract is native tracked insertion/deletion plus any explicit inline formatting deltas. DOCX body replacements support explicit emphasis and the note reference guard, including in batch steps. A formatting-only markup replacement (same visible text) over tracked-inserted runs routes through `formatTrackedInsertionTextRange` and emits only `w:rPrChange` (#1225). **Verified by [120.8] (#143) regression test.** |
| `insert_paragraph` | `packages/docx-mcp/src/tools/insert_paragraph.ts` | `w:ins`, `w:pPrChange`, `w:rPrChange` | Paragraph insertion is body-content creation. Paragraph/run formatting inherited from `style_source_id` stays inside the revisionable surface. **Verified by [120.8] (#143) regression test.** |
| `batch_edit` | `packages/docx-mcp/src/tools/batch_edit.ts` | `w:ins`, `w:del`, `w:pPrChange`, `w:rPrChange` | Batch execution is only an orchestrator, but every applied step delegates to revisionable body-edit primitives. **Verified by [120.8] (#143) regression test.** |
| `clear_formatting` | `packages/docx-mcp/src/tools/clear_formatting.ts` | `w:rPrChange` | Run-property clearing is a run formatting revision, not a package mutation. **Verified by [120.8] (#143) regression test.** |
| `format_layout` | `packages/docx-mcp/src/tools/format_layout.ts` | `w:pPrChange`, `w:trPrChange`, `w:tcPrChange` | Deterministic OOXML geometry edits belong under native property-change revisions. **Verified by [120.8] (#143) regression test.** |
| `format_numbering` | `packages/docx-mcp/src/tools/format_numbering.ts` | `w:pPrChange` | DOCX-only direct paragraph numbering changes delegate to the canonical numbering primitive and retain the previous `w:numPr` in tracked output. **Verified by the #653 canonical-emission MCP regression test.** |
| `replace_text` / `insert_paragraph` on a header/footer paragraph | `packages/docx-mcp/src/tools/header_footer_edit.ts` | `w:ins`, `w:del` | A paragraph id from `get_headers_footers` routes the edit to the selected header/footer part; in a tracked session the change is written in that part (#1051). Plain text only. |
| `set_header_footer` (section reference) | `packages/docx-mcp/src/tools/set_header_footer.ts` | `w:sectPrChange` | Each changed `w:sectPr` (the target section and any pinned following section) retains its prior properties in tracked output (#1052). |
| `format_section` | `packages/docx-mcp/src/tools/format_section.ts` | `w:sectPrChange` | DOCX-only page-number, page-size/orientation, and margin updates delegate to one atomic section primitive and retain the prior `w:sectPr` in tracked output. **Verified by the #654 canonical-emission MCP regression tests.** |
| `insert_section_break` | `packages/docx-mcp/src/tools/insert_section_break.ts` | `w:ins` paragraph mark, optional `w:sectPrChange` | DOCX-only anchored section splitting preserves page setup and relationship references, projects shifted section indexes, and restores original topology on reject. **Verified by the #654 MCP and core accept/reject tests.** |
| `add_comment` | `packages/docx-mcp/src/tools/add_comment.ts` | `w:ins` | Both modes wrap only the body-story `w:commentReference` run in `w:ins`; range markers and comment text in `comments.xml` are not revision-wrapped. Missing comment infrastructure is also a Table B companion. **Verified by [120.8] (#143) regression test.** |
| `delete_comment` | `packages/docx-mcp/src/tools/delete_comment.ts` | `w:del` | Comment deletion wraps only the removed body-story `w:commentReference` run in `w:del`; range markers and `comments.xml` comment/reply text are removed as Table B side-part/structural mutations. `commentsExtended.xml` cleanup is the Table B companion. **Verified by [120.8] (#143) regression test.** |
| `add_footnote` | `packages/docx-mcp/src/tools/add_footnote.ts` | `w:ins` | Footnote reference insertion and note-body creation are revisionable content. Missing footnote infrastructure is the Table B companion. **Verified by [120.8] (#143) regression test.** |
| `update_footnote` | `packages/docx-mcp/src/tools/update_footnote.ts` | `w:ins`, `w:del` | Note text replacement belongs inside the revisionable surface. **Verified by [120.8] (#143) regression test.** |
| `delete_footnote` | `packages/docx-mcp/src/tools/delete_footnote.ts` | `w:del` | Footnote deletion removes both reference and note text. **Verified by [120.8] (#143) regression test.** |
| `compare_documents` | `packages/docx-mcp/src/tools/compare_documents.ts` | `w:ins`, `w:del`, `w:moveFrom`, `w:moveTo`, `w:moveFromRangeStart`/`End`, `w:moveToRangeStart`/`End`, `w:pPrChange`, `w:rPrChange` | Opt-in whole-document redlining tool. The atomizer engine runs move detection and format detection, so the actual emission set is broader than `w:ins`/`w:del`. Comparison-time emission, not write-time. `#118` removes it from the default finalization path for supported AI edits but leaves it available as a legacy redlining tier. |
| `save` (tracked branch) | `packages/docx-mcp/src/tools/save.ts` | Existing session-authored `w:ins`, `w:del`, `w:pPrChange`, `w:rPrChange`, and other write-time revision markup emitted by revisionable edit primitives | Only the tracked-output branch belongs here. It serializes the session's write-time revision markup directly and reports `tracked_changes_source: "write-time"`; it no longer derives default tracked output by delegating to `compareDocuments(...)`. Clean-only save serializes the accepted document state. |

## Table B: Package-level (non-revisionable) mutations

Use the alternate contract below whenever a primitive/tool mutates relationships, content types, or non-body companion parts that have no native OOXML revision wrapper.

| Primitive / tool | Source path | What it mutates | Alternate contract |
| --- | --- | --- | --- |
| `comments.ts` — `bootstrapCommentParts` | `packages/docx-core/src/primitives/comments.ts` | Creates `word/comments.xml`, `word/commentsExtended.xml`, and `word/people.xml`; updates `word/_rels/document.xml.rels`; updates `[Content_Types].xml`. Companion body-story `w:commentReference` rows are in Table A. | Recorded in the session's non-revision change manifest (per #122) and surfaced in the save report. Not wrapped in OOXML revision markup. |
| `comments.ts` — comment side parts (`addComment`, `deleteComment`) | `packages/docx-core/src/primitives/comments.ts` | Adds/removes root comment body text in `comments.xml`, maintains the `commentsExtended.xml` reply graph, and records `people.xml` author metadata that Word needs for comments and threaded replies. `addComment` always writes author metadata to `people.xml`, even for root comments without a thread. Companion body-story `w:commentReference` rows are in Table A. | Recorded in the session's non-revision change manifest (per #122) and surfaced in the save report. Not wrapped in OOXML revision markup. |
| `comments.ts` — `addCommentReply` | `packages/docx-core/src/primitives/comments.ts` | Adds reply content to `comments.xml`, links reply metadata in `commentsExtended.xml`, and records author metadata in `people.xml`. Replaces paragraph ids of the answered thread that are outside the range Word accepts, in both comment parts. The companion body-story `w:commentReference` row is in Table A. | Recorded in the session's non-revision change manifest (per #122) and surfaced in the save report. Not wrapped in OOXML revision markup. |
| `footnotes.ts` — `bootstrapFootnoteParts` | `packages/docx-core/src/primitives/footnotes.ts` | Creates `word/footnotes.xml`; updates `word/_rels/document.xml.rels`; updates `[Content_Types].xml`. Companion reference/note-text rows are in Table A. | Recorded in the session's non-revision change manifest (per #122) and surfaced in the save report. Not wrapped in OOXML revision markup. |
| `add_comment` | `packages/docx-mcp/src/tools/add_comment.ts` | Adds root comment body text to `comments.xml` and always writes author metadata to `people.xml`. May also trigger comment-part bootstrap (`comments.xml`, `commentsExtended.xml`, relationships, content types) when the package lacks comment infrastructure, and writes to `commentsExtended.xml` for threaded replies. Companion body-story `w:commentReference` row is in Table A. | Recorded in the session's non-revision change manifest (per #122) and surfaced in the save report. Not wrapped in OOXML revision markup. |
| `delete_comment` | `packages/docx-mcp/src/tools/delete_comment.ts` | Removes comment/reply body text from `comments.xml` and threaded-comment companion metadata from `commentsExtended.xml` alongside the Table A body-story reference deletion. | Recorded in the session's non-revision change manifest (per #122) and surfaced in the save report. Not wrapped in OOXML revision markup. |
| `add_footnote` | `packages/docx-mcp/src/tools/add_footnote.ts` | May trigger footnote-part bootstrap and companion package registration when the document has no footnote infrastructure yet. Companion reference/text row is in Table A. | Recorded in the session's non-revision change manifest (per #122) and surfaced in the save report. Not wrapped in OOXML revision markup. |
| `document_properties.ts` — `setDocumentProperties` | `packages/docx-core/src/primitives/document_properties.ts` | Sets or removes named elements of the Core Properties part (`docProps/core.xml`) and the Extended File Properties part (`docProps/app.xml`), keeping every other element; when a part is missing and a value is set in it, creates the part, adds its package relationship to `_rels/.rels`, and adds its `[Content_Types].xml` override. OOXML has no tracked-change form for document properties. | The primitive itself records nothing; `set_document_properties` records each effective write in the session's non-revision change manifest. |
| `set_document_properties` | `packages/docx-mcp/src/tools/set_document_properties.ts` | Core and extended document properties from a closed set, through `setDocumentProperties` (see the row above). A write whose values already hold changes nothing and records nothing. | Recorded in the session's non-revision change manifest (per #122) and surfaced in the save report. Not wrapped in OOXML revision markup. |

| `header_footer.ts` — `setHeaderFooter` / `set_header_footer` | `packages/docx-core/src/primitives/header_footer.ts`, `packages/docx-mcp/src/tools/set_header_footer.ts` | Creates `word/headerN.xml` / `word/footerN.xml`, adds its `word/_rels/document.xml.rels` relationship and its `[Content_Types].xml` override. The section reference change is the Table A `w:sectPrChange` row. | Recorded in the session's non-revision change manifest (per #122) and surfaced in the save report. Not wrapped in OOXML revision markup. |

No current file under `packages/docx-core/src/primitives/*.ts` or `packages/docx-mcp/src/tools/*.ts` directly exposes theme replacement or image-part insertion. If those surfaces are added later, they belong in Table B unless OOXML supplies a first-class revision wrapper for that exact mutation. `core.xml` / `app.xml` metadata editing is the `set_document_properties` row above.

### Non-revision change manifest (implemented in [#122](https://github.com/UseJunior/safe-docx/issues/122))

Table B mutations are recorded in a per-session **non-revision change manifest**
(`DocxSession.nonRevisionManifest`, populated via `SessionManager.recordNonRevisionChange`).
Each entry is `{ tool, editRevision, parts, description }`, where `parts` names the
package parts mutated without a tracked-change wrapper. The `save` report surfaces
the manifest as `non_revision_changes` (omitted when empty), so package-level
mutations are accounted for alongside the tracked revisions list rather than
landing silently. The dual-surface tools that record entries are `add_comment`,
`delete_comment`, and `add_footnote`; the pure package-mutation tool
`set_document_properties` records one entry per effective write, and `set_header_footer` one entry per call that creates a part. The write surface of every tool is
classified programmatically in `packages/docx-mcp/src/tool_catalog.ts`
(`surface`: `revisionable` | `package-mutation` | `internal`, plus
`emitsNonRevisionChanges`).

### Accept/reject invariant coverage (implemented in [#124](https://github.com/UseJunior/safe-docx/issues/124))

Selective accept/reject ([#123](https://github.com/UseJunior/safe-docx/issues/123)) is exercised by a
mixed-author invariant corpus at
`packages/docx-core/src/integration/accept_reject_invariant_corpus.test.ts`. Each fixture carries an
AI-authored revision, a foreign (reviewer) revision, and one document feature; after `acceptAIEdits`
/ `rejectAIEdits` targeting the AI author the corpus asserts, per fixture, that **every** AI revision
was resolved (0 remain), that the foreign revisions are **byte-identical** — their serialized
subtrees, by author, are exactly equal (same set and count) before and after — that the feature is
preserved, that field structure stays balanced, and that the body passes structural lint.

| Feature / revision preserved | Accept | Reject |
| --- | --- | --- |
| `w:ins` / `w:del` (body) | ✅ | ✅ |
| `w:rPrChange` (foreign property change) | ✅ | ✅ |
| `w:sectPrChange` (foreign section-properties change) | ✅ | ✅ |
| `w:tcPrChange` (foreign table-cell-properties change) | ✅ | ✅ |
| Comment range markers (`w:commentRangeStart`/`End`) | ✅ | ✅ |
| Bookmarks (`_bk_*` internal + user) | ✅ | ✅ |
| Content controls (`w:sdt`) | ✅ | ✅ |
| Field codes (`w:fldChar` / `w:instrText`) | ✅ | ✅ |
| Numbering reference (`w:numPr`) | ✅ | ✅ |
| Paragraph / table styles (`w:pStyle`, table structure) | ✅ | ✅ |
| Footnotes — reviewer revision inside a note (side part) | ✅ | ✅ |
| Endnotes — reviewer revision inside a note (side part) | ✅ | ✅ |

`validateDocument` is **body-level structural lint** (bookmark pairing, tracked-change wrapper
attributes, `w:fldChar` begin/end balance) — it is the CI assertion that the sweep did not corrupt the
body, **not** a guarantee that Word/LibreOffice will open the file without recovery. Representative
accepted fixtures (bookmarks, field codes) were additionally opened in **LibreOffice 25.8 headless**
locally (`soffice --convert-to pdf`, no recovery prompt); Word round-trip is manual/pending.

**Scope.** accept/reject resolves `w:ins`, `w:del`, `w:moveFrom`/`w:moveTo`, and the property changes
`w:rPrChange`/`w:pPrChange`/`w:sectPrChange`/`w:tblPrChange`/`w:trPrChange`/`w:tcPrChange`. Move range
markers are removed, but wrapper-to-range identity semantics are not proven. Cell-topology,
table-grid/exception, and numbering revisions (`w:cellIns`/`w:cellDel`/`w:cellMerge`/
`w:tblGridChange`/`w:tblPrExChange`/`w:numberingChange`) are **not** resolved by the engine; custom XML
revision ranges are preserved but not interpreted. The package sweep reads `document.xml`,
selected header/footer parts resolved through section relationships, `footnotes.xml`,
`endnotes.xml`, `comments.xml`, and `glossary/document.xml`. In `styles.xml` it resolves only the
property changes (`w:pPrChange`/`w:rPrChange`/`w:trPrChange`/`w:tcPrChange`) under a style
definition, a table-style conditional override, or the document defaults, which is how comparison
records a changed style definition. In `numbering.xml` it resolves only the `w:pPrChange`/`w:rPrChange`
in a numbering level's `w:pPr`/`w:rPr` (a level of an abstract definition or of a level override),
which is how comparison records a changed list-level indent or number-text formatting; the rest of a
list definition has no revision record, and comparison lists such changes in `unrepresentedChanges`
(scope `numbering`). Unselected orphan header/footer parts remain
preservation-only, as do relationships and content types. Markdoc authors bounded ordinary paragraph edits in existing selected stories but does
not create or rebind their package parts.
Comparison authors ordinary insertion/deletion and detected move wrappers in both in-place and rebuild
modes. Equal pre-existing advanced records have a separate reconstruction posture: sampled wrappers and
markers survive in-place, while rebuild resolves existing content wrappers and drops custom-XML and
proofing/extension markers. Namespace-equivalent WordprocessingML prefixes are canonicalized at the
comparison boundary; this does not amount to general XML canonicalization.
The machine-readable operation matrix and drift gate live at
`spec-compliance/manifests/ecma-376-advanced-revisions.json` and
`npm run check:advanced-revision-classification`.

## Internal / non-contract utilities

These files are intentionally outside the revisionable-surface contract. Some perform XML mutations (e.g., bookmark scaffolding, run normalization, style elevation) but those mutations are internal/non-AI-attributable rather than user-directed edits. Others consume or normalize existing tracked changes instead of creating them. Either way, none are part of the promised AI-authored revision contract.

### `docx-core` primitive files

- `accept_changes.ts` — tracked-change consumer that accepts existing `w:ins` / `w:del` / property-change markup in `document.xml` and supported side-story parts (`footnotes.xml`, `endnotes.xml`, `comments.xml`) instead of creating new AI-authored revisions.
- `accept_ai_edits.ts` — tracked-change consumer that selectively accepts/rejects existing revisions by id or author ([#123](https://github.com/UseJunior/safe-docx/issues/123)) and detects ambiguous overlaps; it resolves existing markup rather than originating AI-authored revisions, so it is not a write-time emission surface.
- `bookmarks.ts` — internal paragraph-bookmark scaffolding for stable selectors and anchor lookup, not user-visible AI content authorship.
- `document.ts` — `DocxDocument` facade that routes to lower-level primitives; the contract is defined at the delegated primitive level, not this wrapper.
- `document_view.ts` — read-only projection layer for toon/json/simple views, style discovery, and footnote marker display.
- `dom-helpers.ts` — generic DOM mutation helpers reused by other primitives, not a standalone AI edit surface.
- `errors.ts` — error taxonomy only.
- `extract_revisions.ts` — tracked-change reader that extracts existing revision metadata for reporting.
- `formatting_tags.ts` — rendering helper for inline formatting tags in previews and document views.
- `index.ts` — barrel export module re-exporting public primitive APIs; no logic of its own.
- `list_labels.ts` — text parser for list-label recognition.
- `matching.ts` — text matching and normalization utilities used to find paragraph/range anchors.
- `merge_runs.ts` — normalization helper that coalesces compatible runs; useful internally but not part of the promised AI-authored revision contract.
- `namespaces.ts` — OOXML namespace constants only.
- `numbering.ts` — read-only numbering model parser and label formatter.
- `prevent_double_elevation.ts` — internal style-normalization helper for reference styles, not a user-directed AI mutation contract.
- `reject_changes.ts` — tracked-change consumer that rejects existing revisions in `document.xml` and supported side-story parts (`footnotes.xml`, `endnotes.xml`, `comments.xml`) instead of creating new ones.
- `relationships.ts` — read-only relationship parser.
- `semantic_tags.ts` — string-level inline-tag helpers.
- `simplify_redlines.ts` — post-processing helper that simplifies existing tracked-change markup instead of originating it.
- `styles.ts` — read-only style model parser and formatting extractor.
- `tables.ts` — read-only table extraction helpers.
- `validate_document.ts` — validator over existing OOXML and tracked-change markup.
- `xml.ts` — XML parse/serialize helpers.
- `zip.ts` — DOCX zip I/O abstraction.

### `docx-mcp` read-only, orchestration, and session files

- `accept_changes.ts` — MCP wrapper that consumes existing tracked changes by accepting them.
- `accept_ai_edits.ts` — MCP wrapper that selectively accepts existing tracked changes by revision id or author ([#123](https://github.com/UseJunior/safe-docx/issues/123)); a consumer, not a write-time revision emitter.
- `reject_ai_edits.ts` — MCP wrapper that selectively rejects existing tracked changes by revision id or author; symmetric consumer to `accept_ai_edits.ts`.
- `close_file.ts` — session lifecycle control only.
- `comparison_defaults.ts` — comparison configuration constant, not an MCP mutation surface by itself.
- `docx_archive_guard.ts` — archive safety validator that checks zip bomb and entry-size limits before load.
- `extract_revisions.ts` — MCP wrapper that reads existing revisions and returns structured JSON.
- `get_comments.ts` — read-only comment tree retrieval.
- `get_file_status.ts` — session/document metadata only.
- `get_footnotes.ts` — read-only footnote retrieval.
- `grep.ts` — read/search tool with no mutation behavior.
- `has_tracked_changes.ts` — tracked-change presence detector over existing OOXML.
- `open_document.ts` — session/bootstrap entrypoint that opens a document and reports available tools.
- `pagination.ts` — token-budget estimation and pagination math only.
- `path_policy.ts` — filesystem policy enforcement only.
- `preview.ts` — result/error preview helpers only.
- `provider_guard.ts` — tool-availability guard for Google Docs compatibility.
- `read_file.ts` — read-only renderer for toon/simple/json document views.
- `session_resolution.ts` — path/session resolution and document loading helpers.
- `tag_parser.ts` — inline tag parser used before edit primitives run.
- `types.ts` — MCP response helpers only.

## Open sub-decision: AI author identity

Issue [#119](https://github.com/UseJunior/safe-docx/issues/119) ratifies the supported surface, but it does not settle the `w:author` strategy. The repo currently already shows divergent author defaults (`"Comparison"` in the atomizer comparison pipeline and `tracked_changes_author ?? author ?? "Safe-Docx"` in `save.ts`), which is exactly why the contract should stay explicit here.

**Deferred decision:** choose between a single fixed `w:author="SafeDocX"` actor and a per-MCP-client identity scheme. Resolution is deferred until [#123](https://github.com/UseJunior/safe-docx/issues/123) lands selective accept/reject, where revision-id remains the correctness key and `w:author` remains display metadata.

## Cross-references

- Umbrella: [#118](https://github.com/UseJunior/safe-docx/issues/118)
- This issue: [#119](https://github.com/UseJunior/safe-docx/issues/119)
- Canonical emission: [#120](https://github.com/UseJunior/safe-docx/issues/120)
- Validator: [#121](https://github.com/UseJunior/safe-docx/issues/121)
- Forbid untracked: [#122](https://github.com/UseJunior/safe-docx/issues/122)
- Selective accept: [#123](https://github.com/UseJunior/safe-docx/issues/123)
- Invariant corpus: [#124](https://github.com/UseJunior/safe-docx/issues/124)
- Mixed-author corpus: [#125](https://github.com/UseJunior/safe-docx/issues/125)

## Appendix A: Coverage index

This appendix is deliberately mechanical. It makes it easy to audit that every non-test primitive file and every non-test MCP tool file has been classified somewhere in this document, even when the operative contract row lives in Table A or Table B instead of the utility section.

### `packages/docx-core/src/primitives`

- `accept_changes.ts` — Internal / non-contract utilities
- `accept_ai_edits.ts` — Internal / non-contract utilities
- `bookmarks.ts` — Internal / non-contract utilities
- `comments.ts` — Table A and Table B
- `document.ts` — Internal / non-contract utilities
- `document_properties.ts` — Table B
- `document_view.ts` — Internal / non-contract utilities
- `dom-helpers.ts` — Internal / non-contract utilities
- `errors.ts` — Internal / non-contract utilities
- `extract_revisions.ts` — Internal / non-contract utilities
- `footnotes.ts` — Table A and Table B
- `formatting_tags.ts` — Internal / non-contract utilities
- `index.ts` — Internal / non-contract utilities
- `layout.ts` — Table A
- `list_labels.ts` — Internal / non-contract utilities
- `matching.ts` — Internal / non-contract utilities
- `merge_runs.ts` — Internal / non-contract utilities
- `namespaces.ts` — Internal / non-contract utilities
- `numbering.ts` — Internal / non-contract utilities
- `paragraph_numbering.ts` — Table A
- `sections.ts` — Table A
- `prevent_double_elevation.ts` — Internal / non-contract utilities
- `reject_changes.ts` — Internal / non-contract utilities
- `relationships.ts` — Internal / non-contract utilities
- `semantic_tags.ts` — Internal / non-contract utilities
- `simplify_redlines.ts` — Internal / non-contract utilities
- `styles.ts` — Internal / non-contract utilities
- `tables.ts` — Internal / non-contract utilities
- `text.ts` — Table A
- `validate_document.ts` — Internal / non-contract utilities
- `xml.ts` — Internal / non-contract utilities
- `zip.ts` — Internal / non-contract utilities

### `packages/docx-mcp/src/tools`

- `accept_changes.ts` — Internal / non-contract utilities
- `accept_ai_edits.ts` — Internal / non-contract utilities
- `add_comment.ts` — Table A and Table B
- `add_footnote.ts` — Table A and Table B
- `batch_edit.ts` — Table A
- `clear_formatting.ts` — Table A
- `close_file.ts` — Internal / non-contract utilities
- `compare_documents.ts` — Table A
- `comparison_defaults.ts` — Internal / non-contract utilities
- `delete_comment.ts` — Table A and Table B
- `delete_footnote.ts` — Table A
- `docx_archive_guard.ts` — Internal / non-contract utilities
- `extract_revisions.ts` — Internal / non-contract utilities
- `format_layout.ts` — Table A
- `format_numbering.ts` — Table A
- `format_section.ts` — Table A
- `insert_section_break.ts` — Table A
- `get_headers_footers.ts` — Internal / non-contract utilities
- `get_sections.ts` — Internal / non-contract utilities
- `header_footer_edit.ts` — Table A
- `get_document_properties.ts` — Internal / non-contract utilities
- `get_comments.ts` — Internal / non-contract utilities
- `get_file_status.ts` — Internal / non-contract utilities
- `get_footnotes.ts` — Internal / non-contract utilities
- `grep.ts` — Internal / non-contract utilities
- `has_tracked_changes.ts` — Internal / non-contract utilities
- `insert_paragraph.ts` — Table A
- `open_document.ts` — Internal / non-contract utilities
- `pagination.ts` — Internal / non-contract utilities
- `path_policy.ts` — Internal / non-contract utilities
- `preview.ts` — Internal / non-contract utilities
- `provider_guard.ts` — Internal / non-contract utilities
- `read_file.ts` — Internal / non-contract utilities
- `reject_ai_edits.ts` — Internal / non-contract utilities
- `replace_text.ts` — Table A
- `save.ts` — Table A
- `session_resolution.ts` — Internal / non-contract utilities
- `set_document_properties.ts` — Table B
- `set_header_footer.ts` — Table A + Table B
- `tag_parser.ts` — Internal / non-contract utilities
- `types.ts` — Internal / non-contract utilities
- `update_footnote.ts` — Table A

## Appendix B: Canonical revision elements not yet directly surfaced by a dedicated file

These ECMA-376 elements stay in the canonical vocabulary even though the current repo snapshot does not expose a dedicated primitive or MCP tool file for each one yet.

- `w:moveFrom`, `w:moveTo`, `w:moveFromRangeStart`, `w:moveFromRangeEnd`, `w:moveToRangeStart`, and `w:moveToRangeEnd` — no dedicated move primitive is surfaced today.
- `w:tblPrChange`, `w:tblPrExChange`, and `w:tblGridChange` — no dedicated table-wide property/grid mutation file is surfaced today.
- `w:cellIns`, `w:cellDel`, and `w:cellMerge` — no dedicated cell-topology mutation file is surfaced today.
- `w:numberingChange` — no dedicated numbering mutation file is surfaced today.
- `w:rPrChange` and `w:pPrChange` already apply to accept/reject flow as well as live AI formatting/property edits.
- `compare_documents.ts` remains the opt-in comparison-time reconstruction surface. The default `save` tracked-output path serializes write-time revision markup directly, so supported AI edits no longer rely on comparison-time reconstruction during finalization.

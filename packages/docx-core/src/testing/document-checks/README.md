# Document checks

Three checks that take any Word document's bytes and report one result each.
They run over every Word document in the repository on each docx-core test
run (`src/integration/document-checks.test.ts`) and over the external
test-document set with `scripts/run_document_checks.ts`.

## The three checks

1. **Round trip.** Load the document, save it with no edits
   (`toBuffer({ cleanBookmarks: true, minimalReserialization: true })`, the
   options the MCP `save` tool uses for a clean save), and compare the two
   packages. It passes when both have the same parts, every non-XML part is
   byte-identical and every XML part is equal after parsing: names compare by
   namespace URI and local name, attributes as an unordered set, text exactly;
   namespace declarations and the XML declaration are ignored. Any difference
   an unedited save may make belongs in `ALLOWED_ROUND_TRIP_DIFFERENCES` in
   `round-trip-check.ts` with its reason. The list is empty today.
2. **Accept all.** The harness reads the untouched document with its own
   reader, keeping inserted text and dropping deleted text. The product then
   accepts every change (`DocxDocument.acceptChanges()`), saves, and the
   harness reads the result as it stands, counting deleted text too. The texts
   must be equal per story, and none of the tracked-change elements accept
   resolves may remain.
3. **Reject all.** The same with the opposite reading and `rejectChanges()`.

Stories compared: the main document, each header and footer a section
references, footnotes, endnotes, comments and the glossary document — the
parts the product's accept and reject document as covered.

## Outcomes

| status | meaning | stable fields |
|---|---|---|
| `pass` | the property holds | `status` |
| `fail` | the property does not hold | `status`, `reason` |
| `refused` | the product declined with a coded or typed error | `status`, `code` |
| `error` | the product (or the harness reader) threw an uncoded error | `status`, `errorName` |
| `not-applicable` | a format the DOCX checks do not target (`.odt`) | `status`, `reason` |
| `timeout` | the runner's watchdog killed the document's process | `status` |

`detail` and `message` are for people and are not stored. Failure reasons:

- Round trip: `parts-added`, `parts-removed`, `binary-part-changed`,
  `xml-part-changed`, `reload-failed`.
- Accept all / reject all, first that applies: `text-differs`,
  `paragraph-boundaries-differ`, `story-set-differs`,
  `revision-markup-remains`.

An `errorName` starting `HarnessRead:` means the product produced or accepted
bytes the harness's own reader could not read.

## Reading rules

The reader (`revision-reading.ts`) shares no code with accept or reject.

- Run text: `w:t`; `w:tab` is a tab, `w:br`/`w:cr` a line break,
  `w:noBreakHyphen` a hyphen. `w:instrText`/`w:delInstrText` never count.
  `w:delText` counts in the rejected and as-is readings.
- Accepted: content of `w:del` and `w:moveFrom` is dropped; `w:ins` and
  `w:moveTo` are kept. A paragraph whose mark is deleted or moved away merges
  with the next paragraph. A deleted row is dropped.
- Rejected: the mirror image.
- As-is: nothing is dropped and no paragraph merges.

Choices for constructs where the right reading is unclear. Each applies the
same way in all three readings, so it cannot create a difference on its own:

- Cell revisions (`w:cellIns`, `w:cellDel`, `w:cellMerge`): ignored; the cell's
  content reads normally.
- `w:numberingChange`, `w:tblGridChange` and every `*PrChange`: ignored for
  text (formatting only).
- `mc:AlternateContent`: only the first `mc:Choice` is read; `mc:Fallback` is
  ignored.
- Text boxes (`w:txbxContent`): skipped entirely.
- Structured document tags: `w:sdtContent` reads as ordinary content;
  `w:sdtPr`/`w:sdtEndPr` are skipped.
- Custom XML elements read as ordinary content; custom XML revision range
  markers are ignored.
- A paragraph-mark merge does not cross a table, a table cell, a footnote, an
  endnote or a comment: carried-over text ends there as its own paragraph.

## Documents

`document-set.ts` lists the in-repo roots (`IN_REPO_DOCUMENT_ROOTS`) and reads
the external set from `SAFE_DOCX_TEST_DOCUMENTS_DIR/manifest.json`. Documents
with the same SHA-256 run once. Fetch the external set with
`node scripts/fetch_test_documents.mjs`; its pin is `test-documents.pin.json`.

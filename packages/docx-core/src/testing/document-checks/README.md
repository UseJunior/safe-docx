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
   namespace URI and local name, attributes as an unordered set. Namespace
   declarations compare like any other attribute, element by element, so a
   changed prefix binding is a difference. Text compares exactly, with
   adjacent text and CDATA coalesced into one string; comments exactly;
   processing instructions by target and data. Nodes outside the root element
   are compared too; only the XML declaration is ignored. Parts are decoded
   strictly, so malformed bytes are a difference. Any difference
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
parts the product's accept and reject document as covered. Story parts are
found by relationship and read whatever their file extension. Stories related
to the glossary document (its own notes, comments, headers and footers) are
not read.

The main story must be positively identified on both sides: if the harness
finds no parseable main story (no officeDocument relationship, target missing,
or it does not parse) the outcome is `error` with `HarnessRead:NoMainStory`,
never `pass`. A discovered story that does not parse is
`HarnessRead:UnparseableStory`.

Leftover markup after accept or reject: `w:ins`, `w:del`, `w:moveFrom`,
`w:moveTo`, the move range markers (`w:moveFromRangeStart/End`,
`w:moveToRangeStart/End`, which `accept_changes.ts` and `reject_changes.ts`
both remove) and the `*PrChange` elements.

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
bytes the harness's own reader could not read. The runner exits non-zero when
any document has a `HarnessRead:*` error, a child that could not start, a
mismatched reply or no record at all; other outcomes leave it at exit 0 until
the baseline comparison lands (#1908).

## Reading rules

The reader (`revision-reading.ts`) shares no code with accept or reject.

- Run text: `w:t`; `w:tab` is a tab, `w:br`/`w:cr` a line break,
  `w:noBreakHyphen` a hyphen. `w:delText` counts in the rejected and as-is
  readings.
- Field instructions: `w:instrText` reads exactly like `w:t`, and
  `w:delInstrText` exactly like `w:delText`, in every mode. There is no
  field-state tracking.
- Accepted: content of `w:del` and `w:moveFrom` is dropped; `w:ins` and
  `w:moveTo` are kept. A paragraph whose mark is deleted or moved away merges
  with the next paragraph. A deleted row is dropped.
- Rows and paragraph marks may carry several markers (inserted and then
  deleted). All markers are collected: the row is dropped, or the mark
  merges, when any marker is in the reading's drop set.
- Rejected: the mirror image.
- As-is: nothing is dropped and no paragraph merges.

Choices for constructs where the right reading is unclear. Each applies the
same way in all three readings, so it cannot create a difference on its own:

- Cell revisions (`w:cellIns`, `w:cellDel`, `w:cellMerge`): ignored; the cell's
  content reads normally.
- `w:numberingChange`, `w:tblGridChange` and every `*PrChange`: ignored for
  text (formatting only).
- `mc:AlternateContent`: only the first `mc:Choice` is read; later choices
  and `mc:Fallback` are ignored.
- Text boxes (`w:txbxContent`): read as content behind a merge barrier. Their
  paragraphs are emitted where the text box occurs, and the enclosing
  paragraph continues after it; a paragraph-mark merge never crosses into or
  out of a text box.
- Structured document tags: `w:sdtContent` reads as ordinary content;
  `w:sdtPr`/`w:sdtEndPr` are skipped.
- Custom XML elements read as ordinary content; custom XML revision range
  markers are ignored.
- A paragraph-mark merge does not cross a table, a table cell, a footnote, an
  endnote or a comment: carried-over text ends there as its own paragraph.

## Flat OPC

A flat-OPC file holds a whole Word package in one XML file (root
`pkg:package`, one `pkg:part` per part). `flat-opc.ts` unpacks it into a ZIP
package in memory (synthesized `[Content_Types].xml`, deterministic member
order and timestamps), and the three checks run on that package as on any
`.docx`. A round-trip result for such a file therefore describes the package
after unpacking, not the original XML file. A file that cannot be unpacked
gives `HarnessRead:FlatOpc` for all three checks.

## Documents

`document-set.ts` lists the in-repo roots (`IN_REPO_DOCUMENT_ROOTS`) and reads
the external set from `SAFE_DOCX_TEST_DOCUMENTS_DIR/manifest.json`. Documents
with the same SHA-256 run once. When the same bytes appear more than once
(possibly under different formats) the winner is deterministic: in-repo
before external, then the lowest label by code-unit order.

The ordinary vitest run covers only in-repo documents up to
`VITEST_DOCUMENT_MAX_BYTES` (25,000 bytes) so the test file stays fast; the
runner covers every in-repo document. Documents above the cap today:

- `packages/docx-compare/src/testing/fixtures/p-unit-agreement/original.docx`
- `packages/docx-compare/src/testing/fixtures/p-unit-agreement/revised-v1.docx`
- `packages/docx-compare/src/testing/fixtures/p-unit-agreement/revised-v2.docx`
- `packages/docx-compare/src/testing/fixtures/simple-price-change/original.docx`
- `packages/docx-compare/src/testing/fixtures/simple-price-change/revised.docx`
- `tests/test_documents/open-agreements/bonterms-mutual-nda.docx`
- `tests/test_documents/open-agreements/letter-of-intent.docx`
- `tests/test_documents/nvca-coi-regression/filled.docx`
- `tests/test_documents/nvca-coi-regression/source.docx`
- `tests/test_documents/nvca-regression/filled.docx`
- `tests/test_documents/nvca-regression/source.docx`
- `tests/test_documents/redline/ILPA-Model-Limited-Partnership-Agreement-WOF_v2.docx`
- `tests/test_documents/redline/ILPA-Model-Limited-Parnership-Agreement-Deal-By-Deal_v1.docx` Fetch the external set with
`node scripts/fetch_test_documents.mjs`; its pin is `test-documents.pin.json`.

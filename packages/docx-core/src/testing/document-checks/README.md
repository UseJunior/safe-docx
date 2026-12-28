# Document checks

Five checks that take any Word document's bytes and report one result each.
They run over every Word document in the repository on each docx-core test
run (`src/integration/document-checks.test.ts`) and over the external
test-document set with `scripts/run_document_checks.ts`.

## The five checks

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
   Once the unedited save passes, the document is saved a second time with
   plain `toBuffer()` (no options, the full serializer), reloaded and compared
   the same way; a failure there uses the same reasons with `detail` starting
   `full save: `. XML parts are decoded by their byte-order mark and declared
   encoding. UTF-8 and UTF-16 are supported; a part that declares the same
   other encoding on both sides is `HarnessRead:UnsupportedEncoding`. The
   declared encoding is compared (case-insensitive; none means UTF-8), so a
   save that changes it fails `xml-part-changed`. Document type declarations
   are compared too: adding, removing or changing a DOCTYPE is a difference.
2. **Accept all.** The harness reads the untouched document with its own
   reader, keeping inserted text and dropping deleted text. The product then
   accepts every change (`DocxDocument.acceptChanges()`), saves, and the
   harness reads the result as it stands, counting deleted text too. The texts
   must be equal per story, every surviving section must bind the same
   headers and footers, and none of the tracked-change elements accept
   resolves may remain.
3. **Reject all.** The same with the opposite reading and `rejectChanges()`.
4. **Session round trip.** The first check never prepares the document for
   editing, but every MCP session does: opening one merges runs and adds
   paragraph bookmarks, and saving is meant to undo both. This check opens the
   document that way, makes no edit, saves it each way the MCP `save` tool can
   and compares the packages by the rules of check 1. The three outputs are the
   tracked and the clean file of a session with an AI author, and the file of a
   session without one (untracked).
5. **Session edit.** Opens the document as check 4 does and replaces one word
   in the first body paragraph that accepts the edit: tracked in one copy,
   untracked in another. It then reads all three outputs. Untracked: the
   new word must be in its XML once and, with the old word put back, Accept All
   must read as it does for the source. Tracked: Reject All must read as the
   source and Accept All as the untracked file. Clean: it must read as the
   untracked file both ways, so no tracked change of the edit is left in it.
   In each, everything outside the edited paragraph must be equal to the source
   by the rules of check 1. A paragraph whose first word the product declines
   with a coded error is passed over, and so is a word with a note reference
   inside it; an uncoded error is an `error`. When the first word of every
   paragraph is declined, the result is the first refusal.

What the session checks do not cover: how many paragraphs were passed over
before one accepted the edit; edits to a header, footer or note; the check each
tracked edit gets before it is applied and the validation `save` runs, both of
which live in docx-mcp; the second, `preserveOriginalBookmarks` file that a
session without an AI author writes for `save_format: both`; and the formatting
of the edited paragraph itself.

Stories compared: the main document, each header and footer referenced from
a section that survives the reading (see "Sections, notes and comments per
reading"), footnotes, endnotes, comments and the glossary document — the
parts the product's accept and reject document as covered. Story parts are
found by relationship and read whatever their file extension. Stories related
to the glossary document (its own notes, comments, headers and footers) are
not read.

The main story must be positively identified on both sides: if the harness
finds no parseable main story (no officeDocument relationship, target missing,
it does not parse, or its root is not a `w:document` with a `w:body`) the outcome is `error` with `HarnessRead:NoMainStory`,
never `pass`. A discovered story that does not parse is
`HarnessRead:UnparseableStory`.

Leftover markup after accept or reject: `w:ins`, `w:del`, `w:moveFrom`,
`w:moveTo`, the move range markers (`w:moveFromRangeStart/End`,
`w:moveToRangeStart/End`, which `accept_changes.ts` and `reject_changes.ts`
both remove), the `*PrChange` elements, `w:tblPrExChange` and
`w:tblGridChange` (all in `PR_CHANGE_LOCALS` of both `accept_changes.ts` and
`reject_changes.ts`), the cell markers `w:cellIns`, `w:cellDel` and
`w:cellMerge` (`resolveTableCellRevisions` in `table_cell_revisions.ts`,
called from both, removes every live marker in either mode) and the eight custom
XML range markers (`w:customXmlInsRangeStart/End`,
`w:customXmlDelRangeStart/End`, `w:customXmlMoveFromRangeStart/End`,
`w:customXmlMoveToRangeStart/End`). The product leaves custom XML range
markers behind when a range marks one tag of a content control (#1916);
those documents report `revision-markup-remains` or an earlier class.

## Outcomes

| status | meaning | stable fields |
|---|---|---|
| `pass` | the property holds | `status` |
| `fail` | the property does not hold | `status`, `reason` |
| `refused` | the product declined with a coded or typed error | `status`, `code` |
| `error` | the product (or the harness reader) threw an uncoded error | `status`, `errorName` |
| `not-applicable` | a format the DOCX checks do not target (`.odt`), or, for the session edit, nothing to edit (`no-text`, `no-editable-paragraph`; see below) | `status`, `reason` |
| `timeout` | the runner's watchdog killed the document's process | `status` |

`detail` and `message` are for people and are not stored. Failure reasons:

- Round trip and session round trip: `parts-added`, `parts-removed`, `binary-part-changed`,
  `xml-part-changed`, `reload-failed`.
- Accept all / reject all, first that applies, in this order:
  `text-differs`, `paragraph-boundaries-differ`, `story-set-differs`,
  `section-bindings-differ`, `note-bindings-differ`, `empty-table-remains`,
  `revision-markup-remains`. A product output
  with leftover markup and a text difference therefore reports
  `text-differs`. `section-bindings-differ`: for some section that survives
  the reading the list of (header or footer, `w:type`, paragraphs of the
  bound part) differs, for example when two sections swap their headers.
  `note-bindings-differ`: per story, the surviving
  `w:footnoteReference`/`w:endnoteReference` elements in order, each with the
  paragraphs of the note it points to, differ (two references swapped; a
  consistent renumbering of note ids still passes). `empty-table-remains`:
  the output holds more tables without any row (looking through row-level
  content controls and custom XML, first `mc:Choice` only) than the input
  does; a table the input already holds without rows may stay.
  `w:numberingChange` is not a leftover-markup element: the product does not
  resolve it.
- Session edit: any reason above. `edited-block-differs` is its own: the
  edited paragraph is right and so is every other top-level block, but
  something beside the paragraph in the same block (a table, a content
  control or the paragraph around a text box) changed.

When the session edit finds nothing to edit, the harness reads the source
itself. `no-text`: the body holds no word of two or more letters or digits.
The baseline does not record it (nearly half of the external set is such
documents). `no-editable-paragraph`: the body
holds a word and the product offered none; that is recorded.

An `errorName` starting `HarnessRead:` means the product produced or accepted
bytes the harness's own reader could not read. The runner exits non-zero when
any document has a `HarnessRead:*` error, a child that could not start, a
mismatched reply or no record at all. Product outcomes are judged against the
baseline (next section).

A document that hits the per-document watchdog is recorded as `timeout` and
the run completes, but a timeout depends on host load and is not a
measurement: the runner lists such documents under a separate "incomplete"
heading and exits non-zero. A results file from a run with any timeout must
not be used as a baseline. A worker reply is recorded only if it carries the
expected SHA-256 and an outcome with a known status for every name in
`CHECK_NAMES`; anything else is `HarnessReplyMismatch`. A
failure to send a document to a worker over IPC is `HarnessSendFailed`. Both
are harness failures: listed, and the run exits non-zero.

## Baseline

Without a record of today's results, a change that breaks a document that
passed yesterday, or fixes one that failed, goes unnoticed. `baseline.json`
is that record, and every run is compared with it.

What it holds:

- `documentSet`: the pinned commit and manifest SHA-256 of the external set
  (equal to `test-documents.pin.json`; a unit test checks it) and the number
  of distinct documents in its manifest.
- `inRepo`: the SHA-256 of every in-repo document, so adding or removing one
  shows up as a baseline change.
- `exceptions`: every document, by SHA-256, with at least one check that does
  not pass, with the stable result of every check and either the
  `issue` that tracks it or the `intended` reason it is correct (Strict-format
  refusals, the `.odt` file). Every covered document not listed here passes
  every check, or has no text for the session edit (`no-text`).
- `unstable`: documents whose result varies from run to run, with the
  results allowed per check and the issue that tracks the variation. A
  document listed here is never also an exception.

Any difference fails the run, in either direction: a document that failed
and now passes is a difference too, so the baseline is updated in the same
pull request that fixes it. Other differences: a document the baseline does
not cover, a covered document without a result, an unstable document outside
its allowed results, and a pin or manifest that does not match.

### Reading a failure

The runner prints one line per difference:

```
baseline difference: <path> <first 12 of SHA-256> <check>: <recorded> -> <now>
```

for example `... acceptAll: pass -> error:RangeError`. Results read
`status:reason`, `status:code` or `status:errorName`. Run that one document
again with `--only <sha-prefix> --details details.json` to see the message.
In the ordinary test run, `document-checks-baseline.test.ts` compares the
in-repo documents under the size cap the same way and lists the same lines.

### Runner exit codes

| exit | meaning |
|---|---|
| 0 | complete run; with `--check-baseline`, no difference; with `--write-baseline`, file written. Without `SAFE_DOCX_TEST_DOCUMENTS_DIR` only in-repo documents are compared, and the summary line says `the external set was not checked` |
| 1 | harness failure, a document without a record, a timeout, or (with `--check-baseline`) at least one difference |
| 2 | bad arguments, unreadable baseline or external manifest, or `--write-baseline` refused (the reason is printed) |

With `--limit`, `--only` or `--no-in-repo`, `--check-baseline` compares only
the documents that ran.

Before checking a document the worker hashes the bytes it read (one read)
and compares the hash with the SHA-256 the record is filed under. A mismatch
(a set file replaced behind an intact manifest) is `HarnessRead:HashMismatch`
and a read error `HarnessRead:ReadFailed`: harness failures, exit 1, and no
baseline can be written from such a run.

The runner rewrites the results file every 50 documents, then once more at
the end. Limit: several hung documents can use up the workflow job's time
(each may take up to the per-document timeout) before the run ends; the
uploaded results file then holds the documents finished up to that point,
and details and timings are missing.

### Rewriting it

```
SAFE_DOCX_TEST_DOCUMENTS_DIR=<set dir> npx tsx scripts/run_document_checks.ts \
  --output results.json --write-baseline
```

It refuses a partial run (`--limit`, `--only`, `--no-in-repo`), a run without
the external set, a set whose manifest does not match the pin, and a run with
a harness failure or timeout, duplicate result records, and an unstable
document outside its allowed results. It prints every result that moved, keeps the
`issue` or `intended` annotation of unchanged entries, and writes a new or
changed exception with `issue: null`, which the unit test on the committed
file rejects: fill in the issue number or the intended reason before
committing. `unstable` is never changed by the writer: no document enters or
leaves it, and its allowed lists are edited by hand, with the reason in the
pull request.

Adding or removing an in-repo document does not need the external set:

```
npx tsx scripts/run_document_checks.ts --output results.json --write-baseline --in-repo-only
```

runs the in-repo documents only and rewrites `inRepo` and the exceptions of
in-repo documents, keeping the pin, external exceptions and `unstable`. It
refuses when an in-repo document is listed as unstable or the run had a
harness failure. The ordinary test run names an added or removed in-repo
document and prints this command.

A pull request that rewrites the baseline says, for each result that moved,
why it moved.

## Reading rules

The reader (`revision-reading.ts`) shares no code with accept or reject.

- Run text: `w:t`; `w:tab` is a tab, `w:br`/`w:cr` a line break,
  `w:noBreakHyphen` a hyphen. `w:delText` counts in the rejected and as-is
  readings.
- Field instructions: `w:instrText` reads exactly like `w:t`, and
  `w:delInstrText` exactly like `w:delText`, in every mode. There is no
  field-state tracking. Reading `w:instrText` as ordinary text is the
  harness's own projection rule; only the `w:delInstrText` reading cites
  §17.16.13.
- Accepted: content of `w:del` and `w:moveFrom` is dropped; `w:ins` and
  `w:moveTo` are kept. A paragraph whose mark is deleted or moved away merges
  with the next paragraph. A deleted row is dropped.
- Rows and paragraph marks may carry several markers (inserted and then
  deleted). All markers are collected: the row is dropped, or the mark
  merges, when any marker is in the reading's drop set.
- Cells (§17.13.5.1, §17.13.5.2): accepted drops a cell whose `w:tcPr` holds
  `w:cellDel`; rejected drops a cell whose `w:tcPr` holds `w:cellIns`.
  `w:cellMerge` is not read (it changes vertical merging, not which text
  exists).
- Rejected: the mirror image.
- As-is: nothing is dropped and no paragraph merges.

Choices for constructs where the right reading is unclear. Each applies the
same way in all three readings, so it cannot create a difference on its own:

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
  endnote or a comment: carried-over text ends there as its own paragraph
  (but see the rules below).

### Rules where the standard is silent

ECMA-376 does not say how a paragraph-mark merge meets these constructs. The
harness follows the product here; none has been checked against Word yet.

1. A block-level content control (a `w:sdt` whose `w:sdtContent` holds
   paragraphs or tables) is a merge barrier, like a table cell.
2. An empty carry disappears at a barrier: when a paragraph's mark merges and
   the text carried forward is empty when it reaches a table, a table cell,
   a block-level content control, a note, a comment or the end of the story,
   or when it leaves a table cell, a note, a comment or a block-level content
   control, no paragraph is emitted for it. Exception on leaving: when the
   container emitted no paragraph at all, the empty paragraph is its only
   content and stays (the product keeps one paragraph in a content control
   whose paragraphs all merge away, e.g. TestSdtMoveRevisions in the
   external set). The only paragraph of a table cell is never
   removed this way. Nor is a paragraph directly between two tables (the
   previous block emitted in the same container is a table that survives the
   reading, and the barrier reached is a table that survives the reading):
   Word needs a paragraph there, or the two tables would join.
3. A table all of whose rows are dropped in the reading is not a barrier: the
   table is gone, so the paragraphs before and after it are adjacent. Rows
   are found with the text walk's traversal: row-level content controls and
   custom XML are entered, dropped revision wrappers are skipped, and
   `mc:AlternateContent` reads its first `mc:Choice`.

### Sections, notes and comments per reading

- Sections: a `w:sectPr` in the `w:pPr` of a paragraph whose mark merges in
  the reading goes with the mark. §17.13.5.15 covers the mark; the standard
  does not say what happens to the section properties, so this follows the
  product. Only headers and footers referenced from surviving sections are
  expected stories, and section bindings compare over surviving sections. A
  `w:sectPr` inside a `*Change` element, an `mc:Fallback` or a later
  `mc:Choice` is never read.
- Notes: a footnote or endnote is dropped in a reading when every
  `w:footnoteReference`/`w:endnoteReference` to it (main document, headers,
  footers, comments) is in content the reading drops. Notes never referenced
  (separators, continuation notices) stay. The standard does not state this;
  it follows the product.
- Comments: the same rule as for notes, with `w:commentReference` in the
  main document, headers, footers and notes. A comment that is dropped takes
  its replies with it (`w15:paraIdParent`), also those that still have a
  reference. A comment never referenced stays. This follows Word 16.118 with
  three exceptions, where the reader follows the product (#2050): Word also
  drops comments never referenced, drops the whole thread when only a reply
  loses its reference, and keeps a comment on Reject All when only its
  reference was inserted.

## Flat OPC

A flat-OPC file holds a whole Word package in one XML file (root
`pkg:package`, one `pkg:part` per part). `flat-opc.ts` unpacks it into a ZIP
package in memory (synthesized `[Content_Types].xml`, deterministic member
order and timestamps), and the checks run on that package as on any
`.docx`. A round-trip result for such a file therefore describes the package
after unpacking, not the original XML file. A file that cannot be unpacked
gives `HarnessRead:FlatOpc` for every check.

Flat-OPC unpacking gives each part root every namespace declaration in
scope from `pkg:xmlData`, `pkg:part` and `pkg:package` that it does not
declare itself (nearest ancestor wins), so a prefix used only in an
attribute value (`mc:Choice Requires="w14"`, `mc:Ignorable`) stays bound.
Comments and processing instructions inside `pkg:xmlData` around the root
are kept in order. Refused as `HarnessRead:FlatOpc`: duplicate part names
(case-insensitive), a part named `[Content_Types].xml`, a part without
`pkg:contentType`, a part with both or neither of `pkg:xmlData` and
`pkg:binaryData`, and binary data that is not valid base64 once XML
whitespace is removed.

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
- `tests/test_documents/redline/ILPA-Model-Limited-Parnership-Agreement-Deal-By-Deal_v1.docx`

Fetch the external set with
`node scripts/fetch_test_documents.mjs`; its pin is `test-documents.pin.json`.
Verification refuses any entry anywhere in the set directory that is a
symbolic link or is neither a regular file nor a directory (FIFO, socket,
device), including a source's `LICENSE` or `source.json`; a top-level `.git`
is skipped so `--from-dir` works on a git checkout. The unlisted-file rule
applies under `sources/` only. A cached set failing this is fetched again.

# @usejunior/docx-core

OOXML primitives and DOCX generation in TypeScript.

[![npm](https://img.shields.io/npm/v/%40usejunior%2Fdocx-core)](https://www.npmjs.com/package/@usejunior/docx-core)
[![Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-green.svg)](../../LICENSE)

## Install

```bash
npm install @usejunior/docx-core
```

## Example

```ts
import { writeFile } from 'node:fs/promises';
import { generateDocx } from '@usejunior/docx-core';

const document = await generateDocx({
  sections: [{
    blocks: [{
      kind: 'paragraph',
      runs: [{ kind: 'text', text: 'Hello' }],
    }],
  }],
});

await writeFile('hello.docx', document);
```

`DocumentSpec` supports sections, headers and footers, fields, styles, tables, numbering, footnotes, and comments. The supported runtime uses `jszip` and `@xmldom/xmldom`; it does not require Word, LibreOffice, Python, or .NET.

The package root exports what callers import and the types those names use; [`API_REPORT.md`](API_REPORT.md) lists every name with its signature. The functions behind `DocxDocument` (accepting and rejecting changes, comments, footnotes, tables, sections, headers and footers, document properties) are reached through its methods.

For two-document comparison, use [`@usejunior/docx-compare`](../docx-compare). For agent-driven editing, use [`@usejunior/safe-docx`](../safe-docx).

See the repository [architecture](../../docs/architecture.md), [support contract](SUPPORT.md), and [package source and examples](https://github.com/UseJunior/safe-docx/tree/main/packages/docx-core).

## Semantic serializer boundaries

`iterateSerializerBlocks(nodes, options)` is exported from the package root. It
traverses a document view in order, grouping only contiguous nodes with the same
table ID and contiguous list items. A table ID that reappears after another block starts a new table group. Table classification
precedes headings, then lists, then paragraphs; empty paragraphs remain boundaries.

HTML and Markdown use Word-style headings and retain their existing nesting and
empty-paragraph rendering. ODF supplies its own heading and list predicates:
manual labels stay literal paragraphs, and unsurfaced body spacing splits lists via
`shouldBreakList(currentNode, previousNode)`. Renderers still own table-cell
paragraphs, list nesting, inline formatting, and output syntax. The iterator does
not mutate the input nodes. See [the proposal](https://github.com/UseJunior/safe-docx/blob/b28c8e6b7753836a844defae47a83ae2d4fd3335/openspec/changes/archive/2026-12-05-refactor-serializer-block-boundaries/proposal.md).

## Document mutation versions

`DocxDocument.getMutationVersion()` returns an instance-local invalidation token
that increases for body, selected header/footer, footnote, and comment edits.
Built-in mutators notify automatically. After changing an element returned by
`getParagraphs()` or `getParagraphElementById()`, call `doc.markMutated()`.
Document views reuse cached nodes only when the mutation version and rendering
options match. Reads and serialization never reset the version. Temporary story
traversal isolates its cache and restores body state without rewinding history.

Versions are not counts of tool calls or transactional commit IDs: an operation
can advance the version more than once, and a failed operation can conservatively
invalidate a view. Compare versions only within the same loaded document.

## Editing a header, footer or footnote

`replaceText`, `replaceTextAtRange`, `formatTextAtRange`, `insertParagraph` and `deleteParagraph` edit the body unless `part` names another part. Each is written as a tracked change when a revision context is given.

```ts
const header = { kind: 'headerFooter', partPath: 'word/header1.xml' } as const;
await document.insertParagraphBookmarks('session', header); // gives each paragraph an id
const [title] = await document.getPartParagraphs(header);
await document.replaceText({ part: header, targetParagraphId: title!.id!, findText: 'Draft', replaceText: 'Final' }, tracking);
```

`await` an edit that names a part: the part is read first, and the edit is done when the promise resolves. Await it before you call `fork`, `toBuffer` or `applyCheckedEdit`, which do not wait for it. An edit of the body is done on return. `getSelectedHeaderFooterPartPaths()` lists the headers and footers in use. For a footnote, use `{ kind: 'footnote', noteId }`. An edit that would remove a footnote's number, or move it off the note's first line, is refused; `deleteFootnote` deletes the note. In a header, footer or footnote, so is an edit in a table cell that continues a vertical merge, because Word does not show that cell.

## Bounded table-row editing

`DocxDocument.insertTableRow(...)` and `deleteTableRow(...)` edit existing body-level tables in clean or tracked mode. By default they accept only rectangular, unmerged tables with direct rows and cells; the experimental `mergeAware: true` option also admits validated horizontal `gridSpan` rows. Vertical merges, row offsets, nested tables, wrapped topology, table-property exceptions, and topology revisions still fail with a typed `SafeDocxError.detail`. Insertions return fresh paragraph anchors for chaining, and accept/reject resolve the emitted row revisions in body and supported side-story parts. For tracked edits, callers must seed `RevisionContext.idState` above existing package revision IDs; the MCP session layer performs that scan automatically.

## Bounded table-column editing

`DocxDocument.insertTableColumn(...)` and `deleteTableColumn(...)` address zero-based logical `tblGrid` columns. Insertion requires a positive `widthTwips` and one explicit `rowActions` entry per row: `{ kind: 'cell', text }` creates a physical cell, while `{ kind: 'growCell', side: 'left' | 'right' }` widens the cell on that side of the boundary. These operations are clean-only and admit simple and horizontal-`gridSpan` rows. They reject tracked requests, vertical merges, offsets, nested tables, pending topology revisions, and deletion of cells with unresolved revisions. Invalid requests leave the document unchanged and report row/column/cell coordinates in `SafeDocxError.detail`; successful insertions return paragraph IDs for newly created cells. Column edits preserve live references to unaffected DOM elements.

## Bounded table-cell editing

`DocxDocument.splitTableCell({ anchorParagraphId, splitColumnIndex, existingSide, newCellText })` splits a horizontally spanning physical cell at the boundary before zero-based logical column `splitColumnIndex`, retaining its authored content on `existingSide` and returning the new cell's paragraph anchor. `DocxDocument.absorbTableCell({ anchorParagraphId, absorbSide })` removes the anchored physical cell, **discards its content**, and expands the adjacent cell on `absorbSide` to cover the vacated grid slots. Neither changes `tblGrid` or other rows. A bookmark or comment range cut by removal loses its surviving partner endpoint even if that endpoint is in another cell or row. Both operations are clean-only and require direct body-level, non-vertically-merged tables with resolvable affected widths; percentage-width splits and percentage-width absorbing cells fail closed. Pending row/cell topology, revisions in a removed cell, nested tables, offsets, and tracked requests also fail before mutation. These APIs do not perform Word's shift-right/down insertion or shift-left/up deletion; those remain separate work under #1042.

### Portable runtimes

The default entry bundles for browsers and Word add-ins without Node polyfills.
`DocxDocument.load` accepts `Uint8Array` (including Node `Buffer`). Archive output
is a `Buffer` in Node and a `Uint8Array` when `Buffer` is unavailable; use byte
operations when writing portable code. Existing output declarations retain their
Node `Buffer` type for compatibility, except binary part reads, which are typed
`Uint8Array` to prevent Buffer-only methods inside portable processing.

**For base64 output in a browser, encode the bytes yourself.** Calling
`bytes.toString('base64')` there produces a comma-separated list of byte
values, even where the legacy return declaration says `Buffer`. For example, for
Office.js `insertFileFromBase64`:

```ts
const base64 = btoa(Array.from(result.buffer, (byte) => String.fromCharCode(byte)).join(''));
```

Node resolution retains the opt-in `SDX_SCHEMA_CORPUS_DIR` filesystem capture,
also available explicitly from `@usejunior/docx-core/node`. The portable entry has no
capture.

After `npm run build`, `npm run check:browser-runtime` bundles both public entries with all reachable
imports checked for Node built-ins, then executes generation, editing and comparison
in a browser-like context without Node globals. It also checks hash compatibility.

The Node entry installs native crypto behind the same digest primitive to retain
throughput on media-heavy documents. The portable graph uses synchronous JavaScript.

### Tracked-change entry

`@usejunior/docx-core/revisions` holds the tracked-change (revision) building
blocks that comparison and the MCP server use: revision vocabularies, story-part
paths, revision ids and the builders for `w:ins`, `w:del`, property-change
records, move and custom XML range markers, and the table-grid change record.
Revision building blocks are exported from this entry only, except
`createRevisionContext`, `inferStartingRevisionIdState` and the types
`RevisionContext`, `RevisionContextOptions` and `RevisionIdState`, which the
package root exports too (the same bindings). `API_REPORT.md` lists the entry's
names.

```ts
import { createRevisionContext, wrapElementWithIns } from '@usejunior/docx-core/revisions';
```

### Runtime revision fidelity

`assertRevisionFidelity({ source, intended, output })` checks both effective
revision projections without modifying or publishing its XML-part inputs.
Mismatches throw `RevisionFidelityViolation` with code
`REVISION_FIDELITY_VIOLATION` and bounded diagnostics naming the side, part and
location. Checks cover text, paragraph/table structure, declared run/paragraph
formatting, selected stories, field boundaries and instructions, hyperlinks,
inline controls, equations, referenced notes, and drawing and object payloads.
They also cover which bookmarks start in each paragraph and which comments are
anchored there (`checkAnchors: false` turns this off). They do not read where a
bookmark ends, a move within one paragraph, the range of a comment that no
reference names, or the `_bk_*` and `edit-*` bookmarks a session writes for itself.
A cyclic relationship graph reachable from an embedded asset causes the guard
to refuse with a projection diagnostic. The comparison adapter retains its
existing effective-formatting and field checks.

Existing revisions are resolved on both the baseline and output using the same
side. Separately reported, untracked header lifecycle changes are outside the
edit guard when changing header or footer bindings. Ordinary tracked edits
still check selected story content.

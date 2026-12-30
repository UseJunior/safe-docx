# `@usejunior/docx-compare`

`@usejunior/docx-compare` compares two DOCX buffers and returns a DOCX carrying tracked changes.

```sh
npm install @usejunior/docx-compare
```

```ts
import { readFile, writeFile } from 'node:fs/promises';
import { compareDocuments } from '@usejunior/docx-compare';

const original = await readFile('original.docx');
const revised = await readFile('revised.docx');
const result = await compareDocuments(original, revised, {
  author: 'Contract review',
  date: new Date('2026-08-17T00:00:00.000Z'),
  ignoreFormatting: false,
  detectMoves: true,
  revisionGrouping: 'readable-semantic', // the default
});
await writeFile('redline.docx', result.document);
```

The result holds `document` (the redline), `stats` (see Statistics),
`diagnostics` (see Diagnostics), `unrepresentedChanges` (differences the
redline does not track, when there are any) and `engine` (`'tagged-tree'`).

Before returning a redline, the package projects Accept All and Reject All.
Accept All must reproduce revised text, structure and formatting. Reject All
must restore original text and structure. Both projections still undergo
bookmark and field checks. The package uses its own acceptor for these checks.

If only original formatting differs, the package returns the redline with
one `unrepresentedChanges` entry per affected paragraph, regardless of count.
Look for `scope: "formatting"`. Its `formatting` object gives the projection
(`reject`), part path, optional text box index, original paragraph index and
changed properties. Indexes start at zero. The MCP tool reports these in
`unrepresented_changes` and `warnings`, with a WARNING in its success message.
Unlocated failures and failed content checks still raise `ComparisonProofFailure`.

## Options

| Option | Type | Default | See |
|---|---|---|---|
| `author` | `string` | `'Comparison'` | |
| `date` | `Date \| null` | the current time; `null` writes no `w:date` | Revision dates |
| `ignoreFormatting` | `boolean` | `false` | What it compares |
| `detectMoves` | `boolean` | `true` | What it compares |
| `revisionGrouping` | `'readable-semantic' \| 'token-minimal'` | `'readable-semantic'` | Revision grouping |
| `revisionFidelity` | `boolean` | `false` | Revision-fidelity check |
| `limits` | `Partial<ComparisonLimits>` | see Input limits | Input limits and input safety |
| `timeBudgetMs` | `number` | none: the call is unbounded unless set | Time budget |
| `errorDetail` | `'full' \| 'redacted'` | `'redacted'` | Keeping document text out of errors |

An unknown option value or a non-positive limit throws a `TypeError`.

## For untrusted uploads

1. Run on Node 20.16+ or 22.3+ (see Runtime support): on older Node the
   DOCTYPE and depth refusals and the time budget are off.
2. Tighten `limits` (Input limits) and set `timeBudgetMs`.
3. Keep the default `errorDetail: 'redacted'` if errors are logged or shown
   to anyone but the uploader.
4. Run the comparison in a worker with a heap limit (the recipe under Time
   budget): the time budget bounds time, not memory.
5. Consider `revisionFidelity: true` for a second check of the final bytes.

## What it compares

- Body text, word by word, including runs re-segmented without a text change.
- Run, paragraph and table formatting (`w:rPrChange`, `w:pPrChange`, table
  property changes), unless `ignoreFormatting` is set.
- Whole paragraphs and table rows inserted or deleted, cells, nested tables.
- Moves (`w:moveFrom`/`w:moveTo`) of unchanged content, unless `detectMoves`
  is `false`. Content that moved and also changed, in text or in formatting,
  is a deletion and an insertion, with `ignoreFormatting` as well: Word undoes a move with the destination's
  content, so its Reject All would keep the change.
- A paragraph split into several or several merged into one, recorded as the
  paragraph mark alone.
- Headers and footers, footnotes and endnotes, text boxes, and the
  properties of styles present in both documents, each as its own story.
- Revisions already in either input are kept with their own author and date,
  and the comparison is layered over them.

A difference it cannot represent as a revision is either refused with an
`UnsupportedContent` code (see Errors) or listed in
`result.unrepresentedChanges`. A non-empty `unrepresentedChanges` means the
redline omits real differences: each entry names the scope (`section`,
`header`, `footer`, `contentControl`, `picture`, `drawing`, `table`,
`numbering`, `style`, `settings`, `noteSeparator`, `buildingBlock` or `comment`), the kind (`added`, `removed` or `changed`) and the
section, and the redline carries the revised side's version of that content
untracked.

A `header` or `footer` entry says what is left unmarked there. `wording` has
the original and the revised text when the redline does not track the words.
`linkAddresses` has the old and the new address of each link whose text is the
same. An entry with neither means the words are right after Accept All and
Reject All, and something else differs, such as formatting or a picture.

Replies to comments: when the revised document no longer has a reply, but
still has the comment that started the thread, the redline keeps the reply
next to that comment and lists it with scope `comment`. Accept All keeps it too. A changed reply is
listed the same way, and its new text is tracked as an added reply. Word has
no tracked form for deleting one reply: with one, Accept All in Word would
remove the whole thread
([#2109](https://github.com/UseJunior/safe-docx/issues/2109)).
A comment that the revised document resolved or opened again is listed with
the same scope and with `resolved`, because Word cannot track that either
([#2150](https://github.com/UseJunior/safe-docx/issues/2150)).

Style definitions: paragraph and run properties inside a style are tracked,
so Reject All restores them. A style defined in one document only, and a
changed `w:basedOn`, `w:next` or table-style property, have no revision
record in WordprocessingML; they are listed with scope `style` and the
redline keeps the revised styles for them
([#1593](https://github.com/UseJunior/safe-docx/issues/1593)). If deleted text
or earlier formatting uses a style that only the original defines, the redline
defines it too, with its list, so that Reject All shows it. Accept All leaves
that definition in the document. Two cases are not covered: a revised document
without a styles part, and a bullet that is a picture, which becomes text
([#2156](https://github.com/UseJunior/safe-docx/issues/2156)).

Document defaults and list definitions: a changed default font, size or
spacing (`w:docDefaults`) is listed with scope `style` and type
`documentDefaults`. A changed list definition, such as a level's indent or
label text, is listed with scope `numbering`. Neither is tracked: Word's
Reject All ignores a change record there, and LibreOffice crashes on a
document that holds one. Reject All keeps the revised value
([#2035](https://github.com/UseJunior/safe-docx/issues/2035)).

## Revision grouping

`revisionGrouping` defaults to `'readable-semantic'` (exported as
`DEFAULT_COMPARE_REVISION_GROUPING`): each rewritten passage reads as one
deletion followed by one insertion. `'token-minimal'` emits the smallest
word-level deletion/insertion set, which alternates word by word in a heavily
rewritten paragraph. Accept All and Reject All give the same documents under
both. The library, the `docx-comparison` CLI, the `safe-docx compare` CLI and
the MCP `compare_documents` tool share this default. Before #1494 the library
and the `docx-comparison` CLI defaulted to `'token-minimal'`; pass
`revisionGrouping: 'token-minimal'` to keep that output.

## Command line

```sh
docx-comparison original.docx revised.docx [output.docx] \
  [--author "Name"] [--grouping readable-semantic|token-minimal] [--no-moves] [--no-date] \
  [--ignore-formatting] [--revision-fidelity] [--force]
```

The same command is installed as `safe-docx-compare`.
`--grouping` defaults to `readable-semantic`; an unknown value fails with the
list of accepted values. `--no-moves` turns move detection off (on by default).
`--no-date` omits `w:date` from the revisions the comparison creates (by
default they carry the current time); move-range start markers, where the
schema requires `w:date`, get `1970-01-01T00:00:00Z`. `--ignore-formatting` and
`--revision-fidelity` set the library options of the same names.
`safe-docx compare` (the CLI of `@usejunior/docx-mcp`, which also serves
the MCP `compare_documents` tool) accepts these flags except `--force`.

The output path defaults to `<revised>.REDLINE.docx`. An existing output file
is never replaced unless `--force` is given; the redline is written through a
temporary file, so a failed run leaves no partial output.

On success, stdout is one JSON line (`output`, `bytes`, `stats`, and
`unrepresented_changes` with `warnings` when there are any; the warnings are
also printed to stderr). On failure, stderr is one JSON line,
`{"error":{"code","family","message","hint"}}`: `code` and `message` are
always present, `family` is absent for a usage error (exit 2), and `hint`
appears only when the error has one. The exit status names the error family:

| Exit | Meaning |
|---|---|
| 0 | Success |
| 1 | `ComparisonInternalError`, or `CLI_INTERNAL_ERROR` for an error raised outside the comparison |
| 2 | Usage: an unknown flag or missing value (`CLI_USAGE`), the output exists (`CLI_OUTPUT_EXISTS`), or the output cannot be written (`CLI_OUTPUT_UNWRITABLE`) |
| 3 | `ComparisonInputError`, including an unreadable input file (`CLI_INPUT_FILE_UNREADABLE`) |
| 4 | `UnsupportedContent` |
| 5 | `ComparisonProofFailure` |
| 6 | `ComparisonTimeout` |

## Revision dates

`date` sets the `w:date` on every revision the comparison creates. Omitted, it
is the current time; `date: null` writes no `w:date` at all, which ECMA-376
Part 1 §17.13.5.14 / §17.13.5.18 allow ("no date information shall be
associated"). The exception is the move-range start markers
`w:moveFromRangeStart` / `w:moveToRangeStart` (CT_MoveBookmark), where the
transitional schema requires `w:date`: they get the fixed neutral date
`1970-01-01T00:00:00Z`, which records nothing about when the comparison ran.
Revisions already present in either input keep their own dates.
The MCP `compare_documents` tool takes `revision_date: 'now' | 'none' | <ISO 8601>`.

## Errors

Every error a comparison raises carries a stable `code` and a `family`,
except option misuse, which is a plain `TypeError`. Branch on `code` (or on
`comparisonErrorInfo(error)`), not on `instanceof`, which fails when a
dependency tree holds two copies of the package:

```ts
import { compareDocuments, comparisonErrorInfo } from '@usejunior/docx-compare';

try {
  await compareDocuments(original, revised, { errorDetail: 'redacted' });
} catch (error) {
  const info = comparisonErrorInfo(error); // { code, family } or undefined
  if (info?.family === 'UnsupportedContent') { /* tell the user why */ }
  else throw error;
}
```

| Family | Meaning | Codes |
|---|---|---|
| `ComparisonInputError` | The input is not a readable DOCX within limits. | `INPUT_TYPE_INVALID`, `INPUT_TOO_LARGE`, `INPUT_IS_CFB` (a legacy `.doc` or an encrypted package), `INPUT_NOT_ZIP`, `INPUT_ZIP_CORRUPT`, `INPUT_TOO_MANY_ENTRIES`, `INPUT_DUPLICATE_ENTRY`, `INPUT_UNSAFE_ENTRY_NAME` (an entry name with a `..` segment, an absolute or drive path, or a backslash), `INPUT_ENTRY_TOO_LARGE`, `INPUT_TOTAL_TOO_LARGE`, `INPUT_COMPRESSION_RATIO_EXCEEDED`, `DOCUMENT_TOO_LARGE` (see Document size and memory), `INPUT_MISSING_PART`, `DOCUMENT_BODY_MISSING`, `XML_PART_UNPARSEABLE`, `XML_NAMESPACE_REDECLARED`, `XML_DOCTYPE_REFUSED`, `XML_DEPTH_EXCEEDED` |
| `UnsupportedContent` | The documents hold a change the engine cannot yet represent; it refuses rather than publish a wrong redline. | `UNSUPPORTED_TEXT_BOX_REVISION`, `UNSUPPORTED_BLOCK_CONTAINER_REVISION`, `UNSUPPORTED_TABLE_TOPOLOGY`, `UNSUPPORTED_CONFORMANCE_CLASS`, `MAIN_PART_RELOCATED`, `REVISION_ATTRIBUTION_UNAVAILABLE` (only from the `./markdoc` subpath, docx-markdoc's attribution comparison) |
| `ComparisonProofFailure` | The redline was built but failed a check it must pass before it is returned (Accept All must give the revised document, Reject All the original). No redline is returned. It is a library defect: fail the request and report the `code` and the redacted `detail` at https://github.com/UseJunior/safe-docx/issues. | `PUBLICATION_PROOF_FAILED`, `PROJECTION_CONTRACT_VIOLATION`, `ANCILLARY_STORY_UNSAFE`, `TABLE_PROJECTION_MISMATCH`, `TABLE_OCCUPANCY_UNRESOLVED`, `REVISION_FIDELITY_VIOLATION` |
| `ComparisonTimeout` | The comparison ran past `timeBudgetMs`. | `COMPARISON_TIME_BUDGET_EXCEEDED` |
| `ComparisonInternalError` | A defect. `cause` holds the original error. | `COMPARISON_INTERNAL_ERROR` |

Errors may also carry `hint` and `detail`.

The package root exports two of the error classes: `ComparisonError`, the base
class of the errors the comparison raises itself, and `DocumentTooLargeError`.
The other error classes cannot be imported. The names in the table's first
column are families, the values of `comparisonErrorInfo(error)?.family`; some
of them look like class names. `instanceof ComparisonError` also misses the
errors that `@usejunior/docx-core` raises during a comparison, such as
`XML_PART_UNPARSEABLE` and `UNSUPPORTED_CONFORMANCE_CLASS`;
`comparisonErrorInfo` covers them.

### Keeping document text out of errors

A proof failure's details quote the paragraphs that failed, and a wrapped
cause can quote anything. With `errorDetail: 'redacted'`, the default, the
error keeps its class, `code`,
`family`, `hint` and structural fields (failed checks, part names, indexes)
and drops every string that can hold document text, its `cause` included.
`'redacted'` is the default; pass `'full'` to keep the message, details and
cause (the `docx-comparison` and `safe-docx` CLIs and the MCP tool do, since
their callers compare their own files).

## Input limits and input safety

Each input is checked once, before it is parsed, against `limits`:

| Limit | Default |
|---|---|
| `maxInputBytes` | 256 MiB |
| `maxEntries` | 10,000 |
| `maxEntryBytes` (inflated, counted on the stream) | 256 MiB |
| `maxTotalBytes` (inflated) | 1 GiB |
| `maxCompressionRatio` (entries over 1 MiB) | 500 |
| `maxXmlDepth` (element nesting in any part) | 256 |
| `maxParagraphs` (paragraphs in either main document part) | 5,000 |

The archive defaults sit far above real contracts (the largest pinned corpus
document has 44 entries, 1.4 MB inflated, compression ratio 53 and nesting
depth 24). `maxParagraphs` is different: it is set from measured memory use,
not from the corpus (see Document size and memory). Tighten them for untrusted input; the values below are a
reasonable starting point:

```ts
await compareDocuments(original, revised, {
  limits: { maxInputBytes: 20 * 1024 * 1024, maxTotalBytes: 100 * 1024 * 1024 },
  errorDetail: 'redacted',
});
```

Every XML part is parsed with a document type declaration refused (the
parser does not expand the entities a DTD declares, so the compared text
could differ from what a reader that expands them shows) and with nesting limited to `maxXmlDepth`. Parse
diagnostics are discarded, so a comparison writes nothing to stdout or
stderr (debug output appears only when `DOCX_COMPARISON_DEBUG` is set).

The size and archive limits above apply everywhere. The DOCTYPE and depth
refusals and the silence need Node 20.16+ or 22.3+: there they cover every
parse inside the comparison. On older Node, and in a browser, there is no
async context to carry them: the DOCTYPE and depth refusals do not apply,
and parse diagnostics go to the console. A caller can detect this:
`result.diagnostics` is absent exactly when there is no async context.

## Document size and memory

Comparison memory grows with the paragraphs it compares. Before comparing,
long runs of unchanged paragraphs are set aside, so a long document with a
few edits compares only the changed passages and some context around them
(see [Unchanged runs](#unchanged-runs)). Each side's remaining paragraphs
(`w:p` elements in `word/document.xml`, table cells and text boxes
included) are then counted. When either side would compare more than
`limits.maxParagraphs` (default 5,000), the call throws a
`DocumentTooLargeError` (code `DOCUMENT_TOO_LARGE`, family
`ComparisonInputError`) before any comparison work starts, so a comparison
far too large for the heap is a refusal the caller can handle rather than a
process that dies with `Reached heap limit`. The error carries the
paragraphs each side would compare (`paragraphs`), each document's own
count (`documentParagraphs`) and the limit applied, also under the default
`errorDetail: 'redacted'`:

```ts
import { compareDocuments, comparisonErrorInfo, type DocumentTooLargeError } from '@usejunior/docx-compare';

try {
  await compareDocuments(original, revised);
} catch (error) {
  if (comparisonErrorInfo(error)?.code === 'DOCUMENT_TOO_LARGE') {
    const { paragraphs, documentParagraphs, limit } = error as DocumentTooLargeError;
    // paragraphs: { original: 11575, revised: 11569 },
    // documentParagraphs: { original: 12640, revised: 12634 }, limit: 5000
  }
}
```

Measured on cuts of a 12,640-paragraph contract set (the GOV.UK Model
Services Contract schedules) whose v2.2A revision changes paragraphs
throughout, so little is set aside; `compareDocuments` alone:

| Paragraphs | Live heap at peak | Outcome under `--max-old-space-size` |
|---|---|---|
| 5,000 | 1.68 GB | finishes under 2048 |
| 6,000 | 1.99 GB | finishes under 2048, with no headroom |
| 8,000 | over 2 GB | out of heap under 2048 |
| 10,000 | 2.96 GB | finishes under 4096 |
| 12,640 | 3.87 GB | finishes under 4096, barely; out of heap at Node 20's default (about 4 GB) |

On these long contracts live heap grew by about 0.3 MB per compared paragraph, and
the default of 5,000 leaves headroom under a 2 GB heap. Node's default heap
depends on its version and on the memory available to the process (on a
machine with 8 GB, Node 20 allows about 2 GB).

The paragraph count is a heuristic calibrated on that workload, not a bound.
Memory also grows with what a paragraph holds (thousands of runs in one
paragraph, very large tables) and with headers, footers, notes and comments,
which are not counted, so an unusual document can exhaust a small heap below
the limit. To enforce a V8 heap limit, run the comparison in a worker with
`resourceLimits` (see Time budget); running out of heap then ends the
worker, not your process.

To compare more paragraphs, raise both the limit and Node's heap limit,
allowing roughly 0.4 MB of heap per compared paragraph for documents like these:

```ts
// node --max-old-space-size=6144 compare.mjs
import { compareDocuments } from '@usejunior/docx-compare';

await compareDocuments(original, revised, { limits: { maxParagraphs: 15_000 } });
```

In a worker, set `resourceLimits.maxOldGenerationSizeMb` instead (see Time
budget). The `docx-comparison` CLI takes `--max-paragraphs <n>`, with
`NODE_OPTIONS=--max-old-space-size=<MB>` for the heap.

### Unchanged runs

Before comparing, both bodies are split into top-level paragraphs and
tables. Blocks whose XML is equal on both sides, apart from revision-session
stamps (`w:rsid*`, `w14:paraId`, `w14:textId`), are paired: first the common
start and end, then the longest in-order chain of blocks that occur once on
each side. In each run of twelve or more consecutive paired blocks, two are
kept at each end as context, and the rest are replaced on both sides by one
placeholder paragraph. The comparison runs once on the reduced pair, so a
move between changed passages is still found and the Accept/Reject proof
still covers every change. Each placeholder in the redline is then replaced
by the revised document's blocks.

Only a self-contained block is set aside: none holding section properties,
a footnote, endnote or comment reference, a comment range, a relationship
reference (hyperlink, picture), a drawing, text box, embedded object or data
binding, a revision already in the input, a field or bookmark that opens,
separates or closes outside it, a position inside a complex field that
opens in an earlier block (a TOC entry, an instruction-only paragraph), a bookmark id written other than as a plain
decimal below 2^53, or a paragraph id or bookmark id or name found elsewhere in either
document. A block is also compared when its markup is not written
the plain way Word writes it (a namespace declared inside it,
single-quoted or entity-bearing attribute values), or when a prefix it
uses names different namespaces in the two documents. Documents whose main
part holds a comment, CDATA section, processing instruction or document
type declaration, or a field character outside the body's blocks, or
declares a namespace on the body, are compared in full. When the comparison renames a bookmark (a range that neither
document's name can carry in both Accept All and Reject All), it compares
the full documents if a set-aside block names that bookmark in a field or
link, so that reference is renamed too, if a set-aside block holds a
bookmark already named like a generated one (`_safe_docx_original_…`), or
if renaming changed the key of any kept block (a kept `REF` field naming
the bookmark does). If a placeholder does not come back exactly once and
unchanged, the full documents are compared instead; if the full documents
are over the paragraph limit, that refusal comes after the reduced
comparison.

Because a reduced comparison that cannot be restored is followed by the
full one, a plan is used only when the reduced pair keeps at most half of
the paragraphs, or when the full documents exceed the paragraph limit.
Otherwise the full documents are compared from the start, and a fallback
costs at most about one and a half full comparisons.

The comparison aligns top-level blocks by a key that leaves out most
formatting: a paragraph with text is keyed by its text, its list and the
field around it. Blocks with the same text and different spacing, bold
and plain copies of one sentence, or empty paragraphs holding only
paragraph properties share a key. Where several alignments are equally
long, the comparison chooses one by its own rules, and list labels can
decide it. A block is therefore set aside only when every longest
alignment of the two bodies pairs it with its copy, every longest
alignment of the reduced bodies pairs each placeholder with its
counterpart, and setting the runs aside changes no kept block's key or
list label preference. The planner reads those keys from the XML text
without building a document tree, and the comparison reports the keys it
actually used for the reduced bodies; if they differ from the plan's, the
full documents are compared. Documents whose top-level block counts
multiply past 10^9 (about 31,600 blocks a side) are compared in full,
because the full comparison aligns those without the list-label
preference.

Accept All of the redline is always the revised document and Reject All
the original, as for the full comparison. The redline and statistics are
the same as comparing the full documents, apart from the numbering of
revision identifiers (`w:id`, and a revision session id derived from one),
which the comparison allocates as it goes and which only have to be
unique. Set-aside blocks are put back as the revised document writes
them, so an empty element the full comparison would drop (`<w:t/>`)
stays.

Measured on the same contract set, the
v2.2A schedules against themselves with three words changed (live heap
after garbage collection; ranges span separate runs on a shared machine):

| | Paragraphs compared | Live heap | Resident memory | Time |
|---|---|---|---|---|
| Full documents | 12,634 | 1.13–1.76 GB | 5.0–5.4 GB | 126–131 s |
| Unchanged runs set aside | 4,133 | 0.57 GB | 2.6 GB | 53 s |

## Time budget

`timeBudgetMs` bounds how long a comparison may run, admission included:

```ts
await compareDocuments(original, revised, { timeBudgetMs: 30_000 });
```

The deadline is checked at every stage and once per row of each alignment;
past it the call throws a `ComparisonTimeoutError` (code
`COMPARISON_TIME_BUDGET_EXCEEDED`, family `ComparisonTimeout`) whose `detail`
names the stage. It bounds time, not memory, it cannot interrupt a single
step that never reaches a check, and it is enforced only where there is an
async context (Node, not a browser).

To bound memory as well, or to survive a hard hang, run the comparison in a
worker thread with a heap limit and terminate it on your own deadline:

```js
// compare-worker.mjs
import { parentPort, workerData } from 'node:worker_threads';
import { compareDocuments, comparisonErrorInfo } from '@usejunior/docx-compare';

const { original, revised, options } = workerData;
try {
  const { document, stats } = await compareDocuments(original, revised, options);
  parentPort.postMessage({ document, stats });
} catch (error) {
  parentPort.postMessage({ error: { message: error.message, ...comparisonErrorInfo(error) } });
}
```

```js
// compare-in-worker.mjs
import { Worker } from 'node:worker_threads';

/** Compare in a worker: bounded heap, and terminated if it runs past `deadlineMs`. */
export function compareInWorker(original, revised, { deadlineMs = 60_000, maxHeapMb = 2048, ...options } = {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./compare-worker.mjs', import.meta.url), {
      workerData: { original, revised, options },
      resourceLimits: { maxOldGenerationSizeMb: maxHeapMb },
    });
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(new Error(`comparison did not finish within ${deadlineMs} ms`));
    }, deadlineMs);
    worker.once('message', (message) => {
      clearTimeout(timer);
      void worker.terminate();
      if (message.error) reject(Object.assign(new Error(message.error.message), message.error));
      else resolve(message);
    });
    // Also raised when the heap limit is reached (ERR_WORKER_OUT_OF_MEMORY).
    worker.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}
```

Results cross the thread boundary by structured clone, so `document` arrives
as a `Uint8Array`; wrap it with `Buffer.from(document)` where a `Buffer` is
needed.

## Revision-fidelity check

The publication checks always run. `revisionFidelity: true` adds a second,
independent check of the final bytes: it reads each part of the published
package and of both inputs and requires Accept All and Reject All of every
part to match, using docx-core's revision-fidelity checker. A difference
that `unrepresentedChanges` names in full does not count: the quoted words of
a header or footer, a link address, the named properties of a content
control, or a footnote separator without words. Any other mismatch
throws `REVISION_FIDELITY_VIOLATION` (`ComparisonProofFailure`) with side,
part and location details. It costs one more read and projection of the
three packages. The MCP `compare_documents` tool turns it on by default.

## Diagnostics

`result.diagnostics.degradations` lists every place the comparison
deliberately took a coarser path than its best one, as
`{ kind, story, count }`:

| Kind | Meaning |
|---|---|
| `runAnchorAlignmentCapped` | Aligning the runs of a paragraph pair passed its size cap; runs were matched by text alone. |
| `paragraphJoinGapCapped` | One gap was too large to look for paragraphs joined or split; they show as deleted and inserted. |
| `paragraphJoinBudgetExhausted` | The budget for join and split detection ran out; the rest of the comparison does not look for them. |
| `noteDefinitionFallback` | A footnote or endnote could not be compared in place and is tracked as a whole definition. |
| `storyPartLeftUncompared` | A header or footer part was published as the revised side's part without comparison; it is listed in `unrepresentedChanges`. |
| `tableGuardRetried` | The table-topology guard refused a nested story, which was compared again with the guard off; the final proofs still apply. |
| `noteLifecycleRerun` | Marking inserted or deleted notes failed a safety check and was undone and redone. |
| `numberingPartUnreadable` | A numbering part could not be parsed; list labels were compared without it. |
| `alignmentCellCapExceeded` | An alignment passed its size cap (about 2 billion cells); only content found exactly once on each side was paired, so more shows as deleted and inserted. |
| `alignmentPreferenceCapped` | An alignment passed its size cap (1 billion cells) for choosing among equally long alignments by formatting, list label or section break; the longest one was kept without that choice. |
| `statisticsAlignmentCapped` | The statistics for a very long paragraph passed their size cap; its counts come from a simpler alignment and may differ slightly. |

An empty list means the comparison took its best path everywhere. A
degradation costs readability, not correctness: more content shows as
deleted and inserted, and the Accept/Reject check still applies. The
exception is `storyPartLeftUncompared`: that part's differences are not
tracked, and the part is listed in `unrepresentedChanges` (only some such
paths record the degradation yet, #1677). The field is absent where
degradations cannot be recorded (no async context).
`result.unrepresentedChanges`, when present, lists differences the redline
does not track (see What it compares).

## Statistics

`result.stats` (`CompareStats`) describes the redline the comparison
publishes. Revisions already present in either input are never counted,
with one exception: `styleDefinitionChanges` counts an original's own
definition record when the comparison writes it into the output, so that Reject All still shows the original.

| Field | Meaning |
|---|---|
| `insertions` / `insertedRanges` | Contiguous stretches of content the comparison marks as inserted. Equal values; `insertedRanges` names the unit. A wrapper holding only a bookmark or comment boundary shows nothing and is not counted. Not an inventory of every `w:ins` element in the package. |
| `deletions` / `deletedRanges` | The same for deleted content. |
| `modifications` / `modifiedParagraphs` | Paragraphs present in both documents whose text the redline changes: they hold inserted or deleted content beside unchanged content (or both kinds). A wholly inserted or deleted paragraph, a move, a split or merge (its paragraph mark and joining whitespace), and runs that were only re-segmented do not count. |
| `insertedAtoms` / `deletedAtoms` | Inserted and deleted units under `atomMetricVersion` (`tagged-token-v1`): word, whitespace and edge-punctuation tokens plus supported non-text leaves. A paragraph split adds one inserted atom per new paragraph mark; a merge one deleted atom per removed mark. |
| `formatChanges` / `formatChangeAtoms` | Stretches of text whose direct formatting the redline changes without changing the text, and their units. When one run's text and formatting both change, its unchanged text counts here once; its inserted and deleted text count as insertions and deletions. |
| `insertedTableRows` / `deletedTableRows` | Whole table rows the comparison marks as inserted or deleted, nested tables included. |
| `moves` / `movedParagraphs` | Detected moves, one per source/destination pair, and those whose source is a whole paragraph. Moved content is never also counted as inserted or deleted: a pure move reports `moves > 0` with every insertion and deletion field at 0. |
| `moveFromRanges` / `moveToRanges` | Move-source and move-destination revision ranges; one whole-paragraph move usually yields more than one of each. |
| `styleDefinitionChanges` | Formatting changes recorded in style definitions: one per `w:pPrChange` / `w:rPrChange` the comparison writes into the styles part, an original's own record carried over included. A record already in the revised document that the comparison leaves alone is not counted. Style differences that are not recorded (a style in one document only, a changed `w:basedOn`, `w:next` or table-style property, or changed document defaults) are listed in `unrepresentedChanges` with scope `style` instead. A redline whose only difference is a style's paragraph or run formatting (for example `Normal`'s font size) reports this above 0 with every story count, `formatChanges` included, at 0. |
| `numberingLevelChanges` | Always 0. A changed list definition, a level's indent included, is listed in `unrepresentedChanges` with scope `numbering`; see What it compares. |

Known limitation: when moved content matches unmoved inserted or deleted
text in the same paragraph, `insertedAtoms` and `deletedAtoms` can undercount
that edit (down to zero) while the ranges are still counted
([#1153](https://github.com/UseJunior/safe-docx/issues/1153)). The redline
itself is not affected.

## Runtime support

CI tests Node 20 and 22. `engines` requires Node 20.16.0 or later, the first
Node 20 with `process.getBuiltinModule`; on Node 22 use 22.3.0 or later.

The input safety checks (DOCTYPE and nesting refusals), the time budget, the
quiet parsing and `diagnostics.degradations` are carried in an async context
reached through `process.getBuiltinModule`, which Node provides from 20.16.0
and 22.3.0. On an older Node, as in a browser, the comparison still runs and
its publication proofs still apply, but those four do not. Use Node 20.16+ or
22.3+ for untrusted input.

Outside Node the package root resolves to a build that imports no Node
module, so it can be bundled for a browser. `npm run check:packed-consumers`
bundles the packed package with esbuild and runs a comparison with no
`process` or `Buffer` present; it returns the redline as a `Uint8Array`. Pass
inputs created in the same realm as the package: admission checks
`instanceof Uint8Array`, so bytes from another frame or VM context are
refused. The declarations still name Node's `Buffer` (`CompareResult.document`
and the inputs), so a TypeScript project without `@types/node` needs
`skipLibCheck: true`; narrowing them to `Uint8Array` is a later breaking change.

## Security notes

- Inputs are untrusted ZIP and XML: limits are checked before parsing, and
  nothing is fetched or executed (external relationship targets are compared
  as text, never resolved). On Node 20.16+ or 22.3+ a DOCTYPE is also
  refused and nesting is bounded (see Runtime support).
- With `errorDetail: 'full'` error messages can quote document text; the
  default, `'redacted'`, keeps it out (see Errors).
- For hostile input, also bound memory and wall time with the worker recipe
  under Time budget.
- Concurrent comparisons in one process each keep their own time budget,
  degradations and parse settings, carried per call in an async context.

## Determinism

The same inputs and options give the same bytes, whatever the clock: every
zip entry has a fixed date, ordering never uses locale collation, nothing is
random, and a comparison without `date` reads the
clock once, so every revision it writes carries the same timestamp. With a
fixed `date` or `date: null` the output does not depend on when it ran. CI
checks recorded digests on every supported Node version.

## Which package the output is built from

The output package always starts from the revised DOCX archive. Safe DOCX adds tagged revision markup to that package while preserving revised-side package metadata and parts, including relationship and content-type topology, section properties, headers and footers, and revision-session identifiers.

Publication fails closed with `TaggedPublicationSafetyError` (code `PUBLICATION_PROOF_FAILED`) when the tagged result cannot satisfy its safety gates. The public API does not silently switch to a legacy reconstruction result.

## Breaking migration

### After 0.30.0

The package root exports 45 names instead of 96: what callers import and the
types those names use (`API_REPORT.md` lists them). The 52 removed names are in
`API_REMOVAL_INVENTORY.md`. `./node` still equals the root and `./markdoc` is
unchanged.

- Error classes other than `ComparisonError` and `DocumentTooLargeError`: branch
  on `comparisonErrorInfo(error)` (see Errors).
- `validateFieldStructure`: import it from `@usejunior/docx-core`.
- `COMPARE_REVISION_GROUPINGS`: the type `CompareRevisionGrouping` holds the
  values, and `parseCompareRevisionGrouping` checks a string and throws if it is
  not one of them.

### 0.27.0

- `errorDetail` defaults to `'redacted'`; pass `'full'` for the previous
  messages, details and causes.
- `engines.node` is `>=20.16.0`.
- The `./dist/*` deep-import path is gone: import from the package root,
  `./node` or `./markdoc`.
- Removed exports (listed in `API_REMOVAL_INVENTORY.md`):
  `compareDocumentsAtomizer` (use `compareDocuments`, or `./markdoc` for
  docx-markdoc's attribution comparison), `countWords`,
  `hasFldCharInsideDel`, and the reconstruction-era types
  (`ComparisonStrategy`, `ReconstructionMode`, `Reconstruction*`,
  `AncillaryFallbackDiagnostics`, `TaggedTreeFallbackDiagnostics`).
- `ComparisonDegradationKind` no longer has `orphanBookmarkRepaired`, which
  was never reported.

### Before 0.27.0

The public `CompareOptions` surface no longer accepts `engine`, `comparisonStrategy`, `reconstructionMode`, `premergeRuns`, or `maxWordRefinementChangeRanges`. JavaScript callers that pass one of those retired keys receive a `TypeError`; TypeScript callers receive a type error.

Callers that previously selected `reconstructionMode: 'rebuild'` received an original-based package. After upgrading, expect revised-side package provenance instead: revised rsids, `sectPr`, headers and footers, content types, relationships, and other package parts are authoritative. If downstream code compared package metadata or assumed original-side identities, update those assertions to the revised document. Accepting all revisions should reproduce the revised text projection; rejecting all revisions should reproduce the original text projection.

`CompareResult` now reports `engine: 'tagged-tree'`. Remove caller branches and
telemetry for `comparisonStrategyRequested`, `comparisonStrategyUsed`,
`comparisonStrategyFallbackReason`, `taggedTreeFallbackDiagnostics`,
`reconstructionModeRequested`, `reconstructionModeUsed`, `fallbackReason`,
`fallbackDiagnostics`, `ancillaryFallbackDiagnostics`, `rebuildSafetyDiagnostics`,
and `inplaceSuccessDiagnostics`; those fields described implementations and
fallbacks that no longer exist. Publication failures are thrown as typed errors,
including `TaggedPublicationSafetyError`, rather than returned as fallback metadata.
JavaScript reads of a retired result field now return `undefined`.
When `unrepresentedChanges` has no value, the public result now omits that
optional own property instead of returning it with the value `undefined`.

`AncillaryStorySafetyError` exposes its current `issues` only. Remove callers of
the deleted `attempts` property and `AncillaryStorySafetyAttempt` type; the sole
tagged publisher does not make reconstruction-mode attempts.

## License and support

Apache-2.0 (see `LICENSE`; third-party notices and provenance in
`docs/PROVENANCE.md`). Runtime dependencies: `@usejunior/docx-core`,
`@xmldom/xmldom` and `jszip`. The package is pre-1.0, so a breaking change
ships in a minor release and is listed under Breaking migration: the API
report (`API_REPORT.md`) records the public surface, and
`API_REMOVAL_INVENTORY.md` lists what has been removed. Issues: https://github.com/UseJunior/safe-docx/issues.
Performance figures are in `docs/BENCHMARK.md`; the design is in
`docs/ARCHITECTURE.md`.

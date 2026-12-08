## ADDED Requirements

### Requirement: Comparison Errors Carry A Stable Code And Family

Every error `compareDocuments` or `compareDocumentsAtomizer` raises, other than `TypeError` for option misuse, SHALL carry a string `code` and a `family` that is one of `UnsupportedContent`, `ComparisonProofFailure`, `ComparisonInputError`, `ComparisonTimeout` or `ComparisonInternalError`, and MAY carry `hint`, `detail` and `cause`. An error that is none of the known kinds SHALL be wrapped exactly once at the public boundary as `ComparisonInternalError` with the original as `cause`. A `ComparisonProofFailure` SHALL NOT be reported as a supported-content refusal.

#### Scenario: an unsupported construct is refused with its documented code

- **WHEN** a comparison meets content the engine does not support, such as a revision inside a text box it cannot represent
- **THEN** the error's `family` is `UnsupportedContent` and its `code` names the construct

#### Scenario: an unexpected internal error is wrapped once with its cause

- **WHEN** a stage throws an error that is not a known comparison error
- **THEN** the caller receives one `ComparisonInternalError` whose `cause` is the original error

#### Scenario: a refused publication proof is a proof failure

- **WHEN** the publication gate's Accept/Reject proof fails on the comparison's own result
- **THEN** the error's `family` is `ComparisonProofFailure` and its detail names the failed checks

### Requirement: Comparison Admits Input Once Within Limits

Before starting comparison, the comparison SHALL check each input once: its type, that it is not a CFB/OLE2 file (a legacy `.doc` or an encrypted package), that it is a zip archive, its entry count, each entry's and the total inflated size, the compression ratio, and the number of paragraphs in its main document part. Defaults SHALL lie above the largest document in the pinned corpus, except that the paragraph limit SHALL be set from measured heap use as a heuristic, so a document far too large for a default Node heap is refused rather than exhausting it (it is not a memory bound); a `limits` option SHALL override every default. The paragraph limit SHALL apply to the paragraphs each side would compare once long runs of unchanged paragraphs are set aside (see Comparison Sets Aside Unchanged Runs). An input that would compare more paragraphs than the limit SHALL raise a `ComparisonInputError` with code `DOCUMENT_TOO_LARGE` before the comparison of those paragraphs starts; when set-aside runs cannot be restored and the full documents exceed the limit, the refusal SHALL come before the full comparison, after the reduced one. The error SHALL carry both inputs' compared paragraph counts, both documents' own paragraph counts and the limit applied, also under redacted error detail. A failed check SHALL raise a `ComparisonInputError` with a code per check and SHALL write nothing to stdout or stderr. Every XML part the comparison parses SHALL be refused as a `ComparisonInputError` when it carries a document type declaration (`XML_DOCTYPE_REFUSED`) or nests elements deeper than `limits.maxXmlDepth` (`XML_DEPTH_EXCEEDED`), wherever in the package the part is.

#### Scenario: a legacy binary document is refused before parsing

- **WHEN** an input is a CFB/OLE2 file
- **THEN** the comparison raises a `ComparisonInputError` whose code identifies a CFB/OLE2 input, and no archive is opened

#### Scenario: an over-limit archive is refused

- **WHEN** an input's inflated size exceeds the configured limit
- **THEN** the comparison raises a `ComparisonInputError` whose code identifies the exceeded limit

#### Scenario: a document over the paragraph limit is refused with its counts

- **WHEN** either input would compare more paragraphs than `limits.maxParagraphs`
- **THEN** the comparison raises a `ComparisonInputError` with code `DOCUMENT_TOO_LARGE`, carrying both inputs' compared and document paragraph counts and the limit, before any comparison work starts, and a higher `maxParagraphs` admits the same pair

#### Scenario: a long document with local edits is admitted past the paragraph limit

- **WHEN** both documents hold more paragraphs than `limits.maxParagraphs`, but the paragraphs left after setting aside unchanged runs fit within it
- **THEN** the comparison admits the pair and returns the same redline as with a limit above the documents' own counts

#### Scenario: malformed input produces no console output

- **WHEN** an input is truncated, lacks `[Content_Types].xml` or holds malformed XML
- **THEN** the comparison raises its documented error and nothing is written to stdout or stderr

#### Scenario: a part with a DOCTYPE or excessive nesting is refused

- **WHEN** the main document or a secondary story part carries a document type declaration, or an input nests elements deeper than `limits.maxXmlDepth`
- **THEN** the comparison raises a `ComparisonInputError` with code `XML_DOCTYPE_REFUSED` or `XML_DEPTH_EXCEEDED`, and a higher `maxXmlDepth` admits the deeply nested input

### Requirement: Comparison Sets Aside Unchanged Runs

Before comparing, the comparison SHALL pair the top-level body blocks (paragraphs and tables) of the two documents whose XML is equal apart from revision-session stamps. In each long run of consecutive paired blocks, it SHALL keep context blocks at both ends and replace the rest, on both sides, with one placeholder. It SHALL compare the reduced pair as one document, so that a move between changed windows is still detected, and then restore the revised blocks in place of each placeholder. Only a self-contained block SHALL be set aside: one holding no section properties, note or comment reference, comment range, relationship reference, drawing, text box, embedded object or data binding, no revision already in the input, no field or bookmark that opens, separates or closes outside it, no position inside a complex field that opens in an earlier block, no bookmark id written other than as a plain decimal below 2^53, and no paragraph id or bookmark id or name that occurs elsewhere in either package. A block whose markup the comparison cannot read plainly (a scoped namespace declaration, single-quoted or entity-bearing attribute values), or that uses a prefix bound to different namespaces in the two documents, SHALL be compared, not set aside; documents whose main part holds a comment, CDATA section, processing instruction or document type declaration, or a complex field character outside the body's blocks, SHALL be compared in full. When the documents cannot be planned this way at all, the comparison SHALL compare them in full rather than refuse them. Blocks can differ in XML and still share the key by which the comparison aligns top-level blocks (same text with different formatting, or empty paragraphs holding only paragraph properties), and where several alignments are equally long the comparison chooses among them by its own rules, list labels included. A pair SHALL therefore be set aside only when every longest alignment of the two bodies by those keys pairs those blocks, every longest alignment of the reduced bodies pairs each placeholder with its counterpart, and setting the runs aside changes no kept block's key and no list-label preference between kept blocks. The comparison SHALL check that it aligned the reduced bodies by the keys the plan expected. Accept All of the redline SHALL equal the revised document and Reject All SHALL equal the original, as for the full comparison. The redline SHALL equal the full comparison's, apart from the numbering of revision identifiers, which stay unique, and set-aside blocks, which SHALL be restored as the revised document writes them; the statistics SHALL be equal. When a placeholder does not come back exactly once and unchanged, the comparison renames a bookmark that a set-aside block names, that would be named differently with the set-aside blocks present, or whose renaming changes a kept block's alignment key, or the comparison aligned the reduced bodies by other keys than planned, the comparison SHALL compare the full documents instead. Within the paragraph limit, the comparison SHALL use a plan only when the reduced pair keeps at most half of the paragraphs. Comparisons that address positions in the inputs (revision attribution ranges) SHALL compare the full documents.

#### Scenario: a redline with unchanged runs set aside matches the full comparison

- **WHEN** a long document is compared with a revision that changes a few paragraphs
- **THEN** the redline, renumbering revision identifiers in order of appearance, and the statistics equal those of the full comparison, and Accept All and Reject All reproduce the revised and original text

#### Scenario: a move across a set-aside run is still detected

- **WHEN** a paragraph moves from before a long unchanged run to after it
- **THEN** the comparison reports the same move as the full comparison

#### Scenario: content that depends on the rest of the document is never set aside

- **WHEN** an unchanged block holds section properties, a note reference, a relationship reference, or a field or bookmark that opens in one block and closes in another
- **THEN** that block is compared, not set aside

### Requirement: Comparison Reports Degradations

`CompareResult.diagnostics.degradations` SHALL list every deliberate fallback the comparison took, each with a kind and the story it applied to: a capped alignment window, an exhausted join budget, a note-definition fallback, a story part carried whole, a table-guard retry, a note lifecycle rerun, and an unreadable numbering part. A comparison that took no fallback SHALL report an empty list.

#### Scenario: a capped alignment is reported

- **WHEN** a run-anchor alignment exceeds its cell cap
- **THEN** `diagnostics.degradations` holds an entry of the capped-alignment kind for that story

#### Scenario: a full comparison reports no degradation

- **WHEN** a comparison completes without any fallback
- **THEN** `diagnostics.degradations` is empty

### Requirement: Comparison Error Detail Can Be Redacted

The comparison SHALL accept `errorDetail: 'redacted' | 'full'`. With `'redacted'`, no error message or error field SHALL contain document text. Until the 1.0 release the default SHALL be `'full'`; from 1.0 it SHALL be `'redacted'`.

#### Scenario: redacted errors contain no document text

- **WHEN** a comparison fails with `errorDetail: 'redacted'`
- **THEN** `JSON.stringify` of the error contains no paragraph text from either input

### Requirement: Comparison Output Is Deterministic

For the same inputs and options, the comparison SHALL return byte-identical output regardless of the system clock, both with a fixed `date` and with `date: null`, on every supported Node version. Parts the comparison writes SHALL carry a fixed zip entry timestamp.

#### Scenario: different clocks give identical bytes

- **WHEN** the same pair is compared with the same fixed `date` under two different system clocks
- **THEN** the two packages have the same SHA-256

#### Scenario: dateless output is clock-independent

- **WHEN** the same pair is compared with `date: null` under two different system clocks
- **THEN** the two packages have the same SHA-256 and carry no revision date

### Requirement: Comparison Honors A Time Budget

The comparison SHALL accept `timeBudgetMs`, check it inside its alignment loops and at stage boundaries, and raise a `ComparisonTimeout` error once it is exceeded. Bounding memory and hard hangs SHALL be documented as running the comparison in a worker thread with resource limits.

#### Scenario: an exceeded budget raises a timeout

- **WHEN** a comparison runs past its `timeBudgetMs`
- **THEN** it raises an error whose `family` is `ComparisonTimeout`

### Requirement: Comparison Stats Cover The Main Story

`CompareResult.stats` SHALL count insertions, deletions and modifications in the main document story only, and the field documentation SHALL say so.

#### Scenario: header-only edits do not change stats

- **WHEN** the only change between the inputs is in a header
- **THEN** `stats` reports no insertions, deletions or modifications

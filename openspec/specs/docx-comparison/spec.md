# docx-comparison Specification

## Purpose
TBD - created by archiving change add-wmlcomparer-core-types. Update Purpose after archive.
## Requirements
### Requirement: Correlation Status Enumeration

The system SHALL provide a `CorrelationStatus` enum with `Nil`, `Normal`,
`Unknown`, `Inserted`, `Deleted`, `Equal`, `Group`, `MovedSource`,
`MovedDestination`, and `FormatChanged`. Statuses SHALL describe tagged nodes or
serialized tracked ranges and SHALL NOT require a flattened comparison atom.

#### Scenario: Tagged nodes receive correlation status

- **WHEN** aligned content exists only on the revised side
- **THEN** the corresponding tagged node's `correlationStatus` is `Inserted`

#### Scenario: Matched formatting difference receives format status

- **WHEN** a `both` node has equal text and a scoped direct-property delta
- **THEN** its `correlationStatus` is `FormatChanged`

### Requirement: Abstract XML Element Representation

The system SHALL provide a `WmlElement` interface that abstracts OOXML XML elements with properties for `tagName`, `attributes`, `children`, `textContent`, and optional `parent` reference.

#### Scenario: Element with text content

- **WHEN** a `<w:t>` element is parsed
- **THEN** a `WmlElement` is created with `tagName: "w:t"` and `textContent` containing the text value

#### Scenario: Element with attributes

- **WHEN** an element has attributes like `pt14:Unid="abc123"`
- **THEN** the `WmlElement.attributes` contains `{ "pt14:Unid": "abc123" }`

### Requirement: Package Part Identification

The system SHALL provide an `OpcPart` interface with `uri` (e.g., `"word/document.xml"`) and `contentType` properties to identify the source location of content within the DOCX ZIP structure.

#### Scenario: Part from main document

- **WHEN** content is extracted from `word/document.xml`
- **THEN** the `OpcPart.uri` is `"word/document.xml"`

### Requirement: Legal Numbering Continuation Pattern Detection

The system SHALL detect "continuation patterns" in legal numbering where a paragraph at `ilvl > 0` continues a flat sequence rather than creating a nested hierarchy. When detected, the system SHALL use the effective level (level 0) properties instead of the declared level.

A continuation pattern exists when:
1. The paragraph is the first at this level in the current sequence, AND
2. The level's `start` value equals the parent level's counter + 1

#### Scenario: Orphan list item renders with parent format

- **GIVEN** a list with format strings `%1.` (level 0) and `%1.%2` (level 1)
- **AND** paragraphs 1-3 are at `ilvl=0` numbered 1, 2, 3
- **WHEN** paragraph 4 is at `ilvl=1` with `start=4`
- **THEN** the display number is `4.` (using level 0 format with level 1 counter)
- **AND** NOT `3.4` (which would result from literal `%1.%2` evaluation)

#### Scenario: Proper nested list renders hierarchically

- **GIVEN** a list with format strings `%1.` (level 0) and `%1.%2` (level 1)
- **AND** paragraph 1 is at `ilvl=0` numbered 1
- **WHEN** paragraph 2 is at `ilvl=1` with `start=1`
- **THEN** the display number is `1.1` (proper hierarchy)

#### Scenario: Continuation pattern inherits formatting

- **WHEN** a continuation pattern is detected
- **THEN** the effective level's run properties (bold, underline, etc.) are applied
- **AND** the effective level's paragraph properties (tab stops, indentation) are applied

### Requirement: Footnote Sequential Numbering

The system SHALL calculate footnote display numbers sequentially based on document order, NOT using raw XML `w:id` attribute values. The `w:id` is a reference identifier linking `footnoteReference` to footnote definitions; display numbers are determined by the order footnotes appear in the document flow.

#### Scenario: First footnote displays as 1

- **GIVEN** a document with footnotes having XML IDs 2, 5, 3 (in document order)
- **WHEN** the first `footnoteReference` is encountered in document flow
- **THEN** it displays as footnote `1`

#### Scenario: Sequential numbering ignores XML IDs

- **GIVEN** a document with 91 footnotes having XML IDs 2-92
- **WHEN** footnotes are rendered
- **THEN** they display as 1, 2, 3, ..., 91 (sequential)
- **AND** NOT as 2, 3, 4, ..., 92 (raw XML IDs)

#### Scenario: Reserved footnote IDs excluded from numbering

- **GIVEN** XML IDs 0 and 1 are reserved for `separator` and `continuationSeparator` types
- **WHEN** footnote numbering is calculated
- **THEN** reserved IDs are excluded from the sequential count

### Requirement: Footnote Numbering Tracker

The system SHALL provide a `FootnoteNumberingTracker` that:
1. Scans the document for all `footnoteReference` and `endnoteReference` elements in document order
2. Builds a mapping from XML ID to sequential display number (1, 2, 3...)
3. Provides lookup method `getDisplayNumber(xmlId): number`

#### Scenario: Building footnote mapping

- **WHEN** a document is processed
- **THEN** a mapping is built before any rendering occurs
- **AND** the mapping preserves document order

#### Scenario: Custom footnote marks respected

- **WHEN** a `footnoteReference` has `w:customMarkFollows` attribute
- **THEN** automatic numbering is suppressed for that footnote

### Requirement: Move Detection Algorithm

The system SHALL classify moves on tagged subtrees. It SHALL first pair exact
subtree signatures, then globally pair residual original/revised candidates using
word Jaccard and containment similarity. Residual matching SHALL be one-to-one,
deterministic, independent of candidate enumeration order, and governed by the
configured threshold, minimum word count, and case behavior.

Matching SHALL reject overlapping and ancestor/descendant conflicts, the two
paragraph representatives of one `both` node, and candidates whose fields,
ranges, tables, text boxes, notes, or preserved input revisions cannot be emitted
safely. Repeated equal or similar blocks SHALL receive stable move names and IDs.

#### Scenario: Exact move matching precedes fuzzy matching

- **GIVEN** exact-signature and merely similar residual move candidates
- **WHEN** tagged move classification runs
- **THEN** every safe exact pair SHALL bind before residual fuzzy pairing begins

#### Scenario: Residual matching is globally deterministic

- **GIVEN** repeated similar original and revised subtrees with tied scores
- **WHEN** candidates are enumerated in different orders
- **THEN** the same one-to-one move pairs, names, and IDs SHALL be produced

#### Scenario: Paired paragraph representatives are not moves

- **GIVEN** original and revised candidates whose nearest paragraphs are the two representatives of one `both` node
- **WHEN** fuzzy move classification runs
- **THEN** those candidates SHALL remain ordinary changes rather than a move pair

### Requirement: Jaccard Word Similarity

The system SHALL provide portable `jaccardWordSimilarity()` and
`wordContainmentSimilarity()` string functions. Jaccard similarity SHALL
tokenize strings into word sets and return intersection size divided by union
size from `0.0` to `1.0`. Containment similarity SHALL report how completely the
smaller word set occurs in the larger. Both SHALL support explicit
case-sensitive or case-insensitive comparison without an external diff library.

#### Scenario: Identical text returns one

- **WHEN** `jaccardWordSimilarity()` compares "hello world" with "hello world"
- **THEN** it SHALL return `1.0`

#### Scenario: Contained phrase scores complete containment

- **WHEN** `wordContainmentSimilarity()` compares "quick brown fox" with "the quick brown fox jumps"
- **THEN** it SHALL return `1.0` for the smaller word set's containment

### Requirement: Move Detection Settings

The system SHALL provide configurable settings for move detection:
- `detectMoves`: Enable/disable move detection (default: `true`)
- `moveSimilarityThreshold`: Jaccard threshold for move matching (default: `0.8`)
- `moveMinimumWordCount`: Minimum words for move consideration (default: `3`)
- `caseInsensitive`: Case-insensitive similarity matching (default: `false`)

#### Scenario: Move detection disabled

- **WHEN** `detectMoves` is `false`
- **THEN** `detectMovesInAtomList()` returns immediately without modification
- **AND** relocated content appears as separate `w:del` and `w:ins` elements

#### Scenario: Custom threshold applied

- **GIVEN** `moveSimilarityThreshold: 0.5`
- **WHEN** blocks have 55% word overlap
- **THEN** they are converted to moves

### Requirement: Tracked move ranges are structurally paired

The system SHALL emit exactly one source range and one destination range per
logical tagged move. Each direction SHALL have one balanced start/end pair with
a schema-valid integer identifier, both directions SHALL share one non-empty
move name, and wrapper revision identifiers SHALL remain independent from range
identifiers.

#### Scenario: Tagged emission produces one range pair per logical move

- **GIVEN** one tagged move whose source spans a complete paragraph
- **WHEN** the tagged serializer emits tracked move markup
- **THEN** exactly one `w:moveFromRangeStart` / `w:moveFromRangeEnd` pair SHALL be emitted
- **AND** exactly one `w:moveToRangeStart` / `w:moveToRangeEnd` pair SHALL be emitted
- **AND** each end SHALL reuse its start identifier and both directions SHALL use the same non-empty move name

### Requirement: Format Change Info Interface

The system SHALL provide a `FormatChangeInfo` interface with:
- `oldRunProperties`: The `w:rPr` element from the original document (may be null)
- `newRunProperties`: The `w:rPr` element from the modified document (may be null)
- `changedProperties`: Array of friendly property names that differ (e.g., "bold", "italic")

#### Scenario: Bold added

- **GIVEN** original text has no bold formatting
- **AND** modified text has `<w:b/>` in `w:rPr`
- **WHEN** format change is detected
- **THEN** `changedProperties` contains `"bold"`

#### Scenario: Multiple properties changed

- **GIVEN** original text has `<w:b/>`
- **AND** modified text has `<w:i/>` and `<w:u/>`
- **WHEN** format change is detected
- **THEN** `changedProperties` contains `"bold"`, `"italic"`, `"underline"`

### Requirement: Format Change Detection Algorithm

The system SHALL detect direct formatting differences between the original and
revised representatives of `both` tagged nodes. It SHALL normalize the relevant
run, paragraph-mark, paragraph, row, cell, or section property snapshots; ignore
existing property-change children while comparing live properties; and attach a
scoped `PropertyDelta` containing original/revised snapshots and friendly changed
property names. Effective formatting resolved through styles remains explicitly
out of scope unless separately supplied.

#### Scenario: Equal text becomes bold

- **GIVEN** a `both` run node with equal text, no original `w:b`, and revised `w:b`
- **WHEN** tagged property detection runs
- **THEN** it SHALL attach a run-scoped property delta naming `bold`

#### Scenario: Existing property revisions do not become live differences

- **GIVEN** representatives whose live properties are equal but whose prior `w:rPrChange` histories differ
- **WHEN** tagged property detection runs
- **THEN** no new direct-formatting delta SHALL be created solely from that history

### Requirement: Run Property Extraction

The system SHALL extract direct run-property snapshots from each representative
of a tagged run and SHALL return `null` when the representative has no direct
`w:rPr`. Extraction SHALL preserve the source tree and prior revision provenance.

#### Scenario: Properties are extracted from both representatives

- **GIVEN** a `both` run whose original and revised `w:rPr` differ
- **WHEN** run properties are extracted
- **THEN** separate original and revised snapshots SHALL be returned without mutating either representative

### Requirement: Run Property Normalization

The system SHALL normalize direct property snapshots for semantic comparison by
removing prior property-change history, normalizing insignificant XML variation,
and applying deterministic child ordering. It SHALL NOT discard meaningful
property values or rewrite the source representatives.

#### Scenario: Equivalent property order compares equally

- **GIVEN** two `w:rPr` snapshots with the same properties in different child order
- **WHEN** the snapshots are normalized
- **THEN** their normalized forms SHALL be equal

### Requirement: Run Property Comparison

The system SHALL compare normalized direct run-property snapshots and SHALL
return both equality and the friendly names of changed properties. Missing and
present snapshots SHALL compare according to their semantic property values,
including toggle removal.

#### Scenario: Removing bold is reported

- **GIVEN** original direct run properties contain `w:b` and revised properties do not
- **WHEN** the snapshots are compared
- **THEN** equality SHALL be false and changed properties SHALL include `bold`

### Requirement: Format Change Detection Settings

The system SHALL provide configurable settings for format change detection:
- `detectFormatChanges`: Enable/disable format change detection (default: `true`)

#### Scenario: Format detection disabled

- **WHEN** `detectFormatChanges` is `false`
- **THEN** `detectFormatChangesInAtomList()` returns immediately without modification
- **AND** formatting-only changes appear as Equal content with no revision markup

#### Scenario: Format detection enabled by default

- **WHEN** settings are created with defaults
- **THEN** `detectFormatChanges` is `true`

### Requirement: OpenXML Format Change Markup Generation

The system SHALL generate native Word format change tracking markup (`w:rPrChange`) when format changes are detected.

For format-changed content:
- The current `w:rPr` contains the NEW properties
- `w:rPrChange` is added as a child of `w:rPr` containing the OLD properties
- `w:rPrChange` includes `w:id` and `w:author` attributes, and a `w:date` attribute unless
  the comparison runs with `date: null` (see "Comparison revisions may omit w:date"); the
  examples below show a dated comparison

#### Scenario: Format change markup structure

- **WHEN** atoms are marked as `FormatChanged`
- **THEN** output contains `w:rPr` with new properties
- **AND** `w:rPr` contains `w:rPrChange` child
- **AND** `w:rPrChange` contains the old `w:rPr` properties
- **AND** `w:rPrChange` has `w:id` and `w:author` attributes
- **AND** `w:rPrChange` has a `w:date` attribute unless the comparison runs with `date: null`

#### Scenario: Bold added markup

- **GIVEN** original text with no formatting
- **AND** modified text with bold
- **WHEN** format change markup is generated
- **THEN** output is:
```xml
<w:r>
  <w:rPr>
    <w:b/>
    <w:rPrChange w:id="1" w:author="Author" w:date="...">
      <w:rPr/>
    </w:rPrChange>
  </w:rPr>
  <w:t>text</w:t>
</w:r>
```

#### Scenario: Bold removed markup

- **GIVEN** original text with bold
- **AND** modified text with no formatting
- **WHEN** format change markup is generated
- **THEN** output is:
```xml
<w:r>
  <w:rPr>
    <w:rPrChange w:id="1" w:author="Author" w:date="...">
      <w:rPr>
        <w:b/>
      </w:rPr>
    </w:rPrChange>
  </w:rPr>
  <w:t>text</w:t>
</w:r>
```

### Requirement: Format Change Revision Reporting

The system SHALL include emitted property revisions in `extractRevisions()`
output with type `FORMAT_CHANGE`. Each result SHALL retain the comparison
author and expose the affected paragraph's before/after projection.

#### Scenario: Get format change revisions

- **GIVEN** a document containing emitted `w:rPrChange` markup
- **WHEN** `extractRevisions()` runs after paragraph bookmarks are assigned
- **THEN** the result SHALL include a `FORMAT_CHANGE` revision with its `author`

### Requirement: Property Name Mapping

The system SHALL map OOXML property names to stable friendly names in a portable
`propertyNaming` module used by tagged construction and public statistics. Known
run properties SHALL include `bold`, `italic`, `underline`, `color`, `fontSize`,
`fontFamily`, `strike`, `highlight`, `verticalAlign`, and `caps`. Unknown direct
properties SHALL be reported deterministically rather than collapsed into the
literal `directProperties` placeholder.

#### Scenario: Known property has a friendly name

- **WHEN** a changed `w:sz` property is categorized
- **THEN** the changed-property list SHALL contain `fontSize`

#### Scenario: Unknown property remains distinguishable

- **WHEN** an unrecognized direct property changes
- **THEN** its deterministic OOXML-derived name SHALL be reported
- **AND** it SHALL NOT be reported only as `directProperties`

### Requirement: Side-tagged comparison tree carries both side representatives

The comparison engine SHALL provide a side-tagged tree representation of a
compared document pair in which every node carries a tag of `both`, `original`,
or `revised`.

A `both`-tagged node SHALL hold **two** element representatives — one for the
original side and one for the revised side — because two nodes may be matched
without being identical. It MAY additionally carry a scoped property delta
recording a formatting difference between those representatives.

A property delta SHALL be scoped to the OOXML property level it describes — run
(`w:rPr`), paragraph mark (`w:pPr/w:rPr`), paragraph (`w:pPr`), table row or
cell (`w:trPr` / `w:tcPr`), or section (`w:sectPr`) — and SHALL record a direct
property snapshot of each side. It SHALL NOT record formatting resolved through
the style chain or `docDefaults`; effective-formatting fidelity is out of scope
for this representation.

Content that is textually identical on both sides SHALL be tagged `both` and
SHALL NOT be represented as a deletion paired with an insertion.

#### Scenario: Matched-but-differing nodes retain both representatives

- **GIVEN** a run whose text is identical on both sides but whose direct run properties differ
- **WHEN** the pair is aligned into the tagged tree
- **THEN** the node SHALL be tagged `both` with distinct original and revised representatives
- **AND** it SHALL carry a run-scoped property delta holding each side's direct `w:rPr` snapshot

#### Scenario: Property delta scope matches the property level

- **GIVEN** a paragraph whose `w:pPr` differs between sides while its runs are unchanged
- **WHEN** the pair is aligned
- **THEN** the delta SHALL be recorded at paragraph scope, not run scope

#### Scenario: Equal content is tagged both

- **GIVEN** an original and revised document containing an identical run of text
- **WHEN** the pair is aligned
- **THEN** the corresponding node SHALL be tagged `both`
- **AND** no delete/insert representation of that content SHALL be produced

### Requirement: Each projection is isomorphic to its input side

The engine SHALL define `project(tree, side)` as a total fold retaining nodes
tagged `both` or `side`, and the aligner SHALL satisfy a projection-isomorphism
contract for each side `s`:

- **P1 bijection**: every node of input side `s` corresponds to exactly one tree
  occurrence tagged `both` or `s`, and every such occurrence corresponds to
  exactly one node of input side `s`. An explicitly opaque subtree counts as a
  single atomic input unit and its descendants are not separately accounted;
- **P2 order**: sibling order in `project(tree, s)` equals sibling order in
  input side `s`;
- **P3 containment**: parent/child relationships are preserved, so a projected
  node's parent is the projection of its tree parent;
- **P4 content**: side-specific namespace, name, attributes and text are those
  of side `s`'s representative. Element identity SHALL be namespace URI plus
  local name, never the lexical qualified name, because prefixes are aliasable;
- **P5 opaque payload**: a subtree the engine explicitly declines to model is
  carried through equivalent to the input subtree it stands for.

A subtree the engine does not model SHALL be marked opaque **explicitly**. The
absence of modeled children SHALL NOT be interpreted as a declaration of
opacity, because that is also what an incomplete construction looks like: a
representation that cannot distinguish "not modeled deliberately" from "not
modeled by mistake" certifies the second as the first.

P5 equivalence is **canonical, not byte-level**: attribute order is normalized,
adjacent text nodes are concatenated, CDATA and text are treated alike, and
comments and processing instructions do not participate. Content depending on
those distinctions SHALL NOT be modeled as opaque payload.

Coverage and multiplicity alone SHALL NOT be treated as sufficient. An
obligation stating only that each input node appears exactly once admits
`original = [A, B]`, `revised = [B, A]`, tree `[both(B), both(A)]`, whose
original projection is `[B, A]` rather than `[A, B]`; P2 is what excludes it.

P1-P5 SHALL be checkable against the tree without serializing it.

The contract SHALL be scoped to **IR projection fidelity**. It SHALL NOT be
represented as establishing serializer correctness, accept/reject semantics, or
package and story assembly correctness, each of which is a separate layer with
its own evidence.

#### Scenario: Projections reproduce their input sides

- **GIVEN** any aligned pair
- **WHEN** `project(tree, 'original')` and `project(tree, 'revised')` are evaluated
- **THEN** each SHALL be isomorphic to its input side under P1-P5

#### Scenario: An unmodeled subtree must declare itself opaque

- **GIVEN** a tree node whose input element has child elements
- **WHEN** the node carries no modeled children and is not marked opaque
- **THEN** the contract SHALL report a P1 violation naming the unaccounted children
- **AND** the same shape marked opaque SHALL verify clean

#### Scenario: Reordering that satisfies coverage is rejected

- **GIVEN** an original side ordered `[A, B]` and a revised side ordered `[B, A]`
- **WHEN** a candidate tree orders them `[both(B), both(A)]`
- **THEN** the contract SHALL reject the candidate for violating P2
- **AND** the violation SHALL be reported without requiring serialization

#### Scenario: Contract violations name the offending node

- **WHEN** the P1-P5 checks run against a constructed tree
- **THEN** a violation SHALL raise a distinguishable error naming the failing
  obligation and the offending node
- **AND** the failure SHALL NOT be repaired by a downstream pass

### Requirement: Pre-existing tracked changes are represented by construction invariants

The tagged tree SHALL represent tracked-change markup already present in either
input (`w:ins` / `w:del` from prior authors) under explicit invariants rather
than as opaque transported payload, because the engine splits runs along
provenance boundaries and seeds revision identifiers across preserved roots.

The representation SHALL specify:

- **provenance splitting**: where a comparison-side boundary falls inside a
  pre-existing revision, the split SHALL preserve that revision's author and
  date on every resulting fragment;
- **nesting**: which projection unwraps a comparison revision nested inside a
  pre-existing one;
- **revision-identifier allocation**: identifiers SHALL NOT collide with any
  already present in either input;
- **multi-author relationships**: the model SHALL retain the ordered prior
  revision stacks from both representatives and SHALL define how comparison
  revisions nest relative to them.

After a tagged-tree serializer exists, accept and reject over serialized stacked
revisions from several authors SHALL agree with the corresponding tree
projections. This serialized evidence SHALL pass before offline corpus evidence
is treated as complete.

These invariants SHALL be evidenced on the multi-author corpus before the
representation is exercised on any other class of input.

#### Scenario: Provenance survives a boundary split

- **GIVEN** an original document carrying `w:ins` markup from a prior author
- **AND** a comparison-side boundary falling inside that insertion
- **WHEN** the pair is aligned
- **THEN** every resulting fragment SHALL retain the prior author's attribution and date

#### Scenario: Allocated revision identifiers avoid input collisions

- **GIVEN** inputs that already contain revision identifiers
- **WHEN** the tree allocates identifiers for the comparison's own revisions
- **THEN** no allocated identifier SHALL equal one present in either input

#### Scenario: Serialized multi-author stacks preserve both projections

- **GIVEN** a tagged tree retaining ordered revision stacks from several authors
- **WHEN** the offline serializer emits tracked markup and accept/reject are applied
- **THEN** accept SHALL reproduce the revised tree projection
- **AND** reject SHALL reproduce the original tree projection

### Requirement: Revision identifier reuse is scoped to one logical comparison revision

The comparison evidence gate SHALL treat a revision identifier as identifying
one scoped logical revision signature. A signature consists of the normalized
revision family, author, timestamp, and nearest containing paragraph, table
cell, table row, or table scope. Sibling wrappers MAY share an identifier only
when every component of that signature is equal; the split wrappers then
represent fragments of the same logical revision.

Property-change elements (`w:pPrChange`, `w:rPrChange`, `w:sectPrChange`, the
table property-change forms, and `w:numberingChange`) SHALL share one normalized
property-change family so linked facets of one formatting revision can retain
one identifier. Other element kinds SHALL remain distinct revision families.

Reuse across scopes, normalized families, authors, or timestamps SHALL fail the
evidence gate as an allocator collision. A comparison-authored identifier that
collides with an input identifier carrying a different signature SHALL also
fail. This is a repository safety policy backed by consumer evidence; it SHALL
NOT be represented as an ECMA-376 uniqueness requirement.

#### Scenario: Sibling fragments of one logical revision may share an identifier

- **GIVEN** sibling wrappers with the same identifier, normalized family, author, timestamp, and containing scope
- **WHEN** the revision-identifier evidence gate evaluates them
- **THEN** it SHALL treat them as fragments of one logical revision

#### Scenario: Revision identifier reuse across logical signatures fails

- **GIVEN** wrappers that share an identifier across a different scope, normalized family, author, or timestamp
- **WHEN** the revision-identifier evidence gate evaluates them
- **THEN** it SHALL report `revision-id-reused-across-identities`
- **AND** a comparison-authored collision with a differently signed input revision SHALL report `comparison-id-collides-with-source`

#### Scenario: Linked property-change facets share a normalized logical signature

- **GIVEN** linked property-change elements in the same scope with equal identifier, author, and timestamp
- **WHEN** the revision-identifier evidence gate evaluates them
- **THEN** it SHALL treat those facets as one normalized formatting revision

### Requirement: Tagged migration evidence is capability-complete

Before a comparison capability is removed or changed, the system SHALL record
that capability in a committed tagged-tree characterization
manifest. Each fixture row SHALL identify and hash the fixture, list exercised
capabilities and package parts, report original/revised projection results,
summarize normalized package parts and public statistics, and record tagged-tree
authority, schema, formatting, relationship, auxiliary-definition,
unrepresented-change, and unsupported-story diagnostics.

Historical equality SHALL be characterization rather than a correctness oracle.
A known difference SHALL carry a stable, explicitly adjudicated divergence ID.
The harness SHALL fail when its corpus is unavailable, a fixture or exercised
package part disappears, tagged-tree does not retain sole comparison authority,
or a divergence changes without review.

#### Scenario: Missing corpus evidence fails loudly

- **GIVEN** the strategy-differential corpus is unavailable or incomplete
- **WHEN** the characterization suite runs
- **THEN** the suite SHALL fail rather than skip or report the evidence as passing

#### Scenario: A behavior fix closes an explicit divergence

- **GIVEN** a known tagged defect recorded under a stable divergence ID
- **WHEN** the tagged implementation is corrected
- **THEN** its projection and package invariants SHALL pass
- **AND** removal of the divergence SHALL be an explicit reviewed manifest change

### Requirement: Tagged rationale attribution is exact and private

Markdoc compilation SHALL carry each selected rationale's operation identity as
tagged-tree provenance rather than authored sentinel text. Serialization SHALL
resolve every operation to exactly one bounded interval of generated tracked
revision containers after compatibility rewrites. Operation intervals SHALL be
unambiguous and non-overlapping. Private provenance metadata and omitted
rationale text SHALL NOT occur in any published package part.

#### Scenario: Multiple operations retain disjoint rationale ranges

- **GIVEN** multiple Markdoc operations with selected rationales
- **WHEN** tagged comparison serializes and compatibility-finalizes the redline
- **THEN** each operation SHALL map to one balanced comment range around its own revisions
- **AND** no operation's attributed interval SHALL overlap another operation's interval

#### Scenario: Private attribution data does not leak

- **GIVEN** internal and external rationales compiled under an external-only policy
- **WHEN** the tracked DOCX is published
- **THEN** no private provenance marker or sentinel text SHALL occur in any package part
- **AND** omitted internal rationale text SHALL NOT occur in any package part

### Requirement: Tagged publication owns the complete result package

The comparison engine SHALL build one tracked result by deterministically
reconciling the original and revised packages with tagged story publications,
without consuming a legacy result buffer, merged atom list, or legacy output-mode
decision. The public API SHALL NOT expose a caller-selectable package base.
Accepting every comparison revision SHALL preserve revised semantics, and
rejecting every comparison revision SHALL preserve original semantics, including
each projection's referenced ancillary resources. Publication SHALL own relationship and
content-type closure; headers, footers, notes, comments, people, numbering,
styles, media and custom XML; auxiliary identifier collisions; footnote
reconciliation; text-box and ancillary stories; unrepresented changes; and final
schema, projection, field, bookmark, relationship and formatting-fidelity gates.

Consumer compatibility SHALL run against the complete tagged document using one
revision-ID allocator seeded from every surviving numeric revision identifier.
Bookmark identifiers SHALL NOT seed that allocator. Volatile TOC PAGEREF cache
revisions SHALL be suppressed after compatibility enforcement and before the
final safety and formatting checks. When equal numeric bookmark IDs identify
differently named ranges across the independently authored inputs, the engine
SHALL remap the original-side ID before alignment. When tagged publication would
otherwise create a bookmark-name collision absent from both inputs, the engine
SHALL mint a collision-safe name for the original-side bookmark and SHALL
rewrite that side's complete or fragmented REF, PAGEREF, NOTEREF, HYPERLINK
`\\l`, and TOC `\\b` field targets plus internal-hyperlink anchors across
`word/*.xml` before republishing. Accept All SHALL preserve revised-side names
and targets; Reject All MAY expose the generated internal original-side name.

#### Scenario: Standalone publication has no legacy assembly dependency

- **GIVEN** original and revised packages and their tagged story publications
- **WHEN** the result package is assembled
- **THEN** assembly SHALL succeed without a legacy result buffer or merged atoms
- **AND** normalized main and ancillary package parts SHALL satisfy the publication gates

#### Scenario: One package preserves both source projections

- **GIVEN** original and revised packages with changes in main and ancillary stories
- **WHEN** the comparison package is assembled
- **THEN** accepting every comparison revision SHALL preserve revised semantics and referenced ancillary resources
- **AND** rejecting every comparison revision SHALL preserve original semantics and referenced ancillary resources
- **AND** the caller SHALL NOT select an original-based or revised-based output

#### Scenario: Revision and bookmark identifiers may overlap numerically

- **GIVEN** tagged markup containing the same numeric value in revision and bookmark ID spaces
- **WHEN** consumer compatibility splits a revision wrapper while hoisting bookmarks
- **THEN** the newly allocated revision ID SHALL avoid every surviving revision ID
- **AND** bookmark IDs SHALL remain unchanged

#### Scenario: Original-side bookmark collisions preserve reference targets

- **GIVEN** consumer-compatibility hoisting would duplicate a bookmark name that is unique in each input
- **WHEN** one or more supported original-side bookmark fields or internal hyperlinks target that bookmark across `word/*.xml`
- **THEN** the original-side bookmark and all corresponding original-side field and hyperlink targets SHALL use one collision-safe generated name
- **AND** Accept All SHALL retain the revised-side name and targets while Reject All retains the generated original-side equivalents

#### Scenario: Cross-version bookmark IDs are package-local

- **GIVEN** original and revised packages assign the same numeric bookmark ID to differently named ranges
- **WHEN** tagged publication aligns their bookmark boundaries
- **THEN** the original-side range SHALL receive a collision-safe internal ID before alignment
- **AND** the combined, Accept All, and Reject All projections SHALL contain no comparison-created duplicate or unmatched bookmark boundaries

#### Scenario: Volatile TOC cache changes are suppressed before final gates

- **GIVEN** a TOC PAGEREF field whose instruction and surrounding content are unchanged but whose cached page number differs
- **WHEN** tagged publication is finalized
- **THEN** the cached page number SHALL NOT be emitted as an authored insertion or deletion
- **AND** both cache-insensitive projections SHALL preserve their source TOC

### Requirement: Tagged statistics describe emitted markup

The system SHALL derive range-level comparison statistics from final serialized
tracked markup, after coalescing and splitting around word refinement, bookmarks,
range boundaries, property nodes, opaque subtrees, paragraph and row revisions,
existing revision provenance, and field controls. Modified paragraphs SHALL be
counted by logical tagged node, and paragraph-style deltas SHALL contribute once.

Public atom-named metrics SHALL carry `atomMetricVersion: 'tagged-token-v1'`.
That version SHALL count canonical comparison-text tokens, including whitespace
and edge punctuation, plus supported non-text comparison leaves in the tagged
alignment. A future weighting change SHALL use a new version value.

#### Scenario: Serialized wrapper transformations determine range totals

- **GIVEN** a tagged change whose serializer splits or coalesces tracked wrappers
- **WHEN** comparison statistics are reported
- **THEN** inserted, deleted, moved, and formatting range totals SHALL equal the final emitted markup

#### Scenario: Atom metrics do not silently change units

- **GIVEN** a tagged leaf spanning multiple text tokens
- **WHEN** atom-named statistics are derived
- **THEN** the result SHALL identify the `tagged-token-v1` unit
- **AND** a different weighting SHALL require a new atom metric version

### Requirement: Unsafe tagged publication raises a typed diagnostic error

With the private legacy switch absent, a tagged publication that fails a safety or formatting gate SHALL throw `TaggedPublicationSafetyError`. The error
SHALL carry the failed checks and the existing structured diagnostics; the system
SHALL NOT silently return a degraded or partially assembled result.

#### Scenario: Final safety failure does not degrade silently

- **GIVEN** an authoritative tagged candidate that fails a publication gate
- **WHEN** no private emergency fallback is enabled
- **THEN** comparison SHALL throw `TaggedPublicationSafetyError`
- **AND** the error SHALL identify every failed check and its diagnostics

### Requirement: Comparison refuses WML Strict inputs

Comparison SHALL apply the same conformance-class gate as document load to both
inputs before any Transitional-only stage reads them. A WML Strict input SHALL
throw `UnsupportedConformanceClassError` (code `UNSUPPORTED_CONFORMANCE_CLASS`)
that names the offending side; comparison SHALL NOT return a redline built from
an empty reading of a Strict document.

#### Scenario: [SDX-CONF-03] Comparison refuses a WML Strict input with the same typed error as load

- **GIVEN** a Transitional package and its Strict-namespace rewrite
- **WHEN** `compareDocuments` runs with the Strict package as the original, the revised, or both
- **THEN** each comparison SHALL reject with `UnsupportedConformanceClassError`
- **AND** the error SHALL name the conformance class and the side (`original` or `revised`) whose `word/document.xml` is Strict

### Requirement: Tagged-tree construction is the sole public comparison spine

The ordinary comparison pipeline SHALL construct and publish tracked results
through the tagged tree. The result package SHALL reconcile both input archives
under the fixed dual-projection package contract.
Legacy construction, its private switch, and automatic fallback are absent and
SHALL NOT be selectable through library, CLI, or MCP public inputs. The migration
archive SHALL keep its skipped pre-deletion soak visibly incomplete and SHALL
label later corpus, rollback, and reader checks as post-deletion compensating
evidence rather than retroactive completion.

Public `reconstructionMode`, `comparisonStrategy`, `engine`, `premergeRuns`, and
`maxWordRefinementChangeRanges` options SHALL be absent. Existing schema,
projection, field, bookmark, ancillary-story, relationship, package-integrity,
text-box, auxiliary-sidecar, and formatting-fidelity checks SHALL remain in force.

#### Scenario: Public comparison uses one deterministic tagged publication

- **GIVEN** a document pair and no private emergency override
- **WHEN** the pair is compared through any public entry point
- **THEN** the tagged tree SHALL construct and publish one package whose accept-all projection preserves revised semantics and whose reject-all projection preserves original semantics
- **AND** no public strategy, engine, or reconstruction-mode selector SHALL be accepted
- **AND** no public package-base or provenance selector SHALL be accepted

#### Scenario: Public comparison reports only tagged result metadata

- **GIVEN** a comparison succeeds through the sole tagged publication path
- **WHEN** the public `CompareResult` is inspected
- **THEN** its engine SHALL be `tagged-tree`
- **AND** it SHALL NOT expose requested/used strategy, reconstruction-mode, or legacy-fallback result fields
- **AND** publication failures SHALL be surfaced through typed errors rather than fallback result metadata

#### Scenario: Skipped soak remains explicit

- **GIVEN** migration history in which the authority flip and legacy deletion shipped without the required intervening release/corpus cycle
- **WHEN** the archived completion evidence is reported
- **THEN** the skipped soak task SHALL remain incomplete
- **AND** later corpus, rollback, and reader evidence SHALL be identified as post-deletion compensation rather than as the missing soak

### Requirement: Numbered paragraph reorder reader fidelity

For supported numbered-paragraph reorders, the comparison engine SHALL preserve the numbering and paragraph formatting of each corresponding source state through native and independently checked reader projections. Accept SHALL match the revised state and Reject SHALL match the original state. Changed ordinal values caused by the revised ordering SHALL NOT be treated as numbering loss.

#### Scenario: Reject restores the original numbered paragraph

- **GIVEN** a numbered paragraph with a note moves between stable paragraphs
- **WHEN** all generated revisions are rejected
- **THEN** original paragraph order, text, note binding and numbering SHALL be restored
- **AND** the restored paragraph SHALL NOT become an unnumbered list header unless the original was one

#### Scenario: Accept permits correct renumbering

- **GIVEN** the revised ordering changes a paragraph's automatically displayed ordinal
- **WHEN** all generated revisions are accepted
- **THEN** the numbering SHALL match the revised source state rather than the paragraph's former ordinal
- **AND** neighboring paragraphs SHALL retain their revised formatting without extra empty paragraphs

#### Scenario: Reader agreement does not bypass native formatting failure

- **GIVEN** a candidate matches an independent reader's measured projections but fails native formatting fidelity
- **WHEN** release readiness is evaluated
- **THEN** the candidate SHALL remain blocked until the disagreement is explained and repaired
- **AND** successful schema validation or text-only comparison SHALL NOT override that failure

### Requirement: Complete field deletion preserves paragraph formatting

When all boundaries and contents of complete complex fields are deleted together, the serializer SHALL keep those boundaries inside the deletion rather than emit surviving field objects. It SHALL distinguish complete sequences, including multiple and nested fields, from partial field revisions.

#### Scenario: Complete field deletion does not leave live controls

- **GIVEN** a deleted paragraph contains multiple or nested complete fields
- **WHEN** all generated deletions are accepted
- **THEN** the deleted fields SHALL leave no live field controls
- **AND** the following surviving paragraph SHALL retain its expected formatting

#### Scenario: Partial field controls retain their existing boundary treatment

- **GIVEN** a deleted fragment contains only part of a complex field
- **WHEN** the fragment is serialized
- **THEN** the complete-field exemption SHALL NOT absorb field controls that belong to the surviving field structure

### Requirement: Shared field classification governs comparison cache identity

The comparison system SHALL use the same switch-aware field instruction
classifier as deterministic field refresh when recognizing PAGEREF fields for
TOC cache suppression. Replacing the classifier SHALL NOT broaden suppression
to ordinary PAGEREF fields outside TOC paragraphs or to REF cached results.

#### Scenario: [SDX-FIELD-EVAL-06] TOC PAGEREF identity uses shared classification

- **GIVEN** a PAGEREF instruction with admitted whitespace, case, quoted target,
  and presentation-switch variations inside a TOC paragraph
- **WHEN** comparison constructs its cache-insensitive round-trip projection
- **THEN** it SHALL derive the stable identity through the shared classifier
- **AND** differing cached page numbers SHALL NOT become authored revisions

#### Scenario: [SDX-FIELD-EVAL-07] Suppression boundary remains narrow

- **GIVEN** an ordinary non-TOC PAGEREF field or any REF field
- **WHEN** comparison constructs its round-trip projection
- **THEN** the existing visible cached-result behavior SHALL remain unchanged

### Requirement: Cache suppression never narrows

Comparison cache suppression SHALL recognize every PAGEREF instruction that
keyword matching recognizes. Where the shared classifier declines an
instruction, comparison SHALL still derive a stable identity, because an
unclassifiable instruction still has a volatile page-number cache.

A field instruction SHALL be read from its surviving text; instruction text
inside a deletion revision SHALL NOT be concatenated with it.

#### Scenario: [SDX-FIELD-EVAL-12] Retargeted TOC PAGEREF keeps its cache suppressed

- **GIVEN** a TOC PAGEREF whose instruction was rewritten under tracked changes
- **AND** only its cached page number differs between two revisions
- **WHEN** comparison constructs its round-trip projection
- **THEN** both projections SHALL be identical

#### Scenario: [SDX-FIELD-EVAL-13] Unclassifiable PAGEREF still suppresses its cache

- **GIVEN** a TOC PAGEREF instruction carrying a switch the classifier rejects
- **WHEN** comparison constructs its round-trip projection
- **THEN** it SHALL still derive a stable cache-insensitive identity

### Requirement: Field comparison claims have a local Aspose differential oracle

The repository SHALL provide a local-only Aspose.Words differential oracle for pinned complex-field comparison
pairs. The oracle SHALL classify whether a comparison replaces the whole field or preserves the field scaffolding
and redlines only its cached result. Microsoft Word SHALL remain the primary behavioral oracle; Aspose verdicts
SHALL be treated as corroborating evidence, and divergences SHALL be recorded explicitly rather than hidden.

The local driver SHALL use explicit developer-provided Aspose runtime and license configuration, SHALL skip cleanly
when that configuration is absent, SHALL fail loudly when an explicitly attempted run is invalid, and SHALL NOT
copy license data into the repository, logs, snapshots, or CI artifacts. CI SHALL NOT execute or install Aspose;
it SHALL validate a checked-in deterministic JSON snapshot containing the exact oracle version, fixture hashes,
result revision text, and structural verdicts. CI SHALL reproduce the fixture hashes and SHALL reject a no-op
projection as cached-result-only evidence. The repository SHALL document one command for refreshing that snapshot
locally. Manually inspected full-document observations SHALL be dated separately so refreshing reduced fixtures
cannot silently restamp evidence that was not rerun.

#### Scenario: [ASPOSE-FIELD-01] Instruction changes replace the complete complex field

- **GIVEN** pinned FORMCHECKBOX-to-FORMTEXT, HYPERLINK-retarget, and PAGEREF-retarget fixture pairs
- **WHEN** the local oracle snapshot is refreshed with Aspose.Words 25.10
- **THEN** each verdict records whole-field replacement, including deleted and inserted field-character scaffolding

#### Scenario: [ASPOSE-FIELD-02] A cached-result-only change preserves field scaffolding

- **GIVEN** a pinned NUMPAGES fixture whose instruction is unchanged and whose cached result changes from `3` to `4`
- **WHEN** the local oracle snapshot is refreshed with Aspose.Words 25.10
- **THEN** the verdict records preserved field characters and instruction text with only the cached result redlined

#### Scenario: [ASPOSE-FIELD-03] CI validates evidence without Aspose or its license

- **GIVEN** the checked-in deterministic verdict snapshot and its source fixtures
- **WHEN** the normal test suite runs without an Aspose runtime or license
- **THEN** it validates the snapshot schema, oracle version, fixture hashes, and pinned verdicts without importing Aspose, reading a license, or attempting oracle execution

#### Scenario: [ASPOSE-FIELD-04] Local oracle configuration has a fail-closed trust boundary

- **GIVEN** no local Aspose configuration, or an explicitly configured but invalid runtime or license path
- **WHEN** a developer invokes the oracle refresh command
- **THEN** absent configuration produces a clear non-mutating skip, while invalid attempted configuration fails with sanitized diagnostics and leaves the checked-in snapshot unchanged

#### Scenario: [ASPOSE-FIELD-05] The ILPA trust boundary records agreement and divergence

- **GIVEN** the pinned ILPA original/revised pair and the measured Microsoft Word 16.112 and Aspose.Words 25.10 outputs
- **WHEN** the checked-in trust-boundary snapshot is validated
- **THEN** it records agreement on whole-field deletion, the §14.7.1 parenthetical-enumerator boundary, and the §15.5.5 bold-to-not-bold `rPrChange`; records the manual-oracle document-wide `rPrChange` counts as Word 34 and Aspose 31; keeps safe-docx behavior asserted structurally by the reproducible comparison suite rather than pinned as a self-measurement; and records that Aspose is more surgical than Word at `Giveback),` while Word remains authoritative

### Requirement: Accept-All Removes Tracked Paragraph Section-Break Removals

When accepting all revisions, the system SHALL treat a paragraph-owned `w:sectPr` whose only element child is its `w:sectPrChange` snapshot as a tracked removal of that paragraph-level section break when the `w:sectPrChange` snapshot records at least one prior section property, and SHALL remove that section-properties container from the accept-all projection so no ghost section remains. It SHALL NOT remove the body-level final section-properties container or a paragraph-owned section-properties container that has any live section-property child, and SHALL NOT remove an empty paragraph-owned section-properties container whose snapshot is also empty, because that shape also records an added section break with default properties and cannot be distinguished from removal of a default-property break. Reject-all restoration of the prior section properties SHALL be unchanged.

#### Scenario: accepting a tracked section-break removal does not leave a ghost section

- **GIVEN** an invented candidate whose paragraph-owned `w:sectPr` has no live section-property child and a `w:sectPrChange` snapshot containing at least one prior section property
- **WHEN** accept-all and reject-all projections are compared with their corresponding revised and original source views
- **THEN** both formatting-fidelity scores are exactly 1.0
- **AND** accept-all contains no paragraph-owned section-properties container for the removed break
- **AND** reject-all restores the prior section properties

#### Scenario: live and final section properties are preserved

- **GIVEN** section-properties containers with live formatting children or a body-level final section-properties container
- **WHEN** revisions are accepted
- **THEN** those section-properties containers remain present

#### Scenario: an added default section break survives accept-all

- **GIVEN** a paragraph-owned `w:sectPr` whose only child is a `w:sectPrChange` with an empty `w:sectPr` snapshot
- **WHEN** revisions are accepted
- **THEN** the paragraph-owned section-properties container remains present

### Requirement: Comparison statistics report detected moves

The comparison result SHALL report detected moves in `CompareStats` with `moves` (balanced source/destination move pairs whose named move ranges are both emitted), `movedParagraphs` (moves whose source is a whole paragraph), and `moveFromRanges`/`moveToRanges` (comparison-generated move revision ranges, counted from final serialized markup by the same rule as `insertedRanges`/`deletedRanges`). Moved content SHALL NOT also be counted in insertion, deletion, inserted-atom, or deleted-atom totals. Existing fields SHALL keep their meanings.

#### Scenario: A pure move is distinguishable from an unchanged document

- **GIVEN** two documents whose only difference is a detected paragraph move
- **WHEN** the documents are compared with move detection enabled
- **THEN** `moves` and `movedParagraphs` SHALL each be one and `moveFromRanges`/`moveToRanges` SHALL equal the emitted move wrappers
- **AND** every insertion, deletion, and modified-paragraph field SHALL be zero

#### Scenario: A move and an edit are reported separately

- **GIVEN** a detected paragraph move plus an insertion in another paragraph, or a paragraph split elsewhere
- **WHEN** the documents are compared
- **THEN** the move SHALL be reported in the move fields
- **AND** the edit or split SHALL be reported in the insertion and deletion fields without counting the moved content

#### Scenario: Move fields are zero without detected moves

- **GIVEN** identical documents, or a reordering compared with move detection disabled
- **WHEN** the documents are compared
- **THEN** `moves`, `movedParagraphs`, `moveFromRanges`, and `moveToRanges` SHALL be zero

### Requirement: Readable semantic revision grouping

`compareDocuments` SHALL accept `revisionGrouping: 'token-minimal' | 'readable-semantic'`
and SHALL default to `'readable-semantic'` (`DEFAULT_COMPARE_REVISION_GROUPING`, #1494). Any other value SHALL throw a `TypeError`
before comparison.

With `'readable-semantic'`, the system SHALL regroup each paragraph's
comparison-generated run revisions into change clusters. An unchanged stretch
between two changes SHALL be absorbed when its character length is no greater
than the larger side (deleted or inserted characters) of the change on each
side of it, or when it consists only of whitespace and punctuation; absorption
SHALL repeat until no stretch qualifies. Each cluster SHALL be emitted as one
`w:del` holding the original-side runs (absorbed unchanged runs re-emitted with
`w:delText`) followed by one `w:ins` holding the revised-side runs, and each run
SHALL keep its own run properties. Moves, fields, bookmarks, comment ranges,
note references, pre-existing input revisions (including an input's own
`w:rPrChange`) and every other non-text atom SHALL be barriers that a cluster never crosses. Accept All and Reject All
projections SHALL be identical to those of the token-minimal output.

#### Scenario: A rewritten paragraph with a highlighted placeholder groups into one deletion and one insertion

- **GIVEN** a one-run original paragraph and a heavily rewritten revision containing a separately highlighted placeholder run
- **WHEN** the documents are compared with `revisionGrouping: 'readable-semantic'`
- **THEN** the rewrite SHALL be one `w:del` followed by one `w:ins` between the unchanged leading and trailing text
- **AND** the placeholder SHALL keep its highlight inside the insertion
- **AND** Accept All SHALL yield the revised text and Reject All the original text exactly

#### Scenario: Mixed run formatting does not disable grouping

- **GIVEN** a rewritten paragraph whose cluster spans differently formatted runs, such as a bold defined term or a word whose formatting changed
- **WHEN** the documents are compared with readable semantic grouping
- **THEN** the cluster SHALL still be one deletion followed by one insertion
- **AND** each side SHALL keep its own run formatting in its projection

#### Scenario: Short common words between replacements are absorbed while real anchors stay plain

- **GIVEN** replacements separated by short common words such as "a", "an", "the" and "as", followed by a long unchanged clause
- **WHEN** the documents are compared with readable semantic grouping
- **THEN** the short words SHALL be absorbed into one cluster
- **AND** the long unchanged clause SHALL remain plain text outside any revision

#### Scenario: Non-text atoms are barriers that grouping never crosses

- **GIVEN** rewritten phrases on both sides of a bookmark, a complex field, a note reference, a pre-existing tracked insertion or a pre-existing formatting revision
- **WHEN** the documents are compared with readable semantic grouping
- **THEN** the atom SHALL stay outside the generated clusters, with a separate cluster on each side of it
- **AND** both projections SHALL remain exact and schema-valid

#### Scenario: Readable semantic grouping is the library default

- **GIVEN** a comparison request without `revisionGrouping`
- **WHEN** `compareDocuments` runs
- **THEN** the output SHALL equal the explicit `'readable-semantic'` output
- **AND** an unsupported grouping value SHALL be rejected with a `TypeError`

### Requirement: Comparison revisions may omit w:date

`compareDocuments` SHALL accept `date: null` and SHALL then write no `w:date`
attribute on any revision it creates where ECMA-376 makes `w:date` optional, in
every story part. The move-range start markers `w:moveFromRangeStart` and
`w:moveToRangeStart` (CT_MoveBookmark, where `w:date` is required) SHALL instead
carry the fixed neutral date `1970-01-01T00:00:00Z`. Revisions present in
an input SHALL keep their own `w:date`. An omitted `date` SHALL stamp revisions
with the current time, and a `Date` SHALL stamp them with that time.

#### Scenario: Dateless comparison omits w:date from every revision it creates

- **GIVEN** a pair with body, footnote, endnote, footer and move changes
- **WHEN** it is compared with `date: null`
- **THEN** no story part SHALL contain a generated `w:date` outside the move-range start markers
- **AND** the output SHALL equal the dated output with `w:date` removed, except that generated move-range start markers keep the neutral date, with the same revision count

#### Scenario: Dateless move-range markers keep a neutral date

- **GIVEN** a pair whose comparison detects moves
- **WHEN** it is compared with `date: null`
- **THEN** every generated `w:moveFromRangeStart` and `w:moveToRangeStart` SHALL carry `w:date="1970-01-01T00:00:00Z"`
- **AND** the output SHALL pass the emitted-document schema check

#### Scenario: Dateless comparison keeps the dates of pre-existing revisions

- **GIVEN** a revised input holding an insertion with its own `w:date`
- **WHEN** it is compared with `date: null`
- **THEN** that insertion SHALL keep its `w:date`

#### Scenario: Dateless comparison projects exactly like a dated comparison

- **GIVEN** the same pair compared dated and with `date: null`
- **WHEN** Accept All and Reject All are applied
- **THEN** the projections SHALL be identical

#### Scenario: An omitted or explicit date still stamps comparison revisions

- **GIVEN** a pair
- **WHEN** it is compared without `date` or with an explicit `Date`
- **THEN** revisions SHALL carry the current time or that `Date` respectively

### Requirement: Explicit paragraph style changes are tracked once per aligned paragraph

The comparison engine SHALL detect an addition, removal, or
replacement of the direct `w:pStyle/@w:val` reference on an otherwise aligned
paragraph. It SHALL represent the difference as one paragraph-level format
change regardless of the paragraph's run fragmentation or whether the
paragraph is empty.

The engine SHALL NOT classify inserted, deleted, moved, or text-divergent
paragraphs as paragraph-style-only changes. Direct paragraph formatting,
numbering properties, style-definition changes, and effective-style resolution
are outside this requirement.

#### Scenario: [SDX-CMP-PSTYLE-01] Non-empty paragraph style replacement is detected once

- **GIVEN** aligned original and revised paragraphs with identical text and run properties
- **AND** the original paragraph directly references `Heading1`
- **AND** the revised paragraph directly references `Normal`
- **WHEN** comparison runs with formatting detection enabled
- **THEN** exactly one paragraph-level format change SHALL be reported
- **AND** insertion and deletion counts SHALL remain zero

#### Scenario: [SDX-CMP-PSTYLE-02] Empty paragraph style replacement uses the same classification

- **GIVEN** aligned empty original and revised paragraphs
- **AND** their only substantive difference is direct `w:pStyle`
- **WHEN** comparison runs with formatting detection enabled
- **THEN** exactly one paragraph-level format change SHALL be reported
- **AND** the paragraph SHALL NOT be represented as a delete-and-insert pair

#### Scenario: [SDX-CMP-PSTYLE-03] Run fragmentation does not multiply paragraph changes

- **GIVEN** an aligned paragraph whose unchanged text is split across multiple runs
- **AND** its direct `w:pStyle` reference changes
- **WHEN** comparison runs with formatting detection enabled
- **THEN** exactly one paragraph-level format change SHALL be reported

### Requirement: Paragraph style changes use native paragraph-property revision markup

For each detected paragraph-style change, the comparison output SHALL keep the
revised direct paragraph properties active and SHALL append one
`w:pPrChange` containing the original paragraph properties as a bounded
`w:pPr` snapshot. The change record SHALL carry the comparison author, an
allocated revision identifier and, unless the comparison runs with
`date: null`, the comparison date, and SHALL occupy the schema-defined
position in `w:pPr`.

Accepting the output SHALL expose the revised style and rejecting it SHALL
restore the original style.

#### Scenario: [SDX-CMP-PSTYLE-04] Style replacement emits a reversible pPrChange

- **GIVEN** an aligned paragraph whose direct style changes from `Heading1` to `Normal`
- **WHEN** comparison runs
- **THEN** the live `w:pPr` SHALL contain `w:pStyle w:val="Normal"`
- **AND** one `w:pPrChange` SHALL contain an original `w:pPr` snapshot with `w:pStyle w:val="Heading1"`
- **AND** the change record SHALL carry `w:id`, `w:author`, and `w:date`
- **AND** accept SHALL retain `Normal` while reject SHALL restore `Heading1`

#### Scenario: [SDX-CMP-PSTYLE-05] Style addition and removal remain reversible

- **GIVEN** aligned paragraph pairs that respectively add and remove a direct style reference
- **WHEN** comparison runs
- **THEN** each output SHALL contain one schema-valid `w:pPrChange`
- **AND** accept and reject SHALL recover the corresponding revised and original direct style states

### Requirement: Ignored paragraph style changes use the revised style consistently

When `ignoreFormatting` is `true`, the comparison engine SHALL suppress
paragraph-style format-change reporting and `w:pPrChange` emission. The
output SHALL retain the revised direct style reference as the untracked
formatting baseline.

#### Scenario: [SDX-CMP-PSTYLE-06] ignoreFormatting suppresses paragraph style markup

- **GIVEN** aligned paragraphs whose only difference is direct `w:pStyle`
- **WHEN** comparison runs with `ignoreFormatting: true`
- **THEN** no paragraph-level format change SHALL be reported
- **AND** no `w:pPrChange` SHALL be emitted for that difference
- **AND** the output SHALL retain the revised direct style

### Requirement: Real-corpus comparison does not invent paragraph style changes

The required SHA-256-pinned real-corpus comparison evidence SHALL verify that
aligned paragraphs with unchanged direct `w:pStyle` references do not enter
the paragraph-style change inventory or acquire a `w:pPrChange` attributable
to paragraph-style detection.

#### Scenario: [SDX-CMP-PSTYLE-07] Unchanged real paragraph styles produce no phantom markup

- **GIVEN** the required SHA-256-verified real DOCX corpus
- **WHEN** each corpus source is compared with itself
- **THEN** the comparison SHALL report zero format changes
- **AND** the output SHALL contain no `w:pPrChange` carrying the comparison author


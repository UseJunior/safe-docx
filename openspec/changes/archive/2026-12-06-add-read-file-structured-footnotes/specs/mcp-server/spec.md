## ADDED Requirements

### Requirement: Single-Call Body and Footnotes Retrieval in read_file

The server SHALL, when `read_file` is called with `include_footnotes=true` and
`format="json"`, return the full-fidelity footnote bodies alongside the body
content in the same call, without requiring a separate `get_footnotes` call and manual stitching.
For `format="json"`, the response SHALL include a document-wide TOP-LEVEL
`footnotes` array when the document has at least one renderable footnote, and
SHALL omit the field when it has none; each entry SHALL contain `id`, `display_number`,
`ref_paragraph_ids` (an ARRAY of the paragraph ids that reference the footnote),
and `paragraphs` (each with `text`, a run-formatting-preserving `tagged_text`,
and `style`). This top-level array SHALL NOT be inlined into `content[]`, so the
1:1 `content[]` index invariant is preserved. For backward compatibility the
server MAY also attach a lightweight per-node `footnotes` array
(`{id, display_number, text}`) to each anchoring paragraph node. For
`format="toon"`, the server SHALL append a trailing plain-text `#FOOTNOTES`
sidecar block, symmetric with the `#COMMENTS` block, when the document has at
least one renderable footnote, leaving the lines above it unchanged; with no
renderable footnote the TOON content SHALL be unchanged. `format="simple"`
content SHALL be unchanged by the parameter. Footnotes with an empty body or
`display_number` 0 SHALL be excluded. When `include_footnotes` is absent or
false, output SHALL be byte-identical to output produced without the parameter.
A footnote part that fails to load SHALL degrade to a `footnote_load_error`
metadata field and SHALL NOT fail the read. The parameter SHALL be a no-op for
Google Docs and ODT sessions.

#### Scenario: JSON top-level footnotes array

- **GIVEN** a document with at least one renderable footnote
- **WHEN** `read_file` is called with `format="json"` and `include_footnotes=true`
- **THEN** the response SHALL contain a top-level `footnotes` array
- **AND** each entry SHALL carry `id`, `display_number`, `ref_paragraph_ids` (array), and `paragraphs`
- **AND** the top-level `footnotes` SHALL NOT appear inside any `content[]` node

#### Scenario: multi-paragraph footnote body reported with node-level fidelity

- **GIVEN** a footnote whose body spans multiple paragraphs with bold/italic runs
- **WHEN** `read_file` is called with `format="json"` and `include_footnotes=true`
- **THEN** the footnote's `paragraphs` SHALL contain one entry per paragraph
- **AND** each entry's `tagged_text` SHALL preserve the run-level formatting tags

#### Scenario: toon FOOTNOTES sidecar

- **GIVEN** a document with at least one renderable footnote
- **WHEN** `read_file` is called with `format="toon"` and `include_footnotes=true`
- **THEN** the output SHALL end with a `#FOOTNOTES` block listing each renderable footnote

#### Scenario: default output is byte-identical

- **WHEN** `read_file` is called without `include_footnotes` and again with `include_footnotes=false`
- **THEN** both outputs SHALL be byte-identical to the output produced before the parameter existed
- **AND** no top-level `footnotes` field SHALL be present

#### Scenario: scale document enumerates every footnote

- **GIVEN** a document with over 100 footnotes
- **WHEN** `read_file` is called with `format="json"` and `include_footnotes=true`
- **THEN** the read SHALL exit cleanly with every renderable footnote represented in the top-level `footnotes` array

## MODIFIED Requirements

### Requirement: Inline footnote bodies in read_file

The `read_file` tool SHALL accept an opt-in `include_footnotes` boolean (default `false`).
When true and `format` is `json`, each returned paragraph node SHALL carry a `footnotes`
array of `{id, display_number, text}` objects for the footnotes anchored to that paragraph.
The payload SHALL be windowed to the returned paragraph slice and SHALL count toward the
existing read token budget. Bootstrap scaffolding (display number 0 or empty body) and
orphaned footnotes (no anchored paragraph) SHALL be excluded from inline output;
`get_footnotes` remains the authoritative whole-document enumeration. The flag SHALL have
no effect on simple content. TOON content SHALL be unchanged except for the trailing
`#FOOTNOTES` sidecar defined by "Single-Call Body and Footnotes Retrieval in read_file".

#### Scenario: include_footnotes attaches anchored footnote bodies to json paragraph nodes
- **GIVEN** a document whose paragraphs carry footnotes
- **WHEN** `read_file` is called with `format` `json` and `include_footnotes` true
- **THEN** each anchoring paragraph node SHALL include a `footnotes` array
- **AND** each entry SHALL carry `id`, `display_number`, and the footnote body `text`
- **AND** paragraphs without footnotes SHALL NOT carry a `footnotes` key

#### Scenario: include_footnotes defaults off and existing json output is unchanged
- **GIVEN** a document whose paragraphs carry footnotes
- **WHEN** `read_file` is called with `format` `json` and no `include_footnotes`
- **THEN** no returned node SHALL carry a `footnotes` key

#### Scenario: a paginated json walk returns each inline footnote exactly once
- **GIVEN** a document with footnotes anchored to different paragraphs
- **WHEN** the document is read as `json` with `include_footnotes` true across multiple
  `offset`/`limit` slices
- **THEN** each footnote SHALL appear only on the slice containing its anchor paragraph
- **AND** a full paginated walk SHALL surface each eligible footnote exactly once

#### Scenario: inline footnote payload counts toward the read token budget
- **GIVEN** a paragraph whose anchored footnote body alone exceeds the default read budget
- **WHEN** `read_file` is called with `format` `json`, `include_footnotes` true, and no
  explicit pagination
- **THEN** the footnote payload SHALL count toward the budget like any other node content
- **AND** the response SHALL truncate the slice and signal pagination exactly as today

#### Scenario: scaffolding and orphaned footnotes are excluded from inline output
- **GIVEN** a footnotes part containing a referenced footnote with an empty body and a
  footnote no paragraph references
- **WHEN** `read_file` is called with `format` `json` and `include_footnotes` true
- **THEN** neither footnote SHALL appear in any node's `footnotes` array
- **AND** `get_footnotes` SHALL still return both

#### Scenario: include_footnotes leaves simple output unchanged and adds only a toon sidecar
- **GIVEN** a document whose paragraphs carry at least one renderable footnote
- **WHEN** `read_file` is called with `include_footnotes` true and `format` `toon` or `simple`
- **THEN** the simple content SHALL be identical to the same read without the flag
- **AND** the toon content SHALL be the same read without the flag followed only by a trailing `#FOOTNOTES` block

#### Scenario: footnote markers stay single-rendered when bodies are inlined
- **GIVEN** a real-document paragraph containing inline footnote references
- **WHEN** `read_file` renders it as `json` with `include_footnotes` true
- **THEN** each `[^N]` marker derived from `footnote_refs` SHALL appear exactly once in
  `text` and exactly once in `clean_text`

#### Scenario: the NVCA fixture round-trips all anchored footnotes inline
- **GIVEN** the NVCA SPA regression fixture with over one hundred anchored footnotes
- **WHEN** the document is fully walked as `json` with `include_footnotes` true
- **THEN** the union of inline `footnotes` entries SHALL equal the eligible set reported by
  `get_footnotes`, each appearing exactly once

# docx-markdoc Specification

## Purpose
Hash-pinned Markdoc authoring and replay for brownfield DOCX documents.
## Requirements
### Requirement: Edits are named by the edit attribute

The system SHALL read the name of an edit from the `edit` attribute on the
`change`, `replace-source`, `delete-source`, `insert-before`, `insert-after`,
`insert-table-rows` and `delete-table-row` tags, and optionally on
`annotation`, and SHALL read change-set membership from `edits`. Rationale
`for` and requirement `satisfied-by` references SHALL resolve against those
names. The `id` attribute of a source-anchored tag SHALL remain the source
paragraph identity and SHALL NOT be used as the edit name. The former
`operation` and `operations` spellings SHALL be rejected with a validation
error that names the replacement attribute.

#### Scenario: [SDX-MDOC-147] New spelling parses without warnings and compiles
- **GIVEN** canonical Markdoc whose edit tags use `edit=` and whose change sets use `edits=`
- **WHEN** the Markdoc is validated and compiled
- **THEN** validation SHALL succeed with no warnings
- **AND** rationale, annotation, requirement and change-set references SHALL resolve to the named edit
- **AND** the verification certificate SHALL carry no Markdoc warnings

#### Scenario: [SDX-MDOC-148] Removed `operation=` spelling fails with a migration message
- **GIVEN** Markdoc that names an edit with `operation=` on any edit tag or annotation, or lists change-set members with `operations=`
- **WHEN** the Markdoc is validated or compiled
- **THEN** validation SHALL fail
- **AND** each removed attribute SHALL produce one `REMOVED_EDIT_ATTRIBUTE` error whose message names the replacement attribute (`edit=` or `edits=`), with its line
- **AND** compilation SHALL refuse the Markdoc
- **AND** validating against the exported Markdoc schema configuration alone SHALL report the same `REMOVED_EDIT_ATTRIBUTE` error, not a generic attribute error
- **AND** renaming the attribute SHALL make the same Markdoc validate without warnings

#### Scenario: [SDX-MDOC-149] Removed spelling beside the new one is rejected
- **GIVEN** one tag that sets both `edit=` and `operation=`, or both `edits=` and `operations=`
- **WHEN** the Markdoc is validated
- **THEN** validation SHALL fail with `REMOVED_EDIT_ATTRIBUTE`

#### Scenario: [SDX-MDOC-150] Import emits only the new spelling
- **GIVEN** a DOCX imported to canonical Markdoc
- **WHEN** the emitted Markdoc is inspected and re-validated
- **THEN** it SHALL contain no `operation=` or `operations=` attribute
- **AND** it SHALL validate without warnings
- **AND** importing the same source again SHALL produce byte-identical Markdoc

### Requirement: Paragraph layout in created documents

The creation grammar SHALL admit a block tag `{% paragraph-layout %}…{% /paragraph-layout %}` whose
paragraphs are body paragraphs with their own direct alignment and indents,
from a closed vocabulary: `align` (`left`, `center`, `right` or `justify`,
written as `w:jc` `left`, `center`, `right` or `both`), `indent-left` and
`indent-hanging` (each `0.25`, `0.5`, `0.75`, `1`, `1.25`, `1.5`, `1.75` or
`2` inches, written as `w:ind` `w:left` and `w:hanging` in twips), plus
`indent-first` as the requirement "First-line indent on created paragraph
layout" defines it and the `keep-with-next` and `keep-lines` flags as the
requirement "Pagination flags on created paragraph layout" defines them. The tag
SHALL need at least one attribute and some text, and an `indent-hanging`
SHALL need an `indent-left` at least as large. Its content SHALL be what
`{% center %}` admits: one line of inline text, or paragraphs of it,
including line breaks. Each content paragraph SHALL become one paragraph in
the `BodyText` style carrying the tag's layout in its own `w:pPr`; no other
body paragraph SHALL carry direct `w:jc` or `w:ind`.

The build SHALL verify the layout twice. The read-back SHALL compare each
body paragraph's direct `w:jc` and `w:ind` with the lowering's projection,
with a negative control. The round trip SHALL compare each `{% paragraph-layout %}`
paragraph's text and the layout its attributes call for, read straight from
the source, with the layout each body paragraph of the DOCX sets in its own
`w:pPr`, position by position over the non-empty body paragraphs, with
negative controls that change, drop and move one expected layout. A missing, misplaced, changed or extra layout SHALL fail the
build with `CREATION_VERIFICATION_FAILED`.

#### Scenario: [SDX-MDOC-PARALAYOUT-01] a paragraph-layout tag gives each of its paragraphs its own alignment and indents
- **GIVEN** a justified agreement with a definitions list in `{% paragraph-layout indent-left="0.5" indent-hanging="0.5" %}`, an address block written with line breaks in `{% paragraph-layout align="left" indent-left=1 %}`, and a notice line in `{% paragraph-layout align="left" %}`
- **WHEN** the source is created
- **THEN** each definition paragraph SHALL carry `w:ind` `w:left="720"` `w:hanging="720"`, the address block `w:jc="left"` and `w:ind` `w:left="1440"`, and the notice line `w:jc="left"`, while the other body paragraphs carry neither
- **AND** the address block SHALL keep its line breaks and every paragraph SHALL stay a body paragraph
- **AND** the read-back layout comparison and the round-trip layout comparison SHALL pass with their negative controls detected
- **AND** each `align` word SHALL be written as its `w:jc` value, and `create --help` SHALL list the tag with its values

#### Scenario: [SDX-MDOC-PARALAYOUT-02] verification fails when a layout is lost, changed or added on the way
- **GIVEN** a lowering whose spec loses a hanging indent, a lowering that changes an alignment in both its spec and its projection, a lowering that adds an alignment to a paragraph the source never laid out, and a lowering that moves an alignment, in both its spec and its projection, to the next paragraph, which holds the same text
- **WHEN** each is created
- **THEN** the first SHALL fail the read-back and the round trip, naming the paragraph and both layouts
- **AND** the second SHALL pass the read-back and fail the round trip
- **AND** the third SHALL fail the round trip with an extra laid-out paragraph and its negative controls not applicable
- **AND** the fourth SHALL pass the read-back and fail the round trip at both paragraphs, while the same source built as written passes with its moved-layout negative control detected

#### Scenario: [SDX-MDOC-PARALAYOUT-03] a malformed paragraph-layout tag fails closed before any output
- **GIVEN** sources with a `{% paragraph-layout %}` without attributes, an `align` or `indent-left` outside its list, an `indent-hanging` larger than its `indent-left` or without one, no text, an unknown attribute, and a list inside the tag
- **WHEN** each is created
- **THEN** creation SHALL fail before writing any output with `INVALID_PARAGRAPH_LAYOUT` for the first six, `UNSUPPORTED_CREATION_ATTRIBUTE` for the unknown attribute, and `UNSUPPORTED_CREATION_SYNTAX` for the list

#### Scenario: [SDX-MDOC-PARALAYOUT-04] created documents do not stretch justified lines that end in a line break
- **GIVEN** a justified paragraph whose lines end in `\` line breaks, and a document built with `"justify": false`
- **WHEN** each is created
- **THEN** `word/settings.xml` SHALL hold `w:doNotExpandShiftReturn` before the `compatibilityMode` setting in `w:compat`, in both documents

#### Scenario: [SDX-MDOC-PARALAYOUT-05] pull carries a wording edit inside a paragraph-layout tag back into the tag
- **GIVEN** a created agreement holding `{% paragraph-layout %}` paragraphs, edited in Word to change the wording of one and, separately, to delete one paragraph of a two-paragraph tag, and one-paragraph tags whose every word is retyped
- **WHEN** each edit is pulled
- **THEN** the changed wording SHALL be written inside the tag, leaving its attributes unchanged, and the pull SHALL be complete
- **AND** the deleted paragraph SHALL be removed from the source while the tag keeps its other paragraph
- **AND** each retyped paragraph SHALL be written in a `{% paragraph-layout %}` tag with the same attributes, and the pull SHALL be complete

### Requirement: Pagination flags on created paragraph layout

`{% paragraph-layout %}` SHALL admit two flags, each written only as `true`:
`keep-with-next`, written as `w:keepNext`, and `keep-lines`, written as
`w:keepLines`, in the paragraph's own `w:pPr` in the order the schema gives
them. A flag SHALL count as the attribute the tag needs, alone or with
`align`, `indent-left` and `indent-hanging`; any other value SHALL fail with
`INVALID_PARAGRAPH_LAYOUT` before any output. A paragraph that `create` also
keeps with the next one (before a legend or a first signer) SHALL carry one
`w:keepNext`.

The read-back SHALL compare each body paragraph's direct `w:keepNext` and
`w:keepLines`, with its `w:jc` and `w:ind`, against the lowering's
projection. The round trip SHALL compare them against the flags the source
writes: a `w:keepLines`, or a `w:keepNext` on a paragraph whose tag asks for
it, SHALL be part of the layout compared; a `w:keepNext` on a paragraph whose source
does not ask for one SHALL be set aside only where the source shows that
`create` sets it by its own rule (the last paragraph before a legend or a
first signer, or a run-in article), and SHALL fail the round trip anywhere
else. `pull` SHALL write a body paragraph's direct `w:keepNext`
and `w:keepLines` as the flags when it writes the paragraph in a
`{% paragraph-layout %}` tag, except a `w:keepNext` on a paragraph just before a legend or a signature block, which `create` sets again by its own rule.

#### Scenario: [SDX-MDOC-PARAKEEP-01] keep flags are written once, in schema order, and verified
- **GIVEN** a notices section whose caption is in `{% paragraph-layout align="left" indent-left="0.5" keep-with-next=true %}`, an address block in `{% paragraph-layout align="left" indent-left="1" keep-lines=true %}`, and a closing line in `{% paragraph-layout keep-with-next=true %}` just before a first signer
- **WHEN** the source is created
- **THEN** the caption SHALL carry `w:keepNext` before `w:jc` and `w:ind`, the address block `w:keepLines`, and the closing line exactly one `w:keepNext`
- **AND** the read-back and round-trip layout comparisons SHALL pass with their negative controls detected, and the source oracle SHALL list `keepNext` and `keepLines` in each layout token

#### Scenario: [SDX-MDOC-PARAKEEP-02] verification fails when an authored keep is lost
- **GIVEN** a lowering whose spec drops the caption's `keepNext`
- **WHEN** it is created
- **THEN** the build SHALL fail with `CREATION_VERIFICATION_FAILED`, the read-back and the round trip naming the caption
- **AND** a lowering that adds `keepNext` to an unrelated paragraph in both its spec and its projection SHALL pass the read-back and fail the round trip at that paragraph

#### Scenario: [SDX-MDOC-PARAKEEP-03] a keep flag with any value but true fails closed
- **GIVEN** sources with `keep-with-next="true"`, `keep-with-next=false` and `keep-lines="yes"`
- **WHEN** each is created
- **THEN** creation SHALL fail before writing any output with `INVALID_PARAGRAPH_LAYOUT`, while `{% paragraph-layout keep-lines=true %}` alone SHALL be accepted

#### Scenario: [SDX-MDOC-PARAKEEP-04] pull writes the keep flags back
- **GIVEN** created documents whose `{% paragraph-layout %}` paragraphs carry keep flags, edited in Word to retype all of one paragraph's words, and to change a word of another
- **WHEN** each edit is pulled and the pulled source is created again
- **THEN** the retyped paragraph SHALL be written in a tag with the same flags, the edited one SHALL keep its tag, each pull SHALL be complete, and the rebuilt document SHALL carry the same `w:keepNext` and `w:keepLines`
- **AND** a retyped plain paragraph just before a signer or a legend SHALL be written without a flag

### Requirement: First-line indent on created paragraph layout

`{% paragraph-layout %}` SHALL admit `indent-first`, taking one of the values
`indent-left` takes (`0.25`, `0.5`, `0.75`, `1`, `1.25`, `1.5`, `1.75` or `2`
inches), written as `w:ind` `w:firstLine` in twips in the paragraph's own
`w:pPr`. It SHALL count as the attribute the tag needs, alone or with `align`,
`indent-left` and the keep flags; with `indent-left` both SHALL be written on
one `w:ind`. A tag with both `indent-first` and `indent-hanging`, or with an
`indent-first` outside its list, SHALL fail with `INVALID_PARAGRAPH_LAYOUT`
before any output, since ECMA-376 § 17.3.1.12 makes `w:firstLine` and
`w:hanging` mutually exclusive.

The read-back and the round trip SHALL compare the first-line indent as part
of each paragraph's layout, the round trip reading it straight from the
source. `pull` SHALL write a body paragraph's direct `w:firstLine` as
`indent-first` when it writes an added or retyped paragraph in a
`{% paragraph-layout %}` tag, and SHALL not write a tag for an added or
retyped paragraph that sets both `w:firstLine` and `w:hanging`. A paragraph
pull matches to its source by its words SHALL keep its source tag; when its
`w:ind` changed, pull SHALL report the formatting change and mark the pull
incomplete, as for any other indent.

#### Scenario: [SDX-MDOC-PARAFIRST-01] indent-first writes a first-line indent and is verified
- **GIVEN** an agreement whose body paragraph is in `{% paragraph-layout indent-first="0.5" %}`, an (a) clause in `{% paragraph-layout indent-first="1" %}`, and an (i) clause in `{% paragraph-layout align="left" indent-left="0.5" indent-first="1" %}`
- **WHEN** the source is created
- **THEN** the body paragraph SHALL carry `w:ind` `w:firstLine="720"` and no `w:hanging`, the (a) clause `w:firstLine="1440"`, and the (i) clause `w:jc="left"` and one `w:ind` with `w:left="720"` and `w:firstLine="1440"`
- **AND** the read-back and round-trip layout comparisons SHALL pass with their negative controls detected, the source oracle listing `ind.firstLine` in each layout token
- **AND** `create --help` SHALL list `indent-first` with its values

#### Scenario: [SDX-MDOC-PARAFIRST-02] verification fails when a first-line indent is lost
- **GIVEN** a lowering whose spec drops the body paragraph's first-line indent
- **WHEN** it is created
- **THEN** the build SHALL fail with `CREATION_VERIFICATION_FAILED`, the read-back and the round trip naming the paragraph

#### Scenario: [SDX-MDOC-PARAFIRST-03] indent-first with indent-hanging, or outside its list, fails closed
- **GIVEN** sources with `indent-first="0.5" indent-hanging="0.5"` (with and without an `indent-left`), `indent-first="0.3"` and `indent-first="3"`
- **WHEN** each is created
- **THEN** creation SHALL fail before writing any output with `INVALID_PARAGRAPH_LAYOUT`

#### Scenario: [SDX-MDOC-PARAFIRST-04] pull writes the first-line indent back
- **GIVEN** created documents whose `{% paragraph-layout %}` paragraphs carry `indent-first`, edited in Word to retype all of one paragraph's words and to change a word of another
- **WHEN** each edit is pulled and the pulled source is created again
- **THEN** the retyped paragraph SHALL be written in a tag with the same `indent-first` (and `indent-left` where it had one), the edited one SHALL keep its tag, each pull SHALL be complete, and the rebuilt document SHALL carry the same `w:firstLine`
- **AND** a retyped paragraph whose `w:ind` sets both `w:firstLine` and `w:hanging` SHALL not be written in a tag, and the pull SHALL report its formatting

### Requirement: Hash-pinned DOCX sources have a complete compact Markdoc projection

The system SHALL import a DOCX into a compact Markdoc document that identifies
an immutable anchored source package by cryptographic hash and represents every
admitted body paragraph exactly once, in source order, with stable paragraph
identity, source-text fingerprint, readable text, and inherited style identity.

#### Scenario: [SDX-MDOC-01] Compact projection covers the pinned source
- **GIVEN** an admitted DOCX whose body paragraphs can be assigned stable Safe DOCX bookmark IDs
- **WHEN** the document is imported to canonical Markdoc
- **THEN** the source package hash and every admitted paragraph ID, fingerprint, text, order, and inherited style identity SHALL be represented
- **AND** unchanged paragraphs SHALL remain readable full-document context

#### Scenario: [SDX-MDOC-02] Import does not mutate the caller's original
- **GIVEN** a DOCX without stable Safe DOCX paragraph bookmarks
- **WHEN** import requires bookmark allocation
- **THEN** the system SHALL create and hash a separate anchored source copy
- **AND** SHALL NOT overwrite or mutate the caller's original DOCX

### Requirement: Changed language is canonical as clean before and after states

The canonical Markdoc SHALL represent each changed source paragraph as explicit
clean `before` and `after` states. Inline `ins` and `del` markup SHALL be a
generated review projection rather than editable canonical input.

#### Scenario: [SDX-MDOC-03] Inline edit resolves three projections
- **GIVEN** a changed paragraph containing one clean before state and one clean after state
- **WHEN** the system resolves the paragraph
- **THEN** the original projection SHALL equal the before state
- **AND** the revised projection SHALL equal the after state
- **AND** the tracked projection SHALL be deterministically derived by Safe DOCX comparison
- **AND** rejecting and accepting that tracked projection SHALL reproduce the two clean states

#### Scenario: [SDX-MDOC-04] Inline revision markup is rejected as canonical input
- **GIVEN** canonical changed language containing inline `ins` or `del` tags instead of clean states
- **WHEN** the Markdoc is validated
- **THEN** validation SHALL fail with a stable diagnostic before any DOCX output is written

### Requirement: Whole-source-unit operations make both legal states explicit

The system SHALL support source-anchored whole-paragraph replacement and
deletion with an explicit clean before state checked against the source and a
clean after state, plus paragraph insertion with an empty before state relative
to a stable source anchor.

#### Scenario: [SDX-MDOC-05] Whole paragraph replacement resolves original from source
- **GIVEN** a `change` operation naming one stable paragraph ID and its expected fingerprint
- **WHEN** the operation compiles
- **THEN** its before body SHALL exactly equal the hash-verified source paragraph
- **AND** its after body SHALL be the revised paragraph text

#### Scenario: [SDX-MDOC-06] Missing or ambiguous source operation fails closed
- **GIVEN** a whole-unit operation whose anchor is absent, duplicated, stale, or has a mismatched fingerprint
- **WHEN** compilation is attempted
- **THEN** compilation SHALL fail transactionally
- **AND** SHALL write neither clean nor tracked output

### Requirement: Rationale remains adjacent and separately projectable

The system SHALL associate drafting rationale with a stable edit operation while
allowing the canonical syntax to place that rationale adjacent to the affected
text. Rationale SHALL NOT enter original or revised operative text projections.

#### Scenario: [SDX-MDOC-07] Adjacent rationale binds to one operation
- **GIVEN** a rationale block adjacent to an edit and carrying or resolving to a stable operation ID
- **WHEN** the Markdoc compiles
- **THEN** the edit IR SHALL associate the rationale with exactly that operation
- **AND** clean and tracked operative text SHALL exclude rationale text

#### Scenario: [SDX-MDOC-08] Orphan or multiply bound rationale is rejected
- **GIVEN** rationale that resolves to no operation or more than one operation
- **WHEN** validation runs
- **THEN** validation SHALL fail with a stable diagnostic

### Requirement: Formatting inheritance is explicit and fail-closed

Each edit operation SHALL declare or deterministically inherit an admitted
formatting policy. The compiler SHALL refuse an operation whose source
formatting cannot be preserved under that policy without ambiguity.

#### Scenario: [SDX-MDOC-09] Simple replacement inherits source formatting
- **GIVEN** a source paragraph with one semantically uniform text style
- **AND** a clean-state paragraph replacement declaring source inheritance
- **WHEN** clean and tracked outputs are produced
- **THEN** the revised text SHALL inherit the admitted source paragraph and run properties

#### Scenario: [SDX-MDOC-157] Localized edits preserve mixed source formatting
- **GIVEN** a source paragraph containing multiple coalesced run-formatting classes
- **AND** every replacement lies wholly within one source formatting class
- **WHEN** clean and tracked outputs are produced
- **THEN** unchanged spans SHALL retain their source run properties
- **AND** inserted replacement text SHALL inherit the formatting class of its deleted source span
- **AND** deleting the whole paragraph SHALL require no run-formatting choice

#### Scenario: [SDX-MDOC-10] Mixed-format boundary requests detail instead of guessing
- **GIVEN** an edit boundary spanning incompatible run properties under the declared policy
- **WHEN** compilation cannot choose one inherited result deterministically
- **THEN** compilation SHALL fail with a diagnostic identifying the anchor and required selective detail
- **AND** SHALL NOT silently flatten or choose formatting

#### Scenario: [SDX-MDOC-158] Explicit source span resolves an ambiguous boundary
- **GIVEN** an insertion or replacement whose implicit formatting source is ambiguous
- **AND** the operation names a unique source substring occupying one coalesced formatting class
- **WHEN** compilation runs
- **THEN** inserted text SHALL inherit that source substring's run properties
- **AND** a missing, repeated, or mixed-format source substring SHALL fail validation

### Requirement: Inspection detail is generated and non-canonical

The system SHALL generate selective or full normalized formatting-detail views
without embedding raw OOXML in canonical Markdoc or treating Word run
fragmentation as authoring semantics.

#### Scenario: [SDX-MDOC-11] Selective detail coalesces equivalent runs
- **GIVEN** a source paragraph containing adjacent Word runs with identical semantic formatting
- **WHEN** selective detail is requested for that paragraph
- **THEN** the inspection view SHALL coalesce those runs for readability
- **AND** SHALL retain hashes linking the normalized view to the source paragraph and run properties

#### Scenario: [SDX-MDOC-12] Detail view cannot silently become a second source
- **GIVEN** a generated inspection view edited independently of canonical Markdoc
- **WHEN** compilation is attempted without explicit reconciliation
- **THEN** the system SHALL reject it as non-canonical

### Requirement: Compilation proves source and redline round trips

Successful compilation SHALL emit clean and native tracked-change DOCX outputs
plus a machine-readable verification certificate. Success requires source and
scaffold identity, exact-once operation application, reject-all equivalence to
source, accept-all equivalence to clean, and preservation of unchanged admitted
content under documented comparison rules.

#### Scenario: [SDX-MDOC-13] Verified replay produces both document states
- **GIVEN** valid canonical Markdoc and its matching pinned source DOCX
- **WHEN** compilation and verification complete
- **THEN** rejecting all revisions in tracked output SHALL equal the pinned source under the declared comparison
- **AND** accepting all revisions SHALL equal clean output
- **AND** every operation SHALL report exactly one application
- **AND** the certificate SHALL report every invariant and admitted/excluded capability

#### Scenario: [SDX-MDOC-14] Verification failure withholds outputs
- **GIVEN** any failed source, scaffold, operation, accept/reject, or preservation invariant
- **WHEN** compilation runs in strict mode
- **THEN** the process SHALL fail non-zero and SHALL NOT publish partial outputs

### Requirement: Edit history exports are minimally contrastive and provenance-aware

The system SHALL export language-neutral edit records from a source/revision or
caller-supplied adjacent Markdoc revisions, including bounded context,
inserted/deleted text, rationale, source identities, and verification status.
It SHALL accept explicit provenance labels but SHALL NOT infer actor, causation,
authorization, privilege, or training eligibility.

#### Scenario: [SDX-MDOC-15] Source-to-revision export yields minimal contrasts
- **GIVEN** verified Markdoc containing clean before/after and whole-unit edits
- **WHEN** edit records are exported
- **THEN** each record SHALL contain the smallest represented inserted/deleted contrast supported by the operation plus bounded surrounding context
- **AND** SHALL retain operation, source, rationale, and verification provenance

#### Scenario: [SDX-MDOC-16] Adjacent revisions preserve supplied correction labels
- **GIVEN** two caller-supplied Markdoc revisions and explicit metadata labeling an AI draft and human correction
- **WHEN** the revisions are exported as edit pairs
- **THEN** the records SHALL retain those supplied labels
- **AND** the system SHALL not invent a label for an omitted or ambiguous actor, instruction, or reason

### Requirement: Delivery certification is distinct from projection verification

The system SHALL distinguish exact DOCX projection verification from draft
completeness and delivery readiness. A successful accept/reject round trip SHALL
NOT imply that every required drafting decision was implemented.

#### Scenario: [SDX-MDOC-17] Rolled-back operation blocks delivery readiness
- **GIVEN** a required drafting decision naming an operation that is absent from the canonical edit plan
- **WHEN** the remaining edit plan compiles to an exact accept/reject projection
- **THEN** projection verification SHALL pass
- **AND** the aggregate `passed` verdict SHALL be false
- **AND** the requirement SHALL be reported as blocked
- **AND** draft completeness and delivery readiness SHALL fail

#### Scenario: [SDX-MDOC-18] Explicit waiver resolves a requirement without inventing authority
- **GIVEN** an unsatisfied requirement and a waiver containing a non-empty caller-supplied authority and reason
- **WHEN** completeness is assessed
- **THEN** the requirement SHALL be reported as waived with the supplied values verbatim
- **AND** the system SHALL NOT infer, synthesize, or silently create waiver authority or rationale

### Requirement: Atomic change sets cannot partially apply

The system SHALL support domain-neutral atomic change sets that enumerate their
member operation IDs. Every named member MUST be present before any member is
applied.

#### Scenario: [SDX-MDOC-19] Missing atomic member fails before mutation
- **GIVEN** an atomic change set whose operation list includes an absent operation
- **WHEN** compilation is attempted
- **THEN** compilation SHALL fail before document mutation
- **AND** no remaining member of that change set SHALL be partially applied

### Requirement: Revised-text assertions contribute to delivery readiness

The system SHALL support general exact-string `present` and `absent` assertions
against the complete revised body-text projection. Assertion results SHALL be
recorded separately from accept/reject projection verification.

#### Scenario: [SDX-MDOC-20] Orphan remnant fails an absence assertion
- **GIVEN** a revised document retaining text declared by an `absent` assertion
- **WHEN** completeness is assessed after clean replay
- **THEN** the assertion SHALL fail
- **AND** delivery readiness SHALL fail even if accept/reject projection verification passes

### Requirement: Explicit run formatting is scoped and additive

The system SHALL permit a canonical replacement operation to declare direct
character formatting for newly generated text using a closed, domain-neutral
property vocabulary. The compiler SHALL clone the admitted inherited source
template first and apply only the explicitly declared overlay afterward.

#### Scenario: [SDX-MDOC-21] Plain source text becomes an explicitly formatted replacement
- **GIVEN** one plain source date and one replacement operation that generates a single blank
- **AND** the operation explicitly declares yellow highlight and single underline
- **WHEN** the operation compiles
- **THEN** only the generated blank SHALL carry direct yellow highlight and single underline
- **AND** undeclared inherited run properties SHALL remain unchanged

#### Scenario: [SDX-MDOC-22] Formatting is never inferred from replacement text
- **GIVEN** a replacement that generates underscores or other fill-in text
- **AND** no explicit run-format declaration
- **WHEN** the operation compiles
- **THEN** the replacement SHALL inherit only its admitted source template
- **AND** the system SHALL NOT infer highlight, underline, or any document-domain formatting

#### Scenario: [SDX-MDOC-23] Explicit formatting scope fails closed when ambiguous
- **GIVEN** one operation-level run-format declaration whose before/after alignment yields multiple generated replacement hunks
- **WHEN** validation or compilation determines the generated scope
- **THEN** compilation SHALL fail before mutation with a stable ambiguity diagnostic
- **AND** unchanged or unrelated text SHALL NOT be restyled

#### Scenario: [SDX-MDOC-24] Explicit formatting supports one zero-width insertion
- **GIVEN** one operation that inserts a single generated text hunk at a deterministic source boundary
- **AND** the operation declares admitted run formatting
- **WHEN** the operation compiles
- **THEN** the generated insertion SHALL receive the declared overlay on the inherited boundary template
- **AND** neighboring source text SHALL retain its existing properties

### Requirement: Formatting inheritance and explicit formatting remain distinct

The system SHALL treat `format-source` solely as selection of an existing source
run template. Explicit run formatting SHALL be represented separately and SHALL
NOT change the source substring used for inherited formatting.

#### Scenario: [SDX-MDOC-25] Plain format source remains plain without an overlay
- **GIVEN** an operation whose `format-source` names one unique unformatted source substring
- **AND** the operation declares no run-format overlay
- **WHEN** replacement text is generated
- **THEN** that replacement SHALL remain unhighlighted and not directly underlined

#### Scenario: [SDX-MDOC-26] Overlay preserves unrelated inherited properties
- **GIVEN** an admitted source template with font, size, color, bold, or italic properties
- **AND** an explicit overlay declaring only highlight and underline
- **WHEN** replacement text is generated
- **THEN** the replacement SHALL retain every undeclared inherited property
- **AND** SHALL add exactly the declared highlight and underline values

### Requirement: Projection certification includes semantic formatting fidelity

The system SHALL verify semantic formatting fidelity between the pinned source
and reject-all projection and between the generated clean output and accept-all
projection. Both checks SHALL contribute to projection verification and delivery
readiness independently of exact text checks.

#### Scenario: [SDX-MDOC-27] Formatting survives both tracked projections
- **GIVEN** a compiled tracked document with explicit or inherited direct run formatting
- **WHEN** projection verification runs
- **THEN** reject-all formatting SHALL be semantically equivalent to the pinned source
- **AND** accept-all formatting SHALL be semantically equivalent to the generated clean output
- **AND** harmless run fragmentation or canonical XML ordering SHALL NOT alone cause failure

#### Scenario: [SDX-MDOC-28] Dropped direct formatting blocks delivery
- **GIVEN** tracked output whose accepted projection drops a declared highlight or underline while preserving exact text
- **WHEN** certification runs
- **THEN** accept-text verification MAY pass
- **BUT** formatting projection verification SHALL fail with a bounded property-specific diagnostic
- **AND** `projectionPassed`, `passed`, and `deliveryReady` SHALL be false

#### Scenario: [SDX-MDOC-29] Certificate does not invent expected formatting
- **GIVEN** plain source text and a canonical operation with no explicit new formatting declaration
- **WHEN** the clean and tracked outputs remain plain
- **THEN** formatting projection verification SHALL pass
- **AND** the system SHALL NOT report missing formatting based on the semantic appearance of the replacement text

### Requirement: Inline run formatting identifies generated spans exactly

The system SHALL permit a clean `after` state to declare direct character
formatting on one or more exact inline spans. The IR SHALL retain revised-text
offsets for each declaration, and replay SHALL apply each overlay only to its
declared generated interval.

#### Scenario: [SDX-MDOC-30] Two generated spans in one paragraph are independently formatted
- **GIVEN** one replacement operation whose alignment produces two generated hunks
- **AND** each intended blank is wrapped by its own inline run-format declaration
- **WHEN** the operation compiles
- **THEN** both declared blanks SHALL carry their declared overlays
- **AND** intervening unchanged text SHALL retain its existing formatting

#### Scenario: [SDX-MDOC-31] Repeated generated text requires no occurrence selector
- **GIVEN** two generated spans with identical visible text in one clean `after` state
- **WHEN** each occurrence is wrapped inline
- **THEN** the parser SHALL retain distinct exact revised-text offsets
- **AND** replay SHALL format each occurrence without text-search ambiguity

#### Scenario: [SDX-MDOC-32] Inline formatting cannot reach unchanged text
- **GIVEN** an inline run-format span that includes any unchanged text or crosses a generated-hunk boundary
- **WHEN** scope validation runs
- **THEN** compilation SHALL fail before mutation with a stable scope diagnostic
- **AND** no output SHALL be emitted

#### Scenario: [SDX-MDOC-33] Inline formatting spans are structurally unambiguous
- **GIVEN** an empty, nested, or overlapping inline run-format declaration
- **WHEN** canonical Markdoc validation runs
- **THEN** validation SHALL fail with a stable diagnostic
- **AND** no operation SHALL enter replay

### Requirement: Canonical Markdoc can declare deterministic compilation identity

The system SHALL accept at most one compilation profile declaring tracked-
revision identity, external rationale-comment identity and policy, and an
optional pinned build date. It SHALL validate the profile before mutation. When
the build date is omitted, it SHALL capture one current UTC instant and use that
same instant for revision and comment metadata.

#### Scenario: [SDX-MDOC-49] CLI-only replay materializes attributed external comments
- **GIVEN** a canonical Markdoc revision with a complete compilation profile and an explicitly external-facing rationale
- **WHEN** it is compiled through the CLI without a JavaScript wrapper
- **THEN** the tracked revision and native rationale comment SHALL use the declared identities and dates
- **AND** repeating the compile with identical inputs SHALL preserve semantic attribution

#### Scenario: [SDX-MDOC-50] Incomplete or duplicate profiles fail before mutation
- **GIVEN** duplicate compilation profiles or enabled comments without complete deterministic comment identity
- **WHEN** compilation begins
- **THEN** validation SHALL fail with a stable actionable diagnostic
- **AND** no DOCX output SHALL be written

### Requirement: Rationale visibility is explicit and fail-closed

Each rationale SHALL declare exactly `internal` or `external-facing` visibility.
Missing, unknown, misspelled, differently cased, or legacy category-only
metadata SHALL fail validation before mutation.

#### Scenario: [SDX-MDOC-51] Only exact visibility authorizes external output
- **GIVEN** rationales with internal or external-facing visibility
- **WHEN** external rationale comments are enabled
- **THEN** only exact `visibility="external-facing"` rationales SHALL become native comments
- **AND** internal rationales SHALL remain private metadata without producing a warning

#### Scenario: [SDX-MDOC-57] Missing or legacy visibility fails cleanly
- **GIVEN** a rationale with absent, unknown, misspelled, differently cased, or legacy category-only metadata
- **WHEN** validation runs
- **THEN** validation SHALL fail before document mutation with an actionable visibility diagnostic

### Requirement: Compilation override provenance is auditable

The system SHALL let a complete CLI rendering override supersede Markdoc's
external-comment rendering policy and SHALL record the resolved configuration
source in the verification certificate.

#### Scenario: [SDX-MDOC-52] CLI suppression override is visible and wins
- **GIVEN** a Markdoc profile that includes external comments and a CLI override that suppresses them
- **WHEN** compilation succeeds
- **THEN** no external rationale comment SHALL be rendered
- **AND** the CLI SHALL warn that external rationales were present but suppressed
- **AND** the certificate SHALL identify the rendering policy as a CLI override

### Requirement: External comments are conspicuous and default to included

When external-facing rationales are present, the CLI SHALL include them by
default unless an explicit Markdoc omit policy or complete CLI suppression
override applies. Included output SHALL be conspicuous in both the filename and
CLI response.

#### Scenario: [SDX-MDOC-58] Present external rationales render by default
- **GIVEN** valid external-facing rationales and complete comment identity
- **WHEN** CLI compilation runs without a rendering override
- **THEN** those rationales SHALL become native comments
- **AND** the tracked filename SHALL contain `EXTERNAL COMMENTS INCLUDED`
- **AND** CLI output SHALL state that external comments were included

#### Scenario: [SDX-MDOC-59] Suppressed external rationales warn
- **GIVEN** one or more external-facing rationales and an effective omit policy
- **WHEN** CLI compilation succeeds
- **THEN** CLI output SHALL warn that external rationales were present but not included
- **AND** it SHALL NOT suggest including or externalizing any internal rationale

### Requirement: Internal rationale export requires an alarming runtime capability

The system SHALL exclude internal rationale from DOCX comments unless the caller
supplies the exact `--dangerously-include-internal-comments` CLI flag and a
distinct explicit internal output path. Canonical Markdoc SHALL NOT be able to
grant this capability.

#### Scenario: [SDX-MDOC-53] Markdoc cannot silently enable internal comments
- **GIVEN** valid Markdoc containing internal rationales and any document-level metadata
- **WHEN** compilation runs without the dangerous CLI flag
- **THEN** no internal rationale SHALL appear in any DOCX comment

#### Scenario: [SDX-MDOC-54] Internal artifact is conspicuously named and certified
- **GIVEN** the dangerous flag and a distinct explicit internal output path
- **WHEN** an internal-review redline is generated
- **THEN** its filename SHALL end in `INTERNAL COMMENTS INCLUDED.docx`
- **AND** any necessary truncation SHALL preserve the complete warning suffix and extension
- **AND** CLI and certificate output SHALL disclose internal-comment inclusion

#### Scenario: [SDX-MDOC-55] Internal output cannot collide with another artifact
- **GIVEN** an internal output path equal to the source, clean, or external tracked path, or an existing file without overwrite authorization
- **WHEN** compilation begins
- **THEN** it SHALL fail before writing or overwriting any artifact

### Requirement: Compile performs validation before replay

The compile command SHALL invoke the same syntactic and semantic Markdoc
validation used by the standalone validate command before document mutation.
Standalone validation SHALL remain available as a no-output fast-feedback path.

#### Scenario: [SDX-MDOC-56] Invalid Markdoc fails identically through validate and compile
- **GIVEN** canonical Markdoc with a validation defect
- **WHEN** validate and compile are invoked independently
- **THEN** both SHALL report the same stable validation code and location
- **AND** compile SHALL write no document output

### Requirement: One operation can carry separate private and public explanations

The system SHALL permit one internal rationale and one external-facing rationale
for the same operation. It SHALL enforce uniqueness independently for each
visibility and SHALL preserve the existing rendering authorization boundary.

#### Scenario: [SDX-MDOC-60] External-only compilation keeps paired internal rationale private
- **GIVEN** one operation with one internal and one external-facing rationale
- **WHEN** compilation includes external comments without the dangerous internal-comment capability
- **THEN** the external-facing rationale SHALL become a native comment
- **AND** the internal rationale text SHALL be absent from every output DOCX part

#### Scenario: [SDX-MDOC-61] Duplicate rationale visibility fails before mutation
- **GIVEN** one operation with more than one rationale in the same visibility class
- **WHEN** validation runs
- **THEN** validation SHALL fail before document mutation with a stable duplicate-visibility diagnostic

#### Scenario: [SDX-MDOC-62] Dangerous export renders both paired explanations
- **GIVEN** one operation with one internal and one external-facing rationale
- **WHEN** compilation explicitly enables both external and dangerous internal comments
- **THEN** both rationales SHALL become distinct native comments attributed to that operation

#### Scenario: [SDX-MDOC-63] Structured export preserves paired explanations
- **GIVEN** one operation with one internal and one external-facing rationale
- **WHEN** structured edit pairs are exported
- **THEN** both rationale records and their visibility values SHALL be preserved without overwrite

### Requirement: Annotation run style fidelity

The annotation importer SHALL admit named character styles whose complete
`basedOn` chain resolves exclusively to character styles in the source styles part, retain the original style
identifier and direct half-point font size in the canonical annotation body,
and re-emit those values when projecting the body as either a comment or a
footnote. Missing or cyclic style chains SHALL fail closed.

#### Scenario: [SDX-MDOC-101] inherited named style survives annotation projection

- **GIVEN** an annotation body run with a named character style inherited through `basedOn` and a direct `w:sz`
- **WHEN** the annotation is imported and projected as a comment or footnote
- **THEN** the canonical run SHALL retain the style identifier and half-point size
- **AND** each output SHALL contain the corresponding `w:rStyle` and `w:sz`

#### Scenario: [SDX-MDOC-102] invalid named style chains fail closed

- **GIVEN** an annotation body run whose style is missing, has a non-character member, or whose `basedOn` chain is cyclic
- **WHEN** the annotation is imported
- **THEN** import SHALL fail with `ANNOTATION_IMPORT_UNSUPPORTED`
- **AND** the error SHALL identify whether the chain is missing or cyclic

#### Scenario: [SDX-MDOC-103] real styled footnotes reach the next unsupported boundary

- **GIVEN** a real Word document containing FootnoteTextChar, FootnoteReference, and Hyperlink run styles
- **WHEN** its annotations are imported
- **THEN** named run styles and direct font sizes SHALL NOT cause rejection
- **AND** admitted external hyperlink containers SHALL NOT cause rejection
- **AND** a later unsupported bookmark marker SHALL still fail closed explicitly

### Requirement: External annotation hyperlink fidelity

The annotation importer SHALL resolve each relationship-backed external
`w:hyperlink` against the owning comment or footnote relationship part and
retain its destination explicitly on every canonical run inside the wrapper.
Canonical Markdoc SHALL serialize and parse that destination without inferring
link identity from formatting. Comment and footnote projection SHALL emit a
valid hyperlink wrapper plus a collision-free external hyperlink relationship
in the destination part while retaining visible text and all admitted run
formatting.

Internal anchor hyperlinks, bookmark markers, unsupported wrapper contents,
and missing, dangling, mistyped, non-external, or malformed relationships SHALL
fail closed with stable actionable diagnostics.

#### Scenario: [SDX-MDOC-104] comment and footnote links survive every projection

- **GIVEN** a comment or footnote body containing a relationship-backed external hyperlink with mixed run formatting
- **WHEN** the annotation is imported, serialized to Markdoc, parsed, and projected as either a comment or a footnote
- **THEN** the canonical runs and output package SHALL retain the exact destination, visible text, named character style, and direct half-point size
- **AND** the output hyperlink relationship SHALL belong to the destination annotation part with `TargetMode="External"`

#### Scenario: [SDX-MDOC-105] relationship allocation is deterministic and collision-free

- **GIVEN** multiple annotation hyperlinks with repeated destinations and destination relationship parts containing pre-existing IDs of any relationship type
- **WHEN** annotations are projected
- **THEN** repeated destinations SHALL resolve deterministically without duplicating semantic link targets
- **AND** each new relationship ID SHALL be unique within its destination relationship part
- **AND** source relationship IDs SHALL NOT be assumed reusable

#### Scenario: [SDX-MDOC-106] invalid external hyperlink structures fail closed

- **GIVEN** an annotation hyperlink with a missing or dangling ID, wrong relationship type, missing or non-external target mode, empty target, or unsupported wrapper child
- **WHEN** annotations are imported
- **THEN** import SHALL fail with `ANNOTATION_IMPORT_UNSUPPORTED`
- **AND** the diagnostic SHALL identify the annotation and stable reason plus relevant relationship details

#### Scenario: [SDX-MDOC-107] internal navigation stays unsupported

- **GIVEN** an annotation body containing `w:hyperlink w:anchor`, `w:bookmarkStart`, or `w:bookmarkEnd`
- **WHEN** annotations are imported
- **THEN** import SHALL fail explicitly at that internal navigation structure
- **AND** no navigation markup SHALL be silently discarded

### Requirement: Annotation-only projection preserves existing revisions

The compiler SHALL admit annotation-only compilation from a source containing
supported existing tracked revisions. It SHALL preserve each existing revision's
serialized XML, type, ID, author, date, content, accept/reject semantics,
relative order within its story, and WordprocessingML story placement while
applying canonical annotation body edits and presentation choices.

Supported existing revisions are the containers and range markers that
accept/reject resolves — `w:ins`, `w:del`, the move family, and the six
property-change kinds — plus `w:tblGridChange`, in the document, header,
footer, footnote, endnote, and comment stories. A source containing any
supported existing revision SHALL reject operative text edits before mutation.
An existing comment whose canonical presentation and anchor are unchanged
SHALL update its body in place without moving range markers or reference runs,
including when those anchors lie inside, span, or are adjacent to a revision
container. Annotation projection SHALL otherwise fail closed with structured
revision diagnostics whenever it cannot preserve existing revision XML.

#### Scenario: [SDX-MDOC-92] Existing insertion survives ranged-comment editing
- **GIVEN** a source containing an existing insertion and an admitted ranged comment
- **WHEN** the canonical comment body is edited and projected
- **THEN** the edited comment SHALL reopen with its range intact
- **AND** the existing insertion SHALL retain exact XML and accept/reject semantics

#### Scenario: [SDX-MDOC-93] Existing deletion survives point-comment editing
- **GIVEN** a source containing an existing deletion and an admitted point comment after the deletion
- **WHEN** the canonical comment body is edited and projected
- **THEN** the edited point comment SHALL reopen at the same visible coordinate
- **AND** the existing deletion SHALL retain exact XML and accept/reject semantics

#### Scenario: [SDX-MDOC-94] Existing revisions survive footnote presentation changes
- **GIVEN** a source containing an existing revision and an admitted point footnote
- **WHEN** the footnote body is edited and projected as a footnote or point comment
- **THEN** each annotation projection SHALL contain the edited body at the canonical point
- **AND** the existing revision SHALL retain exact XML and accept/reject semantics

#### Scenario: [SDX-MDOC-95] Operative edits with existing revisions fail closed
- **GIVEN** a source containing existing revisions and a canonical compile request containing operative text edits
- **WHEN** compilation is attempted
- **THEN** compilation SHALL fail before document mutation with revision and operation diagnostics
- **AND** SHALL publish no partial output

#### Scenario: [SDX-MDOC-96] Reply topology survives beside existing revisions
- **GIVEN** a source containing an existing revision and an admitted comment thread
- **WHEN** a reply body is edited and the thread is projected as comments
- **THEN** the edited reply SHALL reopen under its original root comment
- **AND** the existing revision SHALL retain exact XML and accept/reject semantics

#### Scenario: [SDX-MDOC-97] Comment anchors inside revision containers remain in place
- **GIVEN** a source containing existing insertion or deletion containers and an admitted comment inside, spanning, or adjacent to them
- **WHEN** the canonical comment body is edited and projected
- **THEN** the compiler SHALL update only the comment body in `word/comments.xml`
- **AND** SHALL preserve comment identity, metadata, threading, anchors, existing revision XML, and accept/reject semantics

#### Scenario: [SDX-MDOC-98] Property-change revisions gate operative edits
- **GIVEN** a source whose only existing revision is a paragraph property change
- **WHEN** a canonical compile request containing an operative text edit is attempted
- **THEN** compilation SHALL fail before document mutation with revision and operation diagnostics

### Requirement: Existing table-cell text is editable without structural drift

Canonical brownfield Markdoc SHALL admit anchored text replacement, paragraph
insertion, and paragraph deletion inside an existing table cell while
preserving the surrounding table topology. An inserted paragraph's formatting
source MUST belong to the same physical cell, and the complete operation set
MUST leave a direct paragraph as the final block in that cell. The compiler SHALL keep
vertical-merge continuation cells fail-closed because they have no independently
visible content, and SHALL continue to reject operations that
insert or remove rows, columns, cells, grid spans, or merge topology unless
those operations use a separately admitted structural-table contract.

#### Scenario: [SDX-MDOC-108] Table-cell text replacement preserves topology
- **GIVEN** a hash-pinned source containing an anchored paragraph in a table cell
- **WHEN** canonical Markdoc replaces text and inserts or safely deletes a paragraph in that cell
- **THEN** clean output and accept-all tracked output SHALL contain the revised text
- **AND** reject-all tracked output SHALL contain the source text
- **AND** row, cell, grid, merge, and unrelated-cell content SHALL remain unchanged

#### Scenario: [SDX-MDOC-109] Required cell paragraph remains fail-closed
- **GIVEN** canonical Markdoc requests deletion that would leave a cell without a trailing direct paragraph, uses a formatting source from another cell, or targets a vertical-merge continuation cell
- **WHEN** compilation is attempted
- **THEN** compilation SHALL fail before document mutation
- **AND** the diagnostic SHALL identify unsupported table structure

### Requirement: Tag-free Markdoc can generate a body in a declared house style

The system SHALL compile a tag-free canonical Markdoc body against a declared
DOCX template and explicit existing paragraph-style mapping. Canonical body
text SHALL be the only source of emitted body text, and unsupported Markdown or
unresolvable style IDs SHALL fail before any output is written.

#### Scenario: [SDX-MDOC-GREEN-01] headings and paragraphs use declared template styles
- **GIVEN** a valid one-section template and tag-free Markdoc containing ATX headings and plain paragraphs
- **WHEN** greenfield compilation runs with a style profile whose used style IDs exist in the template
- **THEN** the clean DOCX body SHALL contain exactly the canonical heading and paragraph blocks in authored order
- **AND** each block SHALL use its resolved declared template paragraph style

#### Scenario: [SDX-MDOC-GREEN-02] unsupported syntax or style mapping fails transactionally
- **GIVEN** canonical input containing an unsupported parsed Markdown construct or a used heading/body style absent from the template
- **WHEN** greenfield compilation begins
- **THEN** it SHALL fail with a stable actionable diagnostic before writing any output
- **AND** literal legal-form text such as `Name: _____`, `A & B`, and `#not-a-heading` SHALL remain admissible while parsed `*emphasis*` and a standalone `_____` thematic break SHALL be rejected

### Requirement: Greenfield compilation preserves the admitted template package graph

The system SHALL preserve the admitted template's final section properties,
styles, numbering, theme, selected header/footer bindings, and all package
parts outside `word/document.xml`. It SHALL reject template body topology whose
preservation would require substantive noncanonical body content.

#### Scenario: [SDX-MDOC-GREEN-03] house-style and running-story scaffolding survive body replacement
- **GIVEN** an admitted template with styles, numbering, page setup, and relationship-selected headers or footers
- **WHEN** a greenfield body is compiled
- **THEN** the final section properties and selected story bindings SHALL be semantically unchanged
- **AND** every package part outside `word/document.xml` SHALL retain identical uncompressed bytes

#### Scenario: [SDX-MDOC-GREEN-04] ambiguous template topology is refused
- **GIVEN** a template with multiple sections, non-final section properties, existing revisions, or an invalid selected-story relationship graph
- **WHEN** greenfield compilation begins
- **THEN** it SHALL fail before output instead of flattening or guessing how to preserve that topology

### Requirement: Greenfield certificates bind inputs, output, and preservation evidence

The system SHALL emit a versioned verification certificate binding the exact
canonical Markdoc, template DOCX, optional style profile, and output DOCX bytes.
The certificate SHALL include body/style projection evidence, changed-part
inventory, section and selected-story preservation evidence, and confirmation
that the clean output contains no tracked revisions.

#### Scenario: [SDX-MDOC-GREEN-05] successful build is reproducible and independently auditable
- **GIVEN** identical template, canonical Markdoc, and style-profile bytes
- **WHEN** greenfield compilation runs twice
- **THEN** the DOCX outputs and certificate content SHALL be byte-identical
- **AND** the certificate SHALL identify `word/document.xml` as the only changed package part
- **AND** all input and output hashes and projection checks SHALL pass
- **AND** no selected revision story SHALL contain an element from the tracked-change element set

#### Scenario: [SDX-MDOC-GREEN-06] greenfield output never invents a reject-state redline
- **GIVEN** a presentation template whose placeholder body is not substantive source text
- **WHEN** greenfield compilation succeeds
- **THEN** it SHALL emit a clean DOCX and verification certificate
- **AND** it SHALL NOT emit or certify a tracked redline against the template body

### Requirement: Retained common text supports explicit format-only changes

The system SHALL permit canonical Markdoc to declare a closed, domain-neutral
direct-format mutation over an exact non-empty span of text retained by the
source/revised alignment. The declaration SHALL preserve visible text and every
undeclared property.

#### Scenario: [SDX-MDOC-130] Retained highlight is removed declaratively
- **GIVEN** source text whose completed value carries direct yellow highlight
- **AND** the same visible value is common in the authored revised state
- **WHEN** that exact revised occurrence declares `highlight="none"`
- **THEN** the clean occurrence SHALL have no direct highlight
- **AND** its text and every undeclared direct property SHALL remain unchanged

#### Scenario: [SDX-MDOC-131] Repeated retained text is selected by authored position
- **GIVEN** one paragraph containing repeated identical visible values
- **AND** only one revised occurrence is wrapped by a retained-format declaration
- **WHEN** the document compiles
- **THEN** only the wrapped aligned occurrence SHALL change formatting
- **AND** no substring occurrence heuristic SHALL select a different value

#### Scenario: [SDX-MDOC-132] Retained formatting uses a closed set-or-remove vocabulary
- **GIVEN** a retained span declaring admitted highlight or underline set/remove values
- **WHEN** canonical validation runs
- **THEN** omission SHALL mean preserve the source property
- **AND** unknown properties or values SHALL fail before mutation

### Requirement: Retained formatting scope is alignment-proven and transactional

The system SHALL map each retained-format interval wholly to one common
source/revised alignment interval and one coalesced source formatting class.
Invalid scope SHALL fail before package mutation or output emission.

#### Scenario: [SDX-MDOC-133] Generated text cannot use retained formatting
- **GIVEN** a retained-format declaration that overlaps any generated or deleted text
- **WHEN** scope validation runs
- **THEN** compilation SHALL fail with a stable non-common-scope diagnostic
- **AND** the author SHALL use generated-text `run-format` for a generated span

#### Scenario: [SDX-MDOC-134] Mixed-format retained scope fails closed
- **GIVEN** one retained-format declaration whose mapped source interval spans multiple coalesced direct-format classes
- **WHEN** scope validation runs
- **THEN** compilation SHALL fail with a stable mixed-format diagnostic
- **AND** no source class SHALL be chosen heuristically

#### Scenario: [SDX-MDOC-135] Retained declarations are structurally unambiguous
- **GIVEN** an empty, nested, overlapping, unsupported, or deterministic no-op retained-format declaration
- **WHEN** canonical or compiler validation runs
- **THEN** validation SHALL fail with a stable diagnostic
- **AND** no output artifact SHALL be emitted

### Requirement: Format-only compilation emits native property revisions

The system SHALL express a retained-span direct-format change in tracked output
through native `w:rPrChange` markup that snapshots the prior direct run
properties. It SHALL NOT represent a property-only span as text deletion and
insertion.

#### Scenario: [SDX-MDOC-136] Property-only edit has exact clean and tracked states
- **GIVEN** one admitted retained span that removes direct yellow highlight
- **WHEN** clean and tracked artifacts compile
- **THEN** clean SHALL contain the unchanged text without highlight or revision markup
- **AND** tracked SHALL contain current unhighlighted properties plus `w:rPrChange` with the prior highlighted `w:rPr`
- **AND** every character of the declared interval SHALL appear in tracked output outside any `w:ins`, `w:del`, `w:moveFrom`, or `w:moveTo` element
- **AND** the declared interval's text in reject-all and accept-all SHALL equal the source and clean text at the mapped offsets

#### Scenario: [SDX-MDOC-137] Accept and reject restore both text and formatting
- **GIVEN** tracked output containing an admitted retained-format change
- **WHEN** accept-all and reject-all projections are independently evaluated
- **THEN** accept-all SHALL be textually and semantically formatting-equivalent to clean
- **AND** reject-all SHALL be textually and semantically formatting-equivalent to the hash-pinned source

#### Scenario: [SDX-MDOC-138] Format-only text revision overlap blocks delivery
- **GIVEN** tracked output that reproduces the right accept/reject text but emits `w:ins`, `w:del`, `w:moveFrom`, or `w:moveTo` covering any character of a declared property-only interval
- **WHEN** certification runs
- **THEN** the certificate SHALL report the format-only text-revision violation
- **AND** projection success and delivery readiness SHALL be false

### Requirement: Markdoc uses readable revision grouping without a public selector

Every Markdoc compilation SHALL apply bounded readable-whitespace grouping
after token-minimal validation. Canonical Markdoc, the TypeScript compile API,
and the CLI SHALL NOT expose a revision-grouping selector. Former Markdoc
declarations, CLI flags, and JavaScript runtime options SHALL fail before
comparison or document mutation. The compilation certificate SHALL retain
literal `policy: 'readable-whitespace'` and `source: 'default'` fields, where
`default` means fixed rather than caller-selectable, with actual
`coalescedSpaceTokens` and `groupedChains` totals.

#### Scenario: [SDX-MDOC-139] Default compilation uses readable grouping
- **GIVEN** valid brownfield Markdoc
- **WHEN** compilation succeeds
- **THEN** the compiler SHALL use bounded readable-whitespace grouping
- **AND** the compilation certificate SHALL identify the fixed default behavior

#### Scenario: [SDX-MDOC-140] Legacy Markdoc selector is rejected
- **GIVEN** Markdoc declaring `revision-grouping="readable-whitespace"` or `revision-grouping="token-minimal"`
- **WHEN** compilation is requested
- **THEN** validation SHALL reject the declaration before document mutation

#### Scenario: [SDX-MDOC-141] Legacy runtime selectors are unavailable
- **GIVEN** a CLI invocation with `--revision-grouping`
- **WHEN** its arguments are parsed
- **THEN** the CLI SHALL reject the flag before document mutation
- **AND** the TypeScript compile-options type SHALL not include `revisionGrouping`
- **AND** a JavaScript API call with an own `revisionGrouping` option, even when its value is `undefined`, SHALL fail with `REVISION_GROUPING_REMOVED` before comparison or document mutation

### Requirement: Readable grouping may coalesce only eligible plain-space bridges

The system SHALL group a chain of at least two
replacement hunks whose source ranges and replacement text are both nonempty
when every intervening source and revised slice is the same nonempty U+0020-only
whitespace. Each bridge SHALL appear on both revision sides. Eligibility SHALL
be decided only after the token-minimal hunk set has passed the same run-format,
inline-format, and retained-format validation required by the token-minimal hunk set, so
grouping SHALL NOT change whether an operation validates. A merged chain SHALL
resolve to the same single run-property signature as every constituent hunk, or
the same explicit `format-source`; otherwise it SHALL remain ungrouped without
introducing a new error.

The merged hunk SHALL use the chain's outer source and revised bounds and the
exact revised slice between those bounds. A bridge intersecting a resolved
retained-format interval SHALL terminate the chain.

The transform SHALL preserve exact accept-all/reject-all text and semantic
formatting projections and consistent operation-attribution evidence. It SHALL
NOT bridge any common lexical token (including repeated tokens a different
alignment could have replaced), punctuation, tabs, line breaks, pure insertions
or deletions, retained-format intervals, protected structure, incompatible
formatting, existing revisions, operation boundaries, or paragraph/story boundaries.

#### Scenario: [SDX-MDOC-142] Multi-word replacement becomes one readable pair
- **GIVEN** a replacement chain whose fragments are separated only by eligible ordinary spaces and resolve to one compatible source format
- **WHEN** it compiles normally
- **THEN** the chain's deleted content and inserted content SHALL each be contiguous, with no ordinary text between the last deletion wrapper and first insertion wrapper
- **AND** accepting and rejecting revisions SHALL reproduce the exact revised and source text and semantic formatting respectively
- **AND** operation-attribution evidence SHALL remain consistent
- **AND** the compilation certificate SHALL disclose the grouped chain and coalesced-space count

#### Scenario: [SDX-MDOC-143] Internal minimal validation precedes grouping
- **GIVEN** a replacement chain that fails token-minimal run-format, inline-format, or retained-format validation
- **WHEN** compilation is requested
- **THEN** readable grouping SHALL NOT make the operation valid
- **AND** no document mutation SHALL occur

#### Scenario: [SDX-MDOC-144] Ineligible boundaries stop grouping without changing validity
- **GIVEN** fragments separated by punctuation, a common lexical token including a repeated-token ambiguity, a tab or line break, a pure insertion or deletion, a retained-format interval, protected structure, incompatible formatting, an existing revision, or an operation or paragraph boundary
- **WHEN** compilation is requested
- **THEN** the compiler SHALL NOT coalesce across that boundary
- **AND** an otherwise valid operation SHALL remain valid and use its ungrouped hunks
- **AND** common lexical, punctuation, anchored whitespace, and structural tokens SHALL retain their existing zero-loss obligations

#### Scenario: [SDX-MDOC-145] A lone replacement does not consume neighboring spaces
- **GIVEN** one replacement hunk with ordinary spaces beside it
- **WHEN** compilation is requested
- **THEN** the compiler SHALL retain the spaces as ordinary text
- **AND** SHALL NOT enlarge the revision solely to consume whitespace

#### Scenario: [SDX-MDOC-146] Preserved revisions are not attributed to this build
- **GIVEN** a source whose permitted pre-existing revisions include grouped whitespace
- **WHEN** a Markdoc build preserves those revisions without authoring a new replacement
- **THEN** the compilation certificate SHALL report zero grouped chains and zero coalesced spaces introduced by this build

### Requirement: CLI reports validation issues by code and line

When a `docx-markdoc` command fails with a `DocxMarkdocError`, the CLI SHALL
write one `ERROR <code>: <message>` line to stderr per validation issue the
error carries, appending ` (line N)` when the issue has a line, or a single
`ERROR <code>: <message>` line when the error carries no issues. The CLI SHALL
print the error's stack only when the `DEBUG` environment variable is set, SHALL
keep printing the stack of any other exception, and SHALL exit with code 1.

#### Scenario: [SDX-MDOC-151] A missing edit name is reported with its line
- **GIVEN** a Markdoc document whose `change` tag has an empty `edit=` name
- **WHEN** `docx-markdoc validate` runs on it without `DEBUG`
- **THEN** stderr SHALL contain a line `ERROR MISSING_EDIT_NAME: <message> (line N)` naming the tag's line
- **AND** stderr SHALL contain no stack trace
- **AND** the process SHALL exit with code 1

#### Scenario: [SDX-MDOC-152] Several issues print one line each
- **GIVEN** a Markdoc document that fails validation with more than one issue
- **WHEN** `docx-markdoc validate` runs on it
- **THEN** stderr SHALL contain exactly one `ERROR <code>: <message> (line N)` line per issue, in validation order
- **AND** a `DocxMarkdocError` carrying no issues SHALL print a single `ERROR <code>: <message>` line
- **AND** an issue entry without a string `code` or `message` (such as a story topology audit issue) SHALL fall back to the error's own code and message rather than print `undefined`

#### Scenario: [SDX-MDOC-153] DEBUG appends the stack
- **GIVEN** the same invalid Markdoc document
- **WHEN** `docx-markdoc validate` runs on it with `DEBUG` set
- **THEN** stderr SHALL print the `ERROR` lines followed by the error's stack
- **AND** an exception that is not a `DocxMarkdocError` SHALL print its stack whether or not `DEBUG` is set

### Requirement: Import output depends only on the input bytes

`importDocxToMarkdoc` SHALL write every entry of the anchored package with a
fixed date rather than the time of import, so that the anchored source, its
`source sha256` and the emitted Markdoc are byte-identical for byte-identical
input regardless of when the import runs. The `source sha256` SHALL remain the
SHA-256 of the anchored package bytes that `compileMarkdoc` receives.

#### Scenario: [SDX-MDOC-154] Imports across a ZIP timestamp tick are byte-identical and still compile
- **GIVEN** a DOCX whose body and a selected header both receive anchors on import
- **WHEN** it is imported twice with the system clock advanced by more than two seconds between the imports
- **THEN** the two anchored sources SHALL be byte-identical
- **AND** the two Markdoc outputs SHALL be byte-identical, including `source sha256`
- **AND** every entry of the anchored package SHALL carry the fixed date
- **AND** the Markdoc of the first import SHALL compile against the anchored source of the second without `SOURCE_HASH_DRIFT`

### Requirement: Re-emitted source comments keep their date state

A source comment or reply that `compileMarkdoc` re-emits (because its author, initials, anchor or thread parent changed) SHALL carry the source comment's `w:date` when the source had one and SHALL carry no `w:date` when the source had none.
A newly authored comment with no `date` attribute SHALL still be stamped with
the compile time.

#### Scenario: [SDX-MDOC-159] An undated source thread is re-emitted without a date
- **GIVEN** a source document whose comment thread carries no `w:date`
- **WHEN** the root's `author` changes and the Markdoc is compiled
- **THEN** no `w:comment` in the output SHALL carry a `w:date`
- **AND** the re-emitted root and its replies SHALL keep their text, initials and thread linkage
- **AND** a dated source thread through the same change SHALL keep each comment's source date
- **AND** a newly authored comment with no `date` attribute SHALL carry a `w:date`

### Requirement: Resolved Markdoc operations receive structural validation

The system SHALL validate resolved Markdoc operations against the pinned source document's ordered hierarchy before mutating a document or writing output. Diagnostics SHALL have stable codes, severity, operation and anchor identity, structural evidence, and a corrective anchor when one is deterministic.

#### Scenario: Parent-child slicing fails before mutation

- **GIVEN** a section-level insertion anchored between a parent paragraph and its existing descendants
- **WHEN** the inserted level would separate those descendants from their parent
- **THEN** validation SHALL emit a parent-child-slicing diagnostic
- **AND** SHALL identify the last descendant before the ancestor boundary as the suggested anchor
- **AND** strict compilation SHALL write no output

#### Scenario: Nested peer insertion is not misdiagnosed

- **GIVEN** an insertion whose intended level is at or below the first following child's level
- **WHEN** structural validation runs
- **THEN** the parent-child-slicing validator SHALL pass

#### Scenario: Validation output is actionable and stable

- **GIVEN** a structurally unsafe resolved operation
- **WHEN** `docx-markdoc validate` or compilation preflight reports it
- **THEN** both surfaces SHALL use the same stable diagnostic code and evidence fields

#### Scenario: Bonded run-in subsection requires two paragraphs

- **GIVEN** the source repeatedly pairs a run-in heading (a deterministic heading whose paragraph mark is a Word style separator) with a distinct body-follower style
- **WHEN** an insertion supplies only the heading half or orders the insertions so a heading is not immediately followed by its body
- **THEN** strict validation SHALL fail before mutation
- **AND** SHALL identify both structural peer styles without relying on title-case text

### Requirement: Generic Markdoc to DocumentSpec engine

`docx-markdoc` SHALL provide a generic engine that lowers a Markdoc AST to
docx-core `DocumentSpec` blocks through caller-supplied seams (a theme, block
and inline tag plugins, a field resolver and a block transform hook), SHALL
keep its lenient rendering contract for existing adapters, and SHALL fail
loudly on any node or tag no seam handles.

#### Scenario: [SDX-MDOC-156] the engine keeps its lenient adapter contract
- **GIVEN** Markdoc with a link, a code span, soft and hard breaks, an empty paragraph, filled and unfilled fields and a list nested five deep
- **WHEN** it is rendered with the default theme
- **THEN** the link SHALL keep only its text, the code span SHALL render as plain text, and both breaks SHALL render as spaces
- **AND** a paragraph with no runs SHALL render nothing
- **AND** the field SHALL render through the caller's resolver and theme, and an unresolved field without a resolver SHALL throw
- **AND** list levels deeper than the cap SHALL reuse the deepest level

#### Scenario: [SDX-MDOC-160] domain behaviour plugs in through tags and transformBlock
- **GIVEN** a block tag plugin and a transformBlock hook
- **WHEN** Markdoc using the tag and a paragraph matched by the hook is rendered
- **THEN** the plugin's blocks and the hook's replacement SHALL appear in document order
- **AND** an inline tag plugin SHALL render inside text, and a plugin requesting `breakLines` SHALL receive line breaks instead of spaces

#### Scenario: [SDX-MDOC-161] unhandled nodes fail loudly with a typed error
- **GIVEN** an image, a blockquote, an unknown block tag and an unknown inline tag
- **WHEN** each is rendered without a handling plugin
- **THEN** rendering SHALL throw `MarkdocxUnhandledNodeError` carrying the node type and tag name

### Requirement: Markdoc document creation without a template

`docx-markdoc` SHALL create a new DOCX from a `.mdoc` source and an optional
house-style profile, without a template, by lowering a closed Markdoc grammar
onto `generateDocx` through the generic markdocx engine. Formatting SHALL
come from named paragraph styles over document defaults.

#### Scenario: [SDX-MDOC-CREATE-01] block grammar lowers to named styles over house defaults
- **GIVEN** a source with a title, headings, body paragraphs, a quote, centred text, a legend and bold and italic runs
- **WHEN** it is created with the default profile
- **THEN** the document defaults SHALL pin Times New Roman 11pt on all four font channels with 8pt after and 1.15 line spacing
- **AND** each block SHALL reference its documented paragraph style, and body runs SHALL carry no direct font or size

#### Scenario: [SDX-MDOC-CREATE-02] only explicit fill-in markup is highlighted; bare brackets are literal
- **GIVEN** a paragraph with nested `{% fill %}` markup, a fill-in inside bold text, a quoted alteration `[t]he`, `[sic]`, a bracketed cross-reference, unbalanced brackets, and a legend containing brackets
- **WHEN** it is created with the default `fill-ins: markup`
- **THEN** each `{% fill %}` SHALL render as its text wrapped in brackets, with the brackets and text highlighted yellow, including nested and inside bold text
- **AND** every bare bracket SHALL be literal text, never highlighted and never an error, balanced or not
- **AND** `{% fill %}` inside `{% literal %}`, inside a legend, or with no text SHALL fail with `INVALID_FILL_IN`

#### Scenario: [SDX-MDOC-CREATE-16] fill-ins: brackets restores automatic bracket highlighting
- **GIVEN** frontmatter `fill-ins: brackets`
- **WHEN** a paragraph with nested brackets, brackets inside bold text, a legend and a `literal` tag is created
- **THEN** every character from an opening bracket to its matching closing bracket SHALL be highlighted, as in v0.24
- **AND** the legend and `literal` content SHALL carry no highlight
- **AND** an unbalanced bracket outside those exemptions SHALL fail with `UNBALANCED_FILL_IN` and a line number

#### Scenario: [SDX-MDOC-CREATE-03] unsupported and legacy syntax fails closed
- **GIVEN** sources containing a link, an image, a code span, an unknown tag, unknown frontmatter, an unclosed tag, inline HTML outside `{% literal %}`, a nested ordered list that does not start at 1, and whole-paragraph `<center>`, `<signer>` or `<!-- pagebreak -->` markup outside `{% literal %}`
- **WHEN** each is created
- **THEN** creation SHALL fail before writing any output, with a stable error code and the source line, and legacy markup SHALL name the Markdoc tag to use

### Requirement: Signature blocks, sections and footers

The creation grammar SHALL lay out signature blocks with a tab-aligned date
column and paragraph spacing rather than empty paragraphs, and SHALL create
next-page sections whose footers are either linked to the previous section or
unlinked with declared content.

#### Scenario: [SDX-MDOC-CREATE-04] signer blocks align dates without spacer paragraphs
- **GIVEN** a lead-in paragraph followed by two consecutive signers with dates
- **WHEN** it is created
- **THEN** each signer SHALL be one paragraph containing the signature line, a line break, the name, a tab and the date, with a left tab stop at the profile position
- **AND** the first signer SHALL have 42pt before and the second 30pt, both SHALL keep lines together, and the lead-in SHALL keep with next
- **AND** the document SHALL contain no empty paragraphs

#### Scenario: [SDX-MDOC-CREATE-15] signer content is one line of text
- **GIVEN** signers whose content is a name followed, on its own line, by a `{% fnref /%}`, an `{% xref /%}`, a block `{% fill %}`, a second line of text or a line break (in block or inline form), or whose content is a list, a heading, or only a tag on its own line
- **WHEN** each is created
- **THEN** creation SHALL fail before writing any output with `INVALID_SIGNER` and the source line, because the signature block renders only one line of name and anything else would be dropped silently
- **AND** one line of content, in block or inline form and holding a footnote reference, a fill or formatting, SHALL still create its signature block

#### Scenario: [SDX-MDOC-CREATE-05] sections carry linked or unlinked footers and page numbers
- **GIVEN** frontmatter `page-numbers: true`, a `section` tag with a footer, and a later `section` tag with no footer attributes
- **WHEN** it is created
- **THEN** the document SHALL have three sections, and each non-final `w:sectPr` SHALL sit on the last paragraph of its section
- **AND** when the section's final content paragraph is effectively justified, or it ends in a table, that last paragraph SHALL be a generated dedicated break with zero before/after spacing, an exact one-twip line and a one-point paragraph mark; other content endings SHALL retain last-content-paragraph placement
- **AND** the first footer SHALL contain a centred PAGE field, the second SHALL be unlinked with the declared centred italic text, and the third SHALL have no footer reference so it inherits the second
- **AND** a section declaring only `page-numbers=false` SHALL get an unlinked empty footer instead of inheriting

### Requirement: Lists and tables in created documents

The creation grammar SHALL bind ordered and bullet lists to real `w:numbering`
definitions and SHALL create rectangular tables.

#### Scenario: [SDX-MDOC-CREATE-06] ordered lists use legal multilevel numbering
- **GIVEN** a three-level nested ordered list, a second top-level list starting at 3, and a bullet list
- **WHEN** it is created
- **THEN** list paragraphs SHALL carry `w:numPr` and no literal number text
- **AND** the levels SHALL render `1.`, `(a)` and `(i)`, the second list SHALL start at 3, and the bullet list SHALL use a bullet format

#### Scenario: [SDX-MDOC-CREATE-07] tables lower with a repeated bold header row
- **GIVEN** a `table` tag with a header row, two body rows and `widths="30,70"`
- **WHEN** it is created
- **THEN** the table SHALL have a two-column grid split 30/70 of the text width, single borders, and a first row marked as a repeating header with bold text
- **AND** a ragged table SHALL fail with a line number

### Requirement: Verified creation output

Every creation SHALL verify its own output and SHALL publish no output when
any verification fails.

#### Scenario: [SDX-MDOC-CREATE-08] read-back, footer and determinism checks have negative controls
- **GIVEN** a source that uses every construct in the grammar
- **WHEN** it is created
- **THEN** the paragraph text read back from the DOCX bytes SHALL equal the plain-text projection of the lowered DocumentSpec, and the comparator SHALL reject a one-character perturbation of that projection
- **AND** the footer inventory SHALL equal its projection, and the comparator SHALL reject a perturbed footer
- **AND** a second compilation SHALL be byte-identical
- **AND** the certificate SHALL record the source, profile and output SHA-256 and every check outcome

#### Scenario: [SDX-MDOC-CREATE-09] a created document is a brownfield source
- **GIVEN** a created document
- **WHEN** it is imported with `docx-markdoc import` and a body paragraph is changed with a `change` block
- **THEN** every body paragraph SHALL be anchored and compilation SHALL produce a redline whose only revision is that change

#### Scenario: [SDX-MDOC-CREATE-10] the CLI writes docx, text mirror and certificate, and the PDF check is honest
- **GIVEN** the `create` command with an existing output directory
- **WHEN** it runs without `--replace` against existing outputs, including a stale PDF
- **THEN** it SHALL refuse and leave the existing files unchanged
- **AND** a failure while publishing SHALL leave every existing output byte-identical, and a file appearing at an output path during the build SHALL never be overwritten without `--replace`
- **AND** with `--replace` a stale artifact the build does not produce SHALL be removed
- **AND** an output that aliases an input through a symlinked directory or a hard link SHALL be refused
- **AND** a second run publishing to the same output directory and stem while one is active SHALL fail with `CREATION_LOCKED`, leaving the first run's outputs intact
- **AND** a rollback SHALL remove an output only if, when checked, its inode is that of the file this run staged, so a file another writer placed there earlier is kept, and an original that cannot be restored SHALL be kept in a named recovery directory rather than deleted
- **AND** a lock whose initialization fails SHALL be closed and removed, so the stem can be retried at once
- **AND** a successful run SHALL write `<stem>.docx`, `<stem>.txt` from the read-back, and `<stem>.verification.json`
- **AND** when LibreOffice or `pdftotext` is unavailable the PDF check SHALL be recorded as `not_run`, and `--require-pdf` SHALL make that a failure

#### Scenario: [SDX-MDOC-CREATE-11] the created DOCX re-imports to the source text, with negative controls
- **GIVEN** a source that uses every construct in the grammar
- **WHEN** it is created
- **THEN** the body and footer paragraphs of the DOCX re-imported through `docx-markdoc import` SHALL equal, after Unicode NFC and whitespace collapsing only, plain text read from the original Markdoc without the lowering or the DocumentSpec
- **AND** a deleted word, paragraph, table cell and footer text SHALL each be detected as negative controls
- **AND** a lowering that drops a paragraph, word, table cell or footer text from both the DocumentSpec and its projection SHALL fail this check while the read-back check passes, and the certificate SHALL record each mismatch with its source line and the missing and extra word spans

#### Scenario: [SDX-MDOC-CREATE-12] the PDF text layer matches the source word for word
- **GIVEN** a rendered PDF that passed the required-text check
- **WHEN** its text layer is aligned word by word with the source text
- **THEN** a missing source word SHALL fail with `CREATION_PDF_WORDS_MISMATCH`, including a word that also appears in a footer or next to a repeated copy of itself
- **AND** generated list labels SHALL be expected words computed from the grammar's numbering, so a generated label cannot stand in for a deleted literal one
- **AND** each page SHALL begin with exactly its section's effective footer text and its own page number, so a missing, wrong-section or misnumbered footer fails and a numeric footer cannot hide a missing body number
- **AND** a table header row SHALL be accepted again only at the top of a page where that table continues
- **AND** any other extra word SHALL fail, and texts too different to align SHALL fail rather than pass
- **AND** a justified line that LibreOffice exported without space glyphs (read back as one token) SHALL match only when that token spells, character for character, a run of two or more consecutive source words and that is its one reading which the `pdftotext -layout` text of the same page shows, spaced, more often than the raw text does, with one such surplus occurrence for each token split into it; a word dropped from, added to or moved within that line SHALL still fail unless the page's layout text shows the source reading in a place the raw text does not
- **AND** a source word holding a dash that LibreOffice wrapped right after the dash (read back as tokens that each end their raw line with a dash, then the token that starts the next line), or right before an opening parenthesis or bracket (the next token starting with "(" or "["), or right after an opening quotation mark (a token that is only a straight or curly opening quotation mark), SHALL match only when no piece but the last is followed by a space before its raw line ends, and those tokens are consecutive in one page's body, or across one page break as the last word of a page's body and the first word of the next page's body (past that page's footer region, with no repeated table header there, for a source word that holds no footnote number and neither starts nor ends a section or the document, which the repeated comparison must match the joined word to, the joined word counting on the page where it starts), the alignment placed none of them, and within that stretch of the alignment it left missing a source word that is exactly their concatenation, each missing word used once; a stray dash, a dash followed by a space on its line, a joined form that differs from the source word, and a wrap whose fragment the alignment matched to a neighbouring source word spelled the same SHALL still fail
- **AND** a raw line holding a word with a letter or digit whose glyphs without a letter or digit (a fallback-font glyph such as `➔`) `pdftotext -raw` read at its end SHALL be compared with each of those glyphs among the line's other words by the centre of its own box from `pdftotext -raw -bbox`, keeping any space at either end, and listed in `knownGenerated.movedGlyphs`, in body text, footnote text and lines holding the same words; such a line SHALL fail when a glyph is changed, missing or extra, when its box stands elsewhere than the source puts it, and when a moved token holds a letter or digit; a glyph without a box of its own, outside the height every other word of the line spans by its own box (or beside words whose own middles fall outside it), or overlapping a word or another such glyph (by more than 0.5 pt or half the narrower box, or at the same left edge), or landing less than an eighth of the taller box beside it from a neighbour, or a line whose words do not run left to right, SHALL be compared as read, except that a line whose glyph boxes show another order than the raw text on the row of its last other word (a glyph before that word, trailing glyphs in the other order, a glyph against the token before it with no space's gap, a glyph whose vertical middle lies outside the height all the line's words span, a glyph whose box covers a word of another line, a glyph nearer the row of another line reaching it than its own, a glyph whose gap on its row holds another line's word, or a glyph against another line's word with no space's gap) but cannot be placed SHALL fail and be listed in `unplacedGlyphs`; and the line's other words SHALL keep their order, and so SHALL every line when the boxes do not match the raw words
- **AND** real LibreOffice PDFs of every construct, a table whose cells wrap, a table spanning pages, inherited and unlinked section footers, and a numeric footer SHALL pass

#### Scenario: [SDX-MDOC-CREATE-13] a failed verification leaves a mismatch report and publishes nothing
- **GIVEN** a build whose verification finds a mismatch
- **WHEN** it fails
- **THEN** it SHALL publish nothing and leave every existing output, including `<stem>.verification.json`, byte-identical
- **AND** it SHALL write `<stem>.failed-verification.json` with the failing checks and mismatches, and the error SHALL name that path or say why it could not be written
- **AND** the next successful build SHALL remove the report

#### Scenario: [SDX-MDOC-CREATE-14] --replace rebuilds only the DOCX the last build certified
- **GIVEN** an output directory whose `<stem>.docx` may have been edited after the last build
- **WHEN** `create` runs with `--replace`
- **THEN** it SHALL rebuild only when the DOCX's SHA-256 equals the `docxSha256` of a passing `<stem>.verification.json`
- **AND** an edited DOCX, or one whose certificate is missing, unreadable, failed or has no fingerprint, SHALL be refused with `CREATION_OUTPUT_EDITED`, leaving every file unchanged
- **AND** a DOCX edited or appearing during the build SHALL be caught at publication and the publication rolled back
- **AND** with `--dangerously-overwrite-edited-docx` the build SHALL proceed and keep the exact displaced bytes in a named `.<stem>.create-overwritten-…` directory, and a publication failure SHALL restore the edited DOCX in place

### Requirement: Inline underline in created documents

The creation grammar SHALL admit an inline `{% u %}…{% /u %}` tag that
singly underlines exactly its content. The generic markdocx engine SHALL
render the same tag itself, passing `underline` to the theme in the inline
style, and its default preset SHALL underline the runs it builds.

#### Scenario: [SDX-MDOC-UNDERLINE-01] defined terms, run-in headings and operator words underline only the tagged text
- **GIVEN** a defined term `{% u %}Purchase Price{% /u %}.` followed by its definition, a run-in heading `Section 2.04` then a tab then `{% u %}Closing Deliveries and Payments{% /u %}.`, and an operator word `{% u %}less{% /u %} the Closing Debt Amount`
- **WHEN** the source is created
- **THEN** the runs holding "Purchase Price", "Closing Deliveries and Payments" and "less" SHALL each carry `w:u` with `w:val` `single`
- **AND** every other run, including each following period, the tab and the heading number, SHALL carry no `w:u`
- **AND** the build SHALL pass its verification checks

#### Scenario: [SDX-MDOC-UNDERLINE-02] underline nests with other inline formatting and passes the round trip
- **GIVEN** `{% u %}` around bold and italic text, inside bold text, inside another `{% u %}`, around and inside a `{% fill %}`, inside `{% literal %}`, in a heading, a list item, a table cell, a legend and a signer name, a bracket fill-in that opens inside `{% u %}` and closes outside it under `fill-ins: brackets`, and a paragraph whose only content is `{% u %}`
- **WHEN** the source is created
- **THEN** each underlined run SHALL also keep its bold, italic and highlight formatting, and adjacent runs with the same formatting SHALL merge
- **AND** a bracket fill-in SHALL stay highlighted across the `{% u %}` boundary while only the tagged text is underlined, and legend text SHALL be underlined but never highlighted
- **AND** the paragraph whose only content is `{% u %}` SHALL be a body paragraph with that text
- **AND** the round-trip comparison SHALL pass with the underlined text read as plain text

#### Scenario: [SDX-MDOC-UNDERLINE-03] malformed underline fails closed
- **GIVEN** sources with an empty `{% u %}`, a `{% u %}` with an attribute, a `{% u %}` on its own lines as a block, and inline `<u>` HTML
- **WHEN** each is created
- **THEN** creation SHALL fail before writing any output with `INVALID_UNDERLINE`, `UNSUPPORTED_CREATION_ATTRIBUTE`, `UNSUPPORTED_CREATION_TAG` and `UNSUPPORTED_HTML` respectively
- **AND** the `UNSUPPORTED_HTML` message SHALL name `{% u %}`

#### Scenario: [SDX-MDOC-UNDERLINE-04] the generic engine passes underline to the theme and the default preset underlines
- **GIVEN** a paragraph with `{% u %}` around bold text, a soft break and a code span, and a `{% field %}` inside `{% u %}`
- **WHEN** it is rendered with `renderMarkdocxToDocumentSpec` and the default preset
- **THEN** the runs inside the tag SHALL carry `underline` `single` with their bold formatting, and runs outside it SHALL carry no `underline` key
- **AND** a custom theme SHALL receive `underline` `single` in the inline style passed to its `renderText` for text inside the tag, and none outside it

### Requirement: Continuous list numbering in created documents

`docx-markdoc create` SHALL number every top-level ordered list with one
shared abstract numbering definition. A list whose first marker is the
previous ordered list's last number plus one SHALL continue that list's
numbering instance with no start override, so Word renumbers it when a clause
is inserted in an earlier list. A list with any other first marker SHALL
restart the count with a new numbering instance carrying a level-0
`w:startOverride` equal to its marker. The numbers Word shows, and the
cross-reference results generation caches, SHALL equal the source markers.

#### Scenario: [SDX-MDOC-LISTSEQ-01] ordered lists split by headings continue one Word list
- **GIVEN** three ordered lists separated by headings, numbered `1.`–`2.`, `3.`–`4.` and `5.`, with nested items and a bullet list between two of them
- **WHEN** the source is created
- **THEN** every ordered list paragraph SHALL use the same `w:numId`, over one ordered abstract definition, with no `w:lvlOverride`
- **AND** the read side SHALL label the items `1.` to `5.` with each nested item `(a)`
- **AND** after a clause is inserted after the first item, the read side SHALL label every later item one higher
- **AND** a first list starting at `3.` SHALL set the definition's level-0 start to 3

#### Scenario: [SDX-MDOC-LISTSEQ-02] a list whose first marker does not continue restarts with a start override
- **GIVEN** a list `1.`–`2.`, a list restarting at `1.`, a list continuing it at `3.`, and a list starting at `10.`, separated by headings
- **WHEN** the source is created
- **THEN** the document SHALL have one ordered abstract definition with three `w:num` instances: the default, one with a level-0 `w:startOverride` of 1 and one with 10
- **AND** the list continuing the restarted list SHALL use the restarted list's `w:numId`
- **AND** after a clause is inserted in the first list, the restarted list and the `10.` list SHALL keep their numbers, and after one is inserted in the restarted list, the list continuing it SHALL be one higher

#### Scenario: [SDX-MDOC-LISTSEQ-03] cross-references into continued and restarted lists show the numbers Word shows
- **GIVEN** xrefs to items in a continuing list, in a restarted list and in a list after the restarted one
- **WHEN** the source is created
- **THEN** the certificate SHALL pass, including the cross-reference check
- **AND** each REF field's cached result SHALL be the target's number as Word shows it
- **AND** in Word 16.114, after a clause is inserted in the first list and fields are updated, the later continuing clauses and the REF results to them SHALL be one higher while a restarted list keeps its numbers, as recorded in `scripts/oracle/word/evidence/issue-1252-word-16.114.json`
- **AND** the read side's labels for the recorded document, before and after each recorded insertion, SHALL equal the list strings Word showed

### Requirement: Numbered headings in created documents

With frontmatter `heading-numbers: legal`, `docx-markdoc create` SHALL
number each `##` heading `ARTICLE I`, `ARTICLE II`, … and each `###` heading
`Section <article>.<nn>`, through one abstract numbering definition whose
heading levels link to the Heading 1 and Heading 2 styles. The ordered
lists under a numbered heading SHALL be that definition's clause levels,
numbered `(a)`, `(i)`, `(A)` and restarting under each heading. An
`{% xref %}` SHALL be able to name a numbered heading or such a clause, and
its cached result SHALL be the number Word shows. The read-back, round-trip,
cross-reference and PDF checks SHALL hold the numbers to the source. A
source that Word would number differently from its markers SHALL fail
closed. Without the key, headings SHALL stay unnumbered.

#### Scenario: [SDX-MDOC-HEADNUM-01] heading-numbers legal numbers headings and the clause lists under them with one style-linked definition
- **GIVEN** a source with `heading-numbers: legal`, a list before the first heading, two `##` headings, `###` headings, nested ordered lists under them, a list continuing after a paragraph, and a bullet list
- **WHEN** the source is created
- **THEN** the certificate SHALL pass, and the read side SHALL label the headings `ARTICLE I`, `Section 1.01`, `ARTICLE II`, `Section 2.01` and the clauses `(a)`, `(b)`, `(i)`, `(A)`, `(c)`, with the earlier list numbered `1.` and the bullet kept
- **AND** the heading definition SHALL be `ARTICLE %1` upper Roman linked to Heading1, `Section %1.%2` decimal-zero with `w:isLgl` linked to Heading2, then `(%3)`, `(%4)`, `(%5)`, with no level text ending in a period
- **AND** the heading paragraphs SHALL carry no `w:numPr` of their own, and the Heading1 and Heading2 styles SHALL carry levels 0 and 1
- **AND** without the key, headings SHALL be unnumbered and a literal heading number SHALL stay text

#### Scenario: [SDX-MDOC-HEADNUM-02] cross-references to numbered headings and their clauses show the numbers Word shows and renumber with them
- **GIVEN** xrefs to Articles, Sections and clauses in both number forms
- **WHEN** the source is created
- **THEN** a heading SHALL show its label in both forms (`ARTICLE I`, `Section 1.01`), and a clause `Section 1.01(b)(i)(A)` in full and `(A)` as a paragraph number
- **AND** in Word 16.114, the after-update REF results of the recorded document SHALL equal the cached results, as recorded in `scripts/oracle/word/evidence/issue-1250-word-16.114.json`
- **AND** the read side's labels SHALL equal Word's list strings before and after a Section is inserted in Article II or Article I and after an Article is inserted, and Word's REF results after the insertion SHALL be the renumbered targets' new numbers

#### Scenario: [SDX-MDOC-HEADNUM-03] verification holds numbered headings and their references to the source
- **GIVEN** a source with numbered headings, and lowerings that number the Sections from 2 (projected consistently) or move a heading's bookmark to another heading
- **WHEN** each is verified
- **THEN** the source projection SHALL give each heading its label as generated text, each clause its `(a)`-style marker, and each heading bookmark its heading's text, with the same reference texts for LibreOffice
- **AND** the renumbered lowering SHALL pass the read-back but fail the round trip, and the moved bookmark SHALL fail the cross-reference check
- **AND** the PDF word check SHALL expect each heading label as two words and fail when a label is missing or wrong
- **AND** a real LibreOffice PDF of the source SHALL pass the PDF checks

#### Scenario: [SDX-MDOC-HEADNUM-04] heading numbering fails closed on sources Word would number differently
- **GIVEN** sources with an unknown `heading-numbers` value, a `###` before any `##`, a heading repeating its number, a list under a heading that neither starts at 1 nor continues the list before it under the same heading, a Section after clauses directly under its Article, a full-form xref to a clause directly under an Article, `format="section"` on a heading-numbered target, and an xref to the title
- **WHEN** each is created
- **THEN** creation SHALL fail with `UNSUPPORTED_CREATION_FRONTMATTER`, `HEADING_NUMBER_SKIPS_LEVEL`, `DUPLICATE_HEADING_NUMBER`, `HEADING_LIST_START`, `SECTION_AFTER_ARTICLE_CLAUSES`, `XREF_FULL_NUMBER_UNDER_ARTICLE`, `INVALID_CROSS_REFERENCE` or `XREF_TARGET_NOT_NUMBERED`, with the source line where it applies
- **AND** a paragraph-form xref to a clause directly under an Article SHALL show `(a)`, and a list continuing the previous list under the same heading SHALL be admitted
- **AND** an xref to an unnumbered heading SHALL name `heading-numbers: legal` in its message

### Requirement: Running headers, footer layout and first pages in created documents

`docx-markdoc create` SHALL admit running-text keys in the frontmatter (for
the first section) and as `{% section %}` attributes (for the next section):
`header`, `header-align`, `header-first`, `footer`, `footer-align`,
`footer-italic`, `footer-layout`, `footer-first`, `page-numbers`,
`page-number-align` and `page-number-format`. A section that declares no
header or footer SHALL inherit the previous one with its first-page variant.
A section whose header or footer has a first-page variant SHALL get
`w:titlePg` and both first-page slots: the variant, or a copy of the
section's own header or footer. The read-back, round-trip and PDF checks
SHALL hold headers, first-page slots and generated page words to the
source, each with negative controls. A source without the new keys SHALL
build the same DOCX and certificate as before.

#### Scenario: [SDX-MDOC-RUNHEAD-01] a running header is declared in the frontmatter or on a section and inherits like the footer
- **GIVEN** a frontmatter `header` with `header-align: right`, a section that declares nothing, a section with its own left-aligned header and a section with `header=false`
- **WHEN** the source is created
- **THEN** the declaring sections SHALL reference header parts holding one Header-style paragraph with that text and a direct `w:jc` (`center` by default), the empty header SHALL hold an empty paragraph, and the inheriting section SHALL reference no header
- **AND** the read-back, the certificate and the round trip SHALL record each section's header, the `deletedHeaderText` control SHALL be detected, and the header text SHALL be required PDF text

#### Scenario: [SDX-MDOC-RUNHEAD-02] footer text and page numbers take an alignment, a format, an upright choice and a one-line layout
- **GIVEN** footers with `footer-align`, `footer-italic: false`, `page-number-align`, `page-number-format` `dashed` and `page-of-total`, and `footer-layout: one-line`
- **WHEN** each is created
- **THEN** the paragraphs SHALL carry the declared `w:jc`, upright or italic text, `- PAGE -` or `Page PAGE of NUMPAGES` runs, and for one line a left-aligned paragraph with a right tab stop at the right margin, the text, a tab and the number
- **AND** the oracle SHALL match a field marker with any decimal number and nothing else

#### Scenario: [SDX-MDOC-RUNHEAD-03] first-page header and footer variants are independent and the other first-page slot copies its default
- **GIVEN** `header-first: none` alone, `footer-first` text alone, both variants, first-page header text alone, and sections inheriting and replacing variants
- **WHEN** each is created
- **THEN** each section with a variant in effect SHALL have `w:titlePg` and both first-page slots, the slot without a variant holding a copy of the section's header or footer, so a first page keeps its page number
- **AND** an inheriting section SHALL write its first-page slots itself, a section that declares a header without a variant SHALL drop `w:titlePg` unless its footer has one, and a source without variants SHALL have no `w:titlePg`
- **AND** a section with `w:titlePg` SHALL require only its first-page header and footer text, so a one-page section whose other header or footer never shows still builds with `--require-pdf`

#### Scenario: [SDX-MDOC-RUNHEAD-04] verification catches a lost header, a lost first-page slot and wrong generated page words
- **GIVEN** lowerings corrupted in the spec and projection alike (a shortened header, a first-page footer without its page number, the header shown on a first page that drops it) and PDF page texts with a missing, wrong or misplaced header or page word
- **WHEN** each is verified
- **THEN** the round trip SHALL fail on the header or the first-page slot, and the PDF word check SHALL fail on each wrong page text while passing the right ones

#### Scenario: [SDX-MDOC-RUNHEAD-05] malformed running-text keys fail closed
- **GIVEN** unknown values, a formatting key without the text it formats, `none` without a header or footer, one-line footers without both parts or with an alignment, and a boolean header in the frontmatter
- **WHEN** each is created
- **THEN** creation SHALL fail before writing output with `UNSUPPORTED_CREATION_FRONTMATTER`, or `INVALID_SECTION` with the tag's line

#### Scenario: [SDX-MDOC-RUNHEAD-06] a source without the new keys builds what it built before
- **GIVEN** a source with a footer and page numbers and no new key
- **WHEN** it is created
- **THEN** the DOCX SHALL have no header part, no `w:titlePg` and no Header style, the footer SHALL be the italic centred text and a bare `PAGE` field, and the certificate SHALL carry no header check, control or projection

#### Scenario: [SDX-MDOC-RUNHEAD-07] the synthetic letters build with create --require-pdf and every check passes
- **GIVEN** a one-page letter with a right-aligned header, a centred `Page 1 of 1` and a bold Re: line, and a two-page letter with `header-first: none`
- **WHEN** each is built with `create --require-pdf`, with no post-processing
- **THEN** every check SHALL pass, the first PDF SHALL show the header and `Page 1 of 1`, and the second SHALL show no header and the number 1 on page 1 and the header and the number 2 on page 2

### Requirement: Subcommand help and one-line usage errors

Every `docx-markdoc` subcommand SHALL print its usage, arguments, options and
outputs to stdout and exit 0 when its arguments include `--help` or `-h`.
`create --help` SHALL also list every frontmatter key with its values, the
`{% section %}` attributes, and every block and inline tag with its
attributes, read from the creation grammar's constants. A usage error SHALL
print one `ERROR CLI_USAGE: <message> Run 'docx-markdoc <command> --help' for
usage.` line to stderr and exit 1, and a file-system error on a named path
SHALL print one `ERROR <code>: <message>` line; neither SHALL print a stack
unless `DEBUG` is set. Any other exception SHALL keep printing its stack.

#### Scenario: [SDX-MDOC-CLIHELP-01] every subcommand prints its help and exits 0
- **GIVEN** each subcommand: import, validate, inspect, compile, verify, compile-greenfield, create, export-edits and comments-to-footnotes
- **WHEN** it runs with `--help`, with `-h`, or with `--help` after other arguments
- **THEN** stdout SHALL hold its usage, arguments, options and outputs, stderr SHALL be empty, and the exit code SHALL be 0
- **AND** the top-level `--help` SHALL list every subcommand's synopsis

#### Scenario: [SDX-MDOC-CLIHELP-02] usage errors print one line and no stack
- **GIVEN** an unknown option, a missing or extra argument, an option without its value, an unknown command, no command, and a missing input file
- **WHEN** the CLI runs each, in-process and through the real entry point
- **THEN** stderr SHALL be one `ERROR` line naming the command's `--help` (or the file-system code), with no stack frame, and the exit code SHALL be 1
- **AND** with `DEBUG` set the stack SHALL follow, and an exception that is neither a usage, file-system nor `DocxMarkdocError` SHALL print its stack

#### Scenario: [SDX-MDOC-CLIHELP-03] create help lists the whole creation grammar from its constants
- **GIVEN** the creation grammar constants: frontmatter keys, running-text keys, block and inline tags with their attributes, and the closed value sets
- **WHEN** `create --help` is printed
- **THEN** it SHALL list every key with a described value, every section attribute, every tag with each attribute, and every closed value
- **AND** a key added to the constants without a description SHALL be marked undocumented, which the test detects

### Requirement: Validate a creation source without building it

The CLI SHALL lint a creation source with `docx-markdoc validate --create
<document.mdoc> [--style-profile profile.json]`, which SHALL run the checks `create` runs on a source before it
renders anything (source characters, frontmatter, the closed tag grammar, the
running-text keys and the section structure), SHALL print the same
`ERROR <code>: <message>` lines with the same line numbers that `create`
prints for the same source, SHALL exit 1 on any problem, and SHALL write
nothing. `validate` without `--create` SHALL keep its brownfield behaviour
and SHALL NOT detect creation sources.

#### Scenario: [SDX-MDOC-CLIHELP-04] the issue's creation source passes and nothing is written
- **GIVEN** the creation source of #1223 gap 5 (frontmatter, bold text, a `{% section footer %}` and a `{% signer %}`)
- **WHEN** `validate --create` runs on it
- **THEN** it SHALL exit 0 and print a JSON summary with its sections and frontmatter
- **AND** the directory holding the source SHALL list the same files, with the same sizes and modification times, as before

#### Scenario: [SDX-MDOC-CLIHELP-05] a bad creation source fails with the message and line create prints
- **GIVEN** creation sources with an unknown frontmatter key, a frontmatter `header-align` without header text, a `{% section header-align %}` without header text, and an empty section
- **WHEN** `validate --create` and `create --no-pdf` each run on them
- **THEN** both SHALL exit 1 and print the same `ERROR` lines, including the tag's line where there is one
- **AND** an anchored source with `--create`, or `--style-profile` without `--create`, SHALL be a usage error

#### Scenario: [SDX-MDOC-CLIHELP-06] brownfield validate is unchanged
- **GIVEN** a brownfield `.mdoc` imported from a DOCX, and the creation source of #1223 gap 5
- **WHEN** `validate` runs on each without `--create`
- **THEN** the imported file SHALL print the same JSON as `requireMarkdoc`, and the creation source SHALL still fail with the brownfield grammar's errors

### Requirement: Pull Word edits on a create output back into its creation source

`docx-markdoc pull <edited.docx> <document.mdoc>` SHALL compare an edited
`create` output with the build its certificate records, regenerated from the
certified source, and report each body change against source lines and each
header or footer change per section. With `--apply` it SHALL write the
changes it can express into a new `.mdoc` that keeps the creation markup of
unchanged text, and SHALL keep a change only when the source still builds
and reads back as the edited DOCX. Every edit it cannot express SHALL be
reported as a typed diagnostic, and the paragraph it touches SHALL stay as
it was. It SHALL refuse tracked changes and a source or build the
certificate does not record. It SHALL exit 0 for no changes, 2 for reported
changes or diagnostics and 1 for an error. `create --replace` SHALL accept
the edited DOCX in place of the certified one only when a complete pull's
record binds that DOCX to the source being built.

#### Scenario: [SDX-MDOC-PULL-01] each known edit is reported at its source line and nothing is dropped silently
- **GIVEN** a created letter edited by XML surgery: a Word save that restates style and settings defaults (heading outline levels, a redundant left alignment, the default tab stop), a wording change, a defined-term change, a deleted heading, an added paragraph, a filled-in fill, edits inside bold and underlined text, list items edited, deleted and added, a signer name, an added header and `Page X of Y` footer, and a second section's footer
- **WHEN** each is pulled, and all four of the issue's edits at once
- **THEN** each change SHALL be reported with its kind and source line, the pull SHALL be complete, and the pulled source SHALL keep the frontmatter, signer, fill, cross-reference, underline, bold and section markup and rebuild to the edited body text, headers and footers
- **AND** an edit inside a cross-reference, a re-aligned style, a changed default tab stop, a changed title, changed margins, a word made bold, a re-aligned paragraph, a comment, a two-line header, a tab and an emptied fill-in SHALL each raise its diagnostic and leave the pull incomplete
- **AND** the harness SHALL fail when a reported change, its line or a diagnostic is removed, or when a pull claims completeness for a source that does not rebuild to the edited DOCX

#### Scenario: [SDX-MDOC-PULL-02] pull --apply writes a new .mdoc that keeps the creation markup and rebuilds to the edited body
- **GIVEN** a created letter whose DOCX was edited in place
- **WHEN** `pull` runs without and then with `--apply`
- **THEN** it SHALL print each change with its source line and exit 2, write nothing without `--apply`, write `<stem>.pulled.mdoc` and the pull record with it, leave the source unchanged, and refuse to overwrite an existing output
- **AND** the pulled source SHALL rebuild to the edited body text, and an unedited DOCX SHALL report no changes and exit 0

#### Scenario: [SDX-MDOC-PULL-03] an edit across markup is split or diagnosed, never written into the markup
- **GIVEN** edits around a bold span and a fill-in: a deletion across the span's boundary, an insertion whose formatting changes there, a fill-in typed over entirely, the span deleted entirely, a fill-in emptied inside its brackets, and new text holding Markdown syntax
- **WHEN** each is pulled
- **THEN** the boundary edits SHALL be split between the two sides, a container the edit covers SHALL be replaced, the new text SHALL be escaped, and the emptied fill-in SHALL raise `PULL_EDIT_CROSSES_MARKUP` with the paragraph left unwritten

#### Scenario: [SDX-MDOC-PULL-04] tracked changes and a mismatched certificate or source are refused with exit code 1
- **GIVEN** an edited DOCX holding a tracked insertion, a source other than the certified one, a DOCX without a certificate beside it, and `--output` without `--apply`
- **WHEN** `pull` runs
- **THEN** it SHALL exit 1 with `PULL_TRACKED_CHANGES`, `PULL_SOURCE_CHANGED`, `PULL_CERTIFICATE_MISSING` or a usage error and write nothing, and `--certificate` SHALL locate a certificate kept elsewhere

#### Scenario: [SDX-MDOC-PULL-05] create --replace accepts the edited DOCX only after a complete pull of exactly the source it builds
- **GIVEN** a created DOCX edited in place and pulled with `--apply`
- **WHEN** `create --replace` builds the original source, the pulled source with a later edit, and exactly the pulled source
- **THEN** the first two SHALL be refused with `CREATION_OUTPUT_EDITED`, and the last SHALL pass every check, keep the edited bytes, note the replacement, reproduce the edited body text and remove the record
- **AND** an incomplete pull SHALL write no record, so `create --replace` still refuses

#### Scenario: [SDX-MDOC-PULL-06] numbering, table structure, even-page running text and kept markup are never lost silently
- **GIVEN** a list restarted at 7 in `word/numbering.xml` (alone and beside a wording edit), a list label made red or letter-spaced, `Normal` made bold, a body word letter-spaced, a heading explicitly un-bolded, un-underlined or set to automatic colour beside a wording edit, a heading's paragraph mark set in 72 pt or explicitly not bold (each alone and beside a wording edit), an added paragraph whose mark is set in 72 pt or explicitly not bold, a paragraph retyped from scratch (first, in the middle and last), a whole first list or a list's last item deleted, a list item retyped from scratch (first, last, a bullet, a list's only item, and beside the body paragraph after or before it), an item and a body paragraph added together after a list item, a body paragraph added after a list, the bridge, the second list and the last paragraph retyped together, the last paragraph after a table retyped, a paragraph retyped or added before a list whose first item is deleted, the first paragraph or list item after a table deleted (the next taking the spacing create puts after a table) or followed by an added one that Word gave the same spacing (that spacing is create's own, so it is not reported where it moves with an edit, even where given by hand), an ordered list's first two items deleted, the paragraphs between two bullet or two ordered lists deleted (alone, beside an edit, a deletion, an added or retyped item, every item retyped in the first, the second or both lists, an item added to the first list, a first-item deletion in the second list, before a list with the other delimiter, and across three lists), a whole ordered list retyped, a bullet item retyped and moved into the list before it, an underline recoloured, a footnote run letter-spaced, a used style deleted, a footer paragraph indented, a page number made bold (all its runs, or only the run that displays it) or given a `\* roman` switch, a cross-reference retargeted to a same-text heading or given a switch (each alone and beside a wording edit, in the body and in a footnote), a cross-reference moved to a later occurrence of its own text, a footnote mark moved, made bold or set to baseline, a heading anchor moved to its same-text twin and a heading's bookmark shortened while the body or only a footnote cross-references it (each alone and beside a wording edit), Word dropping a footnote mark's direct superscript, a hidden `_Hlk` bookmark added, text typed at a heading's end outside its bookmark, italics moved, a tab or a line break typed within a cross-reference's cached result (each alone and beside a wording edit), a cross-reference result split into more runs, a section set in two columns, Word's default `w:cols` and `w:docGrid`, an even-page header (plain and as a tracked insertion), two table cells merged with `w:gridSpan`, a column resized and a table caption added beside a wording edit, the cell margins Word adds on save, an edit beside a `{% literal %}` span, and plain text typed over a whole bold span
- **WHEN** each is pulled
- **THEN** the restart and the label formatting SHALL raise `PULL_NUMBERING_CHANGED`, the bold `Normal` and the deleted style `PULL_STYLE_CHANGED`, the letter-spaced word, the explicit off values, the recoloured underline and the moved cross-reference italics, tab and break `PULL_DIRECT_FORMATTING`, the letter-spaced footnote `PULL_FOOTNOTES_CHANGED`, the paragraph marks and the item moved into another list `PULL_PARAGRAPH_FORMATTING`, the two columns `PULL_PAGE_SETUP`, the indented footer a running-text diagnostic, the bold or switched page number `PULL_FOOTER_UNMAPPED`, the retargeted, switched or moved body cross-reference `PULL_EDIT_IN_CROSS_REFERENCE`, the retargeted or switched footnote cross-reference and the moved, bold or baseline footnote mark `PULL_FOOTNOTES_CHANGED`, the moved anchor and the shortened bookmark `PULL_BOOKMARKS_CHANGED`, the merge, the resized column and the caption `PULL_TABLE_STRUCTURE` and the even-page header `PULL_HEADER_UNMAPPED`, each leaving the pull incomplete so no pull record is written, and the tracked insertion SHALL be refused with `PULL_TRACKED_CHANGES`
- **AND** the Word-added cell margins, columns and grid the split cross-reference result, a re-spaced cross-reference instruction, the dropped mark superscript and the hidden bookmark SHALL report no change, the retyped paragraphs and list items SHALL be written in the old ones' places, the list deletions SHALL be written with the rest renumbered, the lists either side of a deleted paragraph SHALL stay two lists (the second taking the other delimiter), the text typed at the heading's end and the edit beside the span SHALL be written without removing the anchor's or the span's markup, and the typed-over bold span SHALL be replaced
- **AND** edits beside entities (`&amp;`, `&#169;`), escapes, soft and hard line breaks, one-line and block `center` and `legend` tags, nested list items, signer names holding an escaped quote or a character outside the BMP, and section footers with their own alignment, italics, number position or layout SHALL be written at their source lines and rebuild to the edited text, and the keep-with-next create sets before a legend or signature SHALL not be reported where it moves with an edit

### Requirement: Equivalent placement for boundary insertions

When a body-paragraph edit declares no formatting, compilation SHALL place a
pure insertion that lands on an ambiguous formatting boundary at an equivalent
offset (one producing identical text) inside a single formatting class when
such an offset exists and every such offset inherits the same formatting,
moving only across U+0020 spaces and never across a range marker, and SHALL
still fail closed otherwise.

#### Scenario: [SDX-MDOC-155] a boundary insertion moves to an equivalent in-run offset
- **GIVEN** a paragraph with a plain run, a highlighted fill-in run and a plain run
- **WHEN** an edit inserts space-delimited words immediately before the fill-in without `format-source`
- **THEN** compilation SHALL succeed, and the inserted words SHALL inherit the plain run with no highlight
- **AND** the clean paragraph text SHALL equal the authored after text
- **AND** an insertion with no adjacent space to move across, a move that would cross a bookmark or other range marker, or equivalent offsets that inherit different formats SHALL still fail with `MIXED_FORMATTING_REQUIRES_DETAIL`
- **AND** an edit that names `format-source` SHALL keep the diff's exact offset and inherit the named source

### Requirement: Authored columns in received rectangular tables

Compilation SHALL admit an `insert-table-column` operation anchored to a
paragraph of a direct-body simple rectangular table. `width-twips` SHALL
be a positive safe integer. An omitted `column-index` SHALL append; an
explicit index SHALL identify a zero-based grid boundary. The operation
SHALL have an edit name and one `column-cell` per source row. A new cell
SHALL have either a plain text attribute, including empty text, or one or
more plain-text paragraphs.

#### Scenario: [SDX-MDOC-COLUMN-01] a response column compiles with inverse tracked projections

- **GIVEN** an imported rectangular table and a column operation with one cell per row
- **WHEN** the operation is compiled with an omitted, beginning or interior column index
- **THEN** clean output SHALL contain the authored cells at that boundary, with all their paragraphs, a new declared grid width, and the core primitive's neighbour-derived cell properties and table-width bookkeeping
- **AND** unaffected source cells SHALL retain their content and properties
- **AND** tracked output SHALL use the existing grid/row comparison representation, Accept All SHALL match clean output, Reject All SHALL match the source, the topology certificate SHALL pass, and emitted OOXML SHALL validate

#### Scenario: [SDX-MDOC-COLUMN-02] landscape applies to the containing section

- **GIVEN** a column operation with `landscape=true` on a table in a section with explicit page dimensions
- **WHEN** the operation is compiled
- **THEN** clean output SHALL rotate that section using the existing section-property primitive, preserving other sections and unrelated package parts
- **AND** tracked Accept All SHALL match the clean page setup and Reject All SHALL restore the source setup

#### Scenario: [SDX-MDOC-COLUMN-03] ambiguous or unsupported column requests fail before output

- **GIVEN** an invalid width/index, wrong cell count, missing edit or anchor, a non-table anchor, a merged/nested/wrapped/offset table, pending revisions, repeated column edits on one table, a mixed row/column structural edit on that table, or unsupported cell markup
- **WHEN** the source is parsed or compiled
- **THEN** it SHALL fail with a specific diagnostic and SHALL not modify the pinned source or publish partial output
- **AND** attempts to export the column as paragraph edit pairs SHALL fail explicitly instead of omitting it

- **AND** a selected rationale SHALL fail explicitly if the comparison cannot attribute an exact range; it SHALL never be placed on an unrelated revision

### Requirement: E-signature placement anchors

The creation compiler SHALL render inline `{% esign-anchor %}` content as searchable text with fixed formatting for placement on white pages. The tag SHALL accept one nonempty plain-text marker without whitespace or inline formatting.

#### Scenario: [SDX-MDOC-ESIGN-01] A signature marker survives PDF conversion

- **WHEN** a placement marker is authored immediately before a signature line on a white page
- **THEN** the generated PDF text layer contains the marker with coordinates at the line start
- **AND** the marker is invisible on the rendered page and the signature line does not visibly move

### Requirement: Inline small caps in created documents

The creation grammar SHALL admit an inline `{% smallcaps %}…{% /smallcaps %}`
tag that sets exactly its content in small capitals (`w:smallCaps`). The
generic markdocx engine SHALL render the same tag itself, passing `smallCaps`
to the theme in the inline style, and its default preset SHALL set small caps
on the runs it builds. `pull` SHALL keep the tag around edited text and SHALL
write small-caps runs of an added paragraph back as the tag.

#### Scenario: [SDX-MDOC-SMALLCAPS-01] an article title in small caps sets only the tagged text in small capitals
- **GIVEN** a paragraph holding only `{% smallcaps %}Certain Definitions{% /smallcaps %}`, and a paragraph `ARTICLE I` then a tab then `{% smallcaps %}Certain Definitions{% /smallcaps %}.` followed by body text, and a plain paragraph
- **WHEN** each source is created
- **THEN** the runs holding "Certain Definitions" SHALL carry `w:smallCaps` and read back with the same text
- **AND** every other run, including the label, the tab, the following period and the plain paragraph, SHALL carry no `w:smallCaps`
- **AND** the build SHALL pass its verification checks

#### Scenario: [SDX-MDOC-SMALLCAPS-02] small caps nests with bold, italic and underline and passes the round trip
- **GIVEN** `{% smallcaps %}` around bold and italic text, inside bold text, inside and around `{% u %}` with bold and italic together, inside another `{% smallcaps %}`, around and inside a `{% fill %}`, inside `{% literal %}`, in a heading, a list item, a table cell, a legend and a signer name, a bracket fill-in that crosses the tag boundary under `fill-ins: brackets`, and a paragraph whose only content is `{% smallcaps %}`
- **WHEN** the source is created
- **THEN** each small-caps run SHALL also keep its bold, italic, underline and highlight formatting, with `w:smallCaps` in schema order among the run properties, and adjacent runs with the same formatting SHALL merge
- **AND** a bracket fill-in SHALL stay highlighted across the boundary while only the tagged text is small caps, and legend text SHALL be small caps but never highlighted
- **AND** the paragraph whose only content is `{% smallcaps %}` SHALL be a body paragraph with that text
- **AND** the round-trip comparison SHALL pass with the small-caps text read as plain text

#### Scenario: [SDX-MDOC-SMALLCAPS-03] malformed small caps fails closed
- **GIVEN** sources with an empty `{% smallcaps %}`, a self-closing `{% smallcaps /%}`, a `{% smallcaps %}` with an attribute, a `{% smallcaps %}` on its own lines as a block, a `{% xref show="text" /%}` inside `{% smallcaps %}`, and a `{% smallcaps %}` with an attribute and a self-closing one inside a `{% tc %}` entry
- **WHEN** each is created
- **THEN** creation SHALL fail before writing any output with `INVALID_SMALL_CAPS`, `INVALID_SMALL_CAPS`, `UNSUPPORTED_CREATION_ATTRIBUTE`, `UNSUPPORTED_CREATION_TAG`, `INVALID_CROSS_REFERENCE`, `UNSUPPORTED_CREATION_ATTRIBUTE` and `INVALID_SMALL_CAPS` respectively
- **AND** a `{% smallcaps %}` holding only spaces SHALL build a small-caps run of those spaces
- **AND** a valid `{% smallcaps %}` inside a `{% tc %}` entry, and a body `{% xref show="text" /%}` whose target holds `{% smallcaps %}`, SHALL build with the small-caps runs
- **AND** a `{% smallcaps %}` in a footnote, and a `{% xref show="text" /%}` in a footnote whose target holds `{% smallcaps %}`, SHALL build (change `admit-annotation-smallcaps`)

#### Scenario: [SDX-MDOC-SMALLCAPS-04] the generic engine passes small caps to the theme and the default preset sets it
- **GIVEN** a paragraph with `{% smallcaps %}` around bold text, a soft break and a code span, and a `{% field %}` inside `{% smallcaps %}` inside `{% u %}`
- **WHEN** it is rendered with `renderMarkdocxToDocumentSpec` and the default preset
- **THEN** the runs inside the tag SHALL carry `smallCaps` with their bold and underline formatting, and runs outside it SHALL carry no `smallCaps` key
- **AND** a custom theme SHALL receive `smallCaps` in the inline style passed to its `renderText` for text inside the tag, and none outside it

#### Scenario: [SDX-MDOC-SMALLCAPS-05] pull keeps small caps on edited text and writes it back for an added paragraph
- **GIVEN** a created document with a small-caps article title, edited in Word once by rewording the title and once by adding a paragraph whose runs are plain, small caps, and small caps with bold and single underline
- **WHEN** `pull` runs on each edit
- **THEN** it SHALL report no diagnostics and a complete result
- **AND** the reworded title SHALL stay inside `{% smallcaps %}`, and the added paragraph SHALL be written as `Plain, {% smallcaps %}small{% /smallcaps %} and {% u %}{% smallcaps %}**stressed**{% /smallcaps %}{% /u %} words.`
- **AND** the pulled source SHALL build again with `w:smallCaps` on exactly those runs

### Requirement: Small caps in annotation bodies

Annotation import SHALL admit `w:smallCaps` in comment and footnote body
runs and SHALL read each run's effective small caps from the source run,
keeping it on the canonical annotation run as on (`smallcaps=true` on
`{% annotation-run %}`) or, when it is off but the run turns it off directly
or its own character style chain would turn it on outside its paragraph, as
off (`smallcaps=false`). Comment and footnote projection SHALL write it back as
`w:smallCaps`, with `w:val="0"` for off. Text that looks like a formatting
tag SHALL import as text. Creation SHALL build a footnote holding
`{% smallcaps %}` and a footnote `{% xref show="text" /%}` whose target
holds small caps.

#### Scenario: [SDX-MDOC-NOTESMALLCAPS-01] a footnote holding small caps builds with w:smallCaps on exactly the tagged text
- **GIVEN** the source `Text{% fnref id="n" /%}.` with `{% footnote id="n" %}Plain {% smallcaps %}Note{% /smallcaps %}.{% /footnote %}`, and a footnote holding a text reference to a small-caps heading and small caps nested in bold and `{% u %}`
- **WHEN** each source is created
- **THEN** creation SHALL pass its verification checks
- **AND** the footnote runs in `word/footnotes.xml` holding the tagged text SHALL carry `w:smallCaps` with the same text, and every other run, body runs included, SHALL carry none
- **AND** a no-edit `pull` of the built document SHALL report no changes and no diagnostics

#### Scenario: [SDX-MDOC-NOTESMALLCAPS-02] annotation import keeps small caps and compile writes them back
- **GIVEN** a created footnote holding small caps, and a comment whose body holds small caps alone and with bold
- **WHEN** each is imported, its Markdoc parsed, and compiled with the annotation presented as a comment and as a footnote
- **THEN** the imported run holding the small-caps text SHALL carry `smallcaps=true` and no other run SHALL
- **AND** each projection SHALL write `w:smallCaps` on exactly the small-caps runs, and re-importing it SHALL keep small caps on the same runs

#### Scenario: [SDX-MDOC-NOTESMALLCAPS-03] inherited and explicitly-off small caps round-trip and literal tag text stays text
- **GIVEN** a footnote with a run whose character style turns small caps on and a run with the same style that turns small caps off directly, a footnote whose paragraph style and run character style both set small caps (which cancel as a toggle), and a comment whose text is `See <smallcaps>Note</smallcaps> end.`
- **WHEN** the first footnote is imported, projected as a comment, re-imported, projected as a footnote and re-imported, the second footnote is imported, projected as a comment and re-imported, and the comment is imported
- **THEN** each import of the first footnote SHALL keep the style identifier and carry small caps on for the first run and off for the second, and each projection SHALL write `w:smallCaps w:val="0"` on the second run
- **AND** the second footnote's run SHALL import as off and its comment projection SHALL write `w:smallCaps w:val="0"` beside the character style
- **AND** the footnote's `tagged_text` SHALL carry no `<smallcaps>` tag
- **AND** the comment SHALL import as that text in one run without small caps

### Requirement: Footnotes in created documents

The creation grammar SHALL admit an inline `{% fnref id="…" /%}` footnote
reference and a top-level `{% footnote id="…" %}…{% /footnote %}` block holding
the note's text. The id SHALL only pair a reference with its body; notes SHALL
be numbered by reference order. `docx-markdoc create` SHALL verify footnotes in
its read-back, round-trip and PDF checks.

#### Scenario: [SDX-MDOC-FOOTNOTE-01] a reference tag and a footnote block create a numbered footnote
- **GIVEN** references in a body paragraph, a list item and a table cell, with a two-paragraph note holding bold, underlined and italic text and a one-line note holding a `{% fill %}`
- **WHEN** the source is created
- **THEN** the DOCX SHALL hold `w:footnoteReference` ids 1, 2 and 3 in reference order, and the footnote blocks SHALL leave no body paragraph
- **AND** each note paragraph SHALL carry `FootnoteText`, and its runs SHALL carry the authored bold, italic, underline and fill highlight
- **AND** the certificate SHALL pass, with a footnote read-back check and a footnote round-trip comparison of note text and reference places whose negative controls are detected
- **AND** the text mirror SHALL list each note after the body, opening with its number

#### Scenario: [SDX-MDOC-FOOTNOTE-02] notes are numbered by reference order, wherever their bodies sit
- **GIVEN** a footnote body declared before the paragraph that references it, and a second body after it that is referenced first
- **WHEN** the source is created
- **THEN** the note referenced first SHALL be number 1, whatever its id or the order of the bodies
- **AND** a source without footnotes SHALL report the footnote check's negative control as not applicable and SHALL produce no footnotes part

#### Scenario: [SDX-MDOC-FOOTNOTE-03] malformed footnotes fail closed with a code and a line
- **GIVEN** sources with a reference or body with a missing or empty id, a reference with content or inside `{% literal %}` or `{% fill %}`, an empty body, a line break or a list in a body, a reference or body inside a body, a duplicated id, a body referenced twice, a reference with no body, a body with no reference, and a body nested in a list item
- **WHEN** each is created
- **THEN** creation SHALL fail before writing any output, with `INVALID_FOOTNOTE`, `NESTED_FOOTNOTE`, `DUPLICATE_FOOTNOTE_ID`, `DUPLICATE_FOOTNOTE_REFERENCE`, `FOOTNOTE_REFERENCE_WITHOUT_BODY`, `FOOTNOTE_BODY_WITHOUT_REFERENCE` or `UNSUPPORTED_CREATION_SYNTAX`, and with the source line where the error is

#### Scenario: [SDX-MDOC-FOOTNOTE-04] the PDF word check reads each note at the foot of its reference page
- **GIVEN** PDF page texts where each page shows its footer region, its body with each footnote number joined to the word before it, and then its footnote area: the rest of a note continued from the page before, then each note that starts on the page
- **WHEN** the PDF words are compared with the source
- **THEN** the comparison SHALL pass and report each page's footnote area
- **AND** it SHALL fail when a note loses a word, a note starts on a different page from its reference (other than a note set whole on the next page, SDX-MDOC-FOOTNOTE-09), notes appear out of order, or a reference number is missing
- **AND** a reference printed in the later fragment of a table row split across pages SHALL require its note on that later page, a repeated table header SHALL be expected without its footnote number, and a page holding only the rest of a continued note SHALL pass under the footer of the content before it
- **AND** an inserted empty page, or a continuation page under another section's footer, SHALL fail
- **AND** real LibreOffice PDFs of a long note that continues onto the next page, a note that continues onto a page with no body text, a note in a repeated header row and a note in a row split across pages SHALL pass

#### Scenario: [SDX-MDOC-FOOTNOTE-07] the PDF word check accepts punctuation that pdftotext splits from a footnote number
- **GIVEN** a reference directly followed by `.`, `,`, `;`, `:` or `)` in body text and in a list item, and a footnote holding a cross-reference followed by punctuation, with PDF page texts where `pdftotext -raw` sets the punctuation after a footnote number apart as its own token (`Closing1 .`)
- **WHEN** the PDF words are compared with the source
- **THEN** the comparison SHALL pass, accepting a word that holds a footnote number broken only right after its numbers into consecutive tokens on one page, and SHALL report each such word
- **AND** the word read whole SHALL pass as before, and so SHALL a justified line exported without space glyphs that ends in such a broken word, when the layout text shows its spaces
- **AND** source text or footer text that merely looks like a split reference (`Closing1 .` written out, before or after the reference) SHALL be compared as written: it SHALL pass printed as written and SHALL fail printed joined, and a written-out `Closing1.` printed apart SHALL fail
- **AND** it SHALL fail when the punctuation after a reference is dropped, changed, doubled or moved before the number, when the break is not right after a footnote number, when the number is lost, or when the punctuation after a cross-reference in a footnote is dropped
- **AND** a real LibreOffice PDF of references followed by each of those marks SHALL pass

#### Scenario: [SDX-MDOC-FOOTNOTE-09] the PDF word check accepts a note set whole on the page after its reference
- **GIVEN** PDF page texts where LibreOffice sets a note whose reference is in the last lines of a page whole on the next page, after the rest of any note continued onto that page and before the notes referenced there (Word keeps at least the note's first line on the reference's page)
- **WHEN** the PDF words are compared with the source
- **THEN** the comparison SHALL pass and list the note as deferred, with its number, its reference's page and the page it is set on, in the certificate's `knownGenerated.deferredNotes`, and the CLI summary SHALL name it
- **AND** it SHALL fail when the note starts two or more pages after its reference, starts on a page before its reference, starts on the next page and runs on past it, comes after a note referenced on that page, or has a changed word
- **AND** a page holding nothing but such a note, as at the end of a document, SHALL pass under the footer and page numbering of the content before it, and SHALL fail under another footer or where its page number would start the next section (as SHALL a page holding only the rest of a continued note)
- **AND** a reference the page-break model finds at the top of a page SHALL count as printed on that page, so its note SHALL fail two pages later, and that page SHALL take its section's page numbering
- **AND** when every word matches but a note is out of place, the `CREATION_PDF_WORDS_MISMATCH` message SHALL count the notes out of place, each once, apart from notes whose text stops matching, and name the first note and its reason, not a word
- **AND** a real LibreOffice PDF of sixty long paragraphs, each ending in a reference to a long note, SHALL pass and list each note set on the page after its reference

#### Scenario: [SDX-MDOC-FOOTNOTE-10] the PDF word check rejoins a note word LibreOffice wraps inside the foot area
- **GIVEN** PDF page texts where LibreOffice wraps a note word inside a page's footnote area right after its hyphen (`Fully-` ending one raw line, `Diluted` starting the next, for `Fully-Diluted`) or right before an opening parenthesis (`8.01(a)` then `(i)`, for `8.01(a)(i)`)
- **WHEN** the PDF words are compared with the source
- **THEN** the comparison SHALL pass, read each note from its page's foot area as before, list each rejoined word in `knownGenerated.wrappedHyphens`, and keep reading the notes after it from their pages' foot areas
- **AND** when a page's last body words spell the words its continued area opens with, exactly or wrapped, the comparison SHALL pass with those words read as body words, where reading the areas with no join, or one or two pages' areas at another start that opens a raw line (or empty), within 16 readings, suffices; a page holding only such body words SHALL pass, also when a later page's continuation holds a real wrap
- **AND** because `pdftotext -raw` shows no gap between paragraphs, a note word split across two of its paragraphs right after a dash SHALL read as a wrap, as in the body; the note's paragraphs are checked against the source in the DOCX
- **AND** a body word wrapped across a page break SHALL still be rejoined when a blank line or a space sets the first page's footnote area apart from the body's last line
- **AND** it SHALL fail when the word after the wrap is changed, when the piece before it is followed by a space before its line end or sits mid-line, when the piece after it follows a blank raw line or a space at the start of its raw line, when the pieces spell a word the note does not hold, when the note has a space where the PDF shows a wrapped hyphen, when a wrapped piece is lost, or when the word wraps from one page's foot area onto the next page's
- **AND** real LibreOffice PDFs of a note wrapped at its hyphen, of the same note with a space for the hyphen, and of the same note not wrapped at the hyphen SHALL pass, and the wrapped one SHALL fail with `CREATION_PDF_WORDS_MISMATCH` when the word after the wrap is changed in its text layer

#### Scenario: [SDX-MDOC-FOOTNOTE-11] the PDF word check reads the foot areas on after a note paragraph LibreOffice dropped
- **GIVEN** PDF page texts where LibreOffice left one paragraph of a note (its first, a middle one or its last, also where the note runs on to the next page) out of the page foot areas
- **WHEN** the PDF words are compared with the source
- **THEN** the comparison SHALL fail and report, under `footnoteMismatches`, that paragraph's words as not in the page foot areas, by note and by the page where the note words before it were found, and nothing else
- **AND** it SHALL keep reading every later note from its page's foot area, so the body words align (`alignment: complete`) and none is reported missing or extra
- **AND** a changed word in a later note SHALL still be reported, as the word lost and the word in its place; a note dropped entirely, with no deferral to the next page, SHALL still be reported whole, on the page of its reference; a body line that spells the opening words of the lost paragraph SHALL stay an extra body word; and a body too different to align SHALL still be `over-budget`, also when a body line before it spells the start of a note and the lost paragraph is longer than the edit budget
- **AND** a short note with a changed word after the lost paragraph SHALL be reported as the word lost and the word in its place, and an extra token after a note read whole SHALL be reported against that note
- **AND** a page holding nothing but the rest of a note that lost a paragraph SHALL be read as a foot area
- **AND** when a note's number and opening words are printed twice on a page (in the body, or in the note's own later paragraph), the area SHALL open at the printing whose reading explains more of the words
- **AND** a real LibreOffice PDF that lost a note paragraph SHALL refuse with `CREATION_PDF_WORDS_MISMATCH` naming the note, and under `--pdf-words warn` SHALL publish with that paragraph listed in the warning and every contents page number cached and verified

#### Scenario: [SDX-MDOC-FOOTNOTE-08] every footnote reference in the source is placed in the DOCX
- **GIVEN** a source with footnote references, and the same source built through a lowering that drops a reference and its note and projects the loss consistently
- **WHEN** each is verified
- **THEN** the footnote check SHALL count every `{% fnref /%}` in the source's syntax tree, found without the text walker or the lowering, and SHALL require the text walker to reach each of them and the DOCX body to place one `w:footnoteReference` for each
- **AND** the first SHALL pass, with a negative control that drops one placed reference and is detected; a source without references SHALL report that control as not applicable
- **AND** the dropped reference SHALL fail the build although the read-back comparison with the lowering's own projection passes
- **AND** the CLI summary SHALL report the notes and references, `footnotes ok (N notes, M references; negative controls ok)`

#### Scenario: [SDX-MDOC-FOOTNOTE-05] created footnotes survive import and compile
- **GIVEN** a created document with footnotes
- **WHEN** it is imported to Markdoc and compiled back, preserving annotations
- **THEN** the import SHALL hold one footnote annotation per note
- **AND** the compiled document's footnotes SHALL have the same numbers, paragraph text, formatting and `FootnoteText` styles as the created document's
- **AND** import SHALL admit the `w:bCs` and `w:iCs` twins on text without complex-script characters, and SHALL fail closed with `ANNOTATION_IMPORT_UNSUPPORTED` when the text holds Hebrew, Arabic, Indic, Thai or other complex-script characters

#### Scenario: [SDX-MDOC-FOOTNOTE-06] the round trip checks where each reference sits against the source
- **GIVEN** a created document, and the same source built through a lowering that moves a reference and projects the moved place consistently: within its paragraph, into another paragraph or table cell with the same text, or across a literal `‸` in the text; and two notes with the same text whose references are moved together
- **WHEN** each is verified
- **THEN** the round trip SHALL compare, in reference order and field by field, the place of each reference taken from the source (which non-empty body paragraph holds it, counted independently on each side, and the text before and after it) with the place of each imported footnote anchor, with negative controls that move one reference within its paragraph and to a neighbouring paragraph
- **AND** the moved references SHALL fail the build even though the read-back check, which compares with the lowering's own projection, passes

### Requirement: Cross-references in created documents

The creation grammar SHALL admit a `{% #id %}` annotation on a heading or list
item and an inline self-closing `{% xref to="id" /%}` tag with optional
`number="full" | "paragraph"` and `format="section"`. An id SHALL become a
bookmark on its paragraph. An xref SHALL become a REF field to a numbered list
item, showing the number Word shows. `docx-markdoc create` SHALL verify each
reference's number in its read-back, round-trip and PDF checks.

#### Scenario: [SDX-MDOC-XREF-01] ids and xref tags create bookmarks and REF fields with the numbers Word shows
- **GIVEN** a source with ids on a heading and on nested list items, and xrefs in both number forms, with `format="section"`, in a body paragraph, a table cell and a footnote
- **WHEN** the source is created
- **THEN** each id SHALL be a bookmark on its paragraph, named with hyphens mapped to underscores
- **AND** each xref SHALL be a ` REF <name> \w \h ` or ` REF <name> \n \h ` field whose cached result is the number Word shows (`2(a)(i)`, `(i)`, `2`)
- **AND** `format="section"` SHALL write `Section ` as literal text before the field
- **AND** the read-back SHALL read each field as its cached result and record where it sits, its instruction and each bookmark's paragraph, and the certificate SHALL pass, with a cross-reference check whose negative controls are detected
- **AND** a list's 28th nested item SHALL be referenced as `(bb)`
- **AND** a source without ids or xrefs SHALL produce no bookmark

#### Scenario: [SDX-MDOC-XREF-02] malformed ids and cross-references fail closed with a code and a line
- **GIVEN** sources with an xref to an unknown id, a number xref to an unnumbered heading or to a bullet item, a duplicated id, an id that is not kebab-case, an id on a plain paragraph, an unknown `number` or `format`, an xref with content or without `to`, and an xref inside `{% fill %}` or `{% literal %}`
- **WHEN** each is created
- **THEN** creation SHALL fail before writing any output, with `XREF_UNKNOWN_ID`, `XREF_TARGET_NOT_NUMBERED`, `DUPLICATE_ID`, `INVALID_ID`, `ID_PLACEMENT` or `INVALID_CROSS_REFERENCE`, and with the source line where the error is
- **AND** the message for an unknown id SHALL name the id
- **AND** a source holding a C0 control character other than tab, line feed or carriage return SHALL fail with `INVALID_CHARACTER` and its line

#### Scenario: [SDX-MDOC-XREF-03] verification checks each cross-reference's number and destination against the source
- **GIVEN** a created document, and the same source built through lowerings that point a reference at the wrong item, at another item showing the same number, change its number switch where both forms show the same number, move a bookmark to another paragraph, or move the field onto an equal literal number elsewhere
- **WHEN** each is verified
- **THEN** the first SHALL pass
- **AND** a wrong number SHALL pass the read-back check but fail the round trip, which numbers the targets from the source
- **AND** each of the others SHALL fail the cross-reference check, which compares every REF instruction and where it sits (story, paragraph and the text either side) with the `{% xref /%}` it came from, and every named bookmark's paragraph with the item marked with that id, although the document's text is unchanged
- **AND** a target item that holds a footnote reference SHALL compare by its text without the note
- **AND** every xref tag in the source's syntax tree SHALL be counted, so a tag the source text walker never reached would fail the build; a tag after a signer's name, which the signature block never rendered, SHALL be refused with `INVALID_SIGNER` before anything is built

#### Scenario: [SDX-MDOC-XREF-04] the PDF checks expect the number as LibreOffice renders it
- **GIVEN** a source with full-context references to nested list items
- **WHEN** its PDF expectations are projected
- **THEN** the word check and the required-text needles SHALL expect LibreOffice's form, which keeps the period of `1.` before `(` (`2.(a)(i)`), while the DOCX checks expect Word's form (`2(a)(i)`)
- **AND** a real LibreOffice PDF of the source SHALL pass the PDF checks

#### Scenario: [SDX-MDOC-XREF-05] cross-references survive import and compile as REF fields
- **GIVEN** a created document with cross-references in the body and a footnote
- **WHEN** it is imported to Markdoc and compiled back, preserving annotations
- **THEN** each reference SHALL import as an `{% xref %}` tag over its number text, and `format="section"` SHALL stay literal text before it
- **AND** the footnote SHALL keep its text and its REF field, and the body SHALL keep every field's instruction
- **AND** a footnote holding a field other than REF, an unbalanced field, a second separator or instruction text in a field's result SHALL fail closed with `ANNOTATION_IMPORT_UNSUPPORTED`

#### Scenario: [SDX-MDOC-XREF-06] the CLI summary reports the cross-reference check
- **GIVEN** sources with several cross-references, with a single cross-reference target, and with none
- **WHEN** each is created through the CLI
- **THEN** the summary SHALL report `cross-references ok (N references; negative controls ok)` after the footnotes entry
- **AND** a negative control that is not applicable (no other target to point a reference at) SHALL be named as not applicable, never counted as ok
- **AND** a source without cross-references SHALL have no cross-references entry

### Requirement: Text cross-references in created documents

The creation grammar SHALL admit `show="number" | "text"` on `{% xref /%}`.
`show="number"` is the default. `{% xref to="id" show="text" /%}` SHALL
become a REF field with no number switch, showing the text of the heading or
list item marked `{% #id %}`, numbered or not: its text without its number
and without footnote reference marks, with the target's own formatting.
`show="text"` SHALL take neither `number` nor `format`, and SHALL not sit
inside bold, italic or underline. `docx-markdoc create` SHALL verify each
text reference against text the oracle reads from the source.

#### Scenario: [SDX-MDOC-XREFTEXT-01] show="text" cross-references show the target text without its number or footnote marks
- **GIVEN** a source with `heading-numbers: legal` and text references, in the body, a table cell and a footnote, to an Article, a Section holding a footnote reference and a fill, a clause holding an italic word, and a bullet item, beside number references
- **WHEN** the source is created
- **THEN** each text reference SHALL be a ` REF <name> \h ` field that reads back as its target's text, without "ARTICLE I", "Section 1.01" or a list label, and without footnote marks, and a fill SHALL keep its brackets
- **AND** its cached result SHALL keep the target's run formatting (the italic word, the highlighted fill)
- **AND** the certificate SHALL pass, with a cross-reference check that counts 8 text references and detects every negative control, the text-extent control included

#### Scenario: [SDX-MDOC-XREFTEXT-02] malformed text cross-references fail closed with a code and a line
- **GIVEN** sources with `show="page"`, `show="text"` with `number` or `format`, a text reference inside bold, italic or `{% u %}`, a text reference to an unknown id, and text targets holding an xref or a line break
- **WHEN** each is created
- **THEN** creation SHALL fail with `INVALID_CROSS_REFERENCE`, `XREF_UNKNOWN_ID` or `XREF_TEXT_TARGET_UNSUPPORTED` and the line of the reference
- **AND** a text reference to an unnumbered heading or a bullet item SHALL be created, while a number reference to one still fails with `XREF_TARGET_NOT_NUMBERED`

#### Scenario: [SDX-MDOC-XREFTEXT-03] verification checks each text cross-reference's instruction, target and bookmarked text
- **GIVEN** lowerings that point a text reference at another heading, turn it into a number reference, or point it at a heading with the same text
- **WHEN** each is verified
- **THEN** a reference retargeted to a different text SHALL pass the read-back check but fail the round trip, which reads the target's text from the source
- **AND** each SHALL fail the cross-reference check on its instruction, although a same-text twin leaves every paragraph's text unchanged
- **AND** with only same-text targets the retargeting control SHALL be not applicable, while the text-extent control, which shortens a bookmark by one character, SHALL be detected

#### Scenario: [SDX-MDOC-XREFTEXT-04] the CLI summary counts text cross-references
- **GIVEN** sources with number and text references, with number references only, and with a single text reference
- **WHEN** each is created through the CLI
- **THEN** the summary SHALL read `cross-references ok (12 references: 4 number, 8 text; negative controls ok)` for the first
- **AND** a source with number references only SHALL keep the summary it had before, without a text-extent control

#### Scenario: [SDX-MDOC-XREFTEXT-05] text cross-references import as xref tags and the PDF checks expect the same text
- **GIVEN** a created document with text references
- **WHEN** it is imported, compiled back, and its PDF expectations are projected for LibreOffice
- **THEN** each text reference SHALL import as an `{% xref show="text" %}` tag over its text, and compile SHALL write the same ` REF <name> \h ` field back
- **AND** the LibreOffice projection SHALL expect the same text as Word's, adding a period after a leading number only for full-context number references

#### Scenario: [SDX-MDOC-XREFTEXT-06] a real LibreOffice PDF of text cross-references passes the PDF checks
- **GIVEN** the source of SDX-MDOC-XREFTEXT-01
- **WHEN** it is created with `--require-pdf`
- **THEN** the PDF SHALL render and pass the word check

### Requirement: Relative cross-references in created documents

The creation grammar SHALL admit `number="relative"` on `{% xref /%}`. It
SHALL become a REF field with the `\r` switch, showing the target's number
relative to where the xref sits, as Word shows it. `number="relative"` SHALL
take no `format`. `docx-markdoc create` SHALL fail closed, with a code and a
line, where LibreOffice would number the field differently from Word or
Word's result is not measured, and SHALL verify each relative reference
against a number the oracle reads from the source and the xref's place.

#### Scenario: [SDX-MDOC-XREFREL-01] number="relative" cross-references show the numbers Word shows from where they sit
- **GIVEN** the two created sources recorded in the #1258 oracle evidence: one with `heading-numbers: legal` and relative references from another Article, the same Section, a sibling clause, the target itself, a heading's paragraph, a table cell, a footnote and a preface list, and one of plain ordered lists
- **WHEN** each source is created
- **THEN** the certificate SHALL pass, and each field's cached result SHALL equal the result Word showed after updating fields
- **AND** the cross-reference check SHALL count every reference as relative and detect every negative control, the relative-context control included

#### Scenario: [SDX-MDOC-XREFREL-02] relative cross-references follow a Section inserted in Word as create numbers it
- **GIVEN** Word's after-update results once a Heading 2 paragraph was inserted before a Section, and between a reference and its target's clauses
- **WHEN** the source with the same Section added is created
- **THEN** each field's cached result SHALL equal Word's result after the insertion

#### Scenario: [SDX-MDOC-XREFREL-03] relative cross-references Word and LibreOffice would number differently fail closed with a code and a line
- **GIVEN** relative references after a restarted list or another list, to a clause directly under an Article from outside that Article's clauses, with `format`, with `show="text"`, and to a bullet item
- **WHEN** each is created
- **THEN** creation SHALL fail with `XREF_RELATIVE_ACROSS_LISTS`, `XREF_FULL_NUMBER_UNDER_ARTICLE`, `INVALID_CROSS_REFERENCE` or `XREF_TARGET_NOT_NUMBERED` and the line of the reference
- **AND** relative references before every list, in a continuing list, in a footnote, or after the next heading SHALL be created

#### Scenario: [SDX-MDOC-XREFREL-04] verification checks each relative cross-reference against the number the oracle reads from where it sits
- **GIVEN** a lowering that writes a relative reference as a full-context one and projects its number consistently
- **WHEN** it is verified
- **THEN** the read-back SHALL pass but the round trip and the cross-reference check SHALL fail on the instruction
- **AND** with every relative reference showing its full number the relative-context control SHALL be not applicable

#### Scenario: [SDX-MDOC-XREFREL-05] the CLI summary counts relative cross-references and the PDF checks expect LibreOffice numbers
- **GIVEN** a source with a number, a relative and a text reference, and the plain-list source
- **WHEN** they are created and projected for LibreOffice
- **THEN** the summary SHALL read `cross-references ok (3 references: 1 number, 1 relative, 1 text; negative controls ok)`
- **AND** a relative number that keeps level 0 SHALL be expected as `2.(b)` in the PDF, and one that drops it as `(b)`

#### Scenario: [SDX-MDOC-XREFREL-06] a real LibreOffice PDF of relative cross-references passes the PDF checks
- **GIVEN** the two recorded created sources
- **WHEN** each is created with `--require-pdf`
- **THEN** the PDF render and the PDF word check SHALL pass

#### Scenario: [SDX-MDOC-XREFREL-07] relative cross-references in or after clauses directly under an Article show the numbers Word shows
- **GIVEN** `heading-numbers: legal` clauses directly under an Article, which show the Section level at its start value, holding and followed by relative references to a clause of an earlier Section, to their Article, and to those clauses themselves
- **WHEN** the source is created
- **THEN** the certificate SHALL pass, and each cached result SHALL be the number Word shows per the #1284 oracle evidence (the start-value Section level compared at its value: `(a)`, `(a)(i)` among the Article's clauses; `Section 1.01(a)` and `ARTICLE II` elsewhere)
- **AND** a relative reference to such a clause from another Article SHALL still fail with `XREF_FULL_NUMBER_UNDER_ARTICLE`, because there Word shows `ARTICLE II(a)` and LibreOffice `Section 2.01(a)`

### Requirement: Cross-references in imported documents

Import SHALL restore a REF field whose bookmark marks one paragraph, in a body
paragraph, a table cell, a footnote or a comment, as an inline
`{% xref %}…{% /xref %}` tag over the field's cached result: ` REF <name> \w \h `
as the full number, ` REF <name> \n \h ` as `number="paragraph"`,
` REF <name> \r \h ` as `number="relative"`, and ` REF <name> \h ` as
`show="text"`, with `hyperlink=false` for a field without `\h`. The tag SHALL name its target by `to="id"` where the bookmark name maps
back to one kebab-case id, and by `bookmark="name"` otherwise. A REF field
the dialect cannot carry SHALL stay text and be reported with a reason, and
compile SHALL refuse to rewrite a paragraph or note that holds one. Compile
SHALL write each tag back as the source's field, with the same instruction,
bookmark and target, SHALL admit edits to the text around a reference only,
and SHALL fail closed with a specific code on any tag that disagrees with the
source or that it cannot write.

#### Scenario: [SDX-MDOC-XREFIMPORT-01] import restores each REF field as an xref tag and compile writes the same fields back
- **GIVEN** a created agreement with `heading-numbers: legal` and full, paragraph and text references in body paragraphs, a table cell and a footnote
- **WHEN** it is imported and compiled back unedited, preserving annotations
- **THEN** each of the seven fields SHALL import as an `{% xref %}` tag over its cached result, and the parsed scaffold SHALL record each reference's offsets, text and form
- **AND** the compiled document SHALL hold the same REF fields, with the same instructions and results, in the body and the footnote, and the same bookmarks on the same paragraphs
- **AND** importing the compiled document SHALL give the same tags

#### Scenario: [SDX-MDOC-XREFIMPORT-02] an edit beside cross-references changes the text around each field and keeps the field
- **GIVEN** the imported agreement, with edits that add words before, between and after references, at the very start of a paragraph that opens with one, and in the table cell holding only one
- **WHEN** it is compiled
- **THEN** the certificate SHALL pass, and the clean document SHALL hold the source's fields, with the same instructions and results, in the edited paragraphs
- **AND** the tracked document's inserted words SHALL sit outside every field result
- **AND** the clean document SHALL import again with the references in the edited paragraphs
- **AND** an edit of a paragraph whose REF field marker shares its run with text outside the field SHALL fail with `XREF_EDIT_UNSUPPORTED` (reason `shared-marker-run`), while the paragraph left unedited SHALL compile

#### Scenario: [SDX-MDOC-XREFIMPORT-03] the tag names its target by id where the bookmark name maps back, and by the bookmark name otherwise
- **GIVEN** fields naming a kebab-case id's bookmark, Word's hidden `_Ref…` bookmark (one without `\h`), and the shortened, hashed bookmark of a long id
- **WHEN** they are imported and compiled
- **THEN** the first SHALL import as `to="id"`, the others as `bookmark="name"`, and the one without `\h` with `hyperlink=false`
- **AND** a name that is not kebab-case mapped to underscores, or that ends in a hash, SHALL never map back to an id
- **AND** compile SHALL write each field back with its instruction, and `to="id"` and `bookmark="name"` SHALL denote the same reference

#### Scenario: [SDX-MDOC-XREFIMPORT-04] a REF field the dialect cannot carry stays text, and compile refuses to rewrite it
- **GIVEN** copies of the created agreement whose REF field has a `\p` or `\* MERGEFORMAT` switch or two number switches (`\w \n`, `\r \w`), names a missing or a repeated bookmark, nests a field, holds a tracked insertion or a tab, or has an empty result or none
- **WHEN** each is imported and compiled, unedited and with an edit to the field's paragraph
- **THEN** import SHALL keep the field as text and report it in `crossReferences.keptAsText` with its reason
- **AND** an unedited compile SHALL keep the field as it is, and an edit of its paragraph SHALL fail with `XREF_SOURCE_UNSUPPORTED` naming the reason
- **AND** a source whose REF field sits in its own tracked deletion SHALL compile unedited
- **AND** such a field in a footnote SHALL fail with `XREF_SOURCE_UNSUPPORTED` even unedited, a non-REF field in a footnote SHALL still fail import with `ANNOTATION_IMPORT_UNSUPPORTED`, and a reference unlinked to plain text SHALL import as text

#### Scenario: [SDX-MDOC-XREFIMPORT-05] compile fails closed on xref tags that disagree with the source or that it cannot write
- **GIVEN** the imported agreement with a tag retargeted, switched to another form or removed; an edit that retypes, drops or adds a reference or formats runs beside one; a reference in an inserted or a header paragraph; malformed tags; a note reference to no bookmark; and the deletion of a referenced paragraph
- **WHEN** each is compiled
- **THEN** compile SHALL fail with `XREF_DRIFT`, `XREF_EDIT_UNSUPPORTED`, `INVALID_MARKDOC` (`XREF_UNSUPPORTED_LOCATION`, `INVALID_CROSS_REFERENCE`) or `XREF_TARGET_MISSING` respectively, before writing output

#### Scenario: [SDX-MDOC-XREFIMPORT-06] a document Word edited and updated fields in imports with live references, and compile keeps each field
- **GIVEN** the created agreement after Word 16.114.3 inserted a clause before a referenced one, updated every field and saved (`scripts/oracle/word/evidence/issue-1260-word-16.114.json`)
- **WHEN** the saved copy is imported and compiled with an edit beside a reference
- **THEN** the results `create` cached SHALL equal Word's results for the unedited document
- **AND** every field SHALL import as a tag over the renumbered result Word wrote (`Section 1.01(c)`), with none kept as text
- **AND** the compiled document SHALL hold every field with its instruction and result, and every bookmark on its paragraph

#### Scenario: [SDX-MDOC-XREFIMPORT-07] relative references import as number="relative" beside full and text references, and compile keeps each field
- **GIVEN** the legal-headings source of `scripts/oracle/word/evidence/issue-1258-word-16.114.json`, with relative references in clauses, a table cell and a footnote, and a paragraph holding a full, a text and a relative reference to the same Section's clause
- **WHEN** it is created, imported, and compiled with edits beside references
- **THEN** every REF field SHALL be restored, each ` REF <name> \r \h ` as `number="relative"` over its cached result (`(b)` inside the target's Section, `Section 2.02(b)` elsewhere)
- **AND** the compiled document SHALL hold every field with its instruction and result, the footnote's ` REF adjustment_b \r \h ` included, and every bookmark on its paragraph
- **AND** the compiled document SHALL import again with the same relative tags

### Requirement: Document properties of created documents

The creation frontmatter SHALL admit `modified` (`YYYY-MM-DD` or a UTC ISO
timestamp, not earlier than `date`), `last-modified-by` (text) and
`application` (text, or `none`). `author` SHALL remain the `dc:creator`.
`modified` SHALL be written as `dcterms:modified` in place of `date`;
`last-modified-by` as `cp:lastModifiedBy`; `application` as the
`Application` element of `docProps/app.xml`, which `application: none`
SHALL leave out. Without `application`, `Application` SHALL be `safe-docx`,
and a source without the new keys SHALL build the bytes it built before.
Building SHALL stay deterministic: the same source SHALL build the same
bytes.

The build SHALL verify the properties: `checks.properties` SHALL read them
back from the DOCX and compare them with the values read straight from the
source's frontmatter (never from the lowering), with a negative control that
changes the expected `Application`. A mismatch SHALL fail the build with
`CREATION_VERIFICATION_FAILED`. The CLI summary SHALL name the document
dates and, when the frontmatter has no `date`, SHALL say that both dates are
the fixed default 2006-01-01T00:00:00Z.

#### Scenario: [SDX-MDOC-DOCPROPS-01] frontmatter chooses the modified date, last author and application
- **GIVEN** a source with `author`, `date`, a later `modified`, `last-modified-by` and `application: Acme Drafting`, and the same source with `application: none`
- **WHEN** each is created twice
- **THEN** the first DOCX SHALL carry `dc:creator`, `dcterms:created`, `dcterms:modified`, `cp:lastModifiedBy` and `Application` with those values
- **AND** the second DOCX SHALL have no `Application` element
- **AND** each source SHALL build byte-identical DOCX files on both runs

#### Scenario: [SDX-MDOC-DOCPROPS-02] the properties are read back with a negative control and the 2006 default is reported
- **GIVEN** a source without `date` or the new keys
- **WHEN** it is created through the CLI
- **THEN** `checks.properties` SHALL pass with its negative control detected, and record created and modified 2006-01-01T00:00:00Z and `Application` `safe-docx`
- **AND** the summary SHALL say that the created and modified dates are 2006-01-01T00:00:00Z because the frontmatter has no `date`
- **AND** a lowering transformed to write a different `Application` SHALL fail with `CREATION_VERIFICATION_FAILED`

#### Scenario: [SDX-MDOC-DOCPROPS-03] invalid property keys are refused
- **WHEN** the frontmatter has a `modified` that is not a date or is earlier than `date`, or an empty `application` or `last-modified-by`
- **THEN** creation SHALL fail with `UNSUPPORTED_CREATION_FRONTMATTER` before anything is written

### Requirement: Run-in legal numbering in created documents

The creation grammar SHALL admit a top-level block tag
`{% run-in-paragraph level="…" heading="…" %}…{% /run-in-paragraph %}`, in its
self-closing, one-line or block form, holding at most one paragraph of body
text. `level` SHALL be `article`, `section`, `clause` or `subclause`;
`heading` SHALL be one line of text, required for an article and a section.
Each tag SHALL become one `BodyText` paragraph numbered through its own
`w:numPr` at that level of one multilevel definition: `%1.` (decimal),
`%1.%2` (the section zero-padded), `(%3)` (lower letter) and `(%4)` (lower
Roman), each followed by a space, so Word restarts each level under the
level above it. The paragraph's text SHALL be its heading (bold for an
article, underlined below it), a period unless the heading ends in
`.`, `:`, `;`, `?` or `!`, a space, and the body text. A run-in article SHALL
keep with the next paragraph.

A level SHALL need the level above it since the last paragraph of that level:
a section an article, a clause a section of the current article, a subclause
a clause of the current section; otherwise the source SHALL fail with
`RUN_IN_SKIPS_LEVEL`. Run-in paragraphs SHALL NOT be combined with
frontmatter `heading-numbers` (`RUN_IN_WITH_HEADING_NUMBERS`).

A `{% #id %}` on the tag SHALL make it a cross-reference target. A full
`{% xref %}` SHALL show "2" for an article, "2.01" for a section, "2.01(a)"
for a clause and "2.01(a)(i)" for a subclause, and `number="paragraph"` the
level's own number ("2", "2.01", "(a)", "(i)"), each as a REF field whose
cached result is that number; `format="section"` SHALL put "Section " before
it. A text or relative reference to a run-in paragraph SHALL fail with
`XREF_RUN_IN_FORM_UNSUPPORTED`. The source oracle SHALL derive every label
and reference number from the source alone, and the read-back, round-trip,
cross-reference and PDF checks SHALL compare them with the DOCX.

#### Scenario: [SDX-MDOC-RUNIN-01] run-in paragraphs are numbered by a real multilevel list with their heading inline
- **GIVEN** a source with two run-in articles, sections under each, a clause and a subclause, each with a heading or body text
- **WHEN** it is created
- **THEN** each paragraph SHALL carry `w:numPr` at its level of one abstract definition whose levels are `%1.`, `%1.%2` (decimalZero), `(%3)` and `(%4)`, and docx-core's label computation SHALL label them "1.", "1.01", "(a)", "(i)", "2.", "2.01"
- **AND** each paragraph's text SHALL be its formatted heading, its period, and its body text, the article's heading bold and the others underlined
- **AND** every check SHALL pass, the emitted document SHALL validate against the transitional schema, and a source without the tag SHALL build as before

#### Scenario: [SDX-MDOC-RUNIN-02] cross-references to run-in paragraphs show the full number Word shows
- **GIVEN** xrefs to a run-in article, section, clause and subclause in full, with `format="section"`, and as paragraph numbers
- **WHEN** the source is created
- **THEN** the REF fields SHALL carry `\w` or `\n` and the cached results "1", "Section 1.01", "1.01(a)", "Section 1.01(a)(i)", "(a)" and "1.01" as the source oracle expects
- **AND** a lowering whose numbering starts the sections at 2 SHALL fail the build, and a DOCX whose cached REF result is edited to a stale number SHALL fail the cross-reference check

#### Scenario: [SDX-MDOC-RUNIN-03] run-in sources that readers would number differently fail closed
- **GIVEN** a section before any article, a clause directly under an article, a subclause directly under a section, run-in paragraphs with `heading-numbers: legal`, a section without a heading, an unknown level, two paragraphs in one tag, and text and relative xrefs to a run-in paragraph
- **WHEN** each is created
- **THEN** each SHALL fail with `RUN_IN_SKIPS_LEVEL`, `RUN_IN_WITH_HEADING_NUMBERS`, `INVALID_RUN_IN_PARAGRAPH` or `XREF_RUN_IN_FORM_UNSUPPORTED` and a source line

### Requirement: Table of contents in created documents

The creation grammar SHALL admit one top-level `{% toc /%}` and an inline
`{% tc level=N %}…{% /tc %}` (N 1, 2 or 3) whose plain, bold, italic or
underlined content shows where it sits and is also a table-of-contents
entry. With a `{% toc /%}`, every `##` and `###` heading SHALL carry a TC
entry at level 1 or 2 whose text is its label and text with
`heading-numbers: legal` ("ARTICLE II Remedies") and its text otherwise, and
every run-in article and section a TC entry at level 1 or 2 whose text is its
number and heading ("2.01 Engagement"). `{% tc %}` entries SHALL be written
whether or not the document has a table of contents.

The `{% toc /%}` SHALL become a TOC field `TOC \f \l "1-3" \n` whose cached
result is written: one paragraph per TC entry in document order, in the
`toc 1` to `toc 3` style of its level, holding the entry's text, which is
what Word and LibreOffice list when they update the field. A table of
contents with no entry SHALL fail with `TOC_WITHOUT_ENTRIES`, a second one
with `DUPLICATE_TOC`, and an entry text holding a cross-reference, double
quote or backslash with `TOC_ENTRY_TEXT_UNSUPPORTED` or `INVALID_TOC_ENTRY`.

The read-back SHALL read the TOC field's cached result as its paragraphs'
text and a TC field as nothing. The source oracle SHALL derive the entries
from the source alone. A `tableOfContents` check SHALL hold the TOC
instruction and each cached paragraph's text and style to the document's TC
entries, with a negative control, so a stale cached result fails the build.

#### Scenario: [SDX-MDOC-TOC-01] a toc tag writes a table of contents with its entries before fields are updated
- **GIVEN** a source with a `{% toc /%}`, run-in articles and sections, and a `{% tc level=1 %}` entry in a body paragraph
- **WHEN** it is created
- **THEN** the TOC field SHALL span one paragraph per entry, "1. Services", "1.01 Engagement", …, each in its `toc n` style, and each heading paragraph SHALL carry its TC entry after its bookmark
- **AND** the `{% tc %}` content SHALL show in its paragraph and list in the table of contents
- **AND** the read-back, round trip, PDF and `tableOfContents` checks SHALL pass

#### Scenario: [SDX-MDOC-TOC-02] numbered and unnumbered headings list in the table of contents
- **GIVEN** a source with `heading-numbers: legal` headings and a `{% toc /%}`, and a source with unnumbered `##` and `###` headings and a `{% toc /%}`
- **WHEN** each is created
- **THEN** the first SHALL list "ARTICLE I …" and "Section 1.01 …" and the second the heading texts at levels 1 and 2
- **AND** a text cross-reference to a heading SHALL still show only the heading's text

#### Scenario: [SDX-MDOC-TOC-03] a stale or malformed table of contents fails closed
- **GIVEN** a created DOCX whose cached table-of-contents entry is edited, a toc without entries, two toc tags, a tc without a level, and a heading listed in a table of contents that holds a double quote
- **WHEN** each is checked or created
- **THEN** the edited DOCX SHALL fail the `tableOfContents` check naming the entry, and each source SHALL fail with its code and line

### Requirement: Roman page numbers and page-number restarts in created documents

`page-number-format` SHALL admit `lower-roman` and `upper-roman`, which show
the page number alone in that numeral, and `{% section %}` SHALL admit
`page-number-start`, a whole number from 1 to 9999. Each section SHALL carry
`w:pgNumType` with `w:fmt` `lowerRoman` or `upperRoman` when the footer it
shows (declared or inherited) is roman, and `w:start` when it declares a
start; a decimal section that numbers on SHALL carry none. A `pageNumbering`
check SHALL hold each section's `w:pgNumType` to the source, with a negative
control, and the PDF check SHALL expect each page's number in its section's
numerals.

#### Scenario: [SDX-MDOC-TOC-04] a roman front-matter section and a body restarting at 1
- **GIVEN** a source whose frontmatter footer is `page-number-format: lower-roman` and whose `{% section page-numbers=true page-number-start=1 /%}` starts the body
- **WHEN** it is created
- **THEN** the first section SHALL carry `w:pgNumType w:fmt="lowerRoman"` and the second `w:start="1"`, the footers SHALL read back as page fields, and the `pageNumbering` check SHALL pass with its negative control detected
- **AND** an invalid `page-number-start` SHALL fail with `INVALID_SECTION`

### Requirement: Only explicitly external-facing rationales become comments

Without the dangerous internal-comment capability, the system SHALL
materialize rationale as a native root Word comment only when the rationale's
visibility is exactly `external-facing` (see "Rationale visibility is explicit
and fail-closed") and external comments are not suppressed. It SHALL NOT infer
shareability from rationale text or surrounding edits, and SHALL fail before
output if more than one rationale of the same visibility names the same
operation. Rendering internal rationales as comments is governed by "One
operation can carry separate private and public explanations".

#### Scenario: [SDX-MDOC-34] Exact external-facing visibility selects one rationale
- **GIVEN** one operation with one rationale whose visibility is exactly `external-facing`
- **AND** external comments are not suppressed and the comment identity is valid
- **WHEN** the Markdoc compiles
- **THEN** the tracked DOCX SHALL contain exactly one native root comment carrying that rationale text
- **AND** the comment SHALL be associated with that operation's tracked edit range

#### Scenario: [SDX-MDOC-35] Internal rationales remain private metadata
- **GIVEN** rationales whose visibility is `internal`
- **WHEN** external comments are enabled without the dangerous internal-comment capability
- **THEN** none of those rationales SHALL produce a comment
- **AND** the system SHALL NOT infer shareability from rationale text or surrounding edits

#### Scenario: [SDX-MDOC-36] Duplicate selected rationales fail closed
- **GIVEN** two rationales of the same visibility naming the same operation
- **WHEN** compilation begins
- **THEN** compilation SHALL fail before document mutation with a stable diagnostic
- **AND** no partial DOCX output SHALL be returned

### Requirement: Rationale comment identity is explicit and deterministic

The system SHALL accept rationale-comment author and initials as a separate
nested compile configuration (or from the compilation profile). They SHALL come
from caller input and SHALL NOT fall back to tracked-revision identity. A
comment's date SHALL be the compilation's single build date, shared with its
tracked revisions: the caller's `date`, the profile's pinned build date, or one
UTC instant captured for the compilation (see "Canonical Markdoc can declare
deterministic compilation identity"). Identical inputs, including the build
date, SHALL produce identical comment metadata and identifiers.

#### Scenario: [SDX-MDOC-37] Caller identity controls deterministic comment metadata
- **GIVEN** valid non-empty comment author and initials plus a pinned build date
- **WHEN** identical source, Markdoc, and compile options are compiled twice
- **THEN** comment author, initials, date, identifiers, anchors, and serialized comment parts SHALL be identical
- **AND** the comment date SHALL equal the build date
- **AND** the tracked-revision author MAY differ without changing comment identity

#### Scenario: [SDX-MDOC-38] Missing comment identity never falls back
- **GIVEN** an external-facing rationale is to be materialized with an invalid comment author or initials
- **WHEN** compilation begins
- **THEN** compilation SHALL fail before mutation with a stable identity diagnostic
- **AND** the compiler SHALL NOT substitute tracked-revision identity or defaults

### Requirement: Each rationale anchors to its attributable tracked edit

The system SHALL create one contiguous native comment range per selected
rationale using compiler-retained operation attribution. The range SHALL exclude
unrelated leading and trailing text and adjacent operations, and compilation
SHALL fail before output when one exact attributable range cannot be produced.

#### Scenario: [SDX-MDOC-39] Insertions anchor only inserted text
- **GIVEN** a selected rationale for an insertion operation
- **WHEN** the tracked DOCX is materialized
- **THEN** the comment range SHALL cover exactly the inserted text attributable to that operation
- **AND** SHALL exclude the anchor paragraph's unchanged neighboring text

#### Scenario: [SDX-MDOC-40] Deletions remain commentable in tracked output
- **GIVEN** a selected rationale for a deletion operation
- **WHEN** the tracked DOCX is materialized
- **THEN** the comment range SHALL cover exactly the deleted text retained in tracked markup
- **AND** SHALL exclude unchanged neighboring text and adjacent revisions

#### Scenario: [SDX-MDOC-41] Replacements prefer generated replacement text
- **GIVEN** a selected rationale for a replacement or inline edit that emits inserted text
- **WHEN** the tracked DOCX is materialized
- **THEN** the comment range SHALL cover the inserted replacement text attributable to that operation
- **AND** SHALL exclude deleted predecessor text, unchanged context, and adjacent operations

#### Scenario: [SDX-MDOC-42] Multi-paragraph operation has one bounded comment
- **GIVEN** one selected rationale whose attributable edit spans multiple paragraphs
- **WHEN** the tracked DOCX is materialized
- **THEN** exactly one comment range SHALL begin at the first attributable changed character and end at the last
- **AND** unrelated leading and trailing clause text and adjacent operations SHALL remain outside the range
- **AND** unchanged text between the endpoints MAY be included only where required by the single contiguous range

#### Scenario: [SDX-MDOC-43] Ambiguous attribution emits no output
- **GIVEN** selected rationale whose operation has no anchorable tracked content or overlaps another operation ambiguously
- **WHEN** compilation attempts comment materialization
- **THEN** compilation SHALL fail before returning output with a stable anchoring diagnostic
- **AND** the compiler SHALL NOT anchor by rationale-text search or proximity

### Requirement: Native comments preserve certified projections

Comment materialization SHALL NOT change accept-all text, reject-all text,
accept-all semantic formatting, or reject-all semantic formatting. Rationale
text SHALL remain outside every operative-text projection and comment-only
package changes SHALL NOT weaken existing delivery certification.

#### Scenario: [SDX-MDOC-44] Commented and uncommented projections are equivalent
- **GIVEN** the same source and Markdoc compiled with and without rationale-comment materialization
- **WHEN** both tracked outputs are accepted and rejected and their formatting projections are verified
- **THEN** both accept-all projections SHALL equal the generated clean document in text and semantic formatting
- **AND** both reject-all projections SHALL equal the pinned source in text and semantic formatting
- **AND** rationale text SHALL appear in neither operative-text projection

#### Scenario: [SDX-MDOC-48] Projection processing preserves comment integrity
- **GIVEN** a rationale comment anchored to inserted, deleted, replacement, or multi-paragraph tracked content
- **WHEN** accept-all and reject-all projections are materialized
- **THEN** each projection SHALL retain matching comment records, range starts, range ends, and references for every surviving annotation
- **AND** when tracked anchor text does not survive, its comment range SHALL collapse to one deterministic zero-width boundary at the edit location
- **AND** neither projection SHALL contain mismatched or partially retained native comment components

### Requirement: Release verification fails closed on absent native comments

When native comments are required, independent release verification SHALL report
a positive valid native-comment count for materialized rationales and SHALL fail
when no selected rationale produced a comment. Existing comment-record,
range-start, range-end, reference, multiplicity, and identifier-uniqueness checks
SHALL continue to apply.

#### Scenario: [SDX-MDOC-45] Required native comments report a positive count
- **GIVEN** compilation materialized at least one selected rationale comment
- **WHEN** independent verification runs with `requireNativeComments: true`
- **THEN** native-comment verification SHALL pass with a positive count
- **AND** every comment record, range start, range end, and reference SHALL satisfy the existing integrity checks

#### Scenario: [SDX-MDOC-46] Required native comments reject zero selected output
- **GIVEN** comment materialization produced no native comment because no rationale was selected
- **WHEN** independent verification runs with `requireNativeComments: true`
- **THEN** native-comment verification SHALL fail its minimum-count requirement
- **AND** the release verdict SHALL NOT treat an empty comment set as success

### Requirement: Rationale comment fixtures remain synthetic and public-safe

Tests and committed artifacts for rationale comments SHALL use only synthetic
documents, identities, and rationale text. Private matter documents, private
rationales, and extracts from a private corpus SHALL NOT enter repository
fixtures, snapshots, logs, or diagnostics.

#### Scenario: [SDX-MDOC-47] Public tests contain no matter artifacts
- **GIVEN** rationale-comment tests in the public repository
- **WHEN** their fixtures, snapshots, logs, and diagnostics are reviewed
- **THEN** every document, identity, and rationale SHALL be synthetic
- **AND** no private corpus path, text, or matter artifact SHALL be committed

### Requirement: Brownfield annotations are first-class canonical Markdoc

The system SHALL import admitted Word comments and footnotes as readable,
editable canonical annotations. Each annotation SHALL retain a stable identity,
structured body, source presentation, explicit audience, admitted source
metadata, semantic role, and an explicit range-or-point anchor. Import SHALL NOT leave the
annotation body available only as opaque content in the pinned DOCX.

The admitted annotation body vocabulary SHALL include paragraphs and text runs
with bold, italic, underline, six-digit RGB color, and Word highlight
properties, together with every construct that another requirement admits in
annotation bodies (such as "Annotation run style fidelity", "External annotation
hyperlink fidelity", "Small caps in annotation bodies" and the supported REF
fields of "Cross-references in imported documents"). Tables, drawings, fields
outside the supported subset, tracked changes, embedded objects, and other body
constructs that no requirement admits are unsupported and SHALL follow the
strict-import diagnostic behavior below.

#### Scenario: [SDX-MDOC-70] Ranged comment imports with editable content
- **GIVEN** a Word comment with an admitted body and balanced range markers
- **WHEN** the DOCX is imported to canonical Markdoc
- **THEN** the comment body SHALL be readable and editable in the Markdoc
- **AND** its exact start and end positions SHALL be represented as a range
- **AND** its source presentation SHALL be `comment`

#### Scenario: [SDX-MDOC-71] Footnote imports without invented selection
- **GIVEN** a Word footnote with an admitted body and one body reference
- **WHEN** the DOCX is imported to canonical Markdoc
- **THEN** the footnote body SHALL be readable and editable in the Markdoc
- **AND** its reference position SHALL be represented as a point anchor
- **AND** its source presentation SHALL be `footnote`
- **AND** no range start SHALL be inferred from nearby text

#### Scenario: [SDX-MDOC-79] Imported footnote remains substantive by default
- **GIVEN** a brownfield Word footnote with no explicit drafting-note mapping
- **WHEN** the DOCX is imported to canonical Markdoc
- **THEN** its semantic role SHALL default to `substantive-footnote`
- **AND** an audience-wide presentation rule SHALL NOT convert or omit it
- **AND** conversion or omission SHALL require an explicit per-annotation choice

#### Scenario: [SDX-MDOC-72] Unsupported annotation content fails visibly
- **GIVEN** a comment or footnote whose body or topology cannot be represented by
  the admitted canonical annotation vocabulary without loss
- **WHEN** strict import is requested
- **THEN** import SHALL fail with a structured diagnostic identifying the annotation
- **AND** SHALL NOT silently omit, flatten, or hide its negotiation content

#### Scenario: [SDX-MDOC-81] Strict annotation import is atomic
- **GIVEN** a document containing admitted annotations and one unsupported annotation
- **WHEN** strict import is requested
- **THEN** the canonical import SHALL fail as a whole with structured diagnostics
- **AND** SHALL NOT publish a partial canonical document

#### Scenario: [SDX-MDOC-84] Point comment imports and re-emits without an invented range
- **GIVEN** a Word comment whose start and end markers sit at the same position
- **WHEN** the DOCX is imported and the annotation is projected as a comment
- **THEN** its `sourceAnchor` SHALL be a point at that position
- **AND** the emitted comment SHALL start and end at that point with a non-lossy `comment` disposition

### Requirement: Source annotation provenance is immutable

Each canonical annotation SHALL retain immutable `sourcePresentation` of
`comment`, `footnote`, or `authored` and an immutable `sourceAnchor` containing
the imported or authored range-or-point geometry. Its current editable `anchor`
and presentation preference SHALL be stored separately. Editing either SHALL
NOT rewrite source provenance.

#### Scenario: [SDX-MDOC-82] Explicit range preserves imported point provenance
- **GIVEN** an annotation imported from a footnote with a point `sourceAnchor`
- **WHEN** an editor replaces its current anchor with an explicit range
- **THEN** later comment output SHALL use the current range
- **AND** `sourcePresentation` SHALL remain `footnote`
- **AND** `sourceAnchor` SHALL remain the imported point

### Requirement: Annotation audience is explicit and never inferred from origin

Canonical annotations SHALL declare `internal`, `external-facing`, or
`unspecified` audience. Brownfield import SHALL default to `unspecified` unless
the caller supplies an explicit mapping and SHALL NOT infer audience from
author, comment presence, file origin, or prose.

#### Scenario: [SDX-MDOC-73] Incoming Word comment has unspecified audience
- **GIVEN** an imported Word comment with author and date metadata
- **WHEN** no audience mapping is supplied
- **THEN** its canonical audience SHALL be `unspecified`
- **AND** its author and date SHALL NOT cause internal or external-facing classification

### Requirement: Presentation is a reversible projection of canonical annotation

The system SHALL project each canonical annotation as `preserve`, `comment`,
`footnote`, or `omit` according to an explicit per-annotation choice or audience
profile. Projection SHALL NOT destructively rewrite the canonical body, source
presentation, anchor geometry, or admitted reply topology.

#### Scenario: [SDX-MDOC-74] Comment range exports as styled footnote and later comment
- **GIVEN** a canonical ranged annotation imported from a comment
- **WHEN** one output projects it as a footnote with configured label and body styling
- **THEN** the footnote reference SHALL be placed at the range end
- **AND** the configured styling SHALL affect only the output presentation
- **WHEN** a later output projects the unchanged annotation as a comment
- **THEN** the original start and end range SHALL be restored

#### Scenario: [SDX-MDOC-75] Imported footnote exports transparently as point comment
- **GIVEN** a canonical point annotation imported from a footnote
- **AND** the annotation explicitly selects `presentation="comment"` (an imported footnote stays substantive and refuses a profile-only comment choice, see SDX-MDOC-79)
- **WHEN** the Markdoc compiles
- **THEN** the system SHALL emit a point comment at the preserved point
- **AND** SHALL report that no selected range was available
- **AND** SHALL NOT guess or expand the anchor to a word, sentence, or paragraph

#### Scenario: [SDX-MDOC-76] Explicit later range replaces point-comment fallback
- **GIVEN** a canonical point annotation whose editor explicitly supplies a valid range
- **WHEN** a later output projects it as a comment
- **THEN** the comment SHALL use the supplied start and end positions
- **AND** later footnote projection SHALL still use the range end deterministically

#### Scenario: [SDX-MDOC-77] Unspecified audience fails closed without routing policy
- **GIVEN** a canonical annotation whose audience is `unspecified`
- **WHEN** export uses a profile with no `unspecified` rule and no per-annotation choice
- **THEN** export SHALL fail before publishing output
- **AND** SHALL identify the unrouted annotation

#### Scenario: [SDX-MDOC-83] Authored annotation preserve fallback is a comment
- **GIVEN** an authored canonical annotation with no explicit presentation preference
- **WHEN** an output profile selects `preserve`
- **THEN** the annotation SHALL be emitted as a comment
- **AND** its current point or range anchor SHALL be preserved without guessed expansion

#### Scenario: [SDX-MDOC-85] Audience profiles switch presentation without rewriting the annotation
- **GIVEN** an internal drafting-note annotation imported from a comment
- **WHEN** it is compiled once with an internal comment rule and once with an internal footnote rule carrying a styled prefix, separator and body style
- **THEN** the first output SHALL contain the comment and the second a footnote whose text starts with the prefix and separator
- **AND** both compilations SHALL keep the same canonical annotation body, with different profile digests and a lossy `footnote` disposition for the range

#### Scenario: [SDX-MDOC-86] Reply topology survives comment projection and is reported lossy otherwise
- **GIVEN** an imported comment with a reply
- **WHEN** both are projected as comments, and separately as footnotes
- **THEN** the comment output SHALL keep the reply under its parent
- **AND** the footnote projection of the reply SHALL be reported lossy

#### Scenario: [SDX-MDOC-89] CLI audience note profiles are parsed and conflicting sources refused
- **GIVEN** the CLI flags `--external-notes`, `--internal-notes` and `--unspecified-notes`
- **WHEN** they are parsed
- **THEN** each audience SHALL map to its `preserve`, `comment`, `footnote` or `omit` choice
- **AND** combining them with `--note-profile`, or passing another value, SHALL fail with an actionable message

#### Scenario: [SDX-MDOC-91] Omission is recorded as an intentional lossy projection
- **GIVEN** an imported root comment, with no reply parent, whose presentation is `omit`
- **WHEN** the Markdoc compiles
- **THEN** its disposition SHALL be `omit` and lossy
- **AND** the rendering certificate SHALL warn that the annotation is intentionally absent

### Requirement: Annotation bodies remain editable independently of presentation

Editing a canonical annotation body or its admitted structured formatting SHALL
change subsequent comment and footnote projections while leaving operative
document text and anchor geometry unchanged unless the editor explicitly edits
the anchor.

#### Scenario: [SDX-MDOC-78] One body edit feeds both presentations
- **GIVEN** a canonical annotation whose body is edited in Markdoc
- **WHEN** comment and styled-footnote outputs are compiled from that revision
- **THEN** both outputs SHALL contain the edited semantic body
- **AND** neither output SHALL require an intermediate destructive conversion
- **AND** operative document text SHALL remain unchanged

#### Scenario: [SDX-MDOC-80] Text edit cannot silently relocate an anchor
- **GIVEN** a canonical annotation anchored to document text
- **WHEN** an operative-text edit makes that anchor ambiguous or unresolvable
- **THEN** compilation SHALL fail with a diagnostic identifying the annotation
- **AND** SHALL NOT silently move, expand, collapse, or discard the anchor

#### Scenario: [SDX-MDOC-88] An unambiguous operative-text edit remaps the anchor
- **GIVEN** a ranged comment on text that an operative edit shifts without touching it
- **WHEN** the Markdoc compiles
- **THEN** the emitted comment SHALL cover the same text at its new offsets
- **AND** the annotation's `sourceAnchor` SHALL remain the imported range

### Requirement: Plain-text section references in creation sources

`create` and `validate --create` SHALL scan a creation source for section and
article references typed as plain text when given `--warn-on-bare-xref` or
`--fail-on-bare-xref`. With `--warn-on-bare-xref` each reference SHALL be
reported as an `XREF_BARE_TEXT` warning with its source line; with
`--fail-on-bare-xref` each SHALL be an error, as set out below. Without
either flag they SHALL NOT scan for such references: no warning is printed,
the `validate --create` JSON has no `warnings` key, and stdout, stderr and the
exit code are those of the same command on a build without the scan. The
library SHALL follow the same rule: `createDocumentFromMarkdoc` and
`lintCreationSource` scan only with their `warnOnBareXref` or `failOnBareXref`
option, and `lowerCreationMarkdoc` only with `scanBareReferences`, leaving
`bareReferences` empty otherwise. An `{% xref %}` naming no target SHALL
remain an `XREF_UNKNOWN_ID` error in every mode. A reference is the word `Section` or `Article`
(capitalised, lower case or all capitals), not ending another word, one space or no-break space, and a
number that does not run on into a letter, a digit, `(`, a hyphen (ASCII,
Unicode or non-breaking), an en dash or a minus sign, nor through a dash of any kind,
spaced or not, into another number or Roman numeral
(so a Treasury Regulations citation such as `Section 1.704-1(b)(2)` or a range
`Section 1.01–1.02` is not a reference, and no match stops short inside a
longer citation). `Section` with a dotted
number and optional clause parts in parentheses (`Section 1.01`,
`Section 2.04(b)(ii)`, `Section 1.01(a)(A)`, `Section 14.8.1`) and `Article` with an upper-case Roman numeral not
followed by `(` SHALL always be reported; `Section` with an undotted number
and `Article` with a decimal SHALL be reported only when a target matches.
The text of headings, paragraphs, list items, quotes, table cells and
footnotes SHALL be scanned, reading through bold, italic, `{% u %}`,
`{% smallcaps %}` and note-to-draft anchors; the content of `{% xref %}`,
`{% literal %}`, `{% fill %}`, `{% tc %}` and `{% esign-anchor %}`,
`{% rationale %}` notes, attribute values and the frontmatter SHALL NOT be.

A target matches when the full number an `{% xref %}` to it shows, as create
computes it for the REF field's cached result, equals the reference with its
word as heading numbers write it ("Section 1.01", "ARTICLE II"), the
suggestion then being `{% xref to="<id>" /%}`, or equals the reference's
number alone, the suggestion then being the typed word followed by
`{% xref to="<id>" /%}`. The warning SHALL name every matching target, and a
reference no target matches SHALL say so, SHALL say that a reference to
another document can stay as typed, and SHALL name `{% literal %}` as a way to
silence the warning. Where the grammar refuses an xref (a `##`/`###`
heading of a document with `{% toc /%}`, or the heading or list item a
`show="text"` xref shows), the warning SHALL name the target and say why, and
SHALL offer no markup. A note-to-draft anchor may hold an xref (#1776), so a
reference wholly inside or outside one SHALL get markup like any other, and a
reference that crosses an anchor's edge SHALL name the target and say why,
with no markup.

Warnings SHALL NOT change any output: no text is rewritten, `create` exits 0
and writes the outputs of the same build without the check, and the
certificate does not record them. With `--warn-on-bare-xref`, `validate --create` SHALL print one
`warning XREF_BARE_TEXT: <message> (line N)` line per reference on stderr and
add the warnings to its JSON only when there is one; `create` SHALL print the
same lines on stderr. With `--fail-on-bare-xref`, each reference SHALL
instead be an `ERROR XREF_BARE_TEXT` line, the command SHALL exit 1, and
`create` SHALL fail before it makes the output directory, writing nothing.
`--warn-on-bare-xref` and `--fail-on-bare-xref` without `--create` SHALL each be a
usage error for `validate`.

#### Scenario: [SDX-MDOC-BAREXREF-01] the issue repro warns once and names sec-delivery
- **GIVEN** the issue's source: `heading-numbers: legal`, `## Services {% #art-services %}`, `### Delivery {% #sec-delivery %}` and `As set out in Section 1.01, and see {% xref to="sec-delivery" /%}.`
- **WHEN** `validate --create --warn-on-bare-xref` runs on it
- **THEN** it SHALL exit 0 with exactly one `warning XREF_BARE_TEXT` line, for "Section 1.01" at line 10, suggesting `{% xref to="sec-delivery" /%}`
- **AND** the xref'd reference SHALL NOT be reported
- **AND** the JSON SHALL hold that one warning, and the source with the suggestion pasted in SHALL report nothing and carry no `warnings` key

#### Scenario: [SDX-MDOC-BAREXREF-02] create warns on stderr and the outputs are unchanged by the warning
- **GIVEN** the issue's source
- **WHEN** `create --no-pdf --warn-on-bare-xref` builds it
- **THEN** it SHALL exit 0 and print the same warning line on stderr
- **AND** the DOCX SHALL keep "Section 1.01" as text beside one REF field, be byte-identical to the library build of the same source, and the certificate SHALL NOT record the warning

#### Scenario: [SDX-MDOC-BAREXREF-03] --fail-on-bare-xref fails with every reference and writes nothing
- **GIVEN** the issue's source
- **WHEN** `validate --create --fail-on-bare-xref` and `create --fail-on-bare-xref` run on it
- **THEN** each SHALL exit 1 with one `ERROR XREF_BARE_TEXT` line per reference and nothing on stdout
- **AND** `create` SHALL NOT make its output directory
- **AND** a source that gains a bare reference after the early check, before the build reads it, SHALL still fail with `XREF_BARE_TEXT` before verification, leaving no output directory and no failure report
- **AND** a source without bare references SHALL build the same bytes with the flag as without it
- **AND** `validate --fail-on-bare-xref` without `--create` SHALL be a usage error

#### Scenario: [SDX-MDOC-BAREXREF-04] what is scanned and what matches
- **GIVEN** legal-numbered sources with references in every scanned and unscanned place and in forms that are not references
- **WHEN** each is lowered with the scan on
- **THEN** a number no target renders SHALL be reported with no suggestion, saying a reference to another document can stay as typed and that `{% literal %}` silences the warning
- **AND** `ARTICLE I`, `section 1.01(a)` and `SECTION 1.01` SHALL resolve to the Article, clause and Section ids, through formatting, line breaks and no-break spaces, with the line of each
- **AND** footnotes, quotes and table cells SHALL be scanned, and literal, fill-in, rationale and frontmatter text SHALL NOT be
- **AND** each match SHALL carry the line of its own text, past skipped content, tags spanning lines, repeated numbers and numbers split by formatting, and `Section 1.01(a)(A)` and `Section 3.03(1)` SHALL match whole
- **AND** in a heading listed by `{% toc /%}` and a heading shown by a text xref, the warning SHALL name the target with no suggestion, in a note-to-draft anchor it SHALL offer the xref markup, which SHALL build, and across an anchor's edge it SHALL name the target with no suggestion
- **AND** plural, range (`Section 1.01–1.02`, `Section 1.01(a) – (c)`), statute (`Section 409A`), Treasury Regulations (`Section 1.704-1(b)(2)`), `subsection`, `Article IVé`, `Article I.1`, `préSection 1.01`, `Section 1.01(a)word` and unmatched undotted forms SHALL NOT be reported, and none SHALL fail

#### Scenario: [SDX-MDOC-BAREXREF-05] list and run-in numbers resolve and the suggestion builds
- **GIVEN** a list whose item `2(b)` has an id, and run-in paragraphs whose article and section have ids
- **WHEN** each is lowered with the scan on
- **THEN** `Section 2(b)`, `Section 1.01` and `Article 1` SHALL each suggest the typed word followed by an xref to the matching id
- **AND** each suggestion, pasted over the reference, SHALL build with every check passing and render the same text

#### Scenario: [SDX-MDOC-BAREXREF-06] by default nothing is scanned and nothing is reported
- **GIVEN** the issue's source, which types "Section 1.01" as plain text
- **WHEN** `validate --create` and `create --no-pdf` run on it without `--warn-on-bare-xref` or `--fail-on-bare-xref`
- **THEN** each SHALL exit 0 with nothing on stderr
- **AND** the `validate --create` JSON SHALL carry no `warnings` key
- **AND** the lowering and the library build SHALL report no `bareReferences`, and `lintCreationSource` SHALL return no `warnings`
- **AND** the DOCX SHALL be byte-identical to the one `create --warn-on-bare-xref` writes
- **AND** an `{% xref %}` naming a missing id SHALL still fail with `XREF_UNKNOWN_ID`

#### Scenario: [SDX-MDOC-BAREXREF-07] --warn-on-bare-xref reports the warnings and exits 0
- **GIVEN** a source with two plain-text references, one matching a target and one naming another document
- **WHEN** `validate --create --warn-on-bare-xref` and `create --no-pdf --warn-on-bare-xref` run on it, and the library runs with `warnOnBareXref`
- **THEN** each command SHALL exit 0 with one `warning XREF_BARE_TEXT` line per reference
- **AND** the JSON and the library results SHALL list the same two warnings
- **AND** the same reference wrapped in `{% literal %}` SHALL no longer be reported
- **AND** `validate --warn-on-bare-xref` without `--create` SHALL be a usage error, and both commands' help SHALL document `--warn-on-bare-xref`
- **AND** `--strict` SHALL be an unknown option on both commands

### Requirement: Cross-reference character style in created documents

The creation style profile SHALL admit `crossReference`, an object with only
`styleName` and `underline`. `styleName` SHALL default to "Cross Reference"
and follow the name rules of `paragraphStyles` (its style ID the name without
its spaces); a name or ID that is reserved, or that equals a profile
paragraph style's name or ID apart from case and spaces, SHALL fail with
`INVALID_CREATION_PROFILE`. `underline` SHALL be `"single"` (the default) or
`"none"`; any other key or value, an explicit `null` included, SHALL fail
with `INVALID_CREATION_PROFILE`.

When the profile defines `crossReference`, styles.xml SHALL hold a character
style with that ID and name, no `w:basedOn`, and in its own `w:rPr` exactly
`w:u w:val="single"` for `"single"`, or no `w:rPr` for `"none"`. When the
profile does not define it, no such style SHALL be written and no run SHALL
carry it, so a document built without it is unchanged.

Every number `{% xref %}` (`number` full, paragraph or relative), in the
body and in footnotes, SHALL carry the style as `w:rStyle` on every run of its
REF field (begin, instruction, separator, result and end), and on the
"Section " a `format="section"` reference, or the label and space a bare
reference's `label` (see "Labels on bare cross-reference numbers in created
documents"), writes before the field. The REF
instruction SHALL be unchanged (no `\* MERGEFORMAT` switch). A text
reference (`show="text"`) SHALL carry no style, since Word rewrites its result
with the target's runs when fields update. `{% xref %}` SHALL admit
`style="none"`, which keeps the style off that reference; any other value,
and a `style` on a text reference, SHALL fail with `INVALID_CROSS_REFERENCE`
before any output, in `create` and in `validate --create` alike.

The build SHALL read back, for every REF field of the body and the notes, the
character style of all its runs and of the eight characters before it (and
the run of same-styled characters just before it, for a label), and
SHALL count the characters of body and note text carrying the profile's
style. A `crossReferenceStyles` check SHALL compare them with the source and
the profile, never the lowering: each styled reference's field (and its
"Section " or label) in the style, every other REF field in none, the styled
characters exactly those of the styled references, no body or note run
outside a REF field that shows no text (such as a footnote reference mark or
a run of another field) in the style, each REF field's style read from its
runs even when its result is empty, and the style applied in no header, footer or endnote; with negative controls that expect a styled
reference unstyled and an unstyled one styled. The named-style check SHALL
compare the character style's run properties property by property. The check
SHALL be present when the profile defines `crossReference` or a REF field
carries a character style.

Importing a created document SHALL restore each `{% xref %}` tag without a
`style` attribute. `pull` SHALL keep a source tag's `style="none"` when it
rewrites the wording around it, and SHALL report a change to the
cross-reference style's type, name or underline as `PULL_STYLE_CHANGED`.

#### Scenario: [SDX-MDOC-XREFSTYLE-01] number cross-references in the body and footnotes carry the Cross Reference style
- **GIVEN** a style profile with `"crossReference": {}` and a source with `heading-numbers: legal`, a number `{% xref %}` in the body, one in a footnote, a `format="section"` reference to a list item, a relative reference and a text reference
- **WHEN** the source is created
- **THEN** styles.xml SHALL hold a character style `CrossReference` named "Cross Reference" whose `w:rPr` is exactly `w:u w:val="single"`
- **AND** every run of each number reference's REF field, in the body and in the footnote, and the "Section " before the `format="section"` reference SHALL carry `w:rStyle w:val="CrossReference"`, with REF instructions unchanged, and the text reference's runs SHALL carry no `w:rStyle`
- **AND** the read-back, cross-reference, named-style and `crossReferenceStyles` checks SHALL pass with their negative controls detected
- **AND** `create --help` SHALL list `style` on `xref` and `crossReference` in the style profile

#### Scenario: [SDX-MDOC-XREFSTYLE-02] underline none, a per-tag override and a profile without the style
- **GIVEN** the same source under `"crossReference": {"styleName": "Section Reference", "underline": "none"}`, a source with `{% xref to="..." style="none" /%}` under `"crossReference": {}`, and the source under no profile
- **WHEN** each is created
- **THEN** the `SectionReference` style SHALL have no `w:rPr` and the references SHALL carry it
- **AND** the `style="none"` reference's runs SHALL carry no `w:rStyle` while the others carry the style
- **AND** without the profile no run SHALL carry a character style but the footnote reference mark's, styles.xml SHALL hold no cross-reference style, and the certificate SHALL have no `crossReferenceStyles` check

#### Scenario: [SDX-MDOC-XREFSTYLE-03] a malformed crossReference profile or style attribute fails before any output
- **GIVEN** profiles whose `crossReference` is not an object, has an unknown key, an `underline` other than single or none, a reserved or malformed `styleName`, or a `styleName` equal to a profile paragraph style's apart from case and spaces; and sources with `style="underline"` and with `style="none"` on a text reference
- **WHEN** each is created, and the sources are validated with `validate --create`
- **THEN** each profile SHALL fail with `INVALID_CREATION_PROFILE` and each source with `INVALID_CROSS_REFERENCE`, with no output written

#### Scenario: [SDX-MDOC-XREFSTYLE-04] verification fails when the cross-reference style is lost, leaks or changes
- **GIVEN** a lowering that drops the style from a reference, one that styles the `style="none"` reference, one that styles plain text, one that styles a header run, a DOCX whose field begin run lost its `w:rStyle`, a DOCX whose footnote reference mark, an empty run or a PAGE field's run takes the style, and a lowering that underlines the style twice
- **WHEN** each is created or read back
- **THEN** the build SHALL fail with `CREATION_VERIFICATION_FAILED`: the style changes in the `crossReferenceStyles` check (the partly styled field read as `mixed`), the double underline in the named-style check, each naming what it expected

#### Scenario: [SDX-MDOC-XREFSTYLE-05] import and pull keep the cross-references and their style
- **GIVEN** a created document with styled references and one `style="none"` reference
- **WHEN** it is imported, and pulled unedited, with a word changed in the paragraph holding the `style="none"` reference, and with the Cross Reference style's underline removed or its name changed
- **THEN** the import SHALL restore every `{% xref %}` tag without a `style` attribute
- **AND** the unedited and reworded pulls SHALL be complete, the reworded source keeping `style="none"` and building under the same profile with every check passing
- **AND** the style changes SHALL be reported as `PULL_STYLE_CHANGED`

#### Scenario: [SDX-MDOC-XREFSTYLE-06] the style survives a field update
- **GIVEN** a created document with styled references in the body and a footnote, whose cached results are replaced with a wrong value
- **WHEN** LibreOffice, where it can run, refreshes every field and saves the document as DOCX
- **THEN** each number reference's result SHALL be recomputed and its runs SHALL still carry the `CrossReference` style, which SHALL still underline single

### Requirement: Unrendered metadata keys in creation frontmatter

The creation frontmatter SHALL admit, besides its fixed keys, any key that
starts `x-` (in either case) followed by an ASCII letter or digit and then
ASCII letters, digits, `-` or `_` (`x-version`, `x-description`), with any
one-line value, empty included. Such a line SHALL be metadata for the
author's own bookkeeping: it SHALL NOT be rendered, validated as a key,
written to the document properties or carried into the parsed frontmatter, so a source SHALL build the
same DOCX bytes with or without it. `validate --create` SHALL admit it exactly
as `create` does, and `pull` SHALL keep the line when it rewrites the
frontmatter. Every other key outside the fixed list SHALL still fail with
`UNSUPPORTED_CREATION_FRONTMATTER` before anything is written; when the key,
with case, `-` and `_` set aside, equals a fixed key or misses one by one edit
(keys of four to seven characters) or two (eight or more), a swap of two
neighbouring letters counting as one edit, the message SHALL name that key,
and otherwise it SHALL say how to keep the line as `x-` metadata, offering
the line rewritten with the `x-` spelling of the key only when that spelling
is itself a metadata key. The source-wide character check SHALL still apply to a metadata line, as
to every line of the source (`INVALID_CHARACTER`). The frontmatter SHALL stay
flat `key: value` lines: there SHALL be no nested metadata map.

#### Scenario: [SDX-MDOC-FMMETA-01] x- metadata keys build the same bytes as the source without them
- **GIVEN** a creation source with `title`, `x-version: 3` and `x-description: Placeholder agreement for testing`, and the same source without the two `x-` lines
- **WHEN** each is created
- **THEN** both SHALL build, and the DOCX packages SHALL be byte-identical
- **AND** the parsed frontmatter SHALL hold only the title, with no trace of the `x-` keys

#### Scenario: [SDX-MDOC-FMMETA-02] a misspelled or unknown real key still fails, with a hint
- **GIVEN** frontmatter lines `titel: X`, `Title: X`, `description: X`, `version: 3` and `x-: X`
- **WHEN** each is created
- **THEN** each SHALL fail with `UNSUPPORTED_CREATION_FRONTMATTER` before anything is written
- **AND** `titel` and `Title` SHALL be told they most likely mean `title`, without an `x-` suggestion
- **AND** `description` and `version` SHALL be told to write the line as `x-description: 3` or `x-version: 3` to keep it as metadata, and `version : 3` SHALL be told `x-version: 3`
- **AND** `_owner` SHALL NOT be offered `x-_owner`, which is not a metadata key, but the general rule
- **AND** an `x-` value holding a control character SHALL fail with `INVALID_CHARACTER` and its line, as any source line does

#### Scenario: [SDX-MDOC-FMMETA-03] validate --create admits x- keys exactly as create does
- **GIVEN** the source with `x-version` and `x-description`, and the same source with `titel:` added
- **WHEN** `validate --create` and `create --no-pdf` each run on them
- **THEN** both SHALL pass the first source, the validate summary listing only the fixed keys in its frontmatter
- **AND** both SHALL fail the second with the same `ERROR UNSUPPORTED_CREATION_FRONTMATTER` line

#### Scenario: [SDX-MDOC-FMMETA-04] pull keeps x- metadata lines
- **GIVEN** a document created from a source with `x-` metadata lines, whose body wording and running header are then edited in Word
- **WHEN** the edits are pulled back into the source
- **THEN** the pulled source SHALL keep each `x-` line unchanged and SHALL rebuild

### Requirement: Named paragraph styles in created documents

The creation style profile SHALL admit `paragraphStyles`, an object of named
paragraph styles. Each style SHALL take only `basedOn` (`"Body Text"`, the
default, or `"Normal"`), `align` (`left`, `center`, `right` or `justify`),
`indentLeftIn`, `indentFirstIn` and `indentHangingIn` (each from the closed
list `{% paragraph-layout %}` takes for `indent-left`, `indent-first` and
`indent-hanging`), `spacingBeforePt` and `spacingAfterPt` (0 to 72 points),
and `keepWithNext` and `keepLines` (booleans). A style SHALL not combine a
first-line and a hanging indent, and its hanging indent SHALL not exceed its
left indent. A style name SHALL be letters and digits starting with a letter,
with single spaces between words, at most 40 characters; its style ID SHALL
be the name without its spaces. A name or ID that is a style `create`
declares itself, `Normal`, a footnote style, or Word's `heading 1`-`9` or
`toc 1`-`9`, or that equals another profile style's name or ID apart from
case, SHALL fail with `INVALID_CREATION_PROFILE`, as SHALL any other key or
value.

Every named style SHALL be written to styles.xml as a paragraph style,
whether or not the source uses it, with its name, its `w:basedOn`, no
`w:next`, and in its own `w:pPr` exactly its alignment as `w:jc`, its indents
as `w:ind` in twips, its spacing as `w:spacing` in twips and its keep flags
as `w:keepNext` and `w:keepLines`.

`{% paragraph-layout %}` SHALL admit `style`, naming one of the profile's
named paragraph styles exactly as the profile spells it. Each paragraph of
the tag SHALL then carry `w:pStyle` with that style's ID in place of Body
Text, and SHALL carry a direct `w:jc`, `w:ind`, `w:keepNext` or `w:keepLines`
only for an attribute the tag itself gives, which overrides the style, or
for a `w:keepNext` that `create` sets by its own rule (before a legend or a
first signer), as on any body paragraph. The space `create` puts above the
first paragraph after a table SHALL not be written on a paragraph whose style
sets `spacingBeforePt`, so the style's space before stands there too. The
indent rules SHALL apply to the paragraph's indents as a whole, each of the
tag's own over the style's: a first-line and a hanging indent SHALL not
combine, and a hanging indent SHALL not exceed the left indent, else the tag
SHALL fail with `INVALID_PARAGRAPH_LAYOUT`. A `style` the profile does not
define SHALL fail with `UNKNOWN_PARAGRAPH_STYLE` before any output, in
`create` and in `validate --create` alike.

The read-back and the round trip SHALL compare a styled paragraph's
`w:pStyle` as part of its layout, the round trip reading the style name
straight from the source; a keep flag written switched off, which cancels
the style's, SHALL read as such, not as absent. The build SHALL read back from styles.xml every
named style, the styles it inherits from (Normal always, and Body Text
when a named style is based on it, each of which SHALL carry only what
`create` gives it), the document defaults (the profile's
font, size and spacing) and every style `create` does not declare for
itself, and compare them with the profile, failing on a missing,
changed or extra style, with a negative control that must be detected.
The styles `create` declares for itself SHALL be read from the source,
not the lowering: the header style only when the source declares a
header, the table of contents styles only with a `{% toc /%}`, and the
footnote styles only with a footnote. The document defaults SHALL be
compared apart from the style IDs, so no style ID can stand in for them,
and a style ID defined twice, a house style's included, SHALL fail the
named-style check, so a second definition cannot replace the first unseen.
A named profile style applied (`w:pStyle`) in a header, footer or note
part SHALL fail the named-style check, since the source applies one only
to body paragraphs.
`pull` SHALL report `PULL_STYLE_CHANGED` when a reader changes a named
style's type, name, next style, linked style, default flag, hidden,
semi-hidden or locked flag, any other style-level setting but Word's
style-list metadata (priority, gallery membership, unhide-when-used,
revision IDs) or alignment, as for its other properties. Alignment is compared as `create` would
rebuild it: an explicit alignment equal to the inherited one is no change,
but a style's own `distribute` is not `both`, for any compared style,
Body Text included. The
named-style check SHALL read each style's default flag, next style,
linked style, hidden, semi-hidden and locked flags and any other
style-level child but Word's style-list metadata too. `pull` SHALL write an added paragraph in a
named profile style as `{% paragraph-layout style="<name>" %}`, with its
direct layout as further attributes; a paragraph pull matches to its source
by its words SHALL keep its source tag. A paragraph added between two
paragraphs of one block tag stays `PULL_UNMAPPED_INSERTION`, as for every
block tag. A second style definition with the ID of one the build
defines SHALL be reported as `PULL_STYLE_CHANGED`.

#### Scenario: [SDX-MDOC-PARASTYLE-01] a named style is declared in styles.xml and applied by pStyle
- **GIVEN** a style profile with `"paragraphStyles": {"Definition": {"basedOn": "Normal", "indentLeftIn": 0.5, "indentHangingIn": 0.5}, "Recital Text": {"align": "left"}}` and a source with two definitions in `{% paragraph-layout style="Definition" %}` and a plain paragraph
- **WHEN** the source is created
- **THEN** styles.xml SHALL hold a paragraph style `Definition` named "Definition", based on `Normal`, whose `w:pPr` has `w:ind` `w:left="720"` `w:hanging="720"`, and a style `RecitalText` named "Recital Text" based on `BodyText` though the source never uses it
- **AND** each definition SHALL carry `w:pStyle w:val="Definition"` and no direct `w:ind`, and the plain paragraph SHALL stay in Body Text
- **AND** the read-back, round-trip and named-style checks SHALL pass with their negative controls detected, the source oracle listing `pStyle=Definition` in each definition's layout token
- **AND** `create --help` SHALL list `style` on `paragraph-layout`

#### Scenario: [SDX-MDOC-PARASTYLE-02] direct attributes override a named style and the style vocabulary is complete
- **GIVEN** a profile style using every key (`align`, `indentLeftIn`, `indentFirstIn`, `spacingBeforePt`, `spacingAfterPt`, `keepWithNext`, `keepLines`) and a tag `{% paragraph-layout style="Definition" indent-left=1 keep-with-next=true %}`
- **WHEN** the source is created
- **THEN** the style's `w:pPr` SHALL hold exactly those properties in twips, and the overriding paragraph SHALL carry `w:pStyle` with a direct `w:ind w:left="1440"` and `w:keepNext`
- **AND** a section that ends on a paragraph in a style that inherits Body Text's justification SHALL put its section break in its own paragraph, as for a justified body paragraph
- **AND** after a table, a paragraph in a style with `spacingBeforePt` SHALL carry no direct spacing, while one in a style without it SHALL take the house space above it

#### Scenario: [SDX-MDOC-PARASTYLE-03] an unknown style name or an indent conflict with the style fails before any output
- **GIVEN** a `style` the profile does not define, a style written in another case, a profile with no `paragraphStyles`, a tag whose `indent-first` meets its style's hanging indent, and a tag whose `indent-left` is smaller than its style's hanging indent
- **WHEN** each is created, and validated with `validate --create`
- **THEN** each unknown name SHALL fail with `UNKNOWN_PARAGRAPH_STYLE`, naming the styles the profile defines (and the one meant when only case differs), and each indent conflict with `INVALID_PARAGRAPH_LAYOUT`
- **AND** `create` SHALL write no output for any of them

#### Scenario: [SDX-MDOC-PARASTYLE-04] a malformed paragraphStyles profile fails closed
- **GIVEN** profiles whose `paragraphStyles` is not an object, names a reserved or malformed style, repeats a name apart from case or spaces, has an unknown key, an indent outside its list, a hanging indent larger than the left indent, a first-line with a hanging indent, an unknown `basedOn`, spacing outside 0 to 72 points or a non-boolean flag
- **WHEN** a source is created with each
- **THEN** each SHALL fail with `INVALID_CREATION_PROFILE`

#### Scenario: [SDX-MDOC-PARASTYLE-05] verification fails when a named style is lost or changed
- **GIVEN** a lowering that writes a styled paragraph in Body Text, one that drops the hanging indent from the style's definition, one that adds an indent to Body Text, which a named style is based on, one that enlarges the default font size, one that switches a style's keep-with-next off on its paragraph, one that declares a style the profile does not define, and one that declares the header style, a table of contents style, a footnote style, or a style with the ID `__proto__` or `(document defaults)` in a source with no header, no `{% toc /%}` and no footnote
- **WHEN** each is created
- **THEN** the build SHALL fail with `CREATION_VERIFICATION_FAILED`: the styled paragraph in Body Text in the read-back and round-trip layout comparisons, the switched-off keep in the round-trip layout comparison, the others in the named-style check, each naming what it expected
- **AND** the same profile with a header, a `{% toc /%}` and a footnote in the source SHALL pass the named-style check, and a lowering that applies `Definition` to that header's paragraph SHALL fail it

#### Scenario: [SDX-MDOC-PARASTYLE-06] pull keeps a named style
- **GIVEN** a created document with definitions in `{% paragraph-layout style="Definition" %}`, edited in Word by changing a word of one definition, retyping another, and adding a paragraph in the Definition style
- **WHEN** the edits are pulled with the build's profile
- **THEN** the pulled source SHALL keep the tag around the edited definition, write the retyped and the added paragraph as `{% paragraph-layout style="Definition" %}`, and the pull SHALL be complete
- **AND** the pulled source SHALL build under the same profile with every check passing
- **AND** a change to the Definition style's type, name, next style, linked style or default flag, and Body Text's justification changed to `distribute`, SHALL be reported as `PULL_STYLE_CHANGED`, while Word's style metadata (`w:customStyle`, `w:uiPriority`, `w:rsid`), a next style naming the style itself, an explicit alignment equal to the inherited one (left from Normal, justified from Body Text) and a style whose ID is `(document defaults)` SHALL not, the document defaults being compared apart from the style IDs
- **AND** a paragraph added after a table in a profile style with its own spacing before, carrying Word's direct post-table spacing, SHALL be reported as `PULL_PARAGRAPH_FORMATTING`, since a rebuild leaves that spacing to the style

### Requirement: Notes to draft in created documents

The creation grammar SHALL admit an inline `{% ntd id="…" %}…{% /ntd %}`
anchor and top-level `{% rationale for="<id>" visibility="internal|external-facing" %}`
blocks that attach notes to it. A notes mode (`comments`, `footnotes` or
`none`) SHALL decide what the notes become; it SHALL be set by the
`create --notes` option or API option, else the `notes:` frontmatter key, else
`comments`. The anchor text SHALL stay in the body as ordinary text in every
mode. An internal note SHALL reach the DOCX only in comments mode with the
`--dangerously-include-internal-comments` opt-in, and every output's name
SHALL then end in ` - INTERNAL COMMENTS INCLUDED`. The certificate SHALL
verify the rendered notes and that the text of every note that is not
rendered appears in no part of the package, each with a negative control.
Text the source renders anyway SHALL not count as the text of a note that is
not rendered, so a note may quote it. An anchor MAY hold a cross-reference
(`{% xref /%}`), which SHALL stay a live REF field: a comment range SHALL
span the whole field and a footnote reference SHALL follow it.

#### Scenario: [SDX-MDOC-NTD-01] comments mode puts one comment over exactly the anchor and no internal text in the package
- **GIVEN** the issue repro: "The Provider will deliver the {% ntd id="term" %}Services within 30 days{% /ntd %}." with an external-facing rationale "Confirm the delivery period." and an internal rationale "Market range is 30 to 60 days."
- **WHEN** it is created in comments mode (the default)
- **THEN** the DOCX SHALL hold exactly one comment, whose range covers exactly "Services within 30 days", whose body is "Confirm the delivery period." and whose reference sits in the body
- **AND** the body paragraph SHALL read "The Provider will deliver the Services within 30 days."
- **AND** "Market range is 30 to 60 days." SHALL appear in no part of the package
- **AND** the certificate's notes check SHALL pass with its placement and leak negative controls detected

#### Scenario: [SDX-MDOC-NTD-02] footnotes mode puts one lead-in footnote after the anchor and drops internal notes
- **GIVEN** the issue repro
- **WHEN** it is created in footnotes mode
- **THEN** the DOCX SHALL hold no comment and exactly one footnote, whose reference follows "Services within 30 days" and whose text is "Note to Draft: Confirm the delivery period." with "Note to Draft:" bold
- **AND** "Market range is 30 to 60 days." SHALL appear in no part of the package
- **AND** a style profile with `noteLeadIn` "Drafting Note:" and `noteLeadInStyle` "italic" SHALL give that lead-in in italic, and `noteLeadIn` "" SHALL give the note text alone
- **AND** the footnote, round-trip and notes checks SHALL pass

#### Scenario: [SDX-MDOC-NTD-03] none mode strips every note and keeps the anchor text
- **GIVEN** the issue repro
- **WHEN** it is created in none mode
- **THEN** the DOCX SHALL hold no comment and no footnote, and the body paragraph SHALL read "The Provider will deliver the Services within 30 days."
- **AND** neither note's text SHALL appear in any part of the package

#### Scenario: [SDX-MDOC-NTD-04] the option overrides the frontmatter and comments is the default
- **GIVEN** the repro with frontmatter `notes: footnotes`, and the repro without the key
- **WHEN** each is created with and without a notes mode option
- **THEN** without the option the first SHALL build in footnotes mode and the second in comments mode
- **AND** with `--notes none` (or the API mode) both SHALL build in none mode
- **AND** a `notes:` value outside comments, footnotes and none, and a `--notes` value outside them, SHALL fail

#### Scenario: [SDX-MDOC-NTD-05] internal notes need the opt-in, only in comments mode, and are announced in the output names
- **GIVEN** the issue repro
- **WHEN** it is created in comments mode with `--dangerously-include-internal-comments`
- **THEN** the DOCX SHALL hold two comments over "Services within 30 days", the external one and then the internal one
- **AND** every output SHALL be named `<stem> - INTERNAL COMMENTS INCLUDED.<ext>` and the summary SHALL warn that internal notes are included
- **AND** the opt-in SHALL fail with `--notes footnotes`, `--notes none` and frontmatter `notes: footnotes`

#### Scenario: [SDX-MDOC-NTD-06] malformed notes fail closed
- **GIVEN** sources with a rationale whose `for` names no anchor, two anchors with one id, an anchor without a rationale, a rationale without `visibility`, with `visibility="Internal"`, with a misspelt `visibilty=` attribute, an anchor inside a fill-in and inside a footnote, an anchor holding a footnote reference, an anchor without text, a rationale inside a list item, an anchor with an attribute other than `id`, a transposed `fro=` attribute, a duplicate `visibility` (in either order) or `for` attribute, and an unclosed rationale (external-facing or internal)
- **WHEN** each is created, in each notes mode
- **THEN** creation SHALL fail before writing any output with `ORPHAN_RATIONALE`, `DUPLICATE_NTD_ID`, `NTD_WITHOUT_RATIONALE`, `INVALID_RATIONALE` (three times), `INVALID_NTD` (four times), `INVALID_RATIONALE`, `INVALID_NTD` and `INVALID_RATIONALE` respectively, and `INVALID_CREATION_MARKDOC` for the duplicate attributes and unclosed rationales, whose parser diagnostics are read before any note is classified or removed
- **AND** `create` on the command line SHALL refuse a duplicate `visibility` without printing the note and without writing any file
- **AND** in comments mode an anchor in a heading that a text cross-reference shows SHALL fail with `INVALID_NTD`, while footnotes and none modes build it
- **AND** an anchor in a nested list item whose parent (not itself) a text cross-reference shows SHALL build in comments mode
- **AND** an anchor with bold, italic, underline and small caps text, in a heading, a list item and a table cell, SHALL build

#### Scenario: [SDX-MDOC-NTD-07] metadata attributes are kept but never rendered
- **GIVEN** an external-facing rationale with `precedent="Acme MSA s.4"` and an internal one with `source="call notes"`
- **WHEN** the source is created in each mode
- **THEN** neither attribute value SHALL appear in any part of the package
- **AND** the certificate's notes check SHALL list the metadata attribute names `precedent` and `source`

#### Scenario: [SDX-MDOC-NTD-08] a leak of internal text fails the build
- **GIVEN** the issue repro and a lowering transform that appends the internal note's text to the body as a new paragraph, and one that turns the internal note into a second comment
- **WHEN** each is created in comments mode without the opt-in
- **THEN** creation SHALL fail with `CREATION_VERIFICATION_FAILED`, the notes check naming the leaked part (`word/document.xml`, `word/comments.xml`)
- **AND** neither the error message nor the certificate SHALL contain the internal note's text, including when the leak also fails the read-back checks and when it replaces a note footnote's text, whose diagnostics are then withheld
- **AND** a comment range moved within its paragraph onto the same text, even text holding U+2038, SHALL fail the placement check
- **AND** a comment range moved, with its reference, to an identical span in another paragraph SHALL fail the placement check
- **AND** one sentence of a two-sentence internal note leaked into the body, and an internal sentence leaked into an attribute value written with a character reference, SHALL each be named as a leak
- **AND** an author footnote with the same text as a note footnote SHALL not be taken for the note

#### Scenario: [SDX-MDOC-NTD-11] a dropped note may quote text the source renders and the rest of it is still searched
- **GIVEN** the clause "The Provider will perform the {% ntd id="term" %}Services within 30 days{% /ntd %} of the Effective Date." and an internal rationale "Client asked about this line: The Provider will perform the Services within 30 days of the Effective Date. Push for 45."
- **WHEN** it is created in comments, footnotes and none modes
- **THEN** each build SHALL pass, the notes check leaving the quoted sentence out of the leak search (`shownTexts` 1) and still searching the whole note and "Client asked about this line:" (`checkedTexts` 2), with its leak negative controls detected
- **AND** an internal note "<the clause> Push for 45 days and walk away at 60." whose unquoted sentence, or whole text, a lowering transform appends to the body SHALL fail with `CREATION_VERIFICATION_FAILED`, the notes check naming `word/document.xml`, and neither the error nor the certificate SHALL contain that sentence
- **AND** an internal note that is only the clause SHALL build, the certificate recording nothing searched (`checkedTexts` 0, `fullyShownNotes` 1) and its leak negative control as not applicable, and the CLI summary SHALL say that the note only quotes text the document shows
- **AND** a sentence that wraps the clause in internal words, and the clause in other letter case, SHALL be searched and found when leaked, while the clause typed with doubled spaces SHALL count as the clause
- **AND** a note quoting the frontmatter `title` or `header` SHALL count as quoting rendered text, while a note "legal" under `heading-numbers: legal`, a setting never written as text, SHALL be searched and found when leaked, as SHALL a note "PAGE of" under a `page-of-total` footer, whose page fields the DOCX shows as numbers
- **AND** a note quoting a body sentence without its author footnote's reference mark SHALL count as quoting rendered text
- **AND** one dropped note that is only the clause beside another with internal text SHALL run the leak negative controls
- **AND** an internal note whose first paragraph is only the clause and whose second is internal text SHALL pass with its leak negative controls detected
- **AND** an internal note quoting an external-facing note SHALL leave the quote out in comments and footnotes modes, and search it in none mode, where the external note is dropped too

#### Scenario: [SDX-MDOC-NTD-12] edge whitespace of an anchor stays in the body outside the note range
- **GIVEN** "The Buyer shall pay the Purchase Price, in cash." with "the Purchase Price," anchored with a trailing space, with a leading space, and with both, and an external-facing rationale "Confirm the amount."
- **WHEN** each is created in comments, footnotes and none modes
- **THEN** each build SHALL pass and the body paragraph SHALL read "The Buyer shall pay the Purchase Price, in cash."
- **AND** in comments mode the one comment's body SHALL be "Confirm the amount." and its range SHALL start right after "The Buyer shall pay " and end right after "the Purchase Price,", the comment reference following the range end, and the source projection SHALL place the anchor on the same span
- **AND** in footnotes mode the note footnote's reference SHALL follow "the Purchase Price," directly, before the space
- **AND** edge whitespace inside underline or bold formatting, and a soft break, SHALL stay in the body with their formatting outside the range
- **AND** an anchor whose trailing space ends a heading or list item with a `{% #id %}` annotation SHALL read, in every mode, as the same heading or item without notes does, the space before the annotation dropped
- **AND** a comment range widened over the space SHALL still fail the placement check

#### Scenario: [SDX-MDOC-NTD-13] an anchor nested inside another anchor gets its own note range
- **GIVEN** "The Provider is Sample Provider LLC, a [Delaware] limited liability company." with "Sample Provider LLC, a [Delaware] limited liability company" anchored as `outer`, "[Delaware]" anchored inside it as `inner`, and an external-facing rationale on each
- **WHEN** it is created in comments, footnotes and none modes
- **THEN** each build SHALL pass and the body paragraph SHALL read as the source without notes
- **AND** in comments mode the outer comment SHALL cover the whole phrase and the inner comment exactly "[Delaware]", the ranges overlapping, each reference following its own range end, and the source projection SHALL place both anchors on the same spans
- **AND** in footnotes mode the inner note's reference SHALL follow "[Delaware]" and the outer note's reference SHALL follow "limited liability company"
- **AND** anchors nested three deep, anchors sharing both boundaries, and edge whitespace at the start or end of either anchor SHALL build with each range on its own trimmed text
- **AND** a source with nested anchors SHALL still be refused by `pull`
- **AND** the outer comment expected over only the inner text SHALL fail the placement check

#### Scenario: [SDX-MDOC-NTD-14] a cross-reference inside an anchor stays a live field under the note
- **GIVEN** "Text as adjusted under Section 1.01 here." with "as adjusted under" and an `{% xref %}` to Section 1.01 anchored as `n1`, once for each of the default number, `number="bare"` and `number="relative"`, with an external-facing rationale and with an internal one
- **WHEN** each is created in comments, footnotes and none modes
- **THEN** each build SHALL pass, the paragraph SHALL read with the field's number, and the paragraph SHALL hold one REF field with that style's switches
- **AND** in comments mode the comment range SHALL open before the field's begin character and close after its end character, with the reference after the range and the comment covering "as adjusted under" and the number
- **AND** in footnotes mode the footnote reference SHALL follow the field's end character, and in none mode and for the internal note the field SHALL stay as plain body text
- **AND** an anchor holding only a reference, edge whitespace around one, a bold reference, a text reference (`show="text"`), a relative clause number in a list item, and a bare reference inside a nested anchor SHALL build in every mode, each range or footnote reference on its own trimmed text with the field's number
- **AND** a comment range closed before the field, a range start moved inside the field (which reads back at the same text offset), and a source projection that does not place the anchor's cross-reference, even when the same reference appears earlier in the paragraph or its number is projected over the same literal text inside the anchor (in comments and footnotes modes), SHALL each fail the placement check, and the PDF render copy SHALL keep the comment range around a bare field's cached result

#### Scenario: [SDX-MDOC-NTD-09] pull refuses a source with notes and leaves it untouched
- **GIVEN** a created document whose source holds notes, edited in Word
- **WHEN** `pull` runs on it, with and without `--apply`
- **THEN** it SHALL fail with `PULL_NOTES_UNSUPPORTED`, and the source SHALL be unchanged and no pulled source or pull record SHALL be written
- **AND** the refusal SHALL come before the certificate is read, so it is the same with no certificate beside the edited DOCX

#### Scenario: [SDX-MDOC-NTD-10] docx-core comment ranges cover a span of a body paragraph
- **GIVEN** a DocumentSpec whose body paragraph holds a `commentRange` start with two notes, text runs and the matching end
- **WHEN** it is generated
- **THEN** each note SHALL be one comment whose `w:commentRangeStart` precedes the span's first run and whose `w:commentRangeEnd` and reference run follow its last, with ids from the sequence bookmarks share
- **AND** with drafting notes disabled the paragraph SHALL hold no comment markers and no comments part
- **AND** a range in a footnote or header, an unpaired edge, an edge opened twice and a start without notes SHALL fail spec validation

### Requirement: Text beside inline content controls is editable

Compile SHALL admit an edit of a body or table-cell paragraph that holds
inline content controls (`w:sdt` children of the paragraph) when no hunk of
the edit reaches inside a control. Each such control SHALL be kept as one
opaque atom: its `w:sdt` element, including `w:sdtPr` (alias, tag,
placeholder and data binding) and its content, SHALL be byte-identical in the
clean output and the tracked output, which compile SHALL verify, failing
with `CONTENT_CONTROL_PROJECTION_FAILED` otherwise, and no revision SHALL be
written inside it. A pure insertion at a control's edge SHALL be written outside the
control, and the diff SHALL align each control as one unit rather than
by its tokens. Generated text SHALL take its run formatting from runs
outside every control, or from the paragraph mark when the paragraph has no
other text. An edit that changes a control's text, inserts strictly inside it,
removes text across its edge, deletes its paragraph or retains formatting
inside it SHALL fail before mutation, in compile and in validation against
the source, with `CONTENT_CONTROL_EDIT_UNSUPPORTED` naming the control's
alias and tag. A control nested in another inline container SHALL keep its
paragraph read-only. Import SHALL report each control compile protects and
each paragraph compile refuses, so import and compile agree on what is
editable.

#### Scenario: [SDX-MDOC-SDT-01] text before and after an inline control in a body paragraph compiles and the control is kept byte for byte
- **GIVEN** an imported paragraph "This Agreement is entered into by Acme Holdings, Inc. (the "Company") and the Investor named below." whose "Acme Holdings, Inc." is an inline plain-text control with alias, tag, placeholder and data binding
- **WHEN** canonical Markdoc changes words before the control, after it, or removes the whole run before it
- **THEN** the certificate SHALL pass, and the clean and tracked outputs SHALL hold the source's inline control byte for byte with no revision inside it
- **AND** the clean output and the accept-all projection SHALL hold the revised text, and the reject-all projection the source text
- **AND** an edit of plain text that shares a word with the control, or that repeats the control's text before or after it, or beside an empty control placed by its neighbours, SHALL compile the same way
- **AND** where a control's text repeats so often that placing the controls exceeds a fixed bound, compile and validate SHALL both refuse with `FORMATTING_ALIGNMENT_TOO_COMPLEX`
- **AND** where the tracked comparison rewrites a control's markup without changing its text or revisions, in an edited paragraph or an untouched one, the tracked output SHALL hold the source control instead
- **AND** a tracked output whose control differs from the source control in any other way SHALL fail with `CONTENT_CONTROL_PROJECTION_FAILED`

#### Scenario: [SDX-MDOC-SDT-02] an insertion at either edge of an inline control is written outside the control
- **GIVEN** the imported paragraph, and a signature line "By: " whose control ends the paragraph and is its longest run
- **WHEN** words are inserted right after the control, right before it, and after the control that ends the paragraph
- **THEN** each control SHALL be byte-identical in every output
- **AND** the inserted words SHALL sit in runs outside the control without the control's bold formatting

#### Scenario: [SDX-MDOC-SDT-03] an edit inside an inline control or across its edge is refused naming the control
- **GIVEN** the imported paragraph
- **WHEN** an edit replaces the control's text, inserts a word inside it, removes text spanning its edge, retains formatting inside it, or deletes the paragraph
- **THEN** compile and validation SHALL fail with `CONTENT_CONTROL_EDIT_UNSUPPORTED` and reason `inside`, `crosses-edge`, `retain-format` or `delete-paragraph`
- **AND** the diagnostic SHALL name the control as "Company Name" with tag "company_name" and carry its text

#### Scenario: [SDX-MDOC-SDT-04] an inline control in a table cell is kept while the text beside it changes, and block controls stay editable
- **GIVEN** a table cell paragraph "Name: Acme Holdings, Inc., a Delaware corporation" with an inline control, a neighbouring cell holding a block control, and a body block control around a whole paragraph
- **WHEN** text before and after the cell's control is edited, its text is edited, and text inside each block control is edited
- **THEN** the edits beside the inline control and inside the block controls SHALL compile with every control's properties preserved
- **AND** the edit of the inline control's text SHALL fail with `CONTENT_CONTROL_EDIT_UNSUPPORTED`
- **AND** deleting a table row whose cell holds an inline control SHALL compile: the clean output SHALL drop that control, the tracked output SHALL show it deleted with its source properties and text, and every other control SHALL stay byte for byte in both outputs
- **AND** inserting a table column beside cells that hold inline controls SHALL compile, with each control's properties and text the same in the clean output and in the accept-all and reject-all projections
- **AND** a tracked output that shows a different control deleted SHALL fail with `CONTENT_CONTROL_PROJECTION_FAILED`

#### Scenario: [SDX-MDOC-SDT-05] a paragraph inserted beside a paragraph with an inline control takes formatting from text outside the control
- **GIVEN** the imported paragraph and the signature line
- **WHEN** a paragraph is inserted after each of them
- **THEN** the inserted paragraph SHALL hold no content control and none of the control's run formatting, and every source control SHALL be byte-identical in the tracked output
- **AND** an insertion whose formatting source holds text only inside a control SHALL fail with `MIXED_FORMATTING_REQUIRES_DETAIL`

#### Scenario: [SDX-MDOC-SDT-06] import reports each inline control compile protects and each paragraph it cannot edit
- **GIVEN** the imported paragraph, and a paragraph whose control sits inside a smart tag
- **WHEN** each is imported and compiled
- **THEN** `ImportResult.contentControls.protected` SHALL list the first control with its paragraph, offsets, text, alias and tag
- **AND** `ImportResult.contentControls.readOnly` SHALL list the second paragraph with reason `nested-content-control`, an edit of it SHALL fail with `CONTENT_CONTROL_EDIT_UNSUPPORTED`, and the paragraph left unedited SHALL compile

### Requirement: Pull keeps the source's line endings

`docx-markdoc pull` SHALL read a creation source whose lines end in CRLF, a
lone CR, LF or a mix of them as Markdoc reads it, and SHALL find its
frontmatter where Markdoc's tokenizer finds it: the first line, trimmed, is
`---`, and the block closes at the first later line that, trimmed, is `---`.
A header or footer edit SHALL rewrite that block's running-text keys and
SHALL NOT add a second frontmatter block; one pull cannot express SHALL be
reported as a diagnostic and not written. The pulled source SHALL keep the
source's line endings: a source with one kind of ending SHALL get it on every
line. In a mixed source every newline pull copies from the source SHALL keep
its own ending, however far apart the edits are. Each changed region (the
source text pull replaces between two copied runs, against everything
written there) SHALL be aligned on its lines of text: a line of text written
unchanged SHALL keep its ending; between two such lines, the written lines of
text SHALL take the endings of the removed lines of text in order (so a
paragraph or list item retyped from scratch takes its old line's ending),
and the written blank lines those of the removed blank lines in order; any
other written line SHALL take the ending of the line before it. The
alignment is bounded: after the unchanged lines of text at the region's
start and end are set aside, if the count of removed lines left times the
count of written lines left passes 4,000,000 (about 2,000 on each side), only
those start and end lines anchor the region, and the lines between are
paired by class in order. A
running-text key written again SHALL keep the ending of the declaration that
sets it, its last. Where a kept lone CR would come right
before an empty line ending in LF, which would read as one CRLF break, that
empty line SHALL be written with CRLF. The written source SHALL always read
back, line endings aside, as exactly the pulled text; when it cannot, pull
SHALL fail with `PULL_LINE_ENDINGS` and write nothing. The pulled source
SHALL be rebuilt and recorded in those endings.
An LF source SHALL pull exactly as before.

#### Scenario: [SDX-MDOC-PULLEOL-01] a CRLF source takes its header and footer edits and stays CRLF
- **GIVEN** a CRLF creation source with legal headings, a running header and a footer over page numbers, whose build's header and footer text are then edited
- **WHEN** the edits are pulled, alone, beside a body wording edit, and beside an added paragraph
- **THEN** each pull SHALL be complete, the `header:` and `footer:` keys SHALL hold the edited text in the one frontmatter block, and every line of the pulled source SHALL end in CRLF
- **AND** pulling the pulled source against its own build SHALL report no changes

#### Scenario: [SDX-MDOC-PULLEOL-02] an LF source pulls exactly as before
- **GIVEN** the same source with LF line endings and the same edit
- **WHEN** it is pulled
- **THEN** the pull SHALL be complete, the pulled source SHALL hold no CR, and it SHALL equal the CRLF pull's source with CRLF read as LF

#### Scenario: [SDX-MDOC-PULLEOL-03] a mixed source keeps each line its own ending
- **GIVEN** the source with CRLF and LF endings alternating (the opening fence in CRLF, and then in LF), and the source with lone CR endings
- **WHEN** the header and footer edit is pulled
- **THEN** each pull SHALL be complete and the pulled source SHALL have the source's endings line for line, the rewritten `header:` and `footer:` lines keeping the endings of the lines they replace
- **AND** a source mixing CRLF, a lone CR and LF whose footer is removed in Word SHALL keep the blank line after the lone CR, written with CRLF, and SHALL pull complete
- **AND** a mixed source with `x-` metadata lines between its running-text keys, whose header is removed and footer text changed in Word, SHALL pull complete with the rewritten `footer:` line keeping its own ending and every metadata line keeping its own
- **AND** a header declared twice SHALL be rewritten with the ending of its last declaration, the one that sets it

#### Scenario: [SDX-MDOC-PULLEOL-04] a CRLF source with no frontmatter gains one CRLF frontmatter block
- **GIVEN** a CRLF creation source with no frontmatter, whose build gains a header in Word
- **WHEN** the edit is pulled
- **THEN** the pull SHALL be complete and the pulled source SHALL be one CRLF frontmatter block holding the `header:` key above the unchanged source

#### Scenario: [SDX-MDOC-PULLEOL-05] frontmatter is found where Markdoc finds it, so no second block is written
- **GIVEN** the CRLF source with a byte-order mark before its opening fence, and the CRLF source with whitespace around its fences
- **WHEN** the header and footer edit is pulled
- **THEN** each pull SHALL be complete and SHALL rewrite the keys in the existing block, leaving the mark and the fences as written

#### Scenario: [SDX-MDOC-PULLEOL-06] pull --apply writes the CRLF file the pull record names and create builds it unchanged
- **GIVEN** a CRLF source created with the CLI, whose DOCX's header and footer are then edited
- **WHEN** `pull --apply` runs, and the pulled source is created and pulled against its own build
- **THEN** the written `.pulled.mdoc` SHALL be the CRLF source with the edited keys, the source SHALL be unchanged, and the pull record SHALL hash exactly the written bytes
- **AND** the second pull SHALL exit 0 with no changes

#### Scenario: [SDX-MDOC-PULLEOL-07] untouched lines keep their endings however far apart the edits are
- **GIVEN** 2,001 and 50,000 lines alternating CRLF and LF, each pulled with lines added at the top (1 and 1,999) and the last line replaced, a CRLF/LF source whose first word is changed in Word into a copy of the next line, an LF paragraph and an LF list item after CRLF lines retyped from scratch, an LF paragraph retyped right before a `{% section %}` tag (alone and with the section's header rewritten), an LF and a CRLF paragraph retyped together before such a tag, a line deleted by one batch of splices and written again in its place by a later one, and 500 random sources in CRLF, lone CR and LF under random splices, insertions sharing a start with another splice included, checked against an oracle that tracks each original newline
- **WHEN** the pulled source is written in the source's endings
- **THEN** every line outside the edits SHALL keep its own ending, an added line SHALL take the ending of the line before it and a replacing line the ending of the line it replaces, the changed line SHALL keep its own ending rather than its twin's, the retyped paragraphs and list item and the line written again SHALL keep the endings of the lines they replace, a blank separator pull writes taking a blank line's ending, and every written text SHALL read back as exactly the pulled text
- **AND** an unchanged text SHALL be written back byte for byte

### Requirement: Creation validation reports every error in one run

`validate --create` and `create` SHALL report every error a creation source's
checks find in one run, rather than stopping at the first. Each top-level
block, list item, table cell, quoted or footnote paragraph, inline text run
or tag, frontmatter line, footnote pairing, id and cross-reference SHALL be
checked on its own, so an error in one never keeps another from being
reported; a check of a whole paragraph (an empty block, an unclosed bracket)
SHALL run only when its parts passed. Within one of them, the
first error SHALL end its checks, so a check that depends on an earlier one
never reports a consequence of the earlier error, and one problem SHALL give
one error: a cross-reference whose own options were refused, or that names an
id refused for its place or spelling, SHALL NOT also be reported as naming no
target, and a footnote reference without a valid id or refused where it
sits SHALL NOT also be reported as unpaired. The heading-numbering and run-in outline rules SHALL each stop at
their first error. Each of the frontmatter's checks across keys SHALL run
only when the lines it reads parsed. The page-break and section placement rules SHALL
be reported with the grammar's errors. No check SHALL be added or changed, and
each error's code, message and line SHALL be those the check reported when it
was the only error.

Each command SHALL print one `ERROR <code>: <message> (line N)` line per error
(without ` (line N)` for an error with no line), in source order: frontmatter
errors by the line they sit on, errors with a line by that line, and
document-wide errors without a line last; errors on one line keep the order
they were found in, and an identical error SHALL be printed once. It SHALL
then exit 1. `create` SHALL print the same lines as `validate --create`
before it makes its output directory or takes its lock, and SHALL write
nothing.

Where an error leaves nothing reliable for a later check to read, that check
SHALL NOT run on a guess, and the command SHALL print one
`NOTE CREATION_CHECKS_NOT_RUN: <message>` line per such check after the
errors: a Markdoc parse error SHALL stop the grammar checks; a failed
`heading-numbers` line (or an unknown key taken for it) SHALL stop the checks
that depend on heading numbering, while an `{% xref %}` naming no target is
still reported; a failed `fill-ins` line SHALL stop the bracket fill-in
checks; a failed `notes` line on a source with notes to draft and no notes
mode from the caller SHALL stop the notes checks; notes to draft that fail
SHALL report their first error, and the rest of the source SHALL be checked
with the notes set aside; and with `--warn-on-bare-xref` or
`--fail-on-bare-xref`, the plain-text reference scan, which reads the rendered
numbers, SHALL run only on a source without errors.

The library SHALL throw a `CreationValidationError`, a `DocxMarkdocError`
whose `code`, `message` and `details` are those of the first error found, as
a run that stopped there threw it, whose `issues` list every error in the
order printed (each message without the ` (line N)` suffix, its line apart),
and whose `notRun` lists the checks that did not run.
`parseCreationFrontmatter` SHALL throw every bad frontmatter line the same
way. A source without errors, and the bare-reference flags on one, SHALL
behave as before.

#### Scenario: [SDX-MDOC-ALLERR-01] the issue repro reports all three errors in source order and create writes nothing
- **GIVEN** the issue's source: an `{% xref %}` to a missing id on line 8, HTML on line 10 and an image on line 12
- **WHEN** `validate --create` runs on it
- **THEN** stderr SHALL hold exactly `ERROR XREF_UNKNOWN_ID … (line 8)`, `ERROR UNSUPPORTED_HTML … (line 10)` and `ERROR UNSUPPORTED_CREATION_SYNTAX … (line 12)`, in that order, stdout SHALL be empty and the exit code 1
- **AND** `create --no-pdf` SHALL print the same stderr, exit 1 and leave the source's directory as it was

#### Scenario: [SDX-MDOC-ALLERR-02] the first error found stays the error code message and details
- **GIVEN** the issue's source
- **WHEN** `lowerCreationMarkdoc`, `lintCreationSource` and `createDocumentFromMarkdoc` run on it
- **THEN** each SHALL throw a `CreationValidationError`, which is a `DocxMarkdocError`, with the first error found (the HTML on line 10) as its code, message and details, and its three issues in source order without the line suffix
- **AND** a source with one error SHALL print exactly the one line it printed before

#### Scenario: [SDX-MDOC-ALLERR-03] frontmatter body and structure errors are all reported
- **GIVEN** a source with a misspelt frontmatter key, two bad frontmatter values, two consecutive page breaks, HTML in a list item, an empty fill-in in a centred block, an xref to a bullet item and an xref to a missing id
- **WHEN** its creation checks run
- **THEN** every one SHALL be reported, the frontmatter lines first in their order, then the rest by line
- **AND** a `NOTE CREATION_CHECKS_NOT_RUN` line SHALL say the bracket fill-ins were not checked
- **AND** `parseCreationFrontmatter` SHALL throw all three frontmatter errors, the first as its code and message

#### Scenario: [SDX-MDOC-ALLERR-04] a Markdoc parse error stops the later checks and says so
- **GIVEN** a source with a misspelt frontmatter key, an unclosed `{% center %}` and HTML after it
- **WHEN** `validate --create` runs on it
- **THEN** it SHALL report the frontmatter error and the Markdoc parse errors, and SHALL NOT report the HTML
- **AND** a `NOTE CREATION_CHECKS_NOT_RUN` line SHALL say the grammar checks did not run, and with the bare-reference scan asked for, another SHALL say the scan did not run

#### Scenario: [SDX-MDOC-ALLERR-05] a check that depends on an earlier one stops and one bad thing gives one error
- **GIVEN** an xref with a bad `show` naming a missing id, an xref with a malformed id, an xref to an id on a paragraph, a footnote without an id, a run-in paragraph with a bad level before an article and a section, a `####` heading under heading numbers, a text run with two HTML tags, an empty fill-in alone in a paragraph, a footnote reference inside literal text (with and without its body), HTML before a balanced bracket fill-in, a lone page break, and a frontmatter `footer-align` beside an empty `footer`
- **WHEN** the creation checks run on each
- **THEN** each SHALL report exactly one error for its one problem
- **AND** two paragraphs with HTML SHALL report one error each, two bad xrefs in one paragraph SHALL each be reported, an ordinary footnote reference without a body beside the refused one SHALL still be reported, and a bad `header-align` SHALL NOT keep `footer-align`'s need for footer text from being reported

#### Scenario: [SDX-MDOC-ALLERR-06] a frontmatter value later checks depend on stops them and says so
- **GIVEN** a source whose `heading-numbers` value is misspelt (or whose key is), with an xref to a heading, an xref to a missing id and HTML
- **WHEN** its creation checks run
- **THEN** the frontmatter error, the missing id and the HTML SHALL be reported, the xref to the heading SHALL NOT be reported as unnumbered, and a note SHALL say the heading-numbering checks did not run
- **AND** a bad `notes` value on a source with notes to draft SHALL report the frontmatter error and the HTML, with a note that the notes were not checked

#### Scenario: [SDX-MDOC-ALLERR-07] notes to draft that fail leave the rest of the source checked
- **GIVEN** a source with a rationale naming no anchor, HTML and an xref to a missing id
- **WHEN** its creation checks run
- **THEN** the orphan rationale, the HTML and the missing id SHALL all be reported, with the orphan rationale as the error's code
- **AND** a note SHALL say the remaining notes were not checked
- **AND** an anchor without text SHALL be one error, its paragraph not reported again as empty

#### Scenario: [SDX-MDOC-ALLERR-08] bare-reference flags keep their behaviour and say when the scan did not run
- **GIVEN** a clean source with a typed section reference, and the same source with HTML added
- **WHEN** `validate --create` runs on each, with no flag, `--warn-on-bare-xref` and `--fail-on-bare-xref`
- **THEN** the clean source SHALL behave as before: no output and exit 0, one warning and exit 0, one error and exit 1
- **AND** the source with HTML SHALL report its error, with a note that the scan did not run only when a flag asked for it


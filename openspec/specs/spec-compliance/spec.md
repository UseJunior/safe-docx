# spec-compliance Specification

## Purpose
TBD - created by archiving change add-ecma-376-conformance-framework. Update Purpose after archive.
## Requirements
### Requirement: Top-level conformance directory

The repository SHALL host conformance machinery at a top-level directory
`spec-compliance/` rather than under `openspec/`, so the registry survives
a future migration off OpenSpec.

#### Scenario: registry lives outside openspec/

- **GIVEN** a clone of the repository
- **WHEN** a contributor reads `spec-compliance/registry/ecma-376.md`
- **THEN** the registry SHALL be parseable without invoking the OpenSpec
  CLI or any OpenSpec-specific grammar
- **AND** the file SHALL define stable serial IDs of the form
  `[ECMA-PART<N>-<section>]`

#### Scenario: framework lives inside openspec/

- **GIVEN** the OpenSpec capability `spec-compliance`
- **WHEN** `openspec validate add-ecma-376-conformance-framework --strict`
  is run with OpenSpec 1.3.1
- **THEN** the command SHALL return `Change '…' is valid`

#### Scenario: registry is multi-spec by design

- **GIVEN** the registry directory contains only `ecma-376.md`
- **WHEN** a sibling file `whatwg-dom.md` (or any other spec) is added
- **THEN** the lint and generator SHALL operate over `registry/*.md`
  without code changes

### Requirement: `@conformance` JSDoc tag grammar

Source code SHALL cite external specifications via a JSDoc `@conformance`
tag whose value matches `<SPEC> edition <N>, Part <N> § <SECTION>` and
resolves to a registry section ID.

#### Scenario: valid tag resolves to a known section

- **GIVEN** a registry entry `[ECMA-PART1-17-16-13]`
- **WHEN** a JSDoc block contains `@conformance ECMA-376 edition 5, Part 1 § 17.16.13`
- **THEN** the citation-hygiene lint SHALL accept the tag

#### Scenario: tag value missing an edition fails

- **WHEN** a JSDoc block contains `@conformance ECMA-376 Part 1 § 17.16.13` (no edition)
- **THEN** the lint SHALL fail with a grammar error

#### Scenario: tag value pointing at an unknown section fails

- **WHEN** a JSDoc block contains `@conformance ECMA-376 edition 5, Part 4 § 99.99.99`
- **THEN** the lint SHALL fail with an unknown-section error

#### Scenario: tag value containing an issue reference fails

- **WHEN** a JSDoc block contains `@conformance ECMA-376 edition 5, Part 1 § 17.16.13 (#217)`
- **THEN** the lint SHALL fail; the `#NNN` reference MUST move to a
  `@see` tag or surrounding prose

### Requirement: Conformance-gap escape hatch

Source code intentionally diverging from a normative requirement SHALL use a `@conformance-gap` tag (form: `@conformance-gap <SPEC> <citation> — <reason>`) in place of `@conformance`, so the coverage report classifies the site as a known deliberate gap rather than a missing claim.

#### Scenario: gap tag with a reason passes the lint

- **GIVEN** a JSDoc block with `@conformance-gap ECMA-376 edition 5, Part 1 § 17.16.13 — Word ≤ 2010 deviates`
- **THEN** the lint SHALL accept the tag and the coverage report SHALL
  classify the site as `intentional-gap`

#### Scenario: gap tag without a reason fails

- **WHEN** a JSDoc block contains `@conformance-gap ECMA-376 edition 5, Part 1 § 17.16.13` (no em-dash + reason)
- **THEN** the lint SHALL fail

### Requirement: Scoped citation-hygiene lint

The lint SHALL examine JSDoc blocks attached to top-level declarations
AND file-leading JSDoc blocks under `packages/*/src/**`, excluding test
files, `__tests__/` directories, `docs/`, `verification/`,
`packages/docx-core/SUPPORT.md`, and OpenSpec change/spec directories.

#### Scenario: file-leading JSDoc claim is in scope

- **GIVEN** `packages/docx-core/src/footnotes.ts` whose first JSDoc block
  is the file-leading module comment
- **WHEN** that block mentions "ECMA-376"
- **THEN** the block MUST carry `@conformance` or `@conformance-gap`,
  or the lint SHALL fail

#### Scenario: test description with ECMA-376 mention requires `.conformance()`

- **GIVEN** a test file with `describe('ECMA-376 fragmentation', …)` or
  `it('emits per ECMA-376 §17.16.13', …)`
- **WHEN** the test does not call `testAllure.conformance({…})`
- **THEN** the lint SHALL fail

#### Scenario: SUPPORT.md ECMA-376 mentions are out of scope

- **GIVEN** `packages/docx-core/SUPPORT.md` mentioning "ECMA-376" in the
  element vocabulary tables
- **WHEN** the lint runs
- **THEN** the lint SHALL NOT fail for those mentions

### Requirement: Registry entries bind to vendored XSD declarations

Every registry entry SHALL include a `schemaRef:` field with the grammar
`<repo-relative-path>#<kind>:<name>` where `<kind>` is `element`, `type`,
or `attribute`, and the lint SHALL fail if the cited declaration does
not exist in the named XSD.

#### Scenario: schemaRef resolves to a real element declaration

- **GIVEN** `schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:delInstrText`
- **WHEN** the lint parses `wml.xsd` via `fast-xml-parser`
- **THEN** the lookup SHALL find `<xsd:element name="delInstrText" .../>`
  at line 1750 and pass

#### Scenario: schemaRef pointing at a non-existent type fails

- **GIVEN** `schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_DelText`
- **WHEN** the lint parses `wml.xsd`
- **THEN** no `<xsd:complexType name="CT_DelText" .../>` is found and the
  lint SHALL fail (the correct declaration is `CT_Text` or
  `element:delInstrText`)

#### Scenario: schemaRef accepts both xsd: and xs: namespace prefixes

- **GIVEN** a registry entry with `schemaRef:` pointing at an OPC schema
  (which uses the `xs:` prefix) and another pointing at a Part 1 schema
  (which uses `xsd:`)
- **WHEN** the lint resolves both
- **THEN** both SHALL succeed

### Requirement: Non-Goals are first-class registry statements

The registry SHALL list explicitly out-of-scope sections under a
`## Non-Goals` heading using the same `[ECMA-PART<N>-<section>]` ID
grammar, and the lint SHALL reject any annotation pointing at a Non-Goal.

#### Scenario: annotation pointing at a Non-Goal fails

- **GIVEN** a Non-Goal entry `[ECMA-PART1-17-99]`
- **WHEN** source code contains `@conformance ECMA-376 edition 5, Part 1 § 17.99`
- **THEN** the lint SHALL fail

### Requirement: CONFORMANCE.md is generated and README files link to it

The repository SHALL generate `spec-compliance/CONFORMANCE.md` from the
registry, and the drift check `npm run check:conformance-doc` SHALL fail if
that output disagrees with the committed version. Canonical and localized
README files SHALL link to `spec-compliance/CONFORMANCE.md` without
reproducing generated claim counts.

#### Scenario: hand-editing CONFORMANCE.md fails drift

- **GIVEN** a registry with three entries
- **WHEN** a contributor edits `spec-compliance/CONFORMANCE.md` directly
  without touching the registry
- **THEN** `npm run check:conformance-doc` SHALL fail on the diff

#### Scenario: registry edit without regeneration fails drift

- **WHEN** a contributor adds a new section to `registry/ecma-376.md`
  but does not run the generator
- **THEN** `npm run check:conformance-doc` SHALL fail because the generated
  `CONFORMANCE.md` is out of date

#### Scenario: README provides progressive disclosure

- **WHEN** a reader inspects the canonical or a localized README
- **THEN** the README SHALL link to `spec-compliance/CONFORMANCE.md`
- **AND** it SHALL NOT reproduce generated section, Non-Goal, or gap counts

#### Scenario: localized README links are translated

- **GIVEN** localized READMEs such as `README.es.md`, `README.zh.md`,
  `README.pt-br.md`, and `README.de.md`
- **WHEN** a reader opens a localized README
- **THEN** it SHALL carry hand-translated static content that links to
  `spec-compliance/CONFORMANCE.md`

### Requirement: `testAllure.conformance({…})` helper

The `packages/allure-test-factory` package SHALL expose a
`testAllure.conformance({ spec, edition, part, section })` method that
emits a structured Allure label `label('conformance', '<SPEC>/edition-<N>/part-<N>/<SECTION>')`
and mirrors the existing `.openspec(…)` hook pattern.

#### Scenario: helper emits structured label

- **GIVEN** a test calling `testAllure.conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.16.13' })`
- **WHEN** the test runs
- **THEN** the Allure result SHALL include
  `label('conformance', 'ECMA-376/edition-5/part-1/17.16.13')`
- **AND** the helper SHALL NOT overload the `story` label

### Requirement: CI gates publish conformance checks explicitly

The mandated pre-submit chain in `AGENTS.md` SHALL name
`check:conformance-citations` and `check:conformance-doc` directly, not
hide them behind `check:spec-coverage`, so contributors see conformance
as a top-level concern.

#### Scenario: pre-submit chain runs both new checks

- **GIVEN** the documented pre-submit chain in `AGENTS.md`
- **WHEN** a contributor reads the chain command line
- **THEN** both `npm run check:conformance-citations` and
  `npm run check:conformance-doc` SHALL appear by name

#### Scenario: preflight:ci includes both new checks

- **GIVEN** the root `package.json` script `preflight:ci`
- **THEN** the script SHALL invoke both new conformance checks
  alongside existing checks

### Requirement: Annotation hyperlink relationship evidence

The conformance registry SHALL bind annotation hyperlink import and emission to
ECMA-376 5th edition Part 1 § 17.16.22 for the `w:hyperlink` relationship
reference, Part 2 § 6.5.2.3 for the owning part Relationships part, and Part 2
§ 6.5.3.4 for relationship identifiers, types, targets, and target modes.
Implementation JSDoc and focused tests SHALL use the structured citation forms
enforced by the repository conformance checks.

#### Scenario: [SDX-CONF-16] annotation hyperlink citations resolve

- **WHEN** annotation hyperlink import, relationship allocation, and projection claims are checked
- **THEN** every cited edition, part, and section SHALL resolve to a targeted registry entry backed by vendored normative schemas
- **AND** issue #956 SHALL appear only as non-normative `@see` context

### Requirement: Immutable ECMA-376 source artifact manifest

The repository SHALL preserve unchanged official ECMA-376 Parts 1-4 ZIP
publications and SHALL verify each artifact against both `SHA256SUMS` and a
machine-readable artifact manifest containing edition, part, title,
publication date, path, checksum, source URL, and copyright status.

#### Scenario: Official artifact identity is reproducible

- **WHEN** `npm run check:ecma-376-coverage` runs
- **THEN** every vendored ZIP SHALL match its manifest SHA-256
- **AND** `SHA256SUMS` SHALL contain exactly the same artifact set
- **AND** the existing Strict, Transitional, and OPC schema trees SHALL match
  the corresponding nested official XSD archives byte for byte

### Requirement: Generated ECMA-376 vocabulary

The repository SHALL generate raw OOXML vocabulary metadata and TypeScript
constants from declarations in a schema archive nested inside an official
vendored ZIP, and every generated entry SHALL record its source artifact
checksum and schema locator.

#### Scenario: Seeded declaration is absent

- **GIVEN** a vocabulary seed names an element or attribute absent from the source XSD
- **WHEN** the generator runs
- **THEN** generation SHALL fail before updating committed outputs

#### Scenario: Generated TypeScript drifts

- **GIVEN** the generated TypeScript vocabulary differs from generator output
- **WHEN** `npm run check:ecma-376-coverage` runs
- **THEN** the check SHALL fail with a regeneration instruction

#### Scenario: Ambiguous schema declaration name

- **GIVEN** a seeded element or attribute name occurs under multiple owning declarations
- **WHEN** vocabulary metadata is generated
- **THEN** every matching owning type or group path SHALL be recorded

### Requirement: Semantic OOXML references remain explicit

Hand-authored semantic groups SHALL consume generated raw vocabulary constants
and SHALL identify their spec-reference manifest entry with an `@ooxmlSpec`
tag. The spec-reference manifest SHALL classify each seeded reference with a
coverage status and related source and tests.

#### Scenario: Initial field-fragmentation linkage is complete

- **WHEN** the ECMA-376 coverage check scans source
- **THEN** each initial spec-reference ID SHALL have an `@ooxmlSpec` linkage
- **AND** the field-fragmentation group SHALL use generated constants for
  `w:fldChar`, `w:instrText`, and `w:delInstrText`

#### Scenario: Reference metadata disagrees with canonical registry

- **GIVEN** a spec-reference record whose edition, part, or section differs
  from its related canonical registry entry
- **WHEN** `npm run check:ecma-376-coverage` runs
- **THEN** the check SHALL fail

#### Scenario: Duplicate manifest identity

- **GIVEN** duplicate spec-reference IDs or vocabulary constants
- **WHEN** `npm run check:ecma-376-coverage` runs
- **THEN** the check SHALL fail deterministically

### Requirement: Honest generated coverage report

The repository SHALL generate a report summarizing spec-reference coverage
statuses and generated vocabulary use, and the report SHALL state that unlisted
prose requirements remain not yet covered.

#### Scenario: Coverage report is stale

- **WHEN** manifests or source usage change without regenerating the report
- **THEN** `npm run check:ecma-376-coverage` SHALL fail

### Requirement: Versioned external conformance explorer contract

The repository SHALL generate a deterministic, schema-validated external
manifest that composes Safe DOCX registry sections, referenced schema
declarations, and capability-axis claims without replacing any authoritative
source artifact. The manifest SHALL carry an explicit contract version and
SHALL preserve targeted, Non-Goal, positive, gap, preservation-only, and
untested states without collapsing them into a boolean conformance claim.

#### Scenario: Downstream consumer reads one stable contract

- **GIVEN** the conformance registry, vendored schemas, and capability
  projection pass their existing checks
- **WHEN** the explorer exporter runs
- **THEN** it SHALL produce one JSON document that validates against the
  checked-in contract schema
- **AND** each exported record SHALL retain its source-owned stable identity
  and bounded status

#### Scenario: Unsupported state is exported honestly

- **GIVEN** a registry Non-Goal or a capability-axis row classified as
  `gap`, `non-goal`, or `untested`
- **WHEN** the manifest is generated
- **THEN** the output SHALL preserve that negative state
- **AND** SHALL NOT infer positive support from a citation, schema declaration,
  or source path

### Requirement: Stable cross-repository join identities

The explorer manifest SHALL expose section tuples, complete schema references,
and neutral capability-axis identities as stable joins. It SHALL expose neutral
scenario IDs only from existing validated mappings. QName, display title,
file/line-derived corpus identifiers, and repository paths alone SHALL NOT be
treated as globally unique join keys.

#### Scenario: Reused schema local name remains unambiguous

- **GIVEN** the same XML local name is declared in multiple schema contexts
- **WHEN** declaration records are exported
- **THEN** their identities SHALL retain schema reference, declaration kind,
  target namespace, and conformance-class context sufficient to distinguish
  them

#### Scenario: Renderer joins a capability claim to neutral data

- **GIVEN** a Safe DOCX projection row for a neutral capability and axis
- **WHEN** tests-renderer joins it to its independently pinned neutral registry
- **THEN** the join SHALL use `capabilityId + axis`
- **AND** the Safe DOCX manifest SHALL NOT duplicate the neutral capability
  definition or cross-implementation result

### Requirement: Deterministic generation and semantic drift checks

The explorer manifest SHALL be byte-identical for identical repository inputs,
SHALL NOT embed timestamps or Git HEAD, and SHALL be guarded by schema,
inventory, join, reference-resolution, and generated-output drift checks.

#### Scenario: Repeated generation is stable

- **GIVEN** no authoritative input changes
- **WHEN** the exporter runs twice on different dates or branches at the same
  content state
- **THEN** the generated bytes SHALL be identical

#### Scenario: Export omits or duplicates an authoritative record

- **GIVEN** a registry section, referenced schema declaration, or selected
  capability-axis row is missing from or duplicated in generated output
- **WHEN** the semantic check runs
- **THEN** the check SHALL fail before publication

#### Scenario: Generated artifact is stale

- **WHEN** an authoritative input changes without regenerating the explorer
  manifest
- **THEN** the drift check SHALL fail with a regeneration instruction

### Requirement: Downstream snapshot provenance belongs to the renderer

The Safe DOCX exporter SHALL omit self-referential build provenance such as
current commit and generation time. Consumer documentation SHALL require
tests-renderer to pin the exact Safe DOCX revision and content checksum beside
its committed snapshot, and production renderer builds SHALL not fetch mutable
remote data.

#### Scenario: Renderer refreshes its Safe DOCX snapshot

- **WHEN** tests-renderer imports a new explorer manifest
- **THEN** its refresh process SHALL record the exact Safe DOCX commit and
  manifest checksum
- **AND** a subsequent production build SHALL use that committed snapshot
  without a network fetch


# Change: Preserve inline content controls during rebuild comparison

## Why

Rebuild comparison reconstructs each paragraph from leaf atoms. Inline `w:sdt`
ancestry is currently flattened, so an unrelated edit in the same paragraph can
silently remove a content control and its extension metadata. Minimal-save
restoration can mask this loss, but it does not repair the rebuild path.

## What Changes

- Add a small opaque-node descriptor to the comparison atom model so a supported
  container boundary can retain its semantic XML payload and effective namespace
  context without modeling unknown extension names.
- Capture unchanged inline `w:sdt` nodes as opaque boundaries and re-emit each
  boundary exactly once, in atom order, while applying edits outside the control.
- Define fail-closed ownership, collision, ordering, nesting, mutation, and
  namespace rules for opaque passthrough.
- Add forced-rebuild structural tests for inline SDTs and a separately labeled
  real-document no-regression corpus measurement for the repository's block-SDT
  documents.
- Pin the merged docx-platform-tests revision containing the two neutral content-
  control scenarios and refresh the capability projection.

## Impact

- Affected specs: `docx-comparison`, `cross-implementation-conformance`,
  `spec-compliance`
- Affected code: comparison atom types/atomizer/rebuild reconstructor, focused
  integration fixtures/tests, ECMA-376 registry, DPT pin and capability projection
- Ref: #582

## Archived without spec changes

Shipped in #607. #898 removed forced rebuild, so the docx-comparison delta and the rebuild-evidence clauses describe nothing that runs. Its docx-platform-tests pin was later replaced by `ba9936af` (preserve-block-sdt-on-rebuild). The `mc:Ignorable` effective-scope preprocessing (SDX-SDT-07) still holds in `scripts/check_emitted_document_schema.mjs` and its tests, apart from its forced-rebuild clause; it is not promoted here. Scenario XIMPL-09 is still live and not canonical: `cross-implementation-suite.test.ts` runs both neutral content-control scenarios at the pinned suite commit and accepts only `pass` or `pass-divergent` for the normative scenario and only `invariant-pass` for the metamorphic one. Canonical cross-implementation-conformance specifies the self-check and the pin but not this per-oracle acceptance rule; promoting it is deferred to a new change. It was archived with `--skip-specs`, so canonical specs are unchanged.

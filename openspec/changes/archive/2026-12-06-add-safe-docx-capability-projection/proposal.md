# Change: Add the SafeDocX capability evidence projection

## Why

SafeDocX and the neutral DOCX platform suite currently describe related
conformance evidence in separate inventories. A pinned projection is needed so
SafeDocX can make per-axis support statements without owning or silently
rewriting the neutral capability definitions.

## What Changes

- Vendor the exact neutral capability, profile, and scenario-mapping inputs at
  a reviewed upstream commit, with version and content-hash provenance.
- Add a SafeDocX-owned per-capability/per-axis status and evidence manifest.
- Validate the upstream denominator, exact measured-row inventory, pinned
  neutral-result evidence, status vocabulary, and formal-verification claim
  boundaries.
- Generate deterministic machine-readable and human-readable reports and wire
  their drift check into repository preflight.

## Impact

- Affected specs: `spec-compliance`
- Affected code: `spec-compliance/capabilities/`, `spec-compliance/generated/`,
  `scripts/`, root package scripts and CI preflight
- Runtime API compatibility: no runtime or published-package changes

## Archived without spec changes

Shipped in #603. The capability-projection generator is current, but its Lean scope scenario and Lean report clause were stripped in #826. Applying the delta would make the removed parts canonical, so it was archived with `--skip-specs` and canonical specs are unchanged. Canonical specs cover some of the current behaviour only in general terms (for example, tagged publication's ownership of text-box and ancillary stories and its formatting and field gates); the detailed clauses here were not incorporated, and restating them belongs in a new change.

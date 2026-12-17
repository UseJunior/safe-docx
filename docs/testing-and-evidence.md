# Testing And Evidence

Safe Docx documents intended behavior as scenarios and tests it at several boundaries. These layers provide different kinds of evidence; no single layer proves the entire implementation.

## Behavioral Contracts

The owning package documents its public behavior. Use the linked tests, reader
oracles, and schema evidence to check the claims. The [historical requirements
and proposals](https://github.com/UseJunior/safe-docx/tree/b28c8e6b7753836a844defae47a83ae2d4fd3335/openspec)
remain available in Git.

## Automated Tests

| Test layer | Purpose |
|---|---|
| Unit tests | Exercise individual parsing, editing, and serialization rules |
| Integration tests | Run complete document operations across package boundaries |
| Document fixtures | Exercise realistic DOCX shapes, side parts, and tracked revisions |
| Property tests | Explore generated inputs and invariants beyond named examples |
| Differential tests | Compare two implementations over the same defined projection |
| Reference oracles | Compare selected behavior with tools such as LibreOffice |

Tests use shared DOCX builders and OOXML fixtures so repeated package shapes have one canonical implementation.

## Diagnosing A Comparison Failure

Automated tests cover named shapes. Diagnosing a comparison failure on a document outside the corpus is a separate procedure, because some failure classes leave extracted text unchanged and therefore pass every text-level check. The [comparison failure diagnosis guide](comparison-failure-diagnosis.md) states those classes, the structural detectors that catch them, and the criterion a diagnostic run has to clear before it counts as a pass.

## ECMA-376 Evidence

OOXML behavior can carry:

- an `@conformance` source citation;
- matching `@conformance` comments on executable tests;
- a registry entry with a normative schema reference;
- structural validation against vendored schemas.

The generated [conformance report](../spec-compliance/CONFORMANCE.md) is the index of claimed sections and explicit non-goals.

## Independent Verification

The [release verifier](../packages/docx-release-verifier) checks the finished
DOCX independently of the generator. It checks exact Accept and Reject text,
edit minimality, package and native-comment integrity, caller expectations, and
renderer evidence bound to the artifact. Review the finished document before
delivery.

The [LibreOffice oracle test](../packages/docx-core/src/integration/libreoffice-oracle-trust-boundary.test.ts)
compares the characterized paragraph structure of Accept and Reject against
the TypeScript engine. It requires a usable local LibreOffice installation.
Its assertions cover paragraph structure. Formatting fidelity has separate
tests, including the [comparison formatting projection suite](../packages/docx-compare/src/tagged/formattingFidelity.test.ts).

See the [trust and conformance guide](trust-and-conformance.md) for evidence
boundaries and the scope of the vendored schemas.

## Public evidence URLs

The CI Pages job stages the index and deep-link fallback for
`tests.safedocx.com`. Keep that custom domain attached to the repository's
GitHub Pages deployment. The legacy trust routes and
`/tests-corpus.schema.json` are handled by `site/vercel.json`. Apply that
configuration to the public site and verify both the extensionless and
`index.html` traceability URLs after deployment.

## Redundant checks removed

- The comparator had two identical checks for the default formatting switch.
  The retained test failed when the default was temporarily changed to
  `false`. The tagged-tree scope-mismatch test retains its structural assertions.
- The MCP quote-normalization mapping case only asserted a constant. The
  whitespace, smart-quote, and optional-quote matching cases still exercise
  the matcher.
- Core paragraph-merge tests still check the executable Accept and Reject
  projections. The removed case checked wording in a historical reader report.
  The comparator's historical rollback check is likewise recorded in its
  [revision contract](../packages/docx-compare/docs/revision-contract.md).

# Change: Define the docx-compare 1.0 contract (errors, limits, diagnostics, determinism)

## Why

`@usejunior/docx-compare` is heading for a 1.0 release that a buyer or integrator can rely on, but its contract today is implicit:

- Errors share no base class or code. A caller cannot tell "this input holds content the engine does not support" from "the engine's own proof refused the result" from "the input is malformed" from an internal bug without matching class names, and a duplicate install breaks `instanceof` matching.
- A broad catch swallows unexpected errors on one path, and several deliberate fallbacks (a capped alignment, a note definition carried whole) are not reported, so a degraded comparison looks identical to a full one.
- There are no input limits: an archive's entry count, inflated size and compression ratio are unchecked, and XML parsing writes to the console on malformed input.
- Output bytes depend on the system clock even when the caller fixes `date` (zip entry timestamps), and the alignment stages have no time budget.
- The package root exports 98 symbols, including internals, test seams that switch the proofs off, and 22 overdue deprecated exports; the Markdoc integration depends on an undocumented part of that surface.

The production-hardening plan (Step 0 item 0.7) writes the contract down first, so that Steps 1–7 implement against it and the API report diff of each commit can be checked against it.

## What Changes

- **Error families with stable codes.** Every error the comparison raises carries a string `code`, a `family`, and optional `hint`, `detail` and `cause`. Families: `UnsupportedContent` (the existing typed refusals, re-parented), `ComparisonProofFailure` (the publication gate refused its own result; never an acceptable refusal), `ComparisonInputError` (malformed or over-limit input), `ComparisonTimeout` (the time budget ran out), and `ComparisonInternalError` (anything else, wrapped once at the public boundary with `cause`). Option misuse keeps throwing `TypeError`. Callers discriminate on `code`.
- **Input admission.** One check, before any archive is opened, on both public entry points: input type, CFB/OLE2 (`.doc`, encrypted packages), non-zip, entry count, per-entry and total inflated size, and compression ratio. Defaults sit well above the largest corpus document; `limits` overrides them.
- **Quiet by default.** The comparison writes nothing to stdout or stderr. An optional `logger` receives diagnostics.
- **`diagnostics.degradations`** (additive) lists every deliberate fallback taken: capped alignment windows, join budget, note-definition fallback, story parts carried whole, table-guard retry, note lifecycle rerun, unreadable numbering.
- **`errorDetail: 'redacted' | 'full'`.** `'full'` stays the default until 1.0; at 1.0 the default becomes `'redacted'`, which keeps document text out of error messages and fields.
- **Determinism.** The same inputs and options give byte-identical output regardless of the system clock, with a fixed `date` or `date: null`, across the supported Node versions.
- **`timeBudgetMs`.** Checked inside the alignment loops and at stage boundaries; exceeding it raises `ComparisonTimeout`. Hard memory and hang bounds are documented as a worker-thread recipe, not promised in process.
- **Stats scope.** `stats` counts the main story only, and the field documentation says so.
- **Markdoc integration surface.** The options Markdoc uses (`revisionAttributionRanges`, `readable-whitespace` grouping, `compareDocumentsAtomizer`) become a documented subpath export.
- **BREAKING at 1.0 (prepared as a separate commit, applied only on approval):** internals move to an `internals` subpath; `./dist/*` is removed; the 22 deprecated exports are removed; the `publicationSafetyEvaluator`/`formattingFidelityEvaluator` seams are closed; `errorDetail` defaults to `'redacted'`; `engines.node` becomes `>=20`.

## Impact

- Affected specs: `docx-comparison`
- Affected code: `packages/docx-compare/src/index.ts`, `src/compare-types.ts`, `src/tagged/pipeline.ts`, a new `src/errors.ts`, `packages/docx-core/src/primitives/xml.ts` (opt-in parse options), `packages/docx-markdoc/src/compile.ts` (subpath import), the docx-compare CLI.
- Consumers: docx-mcp and docx-markdoc must build against the packed tarball before the breaking commit lands.
- Plan: `drafts/docx-compare-production-plan.md` §4 Steps 1–4 and 7.

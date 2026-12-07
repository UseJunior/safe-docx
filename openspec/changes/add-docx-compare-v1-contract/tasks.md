## 1. Errors and input boundary (plan Step 1)

- [x] 1.1 Error base and families with `code`, `family`, `hint`, `detail`, `cause`; re-parent the existing refusal classes
- [x] 1.2 Wrap unknown errors once at the `compareDocuments` and `compareDocumentsAtomizer` boundaries as `ComparisonInternalError`
- [x] 1.3 Silent XML parse diagnostics for comparison; optional `logger` (silent parsing done; `logger` declined 2026-12-06: `result.diagnostics` carries what it would log)
- [x] 1.4 Single admission check with `limits` on both entry points; CFB/OLE2 and non-zip refusals
- [x] 1.5 Opt-in `ParseXmlOptions` (DOCTYPE refusal, element-depth limit) set by the comparison boundary
- [x] 1.6 Malformed-input matrix test: each case yields its documented `code` and writes nothing to stdout/stderr

## 2. Degradations and redaction (plan Step 2)

- [x] 2.1 Narrow the swallowing catches to their typed causes
- [x] 2.2 `diagnostics.degradations` with one test per degradation kind (`orphanBookmarkRepaired` is pinned as never reported; `storyPartLeftUncompared` is recorded on one listing path only, #1677)
- [x] 2.3 `errorDetail` option; redaction scan over the pinned corpus (`redaction.corpus.test.ts`: the 7 pinned refusals, redacted, quote no document text)

## 3. Determinism and time budget (plan Steps 3–4)

- [x] 3.1 Fixed zip entry date for written parts; clock-independence test with fixed `date` and `date: null`
- [x] 3.2 Engine-authored revision marker replaces the author/date predicate
- [x] 3.3 One clock reading per call; no `Math.random`; code-unit ordering where order reaches output
- [x] 3.4 Cross-Node-version digest comparison in CI
- [x] 3.5 `timeBudgetMs` and `ComparisonTimeout`; worker-thread recipe in the README

## 4. API surface (plan Step 7)

- [x] 4.1 Checked-in API report (`API_REPORT.md`) enforced by `npm run lint`
- [x] 4.2 Markdoc integration subpath export; docx-markdoc imports from it
- [ ] 4.3 Non-breaking cleanups: `@deprecated` tags, `publicOptions` check, dead module removal, package LICENSE (done except deleting `comparison-defaults.ts`: `./dist/*` makes it a deep-importable path, so it moves to 4.4)
- [ ] 4.4 Prepared breaking commit (not applied without approval): internals subpath, `./dist/*` removal, deprecated exports removed, proof seams closed, redacted default, `engines.node >=20` (prepared as df3b5835 on branch `tweak-docx-compare-1.0-breaking`, unapplied; without the internals subpath, which needs a decision on which exports move)
- [x] 4.5 Consumer builds against the packed tarball (docx-mcp, docx-markdoc, browser without `@types/node`, Node `Buffer` caller) (`check:packed-consumers`; docx-mcp checked once by hand, since its optional `google-docs-core` peer keeps it out of the script)

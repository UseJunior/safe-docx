## 1. Errors and input boundary (plan Step 1)

- [ ] 1.1 Error base and families with `code`, `family`, `hint`, `detail`, `cause`; re-parent the existing refusal classes
- [ ] 1.2 Wrap unknown errors once at the `compareDocuments` and `compareDocumentsAtomizer` boundaries as `ComparisonInternalError`
- [ ] 1.3 Silent XML parse diagnostics for comparison; optional `logger`
- [ ] 1.4 Single admission check with `limits` on both entry points; CFB/OLE2 and non-zip refusals
- [ ] 1.5 Opt-in `ParseXmlOptions` (DOCTYPE refusal, element-depth limit) set by the comparison boundary
- [ ] 1.6 Malformed-input matrix test: each case yields its documented `code` and writes nothing to stdout/stderr

## 2. Degradations and redaction (plan Step 2)

- [ ] 2.1 Narrow the swallowing catches to their typed causes
- [ ] 2.2 `diagnostics.degradations` with one test per degradation kind
- [ ] 2.3 `errorDetail` option; redaction scan over the pinned corpus

## 3. Determinism and time budget (plan Steps 3–4)

- [x] 3.1 Fixed zip entry date for written parts; clock-independence test with fixed `date` and `date: null`
- [ ] 3.2 Engine-authored revision marker replaces the author/date predicate
- [ ] 3.3 One clock reading per call; no `Math.random`; code-unit ordering where order reaches output
- [ ] 3.4 Cross-Node-version digest comparison in CI
- [ ] 3.5 `timeBudgetMs` and `ComparisonTimeout`; worker-thread recipe in the README

## 4. API surface (plan Step 7)

- [x] 4.1 Checked-in API report (`API_REPORT.md`) enforced by `npm run lint`
- [ ] 4.2 Markdoc integration subpath export; docx-markdoc imports from it
- [ ] 4.3 Non-breaking cleanups: `@deprecated` tags, `publicOptions` check, dead module removal, package LICENSE
- [ ] 4.4 Prepared breaking commit (not applied without approval): internals subpath, `./dist/*` removal, deprecated exports removed, proof seams closed, redacted default, `engines.node >=20`
- [ ] 4.5 Consumer builds against the packed tarball (docx-mcp, docx-markdoc, browser without `@types/node`, Node `Buffer` caller)

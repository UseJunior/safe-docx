## 1. Spec

- [x] 1.1 Add the `Author-to-compare round-trip guarantee` requirement with scenarios
      `SDX-GEN-100`..`SDX-GEN-104` to the `docx-generation` delta.

## 2. Tests

- [x] 2.1 Add `packages/docx-core/src/generation/generation-compare-roundtrip.test.ts`
      with `TEST_FEATURE = 'add-generation-compare-roundtrip'` and `.openspec` IDs matching
      the delta scenarios.
- [x] 2.2 SDX-GEN-100: self-compare of an authored doc reports zero changes.
- [x] 2.3 SDX-GEN-101: a known single-paragraph replacement produces exactly that redline.
- [x] 2.4 SDX-GEN-102: accept-all == revised, reject-all == original (tagged-tree; the rebuild
      and inplace modes were removed in #898).
- [x] 2.5 SDX-GEN-103: a fields + tables spec (Page X of Y footer, a label/value
      table, and signature-line rows) survives the compare round-trip.
- [x] 2.6 SDX-GEN-104: negative control — a malformed authored field trips the
      `fieldStructure` publication guard.

## 3. Verify

- [x] 3.1 `openspec validate add-generation-compare-roundtrip --strict` passes.
- [x] 3.2 New test file passes; `npm run build`, `npm run test:run`, `npm run preflight:ci`
      pass (incl. `check:spec-coverage-generation` for this feature).

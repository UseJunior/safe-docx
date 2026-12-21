# Tagged comparison option-to-observable matrix

This matrix inventories every setting accepted by the stable `compareDocuments`
facade and the exported low-level `compareDocumentsAtomizer` entry point. Both
entry points use the tagged-tree comparison and revised-base publication path.
The migration decisions that retired the former selectors are recorded in the
[revision contract and tagged-tree migration records](docs/revision-contract.md).
The facade rejects any key in `REMOVED_COMPARISON_OPTIONS` with a `TypeError`
instead of silently accepting an obsolete selector.

“Public” means the setting is part of `CompareOptions`. “Low-level” means it is
accepted by `compareDocumentsAtomizer`; settings marked “internal” are exported
only because that low-level function is an attribution or test seam, rather than
a supported selector on the stable facade.

Nested move and formatting settings are declared in
[`docx-core/src/core-types.ts`](../docx-core/src/core-types.ts); numbering settings
are declared in [`numberingIntegration.ts`](src/tagged/numberingIntegration.ts).

| Setting | Surface | Tagged observable and evidence |
| --- | --- | --- |
| `limits` | Public / low-level | Input admission limits (`maxInputBytes`, `maxEntries`, `maxEntryBytes`, `maxTotalBytes`, `maxCompressionRatio`), checked once per input before any archive is opened, and `maxXmlDepth`, checked on every XML part parsed (with a DOCTYPE refused); an exceeded limit throws a `ComparisonInputError` naming it. Defaults are `DEFAULT_COMPARISON_LIMITS`; a non-positive value is a `TypeError`. Covered by `src/integration/input-admission.test.ts`. |
| `errorDetail` | Public / low-level | `'redacted'` rebuilds any error the call raises on its own class with only its name, code, family, hint and an allowlist of structural fields, so no message, field, stack or cause carries document text; `'full'` (the default until 1.0) keeps everything. Any other value is a `TypeError`. Covered by `src/redaction.test.ts`. |
| `timeBudgetMs` | Public / low-level | Milliseconds the comparison may take, admission included, checked at stage boundaries and once per alignment row; past it the call throws a `ComparisonTimeoutError` (`COMPARISON_TIME_BUDGET_EXCEEDED`, family `ComparisonTimeout`). Absent, there is no budget; a value that is not a positive finite number is a `TypeError`. Enforced only where an async context exists (Node). Covered by `src/integration/time-budget.test.ts`. |
| `author` | Public / low-level | Supplies `w:author` on generated revision and property-change markup; covered by `src/tagged/taggedTreeSerializer.test.ts`. |
| `revisionFidelity` | Public | When true, refuses final bytes whose accept/reject projections diverge. Enabled by default in MCP. Covered by `../docx-core/test-primitives/revision_fidelity.test.ts` and `../docx-mcp/src/tools/revision_fidelity.test.ts`. |
| `date` | Public / low-level | Supplies normalized `w:date` on generated revision and property-change markup; covered by `src/tagged/taggedTreeSerializer.test.ts`. |
| `ignoreFormatting` | Public | Disables representation of authored property differences while still requiring fidelity to the revised/Accept formatting projection; covered by `src/compare-options.test.ts` and `src/tagged/taggedTreeShadow.test.ts`. |
| `detectMoves` | Public | Controls tagged move classification; move and ordinary insertion/deletion serialization are covered by `src/tagged/taggedTreeConstruction.test.ts`. |
| `revisionGrouping` | Public / low-level | `'token-minimal'` (default) emits the minimal run-revision set. `'readable-semantic'` regroups each paragraph's generated change clusters into one `w:del` followed by one `w:ins`, absorbing short or whitespace/punctuation-only unchanged stretches between changes, keeping each run's `rPr`, and treating non-text atoms as barriers; projections are unchanged. Covered by `src/tagged/readableSemanticGrouping.test.ts`. The facade rejects any other value with a `TypeError`. The low-level entry point also accepts the internal `'readable-whitespace'` value, which Markdoc always requests for bounded U+0020 bridge coalescing in eligible replacement gaps; covered by `src/tagged/taggedTreeSerializer.test.ts` and `../docx-markdoc/src/readable-redline-grouping.test.ts`. |
| `formatDetection.detectFormatChanges` | Low-level | Controls whether authored property differences are represented as tracked property changes. Disabling detection still requires fidelity to the revised/Accept formatting projection; covered by `src/tagged/taggedTreeConstruction.test.ts`, `src/tagged/taggedTreeSerializer.test.ts`, and `src/tagged/taggedTreeShadow.test.ts`. |
| `moveDetection.detectMoves` | Low-level | Controls tagged move classification at the low-level entry point; covered by `src/tagged/taggedTreeConstruction.test.ts`. |
| `moveDetection.moveSimilarityThreshold` | Low-level | Gates residual fuzzy candidate edges before global assignment; covered by `src/tagged/taggedTreeConstruction.test.ts`. |
| `moveDetection.moveMinimumWordCount` | Low-level | Excludes short residual candidates; covered by `src/tagged/taggedTreeConstruction.test.ts`. |
| `moveDetection.caseInsensitiveMove` | Low-level | Controls case folding in both portable similarity measures; covered by `src/tagged/taggedTreeConstruction.test.ts`. |
| `numbering.enabled` | Low-level | Controls virtual rendered list identities used by tagged alignment; identities are not serialized. Covered by `src/tagged/taggedTreeConstruction.test.ts`. |
| `onOriginalBookmarkRenames` | Internal low-level | Reports generated original-side bookmark aliases so the reject projection can compare references by their source names. Covered by `src/tagged/consumerCompatibility-bookmark-ranges.test.ts`. |
| `onBodyAlignmentKeys` | Internal low-level | Reports the top-level alignment keys the comparison used for each side's `w:body`, so unchanged-run elision can confirm the reduced pair aligned as planned and otherwise compare the full documents (#1740). Covered by `src/tagged/unchangedRunElision.test.ts`. |
| `respelledStoryParts` | Internal low-level | Names the original header/footer parts given the revised part's `mc:Ignorable` list before comparison, so the publication check accepts a renumbered reference to one that otherwise reads the same, and a changed link target behind one is still listed (#1984). Covered by `src/tagged/pipeline-header-footer-ignorable-namespaces.test.ts`. |
| `elideUnchangedRuns` | Internal low-level | `false` compares the full documents instead of setting aside long runs of unchanged, self-contained top-level blocks (#1740). Absent or `true`, runs are set aside when the plan can prove it safe; the redline and statistics equal the full comparison's apart from revision-identifier numbering. Elision is also off whenever `revisionAttributionRanges` or a publication evaluator override is supplied. Covered by `src/tagged/unchangedRunElision.test.ts`. |
| `revisionAttributionRanges` | Internal low-level | Carries exact Markdoc operation provenance through tagged serialization and is stripped before publication; covered by `src/integration/tagged-rationale-attribution.test.ts` and `../docx-markdoc/src/rationale-comments.test.ts`. |
| `taggedTreePublicationSafetyEvaluator` | Internal low-level test seam | Replaces only the final structural publication-safety evaluation so fail-closed diagnostics can be exercised; covered by `src/tagged/taggedTreeShadow.test.ts`. |
| `taggedTreeFormattingFidelityEvaluator` | Internal low-level test seam | Replaces only the final source-projected formatting evaluation so fail-closed fidelity behavior can be exercised; covered by `src/tagged/taggedTreeShadow.test.ts`. |

Successful stable results report `engine: 'tagged-tree'` and do not carry
requested-strategy or reconstruction-mode metadata. The deliberate fallbacks
taken inside the one implementation (a capped alignment, a note definition
kept separate, a part left uncompared) are listed in
`diagnostics.degradations`; covered by `src/integration/degradations.test.ts`. Unsafe
publication throws a typed error instead of returning an alternate
implementation's output. `src/public-result-metadata.test.ts` keeps the runtime
shape, the exact `CompareResult` type, and `api-removal-policy.json` in sync.

## Identity audit

| Concern | Tagged identity rule | Evidence / disposition |
| --- | --- | --- |
| Hyperlink destination | Pipeline canonicalization rewrites relationship references by resolved relationship semantics before tagged construction, so equal targets align across different `r:id` values and retargeted links differ. | `src/tagged/relationshipIdCollision.test.ts` and the selected-story hyperlink cases in `src/tagged/pipeline-text-box-stories.test.ts`. |
| Paragraph style versus direct properties | Tagged property deltas compare the source `pPr`, `rPr`, row, cell, and section property containers. Paragraph-style references and direct properties remain distinct source markup. | `src/tagged/taggedTreeSerializer.test.ts` formatting-fidelity cases. |
| Complex fields | Field instruction context participates in alignment; field-control runs are not fuzzy-move candidates. | The field matrix in `src/tagged/taggedTreeConstruction.test.ts`. |
| Opaque passthrough | Unmodeled side-only subtrees retain their complete source node. | `src/tagged/taggedTree.test.ts` opaque-payload cases. |
| Existing tracked revisions | Ordered revision provenance (kind, ID, author, date) participates in range-boundary identity and is reapplied to serialized fragments. Preserved input moves are excluded from new move pairing. | `src/tagged/taggedTree.test.ts` and `src/tagged/taggedTreeSerializer.test.ts` multi-author provenance cases. |
| Effective styles | Tagged story comparison intentionally uses authored property/style references, not a computed `styles.xml` cascade. Changes solely inside style definitions are package-level differences and are not represented as tracked story markup. | Accepted current boundary; no computed-style comparison option is exposed. |

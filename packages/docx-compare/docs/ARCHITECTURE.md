# `@usejunior/docx-compare` architecture

This document is for engineers who need to know how a comparison is made, what
each stage costs, and what the final checks guarantee. The README covers the
public API.

## Glossary

- **Story**: one stream of WordprocessingML content compared on its own: the
  main body, a header or footer, a footnote or endnote, a text box.
- **Tagged tree**: the single tree built from both documents' stories; each
  node is tagged `both` (in both documents), `original` (deleted) or
  `revised` (inserted).
- **Projection**: what a redline becomes after Accept All (the accept
  projection, which should equal the revised document) or Reject All (the
  reject projection, which should equal the original).
- **Anchor**: a pair of equal items, one from each side, that an alignment
  fixes; a **gap** is the stretch between two anchors, where items are
  unpaired.
- **Interned key**: an integer standing for an item's content (a
  paragraph, run or token), so equality is one integer comparison.
- **Atom**: the unit statistics count (word, whitespace and edge-punctuation
  tokens plus single non-text items), see the README's Statistics.
- **Property delta**: a difference in `w:rPr`, `w:pPr` or table properties
  between two paired nodes, emitted as a `w:*PrChange`.

## Entry points

`compareDocuments` (`src/index.ts`; `src/node.ts` is the Node export of the
same function) runs inside `atComparisonBoundary` (`src/boundary.ts`), checks
both inputs with `admitComparisonInputs` (`src/admission.ts`), then calls
`compareAdmittedDocuments` (`src/tagged/pipeline.ts`), which runs stages 2 to
8 and opens the degradation scope (`recordDegradations`,
`src/degradations.ts`). The optional revision-fidelity check runs after it,
back in `src/index.ts`.

## Stages

```
original.docx ─┐
               ├─► 1 admission ─► 2 package load ─► 3 tagged-tree construction
revised.docx ──┘                                          │
                                                          ▼
   8 publication gates ◄─ 7 statistics ◄─ 6 ancillary stories ◄─ 5 finalization ◄─ 4 serialization
          │
          ▼
   tracked-changes .docx  (or a typed error; never unverified bytes)
```

1. **Admission.** The size and archive limits are checked in
   `src/admission.ts` (`admitComparisonInputs`, defaults in
   `DEFAULT_COMPARISON_LIMITS`). It runs inside the boundary wrapper,
   `atComparisonBoundary` in `src/boundary.ts`, which sets up the time
   budget, hardened XML parsing (DOCTYPE refusal, depth limit), quiet
   parsing and the projection cache, and on the way out normalizes every
   error to a coded comparison error and applies `errorDetail` redaction.
   Inputs that fail here raise a typed error before any comparison work.
2. **Package load** (`src/tagged/pipeline.ts`). Both archives are opened; the
   original's relationship references are rewritten into the revised package's
   namespace so that equal targets compare equal.
3. **Tagged-tree construction** (`src/tagged/taggedTreeConstruction.ts`). The
   two `w:body` trees are aligned into one tree whose nodes are tagged `both`,
   `original` or `revised`, with property deltas, moves and paragraph
   splits/merges recorded on the nodes. The aligners are listed below.
4. **Serialization** (`src/tagged/taggedTreeSerializer.ts`). The tree becomes
   one WordprocessingML story: `original` content is wrapped in `w:del` (or
   `w:moveFrom`), `revised` content in `w:ins` (or `w:moveTo`), property deltas
   become `w:*PrChange` records, and revisions already in the inputs are kept
   with their own author and date. Word-level refinement then re-diffs
   replaced runs so a one-word edit is a one-word revision, and the default
   `readable-semantic` grouping (`groupReadableSemanticRevisions` in
   `src/tagged/readableSemanticGrouping.ts`) regroups the result. Post-passes
   keep bookmarks, fields, move ranges and paragraph marks well formed.
5. **Finalization** (`finalizeTaggedDocumentXml` in
   `src/tagged/pipeline.ts`). Repairs for reader compatibility
   (`src/tagged/consumerCompatibility.ts`: bookmark markers hoisted so their
   ranges survive both projections, empty `w:t` removed), revision-id
   uniqueness, and the merge of bookmarks the comparison split back under
   their source name when one range satisfies both projections
   (`src/tagged/bookmarkSplitCoalescing.ts`).
6. **Ancillary stories.** Headers and footers are paired by section and
   role (`src/tagged/effectiveStoryBindings.ts`,
   `src/tagged/sectionAlignedStoryPairing.ts`); text boxes by identity
   (`src/tagged/textBoxIdentityPairing.ts`) and checked by
   `src/tagged/textBoxRevisionSafety.ts`; footnotes and endnotes in
   `src/tagged/ancillaryNoteComparison.ts`; style definitions in
   `src/tagged/styleDefinitionRevisions.ts`. Each is compared as its own
   story and spliced into the package. A nested story whose table change the
   table-topology guard (`src/tagged/tableTopologyGuard.ts`) refuses is
   compared once more with the guard off (degradation `tableGuardRetried`)
   or, for a header or footer part, published as the revised part and
   listed. Differences a story cannot carry as revisions are listed in
   `result.unrepresentedChanges`.
7. **Statistics** (`src/tagged/taggedTreeShadow.ts`). Ranges, modified
   paragraphs and refined format changes are counted on the published story;
   atom counts and property deltas come from the tree. See the README's
   Statistics section for the units.
8. **Publication gates** (below; `evaluateSafetyChecks` in
   `src/tagged/pipeline.ts`). If any gate fails, the comparison throws a
   `ComparisonProofFailure`, usually `TaggedPublicationSafetyError` (code
   `PUBLICATION_PROOF_FAILED`, failing gate names in `failedChecks`); the
   ancillary-story, projection-contract and table checks throw their own
   codes (README, Errors). No bytes are returned.

Statistics (7) are computed before the gates (8) run, but they are returned
only with bytes that passed them.

## Aligners: objective, cost and cap

`n` and `m` are the sizes of the two sequences being aligned; `w` is the
machine word size (32 bits for the bit-parallel kernel). The bit-parallel
cap of 2^26 words is about 2^26 × 32 ≈ 2.1 × 10^9 cells, the "about 2 billion
cells" the README gives for `alignmentCellCapExceeded`.

| Aligner | Where | Objective | Time / memory | Cap and fallback |
|---|---|---|---|---|
| Anchor LCS (bit-parallel) | `src/tagged/anchorAlignment.ts` `anchorLcsPairs` | Longest common subsequence of interned keys (paragraphs, runs, tokens); traceback identical to the classic table | O(n·m / w) time, O(n·m / w) words | Past `MAX_ALIGNMENT_WORDS` (2^26 words): pairs only keys found exactly once on each side (patience LIS); degradation `alignmentCellCapExceeded` |
| Weighted LCS | `src/weightedAlignment.ts` `weightedLcsPairs` | Among longest alignments, prefer pairs that share formatting or list label, and, on the second attempt after a refusal, pair no section break with a blank line | O(n·m) time; two score rows plus 2 bits per cell | Past `MAX_WEIGHTED_CELLS` (10^9 cells): plain LCS without the preference; degradation `alignmentPreferenceCapped`. Skipped entirely when the preference is uniform (it cannot change the result) |
| Gap pairing | `src/tagged/taggedTreeConstruction.ts` `similarParagraphPairs` | In a gap between anchors, order-preserving pairing of side-only paragraphs, rows or block containers by word-set similarity ≥ 0.25 | O(g_o·g_r) per gap | Pairs below the threshold stay deleted + inserted |
| Run anchors | `src/tagged/taggedTreeConstruction.ts` `textConsistentRunAnchors` | Pair runs of an aligned paragraph only where a segmentation-independent token alignment agrees | O(t_o·t_r) tokens | Past 4,000,000 cells: runs matched by text alone; degradation `runAnchorAlignmentCapped` |
| Paragraph join detection | `src/tagged/paragraphJoinDetection.ts` `detectParagraphJoins` | Find one paragraph split into up to 8, or merged from up to 8, by token alignment (≥ 80 % aligned) | Bounded per gap | Gaps over 200,000 paragraph pairs not searched (`paragraphJoinGapCapped`); 10,000,000 token cells per gap, then the budget is exhausted (`paragraphJoinBudgetExhausted`) |
| Move detection | `src/tagged/taggedTreeConstruction.ts` `classifyMoves` | Moves of unchanged content only; moved content that also changed is a deletion and an insertion (#2019) | Subtree-signature lookup | None |
| Word refinement | `src/tagged/taggedTreeSerializer.ts` `refineSimpleRunGap` | Token-level diff of replaced runs inside one paragraph | Keyed alignment as above | Same caps as the keyed aligners |
| Statistics alignment | `src/tagged/taggedTreeShadow.ts` `unalignedParagraphAtoms` | Count unaligned atoms of a modified paragraph (whitespace weighted below words) | O(n·m) via the weighted kernel | Past the cap: plain LCS counts; degradation `statisticsAlignmentCapped` |

Every degradation is reported in `result.diagnostics.degradations`, so a
caller can tell a best-path comparison from a coarser one.

Known remaining quadratic: the formatting-fidelity gate pairs paragraphs by
identical text with a full table when the two paragraph lists differ
(`src/tagged/formattingFidelity.ts` `alignParagraphsByText`). Its memory
grows with the product of the paragraph counts. It has no cap and records no
degradation; only `timeBudgetMs` and the input limits bound it.

## Publication gates: what they guarantee and what they do not see

Each gate compares the Accept All projection of the output with the revised
input and the Reject All projection with the original input, using the
comparison's own acceptor (`src/tagged/trackChangesAcceptorAst.ts`). The gate
names below are the values of `failedChecks` on
`TaggedPublicationSafetyError`.

| Gate | Guarantees | Does not see |
|---|---|---|
| `acceptText` / `rejectText` | The projection has the input's text: `w:t`, `w:delText`, `w:sym` and the layout characters `w:tab`, `w:br`, `w:cr`, `w:noBreakHyphen`, `w:softHyphen` | Drawings, pictures, embedded objects, `w:ptab`, `w:pgNum`; whitespace runs collapse |
| `acceptParagraphTopology` / `rejectParagraphTopology` | Same number of paragraphs, same paragraphs empty | Text-box paragraphs; one empty final paragraph left by a resolved final mark |
| `acceptParagraphProperties` / `rejectParagraphProperties` | Same `w:pPr` signature at each paragraph index | The paragraph mark's `w:rPr`, `w:pPrChange`, `w:sectPr`, `w:rsid*` |
| `acceptBookmarks` / `rejectBookmarks` | The redline and each projection introduce no bookmark anomaly the input lacks: unbalanced markers, duplicate names, dangling references | Bookmark names: a bookmark returned under a generated name passes. The real-corpus inventory suite checks names |
| `fieldStructure` | Every projected story (main, footnotes, endnotes, compared headers and footers) has well-formed complex fields | Field results and instructions beyond structure |
| `formattingFidelity` | Per character, run properties (including a symbol glyph's font) match; per paragraph and table, properties match, for paragraphs whose text is identical | Paragraphs whose text differs are counted as unaligned but their formatting is not compared; with `ignoreFormatting` set only the Accept side is required, because formatting differences are then not tracked and Reject All keeps the revised formatting |
| `revisionFidelity` (opt-in; on in the MCP tool; `src/tagged/revisionFidelity.ts`, called from `src/index.ts`) | A second, independent check of the final bytes: every part's Accept All and Reject All projections match the inputs, read with docx-core's revision-fidelity checker; a mismatch throws `REVISION_FIDELITY_VIOLATION` naming the side, part and location | The same as the gates it repeats: it uses this package's acceptor, not a reader |

The gates use the comparison's acceptor. Agreement with Microsoft Word and
LibreOffice is measured separately, not on every call: recorded Word and
Aspose measurements under `src/testing/oracles/` are checked by
`src/testing/asposeFieldOracle.test.ts`; the LibreOffice reader suites are
the tests gated by a `SAFE_DOCX_*_READER_REQUIRED` switch (for example
`src/tagged/readerNativeReleaseGate.test.ts`), and
`src/integration/authored-pairs-reader.corpus.test.ts` runs LibreOffice
Accept/Reject over the real pairs that publish and compares the body text it
reads with `src/integration/authored-pairs-reader-differences.json`, which lists every
known difference and the causes found so far; a new, changed or vanished one fails. All run on demand
(`.github/workflows/docx-compare-oracles.yml`, started with `gh workflow run`).

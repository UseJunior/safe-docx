# `@usejunior/docx-compare` architecture

This document is for engineers who need to know how a comparison is made, what
each stage costs, and what the final checks guarantee. The README covers the
public API.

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

1. **Admission** (`src/boundary.ts`). Size and archive limits, hardened XML
   parsing, the time budget, and the async-context scopes that collect
   degradations and memoize Accept/Reject projections. Inputs that fail here
   raise a typed error before any comparison work.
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
   replaced runs so a one-word edit is a one-word revision. Post-passes keep
   bookmarks, fields, move ranges and paragraph marks well formed.
5. **Finalization** (`finalizeTaggedDocumentXml` in `pipeline.ts`). Consumer
   compatibility repairs, revision-id uniqueness, and the merge of bookmarks
   the comparison split back under their source name when one range satisfies
   both projections (`bookmarkSplitCoalescing.ts`).
6. **Ancillary stories.** Headers and footers, footnotes and endnotes
   (`ancillaryNoteComparison.ts`), text boxes, and style definitions
   (`styleDefinitionRevisions.ts`) are compared as their own stories and
   spliced into the package. Differences a story cannot carry as revisions
   are listed in `result.unrepresentedChanges`.
7. **Statistics** (`src/tagged/taggedTreeShadow.ts`). Ranges, modified
   paragraphs and refined format changes are counted on the published story;
   atom counts and property deltas come from the tree. See the README's
   Statistics section for the units.
8. **Publication gates** (below). If any gate fails, the comparison throws
   `TaggedPublicationSafetyError`; no bytes are returned.

## Aligners: objective, cost and cap

`n` and `m` are the sizes of the two sequences being aligned; `w` is the
machine word size (32 bits for the bit-parallel kernel).

| Aligner | Where | Objective | Time / memory | Cap and fallback |
|---|---|---|---|---|
| Anchor LCS (bit-parallel) | `anchorAlignment.ts` `anchorLcsPairs` | Longest common subsequence of interned keys (paragraphs, runs, tokens); traceback identical to the classic table | O(n·m / w) time, O(n·m / w) words | Past `MAX_ALIGNMENT_WORDS` (2^26 words): pairs only keys found exactly once on each side (patience LIS); degradation `alignmentCellCapExceeded` |
| Weighted LCS | `weightedAlignment.ts` `weightedLcsPairs` | Among longest alignments, prefer pairs that share formatting or list label | O(n·m) time; two score rows plus 2 bits per cell | Past `MAX_WEIGHTED_CELLS` (10^9 cells): plain LCS without the preference; degradation `alignmentPreferenceCapped`. Skipped entirely when the preference is uniform (it cannot change the result) |
| Gap pairing | `taggedTreeConstruction.ts` `similarParagraphPairs` | In a gap between anchors, order-preserving pairing of side-only paragraphs, rows or block containers by word-set similarity ≥ 0.25 | O(g_o·g_r) per gap | Pairs below the threshold stay deleted + inserted |
| Run anchors | `taggedTreeConstruction.ts` | Pair runs of an aligned paragraph only where a segmentation-independent token alignment agrees | O(t_o·t_r) tokens | Past 4,000,000 cells: runs matched by text alone; degradation `runAnchorAlignmentCapped` |
| Paragraph join detection | `paragraphJoinDetection.ts` | Find one paragraph split into up to 8, or merged from up to 8, by token alignment (≥ 80 % aligned) | Bounded per gap | Gaps over 200,000 paragraph pairs not searched (`paragraphJoinGapCapped`); 10,000,000 token cells per gap, then the budget is exhausted (`paragraphJoinBudgetExhausted`) |
| Move detection | `taggedTreeConstruction.ts` `classifyMoves` | Exact moves of unchanged content, then similarity moves of edited content | Exact: subtree-signature lookup. Similarity: O(s·d) scores plus assignment | Past `MAX_FUZZY_MOVE_CANDIDATE_PAIRS` (250,000): exact moves only; degradation `fuzzyMoveCandidatesCapped` |
| Word refinement | `taggedTreeSerializer.ts` `refineSimpleRunGap` | Token-level diff of replaced runs inside one paragraph | Keyed alignment as above | Same caps as the keyed aligners |
| Statistics alignment | `taggedTreeShadow.ts` `unalignedParagraphAtoms` | Count unaligned atoms of a modified paragraph (whitespace weighted below words) | O(n·m) via the weighted kernel | Past the cap: plain LCS counts; degradation `statisticsAlignmentCapped` |

Every degradation is reported in `result.diagnostics.degradations`, so a
caller can tell a best-path comparison from a coarser one.

Known remaining quadratic: the formatting-fidelity gate pairs paragraphs by
identical text with a full table when the two paragraph lists differ
(`formattingFidelity.ts` `alignParagraphsByText`). Its memory grows with the
product of the paragraph counts.

## Publication gates: what they guarantee and what they do not see

Each gate compares the Accept All projection of the output with the revised
input and the Reject All projection with the original input, using the
comparison's own acceptor (`trackChangesAcceptorAst.ts`).

| Gate | Guarantees | Does not see |
|---|---|---|
| `acceptText` / `rejectText` | The projection has the input's text: `w:t`, `w:delText`, `w:sym` and the layout characters `w:tab`, `w:br`, `w:cr`, `w:noBreakHyphen`, `w:softHyphen` | Drawings, pictures, embedded objects, `w:ptab`, `w:pgNum`; whitespace runs collapse |
| `acceptParagraphTopology` / `rejectParagraphTopology` | Same number of paragraphs, same paragraphs empty | Text-box paragraphs; one empty final paragraph left by a resolved final mark |
| `acceptParagraphProperties` / `rejectParagraphProperties` | Same `w:pPr` signature at each paragraph index | The paragraph mark's `w:rPr`, `w:pPrChange`, `w:sectPr`, `w:rsid*` |
| `acceptBookmarks` / `rejectBookmarks` | The redline and each projection introduce no bookmark anomaly the input lacks: unbalanced markers, duplicate names, dangling references | Bookmark names: a bookmark returned under a generated name passes. The real-corpus inventory suite checks names |
| `fieldStructure` | Every projected story (main, footnotes, endnotes, compared headers and footers) has well-formed complex fields | Field results and instructions beyond structure |
| `formattingFidelity` | Per character, run properties (including a symbol glyph's font) match; per paragraph and table, properties match, for paragraphs whose text is identical | Paragraphs whose text differs are counted as unaligned but their formatting is not compared; with format detection off only the Accept side is required |
| `revisionFidelity` (opt-in; on in the MCP tool) | The final package's Accept All and Reject All projections match the inputs; a mismatch names the side, part and location | |

The gates use the comparison's acceptor. Agreement with Microsoft Word and
LibreOffice is measured separately (the oracle suites under
`src/testing/oracles/` and the LibreOffice reader suites), not on every call.

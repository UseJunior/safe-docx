# `@usejunior/docx-compare` benchmark report

What a comparison costs at each size, how it fares on real document pairs,
and how close its redlines come to the smallest possible edit. Measured on
the production-hardening branch, 2026-12-05.

## How it was measured

- **Host:** one macOS workstation shared with other jobs; the 1-minute load
  average stayed around 18-21 during the scaling run, so wall times are
  inflated and best read as upper bounds and trends.
- **Node:** 26.8.1.
- **Scaling:** `scripts/scaling-harness.mjs`, one child process per case,
  killed at a 60 s deadline. That run used the tsx CLI wrapper, which (fixed
  in `c387fdba`) kept the requested 2 GB heap ceiling from reaching the
  worker: the effective heap limit was about 4 GB. Peak RSS is reported as
  measured.
- **Inputs:** deterministic generated pairs (`src/testing/scalingCases.ts`).
  Profiles: `sparse` (few edits), `dense` (many edits), `rewrite` (most text
  replaced), `reorder` (blocks moved), `resegment` (runs re-split without a
  text change), `numbering` (list paragraphs).

The operation counters the harness records are deterministic and are the CI
regression signal (`operation-counter-budgets.test.ts`); wall time and RSS
here are trend data.

## Scaling

Wall time / peak RSS per case. `timeout` = killed at 60 s; `oom` = heap
exhausted.

### Paragraphs

| Profile | 1k | 2k | 4k | 8k | 16k | 32k |
|---|---|---|---|---|---|---|
| sparse | 1.0 s / 251 MB | 2.1 s / 354 MB | 4.6 s / 544 MB | 10.2 s / 772 MB | 22.8 s / 1.3 GB | timeout |
| dense | 1.5 s / 231 MB | 3.7 s / 460 MB | 10.7 s / 485 MB | 17.1 s / 799 MB | 30.7 s / 1.2 GB | timeout |
| rewrite | 3.0 s / 570 MB | 6.5 s / 806 MB | 12.5 s / 2.0 GB | 31.4 s / 2.8 GB | 52.8 s / 3.5 GB | oom |
| reorder | 1.8 s / 381 MB | 4.0 s / 541 MB | 16.4 s / 833 MB | 35.0 s / 1.0 GB | 57.2 s / 2.0 GB | timeout |
| numbering | 2.9 s / 526 MB | 14.7 s / 606 MB | 29.2 s / 638 MB | 27.0 s / 1.3 GB | 54.6 s / 2.7 GB | timeout |
| resegment | 3.6 s / 333 MB | 11.1 s / 510 MB | 36.8 s / 851 MB | timeout | | |

The largest real document pinned in the corpus (ILPA) has about 860
paragraphs. Every profile handles 16,000 paragraphs except `resegment`, the
outlier: 8,000 re-segmented paragraphs pass the 60 s deadline.

### Other tiers

| Tier | Largest size | sparse | dense | rewrite | reorder |
|---|---|---|---|---|---|
| Table rows | 2,000 rows | 26.8 s / 747 MB | 16.6 s / 1.0 GB | 32.2 s / 1.8 GB | 32.0 s / 1.3 GB |
| Nested tables | 200 | 2.8 s / 490 MB | 3.0 s / 553 MB | 3.9 s / 425 MB | 3.9 s / 531 MB |
| Footnotes | 1,000 notes | 3.1 s / 491 MB | 4.4 s / 420 MB | 9.1 s / 488 MB | |
| Header stories | 60 | 0.6 s / 222 MB | 0.6 s / 224 MB | 0.7 s / 230 MB | |
| Images | 200 | 2.0 s / 340 MB | 1.9 s / 358 MB | 1.9 s / 350 MB | |
| One paragraph | 20,000 words | 3.1 s / 594 MB | 2.6 s / 612 MB | 9.1 s / 622 MB | 4.2 s / 685 MB |

No case crashed or failed with an untyped error; every case either
succeeded or hit the harness bound.

### Library time budget

With `timeBudgetMs` set, the library stops itself with
`COMPARISON_TIME_BUDGET_EXCEEDED`. How far past the budget it runs on the
largest cases has not been measured yet (the harness now passes
`--time-budget-ms`). For a hard bound on time and memory, use the worker
recipe in the README.

## Real document pairs

Thirty publicly available before/after pairs (NVCA model documents, Common
Paper, Bonterms, UK government (GOV.UK, OGL v3), NHS England (OGL v3),
SeriesSeed.fi (CC BY 3.0), YC SAFE; `real-corpus-pairs-manifest.json`),
each compared original to revised with its outcome pinned:

| Outcome | Pairs |
|---|---|
| Redline published, both proofs pass | 16 |
| Refused: publication proof failed (fail closed, no bytes) | 12 (`formattingFidelity` on 11, one of which, a SeriesSeed pair, also fails `acceptText`; the UK MSC core-terms pair fails paragraph topology and properties) |
| Refused: `UNSUPPORTED_TEXT_BOX_REVISION` | 2 |

Every refusal is a typed error; none publishes a redline whose Accept All or
Reject All differs from the inputs. The fourteen refusals are the main body
of remaining correctness work. All six NHS England pairs refuse on
`formattingFidelity`. Three pairs (the NVCA SPA 2024 to 2025 and two NHS
England pairs) used to refuse earlier with `ANCILLARY_STORY_UNSAFE`: a header
copied aside on import was looked up by its new name and reported missing
(#1797). Fixed, they reach the formatting proof and refuse there.

The ten pairs added on 2026-12-07 (three SeriesSeed.fi, six NHS England, one
GOV.UK) came from a Parallel search for licensed, versioned public templates.
Seven other GOV.UK candidates were left out. One duplicates the existing MSC
core-terms pair. For the other six, GOV.UK redirects a superseded attachment
to its replacement and the earlier editions were never archived, so they
cannot be fetched. The GOV.UK MSC schedules pair found a schema defect
in math runs, fixed before the pair was added (#1706).

### Microsoft Word reading of the 13 published redlines

Measured 2026-12-06 with Word 16 for Mac: `word-fidelity-check` opens each
redline, and `scripts/oracle/word/accept-reject` runs Word's Accept All and
Reject All on it. The three published redlines added on 2026-12-07 (two
SeriesSeed.fi pairs and the GOV.UK MSC schedules) also open without a repair
dialog. On all three, Word's Accept All gives the revised document. Word's
Reject All matches ours, apart from the untracked header and footer edits
(#763), except on five MSC schedules paragraphs where Word drops one of two
leading tabs that the original and ours keep. LibreOffice reads all three
differently (comment-anchored text; recomputed cross-reference numbers), so
they are pinned as LibreOffice divergences.

| Check | Result |
|---|---|
| Opens without a repair dialog | 13 of 13 (one, nvca-coi-2024-to-2025, failed before 07a375fa and 370bb1ae; 0.26.1 fails it too) |
| Word Accept All gives the revised document | 11 of 11 that Word resolved |
| Word Reject All agrees with this package's Reject All | 10 of 11 (nvca-rofra-2024-to-2026 paragraph 91 differs, #1669) |
| Word Reject All gives the original document | 3 of 11; on 8 pairs header or footer edits are untracked and listed in `unrepresentedChanges` (#763), and on ROFR paragraph 91 differs |
| Word leaves a revision unresolved | 2 pairs (cp-csa-full-v1-to-v2.1: 1; yc-safe-cap-us-to-cayman: 2; #1669) |

## Redline quality

The quality ratchet (`redline-quality-ratchet.corpus.test.ts`) compares the
tokens a redline marks as changed with the minimal token edit distance
between the two documents (the lower bound), under `token-minimal`
grouping, in both directions. A ratio of 1 is minimal.

| Pair | Changed tokens / lower bound |
|---|---|
| Synthetic fixtures (insert, delete, run-level, multiple changes) | 1.0 |
| `complete-rewrite` | 1.57 |
| ILPA model LPA (about 860 paragraphs) | 6.5 forward, 7.3 reverse |
| p-unit agreement v2 | 6.9 forward, 7.8 reverse |

On the two real documents the redline marks about seven times the minimal
number of tokens. Which constructs account for the difference has not been
broken down yet. The ratchet stops the ratios from getting worse; it does
not drive them down.

### Reproducing the original formatting refusal cohorts

Use the [benchmark repository at 4383fbe4](https://github.com/jandira-tech/neurotic_docx_bench/tree/4383fbe412aaf18c930ca70e36db1796b498003e)
and the [pinned fixtures at 984e64d8](https://huggingface.co/datasets/arthrod/neurotic_docx_bench-fixtures/tree/984e64d869803abea841e66364f7b82bb30b3a70).
Check each input against the fixture SHA-256 manifest.

- For the wider set, combine the 600 comparison keys in
  `results/hub_redlines_0929_full/run/set-redline_600_pairs.csv`, the 800
  keys in `word/pools/accept_reject_split.csv` and the 822 keys in the
  `word_based`, `word_based_randomized` and `word_redlines_superdoc`
  pools. Resolve the keys in `word/comparisons.csv` and deduplicate ordered
  base and next document IDs. This gives 1,108 pairs.
- For the ranked set, use the 688 scores and 75 failure keys on the
  `script_redlines` row of run `01a005f7-6c58-71e3-a9ca-818c0d9cd7cc` in
  `results/bench.jsonl`. Check the 40 holdout keys are absent. Match the
  original comparison names after normalizing punctuation and case and
  removing the redline suffix. For the seven unmatched names resolve both
  original document names in `word/documents.csv`, excluding the separate
  `nocomments` variants. Keep repeated pairs when counting the 763 entries.
- Run the library with only `author: 'safe-docx'` specified. Count refusals,
  successful comparisons and newly published comparisons that carry a
  formatting warning separately. These are coverage measures. They do not
  measure Word rendering quality.

### Reject All formatting warnings (2026-12-14)

The baseline was `c2d5d3a4` and the comparison candidate was `b8f2be62`.
The cohorts overlap. Counts in the ranked row include repeated entries.

| Cohort | Published before | Published after | Newly delivered with warnings | Newly blocked | Formatting check failures before → after |
| --- | ---: | ---: | ---: | ---: | ---: |
| Wider (1,108) | 956 | 968 | 12 | 0 | 88 → 76 |
| Ranked (763) | 684 | 692 | 8 | 0 | 53 → 45 |

The 12 wider comparisons reported 21 affected locations. The eight ranked
entries reported ten. A formatting check failure here includes mixed failures
where a separate check also blocked publication. The wider cohort went from
151 to 139 typed refusals plus one internal error on both versions. The
ranked cohort went from 79 to 71 refusals. No remaining failure changed
classification.

Node 26.8.1 aborted during baseline JSON serialization for one wider pair
(zero-based index 993, outside the ranked set). The isolated rerun with
`--no-json-stringify-fast-path` returned `COMPARISON_INTERNAL_ERROR` on
both versions. Neither version delivered a file for that pair.

All 12 newly delivered wider redlines opened in Word for Mac without a
repair or recovery prompt. Ten passed the independent final-package checks
without a finding. Two results warrant separate reporting.

- Both independent projectors saw a trailing empty paragraph after Reject
  All on pair 652. The final paragraph mark resolves away, so the existing
  terminal paragraph rule (#1027) admits this result. The strict package
  comparison still records the extra blank paragraph.
- The schema check flagged `w:rFonts` attributes `w:hint="cs"` and
  `w:csTheme` on pair 824. Both diagnostics were present in the original
  document. The output had no additional schema diagnostic.

Pair indexes start at zero. Sort the union of wider comparison keys
lexicographically and keep the first occurrence of each ordered pair. A clean Word open checks readability only.

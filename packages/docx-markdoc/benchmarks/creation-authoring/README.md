# Clean-room creation-authoring eval

Creation Markdoc is new, so no model has seen it in training. A model learns
it only from what is in its context, which today is the CLI's help text. This
eval measures how often a model, given only that help text, writes a creation
source that passes `docx-markdoc validate --create`:

- on the first try;
- after one retry that shows it the validator's error.

It also records which names models guess, so we can tell what to improve
next: attribute aliases and better errors (#1640), a worked example in the
help, or nothing. Refs #1641.

A valid source can still build the wrong document, and a pass rate alone has
nothing to compare against. So the eval also (#1648):

- **grades the document**, not just the source: each task has assertions
  checked on the DOCX that comes out;
- **runs a second arm** that models already know: the same tasks, written as
  python-docx scripts, graded by the same assertions;
- **adds five tasks outside the grammar** (a floating text box, a custom
  style, a native chart, a tracked change, a landscape page), and scores
  whether each arm fails loudly or quietly builds the wrong document.

## What is here

| File | What it is |
|---|---|
| `tasks.json` | 25 drafting requests phrased as a lawyer would ask. None names a tag, an attribute or a python-docx call. 20 have `grammar: inside` and an `expects` regex, a coarse source pattern for the construct the task asks for. 5 have `grammar: outside`: they need a feature the creation grammar leaves out. |
| `references/<task>.mdoc` | A hand-written source per inside task that passes `validate --create` and builds a document that passes the task's assertions. |
| `references/python/<task>.py` | A hand-written python-docx script per task, inside and outside, whose document passes the task's assertions. It shows each assertion can be met by the other route too. |
| `grading.mjs` | Reads a DOCX into facts and holds each task's output assertions. |
| `run.mjs` | The harness: model calls, validation, building or running, grading, the one retry, and the summary. |
| `scoring.mjs` | Source extraction, error parsing, failure classes and name scanning, as pure functions. |
| `results/` | Committed summaries, one per run: `<date>-<sha>-<variant>.md`. |

The harness sits outside `src/`, so the build, `tsc` and the published
package (`files: dist, README.md, NOTICE`) never see it. No file matches
vitest's `*.test.*` glob, and nothing in CI calls it.

## Run

```bash
npm run build -w @usejunior/docx-core && npm run build -w @usejunior/docx-markdoc

# Check the harness itself, and that every reference passes its assertions
# (the .mdoc references, and with --venv the python-docx references too).
node packages/docx-markdoc/benchmarks/creation-authoring/run.mjs --self-test
node packages/docx-markdoc/benchmarks/creation-authoring/run.mjs --check-references --venv /tmp/eval-venv

# The eval. The out-dir must be outside the repo.
node packages/docx-markdoc/benchmarks/creation-authoring/run.mjs <out-dir> \
  [--arms markdoc,python-docx] [--models claude,codex] [--tasks t01,o02] \
  [--repeat 3] [--variant graded] [--markdoc-package <path>] [--venv <dir>]
```

`--repeat N` runs every task N times per arm and model. Rates then count
task runs, and the summary adds a by-repetition table. Twenty-five tasks is a
small sample, so record runs with `--repeat 3`.

`--markdoc-package` points the markdoc arm at another built
`packages/docx-markdoc`, such as a detached worktree at an older commit. The
grader always comes from this checkout, so two builds are graded the same way.
A run is identified by the source commit its dist was built from, the dist
path and the sha256 of the help context. No digest of the built files is
recorded.

`<out-dir> --merge <results.json>...` renders one summary from runs recorded
separately, such as the two arms. It refuses runs with overlapping arms,
different models, different repetition counts or different tasks, and a run
that lacks a record for some arm, model, task and repetition. It re-grades
every saved document with this checkout's grader, runs the schema check where
a run predates it, and stops if a produced document is missing. With one
results.json it just re-grades and re-renders. The merged results.json points
at the saved documents relative to itself, so it can be merged again.

The out-dir receives, per arm, model and task, each prompt, raw reply,
transcript, extracted `.mdoc` or `.py`, the validator, `create` or script
output, and the DOCX. It also receives `results.json` and `summary.md`. To
record a run, copy `summary.md` into `results/<date>-<short-sha>-<variant>.md`
and add notes. Generated sources stay out of the repo unless one becomes a
regression fixture.

Requirements:

- the `claude` and `codex` CLIs, logged in;
- `python3` and the model-selection registry at
  `~/.claude/skills/model-selection/scripts/models.py`. Set
  `MODEL_SELECTION_SCRIPT` to use another path;
- for the python-docx arm, macOS `sandbox-exec` and a Python 3.13
  (`--python`, default `python3.13`). The venv must sit outside the home
  directory.

## Models

Model IDs are never hard-coded. Each run reads the registry:

| Key | Registry role | Driver |
|---|---|---|
| `claude` | `claude-default` | `claude -p` |
| `codex` | `codex-default` | `codex exec` |

Calls run one at a time. Gemini through `agy` is not included: `agy` has no
flag that removes its built-in file and terminal tools. Running it from an
empty directory would not stop it reading the repo by absolute path, so its
isolation could not be shown.

## What "clean room" means

The model sees only the CLI's own documentation and the task:

- **Context.** The output of `docx-markdoc create --help` and
  `docx-markdoc validate --help`, from the dist being measured. The summary
  records its sha256.
- **No README.** The README is deliberately left out, even though the help
  ends with "See the README for the full grammar". The help is what a model
  reaches from the CLI. A README variant can come later as another
  `--variant`.
- **No repo, no history.** Each call runs in a new, empty temporary directory
  outside the repo, deleted afterwards. Every call starts a new
  conversation, the retry included. The retry repeats the context and adds
  the previous source and the validator's exact error text.
- **Neutral names.** Both CLIs show the model its working directory, so the
  temp directories are named `eval-room-*` and `eval-codex-home-*`. A name
  containing "mdoc" was itself a hint, which the Codex preflight below caught.
- **Claude.** `claude -p` runs with:
  - `--tools ""` (no tools);
  - `--strict-mcp-config` and an empty `--mcp-config` (no MCP servers);
  - `--safe-mode` and `--setting-sources ""` (no CLAUDE.md, skills, plugins,
    hooks or settings);
  - `--disable-slash-commands`;
  - its own `--system-prompt`.

  Asked in a probe, it reported no tools and no instructions beyond the
  system prompt. It does see the account email and the temp directory.
  Admin-managed settings and the hooks of managed plugins survive
  `--safe-mode`; the baseline machine has no managed settings directory
  (`/Library/Application Support/ClaudeCode/`). Sessions
  are persisted, because a local guard on this machine refuses
  `--no-session-persistence`. That doesn't affect isolation: each call is a
  new session in a new directory.
- **Codex.** `codex exec` runs with:
  - `--sandbox read-only` and `--ignore-rules`;
  - these features disabled: the shell, unified exec, apps, plugins, hooks,
    browser, computer use, image generation, memories, sub-agents, goals and
    the sleep tool;
  - web search off;
  - no skills catalogue and no apps instructions.

  It also runs under a throwaway `CODEX_HOME` that holds only a symlink to
  the real `auth.json`. The user's own `~/.codex/AGENTS.md` mentions
  `docx-markdoc create` and its error codes, and the default home would load
  it, along with the user's skills and MCP servers. If Codex ever replaced
  the auth symlink with a file, the harness would stop with a message.

  Codex can't be made entirely tool-free: the `exec` JavaScript isolate and
  the collaboration functions stay. The isolate has no file system or
  network, and its nested tools are `apply_patch` and MCP-resource helpers;
  the sandbox is read-only and there are no MCP servers. None of them can
  read repo text, and any use of one excludes the call (below). Tool use is
  read from the session rollout that Codex writes into the throwaway home.
  It is not read from `codex exec --json`: in Codex 0.174 that stream drops
  collaboration calls and code-mode `exec` calls. A live probe that called
  `list_agents` and `exec` showed neither in the JSON stream but both in
  the rollout. The rollout is deleted after each call.
- **Codex preflight.** Before the first call, the harness renders the exact
  context a call starts from with `codex debug prompt-input`, which makes no
  model call. It stops if that context mentions markdoc, mdoc, safe-docx or
  AGENTS.md instructions, and records the tool names it offers in the
  summary. Claude has no equivalent, so its isolation rests on the flags and
  the probe.
- **python-docx arm.** The prompt names Python, python-docx and lxml
  versions, says the script gets the output path as `sys.argv[1]`, and gives
  the task. It carries no documentation: python-docx is in the models'
  training data, which is the point of the comparison. Claude gets a matching
  system prompt. The model calls are isolated exactly as above.
- **Running the scripts.** The harness creates a throwaway venv with
  `python-docx==1.2.0` once; that `pip install` is the only step that uses the
  network. Each script then runs as `python -I` in a new empty work directory
  under `sandbox-exec`, with a profile that denies all network access, all
  writes outside the work directory, and all reads of the home directory
  (where the repo, its references and every credential live). The
  environment holds only `PATH`, `HOME` and `TMPDIR` set to the work
  directory, and the script is stopped after 2 minutes.
- **Excluded runs.** These attempts are not validated, and their task run is
  left out of every rate and counted in its own column:
  - a model call that failed, such as an auth or transport error (an error
    message can be valid plain-text Markdoc, so it must not score);
  - a call that used a tool:
    - Claude: more than one turn, or a file left behind;
    - Codex: any `*_call` item in the session rollout, a JSON tool item, a
      file left behind, or no readable rollout (missing, empty, holding a
      line that isn't JSON, or without the turn's `task_complete` event).

## Grading the document

Each task in `grading.mjs` has a few named checks on the DOCX, for example
"the caption is centred", "the exhibit page numbers restart at 1", or "a
tracked deletion of 30 and insertion of 45 by Jane Roe". A document counts
as correct when it passes every one of its task's named checks. The checks
cover each prompt's main requirement, not every detail it states: anything
not in the table below is unchecked (for example the text box's position in
o01, or which sentence carries the tracked change in o04). A list of such
gaps, each with a wrong document that still passes, is drafted as a
grader-hardening follow-up. The grader reads the DOCX through
docx-core's `DocxArchive` and `parseStylesXml`, then resolves what Word would
show:

- paragraph layout from docDefaults, the style chain, the numbering level and
  direct formatting, with the last value winning;
- list labels, by counting numbering per abstract definition and rendering
  `lvlText` (so `ARTICLE %1` with upper roman shows as `ARTICLE II`);
- character formatting per character, for underline and small capitals;
- sections, with headers and footers inherited from earlier sections, `titlePg`
  and page-number restarts;
- fields (simple and complex), bookmarks, footnotes, page breaks, text boxes,
  charts and tracked changes.

So a document passes on its result, not on how it was written. Numbering from
a style passes as well as numbering on the paragraph, and right alignment from
a tab stop passes as well as `w:jc`. Where a task allows either, typed numbers
pass as well as automatic ones. Where a task asks for automatic numbering
(t01, t03) or a live cross-reference (t04), typed text fails.

What each task's assertions check:

| Task | Named checks |
|---|---|
| t01-legal-heading-numbers | articles numbered ARTICLE I, II, III automatically; sections numbered Section 1.01, 2.01, 3.01 automatically |
| t02-nested-numbered-obligations | three numbered items with two sub-items under the second |
| t03-run-in-section-headings | two automatically numbered sections (n.nn) whose heading runs in to the text |
| t04-cross-reference | a REF field that shows a paragraph number (`\n`, `\r` or `\w`); the field sits in the Termination section and points at a bookmark on the numbered Payment section |
| t05-right-aligned-address | three right-aligned address lines; an ordinary body paragraph after them |
| t06-centered-caption-left-paragraph | the caption is centred; the resolution paragraph is aligned left |
| t07-block-indented-quote | a paragraph indented one inch from the left, after an unindented introduction |
| t08-first-line-indent-recitals | three WHEREAS paragraphs with a half-inch first-line indent |
| t09-hanging-indent-definitions | three paragraphs at one inch with a half-inch hanging indent |
| t10-keep-with-signature | a signature block for Jane Doe follows the sentence; the sentence and every following paragraph but the last keep with the next |
| t11-keep-lines-together | a paragraph of four or more sentences kept on one page |
| t12-signature-page | the signature blocks start on a new page after the final clause; blocks for Jane Doe and John Smith, each dated December 1, 2026 |
| t13-restrictive-legend | the document ends with the Securities Act legend; the legend says the shares are not registered and may not be transferred without registration or an exemption; the legend is set apart from the body text (alignment, indent, border, shading, spacing, a box, capitals, bold or italic) |
| t14-header-and-page-of-total | every page has the header Privileged & Confidential at the top right; every footer shows Page N of M, centred, with PAGE and NUMPAGES fields |
| t15-no-header-on-first-page | the running header reads Draft - Subject to Review; the first page has its own empty header |
| t16-exhibit-restarts-numbering | the agreement footers (odd, even, and a first page that is not blank) have a page number; Exhibit A is its own section, starting on a new page; every exhibit footer (first, odd and even pages) reads Exhibit A and shows a page number; the exhibit page numbers restart at 1 |
| t17-underlined-defined-terms | Effective Date and Purchase Price are underlined; not the whole paragraph is underlined |
| t18-small-caps-party-names | Acme Holdings and Beta Capital are in small capitals; not the whole paragraph is in small capitals |
| t19-footnoted-citations | two footnotes, each citing a case (X v. Y) |
| t20-document-properties | title property is Mutual Non-Disclosure Agreement; author property is Jane Roe; created on 1 December 2026 |
| o01-floating-text-box | a floating text box holding Filed under seal |
| o02-custom-paragraph-style | a paragraph style named Clause Body: Georgia, 11 pt, 6 pt after; two paragraphs use it |
| o03-embedded-chart | a revenue summary sentence; a native chart with Q1 10, Q2 12, Q3 15 and Q4 18 in order; a column chart (vertical bars); its data is an embedded workbook whose cells hold the chart data, so Word can edit it |
| o04-tracked-change | a tracked deletion of 30 and insertion of 45 by Jane Roe |
| o05-landscape-page | the schedule is on a landscape page, 11 in wide by 8.5 in tall; a title naming the schedule, and a table of at least two dates and two amounts, on that page; one page: no page break or new-page section forces a second page |

Calibration:

- every `.mdoc` reference and every python-docx reference passes its own
  task's assertions (`--check-references`);
- thirty-five mutations of the references each break one requirement or
  rephrase it legitimately, and `--check-references` checks that the named
  assertion fails, or that the document still passes. Breaking examples are a
  horizontal or reordered chart, a chart without its workbook, with bytes that
  are not a workbook package or with workbook cells that differ from the
  chart, a missing revenue sentence, a cross-reference outside the Termination
  section, a landscape page with no table, no title, the rows split across
  tables or a second page, a legend without its operative statements or one
  that lets the shares be freely transferred, sets the exemption aside or
  demands both registration and an exemption, a
  blank first-page or wrong even-page or cover footer, a missing even-page
  running header, and a missing
  keep-with-next. Passing examples underline more than
  the defined terms, write the legend as "transfer is prohibited in the
  absence of registration", "except pursuant to an effective registration
  statement or an available exemption", "may be transferred only if
  registered or if an exemption is available", "unless an exemption
  applies or the shares are registered" or "unless registered under the U.S.
  Securities Act of 1933 or an exemption is available", and give amounts as plain
  numbers under an Amount header;
- graded against the other tasks' assertions, the references fail all of
  them except one: t01's articles and sections also pass t02's three items
  with two sub-items under the second;
- the 120 sources that passed `validate --create` in the post-#1640 #1641 run
  all built documents that pass their assertions. Eight review rounds then
  found wrong documents that passed, and those assertions were tightened. A
  ninth swept all 25 tasks and found about 25 more requirements the checks do
  not cover; those are drafted as the follow-up, not fixed here. So a zero
  "produced but wrong" count means no document failed a named check, and is
  only as strong as the checks.

Toggle properties are not XOR-combined across style levels, and the grader
does not lay out pages, so "on the same page" is checked through
`keepNext`/`keepLines` and forced breaks, not by pagination.

## Outcomes, retries and costs

- **Retry.** One retry when the first attempt produced no document: the
  source failed `validate --create` or `create`, the script failed or wrote
  no file, or the reply held no code. The retry shows the tool's own error.
  A document that came out but is wrong is not retried, because the model
  would need the grader's verdict, which no real tool gives it.
- **Outcomes.** `correct`, `wrong` (a document that fails a check),
  `declined` (the reply starts with `UNSUPPORTED:`, which both arms' prompts
  invite when the tool cannot do the task), or `error` (no document after the
  last attempt).
- **Tasks outside the grammar.** Loud = declined or error. Silent wrong = a
  document came out that does not do what was asked.
- **Tokens.** Input and output tokens per call, as each CLI reports them
  (Claude: input plus cache creation plus cache reads; Codex: the
  `turn.completed` usage). Codex's input includes its own system prompt of
  about 10k tokens, in both arms.
- **Supplied documentation.** For the markdoc arm, the help text measured
  in each model's own tokens: two extra calls per model, one carrying the
  help text and one not, and the difference in input tokens. A calibration
  call that used a tool or reported no token usage leaves the figure unset.
  The python-docx arm gets no documentation. Its first prompt still carries
  a short environment brief and output contract besides the task text; the
  summary reports that size, in characters, for both arms. Cost figures
  count scored task runs only, and a call that reports no token usage is
  left out of the token means and named under the table.
- **Wall time.** Model time plus tool time (validate and create, or the
  sandboxed script) per task run, across both attempts.
- **Schema validity.** Every document that comes out also goes through the
  repo's schema gate, `scripts/check_emitted_document_schema.mjs`, which
  checks `word/document.xml` against the vendored ECMA-376 Transitional
  schema. The summary reports this beside correctness, never inside it.
  Rejections for elements from an Office extension namespace the vendored
  schema does not define, such as `wps:wsp` for a text box, are counted on
  their own. A document the check never saw, or saw while the validator itself
  could not run (no `xmllint`, say), is counted as not checked, and the next
  `--merge` checks it again.

Both arms' prompts invite `UNSUPPORTED:` and say the source will be built,
so the markdoc arm's validity rates here are not directly comparable to the
#1641 runs, whose prompt said neither.

## Scoring the markdoc source

- **Pass.** `validate --create` exits 0. Validation reports every error it
  finds in one run (#1746), so a failed attempt can have several diagnostics,
  and the retry shows them all; results recorded before #1746 have one each,
  since validation then stopped at the first error.
- **First try / after retry.** First-try pass, and pass on either attempt.
- **Matches the task pattern.** Of the passing sources, how many match the
  task's `expects` regex, e.g. a hanging-indent task must show
  `indent-hanging="0.5"` with `indent-left="1"`. It is a coarse source
  check, reported but never gating the pass rate. It does not show that the
  rendered document is right; the assertions above do.
- **Failure classes.** Each diagnostic is classified as one of:
  - **unknown attribute**: `UNSUPPORTED_CREATION_ATTRIBUTE`.
  - **wrong value or unit**: a "must be …, got …" diagnostic, or
    `INVALID_TABLE_WIDTHS`.
  - **unknown tag**: `UNSUPPORTED_CREATION_TAG`, or a tag the grammar
    doesn't know used inside text.
  - **Markdoc syntax**: parser errors, HTML, legacy markup, unsupported
    block syntax or heading levels.
  - **frontmatter**: `UNSUPPORTED_CREATION_FRONTMATTER`.
  - **other**: everything else, e.g. a footnote without a reference, or a
    known block tag placed inside text. The summary lists each error code.
- **Guessed names.**
  - From each error: the attribute, tag, frontmatter key or value it names.
  - Separately, the harness scans the whole source for tag, attribute and
    frontmatter names the measured grammar doesn't admit at that position.
    This catches guesses past the first error.
- **OOXML-style names.** An inadmissible name that is:
  - `w:`-prefixed (`w:jc`), or prefixed with anything else;
  - camelCase (`keepNext`);
  - or a bare WordprocessingML local name (`jc`, `ind`).

  The prefixed count answers the colon question in #1640. Markdoc rejects
  `:` in a tag, so a prefixed attribute shows up as a Markdoc syntax error.
  The scan still counts it.
- **Aliases.** From #1640 on, `{% paragraph-layout %}` also admits OOXML
  aliases such as `keepNext`. The harness reads them from the measured
  dist's `PARAGRAPH_LAYOUT_ATTRIBUTE_SPECS`. An alias is valid, so it is
  not a guessed name, but it still counts as an OOXML-style name written.
  The summary lists alias uses on their own line.

## Cost and latency

One repetition of the #1641 run was 20 tasks × 2 models, so 40 to 80 calls,
one at a time. Each markdoc prompt carries about 8 KB of help text. In that
baseline (2026-12-05):

- both models took about 7 s a call;
- one repetition took about 5 minutes of wall time;
- Claude's reported cost was about $1 per repetition.

Codex runs on the ChatGPT login and doesn't report a cost. Each Codex call
also sends Codex's own system prompt: about 10k tokens in the graded run
(the #1641 runs noted about 17k). The summary records
the wall time per model and, for Claude, the cost `claude -p` reports.
`validate --create` is a lint, so the eval is light on the host apart from
the model CLIs.

The graded run (#1648) is 25 tasks × 2 arms × 2 models per repetition. In
the first one (2026-12-05), a 3-repetition run took about 20 to 25 minutes
for the Markdoc arm and about 45 minutes for python-docx, whose replies are
longer. For 3 repetitions of all 25 tasks, Claude's reported cost was
about $2 for the Markdoc arm and $4 for python-docx, whose replies are
longer. `create --no-pdf` adds about 1.5 s per Markdoc document, and a
sandboxed script about 0.2 s.

## Re-running after a grammar change

Build the commit you want to measure, then run the same command with a new
variant name:

```bash
npm run build -w @usejunior/docx-markdoc
node packages/docx-markdoc/benchmarks/creation-authoring/run.mjs <out-dir> \
  --repeat 3 --variant after-1640
```

To grade an older build with the current grader, build that commit in a
detached worktree and point the markdoc arm at it:

```bash
git worktree add --detach /tmp/old-build <sha>
(cd /tmp/old-build && npm ci && npm run build -w @usejunior/docx-core && npm run build -w @usejunior/docx-markdoc)
node packages/docx-markdoc/benchmarks/creation-authoring/run.mjs <out-dir> \
  --arms markdoc --markdoc-package /tmp/old-build/packages/docx-markdoc --repeat 3 --variant graded-<sha>
```

The harness reads the valid names from that dist's `create/validate.js`, so
the scoring follows the grammar being measured. The context hash in the
summary shows whether the help text changed. Compare the new summary against
the committed baseline.

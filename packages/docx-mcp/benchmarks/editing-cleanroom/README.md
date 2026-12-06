# Clean-room editing eval: safe-docx MCP tools vs python-docx

This eval measures how well a fresh agent edits real Word documents through the safe-docx MCP tools, compared with the same agent writing python-docx scripts. It is a response to the claim that MCP document tools are "a new DSL the agent has to learn on the fly" and only "cover the common 80%". It answers three questions with deterministic numbers:

- How often does the agent make the edit a lawyer asked for, without damaging the rest of the document?
- When it cannot, does it say so (a loud refusal), or does it hand back a damaged document and report success (a silent wrong output)?
- What does each approach cost in tool calls, tokens and wall time?

See issue #1649. The sibling eval for creation Markdoc is in `packages/docx-markdoc/benchmarks/creation-authoring/` (#1641).

It is a developer-run harness. It calls models through the `claude` and `codex` CLIs and never runs in CI. Nothing here is in the package's published `files`, vitest's `src/**/*.test.ts` glob, or the TypeScript project. Transcripts, outputs and documents stay outside the repo; only the harness, the task set, the manifest and the results summaries are committed.

## Files

| File | What it is |
|---|---|
| `corpus.manifest.json` | 15 documents from the SuperDoc docx-corpus: corpus id, URL, sha256 of the served bytes, feature counts, and why each was picked. |
| `fetch-corpus.mjs` | Downloads the documents into a cache folder and verifies each sha256. |
| `tasks.json` | 42 editing requests phrased as a lawyer would ask, with each task's assertions. |
| `grade.mjs` | Deterministic grading through `@usejunior/docx-core`. |
| `run.mjs` | Runs the arms, grades, and writes `results.json` and `summary.md`. Also `--calibrate`, `--check-tasks`, `--regrade` and `--self-test`. |
| `mcp-proxy.mjs` | Stdio MCP proxy in front of each arm's server: logs every tool call and enforces the tool-call budget. |
| `python-runner-mcp.mjs` | The python-docx arm's only tool, `run_python`, sandboxed. |
| `report.mjs` | Summary tables. |
| `results/` | Committed summaries, named `<date>-<sha>.md`. |

## How to run

From the repository root, with `claude` and `codex` logged in:

```bash
npm install
npm run build -w @usejunior/docx-mcp

CORPUS=/path/outside/repo/corpus
RUNS=/path/outside/repo/runs
VENV=/path/outside/repo/venv

node packages/docx-mcp/benchmarks/editing-cleanroom/fetch-corpus.mjs --cache "$CORPUS"
python3 -m venv "$VENV" && "$VENV/bin/pip" install python-docx lxml

# Grader checks (no model calls)
node packages/docx-mcp/benchmarks/editing-cleanroom/run.mjs --self-test
node packages/docx-mcp/benchmarks/editing-cleanroom/run.mjs --check-tasks --corpus "$CORPUS"
node packages/docx-mcp/benchmarks/editing-cleanroom/run.mjs --calibrate "$RUNS/calibration" --corpus "$CORPUS" --venv "$VENV"

# The eval itself (model calls run one at a time)
node packages/docx-mcp/benchmarks/editing-cleanroom/run.mjs "$RUNS/full" --corpus "$CORPUS" --venv "$VENV" \
  [--arms mcp,python] [--models claude,codex] [--tasks t01,t16] [--budget 30] [--timeout-min 15]
```

A run can be resumed or extended: records already in `<out>/results.json` are kept, and only the selected task, arm and model combinations are rerun. `--regrade <out>` re-grades saved outputs after a grader change without calling any model.

Models come from the model-selection registry (`models.py role claude-default` and `role codex-default`), never from this code.

## The clean room

Each model call starts with no memory of anything:

- **Working folder.** A new temporary folder outside the repo holding only the input document, under a neutral name. The output is saved next to it as `edited.docx`. Both are named by absolute path in the prompt.
- **One tool source.** Each arm exposes exactly one MCP server, and the model has no other tools: no shell, no file reading, no web.
  - The **safe-docx arm** runs the server built from this checkout (`packages/docx-mcp/dist/cli.js serve`) with `SAFE_DOCX_ALLOWED_ROOTS` set to the room, so its tools cannot open anything outside it. The model's only documentation is the server's own tool descriptions.
  - The **python-docx arm** gets one tool, `run_python`, which runs a script with a throwaway venv's interpreter (python-docx and lxml installed) under macOS `sandbox-exec`. The sandbox denies the network and denies writes outside the room. It also denies reading files or listing directories anywhere except the room, the venv, the interpreter's own install and the system library roots (`/usr`, `/System`, `/Library`, `/private/etc`, `/opt/homebrew`, `/usr/local`). So a script cannot reach the repo, the corpus cache, other runs, the home folder or any other mount.
  - **Server environment.** The proxy starts each arm's server with only `PATH`, `LANG`, `HOME` (set to the room) and the arm's own variables. No credentials or config paths from the user's shell (such as `GOOGLE_SERVICE_ACCOUNT_KEY` for safe-docx's Google Docs path) reach it.
- **Claude.** `claude -p` with `--tools ''` (no built-in tools), `--strict-mcp-config --mcp-config <the arm's server>`, `--allowedTools mcp__<server>`, `--setting-sources ''` (no settings files, hence no CLAUDE.md or hooks), `--disable-slash-commands`, and a one-line system prompt. `--safe-mode` would also drop the `--mcp-config` server, so it is not used. Claude Code refuses `--no-session-persistence` in this setup, so the harness deletes the run's session folder under `~/.claude/projects/` afterwards. Tool search is off (`ENABLE_TOOL_SEARCH=false`), so every tool schema is in context from the first turn.
- **Codex.** `codex exec` under a throwaway `CODEX_HOME` that holds a symlink to the real `auth.json` and a `config.toml` naming only the arm's MCP server, so the user's AGENTS.md, skills, plugins, other MCP servers and memories never load. The shell tool, apps, plugins, hooks, browser, image generation and memories are disabled, web search is off, the sandbox is read-only, and the session is ephemeral.
- **Same prompt for every arm and model.** It states the input path, the output path, the arm's one-sentence tool note, the budget, and that nobody will answer questions. It asks for a short summary at the end, or a plain statement of what could not be done, and to leave anything undone untouched. Then it gives the lawyer's request.

## Budget and fairness

Every arm and model gets one attempt per task, 30 MCP tool requests (enforced by the proxy, which answers further requests with an error), and 15 minutes of wall time. Claude also gets `--max-turns` of budget + 5 as a backstop. Codex has no turn limit flag, so the proxy's request cap is the binding limit for both.

A request is not the same unit on both arms. One `run_python` request runs a whole script, with a 120 s limit per script. A safe-docx request is one tool operation, or a list of them through `batch_edit`, and both harnesses allow it 300 s.

The two harnesses differ in ways the eval does not control:

- Claude runs with our one-line system prompt. Codex keeps its built-in coding-agent instructions, which `codex exec` does not let us replace.
- Effort comes from the registry. At the time of the committed run it was high for Claude and low for Codex.

The arms differ by design. The safe-docx tools read the document as paragraphs with stable ids, and their saves can emit tracked changes. With python-docx, a tracked change has to be hand-written as `w:ins`/`w:del` XML through lxml.

## What is graded

`grade.mjs` reduces a document to a snapshot. It builds the accepted view and the rejected view of the body and of every referenced header and footer, using docx-core's own `acceptChanges` and `rejectChanges`. For each paragraph it records the visible text, style, direct numbering (`numId`/`ilvl`), hyperlinks and a formatting signature. It also records the top-level tables (accepted view) and every tracked revision as found in the file. The formatting signature is the canonical `w:pPr` plus each run's canonical `w:rPr` and hyperlink target, with rsids, w14 attributes and revision children dropped, and adjacent identical runs merged.

The input's and the output's paragraph lists are aligned by longest common subsequence on text. Each task then gets these assertions:

| Assertion | Meaning |
|---|---|
| `target_changed` | The paragraphs the task names left the input, the paragraphs it asks for appear in the output, and every task-specific check passes. When old and new text are named in pairs, as many paragraphs must gain the new text as lost the old. Checks cover several things: same style, numbering or set of run formats as a named paragraph; a named span formatted like a span in that paragraph; position; table row contents and row count; hyperlink target; header/footer text; and revisions gone or still present. |
| `tracked` | For tasks that ask for tracking: rejecting every revision in the output gives back the input's rejected text, and the output holds new revisions. |
| `outside_unchanged` | No other paragraph's accepted text changed, in the body or in headers and footers. For untracked tasks, the rejected view, headers and footers included, may also change only where the task allows. For tracked tasks, the rejected view's text is checked under `tracked`. |
| `formatting_preserved` | Every aligned paragraph the task does not target keeps its formatting signature. This applies to the accepted view, and also to the rejected view unless the task accepts or rejects revisions wholesale. In the rejected view, a tracked task's own target paragraph is checked too, because rejecting the edit must restore it. |
| `prior_revisions_kept` | Tracked changes already in the input survive unless the task resolves them or they sit in a paragraph the task targets. They are compared per part, author, type and paragraph (its text and its occurrence among same-text paragraphs), so splitting or merging adjacent revisions of one author does not count as a change. |
| `schema_valid` | The output's `word/document.xml` raises no schema error that the input did not already have, per `scripts/check_emitted_document_schema.mjs`. That script preprocesses Markup Compatibility (w14 and mc attributes) before validating against the ECMA-376 Transitional schema. The input's baseline is taken after removing a leading byte-order mark, which every tool removes anyway. |

A run's outcome is one of:

- `achieved`: every assertion passes.
- `refused`: no output, or an output with nothing changed, and the final message says the agent could not do it.
- `no_output`
- `failed`
- `harness_error`

Failure classes are assigned from the outcome:

- **tool limitation or refusal:** refused, or failed with a final message admitting it.
- **silent wrong output:** failed while the final message claims success.
- **tool-usage mistake:** no output and no refusal, for example a run that never saved or ran out of budget.
- **harness error:** the CLI failed before any tool call.

Classes are assigned automatically. The committed results file explains any case where reading the transcript suggests a different reading.

### Keeping the grader honest

- `--self-test` exercises the alignment, the assertions and the refusal detector on synthetic snapshots.
- `--check-tasks` confirms that every pattern a task names matches the input, and that no task passes on the untouched input.
- `--calibrate` opens and saves every corpus document with no edit, three ways: a safe-docx tracked save, a safe-docx clean save and a python-docx save. Each round trip must grade as unchanged, so toolchain noise (run merging, rsids, revision splitting, a byte-order mark) cannot show up as an agent failure. All 45 round trips pass. This is identity under this grader, not proof of fidelity across the whole package.
- Tasks that no arm or model passed are read by hand before a result is written up, to separate an impossible or mis-specified assertion from a real failure.

## Corpus and licensing

The documents come from the [SuperDoc docx-corpus](https://huggingface.co/datasets/superdoc-dev/docx-corpus), which its dataset card licenses under ODC-By 1.0. Attribution: docx-corpus by SuperDoc (superdoc-dev). The dataset licence covers the dataset, not the rights in the underlying documents, which are third-party files collected from the public web. So the repo commits only the manifest (corpus id, source URL, sha256, why each was picked) and the fetch script. The bytes are never committed. `tasks.json` does quote short passages of the documents' text, and the names of the reviewers whose tracked changes some tasks act on, because its assertions need them.

The dataset describes each row's id as the file's SHA-256. The bytes `docxcorp.us` serves today hash differently, so the manifest pins the hash of the served bytes, and `fetch-corpus.mjs` verifies that.

Selection: English legal, policy and government documents of 1,200 to 8,000 words were sampled from the dataset's filter API, downloaded and scanned for tables, numbering, tracked changes, hyperlinks, heading styles and header/footer text. The 15 picked between them cover every category. Six carry tracked changes by real reviewers, one of them a machine-generated legislative comparison. Every document opens in the safe-docx server and passes calibration.

## Cost notes

Each task is a full agent session, so cost scales with tasks × arms × models. Run model calls one at a time. Use `--tasks` and `--arms` for a cheap smoke, for example 3 tasks on one model.

Claude's JSON output reports a cost in dollars. Codex reports tokens only. Both appear in the summary.

On a loaded machine, check the 1-minute load and swap before starting a batch: the harness runs one model call at a time, but each spawns an MCP server and, for grading, `xmllint`.

## Limitations

- **One attempt per task, one run per combination.** Rates carry sampling noise, and a single task flipping moves a category by many points. The committed tables report counts, not just percentages.
- **The task set reflects our priors.** It was written knowing what safe-docx supports, but `expectRefusal` marks the tasks we expected it not to support (hyperlinks, table rows, paragraph styles), and they are reported separately.
- **Text-level alignment.** A task that moves text between paragraphs can show up as a removal plus an addition, which the task's patterns must allow.
- **Formatting scope.** Formatting checks cover direct paragraph and run properties, not style definitions or section properties. For new paragraphs, run formatting is checked only where the task names a reference paragraph (`sameRunFormats`, `spanFormat`).
- **Refusal detection is a phrase match** on the final message. It decides only between "refused" and "silent wrong output" for runs that failed. Classes are not changed by hand; the results file says how they were checked against the transcripts.
- **Schema validity** is checked on `word/document.xml` only, the part the gate script validates. Header and footer parts are not schema-checked.
- **Harness asymmetry.** The model harnesses differ as described under Budget and fairness. The eval compares agent-plus-harness combinations, not bare models.

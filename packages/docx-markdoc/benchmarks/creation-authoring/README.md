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

## What is here

| File | What it is |
|---|---|
| `tasks.json` | 20 drafting requests phrased as a lawyer would ask. None names a tag or an attribute. Each has an `expects` regex for the construct the task is about. |
| `references/<task>.mdoc` | A hand-written source per task that passes `validate --create`. It shows each task can be done with the grammar the help describes. |
| `run.mjs` | The harness: model calls, validation, the one retry, scoring, and the summary. |
| `scoring.mjs` | Source extraction, error parsing, failure classes and name scanning, as pure functions. |
| `results/` | Committed summaries, one per run: `<date>-<sha>-<variant>.md`. |

The harness sits outside `src/`, so the build, `tsc` and the published
package (`files: dist, README.md, NOTICE`) never see it. No file matches
vitest's `*.test.*` glob, and nothing in CI calls it.

## Run

```bash
npm run build -w @usejunior/docx-markdoc

# Check the harness itself, and that every reference source still validates.
node packages/docx-markdoc/benchmarks/creation-authoring/run.mjs --self-test
node packages/docx-markdoc/benchmarks/creation-authoring/run.mjs --check-references

# The eval. The out-dir must be outside the repo.
node packages/docx-markdoc/benchmarks/creation-authoring/run.mjs <out-dir> \
  [--models claude,codex] [--tasks t01,t07] [--repeat 3] [--variant baseline]
```

`--repeat N` runs every task N times per model. Rates then count task runs,
and the summary adds a by-repetition table. Twenty tasks is a small sample,
so record runs with `--repeat 3`.

The out-dir receives, per model and task, each prompt, raw reply, transcript,
extracted `.mdoc` and validator output. It also receives `results.json` and
`summary.md`. To record a run, copy `summary.md` into
`results/<date>-<short-sha>-<variant>.md` and add notes. Generated sources
stay out of the repo unless one becomes a regression fixture.

Requirements:

- the `claude` and `codex` CLIs, logged in;
- `python3` and the model-selection registry at
  `~/.claude/skills/model-selection/scripts/models.py`. Set
  `MODEL_SELECTION_SCRIPT` to use another path.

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
- **Claude.** `claude -p` runs with:
  - `--tools ""` (no tools);
  - `--strict-mcp-config` and an empty `--mcp-config` (no MCP servers);
  - `--safe-mode` and `--setting-sources ""` (no CLAUDE.md, skills, plugins,
    hooks or settings);
  - `--disable-slash-commands`;
  - its own `--system-prompt`.

  Asked in a probe, it reports no tools and no instructions beyond the
  system prompt. The harness still sees the account email and the temp
  directory. Sessions are persisted, because a local guard on this machine
  refuses `--no-session-persistence`. That doesn't affect isolation: each
  call is a new session in a new directory.
- **Codex.** `codex exec` runs with:
  - `--sandbox read-only`;
  - the shell tool, apps, plugins, hooks, memories, browser, computer use
    and image generation disabled;
  - web search off;
  - `--ephemeral` and `--ignore-rules`.

  It also runs under a throwaway `CODEX_HOME` that holds only a symlink to
  the real `auth.json`. The user's own `~/.codex/AGENTS.md` mentions
  `docx-markdoc create` and its error codes, and the default home would load
  it, along with the user's skills and MCP servers. Codex still loads its
  built-in system skills catalogue, none about docx-markdoc. If Codex ever
  replaced the auth symlink with a file, the harness would stop with a
  message.
- **Tool-use check.** A call counts as having used a tool if it:
  - left a file in its directory;
  - took more than one turn (Claude);
  - emitted a non-message item (Codex).

  The summary reports the count, which should be 0.

## Scoring

- **Pass.** `validate --create` exits 0. Validation stops at the first
  error, so each failed attempt has one diagnostic.
- **First try / after retry.** First-try pass, and pass on either attempt.
- **Uses the asked-for construct.** Of the passing sources, how many match
  the task's `expects` pattern, e.g. a hanging-indent task that passes
  without a hanging indent. This is reported but doesn't gate the pass
  rate. Validity is what the eval measures; the document's look is not
  graded.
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

## Cost and latency

One repetition is 20 tasks × 2 models, so 40 to 80 calls, one at a time.
Each prompt carries about 8 KB of help text. In the baseline (2026-12-05):

- both models took about 7 s a call;
- one repetition took about 5 minutes of wall time;
- Claude's reported cost was about $1 per repetition.

Codex runs on the ChatGPT login and doesn't report a cost. Each Codex call
also sends about 17k tokens of Codex's own system prompt. The summary records
the wall time per model and, for Claude, the cost `claude -p` reports.
`validate --create` is a lint, so the eval is light on the host apart from
the model CLIs.

## Re-running after a grammar change

Build the commit you want to measure, then run the same command with a new
variant name:

```bash
npm run build -w @usejunior/docx-markdoc
node packages/docx-markdoc/benchmarks/creation-authoring/run.mjs <out-dir> \
  --repeat 3 --variant after-1640
```

The harness reads the valid names from that dist's `create/validate.js`, so
the scoring follows the grammar being measured. The context hash in the
summary shows whether the help text changed. Compare the new summary against
the committed baseline.

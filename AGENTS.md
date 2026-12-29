## ECMA-376 conformance

safe-docx targets a defined subset of [ECMA-376 5th edition](spec-compliance/CONFORMANCE.md).
The registry, normative schemas, and executable evidence live under `spec-compliance/`.

- **Targeted sections + Non-Goals:** [`spec-compliance/registry/ecma-376.md`](spec-compliance/registry/ecma-376.md)
- **Vendored normative schemas:** [`spec-compliance/ecma-376/schemas/`](spec-compliance/ecma-376/schemas/)
- **Citation-hygiene rules + `@conformance` tag grammar:** [`spec-compliance/AGENTS.md`](spec-compliance/AGENTS.md)

When editing OOXML behavior, lead conformance claims with a `@conformance ECMA-376 edition <N>, Part <N> § <SECTION>`
JSDoc tag and use `@see` for internal issue references. Cite the same section in
an `@conformance` comment above the relevant test. The lint
`npm run check:conformance-citations` enforces both.

## Workflow Conventions

Follow all conventions in [CONTRIBUTING.md](CONTRIBUTING.md). The rules below are **mandatory** for AI agents:

### Branch Naming
- ALWAYS create a branch before committing. Never commit directly to `main`.
- Issue work: `{issue}-{short-description}-{YYYYMMDD}` (e.g., `42-add-redline-support-20260221`)
- Minor fixes: `tweak-{description}` (e.g., `tweak-fix-typo-in-readme`)

### Commits
- Use conventional commit format: `type(scope): imperative description`
- Valid types: feat, fix, refactor, test, docs, chore, ci, perf, style
- Scope to the package: `feat(docx-primitives):`, `fix(safe-docx):`, `refactor(docx-comparison):`
- Body MUST explain WHY, not just what. Longer is better.
- Reference the issue: `Fixes: #N` or `Ref: #N`

### Pull Requests
- Keep PRs small and focused — one concern per PR.
- NEVER force push after a review has started.
- Include screenshots for any visual changes.
- The `LLM gate (advisory)` check costs money per run, so it runs once, when the PR opens (or when a draft is marked ready), and not on later pushes. It is not required and never blocks a merge. Read its comment after opening. If later pushes change the substance of the PR, run it again on the current head: `gh pr edit <N> --remove-label llm-gate/rerun; gh pr edit <N> --add-label llm-gate/rerun`, or `gh workflow run llm-gate-dispatch.yml -f pr_number=<N>`. Do not re-run it for small fixes. Run it once by hand if no gate comment appears after opening (for example the PR opened with merge conflicts, or was reopened), or if the comment says the gate did not complete because the head changed. The label does nothing on a draft PR; the `gh workflow run` form does.

### Pre-submit
- All CI checks must pass locally before pushing: `npm run build && npm run lint:workspaces && npm run test:full && npm run check:conformance-evidence`
- Also run `npm run check:real-corpus` before pushing when the change touches any of:
  - `packages/docx-compare/` (including `strategy-differential-manifest.json` and `real-corpus-manifest.json`);
  - `packages/docx-core/` code that comparison imports, for example XML/DOM and archive helpers, relationships, sections, package checks, bookmarks, numbering, fields, tracked-change markup, or the atomizer (the list is not exhaustive: when unsure, run the gate);
  - `scripts/prepare_real_comparison_corpus.mjs`, `scripts/update_strategy_differential_manifest.ts`, or `scripts/check_real_corpus.mjs`.

  The script runs the required CI check "Real-corpus comparison gates" locally. Without a corpus those suites skip, so `npm run test:run` cannot catch a stale strategy-differential manifest. `npm run test:full` runs it as its last step; `npm run test:run` does not. It takes about an hour (52 to 83 minutes in CI in December 2026; all suites run serially, and most of the time goes to the authored before/after pairs) and needs the network on first use; changes outside the paths above can rely on the CI check. The script downloads the SHA-256-pinned NVCA corpus into `.tmp/real-comparison-corpus/` (gitignored; override with `SAFE_DOCX_REAL_CORPUS_DIR` or `--corpus-dir <dir>`, e.g. to share one cache across worktrees), then runs the gate with `SAFE_DOCX_REAL_CORPUS_REQUIRED=1` and `SAFE_DOCX_STRATEGY_DIFFERENTIAL_REQUIRED=1`. The first run needs the network; later runs reuse cached files whose hashes still match. `-- --skip-prepare` runs offline against the cache, and a missing or stale cache then fails the gate instead of skipping it. If the gate reports manifest drift, regenerate with `npm run update:strategy-differential-manifest -- --corpus .tmp/real-comparison-corpus --write` (after merging `origin/main` when the manifest conflicts), and never hand-edit the JSON.

### Test Fixtures

Before adding OOXML / DOCX test fixtures, check `packages/docx-core/src/testing/` first.

- **Field XML primitives and complete-field constants** (`<w:fldChar>`, `<w:instrText>`, NUMPAGES / PAGE / PAGEREF sequences, fragmented modification patterns, whole-field `<w:ins>`/`<w:del>` wrappers): use `packages/docx-core/src/testing/ooxml-fixtures.ts`. Add new constants and helpers there rather than inline in a test file.
- **Minimal DOCX package from raw body XML**: use `buildDocxFromBodyXml(bodyXml)` from `ooxml-fixtures.ts`. Do not copy-paste a local `JSZip` builder unless the test needs a deliberately different package shape (e.g., to test how the engine handles a missing `_rels/.rels`).
- **Paragraph-array DOCX with optional footnote/comment/bookmark scaffolding**: use `buildSyntheticDocx` from `packages/docx-core/src/integration/synthetic-docx-fixture.ts`.

Tests in other packages import these helpers, and the LibreOffice oracle, from `@usejunior/docx-core/testing`, not by relative path. If a helper you need is not there, export it from `packages/docx-core/src/testing/entry.ts`.

Inline OOXML literals are acceptable for scenario fixtures that are *the subject* of a test (e.g., a deliberately malformed standalone-`<w:fldChar>` regression guard). They are not acceptable for re-deriving shapes that already live in the fixtures module — that produces the kind of cross-file drift issue #221 was filed to fix.

## Skills

A skill is a set of local instructions stored in a `SKILL.md` file.

### Available skills

- `docx-editing`: Surgically edit existing (brownfield) .docx files with formatting preservation and tracked changes via the Safe-DOCX MCP server. Use when reading, searching, editing, commenting on, or comparing Word documents. (From-scratch generation lives in the `@usejunior/docx-core` library API, not in this MCP server.) (file: `skills/docx-editing/SKILL.md`)


## Comparison regression evidence

Preserve the tab-adjacent redline regression (#1017). Matching runs with identical
formatting and unchanged tabs should refine changed text without deleting
unchanged words or duplicating tabs. The comparator regression lives in
`packages/docx-compare/src/tagged/pipeline-tab-adjacent-refinement.test.ts`.
The independent minimality verifier covers the same boundary from the output
side in `packages/docx-release-verifier/src/minimality.test.ts`.

`GEMINI.md` is shipped as context for the Gemini extension. Repository
contributor instructions live here.

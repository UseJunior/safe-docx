# Contributing

Thanks for helping improve Safe Docx. This guide covers the common contribution paths: document primitives, MCP tools, format providers, conformance evidence, and documentation.

All contributors must follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Ways To Contribute

1. **Add or repair a document primitive** — change general OOXML or ODF behavior in the format package that owns it.
2. **Add or improve an MCP tool** — extend the central catalog, dispatch layer, provider behavior, and generated reference together.
3. **Improve comparison** — add a narrowly specified comparison or tracked-change behavior with round-trip evidence.
4. **Strengthen conformance** — connect implementation, tests, citations, schemas, and explicit non-goals.
5. **Improve documentation** — keep tutorials, architecture, generated references, and package boundaries aligned with the code.

## Ground Rules

- Create a branch before committing. Never commit directly to `main`.
- Keep pull requests focused on one concern.
- Preserve unrelated changes in a dirty worktree.
- Add test evidence for behavior changes.
- Record public behavior changes in the owning package documentation and tests.
- Follow the ECMA-376 citation rules when changing claimed OOXML behavior.
- Do not force-push after review begins.

## Repository Layout

```text
safe-docx/
├── packages/              Published libraries and MCP runtime
├── skills/                Agent instructions for document editing
├── docs/                  User and maintainer guides
├── spec-compliance/       ECMA-376 registry, schemas, and reports
├── tests/                 Cross-package fixtures and integration tests
└── site/                  Public documentation site
```

Package ownership:

| Package | Responsibility |
|---|---|
| `docx-mcp` | Agent-facing tools, sessions, policy, and provider dispatch |
| `docx-core` | General OOXML primitives and document generation |
| `docx-compare` | DOCX comparison and redline construction |
| `odf-core` | ODF editing and tracked changes |
| `google-docs-core` | Google Docs reads, writes, and anchors |
| `safe-docx` | Stable end-user executable name, and the library entries `@usejunior/safe-docx/compare` and `@usejunior/safe-docx/edit` |

## Domain Boundaries

Safe Docx is a general document library. Public vocabulary should come from Word, OOXML, ODF, or a small set of explicit agent affordances: paragraph, run, table, row, cell, border, numbering, section, comment, revision, outline, and similar concepts.

Do not add concepts tied to one downstream document type or product. A signature block is a table assembled by the consumer; it is not a core `SignatureBlock` primitive. Agreement fields, parties, cover terms, and domain-specific recipes belong outside `packages/*/src/**`.

Agent affordances are appropriate when they solve a general model constraint, such as a token-efficient outline. Name them for that general function.

## Package Dependency Direction

Packages depend on each other in one direction. `docx-core` is at the bottom and `safe-docx` is on top. Each package may import only the packages below, by package name (`@usejunior/<name>` or a subpath):

| Package | May import |
|---|---|
| `docx-core`, `google-docs-core`, `docx-release-verifier`, `docx-render-verifier` | no other workspace package |
| `docx-compare`, `odf-core` | `docx-core` |
| `docx-markdoc` | `docx-core`, `docx-compare` |
| `docx-mcp` | `docx-core`, `docx-compare`, `odf-core`, `google-docs-core` |
| `safe-docx` | `docx-compare`, `docx-core`, `docx-mcp` |
| `safe-docx-mcpb` | `safe-docx` |

The table is written once, as data, in `scripts/dependency-direction.json`. A relative path that leaves a package and lands in another one (`../../docx-core/src/...`) is never allowed, whatever the direction, because it bypasses the package's public entry. Top-level `scripts/` may import any package by name, but not by such a relative path.

`npm run check:dependency-direction` scans `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs` and `.cjs` files (including `.d.ts`) in `packages/*/src`, `packages/*/bin`, `packages/*/scripts`, `packages/*/test*`, the source files at each package root (such as `safe-docx/index.js`) and top-level `scripts/`. It needs no build and runs in CI and `preflight:ci`. It recognises these import forms:

- `import … from 'x'`, `import 'x'` and `import type … from 'x'`;
- `export … from 'x'`;
- `import x = require('x')` and type-position `import('x').T`;
- `import(x)`, `require(x)` and `require.resolve(x)`;
- `vi.mock`, `vi.doMock`, `vi.unmock`, `vi.doUnmock`, `vi.importActual` and `vi.importMock` (and the `jest` equivalents).

In the call forms, `x` may be a string, a template literal whose substitutions are strings, or a `+` of those. Any other specifier is not checked; in production code the check counts these and lists them with `--verbose`. Other forms, such as `vi['mock'](…)` or a loader from `createRequire()`, are not recognised. The check guards against drift, not against deliberate evasion: it reads specifiers as written (a percent-encoded path is not decoded) and does not follow symlinks.

Test code is any `*.test.*` or `*.spec.*` file, any file under a `testing/`, `test-primitives/`, `__tests__/`, `test/`, `tests/`, `fixtures/` or `__fixtures__/` directory, any file whose name contains `test-helper`, `test-utils` or `test-support`, anything in `packages/*/scripts`, `packages/*/test*` or top-level `scripts/`, and tool config files at a package root (`vitest.config.*`, `esbuild.config.*` and similar). Everything else is production code, including `src/integration/` modules that are not tests. Any file under `packages/*/bin/`, and any file a package's `main`, `types`, `bin` or `exports` names, is production whatever its name. The check reads calls through parentheses and type wrappers, so `(require)('x')` counts like `require('x')`.

Production code may not break the direction at all. Test code that broke it before the check existed is listed in `scripts/dependency-direction-baseline.json`. One entry is per file, target package, violation kind and scope: it covers every import of that kind from that file to that target, and a package-name import and a relative reach-in from the same file to the same target are two entries. The list may only shrink:

- a new violation fails, and so does an entry that no longer matches an import (stale);
- duplicate entries and production entries are configuration errors;
- on a pull request, CI fails on any entry that the base branch's baseline lacks; if the baseline file does not exist on the base branch (its first introduction), that comparison is skipped and the check says so.

When you remove a violation, run `node scripts/check_dependency_direction.mjs --write-baseline`. It only prunes stale entries and never adds one.

`npm run check:package-subpath-imports` checks that every `@usejunior/<package>/<subpath>` import matches that package's `exports` map, following Node's rules: an exact key, or a single-`*` key with a non-empty match; the target is resolved in manifest order under the `node`/`import`/`default` conditions for ESM forms and `node`/`require`/`default` for `require`; a `null` target blocks. It reads every source file inside each package directory (including `benchmarks/` and the like), top-level `scripts/`, sources under `site/`, `skills/`, `examples/` and `docs/`, and `ts`/`js` Markdown code fences under those folders, `packages/` and the repository root. To keep an old or made-up import in a fence on purpose, add `subpath-check-ignore` after the language (` ```ts subpath-check-ignore `); GitHub still highlights it as `ts`. An import that matches only a wildcard key such as `./dist/*` fails. An import into a package with no `exports` field has no exports-map restriction (the file must still exist, which the check does not test), so it is reported as informational. The check does not read `import.meta.resolve(...)` or computed specifiers, and treats a local function named `require` as the loader. It needs no build and runs in `preflight:ci` and in CI's lint job; on a pull request that changes only Markdown at the repository root or under `docs/` (other than `GEMINI.md`), the job still starts but skips this and its other gated steps.

`@usejunior/docx-core/testing` holds the test support that other packages share: fixture builders and the LibreOffice and Word oracles. It is built but left out of the tarball, so for an outside caller the import fails. The same check therefore lets only code that is not shipped import it. Under a package's `src/`, that means a file which the package's build (`tsconfig.build.json`) does not compile, whatever its folder is called. A `fixtures/` folder that is built is shipped, and so is a file in an excluded folder that a built file imports. Elsewhere it means a package's `scripts/`, `test*/` and `benchmarks/` directories, its tool config files, and top-level `scripts/`. Everything else may not import it, nor hold its full name in one string literal: production source, files under `site/`, `skills/`, `examples/` and `docs/`, and Markdown code fences. To share another helper, export it from `packages/docx-core/src/testing/entry.ts` and add its module to `files` in `packages/docx-core/tsconfig.build.json`. `@usejunior/docx-compare/testing` works the same way; it holds the comparison functions that other packages' tests use and the package root does not export. Entries of this kind are listed in `scripts/lib/unpublished-entries.mjs`.

The same check reads each manifest. No package may have a wildcard key in `exports`, every published package (`PUBLISH_DIRS` in `scripts/check-release-isolation.mjs`) must have an `exports` map, and every other package must be marked `"private": true`.

## Public API Reports

Each published package has an `API_REPORT.md`: every entry of its `exports` and every export of each entry, with signatures. One script, `scripts/generate-api-report.mjs`, writes them all from the TypeScript sources. `npm run lint` in each package fails when its report is stale, so adding or removing an export, or turning a value export into a type-only one, always shows in the diff. The `./testing` entries of `docx-core` and `docx-compare` are named in the reports but not itemised, because they are not published. After an intended change, build, then run `npm run generate:api-report -w @usejunior/<name>` and commit the report. A package that re-exports another one (`safe-docx` re-exports `docx-mcp`, and part of `docx-compare` as `./compare`) needs its report regenerated too.

`npm run check:packed-consumers -w @usejunior/docx-compare` packs every published package, installs the tarballs into fresh projects and imports every entry of every package, with its types. It also checks that no tarball holds a `*.test.*` or `*.spec.*` file or a file under a `testing/`, `integration/`, `fixtures/`, `benchmark/`, `benchmarks/` or `__tests__/` directory, that none holds a `.tsbuildinfo` file, a `.map` file or a file that ends with a `sourceMappingURL` comment, and that `@usejunior/docx-core/testing` and `@usejunior/docx-compare/testing` cannot be imported. A project that installs only `safe-docx`, with `docx-mcp` left out, compares two documents through `@usejunior/safe-docx/compare`, and another runs the editing example in the `safe-docx` README, which imports `@usejunior/safe-docx/edit`. It needs a build and the network, and runs in CI's lint job.

## Before You Start

Read the instructions closest to the code you will change:

- [`spec-compliance/AGENTS.md`](spec-compliance/AGENTS.md) for OOXML citations and conformance metadata;
- [`packages/docx-core/src/testing/ooxml-fixtures.ts`](packages/docx-core/src/testing/ooxml-fixtures.ts) before adding field XML or minimal DOCX fixtures;
- [`docs/architecture.md`](docs/architecture.md) for package boundaries.

Check active work before editing:

```bash
git status --short --branch
```

## Issues

[`docs/scope.md`](docs/scope.md) decides what we work on. Anything outside it is closed with `out-of-scope`.

- **Title the symptom, not the fix.** "docx-compare: accept-all leaves a deleted table row in place", not "fix(docx-compare): handle row deletions". Commit-style titles belong on pull requests.
- **Reproduce with synthetic OOXML or a public fixture.** Never attach a client or confidential document. Issues found during real document work get `source:matter` and a synthetic reproduction.
- **Labels** are defined in [`.github/labels.json`](.github/labels.json) and synced with `node scripts/sync-labels.mjs --apply`. Every open issue has:
  - one `area:` label for the quality property at stake (`opens-clean`, `redline-correct`, `preservation`, `legal-structure`, `agent-contract`, `performance`, `infra`);
  - one or more `component:` labels for the owning package;
  - one `priority:` label. `high` means silently wrong or corrupt output that could reach a client; `medium` means it fails loudly or blocks a common workflow; `low` is everything else;
  - one `kind:` label: `defect`, `capability`, `investigation` (time-boxed, ends in issues or a close) or `epic` (a task list of child issues only).
- **`loop-ready`** marks an issue one focused session can fix: it has a minimal reproduction, a named cause or search area, and acceptance criteria that can become tests. Split anything larger into child issues under an epic.
- **Rewriting an issue** keeps the original report at the bottom in a collapsed `<details>` block, so nothing reported is lost.

## Branches

Issue work uses:

```text
{issue}-{short-description}-{YYYYMMDD}
```

Example:

```text
42-add-redline-support-20260221
```

Small changes use:

```text
tweak-{description}
```

## Commits

Use Conventional Commits:

```text
type(scope): imperative description

Explain why the change is needed, the relevant trade-offs, and why this
implementation was chosen.

Fixes: #42
```

Valid types are `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `ci`, `perf`, `style`, `revert`, and `build`.

Use the owning package or area as the scope:

```text
fix(docx-core): preserve field wrappers during replacement
feat(docx-mcp): expose structured revision extraction
docs(architecture): clarify provider boundaries
```

Subjects begin with lowercase text unless the first word is an acronym. Commit bodies explain why, not only what. Reference the issue with `Fixes: #N` or `Ref: #N`.

## Add Or Change OOXML Behavior

1. Identify the owning package and relevant public behavior.
2. Check `packages/docx-core/src/testing/` for an existing fixture or builder.
3. Add the implementation with an ECMA-376 citation where the repository makes a conformance claim.
4. Add tests using shared OOXML or synthetic-DOCX fixtures.
5. Cite the applicable ECMA-376 section in the tests.
6. Run the package tests and conformance checks.

Implementation citations use:

```ts
/**
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 * @see #42
 */
```

Tests use:

```ts
// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
```

Use `ooxml-fixtures.ts` for reusable field XML and `buildDocxFromBodyXml`. Use `buildSyntheticDocx` for paragraph-array packages with comment, footnote, or bookmark scaffolding. Inline XML is reserved for scenario-specific malformed or regression inputs.

## Add Or Change An MCP Tool

1. Update `packages/docx-mcp/src/tool_catalog.ts`.
2. Implement dispatch and provider behavior at the appropriate layer.
3. Document changes to tool behavior and add tests.
4. Regenerate the tool reference.
5. Check that tool documentation has no drift.

```bash
npm run docs:generate:tools -w @usejunior/docx-mcp
npm run check:tool-docs
```

## Development Setup

```bash
npm ci
npm run build
npm run test:run
```

For a fast check of archive safety, paragraph formatting and comparison
replay, run `npm run test:quick`. Use `npm run test:run` for routine local testing.
`npm run test:full` adds production coverage, emitted schema validation, the
pinned real-document corpus, and optional checks for installed readers. The
[reader oracle workflow](.github/workflows/docx-compare-oracles.yml) requires
LibreOffice for its comparison checks.

Run one package while iterating:

```bash
npm run build -w @usejunior/docx-core
npm run test:run -w @usejunior/docx-core
```

## Pre-Submit

All repository checks must pass before pushing:

```bash
npm run build && \
npm run lint:workspaces && \
npm run test:full && \
npm run check:conformance-evidence && \
npm run check:conformance-citations && \
npm run check:conformance-doc && \
npm run check:cycles && \
npm run check:dependency-direction
```

Also run checks specific to the changed surface, including generated tool docs, site links, package manifests, or release-verification evidence where applicable. The required CI jobs `workspace-lint` and `spec-coverage` in `.github/workflows/ci.yml` are the authoritative list; they run a few further checks (for example `check:control-bytes` and `check:ecma-376-coverage`) that rarely fail locally.

## Pull Requests

- Use a Conventional Commit title.
- Explain the problem, decision, and evidence.
- Keep one concern per PR when practical.
- Include screenshots or GIFs for visual changes.
- Do not force-push after review starts.
- Use incremental commits during review; maintainers can squash or rebase after review.

The central LLM quality gate reviews OOXML invariants, tracked-change behavior, side-part updates, and paired artifacts. If it reports a warning, either address it or explain why it does not apply. The checklist lives in `.github/llm-based-quality-gate/checklist.md` and is read from the PR base branch.

## Documentation Changes

Keep each document at one abstraction level:

- `README.md` is the project front door;
- `docs/tutorial.md` is the canonical user journey;
- `docs/architecture.md` explains system structure;
- `docs/trust-and-conformance.md` explains assurance boundaries;
- package READMEs explain package ownership and entry points;
- generated references remain generated.

Verify commands, package names, tool names, and paths against the repository before committing.

## License

Contributions are licensed under [Apache License 2.0](LICENSE), including the inbound-license terms in section 5.

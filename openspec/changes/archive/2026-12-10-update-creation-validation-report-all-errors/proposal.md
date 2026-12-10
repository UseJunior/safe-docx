# Change: Report every creation validation error in one run

## Why
`validate --create` and `create`'s pre-render checks stopped at the first
error and exited 1. A source with three problems reported one, so its author,
often an AI, fixed one, reran, fixed the next and reran again (issue #1746).
Steven decided on 2026-12-07 that validation should report every error it can
find in one run.

## What Changes
- The creation checks collect errors instead of stopping at the first. Each
  top-level block, list item, table cell, quoted or footnote paragraph, inline
  text run or tag, frontmatter line, running-text rule, footnote pairing, id
  and cross-reference is checked on its own; a check of a whole paragraph (an
  empty block, an unclosed bracket) runs only when its parts passed. Within one, the first problem still ends its checks, so a later step
  that depends on an earlier one never reports a consequence of it, and one
  problem gives one error. The document-wide heading-numbering and run-in
  outline rules each stop at their first error, since what follows depends on
  the numbering before it.
- `validate --create` and `create` print one `ERROR <code>: <message> (line N)`
  line per error, in source order (frontmatter errors, which name no line,
  first, sorted by the line they sit on; document-wide errors without a line
  last), and exit 1. `create` runs the checks before it makes the output
  directory or takes its lock, so a failing source writes nothing and an
  output-path problem cannot hide its errors.
- The page-break and section placement rules of the lowering are read off the
  tree before rendering, so they are reported with the grammar's errors.
- Where an error leaves nothing reliable to check, the later checks do not run
  and a `NOTE CREATION_CHECKS_NOT_RUN: <message>` line after the errors says
  which: a Markdoc parse error stops the grammar checks; a failed
  `heading-numbers`, `fill-ins` or `notes` line stops the checks that depend on
  its value; notes to draft that fail stop at their first error, and the rest
  of the source is checked with them set aside; the bare-reference scan
  (`--warn-on-bare-xref`, `--fail-on-bare-xref`) reads the rendered numbers, so
  it runs only on a source without errors.
- Library: the creation checks throw `CreationValidationError`, a
  `DocxMarkdocError` whose `code`, `message` and `details` are the first error
  found, as before, with `issues` (every error, in source order) and `notRun`.
  `parseCreationFrontmatter` throws every bad line the same way.
- No check is added or changed, and no message changes. A source without
  errors, and the bare-reference flags on one, behave as before. There is no
  JSON output on failure, so none changes. Brownfield `validate` is a separate
  code path and is unchanged.

## Impact
- Affected specs: docx-markdoc
- Affected code: `packages/docx-markdoc/src/create/validate.ts`,
  `create/lower.ts`, `create/notes.ts`, `create/cli-create.ts`,
  `create/creation-errors.ts` (new), `errors.ts`, `cli-options.ts`,
  `cli-help.ts`, README, CHANGELOG

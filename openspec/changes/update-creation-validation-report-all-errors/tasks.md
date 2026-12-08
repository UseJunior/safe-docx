## 1. Implementation
- [x] 1.1 Collect creation errors per independent check (block, list item, table cell, paragraph, frontmatter line, footnote pairing, id, cross-reference), stopping within one check at its first error
- [x] 1.2 Skip later checks that depend on a failed one (parse errors, failed `heading-numbers`/`fill-ins`/`notes` lines, notes to draft, the bare-reference scan) and say so in a `NOTE CREATION_CHECKS_NOT_RUN` line
- [x] 1.3 Read the page-break and section placement rules off the tree before rendering, so they are collected with the grammar's errors
- [x] 1.4 Throw `CreationValidationError` (first error as code, message and details; `issues` in source order; `notRun`); the CLI prints each issue, then each note
- [x] 1.5 `create` runs the checks before it touches the output directory, so a failing source writes nothing
- [x] 1.6 Help, README and CHANGELOG
- [x] 1.7 Tests in their own file: the issue repro, the library error, frontmatter with body and structure errors, a parse error, dependent checks, unreadable frontmatter values, failing notes, the bare-reference flags
- [x] 1.8 Review round 1: independent inline nodes, fnref pairing skips refused references, running-text rules gated per key, textless anchors in the notes fallback, checks before mkdir
- [x] 1.9 Review round 2: bracket count after a failed run, refused fnref's body, lone page break, create --warn-on-bare-xref note, cleanup tests reach removal

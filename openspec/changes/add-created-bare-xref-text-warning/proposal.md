# Change: Warn on section references typed as plain text in creation sources, on request

## Why
`{% xref %}` writes a REF field whose cached number follows renumbering, but a
long draft still collects references typed as plain text ("as set out in
Section 1.01"). When an Article or Section is inserted above, those go stale,
and nothing flags them (issue #1711).

Typed references are also how most agreements are written, and safe-docx
does not push authors to turn them into fields. Run by default, the scan was
noise on real agreements: 48 warnings on the NVCA stock purchase agreement,
303 (about 90 KB) on the ILPA model LPA, with false positives on regulation
citations. So it is opt-in, behind `--warn-on-bare-xref` (issue #1741).

## What Changes
- By default `validate --create` and `create` do not scan: no warning, no
  `warnings` key, and output and exit codes as without the scan. `--warn-on-bare-xref`
  on either command runs the scan and prints the warnings, exit code 0;
  `--fail-on-bare-xref` implies the scan and fails. `--warn-on-bare-xref` without
  `--create` is a usage error for `validate`. The library takes `warnOnBareXref` in
  `createDocumentFromMarkdoc` and `lintCreationSource`, and
  `lowerCreationMarkdoc` takes `{ scanBareReferences }`. `XREF_UNKNOWN_ID`
  is unchanged.
- With the scan on, the creation lowering finds each `Section`/`Article` reference typed as plain
  text and reports it as an `XREF_BARE_TEXT` warning, naming the `{% #id %}`
  target whose number it currently matches, with the markup that would
  replace it. The target's number comes from the same computation that writes
  each REF field's cached result (legal heading numbers, list numbers, run-in
  numbers), so the match follows what the document renders.
- Always reported: `Section` with a dotted number and optional clause letters
  (`Section 1.01`, `Section 2.04(b)(ii)`, `Section 14.8.1`) and `Article` with an upper-case
  Roman numeral (`Article IV`), the issue's baseline, whether or not a target
  matches. Reported only when a target renders it: `Section` with an undotted
  number (`Section 2(b)` for a list item) and `Article` with a decimal
  (`Article 2` for a run-in article). The word may be capitalised, lower case
  or all capitals.
- Scanned: headings, paragraphs, list items, quotes, table cells and
  footnotes, reading through bold, italic, `{% u %}`, `{% smallcaps %}` and
  note-to-draft anchors. Not scanned: `{% xref %}`, `{% literal %}` (one
  way to silence the warning for a reference to another document),
  `{% fill %}`, `{% tc %}`,
  `{% esign-anchor %}`, `{% rationale %}` notes, attributes and frontmatter.
  Plural and range forms ("Sections 1.01 and 1.02", "Section 1.01–1.02") and
  numbers running on into a letter, digit, "(", hyphen or en dash
  (`Section 409A`, Treasury Regulations `Section 1.704-1(b)(2)`) are not
  matched.
- Where the grammar refuses an xref (a heading listed by `{% toc /%}`, the
  heading or list item a `show="text"` xref shows), the warning names the
  target and says why, with no markup to paste. A note-to-draft anchor may
  hold an xref (#1776), so a reference wholly inside one gets markup like
  any other; one crossing an anchor's edge gets none.
- With `--warn-on-bare-xref`, `validate --create` prints one
  `warning XREF_BARE_TEXT: … (line N)` line per reference on stderr and adds a `warnings` array to its JSON when there is
  one; `create --warn-on-bare-xref` prints the same lines on stderr. Warnings never change the
  outputs: nothing is rewritten, and the DOCX, text mirror and certificate are
  those of the same build without the check. Exit code stays 0.
- `--fail-on-bare-xref` on either command makes each reference an `ERROR
  XREF_BARE_TEXT` line and exits 1; `create` then fails before the output
  directory is made, so nothing is written, and checks again on the source
  the build reads.
- No auto-conversion and no new authoring syntax.

## Impact
- Affected specs: docx-markdoc (ADDED "Plain-text section references in
  creation sources")
- Affected code: `packages/docx-markdoc/src/create/bare-references.ts` (new),
  `src/create/lower.ts`, `src/create/cli-create.ts`, `src/cli-run.ts`,
  `src/cli-help.ts`, README

# Change: Notes to draft in created documents, as comments or footnotes

## Why

The `{% rationale for= visibility= %}` vocabulary works only in the compile
(edit) flow, where a rationale can become a native Word comment (#860, #886).
A greenfield draft has no edit names to attach a note to, and `create`
rejects `{% rationale %}` (`UNSUPPORTED_CREATION_TAG`) and any inline anchor
(`UNSUPPORTED_CREATION_SYNTAX`). Drafts need notes to draft anchored on a span
of text, delivered from the same source either as comments (for a reviewer
working in Word) or as footnotes (for a printed or PDF draft), and internal
notes must never reach a document that leaves the firm unless the author asks
for them with the same alarming opt-in compile uses (#1708).

## What Changes

- Add an inline `{% ntd id="…" %}…{% /ntd %}` anchor and top-level
  `{% rationale for="<id>" visibility="internal|external-facing" %}` blocks to
  the creation grammar. A rationale's `for` and `visibility` are validated
  against compile's own rationale schema (`RATIONALE_ATTRIBUTES`, exported from
  `markdoc.ts`): both required, `visibility` exact-case.
- Add a notes mode, set by the `notes:` frontmatter key and by
  `create --notes <mode>` (API: `createDocumentFromMarkdoc(source, { notes: { mode } })`).
  **Precedence:** the command line (or API option) wins over the frontmatter,
  as compile's API and CLI options win over its Markdoc profile. **Default:**
  `comments`, matching compile's default of including external-facing
  rationale comments. No mode, and no frontmatter key, renders an internal
  note:
  - `comments`: each external-facing note becomes a native Word comment whose
    range is exactly the anchor text (one comment per note; several notes on
    one anchor give overlapping comments over the same text). Internal notes
    are added only with `--dangerously-include-internal-comments`, which only
    comments mode takes, and then every output's name gains
    ` - INTERNAL COMMENTS INCLUDED`, as compile names its internal redline.
    The comment author is the frontmatter `author` (else `safe-docx`) and its
    date the frontmatter `date` (else the creation epoch), so builds stay
    byte-deterministic.
  - `footnotes`: internal notes are dropped; each external-facing note
    becomes a footnote whose reference sits right after the anchor text,
    opened by a lead-in. The style profile sets the lead-in text
    (`noteLeadIn`, default `Note to Draft:`, empty for none) and its style
    (`noteLeadInStyle`: `bold` (default), `italic`, `bold-italic`, `plain`).
    This reuses the `{% footnote %}`/`{% fnref /%}` path: the notes are
    rewritten into footnote blocks before validation, so footnote validation,
    the footnote read-back and round-trip checks and the PDF word check all
    apply to them.
  - `none`: every note is dropped; the anchor text stays as plain text.
- **Metadata attributes:** any rationale attribute other than `for` and
  `visibility` (for example `precedent="…"`) is kept as metadata: it stays in
  the source, its name is recorded in the certificate, and it is never
  rendered. An extra attribute that folds (case, `-`, `_`) to `for` or
  `visibility`, or is within a small edit distance of `visibility`, fails as a
  misspelling, so typo protection for the required attributes stays. `ntd`
  admits only `id`.
- **Errors (all fail closed before any output):** a rationale whose `for`
  names no anchor (`ORPHAN_RATIONALE`), a duplicate anchor id
  (`DUPLICATE_NTD_ID`), an anchor that no rationale attaches to
  (`NTD_WITHOUT_RATIONALE`: an error, not a warning, because an unattached
  anchor is almost always a mistyped id and create has no warning channel), a
  malformed rationale (`INVALID_RATIONALE`: missing or miscased attribute,
  misspelt attribute, non-text content, not at the top level), a malformed or
  misplaced anchor (`INVALID_NTD`: nested anchors, an anchor inside a
  footnote, fill-in, literal text, TC entry or signer, content other than text,
  bold, italic, underline and small caps), and the opt-in outside comments
  mode (`INVALID_NOTES_MODE`).
- **Verification:** the certificate gains a `notes` check, read from a fresh
  parse of the source and never from the lowering. It confirms each rendered
  note is placed (comment range text, body and reference; or footnote text
  with lead-in, right after its anchor) and nothing else is, and a leak check:
  the text of every note that is not rendered must appear in no part of the
  package (body, footnotes, comments, headers, footers, docProps, every other
  part; markup-stripped text and raw XML). Both carry negative controls that
  must be detected; the leak control plants a dropped note in
  `word/document.xml` split over two runs. A dropped note whose text the
  document is meant to show anyway cannot be told apart and fails the check.
- **docx-core:** generation gains a `commentRange` inline (`CommentRangeSpec`)
  for span-level drafting notes: start and end edges in one body paragraph,
  one comment per note, ids from the shared annotation sequence, nothing
  written when drafting notes are disabled.
- **`pull`:** a source holding `{% ntd %}` or `{% rationale %}` is refused
  with `PULL_NOTES_UNSUPPORTED` before anything is read or written, so the
  note source is never lost or rewritten. Carrying Word edits to comments or
  note footnotes back into rationale blocks is not part of this change.

## Impact

- Affected specs: `docx-markdoc` (ADDED requirements).
- Affected code: `packages/docx-core/src/generation/{types,validate-spec}.ts`,
  `src/generation/emit/{run,emit-context}.ts`;
  `packages/docx-markdoc/src/markdoc.ts`, `src/create/{notes,validate,lower,
  theme,oracle,readback,create,profile,cli-create,cli-pull,pull}.ts`,
  `src/cli-run.ts`, `src/cli-help.ts`, README and changelog.
- Compatibility: additive. Sources without notes build the same bytes; the
  certificate's `profile` lists the two new profile keys at their defaults.
- Limitations: notes anchor in body text only (not footnotes, headers or
  footers); comment bodies are plain text (a rationale's paragraphs are
  joined with a space and its bold and italic dropped), while footnote bodies
  keep bold and italic; `pull` refuses notes sources.

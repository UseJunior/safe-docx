# Change: Creation validation follow-ups to #1746

## Why
PR #1764 (#1746) made `validate --create` and `create` report every
independent error in one run. Its review left five follow-ups: notes to draft
still stopped at their first error (#1829); frontmatter value errors printed
no line (#1830); `create` ran the creation checks two or three times on one
source (#1831); a footnotes-only source reported two errors for one problem
(#1832); and the docs did not say that a heading id collision does not hold
back a literal-number mismatch (#1833).

## What Changes
- Notes to draft check each anchor, rationale and pairing on their own and
  report every error; a pairing that would only repeat an error already
  reported is not checked. The `NOTE CREATION_CHECKS_NOT_RUN` line about notes
  stopping at their first error is no longer printed.
- A frontmatter value error, and `modified` earlier than `date`, end
  ` (line N)` with the line of the key and carry that line.
- The lowering remembers the inputs of the last passes whose checks passed and
  skips the grammar checks on a repeat; output is unchanged.
- A source of footnote bodies alone reports one `EMPTY_CREATION_DOCUMENT`.
- README and the literal-number note say a heading id collision does not
  hold back a literal-number mismatch.

## Impact
- Affected specs: docx-markdoc
- Affected code: `packages/docx-markdoc/src/create/{notes,lower,validate}.ts`

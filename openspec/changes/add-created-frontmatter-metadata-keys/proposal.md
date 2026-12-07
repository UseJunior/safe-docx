# Change: Unrendered `x-` metadata keys in creation frontmatter

## Why
`docx-markdoc create` rejects every frontmatter key outside its fixed list
with `UNSUPPORTED_CREATION_FRONTMATTER`. Authoring sources often carry
bookkeeping metadata (a revision number, a one-line description) that must not
affect the document, so the author had to strip it before every build, which
breaks a single-source workflow (issue #1707). The closed list exists for typo
protection: a misspelled `titel:` would otherwise be dropped silently and the
document would ship with the wrong title.

## What Changes
- A frontmatter key that starts `x-` (either case) followed by an ASCII
  letter or digit, then ASCII letters, digits, `-` or `_`, is metadata: any
  one-line value is accepted, and the line is never rendered, never validated
  as a key and never carried into the parsed frontmatter (the source-wide
  control-character check still applies to it, as to every line), so the DOCX is byte-identical to the build
  without it. `validate --create` admits it the same way, because both run the
  one frontmatter parser; `pull` already keeps every frontmatter line that is
  not a running-text key.
- Every other unknown key still fails with `UNSUPPORTED_CREATION_FRONTMATTER`.
  The message now names the key the line most likely means (case, `-` and `_`
  set aside, one or two edits by key length, a swap of neighbouring letters
  counting as one: `titel` → `title`), and, when there is no such key, says
  how to keep the line as metadata, giving the line rewritten with the
  `x-` spelling (`x-version: 3`) only when that spelling is itself valid. A near miss is not
  offered the `x-` spelling, since its value would then be dropped silently.
- No nested `meta:` map: the frontmatter is a flat, indentation-blind list of
  `key: value` lines (an indented `title:` sets the title today), so a nested
  map would need YAML indentation semantics this parser deliberately does not
  have, and the `x-` prefix already covers the need with one rule.
- No `description` key: mapping it to `dc:description` is a new document
  property with its own read-back check and pull behaviour, a separate change.
  `description:` keeps failing, and the message suggests `x-description`.
- `create --help` and the README document the namespace.

## Impact
- Affected specs: docx-markdoc (ADDED "Unrendered metadata keys in creation
  frontmatter")
- Affected code: `packages/docx-markdoc/src/create/validate.ts`,
  `src/cli-help.ts`, README

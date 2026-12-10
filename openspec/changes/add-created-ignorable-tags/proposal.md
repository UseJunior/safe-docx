# Change: ignorable x- tags in creation sources

## Why
Tools that produce or check a creation source want to leave notes in it
that the output never shows, such as the precedent page a paragraph came from.
Every tag the creation grammar does not know fails the build, so these markers
have to be stripped by a script before `create`. Frontmatter already has an
unrendered namespace, `x-` keys (#1707); body tags had nothing like it
(issue #1800).

## What Changes
- A tag whose name follows the `x-` frontmatter key rule (`x-` or `X-`, an
  ASCII letter or digit, then letters, digits, `-` or `_`) is ignorable, at
  block level and inline, wherever text may stand: paragraphs, headings, list
  items, table cells, footnotes, note-to-draft anchors and rationales.
- `{% x-… /%}` renders nothing and its attributes are not checked;
  `{% x-… %}…{% /x-… %}` renders its content as if the markers were absent.
- The tags are removed from the source text in one step
  (`removeIgnorableTags`) before anything else reads it, with a fixed
  whitespace rule; a line left holding nothing between two lines of text is
  joined to them, with an empty line added after their block, so the line
  count never changes. The build is byte-identical to the build of the
  source with the tags removed by that rule, which is used only when the
  source still reads the same without them.
- An unclosed or mismatched pair is a Markdoc parse error; a misspelled
  grammar tag (`xreff`) still fails; a tag the removal could not place is
  reported as `IGNORABLE_TAG_UNREAD`.
- `pull` writes the pulled source without the tags and prints one
  `NOTE IGNORABLE_TAGS_NOT_CARRIED` line.

## Impact
- Affected specs: docx-markdoc
- Affected code: `packages/docx-markdoc/src/create/{ignorable-tags,lower,create,pull,cli-pull,validate}.ts`, `cli-help.ts`, README, CHANGELOG

# Change: tab stops on created paragraph layout

## Why
Front matter lists exhibits and schedules as "Exhibit A [tab] Form of Note",
with the titles lined up in a second column. Contents lines end in dot
leaders and a right-aligned page number, and signature lines end in an
underscore leader. Creation Markdoc could write none of these:
`{% table %}` always draws borders, and a paragraph could not take a tab
stop (issue #1710).

A first draft added a dedicated `{% front-list %}` tag. That made the
grammar take a view on how a document lays out its front matter, and every
other tabbed layout (contents lines, signature lines, aligned figures) would
have needed a tag of its own. This change adds the general primitive
instead: tab stops on `{% paragraph-layout %}`, the closed layout vocabulary
that already holds alignment, indents and keep flags. Each of those layouts
is then a recipe built from primitives.

## What Changes
- `{% paragraph-layout tabs="…" %}`: comma-separated tab stops. Each stop is
  a position in inches from the left margin (`0.25` to `7.5` in steps of
  `0.25`), an alignment (`left`, `center`, `right`, `decimal`) and an
  optional leader (`none`, `dot`, `hyphen`, `underscore`), such as
  `tabs="0.5 left, 6.5 right dot"`. The stops are written as `w:tabs`. They
  combine with `indent-left`, `indent-hanging` and the other attributes.
- Inside a paragraph-layout paragraph a typed TAB lowers to a `w:tab` run.
  Outside the tag a TAB stays text, as before. A TAB that Markdown would
  strip, at the start or end of a source line, fails with
  `INVALID_PARAGRAPH_LAYOUT` and its line instead of vanishing.
- A malformed `tabs` value fails with `INVALID_PARAGRAPH_LAYOUT`. The error
  names the stop at fault and repeats the attribute's hint, with the inch
  value of a position written in twips and the word for an OOXML value
  (`end` is `right`). `tab` and `tabStops` are named in the error as meaning
  `tabs`, not accepted.
- A style profile's named paragraph style takes `tabs` in the same syntax.
  The stops go in the style's `w:pPr`, and a paragraph's own `tabs` are
  added to them, following OOXML's merge of paragraph and style stops.
- Verification. The layout token that the lowering, the read-back and the
  source oracle share carries `tab.<align>=<twips>[/<leader>]`. For a
  paragraph that sets any layout, it also carries `tabRuns=<count>`, the
  number of `w:tab` runs, because a TAB inside `w:t` reads back as the same
  text. The named-style check compares a style's stops with the profile.
  The PDF word check splits a run of a leader's character out of the words
  around a TAB, but only for a leader the source uses.
- `pull`: a TAB typed in a paragraph-layout paragraph is written as a TAB.
  An added body paragraph with its own tab stops is written as
  `{% paragraph-layout tabs="…" %}`. A tab elsewhere, a stop off the
  vocabulary, or a changed stop is reported, not written.
- docx-core's `TabStopSpec` gains the `decimal` alignment and the `hyphen`
  leader (ST_TabJc, ST_TabTlc).
- README recipes, built from primitives only: an exhibit index with a
  hanging indent, a contents line with dot leaders and a right-aligned page
  number, and a signature line.

## Impact
- Affected specs: docx-markdoc (ADDED "Tab stops on created paragraph layout")
- Affected code: `packages/docx-markdoc/src/create/{layout-vocabulary,validate,theme,profile,lower,readback,oracle,pull,create,cli-create}.ts`,
  `src/cli-help.ts`, README; `packages/docx-core/src/generation/{types,validate-spec}.ts`

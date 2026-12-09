# Change: Article label and heading text on separate lines in created documents

## Why
The traditional Article heading is "ARTICLE VII" on one line and the title,
in capitals, on the next, both centred. Under `heading-numbers: legal`,
`docx-markdoc create` writes the label, a space, then the heading text on
one line, and the style profile's `headingFormats` sets alignment, capitals
and bold but not what follows the label. A Markdown heading cannot hold a
line break, and a Word numbering suffix can only be a tab, a space or
nothing, so the source has no way to ask for the traditional layout
(issue #1783).

## What Changes
- `headingFormats` admits, for each level, `labelBreak`: `"none"` (the
  default: the label followed by a space, or a run-in level's tab) or
  `"line"`. Any other value, an explicit `null` included, fails with
  `INVALID_CREATION_PROFILE`, as does a level that sets both `runIn: true`
  and `labelBreak: "line"` (a run-in heading follows its label on the same
  line).
- Under `labelBreak: "line"` and `heading-numbers: legal`, the level's legal
  heading level gets `w:suff w:val="nothing"` and each heading paragraph of
  the level starts with a line break (`w:br`), so the label stands on a line
  of its own and the heading text starts on the next line of the same
  paragraph. The paragraph keeps one style, one live number, one bookmark and
  one TC entry. The TC entry, and so the table of contents (page numbers
  included), still reads label, space, heading as written, with no break; a
  number cross-reference reads as before. Without heading numbers the key has
  no effect.
- A `{% xref show="text" /%}` naming a heading of such a level fails with
  `XREF_TEXT_TARGET_UNSUPPORTED` before any output, since its bookmark holds
  the break and a text reference shows one line of text.
- Verification: the `headingFormats` check expects the level's `w:suff` to
  be `nothing` and every heading paragraph in its style to start with a line
  break (and none of a level without the key). The read-back and round trip
  read the break as a line break; the PDF word check is unchanged (the label's
  and the heading's words as before).
- `pull` reads a line break directly after a label without a suffix as part
  of the label, so an edit to the heading text pulls as usual; a break
  removed in Word is reported as `PULL_PARAGRAPH_FORMATTING`.
- The `headingFormats` keys stay strings ("1", "2"), with per-key settings
  validated by name, so string keys such as "title" or "unnumbered" can later
  sit beside them.

## Impact
- Affected specs: docx-markdoc
- Affected code: `packages/docx-markdoc/src/create/{profile,list-numbering,theme,lower,validate,create,pull-docx,pull}.ts`, `cli-help.ts`, README, CHANGELOG

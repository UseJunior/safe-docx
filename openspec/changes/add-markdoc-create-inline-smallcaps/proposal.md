# Change: Small caps inline text in created documents

## Why

Agreements commonly set article titles in small capitals ("ARTICLE I⇥Certain
Definitions", with "Certain Definitions" in small caps). `docx-markdoc create`
cannot set small caps: its closed grammar rejects
`{% smallcaps %}Certain Definitions{% /smallcaps %}` with
`UNSUPPORTED_CREATION_SYNTAX`, so a recreation falls back to plain capitals
and no longer looks like the original (#1606). docx-core runs already support
`smallCaps` and emit `w:smallCaps` in schema order.

## What Changes

- Add an inline `{% smallcaps %}…{% /smallcaps %}` tag. Its content's runs
  carry `w:smallCaps` and nothing outside the tag does.
- The markdocx engine renders `{% smallcaps %}` itself, as it does `{% u %}`,
  so every theme and consumer gets it without a plugin. `InlineStyle` gains
  `smallCaps`, and the default preset and the creation theme copy it onto the
  runs they emit. The creation theme only merges neighbouring runs that agree
  on small caps.
- The creation grammar admits `{% smallcaps %}` with no attributes. It nests
  with `**bold**`, `*italic*`, `{% u %}`, `{% fill %}`, `{% literal %}` and
  other `{% smallcaps %}` tags, and may appear in headings, body, lists,
  quotes, table cells, legends, signer names and `{% tc %}` entries. Like
  bold, italic and `{% u %}`, it cannot wrap a `{% xref show="text" /%}`.
- An empty `{% smallcaps %}` fails with `INVALID_SMALL_CAPS`. Formatting
  tags inside a `{% tc %}` entry, which the inline walk does not visit, now
  get the same attribute and empty-tag checks (this also closes the same gap
  for `{% u %}`).
- Footnote text cannot carry small caps yet. Creation verifies a footnote by
  importing it back as an annotation, and annotation runs carry bold,
  italic, underline, colour, highlight and size only. So `{% smallcaps %}`
  in a footnote fails with `INVALID_FOOTNOTE`, and a `{% xref show="text" /%}`
  in a footnote whose target holds small caps (the result copies the
  target's formatting) fails with `XREF_TEXT_TARGET_UNSUPPORTED`, both before
  any output is written. Supporting small caps in annotations is a separate
  change across docx-core's formatting tags and the annotation model.
- The round-trip oracle already treats only a positive set of tags as
  blocks, so a paragraph whose only content is
  `{% smallcaps %}Certain Definitions{% /smallcaps %}` is a body paragraph
  with that text.
- `pull` maps `{% smallcaps %}` as a formatting container, so edits inside
  small-caps text are made in place, and writes a paragraph added in Word
  with small-caps runs back with `{% smallcaps %}`, nested with `{% u %}`,
  bold and italic.
- Not included: an all-caps (`w:caps`) tag, and small caps in footnotes.

## Impact

- Affected specs: `docx-markdoc` (ADDED requirement).
- Affected code: `packages/docx-markdoc/src/markdocx/engine.ts`,
  `src/markdocx/default-theme.ts`, `src/create/validate.ts`,
  `src/create/theme.ts`, `src/create/pull-source.ts`, `src/create/pull.ts`
  and `src/cli-help.ts`.
- Compatibility: additive. Sources without `{% smallcaps %}` build the same
  bytes.
- Verification: the certificate still compares text only. Small caps, like
  bold, italic and underline, is not part of the read-back or round-trip
  projection; `pull`'s completeness check compares run formatting and so
  covers it.

# Change: Small caps in footnote and comment bodies

## Why

`{% smallcaps %}` (#1606) sets creation text in small capitals, but not in
footnote text. `create` verifies each footnote by importing it back as an
annotation, and annotation runs carried bold, italic, underline, colour,
highlight and size only: import refused `w:smallCaps` with
`ANNOTATION_IMPORT_UNSUPPORTED`. So creation refused the tag in a footnote
(`INVALID_FOOTNOTE`) and a footnote `{% xref show="text" /%}` whose target
holds small caps (`XREF_TEXT_TARGET_UNSUPPORTED`), both before writing
output (#1622).

## What Changes

- Annotation import admits `w:smallCaps` in a body run and reads the run's
  effective small caps from the run itself (style chain included), the way it
  already reads the run style and size. The canonical annotation run keeps
  `smallCaps: true` when it is on and `smallCaps: false` when the run turns
  it off directly, which can override a character style that turns it on.
  `{% annotation-run %}` takes `smallcaps=true|false`.
- Generated comment and footnote runs accept `smallCaps` and write
  `w:smallCaps`, or `w:smallCaps w:val="0"` for `false`.
- No `<smallcaps>` text tag is added to `tagged_text`. The tag parser cannot
  tell a generated tag from the same characters typed in a comment or a body
  paragraph, so carrying small caps that way would turn literal text into
  formatting and shift comment-marker offsets. `read_file`, the TOON
  tokenizer and the HTML/Markdown serializers are unchanged.
- Creation lifts both refusals: a footnote may hold `{% smallcaps %}`, and a
  footnote text reference may point at a small-caps target.

## Impact

- Affected specs: `docx-markdoc` (ADDED requirement). The active
  `add-markdoc-create-inline-smallcaps` change's malformed-input scenario no
  longer lists the two footnote refusals.
- Affected code: `packages/docx-core/src/primitives/footnotes.ts`,
  `comments.ts`;
  `packages/docx-markdoc/src/import.ts`, `markdoc.ts`, `types.ts`,
  `create/validate.ts` and the README.
- Compatibility: additive. Documents without small caps in a comment or
  footnote produce the same Markdoc and bytes; `tagged_text` is unchanged for
  every document.
- Tracking issue: #1622.

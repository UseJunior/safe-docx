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

- docx-core's formatting tag emitter gains an opt-in `<smallcaps>` tag for
  runs whose effective `w:smallCaps` is on. Comment and footnote
  `tagged_text` opts in; the body document view does not, so `read_file`
  body output is unchanged. The TOON tokenizer and the tag stripper know the
  tag, the HTML serializer maps it to a `font-variant:small-caps` span and
  the Markdown serializer drops it, keeping the text.
- Generated comment and footnote runs accept `smallCaps` and write
  `w:smallCaps`.
- Annotation import admits `w:smallCaps` in a body run, the canonical
  annotation run keeps `smallCaps`, `{% annotation-run %}` takes
  `smallcaps=true`, and comment and footnote projection write it back.
- Creation lifts both refusals: a footnote may hold `{% smallcaps %}`, and a
  footnote text reference may point at a small-caps target.

## Impact

- Affected specs: `docx-markdoc` (ADDED requirement). The active
  `add-markdoc-create-inline-smallcaps` change's malformed-input scenario no
  longer lists the two footnote refusals.
- Affected code: `packages/docx-core/src/primitives/formatting_tags.ts`,
  `semantic_tags.ts`, `document_view-comments.ts`, `serialize_html.ts`,
  `serialize_markdown.ts`, `footnotes.ts`, `comments.ts`;
  `packages/docx-markdoc/src/import.ts`, `markdoc.ts`, `types.ts`,
  `create/validate.ts` and the README.
- Compatibility: additive. Documents without small caps in a comment or
  footnote produce the same `tagged_text`, Markdoc and bytes.
- Tracking issue: #1622.

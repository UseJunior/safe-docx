# Change: A cross-reference character style in created documents

## Why
Many house styles underline every cross-reference ("Section 1.01(a)"), in the
body and in footnotes. `{% xref %}` writes the REF field and its cached text,
but authors cannot style that text consistently: wrapping it in `{% u %}` is
direct formatting on each reference, and a reader cannot restyle them all at
once in Word (issue #1713).

## What Changes
- The creation style profile admits `crossReference`: a character style with
  an optional `styleName` (default "Cross Reference"; style ID the name
  without spaces, under the name rules of `paragraphStyles` and distinct from
  them) and `underline` (`"single"`, the default, or `"none"`, which writes
  the style with no run properties). It is written to styles.xml only when the
  profile defines it, so documents built without it are unchanged.
- Every number `{% xref %}` (full, paragraph and relative numbers alike), in
  the body and in footnotes, takes the style through `w:rStyle` on every run
  of its REF field (begin, instruction, separator, result, end), and on the
  "Section " a `format="section"` reference writes before it. The instruction
  is unchanged (no `\* MERGEFORMAT`). A text reference (`show="text"`) never
  takes it: Word rewrites a text reference's result with the target's runs
  when it updates fields.
- `{% xref %}` admits `style="none"`, which keeps the style off one number
  reference; a text reference takes no `style`.
- A new `crossReferenceStyles` certificate check reads the style of each REF
  field's runs and of the "Section " before it back from the body and notes,
  counts every character carrying the style, and compares them with the
  source and profile, with negative controls; the named-style check reads the
  character style's run properties property by property.
- docx-core: a text run and a number cross-reference admit
  `characterStyleId`, a declared character style written as `w:rStyle`; the
  LibreOffice oracle helper gains a field-update job on whole packages.

## Impact
- Affected specs: docx-markdoc
- Affected code: `packages/docx-markdoc/src/create/{profile,validate,theme,oracle,readback,create}.ts`, `cli-help.ts`, README; `packages/docx-core/src/generation/{types,validate-spec}.ts`, `emit/{run,properties}.ts`, `integration/libreoffice-oracle.ts`

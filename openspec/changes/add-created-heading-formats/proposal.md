# Change: Heading formats and their numbering labels in created documents

## Why
Under `heading-numbers: legal`, a `##` heading is numbered "ARTICLE I" and a
`###` heading "Section 1.01" by their paragraph styles, and the label takes
the style's formatting. Many house styles want something else: a plain
"Section 1.01" label followed by an underlined heading ("Tax Matters."), or a
centered Article whose heading is in capitals. The style profile could not
say so; `headingFormats` was refused as an unknown key (issue #1758).

## What Changes
- The creation style profile admits `headingFormats`, keyed by heading level
  (`"1"` for `##`, `"2"` for `###`). A level admits `bold`, `italic` and
  `caps` (true or false), `underline` (`"none"`, `"text"`, `"label"` or
  `"both"`) and `align` (`left`, `center`, `right` or `justify`, as
  `{% paragraph-layout %}` takes them). Any other key or value, an explicit
  `null` included, fails with `INVALID_CREATION_PROFILE`.
- The flags, a text underline and the alignment are written to the heading
  style (Heading1, Heading2). A label underlined unlike its text is written
  as the numbering level's own run properties (`w:lvl/w:rPr`): `w:u
  w:val="none"` to keep the label plain under an underlined heading, or a
  single underline for a label underlined alone. Without `headingFormats`
  (or with only empty levels) styles.xml and numbering.xml are unchanged.
- The read-back resolves each heading style's effective text formatting and
  its linked numbering label's effective formatting independently, as Word
  does, and a new `headingFormats` certificate check compares them with the
  profile, with a negative control. It is present when the profile sets
  `headingFormats` or a label reads back unlike its text.
- Capitals stay display formatting: the text mirror and round trip keep the
  heading as written, and the PDF word check expects a capitalised heading's
  words upper-cased, as a rendered PDF shows them.
- `pull` labels a paragraph numbered by its paragraph style (a legal
  heading), so a change to a heading's label, its formatting included, is
  reported as `PULL_NUMBERING_CHANGED`; a change to a heading style is
  reported as `PULL_STYLE_CHANGED` as before. Its label model keeps a
  zero-padded level padded under legal numbering ("Section 1.01").

## Impact
- Affected specs: docx-markdoc
- Affected code: `packages/docx-markdoc/src/create/{profile,list-numbering,theme,readback,create,oracle,pull-docx}.ts`, `cli-help.ts`, README, CHANGELOG

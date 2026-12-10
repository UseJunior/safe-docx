# Change: Named paragraph styles in created documents

## Why
`{% paragraph-layout indent-left=0.5 indent-hanging=0.5 %}` gives a definition
the right look, but as direct formatting on every paragraph. A recipient
lawyer who adds a definition in Word has no "Definition" style to apply, and a
later house-style change has to touch every paragraph (issue #1712).

## What Changes
- The creation style profile admits `paragraphStyles`: named paragraph styles
  in the paragraph-layout vocabulary (`align`, `indentLeftIn`,
  `indentFirstIn`, `indentHangingIn` from the same closed lists and under the
  same indent rules, plus `spacingBeforePt`, `spacingAfterPt`, `keepWithNext`,
  `keepLines`), each based on Body Text (the default) or Normal. Every named
  style is written to styles.xml, used or not; its style ID is its name
  without spaces. Names that are create's own styles, Normal, the footnote
  styles or Word's `heading N`/`toc N`, or that differ from another only in
  case or spaces, fail with `INVALID_CREATION_PROFILE`.
- `{% paragraph-layout %}` admits `style="<name>"`: its paragraphs take that
  style through `w:pStyle` in place of Body Text, with no direct `w:ind`
  unless the tag gives one; the tag's other attributes stay direct, as
  overrides. The indent rules apply to the paragraph's indents as a whole.
  A name the profile does not define fails with `UNKNOWN_PARAGRAPH_STYLE`
  before any output, in `create` and in `validate --create`.
- The read-back, the lowering and the source oracle carry `pStyle=<id>` in the
  layout token of a paragraph in a profile style. A new `styles` check reads
  every style create does not declare for itself back from styles.xml and
  compares it with the profile, with a negative control.
- `pull` writes an added paragraph in a profile style as
  `{% paragraph-layout style="..." %}` with its direct layout as overrides; a
  wording edit inside a styled paragraph keeps its tag.
- The emission path (`profileStyles`, `checkProfileStyleName`) is shaped so a
  character style from the profile can be added beside the paragraph styles.

## Impact
- Affected specs: docx-markdoc
- Affected code: `packages/docx-markdoc/src/create/{profile,layout-vocabulary,validate,theme,lower,readback,oracle,create,pull}.ts`, `cli-help.ts`, README

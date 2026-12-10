# Change: Indents up to the text width in created documents

## Why
`indent-left`, `indent-first` and `indent-hanging` stopped at 2 inches, in
`{% paragraph-layout %}` and in the style profile's `paragraphStyles` and
`headingFormats` (which take `indentLeftIn` and `indentFirstIn` only). The traditional signature page puts the party label at the
margin and the party's lines in a column at 3.5 inches. A 3.5-inch left
indent with a 3.5-inch hanging indent lets a long party name wrap inside that
column; under the 2-inch cap every later line needed a leading TAB, and a
long name wrapped back to the margin unless it was broken by hand
(issue #1785).

## What Changes
- One list of indent values, `0.25` to `6.5` inches in steps of `0.25`,
  defined once in the layout vocabulary and read by the tag's checks, the
  profile's `paragraphStyles` and `headingFormats` checks, `pull` and
  `create --help`. `6.5` is the text width of Letter with the default
  1-inch margins.
- A new rule, shared by the tag and the profile: every line must start
  before the right margin of the document's page. A created document is
  always Letter with the profile's uniform `marginsIn`, so the text width
  is known when the source is validated (8.5 in less twice `marginsIn`)
  and is passed to the validator. An indent that starts a line at or past
  the right margin fails with `INVALID_PARAGRAPH_LAYOUT` (tag) or
  `INVALID_CREATION_PROFILE` (profile) before any output, naming where the
  line would start and the text width. The fixed list keeps the vocabulary
  closed; the text-width rule stops a zero- or negative-width paragraph on a
  page with wider margins, and with the default margins it rejects `6.5`
  itself, which would leave no room for text.
- The rule is geometric. A column narrower than a word (a quarter inch at
  `indent-left="6.25"`) makes the renderer split the word, and the PDF word
  check refuses the build, as it does for any text the PDF loses; there is
  no universal minimum column, since the limit depends on the words.
- The hanging indent is still no larger than the left indent, and
  `indent-first` still cannot be combined with `indent-hanging`.
- Indent errors name the list in words (`0.25 to 6.5 in steps of 0.25`)
  rather than 26 values one by one; error codes are unchanged.
- README, `create --help` and CHANGELOG state the list and the rule, and the
  README adds a signature-column recipe.

## Impact
- Affected specs: docx-markdoc (ADDED "Indents up to the text width in
  created documents"; MODIFIED "Paragraph layout in created documents" and
  "First-line indent on created paragraph layout"). The pending
  `add-created-paragraph-layout-aliases` delta, which also modifies
  "Paragraph layout in created documents", is updated to the same list so
  the two agree whichever is archived first.
- Affected code: `packages/docx-markdoc/src/create/{layout-vocabulary,validate,profile,lower}.ts`,
  `src/cli-help.ts`, README, CHANGELOG

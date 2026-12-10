# Change: Run-in headings and heading indents in created documents

## Why
Many form agreements set a Section heading run in: a first-line indent, the
live "Section 6.03", a tab, the underlined heading, a period, and the body
text continuing in the same paragraph. `docx-markdoc create` could not build
that under `heading-numbers: legal`: `{% run-in-paragraph %}` numbers its own
outline and refuses `heading-numbers` (`RUN_IN_WITH_HEADING_NUMBERS`), and
the style profile's `headingFormats` had no indent key, so even a stand-alone
Section heading could not take a first-line indent (issue #1782).

## What Changes
- `headingFormats` admits, for each level, `indentLeftIn` and
  `indentFirstIn` (the closed lists of inches `{% paragraph-layout %}` uses
  for `indent-left` and `indent-first`) and `runIn` (true or false). Any
  other value fails with `INVALID_CREATION_PROFILE`, as before.
- An indent is written to the heading style's `w:ind` (`w:left` and
  `w:firstLine`, the side left out being 0) and the same values to the legal
  heading level's own `w:ind`, so the label starts at the indent whichever
  of the two a reader lets win.
- A level with `runIn: true` runs each of its headings in to the paragraph
  after it: one paragraph in the heading style holds the heading text, a
  period unless it ends in punctuation, a space and the paragraph's text, in
  that order. The live number, the heading's bookmark and its TC entry stay
  on it, so every number cross-reference keeps working. The body text
  switches off the heading style's bold, italic, capitals and underline it
  does not set itself; the label is followed by a tab (`w:suff`); the level
  takes the body's alignment unless it sets `align`; the paragraph is not
  kept with the next one. The source stays a heading and a paragraph.
- A heading of a run-in level that cannot run in stands alone, as before,
  and the build reports `RUN_IN_HEADING_STANDS_ALONE` on stderr (and in
  `validate --create`'s `warnings`): when the next block, a footnote body
  skipped, is not a plain paragraph, when a text cross-reference names the
  heading (it would show the body text too), or when its paragraph holds a
  text cross-reference under a bold, italic, capitalised or underlined level
  (the reference's text, which Word rewrites, would take the heading's
  formatting). No shape is refused.
- Verification expects the joined paragraph from the source and profile
  (read-back, round trip, paragraph layout, PDF words, required PDF text); a
  capitalised run-in heading is expected in capitals up to its period and
  its body text as written. The `headingFormats` check also compares each
  heading style's `w:ind` and its label level's `w:ind` and `w:suff`.
- `{% run-in-paragraph %}` keeps refusing `heading-numbers`; its error now
  names the `runIn` route.

## Impact
- Affected specs: docx-markdoc
- Affected code: `packages/docx-markdoc/src/create/{profile,list-numbering,theme,lower,oracle,readback,create,cli-create,bare-references,validate,run-in-headings}.ts`, `cli-help.ts`, README, CHANGELOG

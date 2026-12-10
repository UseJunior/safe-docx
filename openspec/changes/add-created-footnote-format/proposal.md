# Change: Footnote text formatting in the creation style profile

## Why
`docx-markdoc create` sets every footnote in docx-core's built-in "footnote
text" style, Word's own: 10 pt, single-spaced, no space after, with a space
between the note's number and its text. Reference forms set notes at the body
size or one point under, leave a blank line between notes, and put a tab after
the number. The style profile has no key for any of the three, and
`{% paragraph-layout %}` is not allowed inside a footnote, so a source cannot
ask for them (issue #1784).

## What Changes
- The creation style profile admits `footnoteFormat`, an object of
  `sizePt` (points, 1 to 72 in half-point steps), `spacingAfterPt` (points,
  0 to 72, as for a named paragraph style) and `numberSeparator` (`"space"`,
  `"tab"` or `"none"`). An omitted key keeps the house value (10 pt, no
  space after, a space). Any other key or value, an explicit `null`
  included, fails with `INVALID_CREATION_PROFILE`, in `create` and in
  `validate --create` alike.
- It covers every footnote of the document: the source's `{% footnote %}`
  notes and, under `--notes footnotes`, the notes to draft (which keep their
  `noteLeadIn` and `noteLeadInStyle`). The key name is not `footnotes`, so it
  does not read as the notes mode.
- `sizePt` and `spacingAfterPt` belong to a text-format vocabulary
  (`resolveTextFormat`) that later keys formatting a kind of text (such as a
  format for unnumbered headings) share, with the same names and limits.
- With `sizePt` or `spacingAfterPt`, a document with footnotes declares its
  own `FootnoteText` paragraph style ("footnote text", based on Normal,
  single-spaced, with the profile's size and space after), which docx-core
  takes in place of its built-in one. With neither, styles.xml is unchanged.
- `numberSeparator` goes to docx-core's new `FootnoteSpec.numberSeparator`:
  the run after the `w:footnoteRef` mark holds one `w:tab`, or there is none.
  `"space"` is the default and leaves the spec, and so the bytes, unchanged.
- Verification: a new `footnoteFormat` check reads the `FootnoteText` style
  as Word resolves it (size, space after and line spacing through its
  `basedOn` chain and the document defaults), each note paragraph's style,
  and the run after each note's number, against the profile. It is present
  when the profile sets `footnoteFormat` or the notes do not read as the
  house ones. The read-back, text mirror and footnote check read the tab as
  a tab before the note text; import (and so the round trip) reads only that
  tab run as the separator, never as note text; the PDF word check is
  unchanged.
- `pull` compares the notes of the edited DOCX with the rebuild's, so an
  unchanged build pulls with no change and a separator or footnote size
  changed in Word is reported, not carried.

## Impact
- Affected specs: docx-markdoc, docx-generation
- Affected code: `packages/docx-core/src/generation/{types,validate-spec,index}.ts`, `emit/footnotes-part.ts`, `primitives/footnote-shapes.ts`; `packages/docx-markdoc/src/create/{profile,theme,lower,readback,create}.ts`, `src/import.ts`, `cli-help.ts`, README, CHANGELOG

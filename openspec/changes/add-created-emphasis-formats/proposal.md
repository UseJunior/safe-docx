# Change: emphasis formats and {% b %}/{% i %} tags in created documents

## Why
`**text**` always renders bold and `*text*` always renders italic (#1801).
A house style may set strong emphasis another way, for example underlined
and not bold, and changing that today means retagging every occurrence with
`{% u %}`. Once `**` can mean something other than bold, an author who
wants plain bold (a heading-like lead-in, a defined term in a form that
keeps bold) needs a way to say so that no profile setting remaps.

## What Changes
- New inline tags `{% b %}…{% /b %}` and `{% i %}…{% /i %}`, parallel to
  `{% u %}`: no attributes, need text, nest freely with `**`, `*`, `{% u %}`,
  `{% smallcaps %}`, fill-ins and literal text, may sit in footnotes, `{% tc %}`
  entries and note-to-draft anchors. They always render bold or italic.
- New style-profile key `emphasisFormats` with `strong` and `emphasis`, each an
  object of `bold` (boolean), `italic` (boolean) and `underline` (`"single"` or
  `"none"`). Each sets only the keys it names over the formatting the text
  already has (defaults: strong is `{"bold": true}`, emphasis is
  `{"italic": true}`); an inner node wins on a shared key, so `***text***`
  (emphasis wrapping strong) takes emphasis's keys, then strong's.
- `emphasisFormats.strongEmphasis`, with the same keys, formats `***text***`
  where strong and emphasis cover the same text (an emphasis whose only child
  is a strong, or the reverse): its keys replace the combined result. Unset,
  or under partial nesting, the combined result stands. `pull` keeps an edit
  inside `***` in `***` and does not write new bold italic text as `***`
  where it is set.
- The formats apply wherever `**`/`*` render: body, headings, list items,
  quotes, table cells (header rows included), footnotes and notes to draft
  rendered as footnotes (notes rendered as comments stay plain text). A key
  set to false or `"none"` is written as an explicit off, so it also turns off
  what a heading style sets. The notes lead-in (`noteLeadInStyle`) is written with `{% b %}`/`{% i %}`, so
  it keeps its own look.
- Direct run formatting (`w:b`, `w:i`, `w:u`), not character styles.
- A new `emphasisFormats` certificate check over the body and the footnotes,
  reading each character as Word shows it through the styles, with counts of
  the paragraphs it could not map or verify and a negative control.
- `pull` keeps the source's markup for unchanged text, writes new bold or
  italic text as `**`/`*` when the profile leaves that markup at its default
  and as `{% b %}`/`{% i %}` when it remaps it, and new underlined text as
  `{% u %}`.
- A profile without `emphasisFormats`, or with formats equal to the defaults,
  builds the same DOCX as before.

## Impact
- Affected specs: docx-markdoc
- Affected code: `packages/docx-markdoc/src/markdocx/engine.ts`, `src/create/{profile,lower,validate,notes,pull,pull-source,pull-docx,theme,emphasis-formats,create}.ts`, `cli-help.ts`, README, CHANGELOG

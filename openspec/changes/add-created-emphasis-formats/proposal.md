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
- The formats apply wherever `**`/`*` render: body, headings, list items,
  quotes, table cells (header rows included), footnotes and notes to draft.
  The notes lead-in (`noteLeadInStyle`) is written with `{% b %}`/`{% i %}`, so
  it keeps its own look.
- Direct run formatting (`w:b`, `w:i`, `w:u`), not character styles.
- `pull` keeps the source's markup for unchanged text, writes new bold or
  italic text as `**`/`*` when the profile leaves that markup at its default
  and as `{% b %}`/`{% i %}` when it remaps it, and new underlined text as
  `{% u %}`.
- A profile without `emphasisFormats`, or with formats equal to the defaults,
  builds the same DOCX as before.

## Impact
- Affected specs: docx-markdoc
- Affected code: `packages/docx-markdoc/src/markdocx/engine.ts`, `src/create/{profile,lower,validate,notes,pull,pull-source,theme}.ts`, `cli-help.ts`, README, CHANGELOG

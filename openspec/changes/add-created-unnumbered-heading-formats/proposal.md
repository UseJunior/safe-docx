# Change: Unnumbered `#` headings formatted apart from the document title

## Why
Under `heading-numbers: legal`, an extra `#` heading is the documented way to
keep RECITALS, AGREEMENT or an exhibit caption out of the Article and Section
numbering (#1789). Every `#` takes the Title style, centred, bold and
`titleSizePt`, the same as the document title. Many forms set these captions
differently from the title (RECITALS centred, underlined and not bold at the
body size), and the style profile has no way to say so. The workaround, a
body paragraph such as `{% center %}{% u %}RECITALS{% /u %}{% /center %}`,
loses the heading's keep-with-next, its id and its place in the contents
(issue #1796).

## What Changes
- `headingFormats` admits two `#` heading keys beside the numbered levels
  `"1"` and `"2"`: `"title"`, the first `#` of the source (the document
  title), and `"unnumbered"`, every later `#`. Each takes the profile's
  text-format keys (`sizePt`, `spacingAfterPt`, through the shared
  `resolveTextFormat`), `bold`, `italic` and `caps` (true or false),
  `underline` (`"single"` or `"none"`; a `#` has no numbering label) and
  `align`.
- The roles of the keys are split: `HEADING_FORMAT_LEVELS` stays `"1"`,
  `"2"`, the levels emission and the certificate map to Heading1, Heading2
  and the legal numbering; `"title"` and `"unnumbered"` are style-only keys.
  The keys that place a numbering label or run a heading in
  (`indentLeftIn`, `indentFirstIn`, `runIn`, `labelBreak`), the label
  underlines `"text"`, `"label"` and `"both"`, any other key or value and an
  explicit `null` fail with `INVALID_CREATION_PROFILE`.
- `title.sizePt` is the title's size, which `titleSizePt` also sets: both set
  to different sizes fail with `INVALID_CREATION_PROFILE`; the same size is
  accepted, and the resolved profile carries it in both.
- With `"unnumbered"`, every `#` after the first takes a new paragraph style,
  Unnumbered Heading (`UnnumberedHeading`), based on Title and followed by
  Body Text, holding each key the profile sets (a false flag written as
  `w:val="0"`) and taking the rest, keep-with-next included, from Title. The
  headings stay never numbered, kept with the next paragraph, take ids and go
  into the contents through `{% tc %}`. The rule is positional (the first
  `#` is the title wherever it sits) and holds with or without
  `heading-numbers`. Without `"unnumbered"` every `#` stays in Title, as
  before.
- **BREAKING** (narrow): "Unnumbered Heading" becomes a reserved style name,
  so a profile whose named paragraph style or cross-reference style takes it
  (or the ID `UnnumberedHeading`) now fails with `INVALID_CREATION_PROFILE`.
  Reserving it always keeps the style ID with one meaning: house layout
  tokens, the named-styles check and `pull` all treat `UnnumberedHeading` as
  create's own.
- Verification: the `headingFormats` check resolves Title and Unnumbered
  Heading through their `w:basedOn` chain and the document defaults (run
  flags, alignment, size, space after), checks that Unnumbered Heading is
  declared only with `"unnumbered"`, and, paragraph by paragraph, that the
  first `#` heading is in Title, each later one in Unnumbered Heading, and
  no other paragraph in either, with a negative control per style. The source oracle marks a `#` in capitals, so the PDF word check
  expects its words in capitals.
- `pull` reads a paragraph in Unnumbered Heading as a `#` heading; a style
  swapped by hand, direct formatting and a changed style are reported.
- Any other profile without the two keys, or with them empty, builds the
  same bytes and the same certificate as before.

## Impact
- Affected specs: docx-markdoc
- Affected code: `packages/docx-markdoc/src/create/{profile,theme,readback,create,oracle,pull}.ts`, `cli-help.ts`, README, CHANGELOG

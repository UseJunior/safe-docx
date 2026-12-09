# Change: Bare cross-reference numbers in created documents

## Why
With `heading-numbers: legal`, a number `{% xref %}` to a Section shows its
whole label, "Section 1.01". Grouped references then repeat the word:
"Sections Section 1.01 and Section 1.02". `number="paragraph"` shows the same
label for a heading, and typing the numbers as text loses the live field
(issue #1759).

## What Changes
- `{% xref %}` admits `number="bare"`: an Article's or Section's number
  without the word of its label, so `Sections {% xref to="s-org" number="bare" /%} and
  {% xref to="s-auth" number="bare" /%}` reads "Sections 1.01 and 1.02". A
  Section reads `1.01`, an Article `II`.
- Each is a live REF field ` REF <name> \w \t \h `: § 17.16.5.51 has `\t`
  make `\w` suppress "non-delimiter and non-numerical text", so Word updates
  it to the bare number. It takes the profile's cross-reference character
  style like any number reference.
- Validation: a bare xref to a target without a label word (a list item, a
  run-in paragraph) fails with `XREF_BARE_WITHOUT_LABEL_WORD`; `number="bare"`
  takes no `format` (`INVALID_CROSS_REFERENCE`). A clause under a Section
  is admitted ("1.02(b)(iii)"): Word 16.115 gives the bare number for
  Articles, Sections, clauses and sub-clauses both as cached and after a
  field update that renumbers them
  (`scripts/oracle/word/evidence/issue-1759-word-16.115.json`). A clause
  directly under an Article, which that check did not cover, fails with
  `XREF_BARE_CLAUSE_UNSUPPORTED`.
- Verification: the oracle projects the bare number from the source alone;
  the cross-reference check expects the `\w \t` instruction and the bare
  cached result. LibreOffice ignores `\t` and recalculates REF fields on
  open, so `create` renders the PDF from a copy of the DOCX in which each
  REF field carrying `\t` is replaced by its cached result runs; no other
  field changes, and the delivered DOCX keeps every field live. The PDF's
  required text and word check expect the bare number, and the verification
  record (`pdf.renderCopy`) and summary say how many fields were replaced,
  so the PDF is not read as LibreOffice's own rendering of them. `pull` keeps `number="bare"` when it rewrites the words around a
  reference. Brownfield import keeps such a field as its text and reports it
  (`unknown-switch`), as for any switch it cannot carry.
- docx-core: `CROSS_REFERENCE_NUMBERS` gains `'bare'` (`\w \t`), and
  `resolveReferenceNumber` a `'bare'` form: each level text's literal words
  and spaces are dropped and its periods and parentheses kept. Literal text
  that mixes words with delimiters ("Sec. %1") or holds any other character,
  and a number in a word or ordinal format, is refused (`unmeasuredBare`).

- `label` (#1780): `{% xref number="bare" label="Sections" /%}` writes its
  literal text and one space just before the field, in the field's character
  style, so "Sections 1.01" is styled as one reference where a house style
  underlines the keyword with the first number. Before, authors wrapped the
  keyword in `{% u %}`, which imitates the style and does not follow the
  profile. Only a bare number takes a label: a full or paragraph number
  already shows its word, a relative one changes with where it sits, a text
  reference never takes the style, and with `style="none"` the label would be
  plain text. Those, and a label value that is not one line of showable text
  without edge whitespace or tag delimiters, fail with
  `INVALID_CROSS_REFERENCE`, except that a raw control character a Word
  document cannot hold fails earlier for the whole source
  (`INVALID_CHARACTER`) and a raw tab or line break inside the quotes fails
  to parse (`INVALID_CREATION_MARKDOC`). The oracle,
  read-back, notes and style checks read the label as text before the field;
  `pull` keeps it.

## Impact
- Affected specs: docx-markdoc, docx-generation
- Affected code: `packages/docx-markdoc/src/create/{validate,theme,lower,oracle,create,cli-create,render-copy,notes,readback,pull,pull-source,profile}.ts`,
  `packages/docx-markdoc/src/cli-help.ts`, README; `packages/docx-core/src/generation/{types,emit/run,emit/emit-context}.ts`,
  `packages/docx-core/src/primitives/numbering.ts`

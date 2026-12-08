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
  takes no `format` (`INVALID_CROSS_REFERENCE`); a bare xref to a clause
  fails with `XREF_BARE_CLAUSE_UNSUPPORTED`. The issue asks for a clause's
  bare number ("1.02(b)(iii)") to be checked in Word after a field update
  before it is offered, and that check has not run: Word was unavailable
  when this change was built. docx-core already computes it
  (`2.02(b)(iii)`), so offering it later is a validation change.
- Verification: the oracle projects the bare number from the source alone;
  the cross-reference check expects the `\w \t` instruction and the bare
  cached result. LibreOffice ignores `\t` and shows the full number, so the
  LibreOffice projection and the PDF's required text expect "Section 1.01"
  there. `pull` keeps `number="bare"` when it rewrites the words around a
  reference. Brownfield import keeps such a field as its text and reports it
  (`unknown-switch`), as for any switch it cannot carry.
- docx-core: `CROSS_REFERENCE_NUMBERS` gains `'bare'` (`\w \t`), and
  `resolveReferenceNumber` a `'bare'` form: each level text's literal words
  and spaces are dropped and its periods and parentheses kept. Literal text
  that mixes words with delimiters ("Sec. %1") or holds any other character,
  and a number in a word or ordinal format, is refused (`unmeasuredBare`).

## Impact
- Affected specs: docx-markdoc, docx-generation
- Affected code: `packages/docx-markdoc/src/create/{validate,theme,lower,oracle,create,cli-create}.ts`,
  `packages/docx-markdoc/src/cli-help.ts`, README; `packages/docx-core/src/generation/{types,emit/run,emit/emit-context}.ts`,
  `packages/docx-core/src/primitives/numbering.ts`

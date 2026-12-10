# Change: Literal Article and Section numbers in created headings

## Why
Under `heading-numbers: legal`, `docx-markdoc create` numbers each `##`
heading "ARTICLE I", "ARTICLE II", … and each `###` heading "Section 1.01",
…, and a heading that already starts with its number fails with
`DUPLICATE_HEADING_NUMBER`. A source without numbers in its headings is hard
for a lawyer to review (a reader counts headings to find Section 4.02), and
draft checks that look for "Section 4.02" in the source cannot find it.
Projects that keep the numbers today run a converter that strips them before
`create` and hand-write an id on every heading an xref names (issue #1798).

## What Changes
- Under `heading-numbers: legal`, a `##` heading may start with its own
  Article number (`## ARTICLE IV — Definitions`; the word in any case; an em
  dash, en dash, hyphen, colon or period, or only spaces, after it) and a
  `###` heading with its Section number (`### Section 4.02 Orders.`; spaces
  after it).
- The number must equal the computed one, else the new
  `HEADING_NUMBER_MISMATCH` (line, typed, computed). It is removed with its
  word and separator before validation, so the document equals the one from
  the source without numbers. A heading without an id gets `art-4` or
  `s-4-02`; an explicit id wins; an assigned id written explicitly elsewhere
  fails with `DUPLICATE_ID`, naming both lines.
- `DUPLICATE_HEADING_NUMBER` stays for a number-like start create cannot read
  (`### Section 2.04. Terms`, a number inside bold, a number with no text
  after it); its message names the form create reads.
- One source-normalization step (`resolveLiteralHeadingNumbers`) runs where
  the source is read: the lowering (and so validation, the table of contents,
  bookmarks and the bare cross-reference scan), the source oracle (read-back,
  round trip and PDF word check) and `pull`.
- Without the frontmatter key, a literal number stays heading text.

## Impact
- Affected specs: docx-markdoc
- Affected code: `packages/docx-markdoc/src/create/{heading-literals,list-numbering,lower,oracle,pull,validate}.ts`, `cli-help.ts`, README, CHANGELOG

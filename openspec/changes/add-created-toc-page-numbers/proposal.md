# Change: Page numbers in a created table of contents

## Why
`{% toc /%}` writes `TOC \f \l "1-3" \n`: a contents page without page
numbers, because `create` does not know where pages break. A contract's
contents page conventionally gives each entry a page number after a dot
leader. The only ways to get one were to ask the reader to update fields in
Word, or to type numbers by hand, which go stale (issue #1781).

## What Changes
- `{% toc page-numbers=true /%}` (opt-in; `false` or no attribute keeps
  today's table). Any other value fails with `INVALID_TOC`.
- docx-core: `TableOfContentsFieldSpec.pageNumbers` writes the TOC
  instruction without `\n`; an inline `pageReference` writes
  `PAGEREF <bookmark> \h` with the caller's cached result (empty allowed),
  only inside such a table; `ParagraphSpec.tableOfContentsBookmark` writes a
  hidden `_Toc` bookmark around the paragraph's content, outside its own
  bookmark.
- create: each paragraph holding a TC entry gets a `_Toc` bookmark; each
  contents entry reads its text, a tab and a PAGEREF to that bookmark; the
  `toc 1`–`toc 3` styles get a right tab with a dot leader at the text-area
  right edge (page width less both margins).
- The page numbers come from the LibreOffice render `create` makes for its
  PDF check. The first DOCX caches none; each render is read with the PDF
  word check, whose alignment places each heading on the page its first word
  is printed on; the next DOCX caches those numbers (in the numerals of each
  heading's section, restarts included). The build stops when a render
  prints every heading where its DOCX already says, and fails with
  `CREATION_PDF_TOC_PAGES_MISMATCH` (failure report written, nothing
  published) when that has not happened after three renders or a heading
  cannot be placed.
- Without a render (`--no-pdf`, or the PDF tools missing without
  `--require-pdf`) the DOCX is still built with empty page numbers, and the
  build warns `TOC_PAGE_NUMBERS_NOT_CACHED` on stderr. No field is marked
  dirty and `w:updateFields` is not set, so Word shows no prompt.
- Verification: the table-of-contents check expects the new instruction, the
  tab and a PAGEREF to the `_Toc` bookmark of the paragraph holding each TC
  entry, caching the measured number; the source oracle (round trip, PDF
  words) expects each entry's page number after a dot leader; the PDF
  certificate records `tableOfContentsPages` (each entry's PDF page, printed
  number and cached number, with a negative control).
- The certificate records the cached page numbers; `pull` rebuilds the base
  with them, and compares against the edited DOCX's own page numbers when its
  table lists as many entries, so a page number Word updated is not an edit.

## Impact
- Affected specs: docx-markdoc, docx-generation
- Affected code: `packages/docx-core/src/generation/{types,validate-spec}.ts`,
  `emit/{run,paragraph}.ts`; `packages/docx-markdoc/src/create/{lower,profile,oracle,readback,create,cli-create,cli-pull,pull,validate,toc-page-numbers}.ts`,
  `cli-help.ts`, README, CHANGELOG; ECMA-376 registry entries §17.16.5.45
  and §17.16.5.68

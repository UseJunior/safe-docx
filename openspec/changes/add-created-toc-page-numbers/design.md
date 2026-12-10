## Context
A page number in a table of contents depends on layout, which `create`
cannot compute. It already renders every build with LibreOffice for the PDF
word check, so the numbers are measured from that render.

## Decisions
- **Where an entry's page is.** The PAGEREF names a hidden `_Toc` bookmark
  enclosing the paragraph that holds the TC entry from its start, so the
  number is the page where the heading (or run-in heading, or the paragraph of
  a `{% tc %}`) starts. The PDF side uses the same definition: the page of the
  first aligned word of that paragraph in the PDF word check. The check's
  alignment is of the whole document in order, so the contents page, whose
  entries are body entries of their own, never stands in for a heading, and a
  run-in heading sharing a line with body text is placed by its own words.
  Word's own "Update entire table" takes each page from the TC field, which
  trails its paragraph; the two differ only for a paragraph that itself breaks
  across a page.
- **Rounds.** The first build caches empty numbers (the same DOCX the no-render
  fallback publishes). Each later build caches what the previous render
  printed. A number's width can rewrap a contents line and move pages, so the
  build iterates until a render confirms its own numbers, at most three
  renders, and fails rather than publish numbers the last render contradicts.
  The final render is the PDF that is published and word-checked.
- **Printed numbers.** Each PDF page takes the section of the source words
  printed on it (a page with none continues the page before); the first page
  and each section's first page start at its `page-number-start`, others count
  on; the section's footer numerals write it (roman front matter included).
- **No render.** Best effort over refusal: the DOCX is built with empty
  PAGEREF results and a `TOC_PAGE_NUMBERS_NOT_CACHED` warning. `w:dirty` and
  `w:updateFields` would make Word prompt on open, which docx-core never does.
- **Pagination is LibreOffice's.** Word may paginate differently; its field
  update then recomputes the numbers. This is documented.

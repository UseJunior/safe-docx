## ADDED Requirements

### Requirement: Page numbers in a created table of contents

The creation grammar SHALL admit `{% toc page-numbers=true /%}`;
`page-numbers=false` or no attribute SHALL build the table of contents as
without this requirement, and any other value SHALL fail with `INVALID_TOC`.

With `page-numbers=true`, `create` SHALL write the TOC field as
`TOC \f \l "1-3"`, SHALL give each paragraph holding a TC entry a hidden
`_Toc` bookmark enclosing its content, and SHALL write each contents entry as
its text, a tab and a `PAGEREF <bookmark> \h` field to the bookmark of the
paragraph holding its TC entry. The `toc 1` to `toc 3` styles SHALL carry a
right tab stop with a dot leader at the right edge of the text area (page
width less both margins).

When the PDF render runs, each PAGEREF field's cached result SHALL be the
number of the page on which the paragraph holding its TC entry starts in that
render, in the numerals of that page's section and counting from its
`page-number-start`. `create` SHALL measure it from the render: a first build
caching no numbers, then builds caching the numbers the previous render
printed, until a render prints every such paragraph on the page its build
caches. When that has not happened after three renders, or a paragraph cannot
be placed in the PDF, the build SHALL fail with
`CREATION_PDF_TOC_PAGES_MISMATCH`, write the failure report and publish
nothing. The published PDF SHALL be the last render, and the PDF word check
SHALL expect each contents entry's cached number after a dot leader. The PDF
verdict SHALL record each entry's PDF page, printed number and cached number,
with a negative control.

Without a render (`--no-pdf`, or LibreOffice or pdftotext missing without
`--require-pdf`), `create` SHALL still build the document with every PAGEREF
result empty, SHALL print a `TOC_PAGE_NUMBERS_NOT_CACHED` warning with the
tag's line, and SHALL NOT mark any field dirty or set `w:updateFields`. When a
later render does not run after an earlier one did, the build published
without `--require-pdf` SHALL be the first, with every PAGEREF result empty,
and the same warning.

The table-of-contents check SHALL expect the page-numbered instruction and,
for each entry, its text, a tab and the cached number, its PAGEREF naming the
`_Toc` bookmark of the paragraph holding its TC entry. The round trip SHALL
expect each entry's cached number from the source and the build's measured
numbers. The certificate SHALL record the cached numbers
(`tableOfContentsPages`, null when none were measured). `pull` SHALL rebuild
the base with them, and SHALL compare with the edited DOCX's own cached page
numbers when its table lists as many entries, so a changed page number is not
an edit and the pulled source keeps `{% toc page-numbers=true /%}`.

#### Scenario: [SDX-MDOC-TOCPAGE-01] a page-numbered toc writes dot-leader entries whose PAGEREF fields name each heading's bookmark
- **GIVEN** a source with `heading-numbers: legal`, `{% toc page-numbers=true /%}`, two Articles and a `{% tc %}` in body text, built with the page numbers 2, 3 and 3
- **WHEN** it is created
- **THEN** the TOC instruction SHALL be `TOC \f \l "1-3"`, each entry SHALL read "ARTICLE I Alpha", a tab and its number from a PAGEREF to the `_Toc` bookmark on the paragraph holding its TC entry, and each toc style SHALL have a right dot-leader tab at 9360 twips
- **AND** every check SHALL pass, while a stale cached number or a PAGEREF to another entry's bookmark SHALL fail the table-of-contents check

#### Scenario: [SDX-MDOC-TOCPAGE-02] without a PDF render the page numbers are left empty and the build warns
- **GIVEN** that source
- **WHEN** it is created with `--no-pdf`, or without PDF tools and without `--require-pdf`
- **THEN** the DOCX SHALL be written with empty PAGEREF results, no dirty field and no `w:updateFields`, and a `TOC_PAGE_NUMBERS_NOT_CACHED` warning naming line 7
- **AND** with `--require-pdf` and no PDF tools the build SHALL fail with `CREATION_PDF_FAILED`
- **AND** a build whose second render does not run SHALL publish the first build, with empty page numbers and the warning

#### Scenario: [SDX-MDOC-TOCPAGE-03] the cached page numbers come from the render and must match where each heading is printed
- **GIVEN** a render that prints each heading on a fixed page, and one where Beta's cached number moves Beta's page
- **WHEN** each is created with `--require-pdf`
- **THEN** the first SHALL take two renders and publish the second's numbers, its PDF verdict's `tableOfContentsPages` passing
- **AND** the second SHALL fail with `CREATION_PDF_TOC_PAGES_MISMATCH` after three renders, and a real LibreOffice build of a roman front-matter contents page and a body restarting at 1 SHALL print every heading on the page its entry caches

#### Scenario: [SDX-MDOC-TOCPAGE-04] pull keeps a page-numbered toc and reads a changed page number as no edit
- **GIVEN** a page-numbered build whose edited DOCX has updated page numbers and one edited body paragraph
- **WHEN** it is pulled
- **THEN** the only change SHALL be the body edit, applied, and the pulled source SHALL keep `{% toc page-numbers=true /%}`
- **AND** an edited DOCX that differs only in its page numbers SHALL pull as complete with no change

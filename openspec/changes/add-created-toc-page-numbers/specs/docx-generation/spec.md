## ADDED Requirements

### Requirement: Page-numbered tables of contents

`generateDocx` SHALL accept `TableOfContentsFieldSpec.pageNumbers: true` on
the paragraph that opens a table of contents and SHALL then write its
instruction as `TOC \f \l "<from>-<to>"`, without `\n` (ECMA-376 5th edition
Part 1 §17.16.5.68); any other `pageNumbers` value SHALL be refused.

`generateDocx` SHALL accept an inline
`{ kind: 'pageReference', bookmark, cachedResult }` and write it as a complex
field: fldChar begin, the instruction `PAGEREF <bookmark> \h` (§17.16.5.45),
fldChar separate, one run holding `cachedResult` (none when it is empty) and
fldChar end. A page reference SHALL sit only in a paragraph of a table of
contents opened with `pageNumbers`; it SHALL name a declared
table-of-contents bookmark, and its cached result SHALL hold letters and
digits only.

`generateDocx` SHALL accept `ParagraphSpec.tableOfContentsBookmark`, a name
`_Toc` followed by one to nine digits, and write a `w:bookmarkStart` before
the paragraph's own bookmark and its runs and the matching `w:bookmarkEnd`
after them, before its TC entries (§17.13.6.2). It SHALL sit only on body
paragraphs (table cells included) other than table-of-contents paragraphs, and
names SHALL be unique among every bookmark of the document regardless of case.
Any other shape SHALL be refused before compilation with a
`GenerationSpecError`.

#### Scenario: [SDX-GEN-140] a page-numbered table of contents writes page references to table-of-contents bookmarks
- **GIVEN** a spec with a two-entry table of contents opened with `pageNumbers`, each entry a text run, a tab and a page reference (one caching "2", one empty), and the two paragraphs carrying the `_Toc` bookmarks they name, one of them also bookmarked
- **WHEN** it is compiled
- **THEN** the TOC instruction SHALL be `TOC \f \l "1-3"` and each entry SHALL read text, tab, begin, `PAGEREF <name> \h`, separate, its cached result (none when empty), end
- **AND** each `_Toc` bookmark SHALL enclose the paragraph's own bookmark and runs and end before its TC entry, and the package SHALL pass the structural checks and compile byte-identically
- **AND** an undeclared bookmark, a page reference in a table without `pageNumbers`, outside a table of contents, in a table cell or a footer, a cached result with a space, a malformed, ten-digit or repeated bookmark name, and a bookmark on a table-of-contents paragraph or in a footer SHALL each be refused with a `GenerationSpecError`

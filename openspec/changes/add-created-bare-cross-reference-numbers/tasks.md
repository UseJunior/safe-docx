## 1. Implementation
- [x] 1.1 docx-core: `bare` number form (`\w \t`) with its cached result from `resolveReferenceNumber`, refusing unmeasured level texts
- [x] 1.2 Admit `number="bare"` on `{% xref %}` for Articles, Sections and clauses under a Section; refuse it for list items, run-in paragraphs and clauses directly under an Article, and with a format
- [x] 1.3 Lower it to the docx-core form; project the bare number in the oracle; expect the `\w \t` instruction in the cross-reference check; render the PDF from a copy whose bare REF fields hold their cached text, and record the count
- [x] 1.4 Confirm `pull` keeps `number="bare"` and brownfield import keeps the field as text
- [x] 1.5 `create --help` grammar, README, CHANGELOG, tests in their own files
- [x] 1.6 Word field-update evidence for Section, Article and clause targets, cached and after a Section is inserted; then admit clauses under a Section
- [x] 1.7 `label` on a bare xref (#1780): validation, styled label run, oracle, notes, read-back and style checks, pull source map, help, README, CHANGELOG, tests in their own file

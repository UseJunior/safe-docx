## 1. Implementation
- [x] 1.1 docx-core: `bare` number form (`\w \t`) with its cached result from `resolveReferenceNumber`, refusing unmeasured level texts
- [x] 1.2 Admit `number="bare"` on `{% xref %}` for Articles and Sections; refuse it for list items, run-in paragraphs and clauses, and with a format
- [x] 1.3 Lower it to the docx-core form; project the bare number in the oracle (Word) and the full number (LibreOffice); expect the `\w \t` instruction in the cross-reference check and LibreOffice's full number in the PDF's required text
- [x] 1.4 Confirm `pull` keeps `number="bare"` and brownfield import keeps the field as text
- [x] 1.5 `create --help` grammar, README, CHANGELOG, tests in their own files
- [ ] 1.6 Word field-update evidence for Section, Article and clause targets, cached and after a Section is inserted; then admit clause targets

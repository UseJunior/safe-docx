## 1. Implementation
- [x] 1.1 Parse `--pdf-words fail|warn` (once, not with `--no-pdf`)
- [x] 1.2 Under `warn`, publish a failed word check with warning `PDF_WORDS_MISMATCH`; keep the render, required-text and contents page checks refusing
- [x] 1.3 List every mismatch in the certificate (`pdfWordsVerified`, `warnings`, `pdf.wordCheck`), the first 20 in the stderr warning; the summary says the words are not verified
- [x] 1.4 `create --help`, README, CHANGELOG, tests in their own file (fake render both ways, a real LibreOffice render with a word taken out of its text layer)

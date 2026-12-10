## ADDED Requirements

### Requirement: PDF word mismatch reported as a warning on request

`create` SHALL take `--pdf-words <mode>`, also written `--pdf-words=<mode>`,
where the mode is `fail` or `warn`; any other value, a missing value, the
option given twice, or the option with `--no-pdf` SHALL fail as a usage
error before anything is written. Without the option, or with `fail`, a PDF
whose text layer does not match the source word for word SHALL fail with
`CREATION_PDF_WORDS_MISMATCH`, write the failure report and publish nothing,
as without this requirement.

With `warn`, a failed PDF word check SHALL NOT refuse the build. The PDF
render, its required-text check, the rounds that measure a page-numbered
table of contents and the contents page check SHALL run as without the
option, and their failures (`CREATION_PDF_FAILED`,
`CREATION_PDF_TOC_PAGES_MISMATCH`) SHALL still refuse the build. When the
word check has failed, a contents entry's heading SHALL count as placed only
when every one of its words aligned, those words are consecutive PDF words
on one page, and no run of the PDF words the comparison left unexplained spells all of
them in order (for a run-in heading, the words of the heading and its label,
not the body text after it in the same paragraph); any other entry SHALL fail the contents page check as
uncertain, naming why, and no page number SHALL be cached from it. A refused
build's failure report SHALL NOT carry the warning record. When every
other check passes, the DOCX, its text mirror, the certificate and the PDF
SHALL be published, the DOCX caching the contents page numbers the render
printed, and the build SHALL report the warning `PDF_WORDS_MISMATCH`: on
stderr, with the message the refusal would have had and the mismatches
listed (each missing and extra span with the words before it, each page with
the wrong footer or an unverified table header, each footnote mismatch by
note and page; the first 20, then how many more the certificate holds). The
summary SHALL say that the PDF words are not verified and SHALL NOT say
`pdf words ok`. The certificate SHALL carry `"pdfWordsVerified": false` and
the warning under `warnings` at its top level, and under `pdf.wordCheck` the
mode, `verified: false`, the refusal message, a note saying the PDF text
layer is not verified, and every mismatch, beside the full comparison in
`pdf.words`. Its `passed` SHALL stay `true`, so `--replace` rebuilds over a
warned build. A word check that passes under `warn` SHALL leave no warning,
no `pdfWordsVerified`, no `warnings` and no `pdf.wordCheck`.

#### Scenario: [SDX-MDOC-PDFWORDS-01] by default a PDF word mismatch refuses the build and --pdf-words warn publishes it as a listed warning
- **GIVEN** a source with `{% toc page-numbers=true /%}` whose PDF text layer holds a word the source does not, or has lost one
- **WHEN** it is created with `--require-pdf`, with and without `--pdf-words fail`
- **THEN** the build SHALL fail with `CREATION_PDF_WORDS_MISMATCH`, write the failure report and publish nothing
- **AND** with `--pdf-words warn` it SHALL publish the DOCX, text, certificate and PDF, the DOCX caching the contents page numbers the render printed and the contents page check passing
- **AND** it SHALL report the warning `PDF_WORDS_MISMATCH` listing the mismatch, the summary SHALL say the PDF words are not verified, and the certificate SHALL carry `"pdfWordsVerified": false`, the warning and `pdf.wordCheck` with every mismatch
- **AND** a render whose words match SHALL leave no warning and no mark under `--pdf-words warn`, and `--replace` SHALL rebuild over a warned build
- **AND** a run-in heading whose paragraph runs on across a page break, or loses a word after its heading, SHALL be placed by its heading's words when the word check fails, and SHALL stay uncertain when the heading itself is split across the break or loses a word

#### Scenario: [SDX-MDOC-PDFWORDS-02] --pdf-words warn still refuses a contents page mismatch, missing required text and a failed render
- **GIVEN** a source with `{% toc page-numbers=true /%}` built with `--require-pdf --pdf-words warn`
- **WHEN** its contents page numbers keep moving (with or without a word mismatch), a heading is missing from the render, the alignment placed a heading on a stray copy of some of its words, across a page break or beside a second printing of it, the last paragraph is missing from the PDF, LibreOffice fails, or the PDF tools are missing
- **THEN** the build SHALL fail with `CREATION_PDF_TOC_PAGES_MISMATCH` or `CREATION_PDF_FAILED` and publish nothing
- **AND** `--pdf-words` with a value other than `fail` or `warn`, without a value, twice, or with `--no-pdf` SHALL fail as a usage error

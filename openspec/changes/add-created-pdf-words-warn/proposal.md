# Change: Report a PDF word mismatch as a warning on request (`create --pdf-words warn`)

## Why
`{% toc page-numbers=true /%}` caches page numbers only when the PDF step
passes. When the PDF word check fails, whether falsely on a layout it cannot
read yet (#1777, #1779) or truly because LibreOffice dropped text the DOCX
holds, the only way to publish is `--no-pdf`, and that leaves every contents
page number blank and gives up the PDF. No option renders the PDF while
treating the word check as a warning (issue #1788).

## What Changes
- `create` takes `--pdf-words <mode>` (also `--pdf-words=<mode>`): `fail`,
  the default, refuses a word mismatch with `CREATION_PDF_WORDS_MISMATCH` as
  before; `warn` publishes the build and reports the mismatch as the warning
  `PDF_WORDS_MISMATCH`. The option may be given once, and not with
  `--no-pdf`.
- Under `warn` the render, the required-text check, the contents page
  rounds and the contents page check run unchanged and still refuse
  (`CREATION_PDF_FAILED`, `CREATION_PDF_TOC_PAGES_MISMATCH`). Only the word
  mismatch changes. Because the contents page numbers come from the same word
  alignment, a failed word check places a heading only on plain evidence
  (every word aligned, consecutive in the PDF and on one page, no second printing among the
  unexplained words); the PDF word comparison records any other placement as
  `uncertain` and the contents check refuses it.
- The warning is printed on stderr and lists the mismatches (missing and
  extra words with the words before them, wrong footers and unverified table
  headers by page, footnotes by number), the first 20 in the message. The
  summary says `pdf words NOT verified` in place of `pdf words ok`. The
  certificate carries `"pdfWordsVerified": false` and the warning under
  `warnings` at its top level, and `pdf.wordCheck` (mode, `verified: false`,
  the refusal message, a note and every mismatch) beside the full comparison
  in `pdf.words`. The certificate's `passed` stays `true` (every DOCX check
  passed), so `--replace` rebuilds over a warned build.
- A word check that passes under `warn` leaves no warning and no mark: the
  outputs are the same as without the option.

## Impact
- Affected specs: docx-markdoc
- Affected code: `packages/docx-markdoc/src/create/{cli-create,pdf-words-warn,oracle,toc-page-numbers}.ts`, `cli-help.ts`, README, CHANGELOG

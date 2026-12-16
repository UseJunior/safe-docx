# Make PDF generation opt-in for new Word documents

## Why
A machine with LibreOffice and pdftotext installed can refuse a valid Word build because its PDF renderer lost text. The same source succeeds on a machine without those tools. A normal Word build should behave the same on both machines.

## What Changes
- **BREAKING** A plain `create` verifies and publishes the DOCX, text mirror and certificate. PDF generation requires an explicit request.
- Use `--pdf` for the previous behavior when the tools are available, or `--require-pdf` to require them. Existing explicit `--pdf-words` options request PDF generation too.
- Keep the Word fields and the existing warning for uncached contents page numbers. Preserve the existing rules for stale outputs under `--replace`.

## Impact
The change affects the docx-markdoc create CLI. Scripts that require PDF files or prefilled contents page numbers should pass `--require-pdf`.

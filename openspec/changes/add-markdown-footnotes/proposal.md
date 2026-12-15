# Change: Accept Markdown footnotes in creation sources

## Why
A common footnote spelling can silently become body text or a Markdown link. Authors need the same checked notes without preprocessing.

## What Changes
- Expand Markdown references and definitions into the existing footnote grammar before parsing.
- Keep diagnostics on authored lines and report conversion to tags in pull.

## Impact
- Affected specs: docx-markdoc
- Affected code: creation source reading, checks and pull. Existing escaped brackets remain literal.

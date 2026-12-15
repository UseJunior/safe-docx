# Change: Write optional core properties from creation frontmatter

## Why
Authors need to supply the descriptive fields visible in Word without editing the generated package.

## What Changes
- Accept subject, description, keywords and category as nonempty one-line values.
- Verify each value and its absence, and report edits on pull.
- Keep version and custom properties outside this change.

## Impact
- Affected specs: docx-markdoc
- Affected code: docx-core generation, creation, certificate, CLI help and pull.

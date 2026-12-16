# Change: Report located original formatting drift

## Why
Reviewers need the redline when Reject All differs only in formatting. A refusal hides every tracked edit.

## What Changes
- Publish with one located warning per affected original paragraph, regardless of count.
- Require revised formatting on Accept All. Preserve all content, topology, field and readability checks.

## Impact
- Affected specs: docx-comparison
- Affected code: comparison publication, metadata and compare_documents

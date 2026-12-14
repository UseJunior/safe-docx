# Add signature blocks to created documents

## Why
Each signer currently needs hand-authored tab stops, hard breaks and indentation. These details obscure the names and roles that authors edit.

## What Changes
- Lower a top-level signature-block to one kept paragraph with hanging indentation, tab stops and an underscore leader.
- Support profile dimensions, inline e-sign anchors and round trips through pull.
- Keep the general paragraph-layout recipe for custom arrangements.

## Impact
Only the docx-markdoc creation grammar, profile, verification and pull are affected. Existing signer-only documents retain their date stop.

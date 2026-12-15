# Change: Resolve adjacent page breaks during creation

## Why
Authors assembling an agreement from sections should be able to keep layout markers at the boundaries.

## What Changes
- Warn when dropping redundant or trailing breaks and collapsing repeated breaks.
- Carry a break onto the first paragraph of a table.

## Impact
- docx-markdoc creation, validation, and the page-break guidance in the README.

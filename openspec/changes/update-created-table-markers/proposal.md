# Change: Accept table provenance markers

## Why
Metadata inserted between cells currently interrupts the list that Markdoc uses to construct a row.

## What Changes
Recognize verified marker-only lines before table parsing and keep their line endings.

## Impact
Creation preprocessing, validation, pull and table documentation.

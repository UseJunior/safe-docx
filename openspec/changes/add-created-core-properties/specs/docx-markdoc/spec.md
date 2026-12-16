## ADDED Requirements

### Requirement: Optional descriptive core properties
Creation SHALL accept subject, description, keywords and category as nonempty one-line strings and omit the corresponding elements for absent keys.

#### Scenario: [SDX-MDOC-COREMETA-01] Descriptive properties are written and checked
- **WHEN** a source sets subject, description, keywords and category
- **THEN** creation SHALL write dc:subject, dc:description, cp:keywords and cp:category to docProps/core.xml and verify each against the source with negative controls
- **AND** omitting all four keys SHALL preserve the previous DOCX bytes

#### Scenario: [SDX-MDOC-COREMETA-02] Pull preserves source properties and reports edits
- **WHEN** the body or descriptive properties of a created DOCX change
- **THEN** pull SHALL retain the source property lines during body edits and report property edits as PULL_DOCUMENT_PROPERTIES

## MODIFIED Requirements

### Requirement: Unrendered metadata keys in creation frontmatter

The creation frontmatter SHALL admit, besides its fixed keys, any key that
starts `x-` (in either case) followed by an ASCII letter or digit and then
ASCII letters, digits, `-` or `_` (`x-version`, `x-description`), with any
one-line value, empty included. Such a line SHALL be metadata for the
author's own bookkeeping: it SHALL NOT be rendered, validated as a key,
written to the document properties or carried into the parsed frontmatter, so a source SHALL build the
same DOCX bytes with or without it. `validate --create` SHALL admit it exactly
as `create` does, and `pull` SHALL keep the line when it rewrites the
frontmatter. Every other key outside the fixed list SHALL still fail with
`UNSUPPORTED_CREATION_FRONTMATTER` before anything is written; when the key,
with case, `-` and `_` set aside, equals a fixed key or misses one by one edit
(keys of four to seven characters) or two (eight or more), a swap of two
neighbouring letters counting as one edit, the message SHALL name that key,
and otherwise it SHALL say how to keep the line as `x-` metadata, offering
the line rewritten with the `x-` spelling of the key only when that spelling
is itself a metadata key. The source-wide character check SHALL still apply to a metadata line, as
to every line of the source (`INVALID_CHARACTER`). The frontmatter SHALL stay
flat `key: value` lines: there SHALL be no nested metadata map.

#### Scenario: [SDX-MDOC-FMMETA-01] x- metadata keys build the same bytes as the source without them
- **GIVEN** a creation source with `title`, `x-version: 3` and `x-description: Placeholder agreement for testing`, and the same source without the two `x-` lines
- **WHEN** each is created
- **THEN** both SHALL build, and the DOCX packages SHALL be byte-identical
- **AND** the parsed frontmatter SHALL hold only the title, with no trace of the `x-` keys

#### Scenario: [SDX-MDOC-FMMETA-02] a misspelled or unknown real key still fails, with a hint
- **GIVEN** frontmatter lines `titel: X`, `Title: X`, `revision: X`, `version: 3` and `x-: X`
- **WHEN** each is created
- **THEN** each SHALL fail with `UNSUPPORTED_CREATION_FRONTMATTER` before anything is written
- **AND** `titel` and `Title` SHALL be told they most likely mean `title`, without an `x-` suggestion
- **AND** `revision` and `version` SHALL be told to write the line as `x-revision: X` or `x-version: 3` to keep it as metadata, and `version : 3` SHALL be told `x-version: 3`
- **AND** `_owner` SHALL NOT be offered `x-_owner`, which is not a metadata key, but the general rule
- **AND** an `x-` value holding a control character SHALL fail with `INVALID_CHARACTER` and its line, as any source line does

#### Scenario: [SDX-MDOC-FMMETA-03] validate --create admits x- keys exactly as create does
- **GIVEN** the source with `x-version` and `x-description`, and the same source with `titel:` added
- **WHEN** `validate --create` and `create --no-pdf` each run on them
- **THEN** both SHALL pass the first source, the validate summary listing only the fixed keys in its frontmatter
- **AND** both SHALL fail the second with the same `ERROR UNSUPPORTED_CREATION_FRONTMATTER` line

#### Scenario: [SDX-MDOC-FMMETA-04] pull keeps x- metadata lines
- **GIVEN** a document created from a source with `x-` metadata lines, whose body wording and running header are then edited in Word
- **WHEN** the edits are pulled back into the source
- **THEN** the pulled source SHALL keep each `x-` line unchanged and SHALL rebuild

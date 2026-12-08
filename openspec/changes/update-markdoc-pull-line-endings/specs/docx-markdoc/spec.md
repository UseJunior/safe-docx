## ADDED Requirements

### Requirement: Pull keeps the source's line endings

`docx-markdoc pull` SHALL read a creation source whose lines end in CRLF, a
lone CR, LF or a mix of them as Markdoc reads it, and SHALL find its
frontmatter where Markdoc's tokenizer finds it: the first line, trimmed, is
`---`, and the block closes at the first later line that, trimmed, is `---`.
A header or footer edit SHALL rewrite that block's running-text keys and
SHALL NOT add a second frontmatter block; one pull cannot express SHALL be
reported as a diagnostic and not written. The pulled source SHALL keep the
source's line endings: a source with one kind of ending SHALL get it on every
line. In a mixed source every newline pull copies from the source SHALL keep
its own ending, however far apart the edits are. Each changed region (the
source text pull replaces between two copied runs, against everything
written there) SHALL be aligned on its lines of text: a line of text written
unchanged SHALL keep its ending; between two such lines, the written lines of
text SHALL take the endings of the removed lines of text in order (so a
paragraph or list item retyped from scratch takes its old line's ending),
and the written blank lines those of the removed blank lines in order; any
other written line SHALL take the ending of the line before it. The
alignment is bounded: after the unchanged lines of text at the region's
start and end are set aside, if the count of removed lines left times the
count of written lines left passes 4,000,000 (about 2,000 on each side), only
those start and end lines anchor the region, and the lines between are
paired by class in order. A
running-text key written again SHALL keep the ending of the declaration that
sets it, its last. Where a kept lone CR would come right
before an empty line ending in LF, which would read as one CRLF break, that
empty line SHALL be written with CRLF. The written source SHALL always read
back, line endings aside, as exactly the pulled text; when it cannot, pull
SHALL fail with `PULL_LINE_ENDINGS` and write nothing. The pulled source
SHALL be rebuilt and recorded in those endings.
An LF source SHALL pull exactly as before.

#### Scenario: [SDX-MDOC-PULLEOL-01] a CRLF source takes its header and footer edits and stays CRLF
- **GIVEN** a CRLF creation source with legal headings, a running header and a footer over page numbers, whose build's header and footer text are then edited
- **WHEN** the edits are pulled, alone, beside a body wording edit, and beside an added paragraph
- **THEN** each pull SHALL be complete, the `header:` and `footer:` keys SHALL hold the edited text in the one frontmatter block, and every line of the pulled source SHALL end in CRLF
- **AND** pulling the pulled source against its own build SHALL report no changes

#### Scenario: [SDX-MDOC-PULLEOL-02] an LF source pulls exactly as before
- **GIVEN** the same source with LF line endings and the same edit
- **WHEN** it is pulled
- **THEN** the pull SHALL be complete, the pulled source SHALL hold no CR, and it SHALL equal the CRLF pull's source with CRLF read as LF

#### Scenario: [SDX-MDOC-PULLEOL-03] a mixed source keeps each line its own ending
- **GIVEN** the source with CRLF and LF endings alternating (the opening fence in CRLF, and then in LF), and the source with lone CR endings
- **WHEN** the header and footer edit is pulled
- **THEN** each pull SHALL be complete and the pulled source SHALL have the source's endings line for line, the rewritten `header:` and `footer:` lines keeping the endings of the lines they replace
- **AND** a source mixing CRLF, a lone CR and LF whose footer is removed in Word SHALL keep the blank line after the lone CR, written with CRLF, and SHALL pull complete
- **AND** a mixed source with `x-` metadata lines between its running-text keys, whose header is removed and footer text changed in Word, SHALL pull complete with the rewritten `footer:` line keeping its own ending and every metadata line keeping its own
- **AND** a header declared twice SHALL be rewritten with the ending of its last declaration, the one that sets it

#### Scenario: [SDX-MDOC-PULLEOL-04] a CRLF source with no frontmatter gains one CRLF frontmatter block
- **GIVEN** a CRLF creation source with no frontmatter, whose build gains a header in Word
- **WHEN** the edit is pulled
- **THEN** the pull SHALL be complete and the pulled source SHALL be one CRLF frontmatter block holding the `header:` key above the unchanged source

#### Scenario: [SDX-MDOC-PULLEOL-05] frontmatter is found where Markdoc finds it, so no second block is written
- **GIVEN** the CRLF source with a byte-order mark before its opening fence, and the CRLF source with whitespace around its fences
- **WHEN** the header and footer edit is pulled
- **THEN** each pull SHALL be complete and SHALL rewrite the keys in the existing block, leaving the mark and the fences as written

#### Scenario: [SDX-MDOC-PULLEOL-06] pull --apply writes the CRLF file the pull record names and create builds it unchanged
- **GIVEN** a CRLF source created with the CLI, whose DOCX's header and footer are then edited
- **WHEN** `pull --apply` runs, and the pulled source is created and pulled against its own build
- **THEN** the written `.pulled.mdoc` SHALL be the CRLF source with the edited keys, the source SHALL be unchanged, and the pull record SHALL hash exactly the written bytes
- **AND** the second pull SHALL exit 0 with no changes

#### Scenario: [SDX-MDOC-PULLEOL-07] untouched lines keep their endings however far apart the edits are
- **GIVEN** 2,001 and 50,000 lines alternating CRLF and LF, each pulled with lines added at the top (1 and 1,999) and the last line replaced, a CRLF/LF source whose first word is changed in Word into a copy of the next line, an LF paragraph and an LF list item after CRLF lines retyped from scratch, an LF paragraph retyped right before a `{% section %}` tag (alone and with the section's header rewritten), an LF and a CRLF paragraph retyped together before such a tag, a line deleted by one batch of splices and written again in its place by a later one, and 500 random sources in CRLF, lone CR and LF under random splices, insertions sharing a start with another splice included, checked against an oracle that tracks each original newline
- **WHEN** the pulled source is written in the source's endings
- **THEN** every line outside the edits SHALL keep its own ending, an added line SHALL take the ending of the line before it and a replacing line the ending of the line it replaces, the changed line SHALL keep its own ending rather than its twin's, the retyped paragraphs and list item and the line written again SHALL keep the endings of the lines they replace, a blank separator pull writes taking a blank line's ending, and every written text SHALL read back as exactly the pulled text
- **AND** an unchanged text SHALL be written back byte for byte

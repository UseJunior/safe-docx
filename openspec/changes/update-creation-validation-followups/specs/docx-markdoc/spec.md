## MODIFIED Requirements

### Requirement: Creation validation reports every error in one run

`validate --create` and `create` SHALL report every error a creation source's
checks find in one run, rather than stopping at the first. Each top-level
block, list item, table cell, quoted or footnote paragraph, inline text run
or tag, frontmatter line, footnote pairing, id and cross-reference SHALL be
checked on its own, so an error in one never keeps another from being
reported; a check of a whole paragraph (an empty block, an unclosed bracket)
SHALL run only when its parts passed. Within one of them, the
first error SHALL end its checks, so a check that depends on an earlier one
never reports a consequence of the earlier error, and one problem SHALL give
one error: a cross-reference whose own options were refused, or that names an
id refused for its place or spelling, SHALL NOT also be reported as naming no
target, and a footnote reference without a valid id or refused where it
sits SHALL NOT also be reported as unpaired. The heading-numbering and run-in outline rules SHALL each stop at
their first error. Each of the frontmatter's checks across keys SHALL run
only when the lines it reads parsed. Section placement errors and malformed
page-break tags SHALL be reported with the grammar's errors. On successful
validation, both commands SHALL warn for discarded redundant, duplicate and
trailing breaks. A break before a table SHALL be accepted silently. For
the remaining checks, each error's code, message and line SHALL be those the check reported when it
was the only error.

Each command SHALL print one `ERROR <code>: <message> (line N)` line per error
(without ` (line N)` for an error with no line; a frontmatter value error,
and a `modified` earlier than `date`, SHALL name the line of its key), in source order: frontmatter
errors by the line they sit on, errors with a line by that line, and
document-wide errors without a line last; errors on one line keep the order
they were found in, and an identical error SHALL be printed once. It SHALL
then exit 1. `create` SHALL print the same lines as `validate --create`
before it makes its output directory or takes its lock, and SHALL write
nothing.

Where an error leaves nothing reliable for a later check to read, that check
SHALL NOT run on a guess, and the command SHALL print one
`NOTE CREATION_CHECKS_NOT_RUN: <message>` line per such check after the
errors: a Markdoc parse error SHALL stop the grammar checks; a failed
`heading-numbers` line (or an unknown key taken for it) SHALL stop the checks
that depend on heading numbering, while an `{% xref %}` naming no target is
still reported; a failed `fill-ins` line SHALL stop the bracket fill-in
checks; a failed `notes` line on a source with notes to draft and no notes
mode from the caller SHALL stop the notes checks; notes to draft SHALL report
every independent error (each anchor, each rationale and each pairing on its
own, a pairing that would only repeat an error already reported not checked),
and when they fail the rest of the source SHALL be checked with the notes set
aside, with no note; and with `--warn-on-bare-xref` or
`--fail-on-bare-xref`, the plain-text reference scan, which reads the rendered
numbers, SHALL run only on a source without errors.

The library SHALL throw a `CreationValidationError`, a `DocxMarkdocError`
whose `code`, `message` and `details` are those of the first error found, as
a run that stopped there threw it, whose `issues` list every error in the
order printed (each message without the ` (line N)` suffix, its line apart),
and whose `notRun` lists the checks that did not run.
`parseCreationFrontmatter` SHALL throw every bad frontmatter line the same
way. A source without errors, and the bare-reference flags on one, SHALL
behave as before.

#### Scenario: [SDX-MDOC-ALLERR-01] the issue repro reports all three errors in source order and create writes nothing
- **GIVEN** the issue's source: an `{% xref %}` to a missing id on line 8, HTML on line 10 and an image on line 12
- **WHEN** `validate --create` runs on it
- **THEN** stderr SHALL hold exactly `ERROR XREF_UNKNOWN_ID … (line 8)`, `ERROR UNSUPPORTED_HTML … (line 10)` and `ERROR UNSUPPORTED_CREATION_SYNTAX … (line 12)`, in that order, stdout SHALL be empty and the exit code 1
- **AND** `create --no-pdf` SHALL print the same stderr, exit 1 and leave the source's directory as it was

#### Scenario: [SDX-MDOC-ALLERR-02] the first error found stays the error code message and details
- **GIVEN** the issue's source
- **WHEN** `lowerCreationMarkdoc`, `lintCreationSource` and `createDocumentFromMarkdoc` run on it
- **THEN** each SHALL throw a `CreationValidationError`, which is a `DocxMarkdocError`, with the first error found (the HTML on line 10) as its code, message and details, and its three issues in source order without the line suffix
- **AND** a source with one error unaffected by page-break recovery SHALL print exactly the one line it printed before

#### Scenario: [SDX-MDOC-ALLERR-03] frontmatter body and structure errors are all reported
- **GIVEN** a source with a misspelt frontmatter key, two bad frontmatter values, a page break with an unsupported attribute, HTML in a list item, an empty fill-in in a centred block, an xref to a bullet item and an xref to a missing id
- **WHEN** its creation checks run
- **THEN** every one SHALL be reported, the frontmatter lines first in their order, then the rest by line
- **AND** a `NOTE CREATION_CHECKS_NOT_RUN` line SHALL say the bracket fill-ins were not checked
- **AND** `parseCreationFrontmatter` SHALL throw all three frontmatter errors, the first as its code and message

#### Scenario: [SDX-MDOC-ALLERR-04] a Markdoc parse error stops the later checks and says so
- **GIVEN** a source with a misspelt frontmatter key, an unclosed `{% center %}` and HTML after it
- **WHEN** `validate --create` runs on it
- **THEN** it SHALL report the frontmatter error and the Markdoc parse errors, and SHALL NOT report the HTML
- **AND** a `NOTE CREATION_CHECKS_NOT_RUN` line SHALL say the grammar checks did not run, and with the bare-reference scan asked for, another SHALL say the scan did not run

#### Scenario: [SDX-MDOC-ALLERR-05] a check that depends on an earlier one stops and one bad thing gives one error
- **GIVEN** an xref with a bad `show` naming a missing id, an xref with a malformed id, an xref to an id on a paragraph, a footnote without an id, a run-in paragraph with a bad level before an article and a section, a `####` heading under heading numbers, a text run with two HTML tags, an empty fill-in alone in a paragraph, a footnote reference inside literal text (with and without its body), HTML before a balanced bracket fill-in, a lone page break, and a frontmatter `footer-align` beside an empty `footer`
- **WHEN** the creation checks run on each
- **THEN** each SHALL report exactly one error for its one problem
- **AND** a lone page break SHALL leave an empty body and report only EMPTY_CREATION_DOCUMENT without a line number
- **AND** two paragraphs with HTML SHALL report one error each, two bad xrefs in one paragraph SHALL each be reported, an ordinary footnote reference without a body beside the refused one SHALL still be reported, and a bad `header-align` SHALL NOT keep `footer-align`'s need for footer text from being reported

#### Scenario: [SDX-MDOC-ALLERR-06] a frontmatter value later checks depend on stops them and says so
- **GIVEN** a source whose `heading-numbers` value is misspelt (or whose key is), with an xref to a heading, an xref to a missing id and HTML
- **WHEN** its creation checks run
- **THEN** the frontmatter error, the missing id and the HTML SHALL be reported, the xref to the heading SHALL NOT be reported as unnumbered, and a note SHALL say the heading-numbering checks did not run
- **AND** a bad `notes` value on a source with notes to draft SHALL report the frontmatter error and the HTML, with a note that the notes were not checked

#### Scenario: [SDX-MDOC-ALLERR-07] notes to draft that fail leave the rest of the source checked
- **GIVEN** a source with a rationale naming no anchor, HTML and an xref to a missing id
- **WHEN** its creation checks run
- **THEN** the anchor without a rationale, the orphan rationale, the HTML and the missing id SHALL all be reported, with the orphan rationale as the error's code
- **AND** no note SHALL say notes were not checked
- **AND** an anchor without text SHALL be one error, its paragraph not reported again as empty

#### Scenario: [SDX-MDOC-ALLERR-08] bare-reference flags keep their behaviour and say when the scan did not run
- **GIVEN** a clean source with a typed section reference, and the same source with HTML added
- **WHEN** `validate --create` runs on each, with no flag, `--warn-on-bare-xref` and `--fail-on-bare-xref`
- **THEN** the clean source SHALL behave as before: no output and exit 0, one warning and exit 0, one error and exit 1
- **AND** the source with HTML SHALL report its error, with a note that the scan did not run only when a flag asked for it

#### Scenario: [SDX-MDOC-ALLERR-09] notes to draft report every independent error
- **GIVEN** a source with a rationale naming no anchor, an anchor without text, a misspelt rationale attribute and HTML
- **WHEN** its creation checks run
- **THEN** all four SHALL be reported in source order, with no note, and the rationale of the failed anchor SHALL NOT be reported as naming no anchor
- **AND** an anchor whose only rationale failed SHALL NOT be reported as having none, and a note's reserved footnote id held by an author footnote SHALL be reported, as SHALL a paired note's placement error beside an unrelated note error

#### Scenario: [SDX-MDOC-ALLERR-10] frontmatter value errors name their line
- **GIVEN** a frontmatter with a bad `fill-ins` value on line 3 and a bad `date` on line 4
- **WHEN** its creation checks run
- **THEN** each error SHALL end ` (line 3)` and ` (line 4)` and carry that line, and the first SHALL keep `{ line: 3 }` as its details
- **AND** a `modified` earlier than `date` SHALL name the `modified` line

#### Scenario: [SDX-MDOC-ALLERR-11] a footnotes-only source reports one error
- **GIVEN** a source holding only footnote bodies
- **WHEN** its creation checks run
- **THEN** it SHALL report one `EMPTY_CREATION_DOCUMENT` error that names the footnote bodies, and no `FOOTNOTE_BODY_WITHOUT_REFERENCE`
- **AND** an unreferenced footnote beside body text SHALL still be reported

#### Scenario: [SDX-MDOC-ALLERR-12] a validated source lowers the same from its cached verdict
- **GIVEN** a source with notes to draft and a text cross-reference
- **WHEN** it is lowered twice with the same options, then with another notes mode
- **THEN** the second lowering SHALL give the same projection and spec as the first, and `create` SHALL print the same bytes and exit codes as before
- **AND** the other notes mode SHALL be checked afresh, so a comment anchor the text cross-reference shows SHALL be refused
- **AND** the verdict SHALL be keyed on the resolved profile, so a profile that serializes like another SHALL still be checked

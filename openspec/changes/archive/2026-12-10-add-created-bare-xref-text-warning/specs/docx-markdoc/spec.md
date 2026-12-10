## ADDED Requirements

### Requirement: Plain-text section references in creation sources

`create` and `validate --create` SHALL scan a creation source for section and
article references typed as plain text when given `--warn-on-bare-xref` or
`--fail-on-bare-xref`. With `--warn-on-bare-xref` each reference SHALL be
reported as an `XREF_BARE_TEXT` warning with its source line; with
`--fail-on-bare-xref` each SHALL be an error, as set out below. Without
either flag they SHALL NOT scan for such references: no warning is printed,
the `validate --create` JSON has no `warnings` key, and stdout, stderr and the
exit code are those of the same command on a build without the scan. The
library SHALL follow the same rule: `createDocumentFromMarkdoc` and
`lintCreationSource` scan only with their `warnOnBareXref` or `failOnBareXref`
option, and `lowerCreationMarkdoc` only with `scanBareReferences`, leaving
`bareReferences` empty otherwise. An `{% xref %}` naming no target SHALL
remain an `XREF_UNKNOWN_ID` error in every mode. A reference is the word `Section` or `Article`
(capitalised, lower case or all capitals), not ending another word, one space or no-break space, and a
number that does not run on into a letter, a digit, `(`, a hyphen (ASCII,
Unicode or non-breaking), an en dash or a minus sign, nor through a dash of any kind,
spaced or not, into another number or Roman numeral
(so a Treasury Regulations citation such as `Section 1.704-1(b)(2)` or a range
`Section 1.01–1.02` is not a reference, and no match stops short inside a
longer citation). `Section` with a dotted
number and optional clause parts in parentheses (`Section 1.01`,
`Section 2.04(b)(ii)`, `Section 1.01(a)(A)`, `Section 14.8.1`) and `Article` with an upper-case Roman numeral not
followed by `(` SHALL always be reported; `Section` with an undotted number
and `Article` with a decimal SHALL be reported only when a target matches.
The text of headings, paragraphs, list items, quotes, table cells and
footnotes SHALL be scanned, reading through bold, italic, `{% u %}`,
`{% smallcaps %}` and note-to-draft anchors; the content of `{% xref %}`,
`{% literal %}`, `{% fill %}`, `{% tc %}` and `{% esign-anchor %}`,
`{% rationale %}` notes, attribute values and the frontmatter SHALL NOT be.

A target matches when the full number an `{% xref %}` to it shows, as create
computes it for the REF field's cached result, equals the reference with its
word as heading numbers write it ("Section 1.01", "ARTICLE II"), the
suggestion then being `{% xref to="<id>" /%}`, or equals the reference's
number alone, the suggestion then being the typed word followed by
`{% xref to="<id>" /%}`. The warning SHALL name every matching target, and a
reference no target matches SHALL say so, SHALL say that a reference to
another document can stay as typed, and SHALL name `{% literal %}` as a way to
silence the warning. Where the grammar refuses an xref (a `##`/`###`
heading of a document with `{% toc /%}`, or the heading or list item a
`show="text"` xref shows), the warning SHALL name the target and say why, and
SHALL offer no markup. A note-to-draft anchor may hold an xref (#1776), so a
reference wholly inside or outside one SHALL get markup like any other, and a
reference that crosses an anchor's edge SHALL name the target and say why,
with no markup.

Warnings SHALL NOT change any output: no text is rewritten, `create` exits 0
and writes the outputs of the same build without the check, and the
certificate does not record them. With `--warn-on-bare-xref`, `validate --create` SHALL print one
`warning XREF_BARE_TEXT: <message> (line N)` line per reference on stderr and
add the warnings to its JSON only when there is one; `create` SHALL print the
same lines on stderr. With `--fail-on-bare-xref`, each reference SHALL
instead be an `ERROR XREF_BARE_TEXT` line, the command SHALL exit 1, and
`create` SHALL fail before it makes the output directory, writing nothing.
`--warn-on-bare-xref` and `--fail-on-bare-xref` without `--create` SHALL each be a
usage error for `validate`.

#### Scenario: [SDX-MDOC-BAREXREF-01] the issue repro warns once and names sec-delivery
- **GIVEN** the issue's source: `heading-numbers: legal`, `## Services {% #art-services %}`, `### Delivery {% #sec-delivery %}` and `As set out in Section 1.01, and see {% xref to="sec-delivery" /%}.`
- **WHEN** `validate --create --warn-on-bare-xref` runs on it
- **THEN** it SHALL exit 0 with exactly one `warning XREF_BARE_TEXT` line, for "Section 1.01" at line 10, suggesting `{% xref to="sec-delivery" /%}`
- **AND** the xref'd reference SHALL NOT be reported
- **AND** the JSON SHALL hold that one warning, and the source with the suggestion pasted in SHALL report nothing and carry no `warnings` key

#### Scenario: [SDX-MDOC-BAREXREF-02] create warns on stderr and the outputs are unchanged by the warning
- **GIVEN** the issue's source
- **WHEN** `create --no-pdf --warn-on-bare-xref` builds it
- **THEN** it SHALL exit 0 and print the same warning line on stderr
- **AND** the DOCX SHALL keep "Section 1.01" as text beside one REF field, be byte-identical to the library build of the same source, and the certificate SHALL NOT record the warning

#### Scenario: [SDX-MDOC-BAREXREF-03] --fail-on-bare-xref fails with every reference and writes nothing
- **GIVEN** the issue's source
- **WHEN** `validate --create --fail-on-bare-xref` and `create --fail-on-bare-xref` run on it
- **THEN** each SHALL exit 1 with one `ERROR XREF_BARE_TEXT` line per reference and nothing on stdout
- **AND** `create` SHALL NOT make its output directory
- **AND** a source that gains a bare reference after the early check, before the build reads it, SHALL still fail with `XREF_BARE_TEXT` before verification, leaving no output directory and no failure report
- **AND** a source without bare references SHALL build the same bytes with the flag as without it
- **AND** `validate --fail-on-bare-xref` without `--create` SHALL be a usage error

#### Scenario: [SDX-MDOC-BAREXREF-04] what is scanned and what matches
- **GIVEN** legal-numbered sources with references in every scanned and unscanned place and in forms that are not references
- **WHEN** each is lowered with the scan on
- **THEN** a number no target renders SHALL be reported with no suggestion, saying a reference to another document can stay as typed and that `{% literal %}` silences the warning
- **AND** `ARTICLE I`, `section 1.01(a)` and `SECTION 1.01` SHALL resolve to the Article, clause and Section ids, through formatting, line breaks and no-break spaces, with the line of each
- **AND** footnotes, quotes and table cells SHALL be scanned, and literal, fill-in, rationale and frontmatter text SHALL NOT be
- **AND** each match SHALL carry the line of its own text, past skipped content, tags spanning lines, repeated numbers and numbers split by formatting, and `Section 1.01(a)(A)` and `Section 3.03(1)` SHALL match whole
- **AND** in a heading listed by `{% toc /%}` and a heading shown by a text xref, the warning SHALL name the target with no suggestion, in a note-to-draft anchor it SHALL offer the xref markup, which SHALL build, and across an anchor's edge it SHALL name the target with no suggestion
- **AND** plural, range (`Section 1.01–1.02`, `Section 1.01(a) – (c)`), statute (`Section 409A`), Treasury Regulations (`Section 1.704-1(b)(2)`), `subsection`, `Article IVé`, `Article I.1`, `préSection 1.01`, `Section 1.01(a)word` and unmatched undotted forms SHALL NOT be reported, and none SHALL fail

#### Scenario: [SDX-MDOC-BAREXREF-05] list and run-in numbers resolve and the suggestion builds
- **GIVEN** a list whose item `2(b)` has an id, and run-in paragraphs whose article and section have ids
- **WHEN** each is lowered with the scan on
- **THEN** `Section 2(b)`, `Section 1.01` and `Article 1` SHALL each suggest the typed word followed by an xref to the matching id
- **AND** each suggestion, pasted over the reference, SHALL build with every check passing and render the same text

#### Scenario: [SDX-MDOC-BAREXREF-06] by default nothing is scanned and nothing is reported
- **GIVEN** the issue's source, which types "Section 1.01" as plain text
- **WHEN** `validate --create` and `create --no-pdf` run on it without `--warn-on-bare-xref` or `--fail-on-bare-xref`
- **THEN** each SHALL exit 0 with nothing on stderr
- **AND** the `validate --create` JSON SHALL carry no `warnings` key
- **AND** the lowering and the library build SHALL report no `bareReferences`, and `lintCreationSource` SHALL return no `warnings`
- **AND** the DOCX SHALL be byte-identical to the one `create --warn-on-bare-xref` writes
- **AND** an `{% xref %}` naming a missing id SHALL still fail with `XREF_UNKNOWN_ID`

#### Scenario: [SDX-MDOC-BAREXREF-07] --warn-on-bare-xref reports the warnings and exits 0
- **GIVEN** a source with two plain-text references, one matching a target and one naming another document
- **WHEN** `validate --create --warn-on-bare-xref` and `create --no-pdf --warn-on-bare-xref` run on it, and the library runs with `warnOnBareXref`
- **THEN** each command SHALL exit 0 with one `warning XREF_BARE_TEXT` line per reference
- **AND** the JSON and the library results SHALL list the same two warnings
- **AND** the same reference wrapped in `{% literal %}` SHALL no longer be reported
- **AND** `validate --warn-on-bare-xref` without `--create` SHALL be a usage error, and both commands' help SHALL document `--warn-on-bare-xref`
- **AND** `--strict` SHALL be an unknown option on both commands

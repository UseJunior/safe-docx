## ADDED Requirements

### Requirement: Plain-text references linked at build time

With frontmatter `auto-xref: true`, `docx-markdoc create` SHALL turn each
plain-text reference to an Article, Section or Schedule of the document into
a live cross-reference (a REF field to the target's bookmark), at build time,
without changing the source file. `auto-xref` SHALL take `true` or `false`;
another value SHALL fail with `UNSUPPORTED_CREATION_FRONTMATTER`. Absent or
`false`, nothing SHALL be linked and the build SHALL be byte-identical to the
build of the same source without the key.

A reference SHALL be found as by `--warn-on-bare-xref`, in the same text and
with the same places an xref cannot stand: the word Section, Article or
Schedule (capitalised, lower case or all capitals; singular or plural) not
ending another word, one space or no-break space, and a number that does not
run on into a longer citation or a range. A plural word SHALL take a list of
numbers separated by ", ", " and ", " or ", ", and ", ", or " or " through ",
any run of spaces, no-break spaces or line breaks counting as one space. A
range (a dash, spaced or not, or "to", except "to" and a bare count after a
singular word's number of another form with no "of" and another document
after the count) SHALL stay text, its first number included. A reference SHALL be read as another
document's, and stay text without a warning, when "of" and anything but
"this" follow its whole citation, read past ranges, list members that are
not references themselves (a code section such as "409A"), a repeated label
("and Section 2.01"), a parenthetical title ("(Orders)") and a word sharing
the qualifier (", both of"); a reference
inside such a parenthetical SHALL stay text.
The target SHALL be the `{% #id %}` heading, list item or run-in paragraph
whose number, as create computes it for a REF field's cached result, equals
the typed number; a clause suffix with no target of its own SHALL fall back
to the longest leading part that has one. A reference SHALL be linked only
where the field's cached result equals the typed text:

- a Section or Article reference typed as create numbers it ("Section 2.01",
  "ARTICLE II") SHALL be one field showing the full number;
- in another case or after a no-break space ("Article II"), the word and its
  separator SHALL stay text before a bare-number field;
- a clause suffix that falls back ("Section 2.01(a)" with no target for
  "(a)") SHALL stay text after the field;
- a plural's first number SHALL be a bare-number field whose `label` is the
  typed word, each further number a bare-number field, and the separators
  SHALL stay text;
- a Schedule reference SHALL be the word as text and a bare-number field to
  the Section with that number; a Schedule number no Section renders SHALL
  stay text without a warning;
- a number a run-in paragraph or a numbered list item renders SHALL be the
  word as text and a full-number field; a plain list's multi-part number
  ("2(b)"), which LibreOffice shows as "2.(b)", SHALL stay text and warn.

A reference followed by "of" and any word other than "this" ("Section 3.02
of the Master Agreement") SHALL stay text without a warning; one followed by
"of this" SHALL be linked. References in body text, table cells, footnotes
and note-to-draft anchors SHALL be linked; rationale notes, which hold only
text, SHALL not. The text inside `{% xref %}`, `{% literal %}`, `{% fill %}`,
`{% tc %}`, `{% esign-anchor %}`, attribute values, frontmatter and code
SHALL not be read, and a heading's literal number (#1798) SHALL be removed
before the references are found.

A dotted Section number or Roman Article numeral that no target renders
SHALL stay text and be reported as an `XREF_AUTO_UNRESOLVED` warning with its
line. A reference with a target that cannot be linked where it stands (a
heading listed by `{% toc /%}`, a target a `show="text"` xref shows, across a
note-to-draft anchor's edge, in a `[bracketed]` fill-in under `fill-ins:
brackets`, split by formatting, a character escape or an HTML entity, with
several targets,
or where validation refuses the field) SHALL stay text and be reported as an
`XREF_AUTO_UNLINKED` warning with its line and the reason. No warning SHALL
fail the build.

The references SHALL be linked by editing the source text in place, each
edit on its own line, before validation. Every reader of the created source
SHALL read the edited source: validation, the lowering, the read-back, round
trip, cross-reference and PDF word checks and `validate --create`. The edited
source SHALL lower to the same paragraph and footnote text as
the source; otherwise no reference SHALL be linked and each SHALL be warned.
Under `auto-xref`, a reference it linked SHALL not be reported by
`--warn-on-bare-xref` or `--fail-on-bare-xref`. `pull` SHALL write back the
typed references, with the key kept, so the pulled source builds the same
fields.

#### Scenario: [SDX-MDOC-AUTOXREF-01] the issue sample builds with live references whose cached results are the typed text
- **GIVEN** the issue's sample with `auto-xref: true`: Articles I and II, Sections 1.01, 1.02 and 2.01, and a paragraph with a clause suffix, two plurals, a Schedule, a reference "of the Master Agreement" and one "of this Agreement"
- **WHEN** it is created
- **THEN** the certificate SHALL pass, the paragraph SHALL read as typed, and its REF fields SHALL cache "Section 2.01", "1.01", "1.02", "2.01", "I", "II", "2.01" and "Section 1.01"
- **AND** "Section 3.02 of the Master Agreement" SHALL stay text with no warning, and every paragraph and the PDF word check's expected text SHALL equal those of the build without the key

#### Scenario: [SDX-MDOC-AUTOXREF-02] each typed form becomes the field that shows its text
- **GIVEN** references in each case, after a no-break space, with clause suffixes with and without a list item target, plurals with each separator, Schedules, references to another document and to this one, longer citations and ranges, run-in and list numbers, and references inside formatting
- **WHEN** the source is linked and created
- **THEN** each SHALL become the field form above, the citations and ranges and references to another document SHALL stay text
- **AND** each source SHALL build, read the same text as without the key, and hold REF fields

#### Scenario: [SDX-MDOC-AUTOXREF-03] a reference that cannot be linked stays text and warns, and never fails the build
- **GIVEN** numbers no heading has, a number split by formatting, a literal reference, a reference in a heading listed by a table of contents, in a bracketed fill-in and across an anchor's edge, a heading with a literal number, and an `auto-xref` value other than true or false
- **WHEN** each is created
- **THEN** the missing numbers SHALL warn `XREF_AUTO_UNRESOLVED` and the others `XREF_AUTO_UNLINKED` with their lines and reasons, the literal reference SHALL not warn, and each build SHALL pass
- **AND** the heading's own literal number SHALL not be linked, a reference to it in the body SHALL be, and the other value SHALL fail with `UNSUPPORTED_CREATION_FRONTMATTER`

#### Scenario: [SDX-MDOC-AUTOXREF-04] references in footnotes and in note-to-draft anchors are linked
- **GIVEN** a reference inside a note-to-draft anchor and references in a footnote
- **WHEN** the source is created in comments and in footnotes mode
- **THEN** the certificate SHALL pass, and document.xml and footnotes.xml SHALL hold REF fields caching the typed numbers

#### Scenario: [SDX-MDOC-AUTOXREF-05] without auto-xref nothing changes
- **GIVEN** the sample without the key, with `auto-xref: false`, and a source with the key and no reference
- **WHEN** each is created
- **THEN** the source SHALL be read as given with no warning, and the DOCX SHALL be byte-identical to the build without the key

#### Scenario: [SDX-MDOC-AUTOXREF-06] a reference auto-xref linked is not reported by the bare-reference scan
- **GIVEN** a linked reference and a number with no heading, lowered with `--warn-on-bare-xref`, and the same source linted
- **WHEN** the warnings are read
- **THEN** the bare-reference scan SHALL report only the unlinked number, auto-xref SHALL report it as `XREF_AUTO_UNRESOLVED`, and the lint SHALL carry the auto-xref warning and the key

#### Scenario: [SDX-MDOC-AUTOXREF-07] pull keeps the typed references and the key
- **GIVEN** a build of the sample
- **WHEN** it is pulled unchanged and with the linked paragraph's text edited
- **THEN** the unchanged build SHALL pull with no change, and the pulled source SHALL be the sample with the edit, its references typed and the key kept, which SHALL build with the same REF fields

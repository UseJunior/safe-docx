## ADDED Requirements

### Requirement: Clause suffixes on cross-references in created documents

A number `{% xref %}` SHALL admit `suffix`, one or more letters or numbers in
parentheses ("(a)", "(a)(ii)"), which `create` SHALL write just after the REF
field, in the same character style as the field (the profile's cross-reference
style, or none without one), so `{% xref to="s-2-01" suffix="(a)" /%}` reads
"Section 2.01(a)" styled as one reference when clause (a) has no `{% #id %}` of
its own. The suffix SHALL be text outside the field and SHALL NOT change when
the target renumbers. A suffix of any other form, a suffix on a text reference
and a suffix with `style="none"` SHALL fail with `INVALID_CROSS_REFERENCE`
before any output, in `create` and in `validate --create` alike.

Every check that rebuilds what the document shows SHALL read the suffix as text
after the field: the round-trip oracle's projection, the read-back and
cross-reference checks, and the notes check for a note-to-draft anchor holding
the reference. Read-back SHALL record, for each REF field, the style of the
characters just after it, how many of them carry it, and their text. The
`crossReferenceStyles` check SHALL expect every character of the suffix in the
reference's style, read exactly, count them among the styled characters, and
run for a source with a suffix even when the profile defines no cross-reference
style, then expecting the suffix unstyled. `pull` SHALL keep the tag with its
suffix when it rewrites the words around it, and SHALL refuse an edit inside the
suffix as `PULL_EDIT_IN_GENERATED_TEXT`.

#### Scenario: [SDX-MDOC-XREFSUFFIX-01] a clause suffix after a fallback field is set in the cross-reference style
- **GIVEN** "Section 2.01(a)", "Sections 2.01(b) and 3.01(c)(i)" with `auto-xref: true` and no list item numbered so, under a style profile with `crossReference` and under none, and a hand-written `{% xref to="s-2-01" suffix="(a)" /%}`
- **WHEN** each is created, read back with the suffix's style removed or its text changed, and pulled unedited, with the words after it changed and with the suffix changed
- **THEN** each suffix SHALL be a run of its own just after its field in the `CrossReference` style, the paragraph SHALL read as without the key, and the `crossReferenceStyles` check SHALL pass counting the suffix characters
- **AND** the check SHALL fail naming the suffix when its style is removed or its text changes, without the profile the suffix SHALL be unstyled with the check passing, the reworded pull SHALL keep the suffix and the suffix edit SHALL be refused as `PULL_EDIT_IN_GENERATED_TEXT`

#### Scenario: [SDX-MDOC-XREFSUFFIX-02] a suffix that is not clause parts, or on a reference that takes no style, fails before any output
- **GIVEN** a suffix on `show="text"` and with `style="none"`, and suffixes "a", "(a) ", "" and a number
- **WHEN** each is created, validated with `validate --create` and built by the `create` command
- **THEN** each SHALL fail with `INVALID_CROSS_REFERENCE`, with no output written
- **AND** a suffix on a bare and on a paragraph number SHALL build

## MODIFIED Requirements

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
numbers, and so SHALL a singular word followed by numbers of its first number's
form (dotted numbers with as many dots, clause parts set aside, or Roman
numerals; a member of another form, an undotted count included, and a member
followed by anything but punctuation, the end of the text or a word known to
follow a citation ("and", "or", "of", …; "applies" only before punctuation,
"only", "equally" or "mutatis"; not an auxiliary such as
"shall", after which the number may be a clause's subject, and a comma only
before a number, such a word or a known "as" phrase such as "as applicable";
a number of any form followed by anything else SHALL also leave the members
before it as text, "Section 2.01 or 2.02 or 3 percent", and so SHALL a member
whose figure, compared by value when it has one dot, also stands anywhere in
the document outside the numbers every citation reads, a literal tag's text
included; "and", "or" or "nor" before a word of comparison, an alternative value or
punctuation, "Section 2.01 or 2.02 or higher", "… or such other numerical
value", "…, or, if lower, the cap", or before a tag the scan does not read,
SHALL NOT count as a word that follows a citation, and "above" or "below"
before anything but punctuation, the end of the text or a connective, "2.02
above the baseline factor", SHALL NOT count as a word that follows a citation,
nor SHALL closing punctuation followed by a unit, "(… Section 2.01 or 2.02)%")
SHALL end what is
linked, only the numbers up to the last one joined by "and", "or" or "through"
SHALL be linked ("Section 2.01, 2.02 is the rate" links 2.01 only), ", or" and
", and" SHALL join only after a plain comma ("Section 2.01, or 2.02 shall apply"
links 2.01 only), "and" alone
before a decimal without clause parts SHALL end what is linked ("Section 2.01
and 2.02 is the maximum"), and after an
undotted first number only it SHALL be linked), separated by ", ", " and ", " or ", ", and ", ", or " or " through ",
any run of spaces, no-break spaces or line breaks counting as one space. A
range (a dash, spaced or not, or "to", except "to" and a bare count after a
singular word's number of another form with no "of" and another document
after the count) SHALL stay text, its first number included. A reference SHALL be read as another
document's, and stay text without a warning, when "of" and anything but
"this" follow its whole citation, read past ranges, list members that are
not references themselves (a code section such as "409A"), a repeated label
("and Section 2.01"), a parenthetical title ("(Orders)") and a word sharing
the qualifier (", both of"), or when "thereof", "therein", "thereunder",
"thereto" or "thereby" follows it. After a word sharing the qualifier other than
"respectively", "of" and a pronoun standing alone (which, whom, us, you,
before punctuation or a verb such as "survives" or "shall") or the parties ("the"
or "such", at most two words from a short list such as "other", "respective"
or "indemnified", then Party or Parties in any case, followed by
punctuation, the end of the text or a word such as "hereto", "hereby", "shall"
or "agree") SHALL NOT name another document, so
"Sections 2.06 and 10.13, each of the Parties hereby agrees" SHALL be linked; a
comma that ends a list SHALL end the citation. A parenthetical SHALL be part
of a citation only when the citation is another document's, and a reference
inside it SHALL then stay text; after a citation of this document, a
reference inside a parenthetical SHALL be found and linked by its own rules
when the citation is outside any parentheses, the inner reference has no
parenthetical of its own, and every word around it in the parenthetical (up
to the edges of the parenthetical and of any parenthetical adjacent to it, or
the references beside it) is a qualifier from a closed list ("other than",
"subject to", "see", "as limited in", "to the extent", "and", "apply", …) or a
word after "this", reading a reference left as text before it in the
parenthetical as one of those words; it SHALL otherwise stay text ("(under the
Credit Agreement, see Section 1.01)", "(see Section 1.01 under the credit
facility)", "(see Section 1.01 therein)", "(under the Credit Agreement, see
Section 1.01 as limited in Section 2.01)"), and when one inner reference of a
parenthetical stays text, every inner reference of it SHALL stay text ("(see
Section 1.01 and also Section 2.01 of the Credit Agreement)").
The numbers after a singular word's first, the references inside a
parenthetical and the comma-clause reading of a sharing word SHALL be linked
only in a text (a paragraph, footnote or note anchor) that names no document
other than after "this" (a noun such as "agreement", "contract", "facility",
"indenture", "lease", "purchase order", "statement of work", "side letter", "addendum", "annex" or "appendix" in any case, the provisions, terms or sections of a definite or possessive noun phrase other than this Agreement, a Section or the Parties, "Act", "Code", "Plan", "Terms",
"Document", "Certificate", "Exhibit", "Letter", "Notice", "Schedule",
"Debenture", "Guarantee", "Constitution" or "Articles of" and a capitalised word,
capitalised, or a word in capitals such as "MSA"
that is not a Roman numeral, a reference word or a short function word, or in
the text itself two capitalised words in a row such as "the Master
Confirmation", or a source phrase ("under", "pursuant to", "as set out in", …)
before a definite or possessive noun phrase other than "this" or a reference,
or "subject to" before a possessive ("subject to Seller's standard terms"), words in a
literal tag included; a Schedule citation SHALL always be read as without
them; every block of a section, the blocks between one heading and
the next, the heading's own text included, SHALL be read as naming one when
such a noun appears in any block of
it, in its heading, or in a heading or block of a section above it, the
title, the first first-level heading, and its own blocks aside unless the
title gives a source ("Survival under the Credit Agreement", "Amendment to
Credit Agreement", "Credit Agreement — Amendment No. 1"); a source phrase
in a lead-in ending with a colon SHALL also apply to the next block before
a heading, including every item of a list; a footnote
SHALL also be read with the block that refers to it, and that block, and its
section, with the footnote; a certificate, plan, statement, letter, bill,
power, memorandum, declaration or articles "of" a word other than a determiner
such as "the" ("articles of organization", "declaration of trust") SHALL count
in any case, as SHALL "promissory note", "debenture", "bond", "mortgage" and
"guaranty", "guarantee", "licence" or "license", a cross-reference's label and the text a show="text"
cross-reference shows); in
a text that names one, they SHALL
be read as without them ("Under the Credit Agreement, Section 2.01 or 2.02
shall apply" links Section 2.01 only).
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
  "(a)") SHALL be the field's `suffix`, written just after the field in its
  character style; where the tag cannot hold it (formatting splits it from
  the number, or the reference is the whole text, where a tag alone on its
  line would be a block tag) it SHALL stay text after the field;
- a plural's first number, and the first number of a list after a singular
  word that is not typed as create numbers it, SHALL be a bare-number field
  whose `label` is the typed word, each further number a bare-number field,
  and the separators SHALL stay text;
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
before the references are found. A reference in body text to the Section or
Article it sits in ("this Section 3.16", "this Article III") SHALL be linked
like any other.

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
fields. When the first number of a singular citation list links and
possible external-document context keeps a later number that resolves to a
local heading as text, the opt-in bare-reference scan SHALL report that
number, its source line and the reason as `XREF_BARE_TEXT` if the entire
number can be replaced with an inline tag in place. The suggested
`number="bare"` xref SHALL preserve any clause suffix. An explicitly
external citation list SHALL stay text without this diagnostic.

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

#### Scenario: [SDX-MDOC-AUTOXREF-08] a list after a singular word links every number of the first number form
- **GIVEN** "Section 2.01 or 2.02", "Section 2.01(a)(i), 2.01(a)(ii) or 2.02(a)(i)", "Article II or III" and "section 2.01 and 3.01", and such lists followed by "of" another document, a range, an undotted count, a code section and a number of another form
- **WHEN** the source is linked and created
- **THEN** every number of the first number's form SHALL be a field, the first one full or labelled, the others bare, with clause suffixes as suffixes
- **AND** the lists of another document and the ranges SHALL stay text, a member of another form or followed by a unit ("percent", "%", "million", "kg") SHALL end what is linked, and the build SHALL pass and read as without the key

#### Scenario: [SDX-MDOC-AUTOXREF-09] a body reference to the Section or Article it sits in is linked
- **GIVEN** body text under the heading "Section 3.02 Further Assurances." reading "this Section 3.02", "this Article III", "Section 3.02(a)" and "this Section 3.02, each of the Parties shall"
- **WHEN** the source is linked and created
- **THEN** each SHALL be a field to Section 3.02 or Article III, with no warning
- **AND** the heading's own literal number SHALL not be a field, and the build SHALL pass and read as without the key

#### Scenario: [SDX-MDOC-AUTOXREF-10] references in a parenthetical after a reference are linked by their own rules
- **GIVEN** "Article II (other than Section 2.01, to the extent Sections 2.02 and 3.01 apply)", "Sections 2.01(a) and 2.02(a) (other than Section 2.01(a)(i), as limited in Section 3.01(c))", "Sections 2.01 (subject to Section 1.01) and 2.02", inner references of another document, and parentheticals followed by "of the Credit Agreement"
- **WHEN** the source is linked and created
- **THEN** the outer and inner references of this document SHALL each be a field, a reference inside the parenthetical falling between a list's numbers included
- **AND** an inner reference of another document, in a parenthetical that holds a word that may name one ("under the Credit Agreement" before or after it, "under the credit agreement", "therein", or "of the Credit Agreement" in a second parenthetical of the citation), or after a citation that is itself in parentheses, SHALL stay text, one after "this Agreement" SHALL be linked, a citation whose parenthetical "of" another document follows SHALL stay text whole, and the build SHALL pass and read as without the key

#### Scenario: [SDX-MDOC-AUTOXREF-11] a comma clause after a citation names another document only when its object can be one
- **GIVEN** "any waiver of Sections 2.01, 2.02, 3.01(e) and 3.02, each of the Parties hereby agrees", lists followed by "each of which", "any of whom", "all of the other parties hereto" and "either of such Parties", and lists followed by "both of the Credit Agreement", "each of the Credit Agreement", "respectively, of the Credit Agreement", "each of the Parties' Credit Agreements", "each of the Party Agreements", "all of Buyer and Seller", "each of these agreements", "each of those Credit Agreements", "any of them", "each of these,", "respectively, of these", "respectively, of which", "both of the third party supply agreements" and "thereof"
- **WHEN** the source is linked and created
- **THEN** every number before a pronoun or the parties SHALL be a field and the words after the list SHALL stay text
- **AND** every other citation SHALL stay text, and the build SHALL pass and read as without the key

#### Scenario: [SDX-MDOC-AUTOXREF-12] the issue examples build with every intended number linked and the text unchanged
- **GIVEN** one source holding every pattern of issue #1824 and the external citations of #1820 ("of the Master Agreement", a range "of the Code", a nested title, "respectively, of", "thereof")
- **WHEN** it is created with and without a cross-reference style profile
- **THEN** every intended number SHALL be a REF field, the external citations SHALL stay text, no warning SHALL be reported, every check SHALL pass and each paragraph and the PDF word check's expected text SHALL equal those of the build without the key
- **AND** the source without the key SHALL be read as given and build byte-identical to `auto-xref: false`

#### Scenario: [SDX-MDOC-AUTOXREF-13] an opt-in warning identifies a conservatively skipped list member
- **GIVEN** a singular section list with two local targets under an Article titled "Terms", the same list under "Supply", and a list qualified by "of the Credit Agreement"
- **WHEN** the source is validated with and without the bare-reference flags
- **THEN** "Terms" SHALL link only the first number and report the second number as plain text at its source line only on request, with the reason and an explicit bare xref
- **AND** "Supply" SHALL link both numbers, and the externally qualified list SHALL stay text without a partial-list diagnostic

## ADDED Requirements

### Requirement: Literal heading numbers in created documents

Under frontmatter `heading-numbers: legal`, `docx-markdoc create` SHALL
accept a `##` heading that starts with its own Article number and a `###`
heading that starts with its own Section number, as plain text before the
heading text. An Article number
SHALL be the word "Article" in any letter case, one or more spaces, an
upper-case Roman numeral, and then an em dash, en dash or colon with
optional spaces around it, a hyphen or period with optional spaces before it
and at least one space after it, or one or more spaces not followed by such a
mark. A Section number SHALL be the word "Section" in any letter case, one or
more spaces, a number with one or more digits after its point, and one or
more spaces. Heading text SHALL follow the separator. A Section number that
is not the computed number SHALL be heading text when it has one digit after
its point and names another Article, or three or more digits after its point
while the computed number has two, so that a regulation number ("Section
1.409 Regulations") is not read as one.

The typed number SHALL equal the number the legal heading definition gives
the heading, as computed by the code that computes cached cross-reference
results: the Article's upper Roman numeral, and the Article's Arabic number,
a point and the Section's number zero-padded to two digits. A different
number, the same number without the numbering's zero included, SHALL fail
with `HEADING_NUMBER_MISMATCH` before any output, its message naming the
line, the typed number and the computed number, and its details holding
`line`, `typed` and `computed`. The check SHALL run after the rest of the
source has validated, so a structural error is reported first. A literal
number SHALL never be renumbered.

The word, the number and the separator SHALL be removed before validation,
so the created document SHALL be byte-identical to the one built from the
same source with the literal numbers removed and the assigned ids written by
hand. The remaining heading text SHALL keep its own punctuation and markup.
A heading with a literal number and no `{% #id %}` SHALL be given the id
`art-<n>` for Article n (Arabic) or `s-<number>` for a Section, the number as
typed with its point as a hyphen (`s-4-02`). An explicit `{% #id %}` SHALL
win. An assigned id that a heading, list item or run-in paragraph elsewhere
names explicitly SHALL fail with `DUPLICATE_ID`, naming both lines. Headings
with and without literal numbers MAY be mixed.

Every reader of the source SHALL see the heading text without its literal
number: validation, the lowering, the read-back and round-trip oracles, the
PDF word check, the table of contents, the bookmark of a text
cross-reference, the bare cross-reference scan and `pull`. Each heading SHALL
be edited in place on its own source line, so source line numbers and line
endings SHALL be unchanged. A number at the start of a heading that is not
plain text at the very start, or is followed by another separator, SHALL be
left to validation, which SHALL refuse it with `DUPLICATE_HEADING_NUMBER`,
whose message SHALL name the form create reads; validation SHALL read a
Section number by the same rule as the literal reader, so a number the reader
would check is never kept as heading text. A wrong literal number SHALL be
reported as `HEADING_NUMBER_MISMATCH` even when the id its heading would take
is written elsewhere. Without
`heading-numbers: legal`, a literal number SHALL stay heading text and give
no id.

`pull` SHALL read a source with literal numbers: an unchanged build SHALL
pull with no change, and a source pulled after an edit SHALL hold its
headings without literal numbers and with their assigned ids written out,
and SHALL build the same document as the source with the literal numbers.

#### Scenario: [SDX-MDOC-LITNUM-01] a literal Article or Section number is checked, removed and gives the heading an id
- **GIVEN** a source with `heading-numbers: legal`, two Articles written `## ARTICLE I — Definitions` and `## ARTICLE II — Supply`, Sections written `### Section 1.01 Defined Terms.`, and an `{% xref to="s-2-01" /%}` with no id written by hand
- **WHEN** it is created
- **THEN** the certificate SHALL pass, its `word/document.xml` and package SHALL equal those of the same source with the numbers removed and the ids `art-1`, `s-1-01`, … written by hand, and the xref SHALL read "Section 2.01"
- **AND** each separator, the word in any case and CRLF line endings SHALL give the same result, an explicit id SHALL win, headings without numbers SHALL mix with them, and markup after the number and an ATX closing sequence SHALL be kept

#### Scenario: [SDX-MDOC-LITNUM-02] a literal that is not the computed number, or that cannot be read, fails closed
- **GIVEN** `### Section 1.03` where the heading is Section 1.02, a wrong Article numeral, Section numbers not written as the numbering writes them (`01.02`, `1.1`, `1.101` for Section 1.100), a number followed by a period after a Section number, an Article number followed by a hyphen or period with no space, a number inside bold, a number with no text after it, an assigned id written explicitly elsewhere, a wrong number after clauses placed directly under its Article, and a source without `heading-numbers`
- **WHEN** each is created
- **THEN** the wrong numbers SHALL fail with `HEADING_NUMBER_MISMATCH` naming the line, the typed and the computed number, the unreadable forms with `DUPLICATE_HEADING_NUMBER` naming the form create reads, and the taken id with `DUPLICATE_ID` naming both lines
- **AND** the Section after Article clauses SHALL fail with `SECTION_AFTER_ARTICLE_CLAUSES`, `Section 1.100` SHALL be read as the 100th Section, a regulation number SHALL stay heading text, and without the key a literal number SHALL stay heading text

#### Scenario: [SDX-MDOC-LITNUM-03] every reader of the source sees the heading text without its literal number
- **GIVEN** a source with literal numbers, a table of contents, a text cross-reference to an assigned id and a typed "Section 1.01" in the body
- **WHEN** it is created with the bare cross-reference warning, projected for the PDF word check and linted
- **THEN** the table of contents SHALL read "ARTICLE I Definitions" and "Section 1.01 Defined Terms.", the text cross-reference SHALL show the heading text alone, and the bare cross-reference scan SHALL report the body's "Section 1.01" and not the heading's
- **AND** the PDF word check SHALL expect each label once before its heading text, and the lint SHALL pass a matching source and fail a mismatched one with `HEADING_NUMBER_MISMATCH`

#### Scenario: [SDX-MDOC-LITNUM-04] pull reads a source with literal numbers and writes one that builds the same document
- **GIVEN** a build of a source with literal numbers
- **WHEN** it is pulled unchanged and with a heading's text edited
- **THEN** the unchanged build SHALL pull with no change
- **AND** the edit SHALL pull into a source holding the headings without numbers and with their ids, which SHALL build the same document as the source with the literal numbers and the edit

## MODIFIED Requirements

### Requirement: Numbered headings in created documents

With frontmatter `heading-numbers: legal`, `docx-markdoc create` SHALL
number each `##` heading `ARTICLE I`, `ARTICLE II`, … and each `###` heading
`Section <article>.<nn>`, through one abstract numbering definition whose
heading levels link to the Heading 1 and Heading 2 styles. The ordered
lists under a numbered heading SHALL be that definition's clause levels,
numbered `(a)`, `(i)`, `(A)` and restarting under each heading. An
`{% xref %}` SHALL be able to name a numbered heading or such a clause, and
its cached result SHALL be the number Word shows. The read-back, round-trip,
cross-reference and PDF checks SHALL hold the numbers to the source. A
source that Word would number differently from its markers SHALL fail
closed. Without the key, headings SHALL stay unnumbered.

#### Scenario: [SDX-MDOC-HEADNUM-01] heading-numbers legal numbers headings and the clause lists under them with one style-linked definition
- **GIVEN** a source with `heading-numbers: legal`, a list before the first heading, two `##` headings, `###` headings, nested ordered lists under them, a list continuing after a paragraph, and a bullet list
- **WHEN** the source is created
- **THEN** the certificate SHALL pass, and the read side SHALL label the headings `ARTICLE I`, `Section 1.01`, `ARTICLE II`, `Section 2.01` and the clauses `(a)`, `(b)`, `(i)`, `(A)`, `(c)`, with the earlier list numbered `1.` and the bullet kept
- **AND** the heading definition SHALL be `ARTICLE %1` upper Roman linked to Heading1, `Section %1.%2` decimal-zero with `w:isLgl` linked to Heading2, then `(%3)`, `(%4)`, `(%5)`, with no level text ending in a period
- **AND** the heading paragraphs SHALL carry no `w:numPr` of their own, and the Heading1 and Heading2 styles SHALL carry levels 0 and 1
- **AND** without the key, headings SHALL be unnumbered and a literal heading number SHALL stay text

#### Scenario: [SDX-MDOC-HEADNUM-02] cross-references to numbered headings and their clauses show the numbers Word shows and renumber with them
- **GIVEN** xrefs to Articles, Sections and clauses in both number forms
- **WHEN** the source is created
- **THEN** a heading SHALL show its label in both forms (`ARTICLE I`, `Section 1.01`), and a clause `Section 1.01(b)(i)(A)` in full and `(A)` as a paragraph number
- **AND** in Word 16.114, the after-update REF results of the recorded document SHALL equal the cached results, as recorded in `scripts/oracle/word/evidence/issue-1250-word-16.114.json`
- **AND** the read side's labels SHALL equal Word's list strings before and after a Section is inserted in Article II or Article I and after an Article is inserted, and Word's REF results after the insertion SHALL be the renumbered targets' new numbers

#### Scenario: [SDX-MDOC-HEADNUM-03] verification holds numbered headings and their references to the source
- **GIVEN** a source with numbered headings, and lowerings that number the Sections from 2 (projected consistently) or move a heading's bookmark to another heading
- **WHEN** each is verified
- **THEN** the source projection SHALL give each heading its label as generated text, each clause its `(a)`-style marker, and each heading bookmark its heading's text, with the same reference texts for LibreOffice
- **AND** the renumbered lowering SHALL pass the read-back but fail the round trip, and the moved bookmark SHALL fail the cross-reference check
- **AND** the PDF word check SHALL expect each heading label as two words and fail when a label is missing or wrong
- **AND** a real LibreOffice PDF of the source SHALL pass the PDF checks

#### Scenario: [SDX-MDOC-HEADNUM-04] heading numbering fails closed on sources Word would number differently
- **GIVEN** sources with an unknown `heading-numbers` value, a `###` before any `##`, a heading starting with a number other than the one it is given or with a number in a form create cannot read as its own, a list under a heading that neither starts at 1 nor continues the list before it under the same heading, a Section after clauses directly under its Article, a full-form xref to a clause directly under an Article, `format="section"` on a heading-numbered target, and an xref to the title
- **WHEN** each is created
- **THEN** creation SHALL fail with `UNSUPPORTED_CREATION_FRONTMATTER`, `HEADING_NUMBER_SKIPS_LEVEL`, `HEADING_NUMBER_MISMATCH`, `DUPLICATE_HEADING_NUMBER`, `HEADING_LIST_START`, `SECTION_AFTER_ARTICLE_CLAUSES`, `XREF_FULL_NUMBER_UNDER_ARTICLE`, `INVALID_CROSS_REFERENCE` or `XREF_TARGET_NOT_NUMBERED`, with the source line where it applies
- **AND** a paragraph-form xref to a clause directly under an Article SHALL show `(a)`, and a list continuing the previous list under the same heading SHALL be admitted
- **AND** an xref to an unnumbered heading SHALL name `heading-numbers: legal` in its message

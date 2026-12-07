## ADDED Requirements

### Requirement: Tab stops on created paragraph layout

The creation grammar SHALL admit a `tabs` attribute on `{% paragraph-layout %}`:
a quoted list of tab stops separated by commas, each stop written as a
position, an alignment and an optional leader separated by spaces. The
position SHALL be in inches from the left margin, one of `0.25` to `7.5` in
steps of `0.25`. The alignment SHALL be `left`, `center`, `right` or
`decimal`, and the leader `none` (the default), `dot`, `hyphen` or
`underscore`. Positions SHALL rise strictly from one stop to the next. Each
stop SHALL be written to the paragraph's own `w:pPr` as one `w:tab` of
`w:tabs`, in the order written. Its position SHALL be `w:pos` in twips, its
alignment `w:val`, and a leader other than `none` SHALL be `w:leader`. `tabs`
SHALL combine with every other attribute of the tag.

Inside a `{% paragraph-layout %}` paragraph, each TAB character (U+0009) of
the text SHALL become a tab run (`w:tab`) carrying the run formatting of
the text it sits in, so that a TAB inside `{% u %}` draws an underlined gap. A TAB outside a paragraph-layout paragraph SHALL be written as
before. A TAB that starts a source line of the tag (after other
indentation) or ends one (before trailing whitespace) SHALL fail with
`INVALID_PARAGRAPH_LAYOUT` and its line, since Markdown would strip it
without a trace; lines SHALL end at LF, CRLF or a lone CR. A TAB before the
closing tag on the same line, after the opening tag on its line, before a
hard break, or written as `&#9;` SHALL be kept. Whitespace beside a tag that
stands alone on its line is not text, and a line holding only whitespace is
a blank line between paragraphs; neither SHALL fail.

A `tabs` value that is not a quoted list of such stops SHALL fail with
`INVALID_PARAGRAPH_LAYOUT`. The message SHALL name the first stop at fault
and what is wrong with it, and repeat the attribute's hint. It SHALL also
give, where one applies, the inch value of a position that reads as twips
(`9360` is `6.5`) or the word for an OOXML value (`end` is `right`). `tab`
and `tabStops` SHALL fail with `UNSUPPORTED_CREATION_ATTRIBUTE`, naming
`tabs` and its hint.

A style profile's named paragraph style SHALL admit `tabs` in the same
syntax, refused with `INVALID_CREATION_PROFILE` when malformed. Its stops
SHALL be written in the style's `w:pPr`. A paragraph of the style that has
its own `tabs` SHALL carry only its own stops directly, adding them to the
style's.

The build SHALL verify tab stops wherever it verifies paragraph layout. The
read-back token of a paragraph's direct layout and the round-trip token
read straight from the source SHALL both list each stop as
`tab.<align>=<twips>`, followed by `/<leader>` when the stop has a leader.
For a paragraph that sets any direct layout or profile style, each token
SHALL end with `tabRuns=<count>` when the paragraph has tab runs (in the
source, TAB characters). The source oracle SHALL parse `tabs` with its own
code. The named-style check SHALL compare a style's stops with the profile.
A tab stop or tab run lost, changed or added SHALL fail the build with
`CREATION_VERIFICATION_FAILED`.

When a PDF is rendered, the required text SHALL take each side of a TAB in
the first and last paragraphs on its own. After the word alignment, the
word check SHALL accept a stretch of missing source words and extra PDF
words only when the source words spell the PDF text with a run of leader
characters allowed at the TABs their paragraph writes itself: beside either
word, on its own, across a line break, or not at all. The paragraph SHALL
be a paragraph-layout paragraph with a stop with a leader, and the run SHALL
be of that paragraph's leader characters. A leader at a TAB that starts or
ends a paragraph SHALL stay on that paragraph's side, apart from the
neighbouring paragraph's words, and on that paragraph's page; a word
without a footnote number SHALL still be printed whole, and a footnote
number SHALL be placed on the page of the PDF word that holds it. Every
other word SHALL be
compared as it is: a changed word beside a leader, a leader of another
character, a leader where a cross-reference copied a TAB, and punctuation
added to, dropped from or lengthened in any other paragraph SHALL fail. The
certificate's normalization SHALL say so.

The source oracle SHALL count as tab runs only the TABs a paragraph's own
inline text holds, not those a text cross-reference copies from its target.

`pull` SHALL write a TAB typed in a paragraph-layout paragraph as a TAB, and
as `&#9;` where it would start or end a source line or sit just inside an
emphasis delimiter. It
SHALL write a body paragraph added with its own tab stops, all of them in the
vocabulary, as a `{% paragraph-layout %}` whose `tabs` lists them. A TAB in
any other paragraph SHALL be reported as `PULL_UNEXPRESSIBLE_TEXT`, and a
changed tab stop, or a stop aligned `start` or `end`, as
`PULL_PARAGRAPH_FORMATTING` or `PULL_UNEXPRESSIBLE_TEXT`.

#### Scenario: [SDX-MDOC-PARATABS-01] paragraph-layout tabs write tab stops and tab runs, verified
- **GIVEN** an agreement holding an exhibit index (`indent-left="1.5" indent-hanging="1.5" tabs="1.5 left"`), a contents line (`tabs="0.5 left, 6.5 right dot"`) and a signature line (`tabs="3.5 left underscore"`) ending in a TAB before the closing tag
- **WHEN** the source is created
- **THEN** each paragraph SHALL carry its stops in `w:tabs` and each TAB SHALL be a `w:tab` run, with no other paragraph carrying stops
- **AND** the read-back, the round trip and the source oracle SHALL agree on each layout token, with tab stops and `tabRuns`, and the negative controls SHALL be detected
- **AND** every alignment and leader, a TAB inside bold, a TAB before a hard break and `&#9;` SHALL be written as stops and tab runs, the tab run inside bold being bold and one inside `{% u %}` underlined
- **AND** a paragraph with a TAB of its own and a text cross-reference to a tabbed heading SHALL count only its own TAB as a tab run, and pass
- **AND** `create --help` SHALL describe `tabs`, and SHALL not mention `front-list`

#### Scenario: [SDX-MDOC-PARATABS-02] tab stops place text where they say in a rendered page
- **GIVEN** an exhibit entry whose title wraps, a contents line with a dot leader and a page number, and the README's signature-line recipe followed by a paragraph
- **WHEN** the source is created and rendered to PDF with LibreOffice
- **THEN** the title SHALL start 1.5 inches right of the label, and its second line SHALL start under the title
- **AND** the page number SHALL end at the 6.5-inch right stop
- **AND** the signature line SHALL draw an underscore leader to the 3.5-inch stop, with the name and title on the lines below and the paragraph kept with the next
- **AND** a rendered document SHALL pass the PDF checks when a word runs past the first stop to a dotted one, a text cross-reference to a tabbed heading precedes a TAB, a footnote number sits on either side of a leader, and an ordinary paragraph holds the leader's character
- **AND** the PDF checks SHALL pass: the required text SHALL take each side of a TAB on its own, and the word check SHALL read a leader joined to the words around a TAB, on its own or across a line break, whichever stop the TAB reaches, at a paragraph's end too, failing for a changed word beside it, a leader of another character, a leader drawn where a cross-reference copied a TAB, and punctuation added to, dropped from or lengthened in an ordinary paragraph

#### Scenario: [SDX-MDOC-PARATABS-03] verification fails when a tab stop or tab run is lost
- **GIVEN** a lowering whose paragraph spec loses its tab stops, changes a leader, turns its tab run into a space, or turns it into a TAB character inside `w:t`
- **WHEN** the document is created
- **THEN** creation SHALL fail with `CREATION_VERIFICATION_FAILED`, through the read-back for a lost stop or tab and through the source round trip for a tab written as a character
- **AND** only a `w:tab` inside a WordprocessingML run SHALL count as a tab run

#### Scenario: [SDX-MDOC-PARATABS-04] a malformed tabs value or a TAB Markdown would drop fails closed
- **GIVEN** `tabs` values that are empty, missing an alignment, off the position list, in twips, with an OOXML alignment or leader, out of order or not quoted, and a TAB at the start or end of a block-form line
- **WHEN** the source is created
- **THEN** each SHALL fail with `INVALID_PARAGRAPH_LAYOUT`, naming what is wrong and the attribute's hint, and for a TAB its line
- **AND** `tab` and `tabStops` SHALL fail with `UNSUPPORTED_CREATION_ATTRIBUTE` naming `tabs`
- **AND** a TAB before the closing tag, after the opening tag, before a hard break or written as `&#9;` SHALL be kept, as SHALL whitespace beside a standalone tag line or on a blank line
- **AND** a trailing TAB before a lone CR SHALL fail as before LF
- **AND** a profile style's malformed `tabs` SHALL fail with `INVALID_CREATION_PROFILE`

#### Scenario: [SDX-MDOC-PARATABS-05] a named profile style carries tab stops a paragraph adds to
- **GIVEN** a profile style `Contents Line` with `tabs: "0.5 left, 6.5 right dot"`, one paragraph in it and one adding `tabs="1 left"`
- **WHEN** the source is created
- **THEN** the style SHALL carry both stops, the first paragraph none directly and the second only its own
- **AND** the named-style check SHALL pass, and SHALL fail when the style's leader is lost

#### Scenario: [SDX-MDOC-PARATABS-06] pull writes TABs and tab stops back as paragraph-layout
- **GIVEN** the agreement built, then edited in the DOCX
- **WHEN** a title is reworded, a TAB is added in a contents line, and a contents line and a signature line are copied as new paragraphs
- **THEN** `pull` SHALL write each change completely, the added paragraphs as `{% paragraph-layout %}` with their `tabs`, and the pulled source SHALL rebuild the edited layout
- **AND** a TAB typed at the start or end of a block-form line, after bold text, or at the end of a bold run, SHALL be written as `&#9;` and pull again with no change
- **AND** a bar tab, a `start` stop, a changed stop, and a TAB in a paragraph that is not a paragraph-layout SHALL be reported, not written

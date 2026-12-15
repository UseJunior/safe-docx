## ADDED Requirements

### Requirement: Ignorable x- tags in creation sources

`docx-markdoc create`, `validate --create` and `lintCreationSource` SHALL
accept, and never render, a tag whose name is `x-` or `X-`, an ASCII letter or
digit, then ASCII letters, digits, `-` or `_` (the rule of an `x-` frontmatter
key). Such a tag SHALL be accepted at block level and inline, in body
paragraphs, headings, list items, table cells, footnotes, note-to-draft
anchors and rationales. A self-closing tag `{% x-… /%}` SHALL render nothing
and its attributes SHALL not be checked beyond parsing as Markdoc. A paired
tag `{% x-… %}…{% /x-… %}` SHALL render its content as the same content
without the two markers. A tag whose name does not start `x-` (`{% xreff %}`)
SHALL fail as before.

The stripped source SHALL be the source with each ignorable tag's marker text
removed (a paired tag's opening and closing markers each removed), in source
order, and on the marker's own line:

- when only spaces or tabs follow the marker on its line, the spaces or tabs
  before it SHALL be removed too, and those after it SHALL stay;
- otherwise, when the marker starts its line or follows a space or tab (after
  the earlier removals), the spaces or tabs after it SHALL be removed too;
- otherwise only the marker SHALL be removed.

A line break inside a marker SHALL be kept. A run of lines left holding only
spaces or tabs where markers were removed SHALL be removed when a line that is
not blank stands on each side of it, and as many empty lines SHALL be added
after the smallest Markdown block holding the line before the run; a run next
to a blank line, the start or the end of the source, or after a line no block
holds SHALL be left as empty lines, and every run SHALL be left as empty lines
when the source with the runs removed would not read the same as the source
(below) while the source with them left empty would. The stripped source SHALL therefore have
the same number of lines as the source, and no empty paragraph SHALL be
written. The build SHALL be byte-identical to the build of the stripped
source. The tags SHALL be removed before every other reader of the source:
literal heading numbers, `auto-xref`, validation, the lowering (table of
contents, bookmarks), the read-back, round-trip, cross-reference and PDF word
checks, `--warn-on-bare-xref` and `pull`. Line numbers in messages SHALL be
those of the source as written for every block that does not hold a removed
run. A typed reference with a tag inside it SHALL be found by `auto-xref` and
`--warn-on-bare-xref` as the stripped text reads.

Inside a table, complete marker-only lines verified against the tokenizer
SHALL be cleared before the table parser checks the row lists. Their line
endings SHALL move to the end of the table, with original row lines retained for diagnostics. Paired markers on such lines SHALL balance
within the table. The following checks apply to the remaining source.

The remaining markers SHALL be removed only when the tags found in the source text are,
in order and on their lines, the ignorable tags Markdoc's tokenizer reads;
removing them changes no Markdoc parse error; and the stripped source reads
the same as the source with the tags set aside (its frontmatter, text, code,
other tags and their attributes, headings, list items, links, images, rules,
line breaks and inline formatting, with paragraph and list boundaries and
whitespace beside them not compared). Otherwise none SHALL be removed. An
unclosed or mismatched pair SHALL therefore fail as a Markdoc parse error; a
removal that would turn text into frontmatter or a link definition, or a tag
Markdoc reads inside a code fence, SHALL leave the tags in
the source, and each tag validation reaches SHALL fail with
`IGNORABLE_TAG_UNREAD`. A tag inside a code span, after a backslash escape or
in the frontmatter SHALL not be read as a tag.

`pull` SHALL plan on the stripped source, so a pulled source SHALL not hold
the tags. When a pulled source is written without tags the source held, pull
SHALL print one line `NOTE IGNORABLE_TAGS_NOT_CARRIED` with their count and
report it as `ignorableTagsDropped`; the notice SHALL change neither whether
the pull is complete nor its exit code.

#### Scenario: [SDX-MDOC-XTAG-01] the issue sample builds byte-identical to the source without its x- tags
- **GIVEN** the issue's sample with a block-level, an inline and a list-item `x-` tag
- **WHEN** it is created
- **THEN** the certificate SHALL pass and every DOCX part SHALL equal those of the build of the same source written without the tags, with no empty paragraph where the block tag stood
- **AND** the certificate SHALL record the hash of the source as given

#### Scenario: [SDX-MDOC-XTAG-02] the whitespace around a removed tag follows one rule and line numbers are kept
- **GIVEN** tags between words with and without spaces, at the start and end of lines, before a hard break, on lines of their own inside and between paragraphs, after a heading and inside a list item, side by side, paired, spanning a CRLF line break, with CRLF line endings and before an error
- **WHEN** they are removed
- **THEN** `word {% x-a /%} word` and `word {% x-a /%}word` SHALL read `word word`, `word{% x-a /%}word` SHALL read `wordword`, a hard break SHALL stay, a line of tags between two lines of text SHALL join them into one paragraph or list item, one between two quotes or before a `2.` list item SHALL be left empty, and each SHALL build exactly as its stripped source
- **AND** backticks in two headings SHALL stay text, and the error SHALL name its line in the source as written

#### Scenario: [SDX-MDOC-XTAG-03] x- tags are accepted everywhere text is and every reader of the source sets them aside
- **GIVEN** a source with literal heading numbers, auto-xref, a table of contents and tags in the title, headings, a typed reference, a footnote, a note-to-draft anchor and its rationale, list items, table cells and around blocks
- **WHEN** it is created in comments mode with `--warn-on-bare-xref`, projected for the PDF word check, lowered and validated
- **THEN** the build SHALL pass and equal, part for part, the build of the source written without the tags, the reference SHALL be linked, the footnote and contents SHALL read without them, and the source projection SHALL equal that of the stripped source
- **AND** `validate --create` SHALL exit 0, and without auto-xref the bare-reference scan SHALL report the typed reference on its own line

#### Scenario: [SDX-MDOC-XTAG-04] a paired x- tag keeps its content and a malformed or misspelled tag still fails
- **GIVEN** a paired tag around formatting and an xref, a tag with attributes of every kind, `{% xreff to="a" /%}` inline and at block level, `{% x-_a /%}`, an unclosed and a mismatched pair, an escaped tag, a tag in a code span and one in a code fence
- **WHEN** each is created
- **THEN** the paired content SHALL be kept, the attributes SHALL not be checked, `xreff` and `x-_a` SHALL fail as unsupported, and the unclosed and mismatched pairs SHALL fail as Markdoc parse errors
- **AND** a removal that would turn text into frontmatter or a link definition SHALL remove nothing and fail with `IGNORABLE_TAG_UNREAD`, the escaped and code-span tags SHALL stay text, and the fence SHALL leave every tag in place and fail with `IGNORABLE_TAG_UNREAD`

#### Scenario: [SDX-MDOC-XTAG-05] pull leaves the tags out of a pulled source and says so
- **GIVEN** a build of the issue's sample
- **WHEN** it is pulled unchanged and with a list item edited
- **THEN** the unchanged pull SHALL be complete with no change, and the edited pull SHALL be complete, its pulled source the stripped source with the edit, building as the sample with the edit
- **AND** `ignorableTagsDropped` SHALL be 3 and the report SHALL hold one `NOTE IGNORABLE_TAGS_NOT_CARRIED` line

#### Scenario: [SDX-MDOC-XTAG-06] create --help names the ignorable tag namespace
- **GIVEN** the creation grammar help
- **WHEN** it is printed
- **THEN** it SHALL name the self-closing and paired forms of an `x-` tag

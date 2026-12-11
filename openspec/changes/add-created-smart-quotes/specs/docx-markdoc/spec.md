## ADDED Requirements

### Requirement: Curly quotes in created documents

The creation style profile SHALL admit `typography`, an object whose only
key is `smartQuotes`, a boolean. Any other key or value, an explicit `null`
included, and a `typography` that is not an object, SHALL fail with
`INVALID_CREATION_PROFILE` before any output, in `create` and in
`validate --create` alike. A profile without `typography`, with an empty
`typography` or with `smartQuotes: false` SHALL build the same DOCX and
certificate (but for the hash of the profile file's bytes) as a profile
without the key, and the resolved profile SHALL
carry no `typography` unless it sets `smartQuotes: true`.

With `smartQuotes: true`, create SHALL turn each straight `"` and `'` in the
source's text into a curly quote: an opening one (`“`, `‘`) at the start of a
paragraph's text or after white space, `(`, `[`, `{`, a dash (`-`, U+2010 to
U+2015) or an opening curly quote, and a closing one (`”`, `’`) otherwise.
The character before a quote SHALL be the one the paragraph shows before it,
across bold, italic, `{% u %}`, `{% smallcaps %}` and `{% ntd %}` anchors; a
`{% fill %}` SHALL read as its brackets, a cross-reference as a word, a
footnote reference as nothing, a line break as white space, and the text of
a `{% tc %}` entry where it stands in its paragraph. It SHALL
apply to the text of the body, headings, list items, quotes, table cells,
footnotes, notes to draft and table-of-contents entries, and SHALL leave as
typed a curly quote the author typed, `{% literal %}` text, an
`{% esign-anchor %}` marker and every attribute and frontmatter value. It
SHALL run after `auto-xref` links the source's references and SHALL change
no character other than a straight quote, and SHALL reserve no character.

The source projection behind the round trip, the notes check and the PDF
word check SHALL read the curled text. A `smartQuotes` certificate check,
present when the profile sets `smartQuotes: true`, SHALL compare every body
and footnote paragraph of that projection with a projection without smart
quotes and one in which each quote the rule reads is marked: the same
length, each marked quote curled as the rule reads it from the character
before it in the curled paragraph (a word right after a cross-reference's
field; within the text of a `show="text"` cross-reference or a
table-of-contents entry, only its family), and every other character
unchanged. Its negative control SHALL write the first curled quote straight
and SHALL be detected. Under `smartQuotes` the notes check SHALL search for
a dropped note's text with curly and straight quotes alike, SHALL NOT report
a note's text with quotes where the document shows it, with these quotes or
others, and SHALL search for any other spelling of such text.

`pull` SHALL pull an unchanged smartQuotes build with no change. New text
typed in Word SHALL be written with each curly quote the rule would make at
that place in the edited paragraph as its straight quote and any other
character as typed, except in `{% literal %}` text and attribute values,
which SHALL be written as typed. A straight quote typed in Word outside them
SHALL be written in a `{% literal %}` of its own, so that the rebuild shows it
straight, and counted in the result's `straightQuotesKept` notice, which
SHALL NOT make the pull incomplete. A quote an
edit keeps whose character before it changes so that the rule would curl the
source's straight quote the other way SHALL be written as the curly quote the
edited DOCX shows.

#### Scenario: [SDX-MDOC-SMARTQ-01] smartQuotes curls the text by the rule, across inline markup and next to cross-references
- **GIVEN** a legal-numbered `auto-xref` source with the issue's repro, a title, a table, a footnote, a signer, a footer, a literal, a fill-in, typed curly quotes, a typed xref and linked references, and the profile `{"typography": {"smartQuotes": true}}`
- **WHEN** it is created
- **THEN** every check of the certificate, `smartQuotes` included, SHALL pass
- **AND** the body, title, table cells and footnote SHALL read with curly quotes by the rule, `Section 1.01’s` and `“Section 1.01”` SHALL keep their digits and words, `'90s` and `rock 'n' roll` SHALL read `‘90s` and `rock ‘n’ roll`, and the literal, the signer's name and the footer SHALL keep their straight quotes
- **AND** notes to draft SHALL curl in footnotes and in comments, with the notes check passing
- **AND** a `{% tc %}` entry SHALL curl where it stands in its paragraph and a quote right after a text cross-reference whose text ends in `(` SHALL close, with the check passing, and a backslash in a `{% tc %}` entry SHALL still fail

#### Scenario: [SDX-MDOC-SMARTQ-02] without smartQuotes the text is written as typed, and invalid values fail closed
- **GIVEN** the same source without `typography`, with `{}` and with `{"smartQuotes": false}`, and invalid values (`true`, `null`, an unknown key, `"yes"`, `null` for `smartQuotes`)
- **WHEN** each is created, and each invalid value is also linted
- **THEN** the three builds SHALL be byte-identical, with the same certificate (apart from `profileSha256` when the profile is read from a file, which hashes its bytes), straight quotes and no `smartQuotes` check
- **AND** every invalid value SHALL fail with `INVALID_CREATION_PROFILE`, and a source holding U+E000, typed or as an entity, SHALL build and pass under `smartQuotes`

#### Scenario: [SDX-MDOC-SMARTQ-03] verification catches quotes not curled by the rule
- **GIVEN** a smartQuotes build whose lowering writes one apostrophe straight, and projections with a quote left straight, turned the wrong way, or an attribute value curled
- **WHEN** the build is verified and the `smartQuotes` check reads each projection
- **THEN** the build SHALL fail the round trip, and the check SHALL report each projection's paragraph
- **AND** a dropped note repeating with straight quotes a phrase the document shows in `{% literal %}` SHALL NOT be reported as a leak, and the note's curled spelling or a mixed spelling planted in an attribute SHALL be found

#### Scenario: [SDX-MDOC-SMARTQ-04] pull writes the source back with straight quotes
- **GIVEN** a smartQuotes build
- **WHEN** it is pulled unchanged, with new text holding curly quotes the rule makes and one it would not, with a straight quote typed in Word, with the space before an opening quote deleted, with the quote before a nested quote replaced, and with an edit next to a linked reference
- **THEN** the unchanged build SHALL pull with no change, the new text SHALL land with straight quotes but for `’90s`, kept as typed, the opening quote after the deleted space and the nested quote SHALL be written curly, and the edit next to the reference SHALL keep the reference typed
- **AND** a straight quote typed in Word, in changed text, in new text, inside a one-word bold span and in a new paragraph, SHALL be written in a `{% literal %}`, rebuild straight and be counted in `straightQuotesKept`, with the pull complete

## ADDED Requirements

### Requirement: Notes to draft in created documents

The creation grammar SHALL admit an inline `{% ntd id="…" %}…{% /ntd %}`
anchor and top-level `{% rationale for="<id>" visibility="internal|external-facing" %}`
blocks that attach notes to it. A notes mode (`comments`, `footnotes` or
`none`) SHALL decide what the notes become; it SHALL be set by the
`create --notes` option or API option, else the `notes:` frontmatter key, else
`comments`. The anchor text SHALL stay in the body as ordinary text in every
mode. An internal note SHALL reach the DOCX only in comments mode with the
`--dangerously-include-internal-comments` opt-in, and every output's name
SHALL then end in ` - INTERNAL COMMENTS INCLUDED`. The certificate SHALL
verify the rendered notes and that the text of every note that is not
rendered appears in no part of the package, each with a negative control.
Text the source renders anyway SHALL not count as the text of a note that is
not rendered, so a note may quote it. An anchor MAY hold a cross-reference
(`{% xref /%}`), which SHALL stay a live REF field: a comment range SHALL
span the whole field and a footnote reference SHALL follow it.

#### Scenario: [SDX-MDOC-NTD-01] comments mode puts one comment over exactly the anchor and no internal text in the package
- **GIVEN** the issue repro: "The Provider will deliver the {% ntd id="term" %}Services within 30 days{% /ntd %}." with an external-facing rationale "Confirm the delivery period." and an internal rationale "Market range is 30 to 60 days."
- **WHEN** it is created in comments mode (the default)
- **THEN** the DOCX SHALL hold exactly one comment, whose range covers exactly "Services within 30 days", whose body is "Confirm the delivery period." and whose reference sits in the body
- **AND** the body paragraph SHALL read "The Provider will deliver the Services within 30 days."
- **AND** "Market range is 30 to 60 days." SHALL appear in no part of the package
- **AND** the certificate's notes check SHALL pass with its placement and leak negative controls detected

#### Scenario: [SDX-MDOC-NTD-02] footnotes mode puts one lead-in footnote after the anchor and drops internal notes
- **GIVEN** the issue repro
- **WHEN** it is created in footnotes mode
- **THEN** the DOCX SHALL hold no comment and exactly one footnote, whose reference follows "Services within 30 days" and whose text is "Note to Draft: Confirm the delivery period." with "Note to Draft:" bold
- **AND** "Market range is 30 to 60 days." SHALL appear in no part of the package
- **AND** a style profile with `noteLeadIn` "Drafting Note:" and `noteLeadInStyle` "italic" SHALL give that lead-in in italic, and `noteLeadIn` "" SHALL give the note text alone
- **AND** the footnote, round-trip and notes checks SHALL pass

#### Scenario: [SDX-MDOC-NTD-03] none mode strips every note and keeps the anchor text
- **GIVEN** the issue repro
- **WHEN** it is created in none mode
- **THEN** the DOCX SHALL hold no comment and no footnote, and the body paragraph SHALL read "The Provider will deliver the Services within 30 days."
- **AND** neither note's text SHALL appear in any part of the package

#### Scenario: [SDX-MDOC-NTD-04] the option overrides the frontmatter and comments is the default
- **GIVEN** the repro with frontmatter `notes: footnotes`, and the repro without the key
- **WHEN** each is created with and without a notes mode option
- **THEN** without the option the first SHALL build in footnotes mode and the second in comments mode
- **AND** with `--notes none` (or the API mode) both SHALL build in none mode
- **AND** a `notes:` value outside comments, footnotes and none, and a `--notes` value outside them, SHALL fail

#### Scenario: [SDX-MDOC-NTD-05] internal notes need the opt-in, only in comments mode, and are announced in the output names
- **GIVEN** the issue repro
- **WHEN** it is created in comments mode with `--dangerously-include-internal-comments`
- **THEN** the DOCX SHALL hold two comments over "Services within 30 days", the external one and then the internal one
- **AND** every output SHALL be named `<stem> - INTERNAL COMMENTS INCLUDED.<ext>` and the summary SHALL warn that internal notes are included
- **AND** the opt-in SHALL fail with `--notes footnotes`, `--notes none` and frontmatter `notes: footnotes`

#### Scenario: [SDX-MDOC-NTD-06] malformed notes fail closed
- **GIVEN** sources with a rationale whose `for` names no anchor, two anchors with one id, an anchor without a rationale, a rationale without `visibility`, with `visibility="Internal"`, with a misspelt `visibilty=` attribute, an anchor inside a fill-in and inside a footnote, an anchor holding a footnote reference, an anchor without text, a rationale inside a list item, an anchor with an attribute other than `id`, a transposed `fro=` attribute, a duplicate `visibility` (in either order) or `for` attribute, and an unclosed rationale (external-facing or internal)
- **WHEN** each is created, in each notes mode
- **THEN** creation SHALL fail before writing any output with `ORPHAN_RATIONALE`, `DUPLICATE_NTD_ID`, `NTD_WITHOUT_RATIONALE`, `INVALID_RATIONALE` (three times), `INVALID_NTD` (four times), `INVALID_RATIONALE`, `INVALID_NTD` and `INVALID_RATIONALE` respectively, and `INVALID_CREATION_MARKDOC` for the duplicate attributes and unclosed rationales, whose parser diagnostics are read before any note is classified or removed
- **AND** `create` on the command line SHALL refuse a duplicate `visibility` without printing the note and without writing any file
- **AND** in comments mode an anchor in a heading that a text cross-reference shows SHALL fail with `INVALID_NTD`, while footnotes and none modes build it
- **AND** an anchor in a nested list item whose parent (not itself) a text cross-reference shows SHALL build in comments mode
- **AND** an anchor with bold, italic, underline and small caps text, in a heading, a list item and a table cell, SHALL build

#### Scenario: [SDX-MDOC-NTD-07] metadata attributes are kept but never rendered
- **GIVEN** an external-facing rationale with `precedent="Acme MSA s.4"` and an internal one with `source="call notes"`
- **WHEN** the source is created in each mode
- **THEN** neither attribute value SHALL appear in any part of the package
- **AND** the certificate's notes check SHALL list the metadata attribute names `precedent` and `source`

#### Scenario: [SDX-MDOC-NTD-08] a leak of internal text fails the build
- **GIVEN** the issue repro and a lowering transform that appends the internal note's text to the body as a new paragraph, and one that turns the internal note into a second comment
- **WHEN** each is created in comments mode without the opt-in
- **THEN** creation SHALL fail with `CREATION_VERIFICATION_FAILED`, the notes check naming the leaked part (`word/document.xml`, `word/comments.xml`)
- **AND** neither the error message nor the certificate SHALL contain the internal note's text, including when the leak also fails the read-back checks and when it replaces a note footnote's text, whose diagnostics are then withheld
- **AND** a comment range moved within its paragraph onto the same text, even text holding U+2038, SHALL fail the placement check
- **AND** a comment range moved, with its reference, to an identical span in another paragraph SHALL fail the placement check
- **AND** one sentence of a two-sentence internal note leaked into the body, and an internal sentence leaked into an attribute value written with a character reference, SHALL each be named as a leak
- **AND** an author footnote with the same text as a note footnote SHALL not be taken for the note

#### Scenario: [SDX-MDOC-NTD-11] a dropped note may quote text the source renders and the rest of it is still searched
- **GIVEN** the clause "The Provider will perform the {% ntd id="term" %}Services within 30 days{% /ntd %} of the Effective Date." and an internal rationale "Client asked about this line: The Provider will perform the Services within 30 days of the Effective Date. Push for 45."
- **WHEN** it is created in comments, footnotes and none modes
- **THEN** each build SHALL pass, the notes check leaving the quoted sentence out of the leak search (`shownTexts` 1) and still searching the whole note and "Client asked about this line:" (`checkedTexts` 2), with its leak negative controls detected
- **AND** an internal note "<the clause> Push for 45 days and walk away at 60." whose unquoted sentence, or whole text, a lowering transform appends to the body SHALL fail with `CREATION_VERIFICATION_FAILED`, the notes check naming `word/document.xml`, and neither the error nor the certificate SHALL contain that sentence
- **AND** an internal note that is only the clause SHALL build, the certificate recording nothing searched (`checkedTexts` 0, `fullyShownNotes` 1) and its leak negative control as not applicable, and the CLI summary SHALL say that the note only quotes text the document shows
- **AND** a sentence that wraps the clause in internal words, and the clause in other letter case, SHALL be searched and found when leaked, while the clause typed with doubled spaces SHALL count as the clause
- **AND** a note quoting the frontmatter `title` or `header` SHALL count as quoting rendered text, while a note "legal" under `heading-numbers: legal`, a setting never written as text, SHALL be searched and found when leaked, as SHALL a note "PAGE of" under a `page-of-total` footer, whose page fields the DOCX shows as numbers
- **AND** a note quoting a body sentence without its author footnote's reference mark SHALL count as quoting rendered text
- **AND** one dropped note that is only the clause beside another with internal text SHALL run the leak negative controls
- **AND** an internal note whose first paragraph is only the clause and whose second is internal text SHALL pass with its leak negative controls detected
- **AND** an internal note quoting an external-facing note SHALL leave the quote out in comments and footnotes modes, and search it in none mode, where the external note is dropped too

#### Scenario: [SDX-MDOC-NTD-12] edge whitespace of an anchor stays in the body outside the note range
- **GIVEN** "The Buyer shall pay the Purchase Price, in cash." with "the Purchase Price," anchored with a trailing space, with a leading space, and with both, and an external-facing rationale "Confirm the amount."
- **WHEN** each is created in comments, footnotes and none modes
- **THEN** each build SHALL pass and the body paragraph SHALL read "The Buyer shall pay the Purchase Price, in cash."
- **AND** in comments mode the one comment's body SHALL be "Confirm the amount." and its range SHALL start right after "The Buyer shall pay " and end right after "the Purchase Price,", the comment reference following the range end, and the source projection SHALL place the anchor on the same span
- **AND** in footnotes mode the note footnote's reference SHALL follow "the Purchase Price," directly, before the space
- **AND** edge whitespace inside underline or bold formatting, and a soft break, SHALL stay in the body with their formatting outside the range
- **AND** an anchor whose trailing space ends a heading or list item with a `{% #id %}` annotation SHALL read, in every mode, as the same heading or item without notes does, the space before the annotation dropped
- **AND** a comment range widened over the space SHALL still fail the placement check

#### Scenario: [SDX-MDOC-NTD-13] an anchor nested inside another anchor gets its own note range
- **GIVEN** "The Provider is Sample Provider LLC, a [Delaware] limited liability company." with "Sample Provider LLC, a [Delaware] limited liability company" anchored as `outer`, "[Delaware]" anchored inside it as `inner`, and an external-facing rationale on each
- **WHEN** it is created in comments, footnotes and none modes
- **THEN** each build SHALL pass and the body paragraph SHALL read as the source without notes
- **AND** in comments mode the outer comment SHALL cover the whole phrase and the inner comment exactly "[Delaware]", the ranges overlapping, each reference following its own range end, and the source projection SHALL place both anchors on the same spans
- **AND** in footnotes mode the inner note's reference SHALL follow "[Delaware]" and the outer note's reference SHALL follow "limited liability company"
- **AND** anchors nested three deep, anchors sharing both boundaries, and edge whitespace at the start or end of either anchor SHALL build with each range on its own trimmed text
- **AND** a source with nested anchors SHALL still be refused by `pull`
- **AND** the outer comment expected over only the inner text SHALL fail the placement check

#### Scenario: [SDX-MDOC-NTD-14] a cross-reference inside an anchor stays a live field under the note
- **GIVEN** "Text as adjusted under Section 1.01 here." with "as adjusted under" and an `{% xref %}` to Section 1.01 anchored as `n1`, once for each of the default number, `number="bare"` and `number="relative"`, with an external-facing rationale and with an internal one
- **WHEN** each is created in comments, footnotes and none modes
- **THEN** each build SHALL pass, the paragraph SHALL read with the field's number, and the paragraph SHALL hold one REF field with that style's switches
- **AND** in comments mode the comment range SHALL open before the field's begin character and close after its end character, with the reference after the range and the comment covering "as adjusted under" and the number
- **AND** in footnotes mode the footnote reference SHALL follow the field's end character, and in none mode and for the internal note the field SHALL stay as plain body text
- **AND** an anchor holding only a reference, edge whitespace around one, a bold reference, a text reference (`show="text"`), a relative clause number in a list item, and a bare reference inside a nested anchor SHALL build in every mode, each range or footnote reference on its own trimmed text with the field's number
- **AND** a comment range closed before the field, a range start moved inside the field (which reads back at the same text offset), and a source projection that does not place the anchor's cross-reference, even when the same reference appears earlier in the paragraph or its number is projected over the same literal text inside the anchor (in comments and footnotes modes), SHALL each fail the placement check, and the PDF render copy SHALL keep the comment range around a bare field's cached result

#### Scenario: [SDX-MDOC-NTD-09] pull refuses a source with notes and leaves it untouched
- **GIVEN** a created document whose source holds notes, edited in Word
- **WHEN** `pull` runs on it, with and without `--apply`
- **THEN** it SHALL fail with `PULL_NOTES_UNSUPPORTED`, and the source SHALL be unchanged and no pulled source or pull record SHALL be written
- **AND** the refusal SHALL come before the certificate is read, so it is the same with no certificate beside the edited DOCX

#### Scenario: [SDX-MDOC-NTD-10] docx-core comment ranges cover a span of a body paragraph
- **GIVEN** a DocumentSpec whose body paragraph holds a `commentRange` start with two notes, text runs and the matching end
- **WHEN** it is generated
- **THEN** each note SHALL be one comment whose `w:commentRangeStart` precedes the span's first run and whose `w:commentRangeEnd` and reference run follow its last, with ids from the sequence bookmarks share
- **AND** with drafting notes disabled the paragraph SHALL hold no comment markers and no comments part
- **AND** a range in a footnote or header, an unpaired edge, an edge opened twice and a start without notes SHALL fail spec validation

## MODIFIED Requirements

### Requirement: Verified creation output

Every creation SHALL verify its own output and SHALL publish no output when
any verification fails.

#### Scenario: [SDX-MDOC-CREATE-08] read-back, footer and determinism checks have negative controls
- **GIVEN** a source that uses every construct in the grammar
- **WHEN** it is created
- **THEN** the paragraph text read back from the DOCX bytes SHALL equal the plain-text projection of the lowered DocumentSpec, and the comparator SHALL reject a one-character perturbation of that projection
- **AND** the footer inventory SHALL equal its projection, and the comparator SHALL reject a perturbed footer
- **AND** a second compilation SHALL be byte-identical
- **AND** the certificate SHALL record the source, profile and output SHA-256 and every check outcome

#### Scenario: [SDX-MDOC-CREATE-09] a created document is a brownfield source
- **GIVEN** a created document
- **WHEN** it is imported with `docx-markdoc import` and a body paragraph is changed with a `change` block
- **THEN** every body paragraph SHALL be anchored and compilation SHALL produce a redline whose only revision is that change

#### Scenario: [SDX-MDOC-CREATE-10] the CLI writes docx, text mirror and certificate, and the PDF check is honest
- **GIVEN** the `create` command with an existing output directory
- **WHEN** it runs without `--replace` against existing outputs, including a stale PDF
- **THEN** it SHALL refuse and leave the existing files unchanged
- **AND** a failure while publishing SHALL leave every existing output byte-identical, and a file appearing at an output path during the build SHALL never be overwritten without `--replace`
- **AND** with `--replace` a stale artifact the build does not produce SHALL be removed
- **AND** an output that aliases an input through a symlinked directory or a hard link SHALL be refused
- **AND** a second run publishing to the same output directory and stem while one is active SHALL fail with `CREATION_LOCKED`, leaving the first run's outputs intact
- **AND** a rollback SHALL remove an output only if, when checked, its inode is that of the file this run staged, so a file another writer placed there earlier is kept, and an original that cannot be restored SHALL be kept in a named recovery directory rather than deleted
- **AND** a lock whose initialization fails SHALL be closed and removed, so the stem can be retried at once
- **AND** a successful run SHALL write `<stem>.docx`, `<stem>.txt` from the read-back, and `<stem>.verification.json`
- **AND** without PDF options or with only `--no-pdf`, the CLI SHALL skip PDF tool discovery and rendering and record `pdf.status` as `skipped`
- **AND** when rendering is skipped, a page-numbered table of contents SHALL retain its fields with empty cached numbers and report `TOC_PAGE_NUMBERS_NOT_CACHED`
- **AND** only `--pdf`, `--require-pdf` or an explicit `--pdf-words` mode SHALL request rendering and PDF verification
- **AND** a PDF request combined with `--no-pdf` SHALL be a usage error
- **AND** when rendering was requested and LibreOffice or `pdftotext` is unavailable, the PDF check SHALL be recorded as `not_run` and `--require-pdf` SHALL make that a failure

#### Scenario: [SDX-MDOC-CREATE-11] the created DOCX re-imports to the source text, with negative controls
- **GIVEN** a source that uses every construct in the grammar
- **WHEN** it is created
- **THEN** the body and footer paragraphs of the DOCX re-imported through `docx-markdoc import` SHALL equal, after Unicode NFC and whitespace collapsing only, plain text read from the original Markdoc without the lowering or the DocumentSpec
- **AND** a deleted word, paragraph, table cell and footer text SHALL each be detected as negative controls
- **AND** a lowering that drops a paragraph, word, table cell or footer text from both the DocumentSpec and its projection SHALL fail this check while the read-back check passes, and the certificate SHALL record each mismatch with its source line and the missing and extra word spans

#### Scenario: [SDX-MDOC-CREATE-12] the PDF text layer matches the source word for word
- **GIVEN** a rendered PDF that passed the required-text check
- **WHEN** its text layer is aligned word by word with the source text
- **THEN** a missing source word SHALL fail with `CREATION_PDF_WORDS_MISMATCH`, including a word that also appears in a footer or next to a repeated copy of itself
- **AND** generated list labels SHALL be expected words computed from the grammar's numbering, so a generated label cannot stand in for a deleted literal one
- **AND** each page SHALL begin with exactly its section's effective footer text and its own page number, so a missing, wrong-section or misnumbered footer fails and a numeric footer cannot hide a missing body number
- **AND** a table header row SHALL be accepted again only at the top of a page where that table continues
- **AND** any other extra word SHALL fail, and texts too different to align SHALL fail rather than pass
- **AND** a justified line that LibreOffice exported without space glyphs (read back as one token) SHALL match only when that token spells, character for character, a run of two or more consecutive source words and that is its one reading which the `pdftotext -layout` text of the same page shows, spaced, more often than the raw text does, with one such surplus occurrence for each token split into it; a word dropped from, added to or moved within that line SHALL still fail unless the page's layout text shows the source reading in a place the raw text does not
- **AND** a source word holding a dash that LibreOffice wrapped right after the dash (read back as tokens that each end their raw line with a dash, then the token that starts the next line), or right before an opening parenthesis or bracket (the next token starting with "(" or "["), or right after an opening quotation mark (a token that is only a straight or curly opening quotation mark), SHALL match only when no piece but the last is followed by a space before its raw line ends, and those tokens are consecutive in one page's body, or across one page break as the last word of a page's body and the first word of the next page's body (past that page's footer region, with no repeated table header there, for a source word that holds no footnote number and neither starts nor ends a section or the document, which the repeated comparison must match the joined word to, the joined word counting on the page where it starts), the alignment placed none of them, and within that stretch of the alignment it left missing a source word that is exactly their concatenation, each missing word used once; a stray dash, a dash followed by a space on its line, a joined form that differs from the source word, and a wrap whose fragment the alignment matched to a neighbouring source word spelled the same SHALL still fail
- **AND** a raw line holding a word with a letter or digit whose glyphs without a letter or digit (a fallback-font glyph such as `➔`) `pdftotext -raw` read at its end SHALL be compared with each of those glyphs among the line's other words by the centre of its own box from `pdftotext -raw -bbox`, keeping any space at either end, and listed in `knownGenerated.movedGlyphs`, in body text, footnote text and lines holding the same words; such a line SHALL fail when a glyph is changed, missing or extra, when its box stands elsewhere than the source puts it, and when a moved token holds a letter or digit; a glyph without a box of its own, outside the height every other word of the line spans by its own box (or beside words whose own middles fall outside it), or overlapping a word or another such glyph (by more than 0.5 pt or half the narrower box, or at the same left edge), or landing less than an eighth of the taller box beside it from a neighbour, or a line whose words do not run left to right, SHALL be compared as read, except that a line whose glyph boxes show another order than the raw text on the row of its last other word (a glyph before that word, trailing glyphs in the other order, a glyph against the token before it with no space's gap, a glyph whose vertical middle lies outside the height all the line's words span, a glyph whose box covers a word of another line, a glyph nearer the row of another line reaching it than its own, a glyph whose gap on its row holds another line's word, or a glyph against another line's word with no space's gap) but cannot be placed SHALL fail and be listed in `unplacedGlyphs`; and the line's other words SHALL keep their order, and so SHALL every line when the boxes do not match the raw words
- **AND** real LibreOffice PDFs of every construct, a table whose cells wrap, a table spanning pages, inherited and unlinked section footers, and a numeric footer SHALL pass

#### Scenario: [SDX-MDOC-CREATE-13] a failed verification leaves a mismatch report and publishes nothing
- **GIVEN** a build whose verification finds a mismatch
- **WHEN** it fails
- **THEN** it SHALL publish nothing and leave every existing output, including `<stem>.verification.json`, byte-identical
- **AND** it SHALL write `<stem>.failed-verification.json` with the failing checks and mismatches, and the error SHALL name that path or say why it could not be written
- **AND** the next successful build SHALL remove the report

#### Scenario: [SDX-MDOC-CREATE-14] --replace rebuilds only the DOCX the last build certified
- **GIVEN** an output directory whose `<stem>.docx` may have been edited after the last build
- **WHEN** `create` runs with `--replace`
- **THEN** it SHALL rebuild only when the DOCX's SHA-256 equals the `docxSha256` of a passing `<stem>.verification.json`
- **AND** an edited DOCX, or one whose certificate is missing, unreadable, failed or has no fingerprint, SHALL be refused with `CREATION_OUTPUT_EDITED`, leaving every file unchanged
- **AND** a DOCX edited or appearing during the build SHALL be caught at publication and the publication rolled back
- **AND** with `--dangerously-overwrite-edited-docx` the build SHALL proceed and keep the exact displaced bytes in a named `.<stem>.create-overwritten-…` directory, and a publication failure SHALL restore the edited DOCX in place

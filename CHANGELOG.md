# Changelog

## Unreleased

## 0.32.1

**Upgrade if you read the list of changes** from the MCP tool
`extract_revisions` or the library function `extractRevisions`. The list can be
wrong in 0.32.0 and in every earlier version we tested, back to 0.1.1. Only the
list is wrong, not the document it was read from.

- **A paragraph that stays could be listed as removed.** This happens in lists
  of SafeDocx's own redlines, whenever a paragraph was deleted after one that
  stays (since 0.21.2; in the libraries since 0.20.1), and in documents edited
  in Word. (#2166)
- **The first half of a split paragraph could be listed as new text.** This
  needs changes tracked in Word or another editor. (#2170)
- **Inserted words could be listed out of order** when another reviewer had
  deleted some of them. This too needs changes tracked in Word or another
  editor. (#2171)
- **If your code reads the list:** a paragraph break that was added or removed
  between two paragraphs that stay is now an `INSERTION` or a `DELETION` with an
  empty text. (#2166, #2170)

Two faults in documents are fixed too:

- **A redline could be a file that Word refuses** when two footnotes or endnotes
  swap places inside one paragraph: it cited one note twice. If one of them
  holds a link, a bookmark or a field, the comparison is now refused instead.
  (#2183, #2186)
- **A clean copy could keep the text of a deleted endnote in its file.** Word
  did not show it. Accepting or rejecting changes now removes it, as it already
  did for footnotes. (#2173)

Also good to know:

- **Comparison gives a redline in more cases.** `compare_documents` no longer
  refuses one when its list of what it cannot show names every difference.
  (#2160)
- **Accept or reject all changes in Word or in SafeDocx, not in LibreOffice**,
  as before. LibreOffice reads fewer redlines wrongly now, but still some.
  (#2116)
- **New library method:** `DocxDocument.deleteParagraphs` deletes several
  paragraphs together. Bookmarks then end up where Accept All puts them.
  (#2138)

- `extract_revisions` and `extractRevisions` no longer list a paragraph as
  removed when it stays. A redline that deletes a paragraph can mark the end of
  the one before it as deleted, and that one was then listed with an empty
  `after_text`. An unchanged paragraph is now not listed, and one with an edit
  of its own shows its new text. The same went wrong for kept words in a link
  beside deleted text. Where two paragraphs are joined, `after_text` is the
  text of the two together, and `revisions` has a `DELETION` with an empty text
  for the break. (#2166)
- `extract_revisions` and `extractRevisions` no longer list the first part of a
  split paragraph as new text. `before_text` is now the text of the whole
  paragraph, and `revisions` has an `INSERTION` with an empty text for the new
  break. Old words in a link beside inserted ones are no longer listed as new
  either. (#2170)
- `extract_revisions` and `extractRevisions` give the text of an insertion in
  the right order when somebody else deleted words in it. `A B C` with ` B`
  deleted was listed as `A C B`. (#2171)
- **Fix** — accepting or rejecting changes removes an endnote when its last
  reference goes, as it already did for a footnote. Before, a clean copy made by
  accepting a tracked deletion still had the text of the paragraph's endnotes in
  its file. Word did not show it. An untracked deletion still leaves the text of
  the paragraph's notes in the file (#2185). (#2173)
- **Fix** — LibreOffice no longer loses a text box on Reject All where the
  redline replaces it with text. It dropped the deleted box, words included, if
  inserted text followed it in the paragraph and a paragraph break there was
  inserted too. The redline now has a deleted text box, or another drawing that
  is not in line with the text, after the inserted text that directly follows
  it. Accept All and Reject All give the same content as before. If a bookmark
  or a comment mark stands between the two, the order stays as it was. (#2116)
- **Fix** — Reject All no longer leaves an empty paragraph where a redline
  inserts the last paragraph of a document, table cell, header, footer, note or
  text box. Neither Word nor LibreOffice can remove the last paragraph mark
  there, but the redline tracked that mark as inserted. It now tracks the
  paragraph mark before the inserted text instead, and Reject All gives the
  original paragraph its own style, numbering, alignment and spacing back.
  Except at the end of the document, where Word ignores it, it also gives back
  the formatting of the paragraph mark, which a list number and text typed
  after it take. If
  the new paragraphs replace the last one, the old text is struck in the same
  paragraph as the first new one. The same is done for paragraphs inserted
  directly before a table that stays, where only LibreOffice left the empty
  paragraph. If a table is inserted just before the new last paragraph, or a
  section ends there, the redline is written as before. So is one where the
  document's new last paragraph has another style, numbering, alignment or
  spacing, because Word does not always give the original paragraph its own
  back there. (#2116)
- **Fix** — `extractRevisions` and the `extract_revisions` tool no longer show a
  format change of an empty new paragraph as a change of the words before it.
  (#2116)
- **Fix** — a redline no longer tracks `_GoBack`, the hidden bookmark that Word
  writes where somebody last typed. If only one document had it, or it stood in
  another place, the redline had a deletion or an insertion without any text,
  and LibreOffice then dropped an empty paragraph on Accept All or Reject All.
  The redline now leaves this bookmark out. If a field or a link in either
  document leads to it, it is compared like any other bookmark. (#2116)
- **Fix** — a redline can be read in LibreOffice where a cross-reference shows
  another number. LibreOffice read "Clause 9.1.3" changed to "Clause 7.1.3" as
  "Clause 9.1.37.1.3", with no tracked change, because the old and the new
  number stood in one field. If no word of the shown result stays, the redline
  now deletes the whole old field and inserts the whole new one, for
  cross-references, sequence numbers, document properties, merge fields and
  formulas. The same words are struck and added as before, and Word reads both
  forms alike. LibreOffice still joins the two texts where the change stays
  inside the field: in a result that keeps a word, such as "Section 4.2"
  changed to "Section 4.3", in a field stored as one element (`w:fldSimple`),
  and in one with another field, a bookmark or a comment in its result. A page
  number also stays inside its field, as Word writes it. (#2116)
- **Fix** — a redline no longer cites a footnote or an endnote twice when two
  notes swap places inside one paragraph. Word refuses such a file. If one of
  them holds a link, a bookmark or a field, the comparison is now refused
  instead. (#2183, #2186)
- **Fix** — a changed page reference in an ordinary paragraph is no longer
  ignored when a text box in that paragraph holds a contents entry. Accept All
  kept the old page number. (#2116)
- **Fix** — a redline uses one id for each style. Word and other editors can
  write another id for the same style, for example after a save in another
  interface language: `Sisluet1` in one document and `TOC1` in the other, both
  named "toc 1". Deleted text then referred to styles that the redline does not
  define, and after Reject All tables of contents, links and captions lost their
  formatting. The different id was also tracked as a format change, and
  `unrepresentedChanges` listed the style as removed and added. Styles with the
  same type and name are now the same style. If a style that only the original
  has shares its id with something else in the revised document, it gets a new
  id in the redline, such as `Clause_original`. (#2156)
- **Fix** — a redline defines the styles that its deleted text and its old
  formatting use, unless the revised document has no styles part. If only the
  original had a style, the redline named it without defining it, and after
  Reject All the text lost its formatting and its list numbers. The redline now
  has a copy of such a style, with the styles it is based on and its list; a
  bullet that is a picture becomes text. The styles and lists of the revised
  document do not change. The style is still listed as removed in
  `unrepresentedChanges`, because Accept All leaves its definition in the
  document. LibreOffice also reads such redlines better: in a public contract
  of 1,271 paragraphs it left 41 empty paragraphs too many after Accept All,
  and now leaves 4. (#2156, #2116)
- A comparison shows a comment as unchanged when only its number, paragraph
  ids, style ids, relationship ids or division into runs differ. Before, one
  new comment near the top of a draft made every later comment appear as
  deleted and added again. A comment with another text, author, date or
  initials is still a changed comment, and so is a reply that now answers
  another comment. A comment whose picture was replaced under the same id is now
  shown as changed; before, the old picture was lost. A comment that was
  resolved or opened again is now listed in `unrepresentedChanges` (scope
  `comment`, with the new field `resolved`) and in the warnings, because Word
  cannot track that; before, nothing said so. (#2150)
- **Fix** — `compare_documents`, `--revision-fidelity` and `revisionFidelity`
  no longer refuse a redline when the list of what it cannot show names every
  difference. This covers a header or footer whose words the list quotes, the
  properties of a content control, and a footnote separator that holds no
  words. Anything the list does not name is still refused, such as a picture
  in an added footer, a changed field or a changed data binding. For a content
  control, the new field `contentControl.properties` and the warning say which
  properties differ. A later section that shows a footer of its own now gets
  its own entry, also when it reads like an earlier one. (#2160)
- `insert_paragraph` and `DocxDocument.insertParagraph` no longer copy pending
  changes from the paragraph they take the formatting from. With tracking off,
  the new paragraph used to carry another author's deletion, move, insertion or
  formatting change, so Accept All could treat it as deleted. With tracking on,
  an insert beside a deleted or moved paragraph was refused. (#2065)
- A tracked `insert_paragraph` beside a paragraph whose mark holds an empty
  `w:rPr` works. It used to be refused with `REVISION_FIDELITY_VIOLATION`.
  (#2063)
- Comparison no longer joins a paragraph to the next on Reject All when only the
  saved earlier formatting of its mark (`w:rPrChange`) says the mark was
  inserted. Word keeps two paragraphs, and `docx-core` already did. (#2142)
- A tracked replacement or deletion of text keeps an optional or no-break
  hyphen or a `w:cr` whose formatting differs from the text around it, so
  Reject All can bring it back. `replace_text` used to refuse such an edit with
  `REVISION_FIDELITY_VIOLATION`. Alignment tabs, page numbers and date parts
  are kept too; for these the edit went through and Reject All lost them.
  (#2064)
- Emptying a paragraph that also holds a pending deletion keeps the paragraph,
  with tracking on or off, as Word does. With tracking on, `replace_text` used
  to refuse it with `REVISION_FIDELITY_VIOLATION`. Rejecting the pending
  deletion still brings its text back. (#2140)
- Saving a clean copy, or accepting or rejecting changes, keeps a footnote that
  the text already did not refer to. Before, almost any edit removed it without
  a warning. A footnote is removed only with its last reference. (#2002)
- Accepting or rejecting changes now removes a footnote whose only reference was
  in moved text that goes away, as it does for deleted text. (#1918)
- `compile` and the new `DocxDocument.deleteParagraphs` delete several paragraphs
  together, so a bookmark ends up in the same place in the clean copy as after
  Accept All. `compile` no longer refuses to delete every paragraph that a
  header or footer bookmark covers, or a paragraph together with a bookmarked
  one that has to stay. (#2138)
- Accept All keeps a permission or a comment range whole when the last paragraph
  that holds one of its ends goes, and removes one that lies in a deleted
  paragraph. A comment on a deleted paragraph no longer leaves the paragraph's
  bookmark behind, and a bookmark that ends between two paragraphs no longer
  comes out with its end before its start. (#2138)

## 0.32.0

**Upgrade if you compare documents that have headers or footers.** 0.30.0 and
0.31.0 can miss a wording change there: the redline shows only the new text,
and Reject All does not bring back the old one. The MCP server refused such a
redline; the library and the command line gave it with a warning that did not
quote the words.

- **To check a redline you already have:** compare the two documents again
  with 0.32.0. (#2124)
- **Node.js 20.16 or later is required.** Upgrade Node first. Avoid Node 21,
  and Node 22 before 22.3. (#2117, #2125)
- **Joined paragraphs look different after Accept All or Reject All:** the text
  takes the formatting of the second paragraph, as in Word. SafeDocx used to
  keep the first paragraph's. (#2059)
- **Some TypeScript names are gone:** three move settings, one warning kind and
  two functions, none of which had a use. The breaking changes below name
  them. (#2118, #2059)
- **Accept or reject all changes in Word or in SafeDocx, not in LibreOffice**,
  as before. LibreOffice reads some redlines wrongly. The redline itself is
  right. (#2116)

- **Breaking change** — `@usejunior/safe-docx`, `@usejunior/docx-mcp`,
  `@usejunior/docx-markdoc` and the desktop bundle now require Node.js 20.16
  or later. They declared Node 18 or 20.0, but the comparison code they use
  already required 20.16. If you use an older version, upgrade Node first.
  Avoid Node 21, and Node 22 before 22.3: comparison runs there, but its time
  budget and its limit on XML nesting depth do not work. (#2117, #2125)
- **Breaking change** — `MoveDetectionSettings` and
  `DEFAULT_MOVE_DETECTION_SETTINGS` in `@usejunior/docx-core` no longer have
  `moveSimilarityThreshold`, `moveMinimumWordCount` and
  `caseInsensitiveMove`, and `ComparisonDegradationKind` in
  `@usejunior/docx-compare` and `@usejunior/safe-docx/compare` no longer has
  `fuzzyMoveCandidatesCapped`. They had no effect, because only unchanged
  content is tracked as a move. Delete code that names them. To turn move
  tracking off, pass `detectMoves: false` to `compareDocuments`. Comparison
  results do not change. (#2118)
- **Breaking change** — Accept All and Reject All give a joined paragraph the
  formatting of the second paragraph, as Word does. When a paragraph mark is
  removed and some of the paragraph's text stays, that text joins the next
  paragraph; SafeDocx used to keep the first paragraph's formatting, as
  LibreOffice does. The same holds when only one author's changes are accepted
  or rejected: another author's pending formatting changes to the first
  paragraph then go with its mark.
  `@usejunior/docx-core` no longer exports `retainLeadingParagraphFormatting`
  and `isEmptyParagraphFormattingRun`, which nothing uses any more. (#2059)
- **Fix** — a redline no longer misses a wording change in a header or footer
  because something else there differs too, such as a picture's internal
  number, how a field is stored or a link's address. The redline showed only
  the new text, and Reject All did not bring back the old one. 0.30.0 and
  0.31.0 have this problem. Where the words still cannot be tracked, the
  `header` or `footer` entry in `unrepresentedChanges` now gives both texts in
  `wording`, and the warning quotes them. If only a link's address changed,
  `linkAddresses` gives both addresses, and `compare_documents` and
  `revisionFidelity` no longer refuse the redline for it. (#2124)
- **Fix (Linux)** — when LibreOffice hangs while `@usejunior/docx-markdoc`
  creates a PDF, the standard `soffice` launcher is now asked to stop its
  working process at the 60-second limit. That process used to stay behind,
  using a processor core. (#2130)
- Reject All of an inserted paragraph no longer changes the formatting of
  an empty paragraph after it, as in Word. `insert_paragraph` before such a
  paragraph works with tracking on; before, it could be refused with
  `REVISION_FIDELITY_VIOLATION`. Comparison no longer warns about this
  formatting. (#2058)
- After Reject All, a redline keeps the reply to a comment whose reference
  only changed its format, or shared a run with deleted text. SafeDocx lost
  the reply, and Word showed the first comment twice. Accept All was right.
  Still affected: a comment inside a link or another field that was
  replaced, and one whose reference moved within its paragraph (#2133).
  (#2112)
- `@usejunior/docx-core` exports `applyCheckedEdit`. It makes an edit on a
  copy of the document as tracked changes, checks that Reject All gives
  the document as it was and Accept All gives the same edit made without
  tracking, and returns the copy. A failed check throws
  `RevisionFidelityViolation`. `DocxDocument.replaceText` and
  `replaceTextAtRange` take a revision context, so a body edit can be
  tracked. (#1956)
- `batch_edit` applies a batch as one change to the document. An edit from
  another call can no longer land between its steps. (#1956)
- The check on a tracked edit reads bookmarks and comments. An edit is
  refused with `REVISION_FIDELITY_VIOLATION` when Reject All would not put
  one back in its paragraph, or when Accept All would lose or move one that
  the same edit without tracking keeps. `assertRevisionFidelity` does this
  by default; `checkAnchors: false` turns it off. `untrackedCommentMarks:
  true`, for a comment deletion, leaves comment marks out of the Reject All
  comparison. (#1961)
- `docx-markdoc compile` writes each edit as tracked changes itself. It no
  longer compares the whole source with the whole result, except for a new
  table column. A redline can look different:
  - a replaced phrase is one deletion and one insertion more often, and an
    unchanged tab or space next to a change stays;
  - new table rows stand where the file puts them, also next to a deleted row;
  - deleting a paragraph that Word needs, such as the only one in a header or
    the one after the last table, empties it. Before, compile stopped with an
    error that did not say why (#2069);
  - deleting one of two table rows with the same text deletes the right one
    when they hold content controls. Before, compile refused.
- `@usejunior/docx-core`: `DocxDocument.deleteParagraph` deletes a paragraph,
  tracked or not. `formatTextAtRange`, `formatStoryTextAtRange` and
  `deleteStoryParagraph` take a revision context. With `partFormatting: 'new'`,
  replacement text carries no record of a formatting change. Deleting a header or
  footer paragraph keeps a bookmark that goes on outside it. (#1957)
- Accept All removes a bookmark with the deleted paragraph that holds it, also
  when a comment or permission range marks the paragraph. Before, an empty
  bookmark stayed behind in the next paragraph. (#1957)
- `@usejunior/safe-docx/edit` is a new entry for editing a document from code
  with tracked changes. It exports `DocxDocument`, `applyCheckedEdit`, which
  makes an edit and checks that Reject All and Accept All read back correctly,
  and what they need. You no longer have to install `@usejunior/docx-core`
  for this. (#1982)
- `replaceText`, `replaceTextAtRange`, `formatTextAtRange`, `insertParagraph`
  and `deleteParagraph` in `@usejunior/docx-core` take a `part`: the body, a
  header or footer, or a footnote. Text in a footnote can now be replaced,
  formatted, inserted and deleted by paragraph. `replaceStoryText` and the
  other header and footer methods still work and call these. (#1960)
- Header and footer edits follow the rules of body edits. A paragraph in a
  nested table (#1684), a content control or a text box can be edited.
  Deleting the last paragraph of a table cell empties it instead of failing.
  An insertion can take its style from another table cell, and one whose style
  source is missing uses the anchor's style and says so.
  `deleteStoryParagraph` returns whether it removed or emptied the paragraph.
  A cell that continues a vertical merge is still refused. (#1960)
- Emptying a paragraph that another author inserted removes the paragraph, with
  tracking on or off, as Word does. With tracking on, `replace_text` used to
  refuse it. An insertion that an edit, or accepting or rejecting one author's
  changes, leaves without content is removed. (#2066)

## 0.31.0

**Upgrade if you delete comments, add replies to comments, or compare a
commented draft with a clean version.** 0.30.0 can write files that Microsoft
Word calls unreadable, and Word does not show the replies that 0.30.0 adds.

- **To repair a document damaged by a comment deletion:** work on a copy, open
  it in SafeDocx, use `accept_ai_edits` with the author who deleted the
  comment, and save it. The author is `SafeDocX` unless you set
  `SAFE_DOCX_AI_AUTHOR`. This also accepts that author's other tracked
  changes. Do not reject instead: that undoes them. (#2085)
- **To repair a redline that Word cannot open:** compare the two documents
  again with 0.31.0. (#2111)
- **In a redline from `compare`, Accept All now keeps a reply that was
  deleted**, because Word would remove the whole thread with it. The reply is
  listed in `unrepresentedChanges`; delete it by hand. (#2109)
- **Accept or reject all changes in Word or in SafeDocx, not in LibreOffice.**
  LibreOffice reads some redlines wrongly. Its Accept All can delete contract
  text beside a changed comment (about a fifth of the body in one agreement)
  or keep deleted text, and its Reject All can drop text. The redline itself
  is right, and most of these faults are in 0.30.0 too. (#2116)
- **452 names were removed from the main entries of the code packages:** 400
  from `@usejunior/docx-core`, of which 30 only moved to
  `@usejunior/docx-core/revisions`, and 52 from `@usejunior/docx-compare`.

If an import fails after you upgrade from 0.30.0, search for the name in
[Names and import paths removed since 0.30.0](docs/removed-exports.md). It
lists every name that left a published entry, with what to use instead or
"no replacement". If you only run the MCP server or the command-line
tools, you have nothing to change.

- **Breaking change** — import only from the paths that a package lists in
  its `exports`. A file path such as `@usejunior/docx-core/dist/index.js`
  now fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`. `docx-core` had allowed
  every path under `dist/`; `docx-mcp`, `docx-markdoc`, `odf-core` and
  `google-docs-core` had no `exports` and allowed every file. No name left
  the root of the last four, so import from there. For `docx-core`, the
  page says where each name is now, or that it is gone. (#1997, #2016)
- **Breaking change** — the root of `@usejunior/docx-core` exports 438
  names instead of 834. 30 of the 396 removed names are in
  `@usejunior/docx-core/revisions`: change only the import path. Most
  functions that edited a parsed XML `Document`, such as `addComment` and
  `acceptChanges`, are methods of a loaded `DocxDocument`. Most
  WordprocessingML name constants, XML helpers and older list-number
  functions have no direct replacement. `@usejunior/docx-core/node` lost
  the same names and four more. (#2005, #2009)
- **Breaking change** — the root of `@usejunior/docx-compare` no longer
  exports 52 of its 96 names. To tell comparison errors apart, use
  `comparisonErrorInfo(error)?.code` or `?.family` instead of `instanceof`
  with a specific error class. It returns `undefined` for other errors.
  `ComparisonError` and `DocumentTooLargeError` stay. Text and similarity
  helpers have no replacement. (#2012)
- **Breaking change** — eight test helpers are gone and have no
  replacement. `buildSyntheticDocx`, `buildDocxFromParts`,
  `SyntheticDocxOptions` and `DocxPartsOptions` were in the root of
  `@usejunior/docx-core` and in `@usejunior/docx-core/node`.
  `resolveSoffice`, `probeSofficeUsable`, `runLibreOfficeOracle` and
  `OracleJob` were only in the Node.js build: they are the four more names
  above. To create a document, use `generateDocx`. (#2005)
- **Breaking change (TypeScript)** — `UnrepresentedChange.scope` in
  `@usejunior/docx-compare` has a new value, `noteSeparator`. A `switch`
  that must handle every scope no longer type-checks until it handles this
  one. The value is for a footnote or endnote separator, continuation
  separator or continuation notice that Reject All does not restore. Such
  a change is now listed in `unrepresentedChanges`, with its part and type
  in the new `noteSeparator` field (`UnrepresentedNoteSeparatorChange`).
  The MCP tool and the command-line tools print a warning for it. Before,
  nothing reported it. (#2014)
- **Breaking change (TypeScript)** — `UnrepresentedChange.scope` in
  `@usejunior/docx-compare` has another new value, `buildingBlock`. It is
  for text that is stored in the document and can be inserted, such as an
  AutoText entry, but that no page shows. If such text differs, it is now
  listed in `unrepresentedChanges`, with the part, name and gallery of the
  block in the new `buildingBlock` field, and the tools print a warning.
  Before, nothing reported it. A block that only has a new name, or another
  format, picture or comment, is not listed, nor is a placeholder of a
  content control that was added, removed or renamed. (#2072)
- **Breaking change (TypeScript)** — `UnrepresentedStyleChange.type` in
  `@usejunior/docx-compare` has a new value, `documentDefaults`. It is for
  changed default formatting, such as the default font size
  (`w:docDefaults`), which is now listed in `unrepresentedChanges` with an
  empty `styleId`. A changed indent or number format in a list definition
  is listed too, with the scope `numbering`. Redlines no longer carry
  tracked changes for either: Word's Reject All ignored them, and
  LibreOffice crashed on the document. The statistic
  `numberingLevelChanges` is now always 0. (#2040)
- **Breaking change** — a text edit inside a data-bound content control now
  fails with `DATA_BOUND_CONTENT_CONTROL` and leaves the document as it was.
  Before, the edit was reported as done, but Word replaced it with the bound
  value when it opened the file, tracked changes included. The error names
  the control. In a batch, no step is applied. You can still change the
  formatting inside such a control and the text around it. (#1810)
- **Behaviour change** — `delete_comment` no longer tracks the deletion.
  Before, with an author set, the comment was removed but its mark stayed in
  the text as a tracked deletion. Microsoft Word cannot open such a document.
  This also affects 0.30.0. Now the comment and its mark are both removed, and
  the save report says so. Reject All does not bring the comment back; it did
  not before either. To repair a document that has such a mark, open it in
  SafeDocx, use `accept_ai_edits` with the author who deleted the comment and
  save it. `accept_changes` also repairs it, but accepts every other tracked
  change too. Rejecting the changes repairs it as well. (#2085, #2087)
- Word now shows the comment replies that SafeDocx adds. Before, it listed
  only the first comment and dropped the replies when it saved the file. A
  reply made by `add_comment`, `DocxDocument.addCommentReply` or Markdoc now
  puts a reference of its own in the paragraph, as a tracked insertion when
  tracking is on. New comments also get only ids that Word accepts. A reply
  from an earlier version is still in the file until Word saves it. It gets
  its reference when you answer it. A reply to a comment in a footnote still
  does not show in Word (#2070): `add_comment` returns a warning, and
  `addCommentReply` returns `withoutReference: true`. (#2068)
- `delete_comment` now also removes the comment's marks from footnotes,
  endnotes, headers and footers, and the save report names those parts.
  Before, they stayed, and the report only said that the main document was
  unchanged. A new comment no longer gets the id of a mark that an older
  version left behind; it was then tied to that mark too. When you accept or
  reject the tracked deletion of a comment mark that 0.30 wrote (#2085), all
  marks of that comment go, if the comment itself is gone.
  `DocxDocument.deleteComment` returns the parts that had marks. (#2087)
- Accept All and Reject All no longer leave a comment in the file when they
  remove its mark from the text. Before, `get_comments` still listed it, and
  its range marks could stay in the text. Its replies go with it, as in
  Word. When you accept or reject the edits of one author only, a reply that
  still has its mark stays, as a comment of its own. Rejecting a comment that
  was added with tracking on now removes it completely. A comment whose text
  is removed but whose mark is not stays, unlike in Word. (#2050)
- You can compare two documents from code with only
  `@usejunior/safe-docx` installed: import `compareDocuments` from
  `@usejunior/safe-docx/compare`. It does not start the MCP server. The
  entry also exports `comparisonErrorInfo`, `ComparisonError`,
  `DocumentTooLargeError` and the types of the options and the result.
  (#2021)
- The npm packages no longer contain source maps, TypeScript build caches
  or compiled test helpers. The source maps pointed to files that were
  never shipped. (#2005, #2025)
- Comparison no longer refuses two documents because Word renumbered the
  reference to a header or footer that did not change. A link in a header
  or footer whose address changed while its text stayed the same is now
  listed in `unrepresentedChanges`, with the scope `header` or `footer`.
  Reject All keeps the new address. (#2008)
- `update_footnote` now replaces the old text when the note's number mark and
  its text share a run. Before, the note kept the old text beside the new,
  and the tool reported success. `get_footnotes` and `get_comments` left such
  text out, a tracked `delete_footnote` did not mark it as deleted, and
  `updateCommentBody` kept it. Importing such a note into Markdoc lost the
  text; now it is kept, or the import stops if the text has formatting that
  Markdoc cannot hold. Reject All no longer moves a note's number behind text
  that stood before it. Files saved by Word are not affected. (#2080, #2081)
- A deleted footnote or endnote keeps its text in the redline when the
  other document uses the note's id for a separator, continuation
  separator or continuation notice. Before, the text was lost and nothing
  reported it. If a note reference in the redline would still lead to such
  an entry in place of a note's text, the comparison is refused with
  `ANCILLARY_STORY_UNSAFE`. The known case is an original whose notes part
  cannot be read. A reference that led to no note in its own document is
  not refused. (#2010)
- A paragraph that was moved and also changed, in text or in formatting,
  now shows as deleted in one place and inserted in the other. Only
  unchanged content is tracked as a move. Before, an edited move was
  tracked as a move, and Word's Reject All put the paragraph back in its
  old place with the revised wording. The statistics `moves`,
  `movedParagraphs`, `moveFromRanges` and `moveToRanges` are lower for
  such documents, and `insertions` and `deletions` are higher. The warning
  `fuzzyMoveCandidatesCapped` stays in the types and is no longer
  reported. (#2023)
- Comparison now returns a redline for more documents that it used to
  refuse. Text and paragraph structure are still checked against both
  inputs after Accept All and Reject All.
  - After Reject All, a paragraph's formatting and a section's settings,
    such as a header or the page size, both differ from the original.
    Each difference is listed in `unrepresentedChanges`. (#2018)
  - The last paragraph moved past one with different formatting. (#2024)
  - A content control or table replaced paragraphs that hold links, such
    as an older contents table, or a content control that holds links was
    removed. (#2034)
  - A section was added or removed, and a header or footer with a text box
    differs only in the ids Word writes on each save. (#2038)
  - A blank line was added before a section break. (#2039)
- A cross-reference keeps its code and its result when the same clause is
  referred to twice in a paragraph and one reference is removed or edited.
  Before, Accept All could leave both references broken. (#2031)
- A contents table that was rebuilt with an entry added or removed stays
  one field in the redline. Before, Word's Reject All could turn the
  original table into plain text with its field code showing, and nothing
  reported it. Some such documents were refused; they now return a
  redline. A field whose other end also changed can still be split.
  (#2036)
- Comparing documents with deeply nested tables or content controls no
  longer stops the Node process with an out-of-memory error. Tables
  nested 14 deep were enough. (#2043)
- An edit, comment or footnote next to a text box or shape in the same
  paragraph works with tracking on. Before, it was refused with
  `REVISION_FIDELITY_VIOLATION`. With tracking off, the saved file had a
  second copy of the text box, or lost it when the edit covered text on
  both sides, and a footnote could land after the wrong word. (#2000)
- `compare` no longer refuses two documents because a cross-reference in a
  footnote or endnote, written as a simple field (`w:fldSimple`), was added,
  removed or given another field code. The change is tracked, as in the
  body. (#2089)
- `compare`: when a paragraph moves, a cross-reference or link to it in a
  footnote, an endnote or a text box of the body still works after Reject
  All. Before, it could lead nowhere. A reference in a header or footer is
  not corrected; that part is now listed in `unrepresentedChanges`. A link
  in a comment is neither corrected nor listed. (#2086)
- Tracked edits now work in a document that has a link or a linked picture
  stored with the target `#bookmark`. Before, every tracked edit was refused
  with `REVISION_FIDELITY_VIOLATION`, wherever it was. (#2062)
- An edit next to an emoji in the same paragraph works. Before, it was
  refused with `REPLACE_POSTCONDITION_FAILED`. (#2000)
- A comment or footnote on a content control that holds only text no longer
  makes Word report the file as unreadable. This applies to plain-text,
  date, combo box, drop-down list and data-bound controls. The comment or
  footnote mark now goes beside the control. A comment on part of the text
  covers the whole control, and `add_comment` returns a warning. A footnote
  in the middle of the text, or either one in a paragraph that such a
  control wraps, fails with `UNSUPPORTED_EDIT`. The same applies to
  `DocxDocument.addComment` and `addFootnote`, where the result field
  `widenedToContentControl` takes the place of the warning. (#2044)
- `delete_comment` with tracked changes no longer fails when the comment's
  mark is next to text with the same formatting. Before, it was refused with
  `REVISION_FIDELITY_VIOLATION`. A program that called `docx-core` directly
  got a deletion that covered the text too. (#2067)
- Comparing two versions of a document in which a commented paragraph was
  moved, or was rewritten beside a new paragraph, no longer gives a redline
  that Word reports as unreadable. The deleted and the inserted paragraph
  no longer refer to one comment: one of them gets a copy of it, with its
  replies, so Accept All and Reject All each leave the comment once. (#2049)
- A Markdoc build no longer fails with `VERIFICATION_FAILED` when an edit adds
  the last paragraph of a document or table cell and its rationale becomes a
  comment. The comment's mark is now a tracked insertion, like the paragraph,
  so Reject All removes both. (#2078)
- Markdoc: a no-break space, or another Unicode space, at the start or end of
  a paragraph is kept. Before, importing and compiling a comment or footnote
  lost it without a message, and a document with such a body paragraph could
  not be compiled at all (`SOURCE_TEXT_DRIFT`), even without edits. Import now
  writes it as a character reference, such as `&#160;`. Import a document
  again to get this. (#2092)
- A Markdoc build with rationale comments no longer fails with
  `RATIONALE_ANCHOR_AMBIGUOUS` when a header or footer is edited too.
  `compareWithRevisionAttribution` failed on such a pair, and when a text
  box differed, even if every requested range was in the body. (#1966)
- Comparing documents no longer writes a redline from which Word loses text
  when a field that runs across paragraphs is added, removed or ends in a
  different paragraph. Such a field can be a link or a contents table. Word
  removed every line inside the field with it, or joined two paragraphs.
  Those paragraphs are now tracked as deleted and inserted, so more text is
  marked than before. A field around a table, content control or section
  break that both documents have is still written as it was (#2051).
  (#2033, #2015)
- `accept_changes`, `reject_changes` and the `accept_ai_edits` and
  `reject_ai_edits` tools remove a link whose whole text is gone. Before, an
  empty link stayed. If the whole paragraph was that link, its formatting went
  to the next paragraph, or an empty paragraph stayed at the end. An edit
  without tracking that deletes the whole text of a link removes the link,
  too. (#2094)
- Accept All in Word no longer breaks a table when the last paragraphs of a
  cell were deleted. Before, the text left in the cell moved out of the
  table, or joined the next cell, or Word failed. One deleted blank line at
  the end was enough. At the end of a document, a blank line stayed. Some
  documents that already had tracked paragraph breaks there are still written
  as before (#2055). (#2052)
- `compare`: a deleted last paragraph whose text is a link no longer leaves an
  empty paragraph after Accept All. In a table cell, or beside a new or
  emptied content control, such a pair was refused; now it compares. So does
  a link paragraph that was added at the end of a cell: Reject All may leave a
  blank line there, as for plain text (#2055). A deleted link paragraph inside
  the document is now marked in the same way as one with plain text. The check
  on empty paragraphs at the end is stricter. (#2074, #2076)
- `compare`: Word can now open the redline when the original has comment
  threads and the revised document has none, such as a commented draft and
  its clean final version. The redline gave comment parts that it added a
  content type that Word does not accept, so Word called it unreadable. If
  you have such a redline from an earlier version, compare the documents
  again. (#2111)
- `compare`: a link in a comment that is only in the original document keeps
  its address in the redline. Before, the link could lead nowhere, or to
  another comment's address, and nothing said so. The same happened to links
  in footnotes and endnotes when the revised document had none left. 0.30.0
  does this too. A picture in such a comment or note also keeps its content
  when the revised document has another picture under the same file name.
  (#2104)
- `compare`: a comment whose link leads to another address in the revised
  document is now shown as changed: the old comment as deleted, the new one
  as inserted. Before, the new address stayed after Reject All, and nothing
  said so. A link that only got a new id on save no longer makes a comment
  appear twice. (#2088)
- **Breaking change (TypeScript)** — `UnrepresentedChange.scope` in
  `@usejunior/docx-compare` has a third new value, `comment`, described in the
  next entry. (#2109)
- `compare`: when only a reply to a comment was deleted, Accept All in Word
  removed the whole thread, with comments that nobody deleted. The redline now
  keeps such a reply and lists it in `unrepresentedChanges` with the new scope
  `comment`. Accept All keeps the reply too, also in SafeDocx: delete it by
  hand. A changed reply is listed the same way, and the new one is tracked as
  added. (#2109)
- `compare`: when a comment changed, its unchanged replies stay with it on
  Reject All. Before, only the new comment had them, and Reject All removed
  them. (#2088)
- `compare` now finds footnotes, endnotes and comments that a document keeps
  at another path than Word does (`word/footnotes.xml` and so on). Before,
  an edit to such a note was neither tracked nor listed. The redline has the
  usual paths. Files saved by Word are not affected. (#2013)
- `compare` no longer ends in an internal error when a document has a link or
  a linked picture stored with the target `#bookmark`. A link that now names
  another bookmark is reported like a changed external address. When the
  bookmark's paragraph moves, Reject All also gives a link in the body the
  right bookmark. (#2079)
- `compare` no longer refuses a document in which an earlier author inserted
  or deleted the whole content of a content control with tracking. Before, it
  stopped with `PUBLICATION_PROOF_FAILED`, even when the edit was elsewhere or
  the two documents were the same. One rare case that compared before is now
  refused, because its redline was wrong: next to such a control, a control
  that holds only a table loses the table. Rejecting all changes left an extra
  empty line there (#2075). (#1971)

## 0.30.0

- **Breaking change (TypeScript)** — in `@usejunior/docx-core`,
  `RevisionContext.date` is now optional (`string | undefined`). Code that
  reads it as a `string` must handle `undefined`. The new
  `createRevisionContext({ author, date: null })` builds revisions without
  `w:date`; move-range start markers, whose schema type requires the
  attribute, get `1970-01-01T00:00:00Z`. Leaving `date` out still uses the
  current time. Comparison's `date: null` option now writes its dateless
  revisions through this context. (#1911)
- **Breaking change (TypeScript)** — in `@usejunior/docx-core`,
  `RevisionIdState` no longer has a `moveRangeIds` field. Nothing wrote it,
  so object literals that set it no longer type-check and can drop it. The
  state has an optional `reserved` set of taken ids instead. (#1911)
- New tracked changes get ids above every numeric `w:id` already in the
  document, including bookmark, comment and note ids, instead of above
  revision ids only. Values `01`, `+1` and `1` count as one id, and ids
  stay below 2^53. A bare unprefixed `id` attribute is no longer read as
  a `w:id`. The `revisions` sub-entry adds `canonicalRevisionId`,
  `reserveRevisionId` and `reserveRevisionIds`, and its builders accept an
  `{ id }` the caller already holds. (#1911)
- `replace_text`, `batch_edit`, the CLI and the TypeScript API can now set
  exact emphasis when a replacement spans differently styled runs. Use
  `formatting_mode: explicit` (`--formatting-mode explicit`) to set bold,
  italic, underline and strike per segment. The default still inherits the
  predominant run's formatting. (#1904)
- Set `preserve_references` (`--preserve-references true`) to refuse a
  replacement that would remove a footnote or endnote anchor inside the
  changed text. The error is `REFERENCE_IN_REPLACEMENT_RANGE`. The guard is
  off by default. (#1904)
- Opening a document in Word and saving it without an edit no longer fills
  a redline with false changes. Comparison ignores spelling marks, saved
  page ends, run boundaries, and unused `mc:Ignorable` entries. Footnotes
  and endnotes that read the same count as the same note. In a paragraph
  both documents have, Reject All no longer restores the original's
  spelling and page-end markers. Text and formatting are unaffected.
  (#1985, #1987, #1990, #1991)
- Header and footer edits are now tracked when a Word save also changed the
  part's hidden ids or namespace lists. Before, such an edit could be left
  unmarked. (#1989)
- Attributes in an input document that share a name with comparison's
  private marks no longer affect the redline, the statistics or an earlier
  author's revisions. (#1954, #1962, #1963, #1964, #1965)
- `docx-markdoc compile` accepts before and after blocks written on one
  line, as the README shows. A Markdown link definition inside an edit is
  now rejected instead of being dropped without an error. (#1978)
- The PDF check in `docx-markdoc create` keeps reading later footnotes after
  LibreOffice drops a note paragraph. (#1847)
- Reading, importing and validating large documents repeats fewer paragraph
  searches. (#1889, #1890, #1894, #1895, #1896, #1897, #1899, #1900, #1901,
  #1902)
- `@usejunior/docx-core/revisions` is a new entry point for tracked-change
  names, ids and builders. (#1944, #1946, #1952)

## 0.29.0

- **Breaking change** — `docx-markdoc create` now skips PDF rendering by
  default. Pass `--pdf` to restore the previous behavior or `--require-pdf`
  to require a verified render. Explicit `--pdf-words` modes still request
  rendering. Without a render, update contents page numbers in Word.
  A default `--replace` removes a previous PDF with the same stem. (#1874)
- Redlines now identify where Reject All changes original formatting and
  which properties differ. Formatting drift alone at those locations no
  longer blocks delivery. Accept All must preserve revised formatting.
  Text, structure and field checks still apply. (#1868)
- Deleting a drawing keeps text inside its text box in the correct revision
  scope, including when the drawing appears in a deleted note. (#1867)
- `docx-markdoc create` accepts Markdown footnotes and verifies the
  descriptive document properties supplied in the source. (#1871, #1872)
- Creation handles redundant page breaks with warnings, lets a table
  start on a new page without an extra body paragraph, and accepts
  ignorable metadata lines within tables. (#1866, #1870)

## 0.28.0

- With `auto-xref: true`, `--warn-on-bare-xref` now flags a skipped
  local number in a partially linked list when the context could refer to
  another document. It gives the line and a safe explicit bare reference.
  `--fail-on-bare-xref` also catches these cases. (#1860)
- Set `crossReference.styleAutoLabel` to `true` in a creation style profile
  to extend the character style to the automatic label and its space,
  including a nonbreaking space. The live field keeps its original target
  and trailing punctuation stays plain. (#1861)
- Opening and saving a document keeps distinct revision IDs for adjacent
  edits by the same reviewer, so selecting a revision still picks the
  intended change. Tracked saves preserve proofing markers and run boundaries
  in untouched body blocks. Valid table row insertion and deletion markers
  no longer trigger empty-change warnings. (#1853, #1854, #1855)


- `docx-markdoc create` accepts `{% signature-block party="SELLER:" %}`
  (#1842). Each block keeps its blank lines, wraps at the signature column
  and draws a tab-leader rule for `By: ____`. Pull keeps the authored tag.

- `docx-markdoc create` formats `**` and `*` as the style profile asks
  (#1801). `**text**` always rendered bold and `*text*` italic, so a house
  style that underlines strong emphasis meant retagging every occurrence with
  `{% u %}`. `"emphasisFormats": {"strong": {...}, "emphasis": {...}}` now
  sets the `bold`, `italic` and `underline` (`"single"` or `"none"`) each
  writes, naming only the keys it changes from its default (strong bold,
  emphasis italic); `***text***` is emphasis wrapping strong, and strong wins
  a key both name. `"strongEmphasis"` formats `***text***` as a kind of its
  own where strong and emphasis cover the same text, its keys replacing the
  combined result, so every `***defined term***` can be switched to
  underlined only with one profile change. The formats apply in the body, headings, lists, quotes,
  table cells, footnotes and notes to draft rendered as footnotes, as direct
  run formatting; a key set to `false` or `"none"` is written as an explicit
  off, so it turns off a heading style's bold or underline too. New
  `{% b %}` and `{% i %}` tags always set bold and italic, whatever the
  profile says, so a document can keep a plain bold word; the note-to-draft
  lead-in is written with them and keeps its own style. A new
  `emphasisFormats` certificate check holds each character in emphasis
  markup, in the body and the footnotes, to the formatting the markup sets,
  as Word shows it through the styles, and counts the paragraphs it could
  not verify. `pull` keeps the source's
  markup for text it holds, and writes new bold and italic text as `**` and
  `*`, or as `{% b %}` and `{% i %}` where the profile changes what `**` and
  `*` set, and new underlined text as `{% u %}`; it also now maps a
  heading, table cell, list item or quote whose text starts with `**`, `*`
  or a formatting tag. A profile without the key
  builds the same bytes and certificate as before.
- `docx-markdoc create` with `auto-xref: true` links references it used to
  leave as plain text (#1824). A real agreement kept 2 to 3% fewer live
  references than the script `auto-xref` replaced, and each such reference
  goes stale without a warning when a Section is inserted above it.
  The new link rules below apply only in a paragraph, footnote or note
  anchor that names no other document (a noun such as `agreement`,
  `facility`, `purchase order`, `addendum`, `the provisions of the master
  confirmation`, a capitalised `Code`, `Plan`, `Terms`, `Exhibit` or
  `Letter`, `Notice`, `Schedule`, `Debenture`, `Guarantee` or
  `Constitution`, `Articles of` a capitalised word, or a word in
  capitals such as `MSA`, not after `this`, or in the text itself two
  capitalised words in a row such as `the Master Confirmation`; a section,
  from one heading to the next, is read as a whole, so a document named in
  any of its blocks, its heading, or a heading or block of a section
  above it, the title (the first `#` heading) and preamble aside unless
  the title gives a source (`Survival under the Credit Agreement`,
  `Amendment to Credit Agreement`, `Credit Agreement — Amendment No. 1`), puts
  every block of it on the earlier reading; a footnote and the paragraph
  that refers to it are read with each other). A paragraph that does name one is read as before, since the
  document may be the citation's wherever it stands.
  - A list after a singular word (`Section 2.01 or 2.02`, `Section
    2.01(a)(i), 2.01(a)(ii) or 2.02(a)(i)`, `Article II or III`) links each
    number of the first number's form, as a plural does; an undotted count
    (`Section 2.01 and 2 other parties`) ends the list, and a member is
    linked only before punctuation, the end of the text or a word known to
    follow a citation, so a quantity (`2.02 percent`, `2.02 kg`, `2.02 : 1`,
    `2.02 or higher`, `2.02, or, if lower, the cap`, `2.02 or such other value`) stays text, and so does a member whose figure stands
    elsewhere in the document as a value, a `{% literal %}` tag's text
    included; a list joined only by commas (`Section 2.01, 2.02 is the
    rate`, `Section 2.01, or 2.02 shall apply`) links the first number
    only, and so does `and` alone before a
    bare decimal (`Section 2.01 and 2.02 is the maximum`); `or`, clause
    parts and Roman numerals still join (`Section 2.01 or 2.02`,
    `Section 2.01(a) and 2.02(b)`). `therein`, `thereunder`, `thereto` and `thereby` after a citation
    now name another document, as `thereof` did.
  - References inside a parenthetical after a reference (`Article VIII
    (other than Section 8.04, to the extent Sections 9.06 and 9.10 apply)`)
    are found and linked by their own rules. The parenthetical belongs to a
    citation of another document only when "of" and that document follow it.
    An inner reference is linked only when the words around it in the
    parenthetical are all qualifiers (`other than`, `subject to`, `see`,
    `to the extent`, `apply`, …), so `(see Section 1.01 under the credit
    facility)` and `(under the Credit Agreement, see Section 1.01)` stay
    text, as does any reference in a citation that is itself inside
    parentheses or in a paragraph that names a document other than after
    `this`. One inner reference left as text keeps every other one in the
    parenthetical text.
  - After a word sharing the qualifier (`each`, `both`, `any`, `all`, …),
    "of" and a pronoun that names the references or persons (`which`,
    `whom`) or the parties ending the phrase (`…, each of the Parties hereby
    agrees`) no longer make a citation another document's. Any other
    object, a document named by name, a possessive (`the Parties' Credit
    Agreements`), `them`, `these`, `the third party supply agreements`,
    anything after `respectively`, or a party named by name, still does,
    so `Sections 1.01 and 1.02, respectively, of the Credit Agreement` stays
    text.
  - A body reference to the Section or Article it sits in (`this Section
    3.16`) is linked; tests pin it.
  - A clause suffix with no target of its own (`(a)` of `Section 2.01(a)`)
    is written with the new `{% xref suffix="(a)" /%}`, just after the
    field in the cross-reference character style, so the reference reads as
    one. The rendered text is unchanged. A hand-written suffix takes one or
    more letters or numbers in parentheses, on a number reference without
    `style="none"`; anything else fails with `INVALID_CROSS_REFERENCE`.
    The read-back records the style of the characters after each REF field
    and the `crossReferenceStyles` check expects the suffix in the style.

- `docx-markdoc validate --create` and `create` report every error in a
  source's notes to draft, not only the first (#1829); end each frontmatter
  value error with ` (line N)` for its key's line (#1830); report a source of
  footnote bodies alone once, as having no blocks (#1832); and run the
  creation checks once per source and options, where `create` ran them two or
  three times, with unchanged output (#1831). The README and the
  literal-number note say a heading id collision does not hold back a
  literal-number mismatch (#1833).

- `docx-markdoc create` curls quotes when the style profile asks for it
  (#1801). A source is typed with straight quotes, and a typeset agreement
  shows curly ones; curling them before `create` left a source that no
  longer matched what an author types. `"typography": {"smartQuotes": true}`
  now turns each straight `"` and `'` in the source's text into a curly
  quote, apostrophes included (`Seller's` becomes `Seller’s`), by Word's
  AutoFormat rule: a quote opens at the start of a paragraph's text or after
  white space, `(`, `[`, `{`, a dash or an opening quote, and closes
  otherwise. The character before a quote is read across bold, italic,
  `{% u %}`, `{% smallcaps %}` and note anchors (`**"Widget"**`,
  `"**Widget**"`); a fill-in reads as its brackets, a cross-reference as a
  word (`{% xref … /%}'s` takes an apostrophe). Like Word, `'90s` and
  `rock 'n' roll` open; type `’90s` where that is meant. Body, headings,
  lists, quotes, table cells, footnotes, notes to draft and contents entries
  are curled; `{% literal %}` text (the way to keep a straight quote), an
  e-signature marker, a curly quote typed by the author and every attribute
  and frontmatter value (running headers and footers, signer names, document
  properties) are written as typed. The quotes are curled after `auto-xref`
  links the references, so `Section 2.01's` and `"Section 2.01"` curl as
  typed text would and keep their digits. The round trip, the notes check
  and the PDF word check read the curled text, and a new `smartQuotes`
  certificate check holds every body and footnote paragraph to the rule.
  `pull` keeps the source's straight quotes: an unchanged build pulls with
  no change, new text typed in Word lands with straight quotes where the rule
  would curl them back, a curly quote the rule would not make is kept as
  typed, and a straight quote typed in Word is kept straight in a
  `{% literal %}` (counted in the new `straightQuotesKept` notice). A profile without the key, with `{}` or with
  `"smartQuotes": false` builds the same bytes and certificate as before
  (but for the profile file's hash).
- `compareDocuments` publishes a redline that inserts a paragraph directly
  before an empty paragraph the original already had. Before, the comparison
  refused with `TaggedPublicationSafetyError` (`formattingFidelity`): its
  formatting check read Reject All the way LibreOffice merges paragraphs,
  giving the empty paragraph the inserted paragraph's alignment, spacing,
  style and mark font. Word, Aspose.Words and the spec keep the empty
  paragraph's own formatting. The check now reads every merge that way, as
  the paragraph-property check already did, and no longer counts the empty
  final paragraph a removed final paragraph mark leaves behind. In
  LibreOffice, Reject All of such a redline can still show the inserted
  paragraph's formatting on that empty paragraph. When a whole paragraph is
  deleted after a paragraph whose mark is formatted differently (for example
  a bold heading mark before an italic body paragraph), the redline now
  deletes the paragraph's own mark rather than the heading's, so Accept All
  in Word keeps the heading's mark formatting, as it does before a custom
  XML element. Before a table or a block content control, the deletion
  still moves to the heading's mark and the deleted paragraph's mark
  records its own formatting in a formatting revision. At the end of
  the document it also still moves there, without that revision: Word
  cannot accept or reject any revision on a document's last paragraph mark,
  so the heading's paragraph mark takes the last paragraph's mark formatting
  on Accept All.
  (#1664)

- `docx-markdoc create`, `validate --create` and the lint accept ignorable
  body tags (#1800). A tool that produces or checks a creation source can leave
  markers in it, such as `{% x-source-page n=12 file="precedent-a" /%}`, without
  a script to strip them before `create`. Every tag the grammar did not know
  used to fail the build. A tag named like an `x-` frontmatter key
  (`x-` or `X-`, an ASCII letter or digit, then letters, digits, `-` or `_`)
  is now never rendered, at block level or inline, in paragraphs, headings,
  list items, table cells, footnotes and notes to draft. `{% x-… /%}` renders
  nothing and its attributes are not checked. `{% x-… %}…{% /x-… %}` keeps
  what it holds, so a marker never deletes words. The DOCX is byte-identical to
  the build of the source without the tags. A tag takes the spaces after it
  when it follows a space or starts its line, or those before it at the end of
  its line. A line left holding nothing between two lines of text is removed,
  so the text reads as one paragraph, and an empty line goes after its block;
  next to a blank line, or where joining would change how the source reads
  (two quotes becoming one), it stays empty. No empty paragraph is written, and the
  line numbers in messages are unchanged for every later block.
  The tags are removed in one step (`removeIgnorableTags`) before the literal
  heading numbers, `auto-xref` and everything else read the source. A tag
  inside a typed reference therefore does not stop `auto-xref` linking it.
  `{% xreff %}` still fails. An unclosed or mismatched pair is a Markdoc parse
  error. `pull` writes a pulled source without the tags and says so in one
  `NOTE IGNORABLE_TAGS_NOT_CARRIED` line (`ignorableTagsDropped` in `--json`
  and in `pullCreationEdits`' result). When the tags cannot all be removed
  without changing how the rest of the source reads (one in a code fence, or a
  removal that would turn text into frontmatter or a link definition),
  none is removed and each is reported as `IGNORABLE_TAG_UNREAD`.
- `docx-markdoc create --pdf-words warn` publishes a build whose PDF word
  check fails, reporting the mismatch as the warning `PDF_WORDS_MISMATCH`
  instead of refusing with `CREATION_PDF_WORDS_MISMATCH` (#1788). Before, the
  only way past a word check that failed (falsely, on a layout it cannot read
  yet, or truly, where LibreOffice dropped text) was `--no-pdf`, which also
  gave up the PDF and left every `{% toc page-numbers=true /%}` page number
  blank. The render, the required-text check and the contents page check run
  as before and still refuse. The warning lists the mismatches on stderr; the
  summary says `pdf words NOT verified`; the certificate carries
  `"pdfWordsVerified": false`, the warning under `warnings` and every
  mismatch under `pdf.wordCheck`. `--pdf-words fail` is the default, so
  builds without the option are unchanged.
- `docx-markdoc validate --create` and `create` report every error a creation
  source has in one run, not only the first (#1746). Each prints one
  `ERROR <code>: <message> (line N)` line per error, in source order
  (frontmatter first), then exits 1; `create` runs the checks before it makes
  the output directory or takes its lock, so a failing source writes nothing
  and an output-path problem no longer hides its errors.
  Each block, list item, table cell, inline text run or tag, frontmatter line
  and running-text rule, footnote pairing, id and cross-reference is checked on
  its own; within one the first problem still ends its checks, so one problem
  gives one error (an xref to an id refused for its place is not also
  `XREF_UNKNOWN_ID`, an empty fill-in is not also an empty block). The page-break and section
  placement checks now run with the grammar's, before rendering. Where an error
  leaves nothing reliable to check, the later checks do not run and a
  `NOTE CREATION_CHECKS_NOT_RUN: <message>` line says so: after a Markdoc parse
  error, a failed `heading-numbers`, `fill-ins` or `notes` line, notes to draft
  that fail (the rest of the source is still checked, with the notes set
  aside), and for the `--warn-on-bare-xref` / `--fail-on-bare-xref` scan, which
  needs a source without errors. On a source without errors, and with either
  flag, output is unchanged. No check was added or changed. Library: the
  creation checks (`lowerCreationMarkdoc`, `createDocumentFromMarkdoc`,
  `lintCreationSource`, `parseCreationFrontmatter`) throw a new
  `CreationValidationError`, a `DocxMarkdocError` whose `code`, `message` and
  `details` are the first error found, exactly as before, whose `issues` lists
  every error in source order (message without the line suffix, `line` apart),
  and whose `notRun` lists the checks that did not run. `DocxMarkdocError`'s
  constructor takes an optional fourth `issues` argument, and
  `applyCreationNotes` an optional fifth `frontmatter` argument.
- `docx-markdoc create` formats the `#` headings after the first apart from
  the document title. Under `heading-numbers: legal` an extra `#` is how
  RECITALS, AGREEMENT or an exhibit caption stays out of the numbering, but
  every `#` took the Title style (centred, bold, `titleSizePt`), so a form
  that sets RECITALS underlined and not bold at the body size had to write it
  as a body paragraph and lose its keep-with-next, its id and its place in
  the contents. The style profile's `headingFormats` now takes `"title"` and
  `"unnumbered"`, each with `sizePt`, `spacingAfterPt`, `bold`, `italic`,
  `caps`, `underline` (`"single"` or `"none"`) and `align`. With
  `"unnumbered"`, every `#` after the first takes a new Unnumbered Heading
  style, based on Title (so a key it leaves out is the title's, and it is
  kept with the next paragraph, never numbered, takes ids and goes into the
  contents through `{% tc %}`); without it every `#` stays in Title.
  `title.sizePt` stands for `titleSizePt`, and the two set to different
  sizes fail with `INVALID_CREATION_PROFILE`, as do the numbered-level keys
  `indentLeftIn`, `indentFirstIn`, `runIn` and `labelBreak` and the label
  underlines on a `#` kind. The `headingFormats` check resolves both styles
  and checks, paragraph by paragraph, that each `#` heading and nothing
  else is in them; the PDF word check expects a `#` in capitals in
  capitals; `pull` reads the new style as a `#` heading. A profile without
  the keys builds the same bytes as before. Breaking: "Unnumbered Heading"
  is now create's own style name, so a profile whose named paragraph style
  or cross-reference style takes it (or the ID `UnnumberedHeading`) fails
  with `INVALID_CREATION_PROFILE`. (#1796)
- `docx-markdoc create` links typed references at build time under the new
  frontmatter key `auto-xref: true`. Agreements refer to their own parts in
  plain text ("subject to Section 4.02"), and converting each one to an
  `{% xref %}` by hand is a lot of markup in a long agreement; with the key,
  each reference to an Article, Section or Schedule of the document becomes a
  live REF field whose cached result is the typed text, in body text,
  footnotes and note-to-draft anchors: `Section 2.01` and `ARTICLE II` as
  one field, `Article II` as the word and a bare-number field,
  `Section 2.01(a)` to the list item numbered so or else to Section 2.01
  with `(a)` as text, `Sections 1.01, 1.02 and 2.01` and `Articles I and
  II` as a labelled first field and one bare-number field per number, and
  `Schedule 2.01` as the word and a bare-number field to Section 2.01. A
  reference followed by "of" and anything but "this" ("Section 3.02 of the
  Master Agreement") stays text. A reference is linked only where the field
  shows exactly the typed text, so every paragraph reads the same with and
  without the key. A number no `{% #id %}` renders stays text and warns
  `XREF_AUTO_UNRESOLVED`; a reference that cannot be linked where it stands
  (a table-of-contents heading, an anchor's edge, a bracketed fill-in, split
  by formatting, several targets) stays text and warns
  `XREF_AUTO_UNLINKED`; neither fails the build. The source file is not
  changed, and `pull` keeps the typed references. Without the key the build
  is byte-identical. `--warn-on-bare-xref` no longer offers markup for a
  reference inside a `[bracketed]` fill-in under `fill-ins: brackets`, where
  an xref is refused. (#1799)

- `docx-markdoc create` accepts literal Article and Section numbers in
  headings under `heading-numbers: legal`: `## ARTICLE IV — Definitions`
  and `### Section 4.02 Orders.`, as the reader of the agreement sees them.
  Before, any such number failed with `DUPLICATE_HEADING_NUMBER`, so a
  source had to drop every number (hard to review: a reader counted
  headings to find Section 4.02) and hand-write an id on each heading an
  xref names. The number must be the one create computes (upper Roman for
  an Article, `N.NN` for a Section), else creation fails, once the rest of
  the source has validated, with the new `HEADING_NUMBER_MISMATCH` (details
  `{ line, typed, computed }`); it is
  dropped with its word and separator, so the document is the same as from
  the source without numbers; and a heading without a `{% #id %}` gets
  `art-4` or `s-4-02` (an explicit id wins; an assigned id written
  explicitly elsewhere fails with `DUPLICATE_ID`, naming both lines).
  `DUPLICATE_HEADING_NUMBER` remains for a number-like start create cannot
  read (`### Section 2.04. Terms`). Validation, the lowering, the read-back
  and PDF oracles, the table of contents, the bare-reference scan and
  `pull` all read the heading without its number; a source `pull` writes
  after an edit holds the headings without numbers and with their ids.
  Without the frontmatter key a literal number stays heading text. (#1798)

- `docx-markdoc create` takes indents up to the text width:
  `indent-left`, `indent-first` and `indent-hanging` on
  `{% paragraph-layout %}`, `indentLeftIn`, `indentFirstIn` and
  `indentHangingIn` in the style profile's `paragraphStyles`, and
  `indentLeftIn` and `indentFirstIn` in its `headingFormats`, now take `0.25` to `6.5` inches in steps of `0.25`
  (before, `0.25` to `2`). A signature block can put the party label at the
  margin and the party's lines in a column at 3.5 inches with
  `indent-left="3.5" indent-hanging="3.5"`, so a long party name wraps
  inside the column. Every line must still start before the right margin of
  the page (8.5 inches less twice `marginsIn`): an indent that reaches it
  fails with `INVALID_PARAGRAPH_LAYOUT`, or `INVALID_CREATION_PROFILE` in the
  profile, before any output, rather than building a paragraph with no
  room for text. A column narrower than its words (a quarter inch at
  `6.25`) makes LibreOffice split them, and the PDF word check then refuses
  the build. The list is defined once for the tag and the profile, and
  indent errors name it in words. (#1785)

- `docx-markdoc create` takes the footnote text format from the style
  profile: `"footnoteFormat": {"sizePt": 11, "spacingAfterPt": 12,
  "numberSeparator": "tab"}` sets the size of every footnote, the space
  after each note paragraph and what follows the note's number (`"space"`,
  the default, `"tab"` or `"none"`). Before, notes were always 10 pt with
  no space after and a space after the number, and a source could not
  change them. It covers the source's own notes and notes to draft under
  `--notes footnotes`. With a size or space after, the document declares
  its own "footnote text" style in place of the built-in one; the
  separator is a run holding one tab, or none, after the number (docx-core
  `FootnoteSpec.numberSeparator`). A profile without the key builds the
  same bytes as before; any other key or value fails with
  `INVALID_CREATION_PROFILE`. A new `footnoteFormat` check reads the
  resolved style, each note's style and each separator back; import reads
  only that tab as the separator, so the round trip compares the notes'
  words, and `pull` reports a changed separator or size. (#1784)

- `docx-markdoc create` can put a heading's numbering label on a line of its
  own, the traditional "ARTICLE VII" over its title: the style profile's
  `headingFormats` takes `"labelBreak": "line"` for a level (default
  `"none"`). Under `heading-numbers: legal` the level's numbering suffix
  becomes nothing (`w:suff w:val="nothing"`) and each heading paragraph of
  the level starts with a line break, so the heading text starts on the next
  line of the same paragraph, which keeps one live number, one bookmark and
  one table-of-contents entry. Before, the label was always followed by a
  space or tab on the same line, and a heading cannot hold a line break. The
  table of contents still reads "ARTICLE VII Miscellaneous" (label, space,
  heading as written, page numbers included) and number cross-references
  are unchanged. A level that also sets `runIn: true`, or any other value,
  fails with `INVALID_CREATION_PROFILE`; a `{% xref show="text" /%}` to a
  heading of such a level fails with `XREF_TEXT_TARGET_UNSUPPORTED` (its
  paragraph starts with the break). The `headingFormats` check reads the
  suffix and the break; `pull` reads the break as part of the label, so a
  heading text edit pulls as before. (#1783)

- `docx-markdoc create` lets a number-only cross-reference carry its keyword
  in the cross-reference style: `{% xref to="s-1-01" number="bare" label="Sections" /%} and {% xref to="s-1-02" number="bare" /%}`
  reads "Sections 1.01 and 1.02", with the label, its space and the REF field
  in the profile's cross-reference character style, so "Sections 1.01" is
  underlined as one reference where the house style underlines it. Before,
  the keyword was plain text and authors imitated the style with
  `{% u %}…{% /u %}`, which did not follow the profile. The label is literal
  text: it never renumbers or pluralizes. Only `number="bare"` takes one; on
  any other number form, on `show="text"` and with `style="none"`, and for an
  empty label, edge whitespace, a control character or line break (or a
  bracket under `fill-ins: brackets`), validation fails with
  `INVALID_CROSS_REFERENCE`, except that a raw control character a Word
  document cannot hold fails earlier for the whole source
  (`INVALID_CHARACTER`) and a raw tab or line break inside the quotes fails
  to parse (`INVALID_CREATION_MARKDOC`). The read-back, cross-reference, round-trip,
  notes (inside a note-to-draft anchor, in every notes mode) and
  `crossReferenceStyles` checks read the label as text; `pull` keeps the tag
  and refuses an edit inside the label as `PULL_EDIT_IN_GENERATED_TEXT`.
  (#1780)

- `docx-markdoc create` allows a `{% xref %}` inside a note-to-draft anchor
  (`{% ntd %}`), such as
  `{% ntd id="n1" %}as adjusted under {% xref to="s-1-01" /%}{% /ntd %}`. It
  failed with `INVALID_NTD: {% ntd %} may hold only text, bold, italic,
  underline and small caps, not {% xref %}`, so a reference there had to be
  typed as text and did not renumber. The reference stays a live REF field:
  in comments mode the comment range opens before the field and closes after
  it, in footnotes mode the footnote reference follows it, and in none mode
  the field simply stays. Every number style works there (`number="bare"`
  and `number="relative"` included), as does `show="text"` and an xref in a
  nested anchor. The notes check reads the anchor text with each field's
  number as the source projection gives it, and fails a comment marker that
  sits inside a field (where it reads back at the same offset as one beside
  it) or an anchor whose references the projection does not place.
  `--warn-on-bare-xref` now offers markup for a plain-text reference inside
  an anchor instead of saying an xref cannot stand there (still none for one
  that crosses an anchor's edge). Other content (a footnote reference, a fill-in)
  is still refused with `INVALID_NTD`, whose message now lists
  cross-references among what an anchor may hold. (#1776)

- `docx-markdoc create` writes page numbers in a table of contents (#1781).
  `{% toc page-numbers=true /%}` ends each contents entry with a dot leader
  to a right tab at the margin and a `PAGEREF` field whose cached number is
  already right when the file opens: create measures it from the LibreOffice
  render its PDF check makes, rebuilding with the measured numbers until a
  render prints every heading on the page its entry caches (at most three
  renders; otherwise `CREATION_PDF_TOC_PAGES_MISMATCH`, nothing published).
  Roman front matter and restarted page numbers are counted as each section
  numbers its pages. The TOC field drops `\n`, so Word's own update keeps
  the page numbers. Without a render (`--no-pdf`, or no PDF tools without
  `--require-pdf`) the document is still built with empty page numbers and
  the warning `TOC_PAGE_NUMBERS_NOT_CACHED`; no Word prompt is forced. docx-core
  gains `TableOfContentsFieldSpec.pageNumbers`, the `pageReference` inline
  (`PAGEREF <bookmark> \h`) and `ParagraphSpec.tableOfContentsBookmark`
  (hidden `_Toc` bookmarks). Before, `{% toc /%}` had no page numbers at all.

- `docx-markdoc create` sets Section headings run in (#1782). In the style
  profile, `headingFormats` takes `runIn`, `indentLeftIn` and
  `indentFirstIn` for each level. With
  `{"headingFormats": {"2": {"underline": "text", "bold": false, "italic": false, "indentFirstIn": 1, "runIn": true}}}`
  and `heading-numbers: legal`, `### Access` followed by a paragraph builds
  one paragraph that reads, an inch in, "Section 6.03", a tab, the underlined
  "Access", a period and the paragraph's text. The joined paragraph keeps the
  heading style, so its number stays live and every number `{% xref %}` to
  it works. The body text is set plain against the heading style, the label
  is followed by a tab, and the level takes the body's alignment unless it
  sets `align`. A heading followed by anything but a plain paragraph (a list,
  a table, another heading, a block tag or nothing), named by a
  `{% xref show="text" /%}`, or whose paragraph holds one under a formatted
  level, stands alone, with the warning
  `RUN_IN_HEADING_STANDS_ALONE`. The indents go on the heading style and on
  the legal heading level alike. Before, both keys failed with
  `INVALID_CREATION_PROFILE`, and `{% run-in-paragraph %}`, which still
  refuses `heading-numbers` because it numbers its own outline, was the only
  way to get a run-in heading. The `headingFormats` check also compares
  each heading style's indent and its label's indent and suffix.

- `docx-markdoc create` writes bare legal numbers for grouped references
  (#1759). With `heading-numbers: legal`, `{% xref number="bare" /%}` shows an
  Article's or Section's number without its label word, so
  `Sections {% xref to="s-org" number="bare" /%} and {% xref to="s-auth" number="bare" /%}`
  reads "Sections 1.01 and 1.02" instead of repeating "Section". Each is a
  live ` REF <name> \w \t \h ` field in the cross-reference character
  style; an Article reads `II`. A bare xref to a list item or run-in
  paragraph, whose number has no word, fails with
  `XREF_BARE_WITHOUT_LABEL_WORD`. A clause under a Section reads
  `1.02(b)(iii)`; Word 16.115 gives the same numbers after a field update
  that renumbers them. A bare xref to a clause directly under an Article,
  which Word was not checked for, fails with `XREF_BARE_CLAUSE_UNSUPPORTED`.
  LibreOffice ignores `\t`, so `create` renders the PDF from a copy in which
  each bare REF field is replaced by its cached text, and the PDF reads
  "Sections 1.01 and 1.02"; the delivered DOCX keeps the live fields, and
  the verification record (`pdf.renderCopy`) and summary give how many fields
  were replaced. docx-core's `CrossReferenceSpec` gains `number: 'bare'`.

- `docx-markdoc create` allows a `{% ntd %}` anchor inside another anchor,
  such as a note on a whole party description and a narrower note on
  `[Delaware]` within it. It failed with `INVALID_NTD: {% ntd %} may hold only
  text, bold, italic, underline and small caps, not {% ntd %}`. In comments
  mode the comment ranges overlap, the outer comment covering the whole
  phrase and the inner one only its own words; in footnotes mode each
  footnote follows the end of its own anchor. Nesting may go any depth, and
  anchors may share boundaries. Each range leaves out the whitespace at its
  own anchor's edges, which stays in the body. `pull` still refuses a source with notes. (#1755)

- `docx-markdoc create` formats legal headings and their numbering labels
  from the style profile. `headingFormats` sets, for level `"1"` (`##`,
  "ARTICLE I") and `"2"` (`###`, "Section 1.01"), `bold`, `italic`, `caps`,
  `align` and `underline`: `"text"` underlines the heading text and keeps the
  live label plain, `"label"` the label alone, `"both"` or `"none"`. For
  example `{"headingFormats": {"2": {"underline": "text", "bold": false,
  "italic": false}}}` gives a plain "Section 1.01" and an underlined "Tax
  Matters.", and `{"headingFormats": {"1": {"align": "center", "caps":
  true}}}` a centered Article in capitals. The formats go on the heading styles, and a label
  underline that differs from the text's on the numbering level's own run
  properties. A new `headingFormats` certificate check resolves the text's
  and the label's effective formatting from the DOCX independently and
  compares them with the profile. Without the key the output is unchanged.
  `pull` now resolves each paragraph's numbering with docx-core's resolver
  (its own `w:numPr`, else its style chain's), so a change to a heading's
  label in Word is reported as `PULL_NUMBERING_CHANGED`. (#1758)

- docx-compare sets aside long runs of unchanged paragraphs before comparing,
  so memory and time follow the size of the changes rather than of the
  documents. Unchanged top-level paragraphs and tables are paired by their XML
  (ignoring `w:rsid*` and `w14:paraId`/`textId`), each long run is replaced on
  both sides by a placeholder, the reduced pair is compared once (moves between
  changed passages are still found), and the revised blocks are put back. Only
  self-contained blocks are set aside: no section properties, note or comment
  references, comment ranges, relationship references, drawings, text boxes,
  data bindings, input revisions, fields or bookmarks crossing the block, a
  place inside a field that opens in an earlier block,
  bookmark ids that are not plain decimals below 2^53, or paragraph ids or bookmark ids
  or names held elsewhere; markup the planner cannot read plainly is compared
  in full, and so is a pair where the comparison renames a bookmark that a
  set-aside field or link names or a kept field's key holds. A plan is used
  only when the reduced pair keeps at most half the paragraphs, or the full
  documents exceed the paragraph limit, so a fallback to the full comparison
  costs at most about one and a half comparisons. A block is
  set aside only when every longest alignment of the two bodies, by the keys
  the comparison aligns blocks by, pairs it with its copy, so look-alike
  blocks (same text, different formatting) and list-label tie-breaks are
  described as the full comparison describes them; the comparison checks it
  aligned the reduced bodies by the planned keys. Accept All and Reject All
  reproduce the two documents, and redlines and statistics equal the full
  comparison's apart from revision-identifier numbering. The GOV.UK
  schedules with three words changed compare 4,133 of 12,634 paragraphs: 0.57 GB
  of live heap instead of 1.13–1.76 GB, about 53 s instead of 126–131 s.
  `limits.maxParagraphs` now counts the paragraphs each side would compare, so
  a long document with local edits is admitted; `DocumentTooLargeError` adds
  `documentParagraphs` (each document's own count), which the docx-comparison
  CLI, the safe-docx `compare_documents` tool and `safe-docx compare` report
  too. (#1740)
- `docx-markdoc create --notes comments` builds a `{% ntd %}` anchor whose
  text starts or ends with a space, such as
  `pay {% ntd id="x" %}the Purchase Price, {% /ntd %}in cash.` The comment
  range took in the space, so verification failed with `comment 1 covers
  space outside its anchor`. The body keeps the spaces as it does without
  notes, and the comment now covers the anchor text without the whitespace at
  its edges, formatted whitespace and soft breaks included. In footnotes mode the
  reference now follows the trimmed anchor text, before the space, instead of
  after it. (#1756)

- `docx-markdoc create` gives `{% table %}` a `borders` attribute (#1197):
  `all` (the default, unchanged byte for byte) draws every edge and the rules
  between cells, `outer` only the four edges, and `none` no line, for layout
  tables such as signature blocks side by side. Every edge is written in
  `w:tblBorders`, an edge without a line as `w:val="none"`, so a table
  style's table borders cannot draw it; `create` writes no table style and
  no cell borders. Any other value fails with `INVALID_TABLE_BORDERS`. `pull`
  reads a table's borders as what each edge draws, so a borderless table whose
  `none` edges Word drops on save pulls as unchanged instead of being refused
  with `PULL_TABLE_STRUCTURE`, while a border the default table style (with
  the styles it is based on) would draw, as a table or a cell border, is
  reported, as is a border or cell margin a row's `w:tblPrEx` changes. The README's signature-page recipes gain a
  borderless-table variant, one cell per party, in which a long party name
  wraps inside its own column and each block pulls one party at a time.

- `docx-markdoc pull` maps header and footer edits back into a creation source
  saved with Windows (CRLF) line endings. It looked for the frontmatter
  fences as `---` followed by LF only, so in a CRLF source a header or footer
  edit was reported as `PULL_HEADER_UNMAPPED` with a misleading reason
  (`Unsupported block syntax 'hr'`), and the pull stayed incomplete. Pull now
  plans on the source as Markdoc reads it (CRLF and lone CR read as LF) and
  finds the frontmatter as Markdoc does, a byte-order mark or whitespace
  around a fence included. It writes the pulled source in the source's own
  line endings: a CRLF file stays CRLF, and in a mixed file each kept line
  keeps its ending, however far apart the edits are, and a rewritten line
  takes the ending of the line it replaces. Body edits and added paragraphs in a CRLF source no longer
  introduce LF lines either. (#1742)

- `compareDocuments` publishes a redline when the revision turns different
  even-page headers and footers (`w:evenAndOddHeaders`) on or off. That switch
  lives in the settings part, which takes no revision, so no redline can
  carry its change; the comparison refused such revisions with
  `UnsupportedTextBoxRevisionError` whenever an even page moved onto another
  story. It now does what Word's comparison does: the redline keeps the switch
  on when either document has it on, and tracks the even headers and footers
  as inserted (switch turned on) or deleted (switch turned off). The switch is
  reported as an `unrepresentedChanges` entry with scope `settings`, with a
  warning naming the projection whose even pages differ from its source
  document: Reject All when the switch was turned on, Accept All when it was
  turned off. A new even story is now tracked as inserted rather than
  redlined against the default story the original showed on even pages.
  Every other page and story is still checked. (#1665, #1678)

- `docx-markdoc compile` edits the text beside an inline content control
  (#1748). A paragraph holding a `w:sdt`, such as a company name bound to a
  custom XML part, was refused whole with `UNSUPPORTED_EDIT_STRUCTURE`, even
  for an edit away from the control, though import gave it an ordinary
  anchor. Compile now keeps each inline control as one unit, byte for byte
  (`w:sdtPr`, alias, tag, placeholder, data binding and content), changes the
  text around it, writes text typed at its edge outside it with the
  formatting of the plain text beside it, and takes an inserted paragraph's
  formatting from text outside it. An edit inside a control, across its
  edge, deleting its paragraph or retaining formatting inside it fails with
  `CONTENT_CONTROL_EDIT_UNSUPPORTED`, naming the control's alias and tag, in
  compile and in `validate`. Where the tracked comparison rewrites a
  control's markup without changing its text, compile restores the source
  control. The certificate fails with `CONTENT_CONTROL_PROJECTION_FAILED`
  unless the clean document and the tracked document's live and inserted
  controls keep each control byte for byte, and each control the tracked
  document shows deleted keeps its source `w:sdtPr` and text, so
  `delete-table-row` and `insert-table-column` keep working beside controls. A control nested in another inline element
  keeps its paragraph read-only. `ImportResult.contentControls` and new CLI
  lines list the protected controls and read-only paragraphs, so import and
  compile agree on what is editable. Block-level controls work as before.

- `compareDocuments` lists style-definition differences it cannot track in
  `unrepresentedChanges` with scope `style`: a style defined in one document
  only, and a changed `w:basedOn`, `w:next` or table-style property. These
  were previously neither tracked nor listed (#1593).
- The `docx-markdoc` README gains signature-page recipes built from existing
  primitives (#1709): a page break after a legend, one `paragraph-layout`
  paragraph per party with `\` line breaks and `keep-lines=true`, a signature
  rule drawn by an underlined TAB, an optional `By:` line for an entity that
  signs through another, and two blocks side by side on three tab stops with
  no table. No tag is added; `{% signer %}` is unchanged. A test builds both
  recipes from the README and renders them.
- `docx-markdoc create` gives `{% paragraph-layout %}` a `tabs` attribute: tab
  stops written as `w:tabs`, separated by commas, each a position in inches
  from the margin (`0.25` to `7.5` in steps of `0.25`), an alignment (`left`,
  `center`, `right`, `decimal`) and an optional leader (`none`, `dot`,
  `hyphen`, `underscore`), as in `tabs="0.5 left, 6.5 right dot"`. In a
  paragraph-layout paragraph a typed TAB becomes a `w:tab` run. A TAB at the
  start or end of a source line, which Markdown would drop, fails with
  `INVALID_PARAGRAPH_LAYOUT`. A style profile's named paragraph style takes
  `tabs` too, and a paragraph's own stops are added to its style's. The
  read-back, the source round trip and the named-style check compare tab
  stops and the count of tab runs, each with negative controls. `pull` writes
  TABs in paragraph-layout paragraphs, and writes an added paragraph with tab
  stops as a `{% paragraph-layout tabs="…" %}`. The PDF word check reads a
  leader drawn into the words around a TAB. The README has recipes built only
  from these attributes: an exhibit index, a table-of-contents line with dot
  leaders and a right-aligned page number, and a signature line. docx-core's
  tab stops gain the `decimal` alignment and the `hyphen` leader, and a tab
  run may carry run formatting and a character style, so a TAB inside bold or
  underlined text keeps that formatting. (#1710)

- `docx-markdoc validate --create` and `create` take a new `--warn-on-bare-xref` flag
  that reports section references typed as plain text. Each
  `Section 1.01`-style or `Article IV`-style reference outside an
  `{% xref %}` prints `warning XREF_BARE_TEXT: … (line N)` on stderr, naming
  the `{% #id %}` whose number it matches now (computed as for the xref's
  cached result) and the markup to paste over it; `validate --create` also
  lists the warnings in its JSON. Undotted forms (`Section 2(b)`) are reported
  only when a target has that number; where an xref cannot stand (a note
  anchor, a heading listed by `{% toc /%}`) the warning names the target
  without markup. Nothing is rewritten, the outputs are unchanged and the exit
  code stays 0; `--fail-on-bare-xref` implies the scan, makes each one an
  error and writes nothing. Without either flag nothing is scanned: no
  warning, no `warnings` key, and the same output and exit code as before.
  Typed references are how most agreements are written (an NVCA stock
  purchase agreement drew 48 warnings, the ILPA model LPA 303, some on
  regulation citations), so a reference to another document needs no tag;
  under `--warn-on-bare-xref`, `{% literal %}` is one way to silence a warning.
  `--warn-on-bare-xref` without `--create` is a usage error for `validate`. The library
  takes `warnOnBareXref` in `createDocumentFromMarkdoc` and `lintCreationSource`, and
  `lowerCreationMarkdoc` takes `{ scanBareReferences }`; `bareReferences` is
  empty without them. An `{% xref %}` naming a missing id is still
  `XREF_UNKNOWN_ID` in every mode. (#1711, #1741)
- docx-compare refuses a document far too large for the heap instead of
  letting Node run out of memory. Each input's paragraphs are counted at admission;
  past the new `limits.maxParagraphs` (default 5,000) the comparison throws a
  `DocumentTooLargeError` (code `DOCUMENT_TOO_LARGE`, family
  `ComparisonInputError`) carrying both counts and the limit, also when
  errors are redacted. The default comes from measurement on long contracts:
  heap grew by about 0.3 MB per paragraph, 6,000 paragraphs just fit a 2 GB
  heap, and a 12,640-paragraph contract set needs about 3.9 GB. The count is
  a heuristic, not a memory bound: dense paragraphs or large headers and
  notes can still exhaust a small heap. Raise the limit together with
  `--max-old-space-size`; the README's "Document size and memory" section
  gives the heap each size needs. The `docx-comparison` and `safe-docx
  compare` CLIs and `docx-markdoc compile`/`verify` take
  `--max-paragraphs <n>`; the MCP `compare_documents` tool takes the
  operator's `SAFE_DOCX_COMPARE_MAX_PARAGRAPHS` and returns the refusal as
  `DOCUMENT_TOO_LARGE` with both counts. (#1725)
- `docx-markdoc create` writes notes to draft. An inline
  `{% ntd id="…" %}…{% /ntd %}` marks the anchor text and top-level
  `{% rationale for="…" visibility="internal|external-facing" %}` blocks
  attach notes to it. `--notes comments` (the default) makes each
  external-facing note a Word comment over exactly the anchor;
  `--notes footnotes` makes it a footnote after the anchor, opened by a
  "Note to Draft:" lead-in set in the style profile (`noteLeadIn`,
  `noteLeadInStyle`); `--notes none` drops them. The `notes:` frontmatter key
  sets the mode when the option is absent. Internal notes never reach the
  DOCX unless comments mode runs with `--dangerously-include-internal-comments`,
  which renames every output `<stem> - INTERNAL COMMENTS INCLUDED`. Other
  rationale attributes (such as `precedent=`) are metadata, never rendered.
  The certificate's new `notes` check verifies the placement and that no
  dropped note's text appears in any part of the package, with negative
  controls; `pull` refuses sources with notes. docx-core generation gains a
  `commentRange` inline for comments over a span of a paragraph. (#1708)
  Text the source renders anyway is left out of that leak search, so an
  internal note may quote the clause it discusses without failing the build;
  the rest of the note is still searched, and the certificate's
  `leak.shownTexts` and `leak.fullyShownNotes` replace `leak.ambiguous`. (#1747)
- `docx-markdoc create` can declare named paragraph styles. A style profile's
  `paragraphStyles` (for example `{"Definition": {"basedOn": "Normal",
  "indentLeftIn": 0.5, "indentHangingIn": 0.5}}`) are written to styles.xml,
  and `{% paragraph-layout style="Definition" %}` applies one through
  `w:pStyle` instead of direct indents, so a reader who adds a definition in
  Word can apply the same style and a house-style change edits one place. A
  style takes the paragraph-layout vocabulary (alignment, indents, spacing
  before and after, keep flags); the tag's other attributes still apply as
  direct overrides. A style name the profile does not define fails with
  `UNKNOWN_PARAGRAPH_STYLE` before any output, in `create` and
  `validate --create`. The build reads each named style back from styles.xml
  against the profile, and `pull` writes a paragraph added in a named style
  as a styled tag. (#1712)
- `docx-markdoc create` can style every cross-reference. A style profile's
  `crossReference` (for example `{"styleName": "Cross Reference",
  "underline": "single"}`; both keys optional, `"underline": "none"` for a
  style without underline) writes a character style and applies it through
  `w:rStyle` to every run of each number `{% xref %}`'s REF field, and to the
  `Section ` of `format="section"`, in the body and in footnotes, so the
  formatting survives a field update. Text references never take it;
  `{% xref ... style="none" /%}` keeps it off one reference. Without the key
  the output is unchanged. A new `crossReferenceStyles` certificate check
  reads the style back from every field. docx-core text runs and number
  cross-references admit `characterStyleId`. (#1713)
- `docx-markdoc create` admits bookkeeping keys in the frontmatter. A key
  that starts `x-` (`x-version: 3`, `x-description: …`) takes any one-line
  value and is never rendered, checked against the fixed keys or written to
  the document properties, so the DOCX is byte-identical to the build
  without it; only the source-wide control-character check still applies.
  `validate --create` admits it the same way and `pull` keeps the line.
  Every other unknown key still fails with `UNSUPPORTED_CREATION_FRONTMATTER`,
  and the message now names the key a near miss most likely means
  (`titel` → `title`) or, otherwise, explains the `x-` namespace and, when
  one exists, gives the line rewritten as metadata (`x-version: 3`).
  Before, an author had to strip such lines before every build. (#1707)
- Security: `DocxArchive.load` refuses a package whose entry names could
  resolve outside an extraction folder (`..` segments, absolute or drive
  paths, backslashes) or that it stores twice, naming the entry, checking
  the names as the ZIP central directory records them rather than after JSZip
  quietly rewrites `../word/document.xml` over the real part. The safe-docx
  `grep` tool still takes regular expressions, for DOCX, ODF and Google Docs
  alike, but refuses backreferences and nested repetition such as `(a+)+` and
  stops the regex matching itself after 5 seconds with `SEARCH_TIMEOUT`
  (loading the document and serializing XML are outside that bound). Two
  linear-time rewrites remove polynomial backtracking from creation
  frontmatter parsing and plain-text export.
- Security: the same ZIP entry-name check now runs in `docx-markdoc pull`
  (refused with `PULL_UNREADABLE_DOCX`), the `docx-markdoc import` theme
  read, docx-compare input admission (refused with the new
  `INPUT_UNSAFE_ENTRY_NAME`, or `INPUT_DUPLICATE_ENTRY`, before any entry
  is read) and odf-core's `OdfArchive.load` and `validateOdfArchiveSafety`
  (`Invalid ODF: unsafe entry path …`, `INVALID_ODF_ARCHIVE` from the
  safety check). A crafted `../word/document.xml` or `../content.xml` can no
  longer hand these readers a different body than the one the authoring
  application shows. `@usejunior/docx-core` exports
  `assertSafeZipEntryNames`. (#1738)
- `compareDocuments` statistics gain two fields, `styleDefinitionChanges`
  and `numberingLevelChanges`, which the MCP `compare_documents` tool and the
  `compare-two` CLI report too. Each counts the formatting-change records
  (`w:pPrChange` / `w:rPrChange`) the comparison writes into style
  definitions and the document defaults, or into list levels (such as a
  changed indent). Before, a redline whose only difference was a style, for
  example `Normal`'s font size, reported every count as 0, so a caller
  reading the stats concluded that nothing changed. `formatChanges` still
  counts direct formatting in the stories only, and every other field keeps
  its meaning. The fields are additive. (#1703)

## 0.27.0

**Breaking for `@usejunior/docx-compare` callers.** The package is pre-1.0,
so these ship in a minor release; the README's "Breaking migration" section
gives the replacement for each. (#1702)

- `compareDocuments` errors are redacted by default (`errorDetail:
  'redacted'`): an error carries no document text unless the caller passes
  `errorDetail: 'full'`. The `docx-comparison` and `safe-docx compare` CLIs,
  the MCP `compare_documents` tool and docx-markdoc pass `'full'`, so their
  messages are unchanged.
- `engines.node` is `>=20.16.0` (the first Node 20 with
  `process.getBuiltinModule`).
- The `./dist/*` deep-import path is removed from the export map.
- The 23 exports deprecated in 0.26 are removed from the package root,
  including `compareDocumentsAtomizer` (use `compareDocuments`), `countWords`
  and `hasFldCharInsideDel`.
- `orphanBookmarkRepaired` is no longer a `ComparisonDegradationKind`; it was
  never reported.

Comparison:

- Production hardening of `@usejunior/docx-compare` (#1701): typed errors in
  families with stable codes; input-safety limits on archive size, part count
  and XML depth; a `timeBudgetMs` deadline; `result.diagnostics` reporting
  degradations; a `/markdoc` subpath for revision attribution; and fixes for
  move-range and bookmark ids, VML shape ids across parts, footnote
  continuation notices, footnote citations that differed only in revision
  stamps, and repeated paragraph ids that Microsoft Word refused as corrupt.
  The `docx-comparison` CLI refuses to overwrite an existing output without
  `--force`, prints errors as JSON and exits with a code per error family.
  (#1533, #1056, #1023, #1594, #209, #1595, #1149, #937)
- A redline of a document with an equation is schema-valid again: an Office
  Math run kept its `m:rPr` after its `w:rPr`, so every such redline failed
  validation, even when the equation was unchanged. (#1706)
- Comparison tracks list-definition changes in `numbering.xml`, so Reject All
  restores the original numbering and indents. (#1644)
- Package parts are found through their relationships rather than Word's
  conventional paths, in docx-core and comparison, so a document whose styles,
  numbering or notes parts have other names is read and written correctly.
  (#1645)

Accept, reject and MCP tools:

- `accept_changes` and `reject_changes` resolve style-definition revisions in
  `styles.xml`, so rejecting a comparison of a style-only change shows the
  original style. (#1586)
- A selective reject keeps a surviving table-row insertion or deletion marker
  after the restored row properties, where the schema puts it. (#1647)
- `has_tracked_changes` and `extract_revisions` check every story that accept
  and reject resolve (headers and footers a section selects, notes, comments,
  the glossary), not only the main body, and say what they checked in a new
  `scope` field. Style and numbering definition changes are included with
  `include_definition_changes`. (#1643)
- Paragraph bookmarks are derived faster on Word-authored documents;
  bookmark names and ids are unchanged. (#1617)

docx-markdoc:

- `{% paragraph-layout %}` accepts `indent-first` for a first-line indent.
  (#1605)
- `{% paragraph-layout %}` accepts the OOXML spellings `keepNext` and
  `keepLines`, and an unknown attribute or value gets a "did you mean" hint.
  (#1640)
- `{% esign-anchor %}` places a searchable e-signature marker in white text
  for PDF signing tools. (#1607)
- A failed `docx-markdoc create` removes the output directories it made.
  (#1627)

Also in this release:

- `compareDocuments` tracks a header or footer that holds a simple field
  (`w:fldSimple`, such as Word's `Page <PAGE>` footer) when the header or
  footer is attached, dropped, or comes or goes with a section break. Before,
  only the runs inside the field were tracked, so the field stayed live:
  Reject All of an added page-number footer would still have shown the page
  number, and the comparison refused with `UnsupportedTextBoxRevisionError`
  instead of publishing that. The field is
  now tracked in its equivalent complex form, so Accept All and Reject All
  show the revised and the original footer. A simple field that already sits
  in a tracked insertion or deletion inside the story (through a content
  control or custom XML element) is left as it is, and such a comparison
  still refuses. (#1663)
- `docx-markdoc create` can set text in small capitals. Wrap inline text in
  `{% smallcaps %}…{% /smallcaps %}` to give its runs `w:smallCaps`; text
  outside the tag, such as an article label or the period after a title,
  stays in ordinary letters. It nests with bold, italic, `{% u %}` and
  fill-ins, and `pull` writes it back, both around edited text and for a
  paragraph added in Word. Agreements commonly set article titles in small
  caps; until now a created document had to use plain capitals. Formatting
  tags inside a `{% tc %}` entry are now checked for attributes and text like
  any other. (#1606)
- Footnote and comment text keeps small caps. `docx-markdoc create` builds
  `{% smallcaps %}` inside a `{% footnote %}`, and a footnote
  `{% xref show="text" /%}` whose target holds small caps, instead of
  refusing them. Annotation import keeps a run's small caps as
  `{% annotation-run smallcaps=true %}` (or `smallcaps=false` for a direct
  off over a small-caps style), and comment and footnote projection write it
  back as `w:smallCaps`. `read_file` output is unchanged. (#1622)
- `docx-markdoc pull` writes words typed at the end of a `{% u %}`,
  `{% smallcaps %}`, bold or italic span inside the span's markup, and words
  deleted there from inside it; before, they went after the closing tag and
  the pull was left incomplete. Text typed in plain formatting right after a
  span still stays outside it. (#1623)
- `docx-markdoc pull` writes words typed at the end of one formatted span and
  at the start of the next, with one plain space between them
  (`**Left New** **New Right**`), inside each span's markup, and deleting them
  again from inside each span. Before, the two edits were pulled as one
  insertion into the second span and the pull was left incomplete with
  `PULL_REBUILD_DIFFERS`, or `PULL_EDIT_NOT_VERIFIED` for the deletion. (#1638)
- `docx-markdoc import` keeps comment and footnote text that looks like a
  formatting tag as text. A comment reading `Use <b>bold</b> here.` imported
  as bold "bold" with the `<b>` and `</b>` gone, and a compile that
  re-projected the comment wrote that back; the same happened with `<i>`,
  `<u>`, `<highlight …>` and `<font …>`. Import now reads each run's text and
  formatting from the run itself instead of re-parsing `read_file`'s tagged
  text, which does not escape tag characters. `read_file` output is
  unchanged. (#1637)

## 0.26.1

0.26.0 was tagged (`v0.26.0`) but never published to npm: the release
coverage run timed out on a round-trip oracle test. 0.26.1 is the first
published release that carries the 0.26.0 changes listed below, plus these
fixes merged since:

- Comparison now tracks changes to style definitions, so Reject All restores
  the original formatting. (#1581)
- A footnote or endnote whose only change is its comment text or hyperlink
  target keeps both sides, and an unchanged renumbered note stays live.
  (#1577, #1580)
- Table rows and cells: a row or cell whose prior revision records differ
  under unchanged properties is recorded; a revised cell with a prior record
  keeps a single `w:tcPrChange`; a prior `w:pPrChange` keeps its author when
  the comparison matches it. (#1571, #1573, #1576)
- A whole inserted or deleted block container that carries custom XML markup
  ranges is tracked, and accept/reject resolve `customXml` insertion and
  deletion ranges. (#1569, #1575)
- A comparison whose input has a prior inserted paragraph mark now completes;
  a text box that holds a comment anchor is compared; `continuationNotice`
  notes survive accept and reject. (#1567, #1568, #1570)
- Headers and footers: changes beside an added or removed section break are
  tracked (including Word's unlinked text-box footer), lifecycle stories that
  hold a content control or table are tracked, and represented entries are
  dropped when fields read other stories. (#1560, #1561, #1562, #1563)
- Tests: nested revision shapes for tracked inputs are pinned (#1564), and
  the round-trip oracle timeout is raised so the release coverage run passes
  (#1582).
- Site: an unlisted browser comparison prototype page. (#1583)

### Changes first tagged as 0.26.0 (unpublished)


- `compareDocuments` accepts `date: null` to write no `w:date` on the
  revisions it creates, in the body, headers, footers, notes, comments and
  text boxes (`w:date` is optional in ECMA-376). Revisions already in the
  inputs keep their dates; an omitted `date` still means now. Both
  `docx-comparison` and `safe-docx compare` gain `--no-date`, and the MCP
  `compare_documents` tool gains `revision_date` (`'now'` default, `'none'`,
  or an ISO 8601 date-time). (#1495)

- With `date: null` / `--no-date` / `revision_date: 'none'`, move-range start
  markers (`w:moveFromRangeStart`, `w:moveToRangeStart`) now carry the fixed
  date `1970-01-01T00:00:00Z` instead of no date, because the schema requires
  `w:date` on them; outputs with detected moves previously failed schema
  validation. All other new revisions still carry no date. (#1528)

- **Behaviour change:** `compareDocuments` in `@usejunior/docx-compare` and
  the `docx-comparison` CLI now default to `revisionGrouping:
  'readable-semantic'`, the default the MCP `compare_documents` tool already
  used, so the library, both compare CLIs and the MCP give the same redline
  for the same pair. A rewritten passage reads as one deletion and one
  insertion instead of alternating word by word; Accept All and Reject All
  are unchanged. To keep the old output pass `revisionGrouping:
  'token-minimal'` (or `--grouping token-minimal`). The default is defined
  once as `DEFAULT_COMPARE_REVISION_GROUPING`. Both `docx-comparison` and
  `safe-docx compare` gain `--grouping <readable-semantic|token-minimal>` and
  `--no-moves`. (#1494)

- The MCP server reads, edits and attaches headers and footers.
  `get_headers_footers` returns each section's default, first and even
  header and footer, including inherited ones, with paragraph ids that
  `replace_text` and `insert_paragraph` accept, tracked in the header or
  footer part in a tracked session. `set_header_footer` gives one section its
  own header or footer from text and PAGE/NUMPAGES fields (or an existing
  part, or links it to the previous section), writes the part, relationship
  and content-type override, keeps the following sections' headers and
  footers, and records `w:sectPrChange` when tracking. (#1050, #1051, #1052,
  #1200)

- `docx-markdoc create` writes agreements in the run-in house style
  ("2.01 Engagement. Text …"): `{% run-in-paragraph level="article|section|clause|subclause" heading="…" %}`
  gives a paragraph a live legal number carried by a Word multilevel list, and
  `{% xref %}` to it reads "Section 2.01(a)" with a REF field whose cached
  result matches. `{% toc /%}` adds a table of contents with its entries already
  written, from headings, run-in articles and sections and `{% tc %}` entries,
  and `page-number-format: lower-roman` / `upper-roman` with
  `{% section page-number-start=1 /%}` numbers a front-matter section i, ii, iii
  and restarts the body at 1. (#1417, #1426)

- A field that crosses the boundary of a block-level content control
  (`w:sdt`) or custom XML element (`w:customXml`), beginning inside the
  container and ending outside it or the reverse, no longer corrupts the
  redline or aborts the comparison when the field's halves change sides. A
  container both documents hold now pairs, and the paragraphs holding the
  field's halves are tracked as deleted and inserted, so Accept All and
  Reject All each keep exactly one copy of the field. Previously some of these
  comparisons failed with a `fieldStructure` error, and others published a
  redline whose Accept All held an extra empty field (begin, separate and end
  with no instruction) and whose Reject All held an empty container, with the
  container listed in `unrepresentedChanges`. A container only one document
  holds, or whose identity changes, is tracked whole as before, with the
  deleted half of the field kept inside its deletion. (#1462)

- A table row inserted into or deleted from a header or footer table, or a
  table inside a header or footer text box, is now tracked as a whole row
  (`w:trPr/w:ins`, `w:trPr/w:del`), as in body tables, instead of the header
  or footer being listed in `unrepresentedChanges`. This covers default,
  first-page and even-page headers and footers, rows beside a `PAGE` field
  row, and a row whose cells merge within an unchanged grid, which is
  replaced by a deleted and an inserted row. Header, footer and text-box
  stories are now compared under the main-body table-topology guard first,
  so such a merge inside a text box is no longer emitted as revisions
  wrapped around cells; a table change the guard refuses in a header or
  footer part is listed, and a text-box story the guard refuses keeps its
  previous comparison. Inserting or deleting a row that holds a field, content control
  (including a cell-level one), drawing, nested table or table-property
  exceptions (`w:tblPrEx`), a change to a row's table-property exceptions,
  a row change in a header or footer table that sits beside a text box in
  the same part, or a whole table, is still listed. (#1393)

- A block-level content control (`w:sdt`) or custom XML element
  (`w:customXml`) that holds a field such as `REF` or `PAGE` now pairs across
  a boundary move, as one without a field does: only the paragraph that moved
  into or out of the container is tracked, instead of the whole container
  being deleted and reinserted with both emptied containers listed in
  `unrepresentedChanges`. The same holds when the moving paragraph itself
  holds a complete field. (#1459)

- A formatting-only change (bold, font size, alignment, paragraph-mark
  formatting) in a header or footer paragraph that also holds a field such as
  `PAGE`, a content control or a drawing is now tracked with `w:rPrChange` /
  `w:pPrChange`, as in body text, instead of being listed in
  `unrepresentedChanges`. This includes formatting on the field's own runs
  and inside a content control, in default, first-page and even-page headers
  and footers. A change to the field instruction, to a content control's own
  properties, or adding or removing a field or content control is still
  listed. (#1392)

- Inserting or deleting a whole block-level content control (`w:sdt`) or
  custom XML element (`w:customXml`), in the body or in a table cell, no
  longer makes `compareDocuments` fail with
  `UnsupportedBlockContainerRevisionError`. No revision can wrap the
  container itself, so, as Word shows an inserted content control, the
  container is published and every paragraph mark and run inside it is
  marked inserted or deleted; a table inside it has each row marked.
  Accept All and Reject All remove the content, but the container stays
  behind empty (holding one empty paragraph) in Reject All of an inserted one
  and Accept All of a deleted one, so each such container is listed in
  `unrepresentedChanges` with the `contentControl` scope and `element`
  `sdt` or `customXml`. A container that moved is tracked as deleted and
  inserted, not as a move. Inside a text box or a footnote or endnote, whose
  stories do not publish `unrepresentedChanges`, the comparison still refuses
  the container with `UnsupportedBlockContainerRevisionError`, which now
  names the part in `partPath`. (#1386)

- A header or footer that gains or loses a text box no longer makes
  `compareDocuments` fail with `UnsupportedTextBoxRevisionError` ("inserted
  or deleted ancillary text-box topology is not supported"). Boxes in a
  header/footer part now pair by anchor identity, as in the main document;
  a box with no counterpart is tracked in that part as an inserted or
  deleted anchor run, with every paragraph and run of its story marked the
  same way, in every stored copy, while a paired box's text edit stays
  tracked inside the box. This covers default, first-page and even-page
  headers and footers. A header/footer box whose anchor identity changed,
  or a DrawingML-only box against a VML-only box with no identifier in
  common, is now tracked as replaced instead of refused. (#1384)

- A text box stored only as DrawingML (`wps:txbx` with no VML fallback) no
  longer makes `compareDocuments` fail with `UnsupportedTextBoxRevisionError`
  ("the containing VML shape scaffold could not be paired"), in the main
  document or a header/footer: its `wps:wsp` host is now fingerprinted and
  the edit is tracked inside the box. A box stored one way in the original
  and another in the revised document (VML only, DrawingML only, or twinned
  in `mc:AlternateContent` by a newer Word) pairs on the identifier of the
  spelling both store; the original takes the revised storage around its own
  story, so every stored copy carries identical tracked text and Word and
  older readers show the same redline. Previously the main story tracked such
  a box as deleted and reinserted, and a header/footer refused it. A pure
  re-save (storage changed, text unchanged) shows no text revision; the
  spelling only one side stores is listed with the `drawing` scope, since it
  may draw the box differently. (#1383)

- Document properties can be chosen or left out (#1201). `docx-markdoc
  create` reads three new frontmatter keys: `modified` (the
  `dcterms:modified` date, which used to always equal `date`),
  `last-modified-by`, and `application` (the `Application` in
  `docProps/app.xml`; `application: none` leaves it out, and without the key
  it stays `safe-docx`). `author` remains the `dc:creator`. The summary line
  names the dates it wrote and says when they are the fixed 2006-01-01
  default because the frontmatter has no `date`. A new certificate check,
  `checks.properties`, reads the properties back from the DOCX against the
  frontmatter, with a negative control. Sources without the new keys build
  the same bytes as before. `generateDocx` accepts the same properties as
  `meta.modifiedIso`, `meta.lastModifiedBy` and `meta.application` (null
  omits it), and now refuses meta values that are not W3CDTF dates or hold
  characters XML cannot carry. The Safe-DOCX MCP server gains
  `get_document_properties` and `set_document_properties` for existing DOCX
  files: a closed set of core properties (title, subject, creator, keywords,
  description, category, content_status, language, last_modified_by,
  revision, created, modified) and extended properties (application,
  app_version, company, manager, template). A write changes only the named
  elements, creates a missing `docProps` part with its relationship and
  content-type override, and is listed in the save report's non-revision
  change manifest, because document properties have no tracked-change form.

- A `w:sym` symbol character (a Wingdings checkbox or bullet, common in legal
  forms) is now part of the paragraph text. `read_file` and `grep` show it,
  and `replace_text`, `add_comment` and `add_footnote` can address it.
  Previously the symbol was invisible, and every offset after it in the
  paragraph was short by one. It counts as the character it stands for: the
  symbol font's codepoint, usually a private-use character such as U+F0A8.
  A symbol whose `w:char` is missing or unusable counts as U+FFFD. Every
  walker that measures paragraph text shares one definition, so edits,
  comment anchors, footnote references, the document view and table cell
  text address the same characters, including a symbol in the middle of a
  run. Two published identities change for symbol-bearing paragraphs:
  - The `_bk_*` paragraph anchor names that safe-docx generates change
    for the paragraph and its previous and next paragraphs, because they
    are seeded from that text. This applies only to paragraphs without
    `w14:paraId`, in a document that does not already carry `_bk_*`
    bookmarks.
  - `content_fingerprint` and `portable_paragraph_ref` values change for
    those paragraphs, so values stored before this release must be
    refreshed. A stale value can fail to resolve, or can resolve to another
    paragraph whose text matches the old symbol-less text.

  A range that covers a symbol deletes it as part of the tracked change, as
  before (#1044). A formatting-only edit over a checkbox keeps it as the same
  `w:sym` with its font, and literal text beside it stays text. More
  generally, a symbol in the unchanged leading or trailing part of a
  replacement is written back as a `w:sym`. A symbol character typed in the
  changed part is written as text. The `replace_text` warning about removing
  a symbol "not shown in the paragraph text" is retired, because the symbol
  is now shown there. (#1046, #1045, #797)

- A header or footer change the redline cannot carry (a resized logo or
  shape, listed in `unrepresentedChanges`) no longer makes `compareDocuments`
  fail with `UnsupportedTextBoxRevisionError` ("package projection
  validation") when another header, footer or header/footer text box is
  edited. The edited slot is tracked and keeps exact Accept All / Reject All
  parity; the listed slot is carried as the revised part, stays listed, and
  the projection check holds it to the revised part's own Reject All. A
  listed slot is excluded from the original-side check only while it stays
  listed and no story comparison wrote it. (#1391)

- A part whose start tag repeats a namespace declaration, such as
  `<w:document xmlns:w="…/main" xmlns:w="…/main">`, no longer makes
  `DocxDocument.load()`, `compareDocuments()` or the MCP open path throw a raw
  xmldom `ParseError: Attribute xmlns:w redefined`. A repeated attribute is not
  well-formed XML (XML 1.0 §3.1, "Unique Att Spec"), but an exact repeat binds
  the prefix to the same URI either way, so it is dropped and the part loads;
  re-serialized parts declare it once, while parts passed through untouched
  keep their source bytes. A repeat with a different URI is ambiguous and fails
  with `XmlPartParseError` naming the part (and original/revised side), caused
  by the new `XmlNamespaceRedeclarationError`. The repair runs only after that
  specific parse error, so ordinary parts are parsed exactly as before. An
  external benchmark hit this on 7 of 803 public pairs. (#1032)

- `docx-markdoc create` admits a `{% paragraph-layout %}…{% /paragraph-layout %}` block tag that
  gives body paragraphs their own layout from a closed vocabulary: `align`
  (`left`, `center`, `right`, `justify`), `indent-left` and `indent-hanging`
  (0.25 to 2 inches in quarter-inch steps; the hanging indent no larger than
  the left one). It covers a flush-left address block or notice line in a
  justified document and a definitions list whose wrapped lines line up under
  a hanging first line. The read-back checks every paragraph's direct `w:jc`
  and `w:ind` against the lowering, and the round trip checks each tagged
  paragraph's layout against the source alone, each with negative controls; a
  malformed tag fails with `INVALID_PARAGRAPH_LAYOUT`. `pull` carries edits inside the
  tag, and writes a retyped paragraph that keeps its alignment and indent back
  in the tag. (#1424)

- Documents built by `docx-markdoc create` no longer stretch a justified line
  that ends in a manual line break (`\`): `word/settings.xml` now sets
  `w:doNotExpandShiftReturn`, a Word compatibility setting that LibreOffice also honours, so address
  blocks and venue lines keep normal word spacing. Every created document's
  bytes change once. `generateDocx` gains the opt-in
  `DocumentSpec.compatibility.doNotExpandShiftReturn` that writes it. (#1196)

- `unrepresentedChanges` no longer lists section, header or footer changes
  the redline already carries. Sections were compared by index, so after a
  section break was added or removed every later section was reported as
  changed, added or removed, along with its header and footer slots, even
  when Accept All and Reject All showed every page correctly. An entry is
  now dropped only where Reject All of the redline reproduces the original
  and Accept All the revised document at that section, in that scope:
  section properties, or the header/footer story each page shows after
  inheritance. This covers a section break carried on a tracked paragraph
  mark, a `w:sectPrChange` whose snapshot names every live property, and a
  header/footer text-box edit redlined in its part. Entries stay listed when
  the redline does not carry the change, including a `w:sectPrChange`
  snapshot that omits a live property Word's Reject All would keep (a new
  `w:titlePg`, or `w:orient` on a page turned landscape), a break change on
  a paragraph mark that already carries a revision, a header/footer slot
  dropped from a surviving section, a header/footer part with no text added
  or removed (its empty paragraphs or text box still take up room),
  `w:evenAndOddHeaders` turned off, a changed header/footer field, and every
  header/footer entry while a header or footer holds a field that can show
  another story's content (`REF`, `STYLEREF`, a formula and the like). The
  publication gate reads the same list, so a section divergence is no longer
  admitted on the strength of an index-shifted entry. (#1427, #1181, #1030)

- Resizing, moving or rewrapping a text box whose text was also edited no
  longer fails `compareDocuments` with `UnsupportedTextBoxRevisionError`
  ("scaffold changed"). WordprocessingML has no revision markup for drawing
  geometry (Part 1 §17.13.5 covers run, paragraph, section, table and
  numbering properties), so the text edit is tracked inside the box, the
  redline carries the revised shape, and the box is listed once in
  `unrepresentedChanges` with the new `drawing` scope (public type
  `UnrepresentedDrawingChange`: story, part, visual box ordinal, container
  and name), whose warning says the redline shows the revised shape. Accept
  All reproduces the revised document; Reject All reproduces the original
  text in the revised shape. This covers VML boxes (`style`, `w10:wrap`) and
  Word's twinned boxes (DrawingML `wp:extent`, `wp:positionH`/`wp:positionV`,
  `wp:wrap*` on `wp:anchor` or `wp:inline`, with the VML fallback), in the
  main document and in headers and footers. A header or footer box whose
  drawing alone changed is listed with the `drawing` scope instead of a
  generic header/footer entry. A main-document box whose drawing alone
  changed keeps its native redline (the box tracked as replaced), as does a
  box whose revised drawing names a relationship the original resolves
  differently. A standalone DrawingML box (no VML twin) is still refused
  (#1383). (#1382)

- A hyperlink added to, removed from or pointed at another target inside a
  text box, in the main document or in a header or footer, is now tracked by
  `compareDocuments` instead of failing with `UnsupportedTextBoxRevisionError`
  ("relationship closure changed"). A link retargeted under its old
  relationship id, whose box markup is otherwise identical, was carried with
  the revised target and no revision at all; it is now tracked too. The old
  link is a tracked deletion bound to the original target and the new one a
  tracked insertion bound to the revised target; each relationship the redline
  needs is imported, under an id unique there, into the relationship part of
  the part that owns the box, so a footer box's link lands in the footer's own
  `.rels` (ECMA-376 Part 2 §6.5.3.4). An internal target is matched by
  its payload (bytes and everything it reaches), not its path, so a path the
  owner's package holds with other bytes is imported aside rather than
  reused. The same import carries a text-box
  picture that now names another image part, which is redlined instead of
  refused. A link that exists on one side only is now emitted as
  `w:hyperlink` holding the `w:ins`/`w:del` (a link nested in it likewise),
  in body text as well as text boxes; the reverse nesting failed schema
  validation (Part 1 §17.16.22).
  (#1381)

- A picture or embedded object whose markup is unchanged but whose payload
  changed (image bytes replaced at the same `media/` path, the relationship
  pointed at a new part, an OLE binary or a chart's embedded workbook
  replaced) is no longer carried silently by `compareDocuments`. In the main
  document story the swap is redlined: the original picture becomes a tracked
  deletion bound to a copy of its original payload under a fresh relationship
  id, and the revised picture a tracked insertion. In a header, footer,
  footnote or endnote story, where the redline cannot hold two payloads under
  one relationship id, the picture is listed in `unrepresentedChanges` with
  the new `picture` scope, naming the story part, the relationship id and the
  picture. A final check confirms that Reject All and Accept All of every
  story resolve each picture to the original's and the revised's payload, and
  lists any picture where they do not. A text edit in a text box whose
  picture, object or chart payload also changed under the same relationship
  is now tracked, with the picture listed, instead of failing the comparison
  with `UnsupportedTextBoxRevisionError`. When an imported part has the same
  bytes as the base's but reaches different parts (a chart whose workbook
  changed), the import now copies it aside instead of reusing the base's copy.
  Payloads are compared after decoding URI-encoded targets
  (ECMA-376 Part 2 §6.5.3.4). (#1430)

- Deleting a section break the way Word does it no longer fails the
  comparison with `TaggedPublicationSafetyError ... formattingFidelity` when
  the following section had no header/footer references of its own. Word
  copies the removed section's references onto that section, so Reject All
  names explicitly the parts the original section inherited. The
  formatting-fidelity section check now compares header/footer references by
  the part each section shows once inheritance from earlier sections is
  resolved (ECMA-376 Part 1 §17.10.5, §17.10.2): a reference that names the
  part the section would inherit anyway is not a divergence. A reference that
  changes what a section shows still fails the check. (#1203)

- Format-only Markdoc edits now compile together on adjacent paragraphs with
  near-identical text. Run splitting for underline or highlight no longer
  produces false moves between unchanged paragraphs. Retained-format
  certification failures now name the affected edit IDs. (#1414)

- A text edit inside a text box that also holds a picture (`w:pict` or
  `w:drawing`), an embedded object (`w:object`) or a nested text box is now
  tracked instead of failing the comparison with
  `UnsupportedTextBoxRevisionError`. The picture or object is carried as one
  atomic leaf; a resized or otherwise changed one is a tracked deletion plus a
  tracked insertion. A nested box in a main-document text box is compared as
  its own story, and one inserted or deleted with its enclosing story has its
  paragraphs marked. VML `o:relid` picture references now count toward the
  text-box relationship closure, and the closure now includes the content of
  each internal target part (and, recursively, of the parts it reaches), so a picture or object that names a different
  part, or whose part bytes were replaced at the same path, is still refused
  rather than carried silently. A nested box in a
  header or footer text box is still refused. (#1380)

- A change to a vertical table merge (`w:vMerge`) is now redlined instead of
  failing the comparison with `UnsupportedTableTopologyComparisonError`. That
  covers creating, extending, shrinking or splitting a merge, combining it
  with a horizontal span, and deleting the row where it starts or ends. The
  smallest band of rows that holds every merge the change touches is shown as
  its old rows deleted (ECMA-376 Part 1 §17.13.5.12), then its new rows
  inserted (§17.13.5.17), so Accept All and Reject All each keep whole merges.
  Rows outside the band keep their ordinary redline. (#1397)

## 0.25.1

- Header and footer text edits are now tracked when the section layout also
  changes: a section added or removed, a page-size, orientation or margin
  change, `w:titlePg` switched, or a slot moved to a differently named part
  or from an explicit to an inherited reference. Before, any such difference
  left every header/footer edit in `unrepresentedChanges` and out of the
  redline. A story is now identified by its effective slot (section, kind and
  role after inheritance) and paired through the section alignment the body
  comparison emitted, and a pair is kept only when every page it touches shows
  the original story after Reject All and the revised one after Accept All.
  Turning different even pages on with a new even-page story redlines that
  story against the default story the original showed on even pages, since
  the settings part keeps the revised `w:evenAndOddHeaders`. Still
  unrepresented: turning even pages off, turning them on with no even story,
  structural (scaffold) changes, and text-box stories, which keep the #1204
  checks. (#1390)

- The comparison's header/footer story checks now judge what Word shows
  after Accept All and Reject All, not the literal `w:headerReference` and
  `w:footerReference` elements. They project with Word's carry of a removed
  section break's references (#1144) and resolve each section's header and
  footer through inheritance from the previous section, with `w:titlePg` and
  `w:evenAndOddHeaders` deciding which story each first, odd and even page
  uses; a story that projects to blank (no text, and nothing drawn beyond an
  emptied text box) counts as no story. A redline whose final section names a footer it
  used to inherit is no longer refused. A redline that Word would accept or
  reject into a blank footer, because the carried story replaced the footer
  the section inherited, is now refused with `UnsupportedTextBoxRevisionError`
  instead of being published. So is one where a carried story keeps visible
  content without text (a bordered table, say), and one that turns
  `w:evenAndOddHeaders` on or off alongside a header/footer change, because
  Reject All keeps the revised setting. The resolver behind this
  (`effectiveStoryBindings.ts`) is internal for now. docx-compare's
  `acceptAllChanges`/`rejectAllChanges` lose their undocumented
  `{ carryHeaderFooterReferences }` option; they always carry, as Word does.
  (#1204)

- `docx-markdoc create` no longer fails its PDF word check when a word that
  holds a hyphen, such as `re-evaluate`, wraps right after the hyphen at a
  line end. `pdftotext -raw` reads that as `re-` and `evaluate`. The check
  now rejoins such tokens only when the hyphen token ends its raw line and
  the alignment left exactly the joined word missing at that place, so a
  stray hyphen, or a joined form that differs from the source, still fails.
  Rejoined words are listed under `knownGenerated.wrappedHyphens`. A wrap
  across a page break, or one whose fragment the alignment matched to a
  neighbouring word spelled the same (`re-` `evaluate` before the source
  word `evaluate`), is not rejoined and still fails. (#1289)
  A justified first line that `pdftotext -raw` reads with only some of its
  spaces missing (`alphabravo charliedelta…`, #1291) already passes since
  #1246; a regression test now pins that shape.
- Generated documents can cross-reference their own numbered provisions. In
  docx-core, a body `ParagraphSpec` takes a `bookmark` name, and a
  `{ kind: 'crossReference', bookmark, number?: 'fullContext' | 'paragraph' }`
  inline emits ` REF <name> \w \h ` or ` REF <name> \n \h `, the
  instructions Word's own Insert → Cross-reference writes. Its cached result
  is the number Word shows after updating fields, such as `Section 2.06(b)`
  or `(b)`. That number is computed from the generated body and checked
  against 97 results recorded from Word 16.114. Bookmark ids share the
  comment-id sequence. Names follow Word's Bookmark dialog, and generation
  refuses a target Word would show as `0` or at an unused level's start
  value. `bookmarkNameForSlug` maps kebab-case ids to bookmark names. In
  `docx-markdoc create`, end a numbered list item with `{% #id %}` and write
  `{% xref to="id" /%}`, with optional `number="paragraph"` and
  `format="section"`. An unknown id fails with the id and the line. The
  read-back, round-trip and PDF checks verify each number. "As provided in
  Section 2.06(b)" used to be literal text that went stale when a section was
  inserted; after Word updates fields, every reference shows the new number.
  `docx-markdoc import` now admits REF fields in footnotes and keeps their
  numbers as text. List labels past `z` now read `aa`, `bb`, …, `zz`, `aaa`,
  as Word shows them; 28 used to read `ab`. (#1236)
- `docx-markdoc create` no longer fails its PDF word check when LibreOffice
  exports a justified line without spaces, which it can do when the line
  holds an underlined word. The raw text layer reads such a line as one
  token. The PDF render now also extracts `pdftotext -layout` text, which
  keeps the spaces, and the check splits the token back into words only when
  it spells a run of consecutive source words exactly and the page's layout
  text shows that one reading in a place the raw text does not. It lists the
  line under `knownGenerated.joinedLines`. A word dropped from, added to or
  moved within the line still fails, unless the page's layout text shows the
  source reading in another place where the raw text does not. Required text
  may match a page's layout text. (#1242)
- Generated documents can have footnotes. In docx-core, `generateDocx`
  accepts a `{ kind: 'footnote', blocks: ParagraphSpec[] }` inline in body
  paragraphs and table cells. It writes `word/footnotes.xml` with Word's
  separator notes, `FootnoteReference` reference marks, `FootnoteText` note
  paragraphs and the `footnotePr` list in settings, so the notes number,
  continue across pages and read back through `get_footnotes`. In
  `docx-markdoc create`, `{% fnref id="1" /%}` places a reference and a
  top-level `{% footnote id="1" %}…{% /footnote %}` block holds a one-line
  or multi-paragraph note. Notes are numbered by reference order, and the
  build checks them in its read-back, round-trip and PDF word checks.
  Annotated model forms and memos that cite authority used to need
  `add_footnote` on the finished file, one plain-text note at a time.
  `add_footnote` now also gives every paragraph of a multi-paragraph note the
  `FootnoteText` style; before, only the first paragraph had it. When
  `docx-markdoc import` reads a footnote, it no longer keeps the space after
  the note's number as body text, so import then compile no longer adds a
  second space. (#1237)
- `docx-markdoc create` can underline. Wrap inline text in
  `{% u %}…{% /u %}` to give it a single underline (`w:u w:val="single"`);
  text outside the tag, such as the period after a defined term or a run-in
  heading, stays plain. It nests with bold, italic and fill-ins. The generic
  markdocx engine renders the same tag for any theme. Agreements underline
  defined terms, run-in headings and operator words such as "less"; until now
  a created document had to use bold for them. (#1238)
- Comparison stats now report detected moves. A comparison whose only change
  is a moved paragraph used to report zero for every stats field, so it looked
  identical to an unchanged document. `CompareStats` (and the MCP
  `compare_documents` response) now include `moves`, `movedParagraphs`,
  `moveFromRanges` and `moveToRanges`. Moved content is still not counted as
  an insertion or deletion, and existing fields keep their meanings.
  TypeScript code that builds a `CompareStats` object literal (for example a
  test mock) must add the four fields. (#1210, #940)
- Comparison no longer gives a detected move the same range ID as a tracked
  change already in the input. Move range IDs started at the first unused ID
  and counted up without skipping IDs the input already used, so an input with
  gaps in its IDs could produce duplicate move range IDs. (#1210, #940)
- Rejecting a section-property change that has no recorded prior state no
  longer deletes the section. A `w:sectPrChange` may omit its `w:sectPr`
  snapshot; docx-core `rejectChanges` used to treat that as "no prior
  properties" and removed the whole live `w:sectPr`, so a paragraph-level
  section lost its section break, page setup and header/footer bindings (and
  0.25.0 then moved those bindings to the next section). Now, as in Word 16's
  Reject All and Accept All, only the record is removed and the section is
  kept unchanged. docx-compare `rejectAllChanges` already behaved this way, so
  the two reject paths now agree. (#1205, #987)
- Comparing a document in which a paragraph was split in two, or two
  paragraphs were merged, no longer shows a whole sentence deleted and
  re-inserted. The text stays in place, and the redline records only the
  paragraph mark (inserted for a split, deleted for a merge) and the joining
  space, as Word's own Compare does. Changed paragraph formatting is tracked on
  each resulting paragraph, so Accept All and Reject All in Word give the
  revised and original documents. This applies to plain paragraphs (runs of
  text, tabs and bookmarks); a split or merge involving section breaks, fields,
  footnotes, endnotes, comments, drawings, hyperlinks or earlier tracked changes
  keeps the previous delete-and-insert representation. (#1207, #873)
- The Safe Docx MCP server now depends on `@modelcontextprotocol/sdk` 1.32.1
  (was 1.29.0). (#1177)
- The conformance explorer data is regenerated, so the `w:docDefaults` claim
  rationale matches its source. (#1202)

- `compare_documents` now shows a heavily rewritten passage as one deletion
  followed by one insertion instead of alternating word by word. Its new
  `revision_grouping` parameter defaults to `readable-semantic`;
  `token-minimal` restores the previous word-level redline. The library's
  `compareDocuments` gains the same `revisionGrouping` option and keeps
  `token-minimal` as its default. Grouping works across runs with different
  formatting, absorbs short unchanged words, spaces and punctuation between
  changes, and never crosses moves, fields, bookmarks, comment ranges, note
  references or earlier tracked changes. Accept All and Reject All give the
  same documents in both modes. (#1411)

## 0.25.0

- **Breaking for `docx-markdoc create` sources: bare brackets are now literal
  text.** `[t]he`, `[sic]`, `Section 2[(b)]` and unbalanced brackets are kept
  as written, never highlighted and never an error. Mark a fill-in explicitly
  with `{% fill %}Effective Date{% /fill %}`. It renders as `[Effective Date]`,
  highlighted, and works inside bold or italic text, nested fills and signer
  names (`{% signer date="…" %}{% fill %}Name{% /fill %}, Director{% /signer %}`).
  A source written for 0.24 can opt back into automatic bracket highlighting
  with frontmatter `fill-ins: brackets`. (#1187, #1184)
- **`create` verifies its output against the source independently.**
  - **Round trip:** the created DOCX is re-imported with `docx-markdoc import`,
    and its body and footer paragraphs are compared with text read straight
    from the Markdoc, not from the lowered document model. Only NFC and
    whitespace are normalized. A deleted word, paragraph, table cell and footer
    text must each be detected as negative controls, and mismatches are
    recorded with their source line and the missing and extra words.
  - **PDF words:** a rendered PDF's text layer (`pdftotext -raw`) must match
    the source word for word. List labels, each page's footer and page number,
    table headers repeated across pages, and table rows split across pages
    are worked out from the source, so generated text cannot stand in for a
    missing word. A page break the
    text cannot pin down fails rather than being guessed, and the
    certificate's `pdf.words.limitations` lists those cases. Failures use
    `CREATION_PDF_WORDS_MISMATCH`.
  - **Failure report:** a check that finds a mismatch publishes nothing,
    leaves existing outputs (including the last `<stem>.verification.json`)
    unchanged, and writes `<stem>.failed-verification.json`, named in the
    error. The next successful build removes it. (#1189, #1185)
- **`create --replace` no longer overwrites an edited DOCX.** It rebuilds
  over `<stem>.docx` only when the file is the one the last build certified
  (its SHA-256 matches `docxSha256` in a passing `<stem>.verification.json`).
  An edited DOCX, or one whose certificate is missing, unreadable or failed,
  is refused with `CREATION_OUTPUT_EDITED` and nothing changes. The check
  runs again when publication moves the file aside, so an edit saved during
  the build is caught. `--dangerously-overwrite-edited-docx` rebuilds anyway
  and keeps the replaced DOCX, byte for byte, in
  `.<stem>.create-overwritten-<uuid>/`, named in its output. (#1190, #1186)
- `renderPlainPdf` reads the text layer with `pdftotext -raw` (document order
  for LibreOffice output: table cells row by row, and justified lines that
  end in a manual break kept whole), and its verdict now includes each
  page's text as `pageTexts`. (#1189)

- Accepting or rejecting a tracked section break no longer drops the removed
  section's headers and footers. Word 16 puts the header/footer references on
  the inserted break and leaves the following section linked to previous, so
  rejecting that insertion (or accepting a deleted break) used to leave the
  surviving section with no header or footer. Now, as in Word's Accept All and
  Reject All, the following section receives all of the removed section's
  references when it has none of its own, and keeps exactly its own when it has
  any; its title-page setting and page setup are unchanged. This applies to
  docx-core `acceptChanges`/`rejectChanges` and docx-compare
  `acceptAllChanges`/`rejectAllChanges`, and so also to comparison output,
  which records section-break edits on the paragraph mark since #1171
  (0.24.0). (#1144)

## 0.24.0

- **New: `docx-markdoc create`** builds a new Word document from Markdoc with
  no template. Typical uses are consents, resolutions and certificates.
  - **Outputs:** `<stem>.docx`, `<stem>.txt` (read back from the `.docx`),
    `<stem>.verification.json`, and `<stem>.pdf` when LibreOffice and
    `pdftotext` are installed. Without those tools the PDF check is recorded
    as `not_run`; `--require-pdf` makes that a failure.
  - **Grammar:** headings, paragraphs, quotes and `**bold**`/`*italic*`;
    ordered lists with real `1.` / `(a)` / `(i)` numbering, restarting per
    list; `{% table %}`, `{% center %}`, `{% legend %}`,
    `{% signer name="…" date="…" /%}`, `{% page-break /%}`, and
    `{% section footer="…" page-numbers=true /%}` for next-page sections with
    linked or unlinked footers.
  - **Fill-ins:** `[…]` is highlighted, nesting allowed; `{% literal %}` opts
    out. The default house style is Times New Roman 11pt on all four font
    channels, 8pt after, 1.15 lines and 1" margins; `--style-profile`
    overrides it.
  - **Fails closed:** anything outside the grammar, including leftover
    pseudo-HTML, fails with a line number and the tag to use instead.
  - **Self-checks:** before anything is written, every build checks that the
    package is sound, that the text read back from the DOCX and the footers
    match the source (each with a negative control), that a rebuild is
    byte-identical, and that the brownfield `import` anchors every paragraph.
  - **Publishing:** all outputs are published together; a failure restores
    the previous files or keeps them in a named recovery directory. Runs on
    the same output stem are serialized by a lock file, and `--replace`
    rebuilds in place.
  - The README covers migrating from a per-matter python-docx renderer. A
    synthetic benchmark against python-docx is in
    `packages/docx-markdoc/benchmarks/`. (#1175, #1162)
- `@usejunior/docx-markdoc` now includes the generic Markdoc →
  `DocumentSpec` engine (`createMarkdocxRenderer`,
  `renderMarkdocxToDocumentSpec`, `renderMarkdocxToDocx`). Domain conventions
  plug in through a theme, tag plugins, a field resolver and a block
  transform hook. Rendering is lenient by default: links keep their text,
  code renders as plain text, and breaks become spaces, with an opt-in
  `hardBreaks: 'line'`. Unhandled nodes throw `MarkdocxUnhandledNodeError`.
  (#1172)
- `renderPlainPdf` (in `@usejunior/docx-markdoc`) renders a finished DOCX
  through LibreOffice in a throwaway profile and checks the `pdftotext` text
  layer for required strings, page by page.
  - Missing tools report `not_run`, never a pass.
  - The PDF is published only on a pass, through a staged file renamed over
    the destination, so it never writes through a symlink or hard link to the
    input. (#1173)
- `generateDocx` accepts `DocumentSpec.defaults`, a house font, size and
  paragraph spacing declared once in `w:docDefaults`.
  - An explicit run `font` is now written to all four `w:rFonts` channels,
    including `w:eastAsia`, so every generated package gains that attribute.
  - Setting `keepNext`, `keepLines` or `pageBreakBefore` to `false` now emits
    `w:val="0"`, so it can override a true default. (#1163, #786)
- `SectionSpec.breakPlacement: 'lastParagraph'` binds a non-final section's
  `w:sectPr` to the section's last paragraph instead of adding an empty
  break paragraph. The default is unchanged. (#1166, #1165)
- Comparison now records a section break that is added to or removed from a
  kept paragraph as a paragraph-mark revision carrying the full `w:sectPr`,
  as Word does. Reject All restores a removed section's header and footer
  references, and an added break no longer survives Reject All. Page-setup-only
  changes still use `w:sectPrChange`. (#1171)

## 0.23.1

- Comparison no longer marks unchanged text as changed when the two documents
  split the same text into runs differently (as Word does between editing
  sessions). A short run such as a single space or a repeated word is no
  longer paired with an unrelated run elsewhere in the paragraph, so the
  redline loses spurious insertions, deletions and `w:rPrChange` marks on
  whitespace (for example a bold space between inserted words), and a run
  that differs only by a redundant `xml:space="preserve"` is treated as
  unchanged. Paragraphs whose changed spans contain tabs, breaks, fields,
  hyperlinks or several `w:t` elements keep the previous alignment. (#743)
- `insert_paragraph`, `batch_edit` and Markdoc compilation now validate
  where a new paragraph lands in the document's structure and report
  diagnostics with stable codes and, where one is deterministic, a corrective
  anchor: a heading that would split a parent section from its children
  (`PARENT_CHILD_SLICE`, with `suggested_position`), a list level that does
  not match its neighbours, renumbering mid-list, and a run-in heading
  inserted without its body paragraph (detected from Word's style separator,
  as in NVCA `Heading2` + `HeadingPara2` pairs). The editing tools return
  these as warnings; strict Markdoc compilation fails before writing output.
  `batch_edit` accepts a run-in heading and its body inserted at the same
  anchor as one atomic pair. (#970)
- `extractEffectiveRunFormatting` (and so `read_file` formatting) now reads
  table styles for a run inside a table, per ECMA-376 Part 1 § 17.7.2: the
  table's `w:tblStyle` (or the default table style when it names none) with
  its `basedOn` chain sits between the document defaults and the paragraph
  style. Conditional `w:tblStylePr` formatting (first/last row and column,
  row and column bands, corner cells) applies when the table's `w:tblLook`
  turns it on (Word's default when the element is absent) and the cell's
  position matches, in the order Word applies it. Properties that a table
  style could change are no longer reported as `null`; table-cell runs that
  inherit their font only from the document defaults now report it. Runs
  outside tables are unchanged. `StylesModel.tableStyleRPrs` is deprecated and
  no longer read; `StylesModel` gains `defaultTableStyleId`, and table
  `StyleDef`s gain `tblPr` and `conditionalRPrs`. (#1159)

## 0.23.0

Migration: every field of docx-core's `RunFormatting` (returned by
`extractEffectiveRunFormatting`) is now nullable, and `null` means
"unresolved". TypeScript callers must handle `null`, and `read_file` JSON
clients should expect `null` for `fontName` / `fontSizePt` where they
previously got `""` / `0`. See the breaking entries below. (#752)

- Accepting tracked changes with `acceptChanges` (and the `accept_changes` /
  `accept_ai_edits` tools) no longer leaves a stray section break where a
  tracked revision removed a section break that had its own page settings.
  The document's final section settings are unchanged, an added section break
  is kept, and accepting only some authors' changes leaves other authors'
  section-break revisions untouched. Native accept and comparison accept-all
  now share one rule for this case. (#1143)
- `buildParagraphIndex` now also returns `fields`: each complex field in the
  paragraph with its instruction, whether it has a cached result (`separate`
  marker), and its `begin` / `end` marker nodes; it classifies
  `w:endnoteReference` as `endnote-reference` (previously `other`); and it
  takes `{ skipTrackedDeletions: true }` to leave out everything inside
  `w:del`, so deleted field markers take no part in field pairing. The
  `replace_text` warning for a removed result-less field or note reference
  (#1097) is now derived from that index. When a nested field's cached result
  is stored as `w:instrText` inside the instruction of a result-less field,
  the warning's instruction text now includes that cached result.
- `readZipText` drops a leading UTF-8 byte-order mark (and whitespace before
  the first `<`) from an XML or `.rels` part, as `DocxZip.readText` already
  did, so the text it returns starts with markup and can go to any XML parser.
  Non-XML entries are unchanged.
- **Breaking (docx-core public type):** every field of `RunFormatting`, the
  return type of `extractEffectiveRunFormatting`, is now nullable, and `null`
  means only "unresolved". That covers three cases: the property is declared
  only in a layer the resolver does not read (a table style, for a run inside
  a table); the nearest declaration is a theme colour or
  theme font reference that cannot be resolved (no theme, and no explicit
  fallback); or the property has no OOXML default and nothing declares it
  (`fontName`, `fontSizePt`). Previously the resolver returned `''`, `0` and
  `false` for these, indistinguishable from real values. A property declared
  nowhere resolves to its OOXML default, now spelled explicitly:
  `highlightVal: false` (was `null`) for no highlight, and `colorHex: 'auto'`
  (was `null`) for automatic colour. TypeScript callers must handle `null`.
  `StylesModel` gains optional `docDefaultsRPr` / `tableStyleRPrs` fields, and
  hand-built `{ byId }` models still type-check. (#752)
- An explicit `w:color w:val="auto"` or `w:highlight w:val="none"` now stops
  inheritance as Word does. A run that sets automatic colour over the
  `Hyperlink` character style now resolves to `'auto'` instead of the style's
  blue, so `read_file` no longer tags it `<font color="0000FF">`. In the repo
  and NVCA corpus (19 documents) this changes one paragraph each in three
  documents. (#752)
- **Client-visible (MCP):** in `read_file` JSON, `body_run_formatting` takes
  the new shape: `fontName` / `fontSizePt` are `null` instead of `""` / `0` when
  unresolved, `highlightVal` is `false` instead of `null` for an unhighlighted
  run, and `colorHex` is `"auto"` instead of `null` for automatic colour.
  Formatting tags change only where a value is now unresolved:
  - an unresolved run inside a paragraph whose modal size is resolved no longer
    gets `<font size="0">`;
  - when some run leaves bold, italic or underline unresolved (for example,
    italic turned on only by a table style), that property has no known norm,
    so runs that resolve it are tagged rather than suppressed.

  The inserted-run formatting-convention warning is never raised from an
  unresolved bold/italic/underline. A property that any instance leaves
  unresolved is left out of the document's convention, and the warning prints
  it as `unresolved`. (#752)
- Comparing a paragraph with mixed run formatting no longer reports unchanged
  punctuation as deleted and re-inserted when the two versions split identical
  text within a changed stretch into runs differently (for example `)` and `,`
  in separate runs against `),` in one run, as a safe-docx save produces). A
  one-word edit in the NVCA Voting Agreement preamble now yields one deletion
  and one insertion instead of seven deletions and four insertions. Adjacent
  runs that share a formatting signature are compared as one text stream; a
  formatting change is still a token boundary and is still reported.
  `insertedAtoms` / `deletedAtoms` are likewise independent of run
  segmentation, so a re-segmentation-only change now reports zero atoms, and
  zero ranges unless an unchanged run is matched at a different text offset
  (#1154); documents whose words were split across runs report correspondingly
  fewer atoms. Within a changed paragraph, whitespace is now compared
  character by character, so shortening a run of spaces counts as one deleted
  atom rather than one deleted and one inserted. (#1142)
- `extractEffectiveRunFormatting` now reads `w:docDefaults/w:rPrDefault/w:rPr`
  as the lowest-precedence run-property layer, below the paragraph style
  chain, for every property it resolves. A document whose base font and size
  live only in the document defaults (Word writes them there) now resolves
  `fontName` / `fontSizePt` instead of `null`, and bold, italic, colour,
  underline and highlight declared there resolve instead of being `null`. A
  theme font in the document defaults (`w:rFonts w:asciiTheme`) resolves
  through the theme part, and stays `null` without one. For the ten toggle
  properties the document default seeds the starting value; style-level
  parity and absolute direct formatting apply on top of it, as in Word.
  Table-style run properties remain unread: for a run inside a table, a
  property that nothing above the document defaults declares is `null` when a
  table style declares a different value. `StylesModel.docDefaultsRPr` is now
  a resolution layer rather than a detection probe. In `read_file`,
  `body_run_formatting` and the formatting tags change accordingly: paragraphs
  whose runs inherit the document defaults get a resolved font and size
  baseline, and the formatting-convention check counts bold/italic/underline
  inherited from the document defaults. Comment and footnote `tagged_text`
  (`get_comments`, `get_footnotes`, `read_file` footnotes) keep tagging colour,
  size and font only where a layer above `w:docDefaults` declares them, so the
  inherited document font is not repeated as `face` on every run (and
  docx-markdoc annotation import keeps admitting such documents). New
  docx-core export: `extractAnnotationRunFormatting`. Hex colours and font
  names compare case-insensitively when deciding whether a table style
  restates the base value. (#753)

## 0.22.1

- A `.docx` whose XML parts begin with a UTF-8 byte-order mark, or with
  whitespace before the `<?xml` declaration, now opens and compares exactly
  like the same package without it. Previously `DocxDocument.load()`, the
  `read_file` / `compare_documents` tools, and `compareDocuments()` threw a raw
  xmldom `ParseError` (`processing instruction at position 1 is an xml
  declaration…`) — for example on Word ISO-Strict exports and on a cached copy
  of the NVCA Voting Agreement whose `word/_rels/document.xml.rels` starts with
  a BOM. Parts the library re-serializes are written without the BOM. A part
  that still fails to parse now raises `XmlPartParseError`, whose message and
  `partName` name the part (and, from a comparison, whether it was the
  original or revised document). (#1024)
- **Client-visible (MCP):** a failed tool call now sets `isError: true` on the
  MCP `CallToolResult`, so clients and agent frameworks that branch on the
  transport flag stop treating failures as successes. The tool JSON in the text
  content is unchanged (`success: false` with the same `error.code` /
  `error.message`), and successful calls still omit `isError`. A tool that
  throws instead of returning an error now also comes back as a `CallToolResult`
  with `isError: true` and the standard envelope under code `INTERNAL_ERROR`,
  rather than as a JSON-RPC protocol error. `grep` with a pattern that is not a
  valid regular expression now fails with `INVALID_PATTERN` (and `isError: true`)
  instead of returning `success: true` with zero matches and an `error` string.
  (#1085)
- Accepting all changes in a comparison redline no longer leaves a stray
  section break where the revised document removed a section break that had
  its own page settings. The document's final section settings are unchanged.
  (#981)
- `accept_ai_edits` / `reject_ai_edits` called with `revision_ids` that match
  no revision no longer report `persistence_required: true` or a save
  `next_step`, no longer echo the unknown ids in `selected_revision_ids` (now
  `[]`), and no longer record a selective action on the session, so a following
  `save` with `save_format: 'clean'` succeeds instead of failing with
  `SELECTIVE_REVISIONS_WOULD_BE_DISCARDED`. When only some of the requested ids
  exist, `selected_revision_ids` lists just those. A real selective
  accept/reject still blocks a clean save that would discard the remaining AI
  revisions. (#1099)
- `replace_text` now warns when the replaced range removes a construct the
  paragraph text does not show: a field with no result (for example an `XE` or
  `TC` entry), named by its instruction, or a footnote/endnote reference, named
  by its note id. One warning per construct removed, in the same style as the
  existing symbol-character warning; in tracked mode the warning says it was
  deleted as a tracked change. Fields with a cached result are not reported.
  (#1097)

## 0.22.0

Migration: in `.mdoc` revision files, rename `operation=` to `edit=` and
`operations=` to `edits=`. The old spellings now fail with `REMOVED_EDIT_ATTRIBUTE`.

- **Breaking:** docx-markdoc no longer accepts the `operation=` edit-name
  attribute or the `operations=` attribute on `change-set`, deprecated in
  0.21.2. A file that uses either now fails validation with
  `REMOVED_EDIT_ATTRIBUTE`, and the message names the replacement ("operation=
  was renamed to edit=", "operations= was renamed to edits="). To migrate,
  rename the attribute: `operation=` to `edit=`, `operations=` to `edits=`.
  `DEPRECATED_EDIT_ATTRIBUTE` and `CONFLICTING_EDIT_ATTRIBUTES` are no longer
  produced. (#1106)

## 0.21.3

- The `@usejunior/safe-docx` npm package README now covers installing, configuring
  an MCP client and the available tools, with links that resolve on npmjs.com;
  it previously shipped a stub whose repository-relative links were broken there.

## 0.21.2

0.21.0 and 0.21.1 were tagged but not published; their release preflights
failed on test timeouts. 0.21.2 is the first published release of the changes
below and of the 0.21.0 changes, including its breaking changes; upgrade notes
for both sections apply when moving from 0.20.x.

- DOCX comparison now gives a whole-paragraph move whose terminal endpoint is
  the last paragraph of a block content control that closes the body story the
  same Word-native break ownership as a body-level terminal move (#1055): the
  removed and created breaks carry ordinary `w:del`/`w:ins` paragraph-mark
  revisions on the stable predecessor, and the moved content stays in paired
  move ranges. LibreOffice Accept All and Reject All no longer leave an extra
  empty paragraph after `control([A,B,C]) -> control([C,A,B])` or
  `-> control([B,C,A])`; safe-docx's own projections remain exact, and a
  control that another block follows keeps the middle-move topology. (#1101)
- DOCX comparison no longer emits a `w:sectPrChange` whose snapshot equals
  the live section properties when two sections differ only in their header
  or footer references (a footer removed or added, a header retargeted to
  another part). The `CT_SectPrBase` snapshot never carries those references
  (#944), so the revision changed nothing and `stats.formatChanges` counted
  it. The comparison now decides on the contents the snapshot would hold. A
  reference difference that no story revision represents is still disclosed
  through `unrepresentedChanges` (a retargeted header whose new text is
  tracked inside the header story needs no entry), and a section whose page
  setup also changes still gets one `w:sectPrChange`. Aligned section
  properties are now carried whole, so `stats.modifications` no longer counts
  a paragraph whose only difference is inside its `w:sectPr` (the ILPA
  differential row drops from 496 to 491). (#1100)

- Blanking a whole paragraph with `replace_text` (`new_string: ""`) now gives
  the same document in tracked and clean modes when the paragraph carries a
  bookmark or a comment range. The tracked edit used to delete the paragraph
  mark as well, so accept-all dropped a bookmark whose whole content was
  deleted (a lost cross-reference target) or moved the comment's markers into
  the next paragraph, while the clean edit kept an empty paragraph with the
  markers. The tracked edit now keeps the paragraph mark whenever the paragraph
  still carries such markers, the rule the clean path already applied;
  accept-all then equals the clean output and reject-all the original. A
  paragraph with nothing left in it still has its mark deleted. (#1098)
- DOCX comparison no longer writes `w:ins`/`w:del` inside `w:sdtPr` when an
  aligned content control's properties differ (a changed `w:tag`, an added
  `w:alias`, a side-only `w:sdtPr`). `CT_SdtPr` admits no revision elements,
  so that output failed the ECMA-376 schema gate silently. The redline now
  carries the revised properties whole and discloses the difference as an
  `unrepresentedChanges` entry with `scope: 'contentControl'` (plus the
  control's ordinal, `w:id`, `w:tag` and `w:alias`), which the CLI and MCP
  surfaces render as a warning. Text edits inside the control are still
  tracked normally, and stats no longer count the property difference. (#1095)

- A tracked `replace_text` whose range covers a footnote or endnote reference
  that sits alone in a `w:rStyle` run (the shape Word writes) now deletes the
  reference inside the same `w:del` as the surrounding text, so reject-all
  restores the note and accept-all removes it with the text. The reference
  used to be dropped untracked. (#1094)
- `replace_text` keeps zero-length run content that sits at a range boundary
  — a result-less field's `w:fldChar`/`w:instrText` markers, a note
  reference, a drawing — outside the range when it shares a run with the
  matched text, in tracked and clean modes: a replace starting right after an
  `XE` entry, or ending right before one, leaves the entry live and in place,
  and a replacement now lands before, not after, a drawing that trailed the
  matched text in its run. A range that spans the field still deletes it.
  (#1096)
- `docx-markdoc` import now produces the same anchored source, `source sha256`
  and Markdoc every time it is given the same `.docx`. The anchored package was
  serialized with wall-clock ZIP entry times (2-second resolution), so two
  imports of one file could disagree on the hash. Every entry is now written
  with the fixed `ZIP_EPOCH` date that document generation already uses;
  `DocxZip.toBuffer()` and `DocxDocument.toBuffer()` take an optional `fileDate`
  for this, and `ZIP_EPOCH` is exported from `@usejunior/docx-core`. The hash
  still names the anchored bytes that `compile` receives, so existing
  Markdoc/anchored pairs keep compiling. (#1110)

- Comparing large documents is faster. The tagged-tree comparison rebuilt each
  element's alignment key inside its paragraph-alignment loop and re-split each
  candidate's text into words for every move-candidate pair, so both costs grew
  with the product of the two documents' lengths; each is now computed once per
  element. The move matcher also skips candidates with no eligible pairing.
  Output is unchanged. One ILPA-sized comparison drops from about 84s to 37s of
  CPU time. (#1116)

## 0.21.0

- `compileMarkdoc` no longer stamps the compile time on a source comment that
  had no `w:date` when an author, initials, anchor or thread-parent change
  forces it to be re-emitted; the output comment and its replies carry no
  `w:date`, as the source did. Dated source comments keep their date and newly
  authored comments are still dated. `DocxDocument.addComment` and
  `addCommentReply` accept `date: null` to write no `w:date`; leaving `date`
  out keeps the existing default. (#1103)

- The `docx-markdoc` CLI now reports why a `.mdoc` was rejected. When a
  command fails with a `DocxMarkdocError`, stderr prints one
  `ERROR <code>: <message> (line N)` line per validation issue (for example
  `MISSING_EDIT_NAME` or `DUPLICATE_EDIT`), or a single
  `ERROR <code>: <message>` line when the error carries no issues, matching
  the existing `WARNING: … (line N)` lines. The stack trace prints only when
  `DEBUG` is set; other exceptions still print theirs. Exit code stays 1.
  (#1107)

- Markdoc names an edit with `edit=` on `change`, `replace-source`,
  `delete-source`, `insert-before`, `insert-after`, `insert-table-rows`,
  `delete-table-row` and `annotation`, and a `change-set` lists its members
  with `edits=`; `rationale for=` and `requirement satisfied-by=` keep pointing
  at that name. The former `operation=`/`operations=` spelling still parses for
  this minor version with a non-fatal `DEPRECATED_EDIT_ATTRIBUTE` warning,
  surfaced through `parseMarkdoc(...).warnings`, `requireMarkdoc`'s new
  `onWarning` option, the certificate's `markdocWarnings` and CLI stderr;
  setting both spellings on one tag fails with `CONFLICTING_EDIT_ATTRIBUTES`.
  Import emits only `edit=`. Validation codes that named operations now name
  edits (`DUPLICATE_EDIT`, `ORPHAN_ANNOTATION_EDIT`, `MISSING_EDIT_NAME`,
  `EMPTY_REQUIREMENT_EDITS`, `DUPLICATE_REQUIREMENT_EDIT`,
  `DUPLICATE_CHANGE_SET_EDIT`, `RUN_FORMAT_REQUIRES_EDIT`,
  `RETAINED_FORMAT_REQUIRES_EDIT`). (#1104)

- **Breaking (CLI):** a mutating `safe-docx` tool subcommand (`replace-text`,
  `insert-paragraph`, `add-comment`, `batch-edit`, `accept-changes`, ...) or
  `safe-docx edit` run without an output path no longer reports `success: true`
  for an edit it then discards. It exits non-zero with `success: false`
  (code `UNSAVED_EDITS_DISCARDED`) and a hint to pass `-o, --output <path>`,
  which these subcommands now accept to save the edited document (with an
  optional `--save-format <clean|tracked|both>`). `safe-docx edit --help` now
  prints help instead of failing. Read-only
  subcommands are unaffected. (#1048)
- DOCX comparison now marks a header or footer as a tracked deletion when the
  revised document removes the section, or the section slot, that selected it:
  every paragraph of the removed story carries a `w:del` paragraph mark and its
  runs become `w:delText`, VML/DrawingML carriers stay unwrapped, accept-all
  drops the story while reject-all restores it, and the story no longer appears
  in `unrepresentedChanges`. Lifecycle story markers (inserted and removed) now
  also cover runs inside hyperlinks, fields and table cells.
- DOCX comparison now pairs a block-level content control whose boundary
  moves (a paragraph enters or leaves it) when the control keeps the same
  properties. The moved paragraph is tracked at paragraph level inside and
  outside the control, so accept-all yields the revised document, reject-all
  yields the original, and LibreOffice keeps the control's content. The
  comparison previously refused it as a whole-control insertion and deletion.
  (#1028)
- DOCX comparison now fails closed with a typed diagnostic when an entire
  block-level content control or custom-XML container is inserted or deleted,
  instead of publishing a schema-invalid run-revision wrapper. Inline
  containers and text edits inside an aligned block control remain supported.
  (#1075, #998)
- DOCX comparison now reports generated table-row insertion/deletion counts,
  emits native row revisions for supported whole-table changes (including
  nested tables), and rejects unsupported body-table grid, cell, and
  container-topology changes with a typed diagnostic before publication.
  The comparison uses the docx-core table-occupancy reader, now exported from
  the core package root. (#1043, #998)
- Experimental `mergeAware: true` row insertion/deletion now admits validated
  horizontal `w:gridSpan` tables while vertical merges and row offsets still
  fail closed. Row-marker accept/reject removes a now-empty `w:trPr`; an
  authored-empty one is normalized to absence. Default row edits now also
  reject legacy `w:hMerge` tables that were previously misread as separate
  cells; other default behavior is unchanged. (#1040)
- `DocxDocument.load` and `compareDocuments` now refuse an ISO/IEC 29500 Strict
  document (root element in `http://purl.oclc.org/ooxml/wordprocessingml/main`)
  with `UnsupportedConformanceClassError` (code `UNSUPPORTED_CONFORMANCE_CLASS`)
  instead of reading it as empty text. The MCP tools and the CLI return the same
  structured error, with a hint on re-saving as Transitional; a Transitional
  document is unaffected. Strict support remains out of scope. (#1025)
- **Breaking:** Markdoc now always emits bounded readable-whitespace revision
  grouping after token-minimal validation. Remove the short-lived
  `revision-grouping` Markdoc declaration, `--revision-grouping` CLI flag, and
  `revisionGrouping` API option; legacy values fail before comparison or
  mutation. The exported `RevisionGroupingPolicy` and
  `RevisionGroupingSource` types are removed, while certificate grouping
  evidence retains literal `policy: 'readable-whitespace'` and
  `source: 'default'` fields. The lower-level comparator keeps its internal
  token-minimal default for non-Markdoc callers.
- Selected header/footer projection checks now ignore serialization-only XML
  indentation after admitted paragraphs are removed, so real Word-authored
  running stories do not fail closed solely because their whitespace layout
  differs from the assembled comparison part.
- DOCX comparison now pairs relationship-selected header/footer stories by
  complete semantic binding closure, emits native revisions for admitted
  ordinary paragraph text (including existing table cells), preserves fields
  and structural scaffold, reserves generated revision IDs package-wide, and
  removes only represented selector aliases from `unrepresentedChanges`.
- Paragraph primitives can now bookmark, look up, replace, insert, and delete
  content in relationship-selected header/footer stories while reserving
  bookmark identities package-wide and enforcing story-local table-cell safety.
- Accept/reject, selective revision processing, validation, and revision-ID
  seeding now include relationship-selected header/footer stories while
  leaving orphan header/footer package parts untouched.
- **Breaking:** library `CompareResult` now reports the sole implementation as
  `engine: 'tagged-tree'` and removes requested/used strategy, reconstruction
  mode, and fallback metadata for the deleted comparison spine. Callers should
  handle typed publication errors instead of branching on fallback fields.
- **Breaking:** `AncillaryStorySafetyError.attempts` and the exported
  `AncillaryStorySafetyAttempt` type are removed because tagged publication does
  not make reconstruction-mode attempts. Deep imports of the internal result
  type should migrate from `AtomizerCompareResult` to `TaggedCompareResult`.

## 0.20.1 and earlier

- **Breaking:** DOCX comparison now has one public behavior: tagged revisions
  are assembled into the revised archive and publication fails closed if its
  safety gates do not pass. `CompareOptions` no longer accepts `engine`,
  `comparisonStrategy`, `reconstructionMode`, `premergeRuns`, or
  `maxWordRefinementChangeRanges`; the library throws when JavaScript callers
  pass one of those retired keys, and the CLIs and MCP schemas no longer expose
  them.
- Migration: callers that selected `reconstructionMode: 'rebuild'` previously
  received an original-based package. Output now retains revised-side package
  provenance, including rsids, section properties, headers and footers,
  relationships, and content types. Update metadata assertions and integrations
  that assumed original-side package identities.
- CLI and MCP comparison results now report `package_base: 'revised'` instead
  of engine, strategy, mode, or fallback metadata.
- Migration note: DOCX comparison and redline generation moved from
  `@usejunior/docx-core` to `@usejunior/docx-compare`. Update comparison
  imports such as `compareDocuments` to use the new package name.

This project uses [GitHub Releases](https://github.com/UseJunior/safe-docx/releases)
as the canonical changelog. Each release is auto-categorized from PR labels.

Browse the full history:

- **GitHub Releases:** <https://github.com/UseJunior/safe-docx/releases>
- **Trust site changelog:** <https://safedocx.com/trust/changelog/>

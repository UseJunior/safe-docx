# Names and import paths removed since 0.30.0

If an import from a SafeDocx package worked in 0.30.0 and fails now, search this page for the name. Every name that left a published entry is listed: a package root, or `@usejunior/docx-core/node`. If you imported a file inside a package, start with [Import paths](#import-paths).

- [How to read this page](#how-to-read-this-page)
- [`@usejunior/docx-core`](#usejuniordocx-core)
- [`@usejunior/docx-compare`](#usejuniordocx-compare)
- [Import paths](#import-paths)

No name was removed from the package roots of `@usejunior/safe-docx`, `docx-mcp`, `docx-markdoc`, `odf-core` or `google-docs-core`, from `@usejunior/docx-core/revisions` or from `@usejunior/docx-compare/markdoc`.

## How to read this page

- "(type)" marks a name that exists only in TypeScript.
- A replacement comes from the root of the package whose section it is in, unless another package or entry is named.
- `DocxDocument.addComment()` means the method of a loaded `DocxDocument`, not a static method. The exception is `DocxDocument.load()`.
- `DocxDocument.buildDocumentView()` and the exports built on it (`toHtml()`, `toMarkdown()`, `toPlainText()`) leave out every paragraph without a SafeDocx id. Call `DocxDocument.insertParagraphBookmarks()` first, or the result can be empty.
- "No direct replacement" means that the closest function gives different results. The row says how.
- "No replacement" means that no package exports the function or type any more. Where a short expression or a literal does the same, it is given.
- The remaining names are in [`docx-core/API_REPORT.md`](../packages/docx-core/API_REPORT.md) and [`docx-compare/API_REPORT.md`](../packages/docx-compare/API_REPORT.md), with their signatures.

## `@usejunior/docx-core`

The root had 834 names in 0.30.0. 398 of them were removed. `@usejunior/docx-core/node`, the Node.js build, lost the same 398 and [four more](#only-in-the-nodejs-build). In Node.js, the root loads that build too, so the four could also be imported from the root there.

### Revision builders, ids and element names: import from `/revisions`

These 30 names are the same functions, values and types under `@usejunior/docx-core/revisions`. Only the import path changes. That entry already exists in 0.30.0.

`REVISION_ANNOTATION_ELEMENT_NAMES`, `REVISION_ID_ELEMENT_NAMES`, `REVISION_ID_ELEMENT_NAME_SET`, `REVISION_RANGE_ELEMENT_NAMES`, `REVISION_WRAPPER_ELEMENT_NAMES`, `REVISION_WRAPPER_ELEMENT_NAME_SET`, `RevisionIdAllocator`, `TRACKED_CHANGE_ELEMENT_NAMES`, `TRACKED_CHANGE_ELEMENT_NAME_SET`, `TrackedChangeElementName` (type), `allocateRevisionId`, `buildPPrChangeElement`, `buildRPrChangeElement`, `buildSectPrBaseSnapshot`, `buildTcPrChangeElement`, `buildTrPrBaseSnapshot`, `buildTrPrChangeElement`, `convertSerializedDeletionContent`, `createRevisionContainer`, `createRevisionIdState`, `enumerateSelectedHeaderFooterPartPaths`, `enumerateSelectedRevisionStoryPartPaths`, `formatDate`, `getSidePartRevisionSeedDocs`, `prepareElementForDeletion`, `revisionStoryPartPathsFor`, `wrapElementWithDel`, `wrapElementWithIns`, `wrapSerializedContentWithDel`, `wrapSerializedContentWithIns`

### Functions behind `DocxDocument`

These functions took a parsed XML `Document`, often with a `DocxZip`. The replacements are methods of a loaded document:

```ts
import { DocxDocument, getParagraphBookmarkId } from '@usejunior/docx-core';

const doc = await DocxDocument.load(bytes);
doc.insertParagraphBookmarks('my-edit'); // gives each paragraph an id
const paragraphId = getParagraphBookmarkId(doc.getParagraphs()[0])!;
await doc.addComment({ paragraphId, author: 'Reviewer', text: 'Please check.' });
const { buffer } = await doc.toBuffer({ cleanBookmarks: true }); // removes those ids again
```

Where an old function took a paragraph element, the method takes the paragraph's id. A method cannot be applied to a `Document` you parsed yourself.

#### Accepting and rejecting changes

| Removed | Use instead |
|---|---|
| `acceptChanges` | `DocxDocument.acceptChanges()`, which covers the whole package: also the headers and footers in use, notes, comments, styles and numbering. After it accepts a deletion in the body, it removes every ordinary footnote that the body does not reference; separators stay. For a single `document.xml` string, `acceptAllChanges(xml)` from `@usejunior/docx-compare` returns a new string; it is a separate implementation. Neither takes a `filter`. |
| `rejectChanges` | `DocxDocument.rejectChanges()`, which covers the whole package in the same way. After it rejects an insertion in the body, it removes every ordinary footnote that the body does not reference; separators stay. For a single `document.xml` string, `rejectAllChanges(xml)` from `@usejunior/docx-compare`, also a separate implementation. |
| `acceptAIEdits` | `DocxDocument.acceptAIEdits()`, which covers the whole package. After it accepts a deletion in the body, it removes every ordinary footnote that the body does not reference, unless the footnote holds a change you did not select; separators stay. Its result has no `overlaps` field. |
| `rejectAIEdits` | `DocxDocument.rejectAIEdits()`, which covers the whole package. After it rejects an insertion in the body, it removes every ordinary footnote that the body does not reference, unless the footnote holds a change you did not select; separators stay. Its result has no `overlaps` field. |
| `SelectiveAcceptResult` (type) | `Awaited<ReturnType<DocxDocument['acceptAIEdits']>>`, which has no `overlaps` field. |
| `SelectiveRejectResult` (type) | `Awaited<ReturnType<DocxDocument['rejectAIEdits']>>`, which has no `overlaps` field. |
| `detectAmbiguousOverlaps` | No function that only checks. `DocxDocument.acceptAIEdits()` and `DocxDocument.rejectAIEdits()` throw `AmbiguousRevisionOverlapError`, which lists the overlaps, unless `normalizeFirst` is set. |
| `collectRevisionElements` | No replacement. The rule was: every element in the `W_NS` namespace whose local name is in `TRACKED_CHANGE_ELEMENT_NAME_SET` from `@usejunior/docx-core/revisions`. |
| `resolveSelectedIds`, `selectedIdFilter` | No replacement. Pass `author` or `revisionIds` to `DocxDocument.acceptAIEdits()` or `DocxDocument.rejectAIEdits()`. |
| `matchedSelectedIds` | `selectedIds` in the result of `DocxDocument.acceptAIEdits()` or `DocxDocument.rejectAIEdits()`. |
| `revisionElementId` | `getAttributeSafe(el, W_NS, 'id', 'w', { bareFallback: false })` |
| `retainLeadingParagraphFormatting`, `isEmptyParagraphFormattingRun` | No replacement. They kept the first paragraph's formatting when two paragraphs join. Accepting and rejecting changes now keep the second's, as Word does. |
| `RevisionFilter` (type) | No replacement. It was `(el: Element) => boolean`. |
| `acceptStylePropertyChanges`, `acceptNumberingPropertyChanges` | No direct replacement. Closest: `DocxDocument.acceptChanges()`, which resolves every tracked change in the package, not only the ones in this part. |
| `rejectStylePropertyChanges`, `rejectNumberingPropertyChanges` | No direct replacement. Closest: `DocxDocument.rejectChanges()`, which resolves every tracked change in the package, not only the ones in this part. |

#### Comments

| Removed | Use instead |
|---|---|
| `addComment` | `DocxDocument.addComment()`, with `paragraphId` in place of `paragraphEl`. |
| `addCommentReply` | `DocxDocument.addCommentReply()` |
| `updateCommentBody` | `DocxDocument.updateCommentBody()` |
| `deleteComment` | `DocxDocument.deleteComment()` |
| `getComments` | `DocxDocument.getComments()` |
| `getComment` | `DocxDocument.getComment()` |
| `AddCommentParams` (type) | `Parameters<DocxDocument['addComment']>[0]`, with `paragraphId` in place of `paragraphEl`. |
| `AddCommentReplyParams` (type) | `Parameters<DocxDocument['addCommentReply']>[0]` |
| `UpdateCommentBodyParams` (type) | `Parameters<DocxDocument['updateCommentBody']>[0]` |
| `bootstrapCommentParts` | Not needed. `DocxDocument.addComment()` and `DocxDocument.addCommentReply()` create missing comment parts. |
| `BootstrapResult` (type) | No replacement. |

#### Footnotes and endnotes

| Removed | Use instead |
|---|---|
| `addFootnote` | `DocxDocument.addFootnote()`, with `paragraphId` in place of `paragraphEl`. |
| `updateFootnoteText` | `DocxDocument.updateFootnoteText()` |
| `deleteFootnote` | `DocxDocument.deleteFootnote()` |
| `getFootnotes` | `DocxDocument.getFootnotes()` |
| `getFootnote` | `DocxDocument.getFootnote()` |
| `AddFootnoteParams` (type) | `Parameters<DocxDocument['addFootnote']>[0]`, with `paragraphId` in place of `paragraphEl`. |
| `bootstrapFootnoteParts` | Not needed. `DocxDocument.addFootnote()` creates a missing footnotes part. |
| `BootstrapFootnoteResult` (type) | No replacement. |
| `isReservedFootnote` | No replacement. It was true when the `w:type` of the note is `separator`, `continuationSeparator` or `continuationNotice`. |
| `getFootnoteMarkersForParagraph` | No direct replacement. Closest, for a loaded document: `footnote_refs` of each node from `DocxDocument.buildDocumentView()` has the note ids and display numbers, and `referencePoints` of each `Footnote` from `DocxDocument.getFootnotes()` has paragraph ids and text offsets. Neither takes a display map of your own. An offset is now the place of the reference itself, not the end of its run. |
| `findFootnoteById` | No direct replacement. Search the children of `DocxDocument.getFootnotesXmlClone()` by `w:id`; it is a copy, and `null` when there is no footnotes part. `DocxDocument.getFootnote(id)` gives the data of a note, but takes a number and returns `null` for reserved notes such as separators. |
| `findEndnoteById` | No direct replacement. `DocxDocument.getRevisionStoryClones()` includes a copy of the endnotes part, and `DocxDocument.getPartPaths()` gives its name. Search its children by `w:id`. |
| `findReferencesInOrder` | `findAllByTagName(root, tagName)`, which gives the same order but never returns `root` itself. The old function returned `root` too when it matched. |
| `extractNoteText` | `findAllByTagName(note, 'w:t').map((t) => getLeafText(t) ?? '').join('')`. `text` of a `Footnote` can differ: it puts a line break between paragraphs and leaves out runs that hold the note's own mark. |
| `FootnoteNumberingTracker` | No direct replacement. Closest, for footnotes: `displayNumber` of each `Footnote` from `DocxDocument.getFootnotes()`. It also counts notes with a custom mark, which the old class skipped, so later numbers can differ. It is `0` for a note without a reference. |
| `FootnoteReference` (type) | No replacement. |
| `isReservedId`, `RESERVED_FOOTNOTE_IDS` | No replacement. The ids were the strings `'0'` (separator) and `'1'` (continuation separator). |

#### Tables

| Removed | Use instead |
|---|---|
| `insertTableRow` | `DocxDocument.insertTableRow()` |
| `deleteTableRow` | `DocxDocument.deleteTableRow()` |
| `insertTableColumn` | `DocxDocument.insertTableColumn()` |
| `deleteTableColumn` | `DocxDocument.deleteTableColumn()` |
| `splitTableCell` | `DocxDocument.splitTableCell()` |
| `absorbTableCell` | `DocxDocument.absorbTableCell()` |
| `TableRowEditDetail` (type), `TableRowEditFeature` (type), `TableColumnEditDetail` (type) | No replacement. The errors carry this data in `SafeDocxError.detail`, whose type is `unknown`. |
| `buildTableMetaMap`, `deriveTableContext`, `TableMeta` (type) | No replacement for the functions. `DocxDocument.buildDocumentView()` gives the `TableContext` of each paragraph in `table_context`. |
| `removeTableRowAndEmptyTable`, `removeResolvedRowMarker`, `removeOrphanedRangeEndpointsForSubtree` | No replacement. |

#### Sections, headers and footers

| Removed | Use instead |
|---|---|
| `getDocumentSections` | `DocxDocument.getSections()` |
| `updateSectionProperties` | `DocxDocument.updateSectionProperties()` |
| `insertSectionBreak` | `DocxDocument.insertSectionBreak()` |
| `setSectionPageNumberStart` | `DocxDocument.setSectionPageNumberStart()` |
| `setHeaderFooter` | `DocxDocument.setHeaderFooter()` |
| `resolveSectionHeaderFooters` | `sections` in the result of `DocxDocument.getHeaderFooterSections()`. |
| `readEvenAndOddHeaders` | `evenAndOddHeaders` in the result of `DocxDocument.getHeaderFooterSections()`. |
| `HEADER_FOOTER_TYPES` | No list at run time. The type `HeaderFooterType` has the same values: `'default'`, `'first'`, `'even'`. |
| `buildHeaderFooterPartXml` | No function returns the XML. `DocxDocument.setHeaderFooter()` writes such a part into the package. |
| `followingSectionProperties`, `carryForwardHeaderFooterRefs` | `carryHeaderFooterRefsFromRemovedBoundary(paragraph)` does both steps for a paragraph whose section break is about to be removed. No replacement for either step alone. |

#### Paragraph layout, numbering and text ranges

| Removed | Use instead |
|---|---|
| `setParagraphProperties` | `DocxDocument.setParagraphProperties()` |
| `setParagraphSpacing` | `DocxDocument.setParagraphSpacing()` |
| `setTableRowHeight` | `DocxDocument.setTableRowHeight()` |
| `setTableCellPadding` | `DocxDocument.setTableCellPadding()` |
| `getDirectParagraphNumbering` | `DocxDocument.getDirectParagraphNumbering()` |
| `setDirectParagraphNumbering` | `DocxDocument.setDirectParagraphNumbering()` |
| `formatParagraphTextRange` | `DocxDocument.formatTextAtRange()`, with `targetParagraphId` in place of the element. For headers and footers, `DocxDocument.formatStoryTextAtRange()`. |
| `splitRunAtVisibleOffset` | No replacement. |
| `ZeroLengthAtOffsetSide` (type) | No replacement. It was `'left' \| 'right'`. |
| `visibleLengthForEl` | `runContentVisibleLength(el)`, the same calculation. |
| `getDirectContentElements` | `childElements(run).filter((el) => el.namespaceURI === W_NS && el.localName !== 'rPr')` |
| `mergeRuns` | `DocxDocument.mergeRunsOnly()` |
| `simplifyRedlines` | No direct replacement. Closest: `DocxDocument.normalize()`, which merges neighbouring changes only when they share an id; by default the old function also merged changes of one author with different ids. It also merges runs and adjusts the footnote and endnote reference styles. |
| `SimplifyRedlinesResult` (type) | `NormalizationResult`, which has `wrappersConsolidated` and other counts. |
| `preventDoubleElevation` | No direct replacement. Closest: `DocxDocument.normalize()`, which also merges runs and neighbouring changes, and has no `targetStyleIds` option. |
| `PreventDoubleElevationResult` (type) | `NormalizationResult`, which has `doubleElevationsFixed` and other counts. |
| `restoreUntouchedBlocks` | `DocxDocument.toBuffer({ cleanBookmarks: true, minimalReserialization: true })`. It compares with the document as it was loaded; you cannot pass another original. Without `cleanBookmarks` the other option does nothing. |
| `getParagraphBookmarkNames` | No direct replacement. Closest: `getParagraphBookmarkId(p)`, which returns only the SafeDocx id (`_bk_…`), or `null`. |
| `ParagraphBookmark` (type) | No replacement. |
| `getW14ParaId` | `getAttributeSafe(p, OOXML.W14_NS, 'paraId', 'w14', { emptyIsMissing: true })?.toLowerCase() ?? null` |

#### Document properties

| Removed | Use instead |
|---|---|
| `setDocumentProperties` | `DocxDocument.setDocumentProperties()` |
| `isW3cdtfDate` | `validateDocumentPropertyValue('core', 'created', value)`, which throws `DocumentPropertiesError` when the string is not such a date, and accepts `null`. |
| `CORE_DOCUMENT_PROPERTY_NAMES` | No list at run time. The type `CoreDocumentPropertyName` has the same values. |
| `WRITABLE_CORE_DOCUMENT_PROPERTY_NAMES` | No list at run time. The type `WritableCoreDocumentPropertyName` has the same values. |
| `APP_DOCUMENT_PROPERTY_NAMES` | No list at run time. The type `AppDocumentPropertyName` has the same values. |

The constants for these parts have no replacement. Their values were:

| Removed | Value |
|---|---|
| `CORE_PROPERTIES_NS` | `http://schemas.openxmlformats.org/package/2006/metadata/core-properties` |
| `DC_NS` | `http://purl.org/dc/elements/1.1/` |
| `DCTERMS_NS` | `http://purl.org/dc/terms/` |
| `DCMITYPE_NS` | `http://purl.org/dc/dcmitype/` |
| `XSI_NS` | `http://www.w3.org/2001/XMLSchema-instance` |
| `EXTENDED_PROPERTIES_NS` | `http://schemas.openxmlformats.org/officeDocument/2006/extended-properties` |
| `EXTENDED_PROPERTIES_STRICT_NS` | `http://purl.oclc.org/ooxml/officeDocument/extendedProperties` |
| `CORE_PROPERTIES_CONTENT_TYPE` | `application/vnd.openxmlformats-package.core-properties+xml` |
| `EXTENDED_PROPERTIES_CONTENT_TYPE` | `application/vnd.openxmlformats-officedocument.extended-properties+xml` |
| `CORE_PROPERTIES_REL_TYPES` | `http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties`, `http://schemas.openxmlformats.org/officedocument/2006/relationships/metadata/core-properties` |
| `EXTENDED_PROPERTIES_REL_TYPES` | `http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties`, `http://purl.oclc.org/ooxml/officeDocument/relationships/extendedProperties` |

#### Document view and serializers

| Removed | Use instead |
|---|---|
| `buildDocumentView` | `DocxDocument.buildDocumentView()`. For XML you parsed yourself, `buildNodesForDocumentView()` is still exported. It takes a list of paragraphs with their ids, and gives no `table_context` unless you pass `tableContext` for each paragraph. |
| `BuildDocumentViewOptions` (type) | `Parameters<DocxDocument['buildDocumentView']>[0]`, where `include_semantic_tags` is named `includeSemanticTags`. |
| `collectViewParagraphs` | No replacement. `DocxDocument.buildDocumentView()` does this step itself. |
| `discoverStyles` | `styles` in the result of `DocxDocument.buildDocumentView()` or `buildNodesForDocumentView()`. It covers all nodes of that view; you cannot pass a selection. |
| `serializeToHtml` | `DocxDocument.toHtml()`, which converts the whole document, not a list of nodes. Call `DocxDocument.insertParagraphBookmarks()` first: paragraphs without an id are left out. |
| `serializeToMarkdown` | `DocxDocument.toMarkdown()`, which converts the whole document, not a list of nodes. Call `DocxDocument.insertParagraphBookmarks()` first: paragraphs without an id are left out. |
| `serializeToPlainText` | `DocxDocument.toPlainText()`, which converts the whole document, not a list of nodes. Call `DocxDocument.insertParagraphBookmarks()` first: paragraphs without an id are left out. |
| `collectSerializerBlocks` | `Array.from(iterateSerializerBlocks(nodes, options))` |
| `defaultIsStructuralHeading` | `iterateSerializerBlocks()` applies it when no `isHeading` is given. By itself: `node.heading?.source === 'word_style' && typeof node.heading.level === 'number'`. |
| `inlineTagsToHtml`, `inlineTagsToMarkdown` | No replacement. `tokenizeToonInline(text)` splits tagged text into tags and text for your own conversion. |
| `TOON_INLINE_TAG_RE` | `tokenizeToonInline(text)`, which splits text with the same expression. |
| `formatToonCommentEndnoteLines` | `formatToonCommentsEndnotesBlock([node])`, which puts the line `#COMMENTS` before the same lines. |
| `buildCleanToRawOffsetMap`, `cleanToRawOffset` | No replacement. |

#### Validation

| Removed | Use instead |
|---|---|
| `validateDocument` | `DocxDocument.validate()` |
| `validateAiRevisions` | `DocxDocument.validateAiRevisions()`, which takes the author and reads the document parts itself. |
| `ValidateAiRevisionsOptions` (type), `AiRevisionStoryInput` (type) | No replacement. The method takes the author and an optional `AiRevisionValidationTouchedContext`. |
| `AI_REVISION_VALIDATION_STORY_PARTS` | No replacement. The values were `word/footnotes.xml`, `word/endnotes.xml`, `word/comments.xml` and `word/glossary/document.xml`. |
| `validateStructuralInsertion` | `validateStructuralInsertions(nodes, [context])`. Without its third argument it runs the same checks. |
| `structuralValidators` | No replacement. `validateStructuralInsertions()` runs them. |
| `isRunInHeadingParagraph` | `collectRunInHeadingIds([paragraph]).size > 0`, only for a paragraph that has a SafeDocx id. Without one the result is always `false`. |

### WordprocessingML constants

These have no replacement as constants. `W_NS`, `R_NS`, `WP_NS` and `A_NS` are still exported.

**Element and attribute names.** Each was the namespace in braces followed by the local name. Write `W_P` as `` `{${W_NS}}p` ``. The object `W` holds many of the local names, such as `W.p`.

| Removed | Local name |
|---|---|
| `W_BODY` | `body` |
| `W_DOCUMENT` | `document` |
| `W_SECTPR` | `sectPr` |
| `W_P` | `p` |
| `W_PPR` | `pPr` |
| `W_PSTYLE` | `pStyle` |
| `W_JC` | `jc` |
| `W_R` | `r` |
| `W_RPR` | `rPr` |
| `W_T` | `t` |
| `W_BR` | `br` |
| `W_TAB` | `tab` |
| `W_B` | `b` |
| `W_B_CS` | `bCs` |
| `W_I` | `i` |
| `W_I_CS` | `iCs` |
| `W_U` | `u` |
| `W_STRIKE` | `strike` |
| `W_DSTRIKE` | `dstrike` |
| `W_CAPS` | `caps` |
| `W_SMALLCAPS` | `smallCaps` |
| `W_VANISH` | `vanish` |
| `W_RFONTS` | `rFonts` |
| `W_SZ` | `sz` |
| `W_SZ_CS` | `szCs` |
| `W_COLOR` | `color` |
| `W_HIGHLIGHT` | `highlight` |
| `W_SHD` | `shd` |
| `W_RSTYLE` | `rStyle` |
| `W_BOOKMARK_START` | `bookmarkStart` |
| `W_BOOKMARK_END` | `bookmarkEnd` |
| `W_FLDCHAR` | `fldChar` |
| `W_FLDCHARTYPE` | `fldCharType` |
| `W_INSTRTEXT` | `instrText` |
| `W_FLDSIMPLE` | `fldSimple` |
| `W_DIRTY` | `dirty` |
| `W_HYPERLINK` | `hyperlink` |
| `W_NUMPR` | `numPr` |
| `W_ILVL` | `ilvl` |
| `W_NUMID` | `numId` |
| `W_TBL` | `tbl` |
| `W_TR` | `tr` |
| `W_TC` | `tc` |
| `W_TBLPR` | `tblPr` |
| `W_TCPR` | `tcPr` |
| `W_SECTTYPE` | `type` |
| `W_HEADERREFERENCE` | `headerReference` |
| `W_FOOTERREFERENCE` | `footerReference` |
| `W_COMMENT_RANGE_START` | `commentRangeStart` |
| `W_COMMENT_RANGE_END` | `commentRangeEnd` |
| `W_INS` | `ins` |
| `W_DEL` | `del` |
| `W_DELTEXT` | `delText` |
| `W_MOVEFROM` | `moveFrom` |
| `W_MOVETO` | `moveTo` |
| `W_RPRCHANGE` | `rPrChange` |
| `W_PPRCHANGE` | `pPrChange` |
| `W_ID` | `id` |
| `W_NAME` | `name` |
| `W_AUTHOR` | `author` |
| `W_DATE` | `date` |
| `W_VAL` | `val` |

**Other values.**

| Removed | Value |
|---|---|
| `V_NS` | `urn:schemas-microsoft-com:vml` |
| `M_NS` | `http://schemas.openxmlformats.org/officeDocument/2006/math` |
| `UNDERLINE_NONE` | `none` |
| `UNDERLINE_SINGLE` | `single` |
| `UNDERLINE_DOUBLE` | `double` |
| `UNDERLINE_DOTTED` | `dotted` |
| `UNDERLINE_DASHED` | `dash` |
| `UNDERLINE_WAVY` | `wave` |
| `UNDERLINE_WORDS` | `words` |
| `ALIGN_LEFT` | `left` |
| `ALIGN_CENTER` | `center` |
| `ALIGN_RIGHT` | `right` |
| `ALIGN_JUSTIFY` | `both` |
| `FLDCHAR_BEGIN` | `begin` |
| `FLDCHAR_SEPARATE` | `separate` |
| `FLDCHAR_END` | `end` |
| `HIGHLIGHT_YELLOW` | `yellow` |
| `HIGHLIGHT_GREEN` | `green` |
| `HIGHLIGHT_CYAN` | `cyan` |
| `HIGHLIGHT_MAGENTA` | `magenta` |
| `HIGHLIGHT_BLUE` | `blue` |
| `HIGHLIGHT_RED` | `red` |
| `HIGHLIGHT_DARK_BLUE` | `darkBlue` |
| `HIGHLIGHT_DARK_CYAN` | `darkCyan` |
| `HIGHLIGHT_DARK_GREEN` | `darkGreen` |
| `HIGHLIGHT_DARK_MAGENTA` | `darkMagenta` |
| `HIGHLIGHT_DARK_RED` | `darkRed` |
| `HIGHLIGHT_DARK_YELLOW` | `darkYellow` |
| `HIGHLIGHT_DARK_GRAY` | `darkGray` |
| `HIGHLIGHT_LIGHT_GRAY` | `lightGray` |
| `HIGHLIGHT_BLACK` | `black` |
| `HIGHLIGHT_NONE` | `none` |
| `R_ID` | `{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id` |

**Maps and functions for names in braces.**

| Removed | Use instead |
|---|---|
| `NSMAP` | No replacement. It mapped the prefixes `w`, `r`, `wp`, `a`, `v` and `m` to their namespaces. |
| `PREFIX_MAP` | No replacement. It was the reverse of `NSMAP`. |
| `clarkToPrefixed`, `prefixedToClark`, `localName` | No replacement. On a DOM node, `namespaceURI` and `localName` give the parts. `nodeName` has the prefix that the document uses, which need not be `w`. |

### Formatting, labels and list numbers

| Removed | Use instead |
|---|---|
| `stripFormattingTags`, `stripHighlightTags`, `stripFontTags` | No direct replacement. Closest: `stripAllInlineTags(text)`, which removes every kind of inline tag, not only one. `stripHyperlinkTags()` is still exported. |
| `hasFormattingTags`, `hasFontTags` | No replacement. `hasHighlightTags()` and `hasHyperlinkTags()` are still exported. |
| `HIGHLIGHT_TAG` | No replacement. It was `'highlight'`. |
| `emitFormattingTags`, `mergeAdjacentTags`, `computeModalBaseline`, `computeParagraphFontBaseline`, `AnnotatedRun` (type), `FormattingBaseline` (type), `FontBaseline` (type) | No replacement for the functions. `DocxDocument.buildDocumentView({ showFormatting: true })` gives the tagged text of each paragraph in `tagged_text`. |
| `escapeHtmlAttribute` | No replacement. |
| `extractParagraphFormatting`, `ParagraphFormatting` (type) | No direct replacement. Closest, for a loaded document: each node from `DocxDocument.buildDocumentView()` has `style_fingerprint` (style name, alignment, and indents rounded to 0.1 point) and `paragraph_style_id`. There is no outline level. |
| `extractListLabel`, `stripListLabel`, `ListLabelResult` (type) | No replacement for text you pass in. `list_metadata` of each node from `DocxDocument.buildDocumentView()` has the label and its `LabelType`. |
| `computeListLabelForParagraph` | `advanceListLabel(model, counters, params)?.label ?? ''` |
| `resolveDisplayedListNumbering` | With `const found = numbering && resolveParagraphNumbering(paragraph, styles, numbering)`: `found && numbering.nums.has(found.numId) ? found : null`. Keep both checks: `resolveParagraphNumbering()` throws when `numbering` is `null`, and returns a result for a `numId` that `numbering` does not define. |
| `collectNumberingLinkedStyleIds` | No replacement. |
| `renderListLevelText`, `renderReferenceNumber`, `resolveReferenceNumber`, `ReferenceNumberForm` (type), `ReferenceNumberRefusal` (type), `RelativeReferenceContext` (type) | No replacement. |

The older list-number functions counted numbers with their own rules. `parseNumberingXml()` with `computeParagraphListLabels()` gives the labels of a list of paragraphs, and `advanceListLabel()` moves the counters one paragraph at a time. Their results can differ from the old ones.

| Removed | Use instead |
|---|---|
| `parseAbstractNumElement`, `parseLevelElement`, `ListLevelInfo` (type), `NumberingDefinition` (type) | `parseNumberingXml(numberingDocument)`, which reads the whole numbering part into a `NumberingModel` of `AbstractNum` and `NumberingLevel`. |
| `createNumberingState`, `getCounters`, `processNumberedParagraph`, `NumberingState` (type) | `advanceListLabel()` with `NumberingCounters`, a `Map` that you create empty. |
| `expandLevelText`, `expandLevelTextWithLegal` | `label` in the result of `advanceListLabel()`. No function takes only a level text. |
| `isLegalNumberingActive` | No replacement. `NumberingLevel` has `isLgl` for its own level; the old function looked at every level down to the current one. |
| `formatNumber`, `detectContinuationPattern`, `getEffectiveLevel`, `ContinuationInfo` (type) | No replacement. |

### XML and DOM helpers

| Removed | Use instead |
|---|---|
| `findChild` | `parent.getElementsByTagName(tagName).item(0)`. Despite its name it searched all descendants. For direct children, `getFirstChild()` or `findChildByTagName()`. |
| `textContent` | `node?.textContent ?? ''` |
| `setLeafText`, `unwrapElement`, `createWmlElement`, `createWmlTextElement` | No replacement. Use the DOM: for example `doc.createElementNS(W_NS, 'w:p')`. `unwrapAllByTagName()` unwraps every descendant with one tag name. |
| `attributeXmlParseError` | `isUnattributedXmlParseError(error) ? (await findUnparseableXmlPart(buffer, source)) ?? error : error` |
| `removeRepeatedNamespaceDeclarations` | No replacement. `parseXml()` applies it when a parse fails for this reason. |
| `detectWmlConformanceClass` | No direct replacement. Closest: `assertTransitionalWordprocessingML(part)`, which throws `UnsupportedConformanceClassError` for a Strict document and otherwise returns nothing. It does not tell a Transitional root from an unknown one. |
| `WmlConformanceClass` (type) | No replacement. It was `'transitional' \| 'strict'`. |
| `WML_STRICT_NS` | No replacement. It was `http://purl.oclc.org/ooxml/wordprocessingml/main`. |
| `symbolRunCoordinateCharacter` | For a `w:sym` element, `runContentVisibleText(element)` gives the same character. For any other element it can return text; the old function returned `undefined`. |
| `SYM_LOCAL_NAME`, `UNRESOLVED_SYMBOL_CHARACTER` | No replacement. They were `'sym'` and `'\uFFFD'`. |
| `escapeXmlAttr` | No replacement. Set the attribute on a DOM element and call `serializeXml()`, which escapes it. |
| `OoxmlVocabularyEntry` (type) | No replacement. It described the entries of `WML`, which is still exported. |
| `collectIds` | No replacement. |

### Package parts, ZIP and relationships

| Removed | Use instead |
|---|---|
| `readZipText` | `(await DocxZip.load(buffer)).readTextOrNull(path)`. `DocxZip.load()` refuses an archive with unsafe or duplicate entry names; the old function did not check them. |
| `createZipBuffer`, `ZipCompression` (type) | No direct replacement. For a Word document, use `DocxArchive.create()`, then `DocxArchive.setFile()` and `DocxArchive.save()`. It starts from a minimal document and always compresses. For any other ZIP, use a ZIP library such as `jszip`. |
| `isSafeArchiveEntryName` | No check of a single name. `assertSafeZipEntryNames(bytes, names)` checks a whole archive and throws. |
| `resolveDocxPartPathsSync` | `await resolveDocxPartPaths(source)`. `source` is an object with `readTextOrNull` and `hasFile`, such as a `DocxZip`, not a read function. |
| `CONVENTIONAL_DOCX_PART_PATHS` | `await resolveDocxPartPaths({ readTextOrNull: async () => null, hasFile: () => false })` gives the same names. |
| `CONVENTIONAL_MAIN_DOCUMENT_PART_PATH` | `DOCX_PATHS.DOCUMENT`, the same string. |
| `PACKAGE_RELATIONSHIPS_PART_PATH` | No replacement. It was `_rels/.rels`. |
| `OFFICE_DOCUMENT_RELATIONSHIP_TYPES` | No replacement. The values were `http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument` and `http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument`. |
| `findRelatedPartPathInRelationships` | `await findRelatedPartPath(source, ownerPart, types)`, which reads the relationships of `ownerPart` from the package itself. For the package's own relationships (`_rels/.rels`), pass `''` as `ownerPart`. With `'/'` it finds nothing. |
| `relatedPartRelationshipTypes` | No replacement. To find a part and not its types, `await resolveDocxPartPaths(source)` gives the path of each. |
| `siblingPartPath`, `claimedRelationshipTargets`, `partCreationPath` | No replacement. |
| `relationshipTargetFrom` | For an owner part inside a folder: `posix.relative(posix.dirname(ownerPart), partPath)`. For one at the package root: `partPath`. |
| `parseHyperlinkRelEntries` | `parseRelationshipEntries(relsDocument)`. Keep the entries whose `type` is `OOXML.HYPERLINK_REL_TYPE` and whose `target` is not empty. `external` was `targetMode === 'External'`. |
| `parseHyperlinkRelTargets` | `parseRelationshipEntries(relsDocument)`, with the same two conditions. The old value was not the bare target but `` `${targetMode ?? 'Internal'}:${target}` ``; keep the mode if you compare links. For the bare addresses of external links, use `parseDocumentRels()`. |
| `HyperlinkRelEntry` (type) | `RelationshipEntry`, which has `targetMode` in place of `external`. `target` and `targetMode` can be `null`. |
| `listRelationshipIds` | `new Set(parseRelationshipEntries(relsDocument).keys())` |
| `ensureExternalHyperlinkRelationships` | No replacement. |
| `collectRevisionFidelityParts` | `readRevisionFidelityParts(bytes)`, which takes the DOCX bytes. For an open `DocxArchive`, pass the result of `DocxArchive.save()`. |
| `setEmittedDocumentXmlCapture`, `maybeCaptureEmittedDocumentXml` | No replacement. In Node, setting `SDX_SCHEMA_CORPUS_DIR` still writes the saved `document.xml` files to that folder. |
| `REVISION_STORY_PART_PATHS` | No replacement. The values were `word/footnotes.xml`, `word/endnotes.xml`, `word/comments.xml` and `word/glossary/document.xml`. |
| `REVISION_SIDE_PART_PATHS` | No replacement. The values were `word/comments.xml`, `word/commentsExtended.xml`, `word/people.xml`, `word/footnotes.xml` and `word/endnotes.xml`. |
| `enumerateRevisionStoryPartPaths` | No direct replacement. Closest: `enumerateSelectedRevisionStoryPartPaths(zip)` from `@usejunior/docx-core/revisions`. It is asynchronous, follows the relationships of the document, and leaves out headers and footers that no section uses. |
| `isRevisionHeaderFooterPart`, `NUMBERED_HEADER_FOOTER_RE` | No replacement. The expression was `/^word\/(?:header\|footer)\d*\.xml$/`. `DocxDocument.getSelectedHeaderFooterPartPaths()` lists the headers and footers in use. |

### Fields

| Removed | Use instead |
|---|---|
| `refreshDocxFields`, `refreshDocumentFieldsXml` | No replacement. No package recalculates field results in an existing document. |
| `FieldRefreshError`, `FieldRefreshErrorCode` (type), `FieldRefreshOptions` (type), `FieldRefreshOutcome` (type), `FieldRefreshReport` (type), `FieldRefreshStatus` (type), `FieldLocator` (type), `FieldDocxRefreshResult` (type), `FieldXmlRefreshResult` (type) | No replacement. |
| `buildBodyFieldRuns`, `groupBodyFieldRuns` | No replacement. |
| `collectFieldStructureIssues` | No direct replacement. Closest: `collectStrictFieldStructureIssues(input)`, which returns these issues and also field-order issues such as `FIELD_STRAY_SEPARATOR`, so its list can be non-empty where the old one was empty. |
| `validateStrictFieldStructure` | `collectStrictFieldStructureIssues(input)`, ignoring the codes `TEXT_INSIDE_DELETION`, `INSTRUCTION_TEXT_INSIDE_DELETION` and `DELETED_TEXT_OUTSIDE_DELETION`. The old result was `true` when no other issue is left. `validateFieldStructure()` is still exported but checks less. |
| `hasFldCharInsideDel` | No replacement. |

### Document generation

| Removed | Use instead |
|---|---|
| `BOOKMARK_NAME_MAX_LENGTH` | No replacement. It was `40`. |
| `isWordBookmarkName` | No replacement. The rule was at most 40 characters matching `/^[A-Za-z][A-Za-z0-9_]*$/`. `bookmarkNameForSlug()` makes such a name. |
| `CROSS_REFERENCE_NUMBERS` | No list at run time. The type `CrossReferenceNumber` has the same values. |
| `CROSS_REFERENCE_SHOWS` | No list at run time. The type `CrossReferenceShow` has the same values. |
| `pageReferenceInstruction` | No function returns the text. `generateDocx()` writes this field from a `PageReferenceSpec`. |
| `tableOfContentsEntryInstruction` | No function returns the text. `generateDocx()` writes this field from a `TableOfContentsEntrySpec`. |
| `buildSyntheticDocx`, `buildDocxFromParts`, `SyntheticDocxOptions` (type), `DocxPartsOptions` (type) | No replacement. They built test documents. To create a document, use `generateDocx()`. |

### Hashing, base64 and counters

| Removed | Use instead |
|---|---|
| `hash` | `createHash(algorithm).update(input).digest('hex')`. `algorithm` was `'sha256'` by default and is now required. Where `input` was an array, call `update` once for each item. |
| `toBase64` | In Node, `Buffer.from(bytes).toString('base64')`. In a browser, `btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))`. |
| `isCountingOperations`, `startOperationCounting`, `stopOperationCounting` | No replacement. |

### Types of an older comparison model

No current function takes or returns these. To compare documents, use `compareDocuments` from `@usejunior/docx-compare`.

| Removed | Use instead |
|---|---|
| `WmlComparerSettings` (type), `DEFAULT_COMPARER_SETTINGS` | `CompareOptions` from `@usejunior/docx-compare`, with other fields. The defaults that turn move and formatting tracking on are still in `DEFAULT_MOVE_DETECTION_SETTINGS` and `DEFAULT_FORMAT_DETECTION_SETTINGS`. |
| `ComparisonStats` (type) | `CompareStats` from `@usejunior/docx-compare`, with other fields. |
| `WmlComparerRevision` (type), `WmlComparerRevisionType`, `FormatChangeDetails` (type), `AlignmentResult` (type), `DiffOp` (type), `RunDiffResult` (type), `Revision` (type), `RunInfo` (type), `RunProperties` (type), `ParagraphInfo` (type), `NumberingInfo` (type), `FieldInfo` (type), `OpcPart` (type) | No replacement. |

### Only in the Node.js build

| Removed | Use instead |
|---|---|
| `resolveSoffice`, `probeSofficeUsable`, `runLibreOfficeOracle`, `OracleJob` (type) | No replacement. They ran a local LibreOffice for the tests of this project. |

## `@usejunior/docx-compare`

The root had 96 names in 0.30.0. 52 were removed, and `@usejunior/docx-compare/node`, which exports the same names, lost the same 52. In this section a replacement comes from `@usejunior/docx-compare` unless another package is named.

### Error classes

In place of `instanceof`, use `comparisonErrorInfo(error)?.code` or `comparisonErrorInfo(error)?.family`. The function returns `undefined` for an error that is not a coded comparison error, such as the `TypeError` for an unsupported option: throw such an error again. `ComparisonError` and `DocumentTooLargeError` are still exported.

| Removed | Use instead |
|---|---|
| `ComparisonInputError` | `family` is `'ComparisonInputError'`. This also covers errors that `docx-core` raises, such as `XML_PART_UNPARSEABLE`, which were not instances of the class. |
| `ComparisonTimeoutError` | `family` is `'ComparisonTimeout'`, `code` is `'COMPARISON_TIME_BUDGET_EXCEEDED'`. |
| `ComparisonInternalError` | `family` is `'ComparisonInternalError'`, `code` is `'COMPARISON_INTERNAL_ERROR'`. |
| `TaggedPublicationSafetyError` | `code` is `'PUBLICATION_PROOF_FAILED'`. |
| `AncillaryStorySafetyError` | `code` is `'ANCILLARY_STORY_UNSAFE'`. |
| `UnsupportedTextBoxRevisionError` | `code` is `'UNSUPPORTED_TEXT_BOX_REVISION'`. |
| `UnsupportedBlockContainerRevisionError` | `code` is `'UNSUPPORTED_BLOCK_CONTAINER_REVISION'`. |
| `UnsupportedTableTopologyComparisonError` | `code` is `'UNSUPPORTED_TABLE_TOPOLOGY'`, `'TABLE_PROJECTION_MISMATCH'` or `'TABLE_OCCUPANCY_UNRESOLVED'`. |
| `NoteDefinitionComparisonDeclinedError` | No replacement. The comparison catches it and continues. Where the result has `diagnostics`, it is recorded there as `noteDefinitionFallback`. |

The fields of these errors have no exported types. An error still carries them, subject to the option `errorDetail`. No replacement for:

`AncillaryHeaderFooterStoryLocator` (type), `AncillaryNoteStoryLocator` (type), `AncillaryPackageLocator` (type), `AncillaryStoryLocator` (type), `AncillaryStorySafetyCategory` (type), `AncillaryStorySafetyIssue` (type), `ParagraphPropertyMismatchDetails` (type), `ParagraphTopologyMismatchDetails` (type), `TaggedPublicationSafetyCheckName` (type), `TaggedPublicationSafetyChecks` (type), `TextBoxRevisionChange` (type)

### Options and limits

| Removed | Use instead |
|---|---|
| `COMPARE_REVISION_GROUPINGS` | No list at run time. The type `CompareRevisionGrouping` has the same values, and `parseCompareRevisionGrouping(value)` throws for any other. |
| `COMPARISON_ERROR_DETAILS` | No list at run time. The values are `'redacted'` and `'full'`. |
| `ComparisonErrorDetail` (type) | `NonNullable<CompareOptions['errorDetail']>`, the same type. |
| `COMPARISON_ERROR_FAMILIES` | No list at run time. The type `ComparisonErrorFamily` has the same values. |
| `DEFAULT_COMPARISON_LIMITS` | No replacement. Leave out `limits`, or any field of it, to get the default. The [README](../packages/docx-compare/README.md#input-limits-and-input-safety) lists the values. |

### Text, fields and formatting

| Removed | Use instead |
|---|---|
| `validateFieldStructure` | `validateFieldStructure` from `@usejunior/docx-core`, the same function. |
| `parseDocumentXml` | No direct replacement. Closest: `parseXml(xml).documentElement`, with `parseXml` from `@usejunior/docx-core`. It keeps the namespace prefixes of the document; the old function renamed other prefixes for the WordprocessingML namespace to `w:`. |
| `extractTextWithParagraphs` | No direct replacement. Closest, for a loaded document: `DocxDocument.getParagraphs()` with `getParagraphText(paragraph)`, both from `@usejunior/docx-core`. The old function also included deleted text, and left out tabs and line breaks. |
| `compareProjectedFormattingFidelity` | Call `compareFormattingFidelity()` on the `acceptAllChanges()` results of both documents, and again on the `rejectAllChanges()` results. The old `score` is the lower of the two scores. |
| `ProjectedFormattingFidelity` (type) | No replacement. It was `{ accept: FormattingFidelityReport; reject: FormattingFidelityReport; score: number }`. |
| `compareSourceProjectedFormattingFidelity`, `canonicalizeParagraphPropertiesForIdentity` | No replacement. |
| `normalizeText`, `compareTexts`, `extractRoundTripComparisonText`, `tokenizeComparisonText`, `alignComparisonSequences`, `jaccardWordSimilarity`, `wordContainmentSimilarity` | No replacement. |
| `areRunPropertiesEqual`, `areNormalizedRunPropertiesEqual`, `normalizeRunProperties`, `getChangedPropertyNames`, `categorizePropertyChanges` | No replacement. |
| `MC_NAMESPACE` | No replacement. It was `http://schemas.openxmlformats.org/markup-compatibility/2006`. |
| `groupElementsByTagNameNS`, `selectAlternateContentBranch`, `selectedElementsByTagNameNS`, `MarkupCompatibilityGroup` (type), `MarkupCompatibilityOptions` (type), `RequiredNamespace` (type) | No replacement. |
| `assertTextBoxContentUnchanged` | No replacement. |

## Import paths

| Package | Path that worked in 0.30.0 | Now |
|---|---|---|
| `docx-core` | any file under `dist/` | `.`, `/node`, `/revisions`, `/package.json` |
| `docx-mcp`, `docx-markdoc`, `odf-core`, `google-docs-core` | any file in the package | `.`, `/package.json` |

Any other path fails in Node with `ERR_PACKAGE_PATH_NOT_EXPORTED`, and in TypeScript with error TS2307 under the module resolution `Node16`, `NodeNext` or `Bundler`. The older `node10` resolution does not read the `exports` map. There the import can still type-check, if the package still contains the file. It then fails at run time, unless it imports only types.

For a file path into `docx-core`:

1. If the name is in the [`docx-core` tables](#usejuniordocx-core) above, follow the table.
2. Otherwise, if `@usejunior/docx-core` or `@usejunior/docx-core/revisions` exports it, import it from there.
3. Otherwise it was internal and has no replacement.

For the other four packages, no name left the package root. Import the name from there. A name that the root does not export has no replacement. One name differs: `SourceParagraph` from `@usejunior/docx-markdoc/dist/create/pull-source.js` is not the `SourceParagraph` that the root exports. The names are in the `API_REPORT.md` of [`docx-mcp`](../packages/docx-mcp/API_REPORT.md), [`docx-markdoc`](../packages/docx-markdoc/API_REPORT.md), [`odf-core`](../packages/odf-core/API_REPORT.md) and [`google-docs-core`](../packages/google-docs-core/API_REPORT.md).

The commands that the packages install are unchanged.

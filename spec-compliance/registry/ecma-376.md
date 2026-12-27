# ECMA-376 conformance registry

This file is the **source of truth** for safe-docx's conformance posture
against ECMA-376, 5th Edition (Office Open XML File Formats). Every entry
below maps a stable serial ID to a section identifier, a vendored schema
declaration, and the prose summary that appears in `CONFORMANCE.md`.

The format is independent of any change-management tool so the registry can
keep normative citations independent of design history. Entries are parsed by
`scripts/check_conformance_citations.mjs` and rendered into
`spec-compliance/CONFORMANCE.md` by `scripts/generate_conformance_doc.mjs`.

## Targeted sections

## [ECMA-PART1-17-2-2] Main document body

```yaml
edition: 5
part: 1
section: "17.2.2"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:body
verifiedBy: packages/docx-markdoc/src/greenfield.ts; packages/docx-markdoc/src/greenfield.test.ts
```

Part 1 §17.2.2 defines `w:body` as the main document story container. The
greenfield compiler admits one body with one final direct `w:sectPr`, replaces
the other direct body children with canonical paragraphs, and reloads the
result to verify their authored order. Multiple or misplaced section-property
topologies remain outside this bounded projection and fail closed.

## [ECMA-PART1-17-3-1-27] Paragraph style reference

```yaml
edition: 5
part: 1
section: "17.3.1.27"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:pStyle
verifiedBy: packages/docx-markdoc/src/greenfield.ts; packages/docx-markdoc/src/greenfield.test.ts; packages/docx-markdoc/src/create/readback.ts; packages/docx-markdoc/src/create/named-paragraph-styles.test.ts
```

Part 1 §17.3.1.27 defines `w:pStyle` as a paragraph's referenced style. The
greenfield compiler resolves each canonical body role to an explicit style ID,
requires that ID in the template style table, emits it under `w:pPr`, and
reloads the package to verify the resolved body/style projection.
`docx-markdoc create` writes a `{% paragraph-layout style="…" %}` paragraph
with `w:pStyle` naming a named paragraph style of the style profile, which it
declares in styles.xml; a name the profile does not define fails before any
output. The read-back reads a body paragraph's `w:pStyle` when it is not one
of create's own styles, and the build compares it with the source.

## [ECMA-PART1-17-3-2-25] w:r run content model excludes revision wrappers

```yaml
edition: 5
part: 1
section: "17.3.2.25"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_R
verifiedBy: packages/docx-compare/src/tagged/taggedTreeSerializer.ts; packages/docx-compare/src/tagged/sharedFieldMarkerRun.test.ts
```

Part 1 §17.3.2.25 defines `w:r` as a run of content with common properties.
Its CT_R content model admits run properties and run content such as `w:t`
and `w:fldChar`, but no `w:ins`, `w:del`, `w:moveFrom` or `w:moveTo`; those
revision particles wrap whole runs. When compared text shares a run with a
field character, safe-docx splits the run so each revision wraps a run
fragment that repeats the source run properties.

## [ECMA-PART1-17-3-2-29] Run style

```yaml
edition: 5
part: 1
section: "17.3.2.29"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:rStyle
verifiedBy: packages/docx-markdoc/src/import.ts; packages/docx-core/src/primitives/comments.ts; packages/docx-core/src/primitives/footnotes.ts; packages/docx-markdoc/src/annotation-roundtrip.test.ts; packages/docx-core/src/generation/emit/properties.ts; packages/docx-core/src/generation/validate-spec.ts; packages/docx-core/src/generation/generation-cross-references.test.ts; packages/docx-markdoc/src/create/cross-reference-style.test.ts
```

Part 1 §17.3.2.29 defines `w:rStyle` as the character style applied to a run.
safe-docx admits resolvable named styles in imported annotation bodies, retains
their style identifiers in the canonical representation, and re-emits those
identifiers when projecting the annotation as a comment or footnote. Missing
non-character, and cyclic style chains remain outside the admitted subset and
fail closed. Generation writes a text run's or a number cross-reference's
`characterStyleId` as `w:rStyle`, first in its `w:rPr`, and refuses one that
names no declared character style; on a cross-reference it sits on every run
of the field. `docx-markdoc create` applies a style profile's
`crossReference` character style this way and reads each field's run styles
back.

## [ECMA-PART1-17-3-2-38] Run font size

```yaml
edition: 5
part: 1
section: "17.3.2.38"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:sz
verifiedBy: packages/docx-markdoc/src/import.ts; packages/docx-core/src/primitives/comments.ts; packages/docx-core/src/primitives/footnotes.ts; packages/docx-markdoc/src/annotation-roundtrip.test.ts
```

Part 1 §17.3.2.38 defines `w:sz` as a run font size expressed in half-points.
safe-docx retains positive integral half-point sizes from imported annotation
bodies and re-emits them across comment and footnote projections.

## [ECMA-PART1-17-3-2-43] Run character scale

```yaml
edition: 5
part: 1
section: "17.3.2.43"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_TextScale
verifiedBy: packages/docx-core/src/generation/emit/properties.ts; packages/docx-markdoc/src/create/esign-anchor.test.ts
```

Part 1 §17.3.2.43 defines `w:w` as the character width relative to the normal
width. The generation API emits positive integer percentages in transitional
WordprocessingML.

## [ECMA-PART4-14-9-1-1] VML rich text-box content (w:txbxContent)

```yaml
edition: 5
part: 4
section: "14.9.1.1"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:txbxContent
verifiedBy: packages/docx-compare/src/tagged/textBoxRevisionSafety.ts; packages/docx-compare/src/tagged/pipeline.ts; packages/docx-compare/src/tagged/pipeline-text-box-stories.test.ts; packages/docx-compare/src/tagged/pipeline-text-box-hyperlink.test.ts; packages/docx-compare/src/tagged/pipeline-text-box-drawing-shape.test.ts; packages/docx-compare/src/tagged/pipeline-text-box-storage-shape.test.ts; packages/docx-compare/src/tagged/pipeline-header-footer-text-box-lifecycle.test.ts
```

Part 4 §14.9.1.1 defines `w:txbxContent` as the rich
WordprocessingML-content container inside a drawing object. It prohibits
references to comments, footnotes, and endnotes, as well as nested
`w:txbxContent`. safe-docx compares a bounded subset of these stories
independently of the surrounding body, preserves the drawing scaffold around
each one, and rejects story references to comments, footnotes and endnotes
before comparison.

**Pictures, objects and nested boxes inside a story are inside the subset.** A
VML picture (`w:pict`), a DrawingML picture (`w:drawing`) or an embedded object
(`w:object`) in a changed story is carried as one atomic comparison leaf: an
unchanged one passes through without revision markup, and one whose markup
changed is a tracked deletion of the old run plus a tracked insertion of the new
one. A change to the relationship closure the story reaches through `r:*` or
`o:relid` attributes — a hyperlink added, removed or pointed at another target,
or a picture that now names another image part — is compared like any other
story change: the old reference is a tracked deletion bound to the original
target and the new one a tracked insertion bound to the revised target, and
every relationship either side needs is imported, under an id unique there,
into the relationship part of the part that owns the box (the footer's own
`.rels` for a footer box), with an internal target's part copied in alongside
(Part 2 §6.5.3.4). Identical box markup whose relationship ids now resolve
elsewhere counts as a change. A part replaced under the same relationship is
carried by the story comparison and listed by the picture payload audit, so it
is never carried silently. A main-document story holding a nested box —
non-conformant under this clause, but present in documents a comparison
receives — is compared too: the nested box is compared as a story of its own,
cut before its enclosing story and spliced back after it, and a nested box whose
anchor the enclosing story tracks as inserted or deleted has its own story
marked the same way. A header or footer story holding a nested box is still
refused.

**Text boxes authored in Microsoft Word are inside that subset.** Word stores
one modern text box twice within a single `mc:AlternateContent` — an `mc:Choice`
holding the DrawingML spelling (`a:graphic`, `wps:txbx`) and an `mc:Fallback`
holding the VML spelling (`v:textbox`) — and renders exactly one of them.
safe-docx groups the two stored copies as the one visual box a reader sees,
numbers diagnostics by that visual ordinal, and compares each stored copy as its
own story. Accepting every revision in the result reproduces the revised story
text and rejecting every revision reproduces the original, in both stored
branches.

**A box stored differently in the two documents is inside the subset.** A box
saved VML-only by an older writer and twinned by a newer Word, a twinned box
saved back as VML only, or a standalone DrawingML box that gained a VML
fallback is one box when the spelling both documents store keeps its identifier
(the VML shape `id` or the DrawingML `wp:docPr/@id`). The original side takes
the revised storage around its own story, so every stored copy is compared with
the original text and carries identical tracked text: Word, which reads the
`mc:Choice`, and an older reader, which reads the `mc:Fallback`, show the same
redline. A box whose storage alone changed (a re-save) carries no text
revision; Reject All keeps the revised storage around the original text. The
spelling only one document stores is listed with the `drawing` scope, below:
nothing on the other side can be compared with it, and no rule maps every
DrawingML property (`wp:simplePos`, `behindDoc`, rotation, fill) onto VML, so
the reader of that spelling may see a different drawing. In the main story, a
box whose storage cannot be carried (it stores more than the box, names
relationships that mean something else in the original, brings or takes away a
VML template another box relies on, or holds copies that say different things),
or whose shared spelling alone changed, is tracked as replaced instead; in a
header or footer it is refused.

The claim covers main-document stories and stories in relationship-selected
header and footer parts, including a **standalone** DrawingML text box — a
`wps:txbx` with no `mc:AlternateContent` twin — whose `wps:wsp` host is
fingerprinted as the scaffold. It does not cover a text-box story with a
relationship reference that resolves to nothing in its owning part; that check
applies to twinned and untwinned boxes alike.

**A changed drawing around a changed story is inside the subset, as a listed
change.** A box's size, position and wrap live in its drawing (the `w:drawing`,
`w:pict` or `w:object` around the story: a DrawingML `wp:extent`,
`wp:positionH`/`wp:positionV` or `wp:wrap*`, a VML `style` or `w10:wrap`), and
Part 1 §17.13.5 defines no revision element for any of it. When the story text
and the drawing both changed, safe-docx tracks the text inside the box, carries
the revised drawing, and lists the box once in `unrepresentedChanges` with the
`drawing` scope: Accept All shows the revised text and drawing, Reject All the
original text in the revised drawing. Every stored copy of a twinned box moves
together. A drawing whose relationship ids mean something else in the original,
or which hosts a different number of stories, is instead left to the main-story
comparison, which tracks the whole box as replaced; so is a main-story box whose
drawing alone changed. In a header or footer, where a replaced box cannot be
tracked, a changed drawing is listed whether or not its text changed, and a
drawing that names another anchor identity there is still refused.

**Inserted and deleted main-document text boxes are inside the subset.** Boxes
pair across the two documents by anchor identity — the VML shape `id` and the
DrawingML `wp:docPr/@id`, combined for the two stored copies of one twinned box
— and only boxes without a usable identity fall back to their position between
identified boxes. A box with no counterpart stays whole in the body comparison,
which tracks its anchor run as inserted or deleted, and every paragraph and text
run of its story is marked with the same revision kind, in every stored copy.
An inserted or deleted box whose story holds a prohibited reference is
refused, as a changed one is; a picture, an object or a nested box in it is
carried and marked with the box. Anonymous boxes paired by position whose
storage shapes disagree are tracked as replaced; where their counts differ as
well, so that position cannot pair them, they are still refused.

**Inserted and deleted header and footer text boxes are inside the subset
too.** Boxes in a header or footer part pair by the same anchor identity. When
one has no counterpart — or a pair is stored differently with no identifier in
common, or its drawing changed under the same identity — the whole part is
compared as one story: the box stays whole there, its anchor run is tracked as
inserted or deleted, and every paragraph and text run of its story is marked
with the same revision kind, in every stored copy. A paired box whose text
changed is compared as its own story inside that part. The rest of the part
must differ only in plain paragraph text under the same relationships, and
the part's section topology and bindings must match; otherwise the comparison
is refused.

## [ECMA-PART4-19-1-2-11] VML image data relationship (v:imagedata)

```yaml
edition: 5
part: 4
section: "19.1.2.11"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/vml-main.xsd#element:imagedata
verifiedBy: packages/docx-compare/src/tagged/textBoxRevisionSafety.ts; packages/docx-compare/src/tagged/picturePayload.ts; packages/docx-compare/src/tagged/pipeline-text-box-atomic-leaves.test.ts; packages/docx-compare/src/tagged/pipeline-picture-payload-swap.test.ts
```

Part 4 §19.1.2.11 defines `v:imagedata`, the image of a VML picture, which names
its image part by relationship id through either `r:id` or the
`urn:schemas-microsoft-com:office:office` attribute `o:relid`; both are typed
`ST_RelationshipId`. safe-docx reads both spellings as relationship references
when it fingerprints the relationship closure of a text-box story, when it
rebinds a compared story's relationship ids to the owning part, and when it
renumbers, imports and audits picture payloads, so a picture stays bound to its
image and a swapped image is redlined in the main story or listed in
`unrepresentedChanges` elsewhere, never lost.

## [ECMA-PART1-20-4-2-38] DrawingML rich text-box content (w:txbxContent)

```yaml
edition: 5
part: 1
section: "20.4.2.38"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/dml-wordprocessingDrawing.xsd#element:txbxContent
verifiedBy: packages/docx-compare/src/tagged/textBoxRevisionSafety.ts; packages/docx-compare/src/tagged/pipeline-text-box-atomic-leaves.test.ts; packages/docx-compare/src/tagged/pipeline-text-box-drawing-shape.test.ts; packages/docx-compare/src/tagged/pipeline-text-box-storage-shape.test.ts
```

Part 1 §20.4.2.38 defines `w:txbxContent` inside a DrawingML text box
(`wps:txbx`) and, like Part 4 §14.9.1.1 for VML, calls a story non-conformant
when it holds references to the comment, footnote or endnote stories or another
`w:txbxContent`. safe-docx compares the DrawingML copy of a Word text box under
the same rules as its VML twin: a picture in the story is an atomic leaf, a
nested box in a main-document story is compared as its own story, and story
references stay refused. A DrawingML box written with no VML fallback is
compared the same way, its `wps:wsp` host standing in for the VML scaffold, and
a box stored as DrawingML in one document and twinned in the other has its
compared text written into every stored copy (see ECMA-PART4-14-9-1-1).

## [ECMA-PART4-19-1-2-22] VML text-box host (v:textbox)

```yaml
edition: 5
part: 4
section: "19.1.2.22"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/vml-main.xsd#type:CT_Textbox
verifiedBy: packages/docx-compare/src/tagged/textBoxRevisionSafety.ts; packages/docx-compare/src/tagged/pipeline.ts; packages/docx-compare/src/tagged/pipeline-text-box-stories.test.ts; packages/docx-compare/src/tagged/pipeline-text-box-drawing-shape.test.ts; packages/docx-compare/src/tagged/pipeline-text-box-storage-shape.test.ts
```

Part 4 §19.1.2.22 defines the Transitional VML `v:textbox` host. Throughout the
accepted comparison subset, safe-docx places tracked changes only in the hosted
WordprocessingML story, never around the drawing object.

The host element is derived from the schema rather than matched by name.
`v:textbox` (`CT_Textbox`) is the only declared parent of `w:txbxContent`, and it
belongs to `EG_ShapeElements`, which `CT_Shape` shares with `CT_Rect`,
`CT_RoundRect`, `CT_Oval` and others. safe-docx therefore treats the VML parent
of the nearest `v:textbox` as the host, and accepts `v:shape`, `v:rect`,
`v:roundrect` and `v:oval` alike.

Where a story's host is untwinned, safe-docx requires both sides to present a
scaffold it can fingerprint — the VML host, or the DrawingML `wps:wsp` of a box
with no VML fallback — and refuses the comparison otherwise. **That requirement
is deliberately not enforced for a text box stored inside
`mc:AlternateContent`**, whose two copies are grouped as one box. A scaffold that differs between the two sides — a resized,
moved or rewrapped shape — is paired rather than refused: no revision element
can carry the shape's `style` or `w10:wrap`, so a changed story is tracked inside
the revised shape and the shape is listed in `unrepresentedChanges` with the
`drawing` scope (see ECMA-PART4-14-9-1-1).

## [ECMA-PART1-17-13-5-14] Deleted run content

```yaml
edition: 5
part: 1
section: "17.13.5.14"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:del
verifiedBy: packages/docx-compare/src/tagged/pipeline-text-box-stories.test.ts
```

Part 1 §17.13.5.14 defines `w:del` as deleted inline run content.
safe-docx emits this ordinary run-level revision form inside supported VML
text-box stories and validates that rejecting the assembled comparison
recovers the original story text.

## [ECMA-PART1-17-13-5-18] Inserted run content

```yaml
edition: 5
part: 1
section: "17.13.5.18"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:ins
verifiedBy: packages/docx-compare/src/tagged/pipeline-text-box-stories.test.ts
```

Part 1 §17.13.5.18 defines `w:ins` as inserted inline run content.
safe-docx emits this ordinary run-level revision form inside supported VML
text-box stories and validates that accepting the assembled comparison
recovers the revised story text.

## [ECMA-PART1-17-16-13] w:delInstrText containment in tracked deletions

```yaml
edition: 5
part: 1
section: "17.16.13"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:delInstrText
verifiedBy: packages/docx-compare/src/tagged/pipeline.ts; packages/docx-compare/src/tagged/taggedTreeSerializer.ts; packages/docx-compare/src/tagged/pipeline.field-validation.test.ts
```

Part 1 §17.16.13 requires every `w:delInstrText` run to sit inside `<w:del>`
and describes it as deleted field code within a complex field. The runtime
enforcement lives in
`packages/docx-compare/src/tagged/pipeline.ts` (the
`validateFieldStructure` function). This requirement does not constrain the
placement of sibling `w:fldChar` runs relative to the enclosing deletion.

## [ECMA-PART1-17-13-5] Paragraph-level OOXML markers

```yaml
edition: 5
part: 1
section: "17.13.5"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:pPrChange
verifiedBy: packages/docx-compare/src/tagged/taggedTreeSerializer.ts; packages/docx-core/src/integration/cross-implementation-suite.test.ts; packages/docx-core/src/integration/libreoffice-oracle-trust-boundary.test.ts; packages/docx-compare/src/tagged/textBoxRevisionSafety.ts; packages/docx-compare/src/tagged/pipeline-text-box-drawing-shape.test.ts
```

Specific OOXML elements (notably `w:commentRangeStart`, `w:commentRangeEnd`,
`w:bookmarkStart`, `w:bookmarkEnd`, `w:permStart`, `w:permEnd`, and the
`pPrChange`/`rPrChange`
revision markers) are valid as direct children of `<w:p>` (and of revision
wrappers like `<w:ins>` / `<w:del>` / `<w:moveFrom>` / `<w:moveTo>`) but
never inside `<w:r>`. safe-docx's tagged serializer emits them as
siblings of `<w:r>`, not as leaves wrapped in a synthetic run. The
authoritative list lives in `packages/docx-compare/src/tagged/taggedTreeSerializer.ts`.

## [ECMA-PART1-17-13-6-1] Bookmark end

```yaml
edition: 5
part: 1
section: "17.13.6.1"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:bookmarkEnd
verifiedBy: packages/docx-core/src/integration/advanced-revision-classification.test.ts; packages/docx-core/src/generation/emit/paragraph.ts; packages/docx-core/src/generation/structural-checks.ts; packages/docx-core/src/generation/generation-cross-references.test.ts
```

`w:bookmarkEnd` closes a bookmark range. safe-docx's advanced-record matrix
claims only bounded preservation around accept/reject and comparison, not
bookmark identity or consumer semantics. Generation (#1236) closes each
bookmark it emits after the paragraph's content, with the `w:id` of its
`w:bookmarkStart`, and the generated-package structural check verifies that
every end follows a start with the same id.

## [ECMA-PART1-17-13-6-2] Bookmark start

```yaml
edition: 5
part: 1
section: "17.13.6.2"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:bookmarkStart
verifiedBy: packages/docx-core/src/integration/advanced-revision-classification.test.ts; packages/docx-core/src/generation/emit/paragraph.ts; packages/docx-core/src/generation/structural-checks.ts; packages/docx-core/src/generation/bookmark-names.ts; packages/docx-core/src/generation/generation-cross-references.test.ts; packages/docx-markdoc/src/create/cross-references.test.ts
```

`w:bookmarkStart` opens a bookmark range. The matrix records sampled
preservation only; range identity and bookmark semantics are separate gaps.
Generation (#1236) opens a bookmark after a body paragraph's properties. Its
`w:id` comes from the sequence comment ranges use, since the clause calls the
id unique within the document. Its `w:name` keeps to what Word's Bookmark
dialog accepts (at most 40 characters, a leading letter, letters, digits and
underscores), unique without regard to case. The structural check verifies
unique ids and names and that no bookmark id equals a comment-range id.
Unique names are a safe-docx policy stricter than the clause, which lets a
document repeat a name and keeps the first range; Word 16.114 keeps the last
(#1264). The comparison harness therefore records a repeat in an input, or
one an output keeps from an input no more often than that input has it, as
a warning, and fails a repeat the comparison introduces or multiplies.

## [ECMA-PART1-17-13-7-1] Permission range end

```yaml
edition: 5
part: 1
section: "17.13.7.1"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:permEnd
verifiedBy: packages/docx-core/src/integration/advanced-revision-classification.test.ts
```

`w:permEnd` closes an editing-permission range. Preservation does not imply
permission enforcement or validation of range identity.

## [ECMA-PART1-17-13-7-2] Permission range start

```yaml
edition: 5
part: 1
section: "17.13.7.2"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:permStart
verifiedBy: packages/docx-core/src/integration/advanced-revision-classification.test.ts
```

`w:permStart` opens an editing-permission range. safe-docx makes no claim that
it enforces the permission represented by this marker.

## [ECMA-PART1-17-13-8-1] Proofing error anchors

```yaml
edition: 5
part: 1
section: "17.13.8.1"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:proofErr
verifiedBy: packages/docx-compare/src/tagged/wordSaveMarkers.ts; packages/docx-compare/src/tagged/pipeline-word-save-markers.test.ts
```

Part 1 §17.13.8.1 defines `w:proofErr` as the start or end anchor of one
spelling or grammar error an application found. The anchors show no reader
anything, and Word rewrites them on save, so the comparison never reports one
as a tracked change and matches the content on either side as if they were not
there. A paragraph holding only anchors compares as an empty one.

In a paragraph both documents have, the output keeps the revised document's
anchors and drops the original's, so Reject All does not bring the original's
back. The same holds inside a tracked change both documents already have. An
anchor before a field stays before it, and one inside the field's result stays
inside. A paragraph only one document has and a moved paragraph keep their
anchors.

## [ECMA-PART1-17-11-14] w:footnoteReference identifier vs display number

```yaml
edition: 5
part: 1
section: "17.11.14"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:footnoteReference
verifiedBy: packages/docx-core/src/footnotes.ts; packages/docx-core/src/footnotes.test.ts
```

`w:id` on `w:footnoteReference` is a *reference identifier*, not the
displayed footnote number. For the supported Word-conventional package
surface, display numbers are derived sequentially by document order. The
runtime ordering logic (`findReferencesInOrder` in
`packages/docx-core/src/footnotes.ts`) implements that distinction.

The current `isReservedId` helper skips numeric IDs `0` and `1`, following a
convention seen in Word-produced packages. That is a conformance gap, not a
rule of §17.11.14: the standard identifies separator and continuation-
separator notes through note type and does not normatively reserve those
numeric identifiers. Arbitrary packages that use `0` or `1` for user notes,
full `w:type` interpretation, and complete `w:customMarkFollows` display-mark
semantics are outside the present numbering claim.

This claim is bounded to the runtime and test evidence listed above.

## [ECMA-PART1-17-11-1] w:continuationSeparator continuation separator note

```yaml
edition: 5
part: 1
section: "17.11.1"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:continuationSeparator
verifiedBy: packages/docx-core/src/primitives/footnote-shapes.ts; packages/docx-core/src/generation/generation-footnotes.test.ts
```

Part 1 §17.11.1 defines `w:continuationSeparator` as the mark that
separates the main story from a footnote continued from the previous page.
The footnotes part that `add_footnote` bootstraps and that generation emits
holds a `w:type="continuationSeparator"` note (id 0) whose run is this
mark, as Word writes it.

## [ECMA-PART1-17-11-7] w:endnoteReference identifier binding

```yaml
edition: 5
part: 1
section: "17.11.7"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:endnoteReference
verifiedBy: packages/docx-compare/src/tagged/pipeline.ts; packages/docx-compare/src/tagged/ancillaryNoteComparison.ts; packages/docx-compare/src/tagged/inlineFootnoteAnchorPair.ts; packages/docx-compare/src/tagged/noteReferenceIdentity.test.ts
```

Part 1 §17.11.7 defines `w:endnoteReference` as an automatically numbered
run that references one endnote, and its `w:id` attribute names "the
footnote or endnote which is being referenced"; an ID absent from the
endnotes part makes the document non-conformant. Like
`w:footnoteReference` (§17.11.14), the identifier binds an anchor to its
definition and is not the displayed number. When a comparison edits an
endnote body beside unchanged endnotes, docx-compare keeps one stable
anchor per aligned position and tracks the definition change inside the
endnote, so every surviving reference still names the endnote whose body
belongs to it after Accept and after Reject. A paragraph holding several
anchors pairs them by position within the paragraph, whether the revised
identifiers were renumbered to avoid a collision or were already distinct.
Footnote and endnote identifiers are separate spaces and are reconciled
independently.

This claim covers that comparison reconciliation; it is not a claim about
endnote numbering formats, placement or `w:customMarkFollows` display.

## [ECMA-PART1-17-11-9] w:footnote special footnote list in document settings

```yaml
edition: 5
part: 1
section: "17.11.9"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:footnote
verifiedBy: packages/docx-core/src/generation/emit/settings-part.ts; packages/docx-core/src/generation/generation-footnotes.test.ts
```

Part 1 §17.11.9 requires every footnote that is not of type normal to be
listed under the document-wide `w:footnotePr`, or it shall not be loaded.
When a generated document has footnotes, `settings.xml` lists the separator
(id -1) and continuation-separator (id 0) notes there. Documents edited with
`add_footnote` keep whatever settings they already had; this claim covers
generated documents.

## [ECMA-PART1-17-11-10] w:footnote footnote content

```yaml
edition: 5
part: 1
section: "17.11.10"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:footnote
verifiedBy: packages/docx-core/src/generation/emit/footnotes-part.ts; packages/docx-core/src/generation/validate-spec.ts; packages/docx-core/src/generation/generation-footnotes.test.ts; packages/docx-markdoc/src/create/footnotes.test.ts
```

Part 1 §17.11.10 defines `w:footnote` as one footnote's content, which can
be any block-level content. Generation emits one `w:footnote` per
`FootnoteSpec`, with ids 1, 2, 3, … in document order. The supported
content is a subset: one or more paragraphs, with tables and other block
content rejected at validation. Each paragraph without a `styleId` takes the
`FootnoteText` style.

## [ECMA-PART1-17-11-12] w:footnotePr document-wide footnote properties

```yaml
edition: 5
part: 1
section: "17.11.12"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:footnotePr
verifiedBy: packages/docx-core/src/generation/emit/settings-part.ts; packages/docx-core/src/generation/generation-footnotes.test.ts
```

Part 1 §17.11.12 defines the document-wide `w:footnotePr` in the settings
part. Generation writes it only when the document has a footnote, holding
the special-note list of §17.11.9 and no other property, in its `CT_Settings`
slot after `w:evenAndOddHeaders` and before `w:compat`. Numbering format,
position and restart are left at their defaults.

## [ECMA-PART1-17-11-13] w:footnoteRef footnote reference mark

```yaml
edition: 5
part: 1
section: "17.11.13"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:footnoteRef
verifiedBy: packages/docx-core/src/primitives/footnote-shapes.ts; packages/docx-core/src/generation/emit/footnotes-part.ts; packages/docx-markdoc/src/import.ts; packages/docx-core/src/generation/generation-footnotes.test.ts; packages/docx-markdoc/src/create/footnotes.test.ts
```

Part 1 §17.11.13 defines `w:footnoteRef` as the automatically numbered mark
inside a footnote. Generated and added notes open their first paragraph with
a `FootnoteReference` run holding this mark, then a run holding one space,
as Word writes them. `docx-markdoc import` treats that space run as part of
the mark's presentation and leaves it out of the imported note body, so
compile, which writes it again, does not double it.

## [ECMA-PART1-17-11-15] w:footnotes footnotes part root

```yaml
edition: 5
part: 1
section: "17.11.15"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:footnotes
verifiedBy: packages/docx-core/src/primitives/footnote-shapes.ts; packages/docx-core/src/generation/emit/footnotes-part.ts; packages/docx-core/src/generation/generation-footnotes.test.ts
```

Part 1 §17.11.15 defines `w:footnotes` as the root of the footnotes part,
holding every footnote including the separator and continuation notices.
Generation emits `word/footnotes.xml` only when the document has a footnote,
with its content type and a footnotes relationship from the main document
part. The part starts from the same separator and continuation-separator
template that `add_footnote` bootstraps.

## [ECMA-PART1-17-11-23] w:separator footnote separator note

```yaml
edition: 5
part: 1
section: "17.11.23"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:separator
verifiedBy: packages/docx-core/src/primitives/footnote-shapes.ts; packages/docx-core/src/generation/generation-footnotes.test.ts
```

Part 1 §17.11.23 defines `w:separator` as the mark that separates the main
story from the footnotes on a page. The footnotes part template holds a
`w:type="separator"` note (id -1) whose run is this mark, as Word writes it.

## [ECMA-PART1-17-3-2-2] w:bCs complex script bold in imported annotation bodies

```yaml
edition: 5
part: 1
section: "17.3.2.2"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:bCs
verifiedBy: packages/docx-markdoc/src/import.ts; packages/docx-markdoc/src/create/footnotes.test.ts
```

Part 1 §17.3.2.2 defines `w:bCs` as bold for complex-script characters only.
Generation writes it beside every `w:b`. `docx-markdoc import` admits it in
an annotation body when the run or paragraph holds no complex-script text,
where it changes nothing; with complex-script text it still fails closed.

## [ECMA-PART1-17-3-2-17] w:iCs complex script italics in imported annotation bodies

```yaml
edition: 5
part: 1
section: "17.3.2.17"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:iCs
verifiedBy: packages/docx-markdoc/src/import.ts; packages/docx-markdoc/src/create/footnotes.test.ts
```

Part 1 §17.3.2.17 defines `w:iCs` as italics for complex-script characters
only. Generation writes it beside every `w:i`. `docx-markdoc import` admits
it in an annotation body under the same rule as `w:bCs` (§17.3.2.2).

## [ECMA-PART1-17-3-2-39] w:szCs complex script font size in imported annotation bodies

```yaml
edition: 5
part: 1
section: "17.3.2.39"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:szCs
verifiedBy: packages/docx-markdoc/src/import.ts; packages/docx-markdoc/src/annotation-roundtrip.test.ts
```

Part 1 §17.3.2.39 defines `w:szCs` as the font size for complex-script
characters only. `docx-markdoc import` admits it in an annotation body when
the run or paragraph holds no complex-script text, where it changes
nothing.

## [ECMA-PART1-17-3-2-33] w:smallCaps small caps in annotation bodies

```yaml
edition: 5
part: 1
section: "17.3.2.33"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:smallCaps
verifiedBy: packages/docx-core/src/primitives/comments.ts; packages/docx-core/src/primitives/footnotes.ts; packages/docx-markdoc/src/import.ts; packages/docx-markdoc/src/annotation-smallcaps.test.ts
```

Part 1 §17.3.2.33 defines `w:smallCaps` as a toggle property (§17.7.3) that
displays the run's lowercase letters as smaller capitals without changing the
characters. `docx-markdoc import` admits `w:smallCaps` in an annotation body
and keeps the run's effective value on the annotation run: on, or an explicit
off where the run turns it off directly or where its character style alone
would turn it on (a toggle a small-caps paragraph style cancels). Comment and
footnote projection write it back as `w:smallCaps`, with `w:val="0"` for off.

## [ECMA-PART1-17-16-22] w:hyperlink container preservation under tracked changes

```yaml
edition: 5
part: 1
section: "17.16.22"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:hyperlink
verifiedBy: packages/docx-compare/src/tagged/taggedTreeSerializer.ts; packages/docx-compare/src/tagged/trackChangesAcceptorAst.ts; packages/docx-compare/src/tagged/pipeline-text-box-hyperlink.test.ts; packages/docx-core/src/primitives/relationships.ts; packages/docx-core/src/primitives/comments.ts; packages/docx-core/src/primitives/footnotes.ts; packages/docx-core/src/primitives/text.ts; packages/docx-markdoc/src/import.ts
```

`w:hyperlink` (CT_Hyperlink) is a run container inside `<w:p>` whose
`r:id` attribute carries the relationship reference to the link target.
Its content model (EG_PContent) admits run-level revision wrappers, so
tracked edits to link text nest as `<w:hyperlink><w:ins>…` /
`<w:hyperlink><w:del>…`; the reverse nesting is invalid because
CT_RunTrackChange (the `w:ins` / `w:del` content model) does not admit
`w:hyperlink`. safe-docx's comparison engine preserves the wrapper and
its attributes when serializing tagged paragraphs that contain hyperlinks,
and never merges text atoms across a hyperlink boundary. A link that exists
on one side only — added, removed, or the old and new halves of a retargeted
link — keeps its `w:hyperlink` container in the paragraph and tracks the runs
inside it, in body text and in text-box stories alike. The enforcement
lives in `packages/docx-compare/src/tagged/taggedTreeConstruction.ts`
(`nearestHyperlinkAncestor`) and
`packages/docx-compare/src/tagged/taggedTreeSerializer.ts`
(tagged hyperlink wrapper emission).

## [ECMA-PART2-6-5-2-3] part Relationships part ownership and naming

```yaml
edition: 5
part: 2
section: "6.5.2.3"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/opc/opc-relationships.xsd#element:Relationships
verifiedBy: packages/docx-core/src/primitives/relationships.ts; packages/docx-markdoc/src/import.ts
```

A part Relationships part contains relationships from one source part, and its
name is derived by inserting `_rels` immediately before the source part's last
path segment and appending `.rels` to that segment. Annotation hyperlinks in
`word/comments.xml` and `word/footnotes.xml` therefore resolve through
`word/_rels/comments.xml.rels` and `word/_rels/footnotes.xml.rels`
respectively. safe-docx derives those paths from the owning part for both
import and emission; relationship IDs from one annotation part are never
reused as identities in another part.

## [ECMA-PART2-6-5-3-4] relationship identity, type, target, and target mode

```yaml
edition: 5
part: 2
section: "6.5.3.4"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/opc/opc-relationships.xsd#type:CT_Relationship
verifiedBy: packages/docx-core/src/primitives/relationships.ts; packages/docx-core/src/primitives/comments.ts; packages/docx-core/src/primitives/footnotes.ts; packages/docx-markdoc/src/import.ts
```

Each `Relationship` has a required ID unique within its Relationships part, a
required type, a required target, and an optional target mode whose default is
Internal. For annotation hyperlinks, safe-docx accepts only the exact hyperlink
relationship type with `TargetMode="External"` and a non-empty target. Emission
allocates IDs against every existing relationship in the destination part,
sets the external mode explicitly, and reuses an existing relationship only
when both hyperlink type and external destination match.

## [ECMA-PART2-8-2] Core Properties part location and media type

```yaml
edition: 5
part: 2
section: "8.2"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/opc/opc-coreProperties.xsd#type:CT_CoreProperties
verifiedBy: packages/docx-core/src/primitives/document_properties.ts; packages/docx-core/src/primitives/document_properties.test.ts; packages/docx-mcp/src/tools/document_properties.test.ts
```

A package contains at most one Core Properties part, referenced by a core
properties relationship from the package, with the Core Properties part media
type. Its root `coreProperties` holds non-repeatable core property elements
(`CT_CoreProperties` is an `xsd:all`, so their order carries no meaning).
safe-docx locates the part through `_rels/.rels` by relationship type, never
by a fixed path, and edits only the named elements, keeping every other
element and namespace declaration. When a write sets a value in a package
without the part, safe-docx creates `docProps/core.xml` with one package
relationship and one `[Content_Types].xml` override of the core-properties
media type.

## [ECMA-PART2-8-3-4-3] dcterms:created and dcterms:modified as W3CDTF dates

```yaml
edition: 5
part: 2
section: "8.3.4.3"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/opc/opc-coreProperties.xsd#type:CT_CoreProperties
verifiedBy: packages/docx-core/src/primitives/document_properties.ts; packages/docx-core/src/primitives/document_properties.test.ts; packages/docx-core/src/generation/generation-document-properties.test.ts
```

The `created` and `modified` core property elements come from the DCMI terms
namespace, have no child elements or `xml:lang`, and carry
`xsi:type="dcterms:W3CDTF"`, with `dcterms` declared as the prefix of
`http://purl.org/dc/terms/`. safe-docx accepts only W3CDTF values (`YYYY`,
`YYYY-MM`, `YYYY-MM-DD`, or a date with a time and zone, every field in
range) for these elements, writes them with the `dcterms` prefix and the
`xsi:type`, and refuses a part that binds `dcterms` to another namespace
rather than rewriting the binding. Generation writes them from the spec and
never reads the clock.

## [ECMA-PART1-22-2] Extended File Properties part

```yaml
edition: 5
part: 1
section: "22.2"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/shared-documentPropertiesExtended.xsd#type:CT_Properties
verifiedBy: packages/docx-core/src/primitives/document_properties.ts; packages/docx-core/src/primitives/document_properties.test.ts; packages/docx-core/src/generation/generation-document-properties.test.ts
```

Extended properties are non-repeatable elements of the Extended File
Properties part's `Properties` root. §22.2 lets each one be omitted, and lets
it be empty only where its schema type admits an empty value: a string
property such as `Company` can be empty, an integer statistic such as `Pages`
cannot, and `AppVersion` has the form `XX.YYYY` (§22.2.2.2). safe-docx reads
and writes `Application`, `AppVersion`, `Company`, `Manager` and `Template` in
the root's own namespace and prefix (transitional or strict), writes only
non-empty values and refuses an `AppVersion` of any other form, keeps every
other element (statistics, heading pairs, titles of parts) untouched, creates
a missing part in the strict namespace when the main document relationship is
strict (§15.2.12.3), and lets generation omit `Application`.

## [ECMA-PART1-17-5-2-6] w:dataBinding XML mapping of a structured document tag

```yaml
edition: 5
part: 1
section: "17.5.2.6"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_DataBinding
verifiedBy: packages/docx-core/src/primitives/bound_content_control.ts; packages/docx-core/src/primitives/bound_content_control.test.ts
```

`w:sdtPr/w:dataBinding` maps a structured document tag to an XML element in a
custom XML part. When the mapping finds an element, the contents of that
element replace the run content of the tag. safe-docx refuses a text edit
inside such a tag, because the bound value would overwrite it. The clause says
to ignore the mapping on a rich-text tag; Word applies it there, so safe-docx
refuses those edits as well.

## [ECMA-PART1-17-5-2-18] w:id structured document tag unique ID

```yaml
edition: 5
part: 1
section: "17.5.2.18"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_SdtPr
verifiedBy: packages/docx-compare/src/tagged/tableTopologyNormalization.ts; packages/docx-compare/src/tagged/tableTopologyCellContentControl.test.ts
```

`w:sdtPr/w:id` gives a structured document tag a numerical ID that shall
persist across sessions. When several tags carry the same value, the first
in the document keeps it and every later one is assigned a new identifier
when the document is opened. A row replacement keeps the authored ID on both
copies of a cell-level control, so each projection holds its source ID.

## [ECMA-PART1-17-5-2-29] w:sdt block-level structured document tag

```yaml
edition: 5
part: 1
section: "17.5.2.29"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_SdtBlock
verifiedBy: packages/docx-compare/src/tagged/opaquePassthrough.ts; packages/docx-compare/src/tagged/taggedTreeConstruction.test.ts
```

A block `w:sdt` surrounds one or more block-level structures and orders its
properties, optional end properties, and content under the CT_SdtBlock model.
safe-docx preserves an unchanged direct `w:body/w:sdt` as one scaffold-owned
boundary during tagged serialization and emits controlled paragraphs for a
block control directly inside `w:tc`. Exact subtree/wrapper preservation is a
bounded metamorphic invariant rather than a requirement imposed by ECMA-376.

## [ECMA-PART1-17-5-2-31] w:sdt inline-level structured document tag

```yaml
edition: 5
part: 1
section: "17.5.2.31"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_SdtRun
verifiedBy: packages/docx-compare/src/tagged/opaquePassthrough.ts; packages/docx-compare/src/tagged/taggedTreeConstruction.test.ts
```

An inline `w:sdt` is a run-level structured document tag whose ordered children
are its properties, optional end properties, and content. The issue #582 pilot
preserves an unchanged inline SDT as one opaque semantic boundary during tagged publication;
it does not author or edit controls and makes no claim about row or cell SDTs.

## [ECMA-PART1-17-5-2-32] w:sdt cell-level structured document tag

```yaml
edition: 5
part: 1
section: "17.5.2.32"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_SdtCell
verifiedBy: packages/docx-compare/src/tagged/opaquePassthrough.ts; packages/docx-compare/src/tagged/taggedTreeConstruction.test.ts
```

A cell-level `w:sdt` surrounds one or more `w:tc` elements within a table row
and orders its properties, optional end properties, and content under the
CT_SdtCell model. safe-docx correlates the wrapper at its direct `w:tr` child
position while serializing controlled paragraphs inside the cells.

## [ECMA-PART1-17-5-2-33] w:sdtContent cell-level structured document tag content

```yaml
edition: 5
part: 1
section: "17.5.2.33"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_SdtContentCell
verifiedBy: packages/docx-compare/src/tagged/opaquePassthrough.ts; packages/docx-compare/src/tagged/taggedTreeConstruction.test.ts
```

Cell-level `w:sdtContent` contains controlled table cells. The bounded tagged
path recognizes one or more direct `w:tc` children and fails closed on wrapper
or cell-scaffold mutation.

## [ECMA-PART1-17-5-2-34] w:sdtContent block-level structured document tag content

```yaml
edition: 5
part: 1
section: "17.5.2.34"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_SdtContentBlock
verifiedBy: packages/docx-compare/src/tagged/opaquePassthrough.ts; packages/docx-compare/src/tagged/taggedTreeConstruction.test.ts
```

Block-level `w:sdtContent` contains the controlled block structures. The bounded
tagged path recognizes a contiguous sequence of direct controlled paragraphs
under a direct body-level control, or direct paragraph/table children when the
block control is inside `w:tc`; nested controls remain outside the supported
placement.

## [ECMA-PART1-17-5-2-36] w:sdtContent inline-level structured document tag content

```yaml
edition: 5
part: 1
section: "17.5.2.36"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_SdtContentRun
verifiedBy: packages/docx-compare/src/tagged/opaquePassthrough.ts; packages/docx-compare/src/tagged/taggedTreeConstruction.test.ts
```

The pilot retains the inline control's run-level `w:sdtContent` subtree and its
controlled text when that subtree is unchanged between comparison inputs.

## [ECMA-PART1-17-5-2-38] w:sdtPr structured document tag properties

```yaml
edition: 5
part: 1
section: "17.5.2.38"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_SdtPr
verifiedBy: packages/docx-compare/src/tagged/opaquePassthrough.ts; packages/docx-compare/src/tagged/taggedTreeConstruction.test.ts; packages/docx-compare/src/tagged/taggedTreeConstruction.ts; packages/docx-compare/src/tagged/unrepresentedChanges.ts; packages/docx-compare/src/tagged/pipeline-content-control-properties.test.ts
```

The pilot retains known and ignorable-extension children under `w:sdtPr` in
their source order. Retention of unknown extension payload is a metamorphic
SafeDocX invariant, not an ECMA-376 requirement.

## [ECMA-PART1-17-5-2-44] w:text plain text structured document tag

```yaml
edition: 5
part: 1
section: "17.5.2.44"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_SdtText
verifiedBy: packages/docx-core/src/primitives/text_only_control.ts; packages/docx-core/src/primitives/text_only_control.test.ts
```

`w:sdtPr/w:text` makes a structured document tag a plain text box. Its contents
may hold only a single run, except for soft line breaks. safe-docx therefore
puts a comment or footnote reference beside such a tag, or refuses it. Word
rejects a reference in date, combo box, drop-down list and data-bound tags as
well, so safe-docx treats those the same way.

## [ECMA-PART1-17-6-17] w:sectPr document-final section properties

```yaml
edition: 5
part: 1
section: "17.6.17"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:sectPr
verifiedBy: packages/docx-compare/src/tagged/unrepresentedChanges.ts; packages/docx-core/src/generation/structural-checks.ts; packages/docx-core/src/generation/emit/document-part.ts
```

The final section of a document binds its properties through a `w:sectPr`
that is a direct child of `w:body`, positioned after all block-level
content. From-scratch generation always emits exactly one body-level
`w:sectPr` as the body's last child, and the generation structural
validator (`packages/docx-core/src/generation/structural-checks.ts`)
rejects packages where it is missing, duplicated, or not last —
complementing `auditSectPr`, which tolerates the zero-sectPr case for
parsed third-party documents.

## [ECMA-PART1-17-6-13] w:pgSz page size emission

```yaml
edition: 5
part: 1
section: "17.6.13"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:pgSz
verifiedBy: packages/docx-core/src/primitives/sections.ts; packages/docx-core/src/generation/emit/section.ts
  - packages/docx-core/src/generation/emit/section.ts
  - packages/docx-core/src/generation/generation-skeleton.test.ts
  - packages/docx-core/src/primitives/sections.ts
  - packages/docx-core/src/primitives/sections_page_setup.test.ts
  - packages/docx-core/src/integration/canonical-emission-regression.test.ts
  - packages/docx-mcp/src/tools/format_section_page_setup.test.ts
  - packages/docx-mcp/src/integration/canonical-emission-mcp.test.ts
  - packages/docx-compare/src/tagged/taggedTreeSerializer.ts
  - packages/docx-compare/src/tagged/sectPrChangeSnapshot.test.ts
  - packages/docx-compare/src/tagged/formattingFidelity.ts
  - packages/docx-compare/src/tagged/formattingFidelity.test.ts
```

`w:pgSz` carries the page width/height in twentieths of a point and an
optional orientation. The generation section emitter
(`packages/docx-core/src/generation/emit/section.ts`) emits explicit
`w:w`/`w:h` for every section (defaulting to US Letter) and sets
`w:orient="landscape"` with swapped dimensions when the spec requests
landscape, so readers never fall back to printer-driver defaults.
The section editing primitive updates explicit width, height, and orientation
attributes atomically, preserves untargeted attributes such as paper code, and
requires both dimensions before creating a missing `w:pgSz`.

Comparison snapshots explicitly record an old implicit portrait orientation when
the live page size changes to landscape, so Word Reject restores both the
original dimensions and orientation.

## [ECMA-PART1-17-6-11] w:pgMar page margin emission

```yaml
edition: 5
part: 1
section: "17.6.11"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:pgMar
verifiedBy: packages/docx-core/src/primitives/sections.ts; packages/docx-core/src/generation/emit/section.ts
  - packages/docx-core/src/generation/emit/section.ts
  - packages/docx-core/src/generation/generation-skeleton.test.ts
  - packages/docx-core/src/primitives/sections.ts
  - packages/docx-core/src/primitives/sections_page_setup.test.ts
  - packages/docx-core/src/integration/canonical-emission-regression.test.ts
  - packages/docx-mcp/src/tools/format_section_page_setup.test.ts
  - packages/docx-mcp/src/integration/canonical-emission-mcp.test.ts
```

`w:pgMar` declares the page margins plus header/footer offsets and
gutter for a section, all in twips. The generation section emitter
always emits the full attribute set (top, right, bottom, left, header,
footer, gutter) because readers diverge in their defaults when
attributes are omitted; spec values fill in unspecified members from
the standard one-inch/half-inch defaults.
The section editing primitive permits partial updates of an existing complete
margin record, supports the signed top/bottom domains, and requires all seven
attributes before creating a missing `w:pgMar`.

## [ECMA-PART1-17-3-1-24] w:pBdr paragraph border collection

```yaml
edition: 5
part: 1
section: "17.3.1.24"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:pBdr
verifiedBy: packages/docx-core/src/generation/emit/borders.ts; packages/docx-core/src/generation/generation-paragraph-borders.test.ts
```

Declared paragraph borders emit as a `w:pBdr` collection in the
`CT_PBdr` sequence (`top`, `left`, `bottom`, `right`, `between`, `bar`)
with explicit size/space/color per edge, sitting in the schema-defined
`w:pPr` child position (see [ECMA-PART1-17-3-1-26]). The generation
serializer shares one border builder with the table-border collections
so every edge carries the same explicit-attribute discipline.

## [ECMA-PART1-17-3-1-26] w:pPr child-element ordering

```yaml
edition: 5
part: 1
section: "17.3.1.26"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:pPr
verifiedBy: packages/docx-core/src/generation/ordering.ts; packages/docx-core/src/generation/emit/properties.ts; packages/docx-core/src/generation/ordering-schema.test.ts; packages/docx-core/src/generation/generation-styles-formatting.test.ts
```

`w:pPr` (CT_PPr) declares its children as an ordered sequence; readers
that validate against the schema reject out-of-order properties. The
generation property-ordering discipline
(`packages/docx-core/src/generation/ordering.ts`) encodes the emitted
subset of that sequence as `PPR_ORDER` and routes every paragraph
property through `appendInOrder`, which throws on any property name
missing from the table so new properties force a conscious ordering
decision.

## [ECMA-PART1-17-3-1-12] w:ind paragraph indentation

```yaml
edition: 5
part: 1
section: "17.3.1.12"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:ind
verifiedBy: packages/docx-core/src/generation/emit/properties.ts; packages/docx-markdoc/src/create/readback.ts; packages/docx-markdoc/src/create/paragraph-layout.test.ts; packages/docx-markdoc/src/create/paragraph-first-line-indent.test.ts; packages/docx-markdoc/src/create/paragraph-tab-stops.test.ts; packages/docx-markdoc/src/create/profile.ts; packages/docx-markdoc/src/create/run-in-headings.test.ts
```

`w:ind` sets a paragraph's indentation. A `docx-markdoc create`
`{% paragraph-layout %}` paragraph carries `w:left`, `w:firstLine` and
`w:hanging` in twips (`w:hanging` never larger than `w:left`, so the first
line stays inside the text area). `w:firstLine` and `w:hanging` are mutually
exclusive (if both are present, `w:firstLine` is ignored), so `create`
rejects a tag that asks for both, and `pull` writes no tag for an added or
retyped paragraph that sets both (it reports the formatting instead). The
read-back reads every attribute of a body paragraph's direct `w:ind`, and the
build compares it with the source. A named paragraph style of the style
profile carries its `w:left`, `w:firstLine` or `w:hanging` in its own
`w:pPr`, under the same rules, and a tag's direct indents over the style's
are held to them as a whole. An exhibit index built from a tag carries
`w:left` and `w:hanging` of one size with a tab stop at the same position
(see §17.3.1.38). A `##` or `###` heading level the profile's
`headingFormats` indents carries `w:left` and `w:firstLine` in its heading
style and the same two in its legal heading numbering level's `w:pPr`, so
the label starts at the indent whichever of the two a reader applies.
`w:start`/`w:end` and the character-unit
attributes are not written by `create`.

## [ECMA-PART1-17-3-1-13] w:jc paragraph alignment

```yaml
edition: 5
part: 1
section: "17.3.1.13"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:jc
verifiedBy: packages/docx-core/src/primitives/layout.ts; packages/docx-mcp/src/tools/format_layout_paragraph_properties.test.ts
```

`w:jc` sets a paragraph's alignment. The `format_layout` tool writes the
transitional `ST_Jc` values `left`, `center`, `right` and `both` (the values
Word writes) at the `w:jc` position in the `CT_PPrBase` sequence and records
the prior properties in a `w:pPrChange`. The bidi-relative `start`/`end` and
the distribution values, which the transitional schema also permits, are out
of scope.

## [ECMA-PART1-17-3-1-14] w:keepLines keep paragraph lines together

```yaml
edition: 5
part: 1
section: "17.3.1.14"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:keepLines
verifiedBy: packages/docx-core/src/primitives/layout.ts; packages/docx-mcp/src/tools/format_layout_paragraph_properties.test.ts
```

`w:keepLines` is a `CT_OnOff` property that keeps all lines of a paragraph on
one page. `format_layout` sets it as a bare element (on) or removes a direct
element that is on, so the style hierarchy decides the value again; a direct
element that is already explicitly off is left alone.

## [ECMA-PART1-17-3-1-15] w:keepNext keep paragraph with next

```yaml
edition: 5
part: 1
section: "17.3.1.15"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:keepNext
verifiedBy: packages/docx-core/src/primitives/layout.ts; packages/docx-mcp/src/tools/format_layout_paragraph_properties.test.ts
```

`w:keepNext` is a `CT_OnOff` property that keeps a paragraph on the same page
as the next paragraph. `format_layout` sets or removes the direct element with
the same on/off rules as `w:keepLines`.

## [ECMA-PART1-17-3-1-37] w:tab custom tab stop

```yaml
edition: 5
part: 1
section: "17.3.1.37"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_TabStop
verifiedBy: packages/docx-core/src/generation/emit/properties.ts; packages/docx-core/src/generation/validate-spec.ts; packages/docx-markdoc/src/create/theme.ts; packages/docx-markdoc/src/create/profile.ts; packages/docx-markdoc/src/create/readback.ts; packages/docx-markdoc/src/create/paragraph-tab-stops.test.ts
```

A `w:tab` inside `w:pPr/w:tabs` defines one custom tab stop: its alignment
(`w:val`), its position (`w:pos`, in twips measured from the page margin) and
an optional leader (`w:leader`). docx-core generation writes the `left`,
`center`, `right` and `decimal` alignments of ST_TabJc and the `dot`, `hyphen`
and `underscore` leaders of ST_TabTlc (`none` is left unwritten).
`docx-markdoc create` writes each stop of a `{% paragraph-layout tabs="…" %}`,
or of a named profile style's `tabs`, as one such `w:tab`, its position given
in inches and written in twips. The read-back reads every direct tab stop of a
body paragraph, and every stop of a named style, as
`tab.<w:val>=<w:pos>[/<w:leader>]`, and the build compares it with the
source and the profile. `bar`, `clear` and `num` stops and the `heavy` and
`middleDot` leaders are not written by `create`.

## [ECMA-PART1-17-3-1-38] w:tabs set of custom tab stops

```yaml
edition: 5
part: 1
section: "17.3.1.38"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tabs
verifiedBy: packages/docx-core/src/generation/emit/properties.ts; packages/docx-core/src/generation/validate-spec.ts; packages/docx-markdoc/src/create/theme.ts; packages/docx-markdoc/src/create/profile.ts; packages/docx-markdoc/src/create/readback.ts; packages/docx-markdoc/src/create/paragraph-tab-stops.test.ts
```

`w:tabs` holds the custom tab stops a paragraph's tab characters use; stops
from the style hierarchy add to it, and a hanging indent (`w:ind w:hanging`)
implicitly creates a stop at its position. `docx-markdoc create` writes a
paragraph's `tabs` as its own `w:tabs`, in the order written. A paragraph in
a named profile style with its own `tabs` writes only its own stops
directly, adding them to the style's, as this merge rule says. The README's
exhibit-index recipe puts `w:ind` `w:left` and `w:hanging` and one explicit
left stop at the same position, so the title starts at the stop and a
wrapped title continues under it; the explicit stop repeats the implicit
one for readers that do not apply the hanging-indent rule. `pull` writes a
body paragraph added in Word with direct stops in the tag's vocabulary as a
`{% paragraph-layout tabs="…" %}`.

## [ECMA-PART1-17-3-1-23] w:pageBreakBefore start paragraph on next page

```yaml
edition: 5
part: 1
section: "17.3.1.23"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:pageBreakBefore
verifiedBy: packages/docx-core/src/primitives/layout.ts; packages/docx-mcp/src/tools/format_layout_paragraph_properties.test.ts
```

`w:pageBreakBefore` is a `CT_OnOff` property that starts the paragraph on a
new page. `format_layout` sets or removes the direct element, which lets a
caller drop a property made redundant by a preceding `nextPage` section break.

## [ECMA-PART1-17-3-1-20] w:outlineLvl paragraph outline level

```yaml
edition: 5
part: 1
section: "17.3.1.20"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:outlineLvl
verifiedBy: packages/docx-core/src/primitives/styles.ts; packages/docx-core/test-primitives/heading_provenance.traceability.test.ts
```

`w:outlineLvl` records a paragraph's outline level. Values 0 through 8
correspond to heading levels 1 through 9, while value 9 marks body text.
Document-view formatting resolves the direct paragraph property before the
paragraph style chain and ignores malformed or out-of-range values.

## [ECMA-PART1-17-3-2-28] w:rPr direct-property uniqueness

```yaml
edition: 5
part: 1
section: "17.3.2.28"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:rPr
verifiedBy: packages/docx-core/src/generation/ordering.ts; packages/docx-core/src/generation/emit/properties.ts; packages/docx-core/src/primitives/text.ts; packages/docx-core/src/generation/ordering-schema.test.ts; packages/docx-core/src/generation/generation-styles-formatting.test.ts; packages/docx-core/test-primitives/text.test.ts; packages/docx-markdoc/src/retained-format.test.ts
```

`w:rPr` (CT_RPr) uses a repeatable property choice, not an ordered child
sequence. Part 1 §17.3.2.28 requires each direct formatting property to occur
at most once. The shared run-property builder keys supported children by local
name, preventing duplicate direct properties. Its stable output order is an
implementation choice, not a conformance claim. Tests assert uniqueness,
exact values, namespace-aware live attributes, and load/save preservation.

## [ECMA-PART1-17-7-3] Toggle-property evaluation

```yaml
edition: 5
part: 1
section: "17.7.3"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_RPr
verifiedBy: packages/docx-core/src/primitives/styles.ts; packages/docx-core/src/primitives/styles-toggle.test.ts; packages/docx-core/src/primitives/styles-doc-defaults.test.ts; scripts/check_docx_formatting_loss.test.mjs
```

Run toggle properties accumulate differently from ordinary properties. An on
declaration in a style hierarchy inverts the previously effective value, an
off declaration leaves that value unchanged, and direct run formatting sets
the absolute result. The effective-formatting resolver evaluates the supported
toggle set independently, starting from the `w:docDefaults` value (or off),
and retains nearest-declaration resolution for ordinary properties.

## [ECMA-PART1-17-7-2] Style hierarchy for runs in tables

```yaml
edition: 5
part: 1
section: "17.7.2"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_Style
verifiedBy: packages/docx-core/src/primitives/styles.ts; packages/docx-core/src/primitives/styles-table.test.ts; packages/docx-core/src/primitives/styles-unresolved.test.ts; packages/docx-core/src/primitives/styles-doc-defaults.test.ts
```

Run properties layer in the order document defaults, table style, paragraph
style, character style, direct formatting. The effective-formatting resolver
reads the table style for a run inside a table — the innermost table's
`w:tblStyle`, or the default table style when it names none — with its
`basedOn` chain, between the document defaults and the paragraph style. Each
property resolves independently. For toggle properties a table-style
declaration resets the value instead of toggling it, as Word does
(Microsoft's [MS-OI29500] note on §17.7.6).

## [ECMA-PART1-17-7-6] Table style conditional formatting

```yaml
edition: 5
part: 1
section: "17.7.6"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_TblStylePr
verifiedBy: packages/docx-core/src/primitives/styles.ts; packages/docx-core/src/primitives/styles-table.test.ts
```

A table style's `w:tblStylePr` blocks format the first and last row and
column, odd and even row and column bands, and the four corner cells. The
resolver applies the run properties of each block whose switch the row's
`w:tblPrEx/w:tblLook` or the table's `w:tblLook` turns on (Word's 0x04A0 when
neither is present) and whose position matches the cell. Columns are grid
columns (`w:gridBefore`, `w:gridSpan`, `w:tblGrid`); banding is counted after
the header row and column in groups of `w:tblStyleRowBandSize` /
`w:tblStyleColBandSize`. Corner cells need both edges switched on. A
`wholeTable` conditional is ignored, as Word ignores it (MS-OI29500 note on
§17.18.89); the style's own `w:rPr` is the whole-table formatting. It
applies the types in the order Office uses (Microsoft's [MS-OI29500] note on
§17.7.6.6): row bands, column bands, first/last column, first/last row, then
the corners, each overriding the ones before it.

## [ECMA-PART1-17-3-2-26] Run fonts and theme-font references

```yaml
edition: 5
part: 1
section: "17.3.2.26"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_Fonts
verifiedBy: packages/docx-core/src/primitives/styles.ts; packages/docx-core/src/primitives/styles-theme.test.ts; scripts/check_docx_formatting_loss.test.mjs
```

`w:rFonts` may select concrete typefaces directly or through the document
theme's major/minor font scheme. Effective formatting dereferences the supported
ASCII, high-ANSI, East Asian, and complex-script theme attributes and retains
direct attributes as the fallback when the theme part or referenced face is
unavailable.

## [ECMA-PART1-17-3-2-6] Run color and theme transforms

```yaml
edition: 5
part: 1
section: "17.3.2.6"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_Color
verifiedBy: packages/docx-core/src/primitives/styles.ts; packages/docx-core/src/primitives/styles-theme.test.ts; scripts/check_docx_formatting_loss.test.mjs
```

`w:color/@themeColor` selects a color from the document theme. Optional
`themeTint` and `themeShade` byte transforms produce the concrete display color.
Effective formatting resolves the theme value and falls back to `w:val` when
the theme cannot supply it.

## [ECMA-PART1-17-7-4-18] w:styles style-definitions part emission

```yaml
edition: 5
part: 1
section: "17.7.4.18"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:styles
verifiedBy: packages/docx-core/src/generation/emit/styles-part.ts
```

`w:styles` is the root of the style-definitions part. From-scratch
generation always emits `word/styles.xml` — document defaults, a default
`Normal` paragraph style, and every declared named style — wired through a
content-type override and a styles relationship from the main document
part. The emitter lives at
`packages/docx-core/src/generation/emit/styles-part.ts`.

## [ECMA-PART1-17-7-4-17] w:style style-definition emission

```yaml
edition: 5
part: 1
section: "17.7.4.17"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:style
verifiedBy: packages/docx-core/src/generation/schema-enum-domains.ts; packages/docx-core/src/generation/emit/styles-part.ts; packages/docx-core/src/generation/validate-spec.ts; packages/docx-markdoc/src/create/named-paragraph-styles.test.ts; packages/docx-markdoc/src/create/cross-reference-style.test.ts
```

Each declared `StyleSpec` becomes a `w:style` carrying `w:type`,
`w:styleId`, `w:name`, optional `w:basedOn`/`w:next` links, and `w:pPr` /
`w:rPr` built by the same shared property builders the body emitters use —
so a style definition and direct formatting can never serialize a property
differently. Dangling `basedOn`/`next`/paragraph references are rejected
at spec validation, before any XML is built. `docx-markdoc create` declares
each named paragraph style of its style profile this way, based on Body Text
or Normal and naming no next style, and reads every style it does not
declare for itself back from styles.xml against the profile. Its
`crossReference` key declares a character style with no `w:basedOn` and, in
its `w:rPr`, a single underline or nothing; the read-back compares its run
properties property by property.

## [ECMA-PART1-17-7-5-1] w:docDefaults document-default properties

```yaml
edition: 5
part: 1
section: "17.7.5.1"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:docDefaults
verifiedBy: packages/docx-core/src/generation/emit/styles-part.ts; packages/docx-core/src/primitives/styles.ts; packages/docx-core/src/primitives/styles-doc-defaults.test.ts; packages/docx-core/src/primitives/styles-unresolved.test.ts
```

`w:docDefaults` carries the document-wide default run and paragraph
properties that styles and direct formatting layer over. Generation emits
explicit defaults (font bound across ascii/hAnsi/eastAsia/cs channels plus an
explicit size) rather than relying on reader fallbacks, which diverge
between Word, LibreOffice, and Google Docs import. Effective run formatting
reads `w:rPrDefault/w:rPr` as its lowest-precedence layer; for toggle
properties that layer seeds the starting value before style parity and
absolute direct formatting apply (Microsoft's [MS-OI29500] note on §17.7.3
describes document defaults as the base for toggle evaluation, and
[MS-OE376] §2.7.7 documents no deviation that makes them another style
level).

## [ECMA-PART1-17-6-18] w:sectPr paragraph-level section break emission

```yaml
edition: 5
part: 1
section: "17.6.18"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:sectPr
verifiedBy: packages/docx-core/src/generation/emit/document-part.ts; packages/docx-core/src/generation/generation-sections-fields.test.ts; packages/docx-core/src/generation/generation-section-break-placement.test.ts; packages/docx-core/src/primitives/sections.ts; packages/docx-core/src/primitives/sections_insert_break.test.ts; packages/docx-mcp/src/tools/insert_section_break.test.ts; packages/docx-markdoc/src/create/section-break-layout.test.ts
```

A non-final section's properties bind through a `w:sectPr` inside `w:pPr`.
Generation defaults to a dedicated break paragraph, which also handles the
trailing-table case (a table cannot carry section properties); callers may
instead bind the properties to their last content paragraph. Generated
dedicated breaks have zero before/after spacing, an exact one-twip line and
a one-point paragraph mark. Markdoc creation selects a dedicated break for
an effectively justified final paragraph so its text does not share the
section mark, and treats that break as generated content for verification
and pull mapping. `auditSectPr` verifies paragraph-level placement on the
way back out. The editing
primitive inserts the same dedicated shape after a stable direct-body paragraph,
preserves the containing `w:sectPr`, and verifies that exactly one ordered live
section is added.

## [ECMA-PART1-17-6-22] w:type section start kind

```yaml
edition: 5
part: 1
section: "17.6.22"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_SectType
verifiedBy: packages/docx-core/src/primitives/sections.ts; packages/docx-core/src/primitives/sections_insert_break.test.ts; packages/docx-mcp/src/tools/insert_section_break.test.ts
```

The inserted paragraph-level section properties carry exactly one `w:type`
whose `w:val` is one of the schema's `nextPage`, `nextColumn`, `continuous`,
`evenPage`, or `oddPage` section marks. Invalid values fail before document
mutation. This claim covers emitted section-start markup, not pagination or
reader layout behavior.

## [ECMA-PART1-17-6-12] w:pgNumType page-numbering settings emission

```yaml
edition: 5
part: 1
section: "17.6.12"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:pgNumType
verifiedBy: packages/docx-core/src/generation/generation-sections-fields.test.ts; packages/docx-core/src/primitives/sections.ts; packages/docx-core/src/primitives/sections.test.ts; packages/docx-core/src/integration/canonical-emission-regression.test.ts; packages/docx-mcp/src/tools/format_section.test.ts; packages/docx-mcp/src/integration/canonical-emission-mcp.test.ts
```

`w:pgNumType` declares a section's page-number format and restart value.
Generation emits `w:start`/`w:fmt` only when the spec requests them. The
section-formatting primitive updates only `w:start` and preserves any existing
format or chapter-number attributes. Sections without explicit numbering
inherit continuous decimal numbering.

## [ECMA-PART1-17-10-5] w:headerReference binding

```yaml
edition: 5
part: 1
section: "17.10.5"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:headerReference
verifiedBy: packages/docx-core/src/primitives/sectPrAudit.ts; packages/docx-core/src/generation/generation-sections-fields.test.ts; packages/docx-compare/src/tagged/ancillaryFieldSafety.ts; packages/docx-compare/src/tagged/ancillaryFieldSafety.test.ts; packages/docx-core/src/integration/nvca-coi-regression.test.ts
```

Each declared header slot (first/default/even) becomes its own part bound
through a typed `w:headerReference` whose `r:id` (written namespace-aware
via `setAttributeNS`) resolves in the document's relationships. References
lead the `w:sectPr` child sequence; the structural validator rejects
dangling or missing ids.

The package audit follows each reference through `document.xml.rels`, checks
the header relationship type, resolves its target part, and requires a
`w:hdr` root. Duplicate roles within one section, duplicate relationship ids,
targets that escape the package root, and fragment-bearing targets are
rejected. Relative and package-absolute targets are normalized before lookup;
URI-fragment semantics are outside this audit's supported OPC target model.
Relationship reuse across sections is accepted. Pagination,
role inheritance when a reference is absent, and reader rendering are not
evaluated. Comparison uses this same audit to select only valid direct
section bindings; target normalization and package containment are additional
SafeDocX safety policies rather than claims made by this clause.

## [ECMA-PART1-17-10-2] w:footerReference binding

```yaml
edition: 5
part: 1
section: "17.10.2"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:footerReference
verifiedBy: packages/docx-core/src/primitives/sectPrAudit.ts; packages/docx-core/src/generation/generation-sections-fields.test.ts; packages/docx-compare/src/tagged/ancillaryFieldSafety.ts; packages/docx-compare/src/tagged/ancillaryFieldSafety.test.ts; packages/docx-core/src/integration/nvca-coi-regression.test.ts
```

Footer references follow the same typed-binding discipline as header
references, emitted in a fixed first/default/even order for deterministic
output.

The package audit applies the corresponding footer relationship and `w:ftr`
target checks. It verifies explicit bindings only; it does not predict page
assignment or consumer fallback behavior for omitted roles.

## [ECMA-PART1-17-10-6] w:titlePg first-page header/footer switch

```yaml
edition: 5
part: 1
section: "17.10.6"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:titlePg
verifiedBy: packages/docx-core/src/generation/emit/section.ts
```

`w:titlePg` activates a section's first-page header/footer. Generation
implies it whenever a `first` header or footer is declared (and honors an
explicit `titlePg: true`), so a declared cover-page header can never be
silently ignored by readers.

## [ECMA-PART1-17-10-4] w:hdr header part emission

```yaml
edition: 5
part: 1
section: "17.10.4"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:hdr
verifiedBy: packages/docx-compare/src/tagged/ancillaryFieldSafety.ts; packages/docx-compare/src/tagged/ancillaryFieldSafety.test.ts; packages/docx-core/src/integration/nvca-coi-regression.test.ts
```

Header parts are emitted as standalone `w:hdr` documents
(word/headerN.xml) with content-type overrides, sharing the body's
paragraph/run emitters so header content compiles through the same
formatting and field machinery as body content.

## [ECMA-PART1-17-10-3] w:ftr footer part emission

```yaml
edition: 5
part: 1
section: "17.10.3"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:ftr
verifiedBy: packages/docx-compare/src/tagged/ancillaryFieldSafety.ts; packages/docx-compare/src/tagged/ancillaryFieldSafety.test.ts; packages/docx-core/src/integration/nvca-coi-regression.test.ts
```

Footer parts mirror header parts as `w:ftr` documents (word/footerN.xml);
"Page X of Y" footers carry complete five-part PAGE/NUMPAGES fields with
cached results.

## [ECMA-PART1-11-3-2] Comments part located through the main document

```yaml
edition: 5
part: 1
section: "11.3.2"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:comments
verifiedBy: packages/docx-compare/src/tagged/conventionalPartPaths.ts; packages/docx-compare/src/tagged/pipeline-notes-at-other-paths.test.ts
```

Part 1 §11.3.2 makes the document's Comments part the target of an implicit
relationship from the Main Document part. Comparison finds the part through that
relationship and brings it to `word/comments.xml` in both inputs first, so
it is compared whatever its name.

## [ECMA-PART1-11-3-3] Document Settings part

```yaml
edition: 5
part: 1
section: "11.3.3"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:settings
verifiedBy: packages/docx-core/src/generation/emit/settings-part.ts; packages/docx-core/src/generation/generation-baseline-settings.test.ts; packages/docx-core/src/integration/cross-implementation-suite.test.ts
```

Generated packages carry one Document Settings part, registered through the
main document relationship and package content types. The part contains the
baseline compatibility structure plus conditional even/odd-header and color
scheme settings. This entry covers part presence and package wiring, not the
Microsoft-specific meaning of compatibility mode value 15.

## [ECMA-PART1-11-3-4] Endnotes part located through the main document

```yaml
edition: 5
part: 1
section: "11.3.4"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:endnotes
verifiedBy: packages/docx-compare/src/tagged/conventionalPartPaths.ts; packages/docx-compare/src/tagged/pipeline-notes-at-other-paths.test.ts
```

Part 1 §11.3.4 makes the document's Endnotes part the target of an implicit
relationship from the Main Document part. Comparison finds the part through that
relationship and brings it to `word/endnotes.xml` in both inputs first, so
it is compared whatever its name.

## [ECMA-PART1-11-3-7] Footnotes part located through the main document

```yaml
edition: 5
part: 1
section: "11.3.7"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:footnotes
verifiedBy: packages/docx-compare/src/tagged/conventionalPartPaths.ts; packages/docx-compare/src/tagged/pipeline-notes-at-other-paths.test.ts
```

Part 1 §11.3.7 makes the document's Footnotes part the target of an implicit
relationship from the Main Document part. Comparison finds the part through that
relationship and brings it to `word/footnotes.xml` in both inputs first, so
it is compared whatever its name.

## [ECMA-PART1-11-3-10] Main Document part located through the package relationship

```yaml
edition: 5
part: 1
section: "11.3.10"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:document
verifiedBy: packages/docx-core/src/primitives/part-paths.ts; packages/docx-core/src/primitives/part-paths.test.ts
```

Part 1 §11.3.10 requires a package to contain a Main Document part that is
the target of a relationship in the package-relationship item; the part name
in the example (`word/document.xml`) is illustrative, not required. safe-docx
locates the main document through the officeDocument relationship of
`_rels/.rels` (Transitional or Strict relationship type) and reads, edits and
saves it at that name, falling back to `word/document.xml` only when no
relationship names an existing part.

## [ECMA-PART1-11-3-11] Numbering Definitions part located through the main document

```yaml
edition: 5
part: 1
section: "11.3.11"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:numbering
verifiedBy: packages/docx-core/src/primitives/part-paths.ts; packages/docx-core/src/primitives/part-paths.test.ts; packages/docx-compare/src/tagged/relocatedDefinitionParts.test.ts
```

Part 1 §11.3.11 makes the document's Numbering Definitions part the target of
an implicit relationship from the Main Document part. safe-docx reads list
definitions from, and writes resolved level property-change records back to,
the part that relationship targets, so comparison and accept/reject act on
the same part whatever its name.

## [ECMA-PART1-11-3-12] Style Definitions part located through the main document

```yaml
edition: 5
part: 1
section: "11.3.12"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:styles
verifiedBy: packages/docx-core/src/primitives/part-paths.ts; packages/docx-core/src/primitives/part-paths.test.ts; packages/docx-compare/src/tagged/relocatedDefinitionParts.test.ts
```

Part 1 §11.3.12 makes the document's Style Definitions part the target of an
implicit relationship from the Main Document part. safe-docx reads styles
from, and writes resolved style property-change records back to, the part
that relationship targets, so comparison and accept/reject act on the same
part whatever its name.

## [ECMA-PART1-17-15-3-4] w:compatSetting custom compatibility setting

```yaml
edition: 5
part: 1
section: "17.15.3.4"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:compatSetting
verifiedBy: packages/docx-core/src/generation/emit/settings-part.ts; packages/docx-core/src/generation/generation-baseline-settings.test.ts; packages/docx-core/src/integration/cross-implementation-suite.test.ts
```

Generation emits one custom compatibility setting under `w:compat`, carrying
the required name, URI, and value attributes in the settings sequence. ECMA-376
defines this extensibility structure; MS-DOCX §2.3.5, not ECMA-376, defines
the Microsoft `compatibilityMode` values and assigns the semantics of value 15.

## [ECMA-PART1-17-15-3-5] w:doNotExpandShiftReturn compatibility setting

```yaml
edition: 5
part: 1
section: "17.15.3.5"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:doNotExpandShiftReturn
verifiedBy: packages/docx-core/src/generation/emit/settings-part.ts; packages/docx-core/src/generation/generation-compatibility-settings.test.ts; packages/docx-markdoc/src/create/paragraph-layout.test.ts
```

When `w:doNotExpandShiftReturn` is on, a line of a fully justified paragraph
(`w:jc` `both`) that ends in a soft line break is not justified. Generation
writes the empty element inside `w:compat`, before the `compatibilityMode`
custom setting as the `CT_Compat` sequence requires, only when
`DocumentSpec.compatibility.doNotExpandShiftReturn` is true; `docx-markdoc
create` sets it on every document it builds. This entry covers emission and
order, not how a renderer lays out the line.

## [ECMA-PART1-17-10-1] w:evenAndOddHeaders setting

```yaml
edition: 5
part: 1
section: "17.10.1"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:evenAndOddHeaders
verifiedBy: packages/docx-core/src/generation/emit/settings-part.ts
```

Even-page headers/footers are only honored when `w:evenAndOddHeaders` is
set in word/settings.xml. Generation always emits the baseline settings part
and conditionally adds this switch exactly when some section declares an
`even` slot, so the declared content and document-level switch cannot drift.

## [ECMA-PART1-17-16-18] w:fldChar five-part complex-field emission

```yaml
edition: 5
part: 1
section: "17.16.18"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:fldChar
verifiedBy: packages/docx-core/src/generation/emit/run.ts; packages/docx-core/src/generation/structural-checks.ts; packages/docx-core/src/shared/field-structure.ts; packages/docx-core/src/primitives/field_evaluation.ts; packages/docx-core/test-primitives/field_evaluation.test.ts; packages/docx-compare/src/tagged/taggedTreeSerializer.ts; packages/docx-compare/src/tagged/pipeline.field-validation.test.ts; packages/docx-compare/src/tagged/opaquePassthrough.ts; packages/docx-compare/src/tagged/ancillaryFieldSafety.ts; packages/docx-compare/src/tagged/ancillaryFieldSafety.test.ts; packages/docx-compare/src/tagged/taggedTreeSerializer.test.ts; packages/docx-core/src/generation/generation-sections-fields.test.ts; packages/docx-core/src/generation/generation-cross-references.test.ts; packages/docx-core/src/integration/nvca-coi-regression.test.ts; packages/docx-core/src/primitives/body_fields.ts; packages/docx-core/src/primitives/body_fields.test.ts
```

This claim is bounded to the runtime and test evidence listed above.
In particular, §17.16.18 does not prohibit `w:fldChar` below `<w:del>`: the
Transitional schema permits that ancestry, and Word 16.112 and Aspose.Words
25.10 were measured on 2026-08-14 emitting deleted complex fields that way.
The former issue-#217 placement rule was therefore retracted.

## [ECMA-PART1-17-16-5-44] PAGE field instruction emission

```yaml
edition: 5
part: 1
section: "17.16.5.44"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:instrText
verifiedBy: packages/docx-core/src/generation/emit/run.ts; packages/docx-core/src/generation/generation-sections-fields.test.ts; packages/docx-core/src/primitives/field_evaluation.ts; packages/docx-core/test-primitives/field_evaluation.test.ts; packages/docx-compare/src/tagged/opaquePassthrough.ts; packages/docx-compare/src/tagged/ancillaryFieldSafety.ts; packages/docx-compare/src/tagged/ancillaryFieldSafety.test.ts; packages/docx-compare/src/tagged/taggedTreeSerializer.test.ts; packages/docx-core/src/integration/nvca-coi-regression.test.ts
```

The PAGE instruction is emitted with canonical surrounding spaces
(` PAGE `) inside a preserved-space `w:instrText`, matching the shape of
the committed field fixtures used by the comparison pipeline.

## [ECMA-PART1-17-16-5-42] NUMPAGES field instruction emission

```yaml
edition: 5
part: 1
section: "17.16.5.42"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:instrText
verifiedBy: packages/docx-core/src/generation/emit/run.ts; packages/docx-core/src/generation/generation-sections-fields.test.ts; packages/docx-core/src/primitives/field_evaluation.ts; packages/docx-core/test-primitives/field_evaluation.test.ts; packages/docx-compare/src/tagged/opaquePassthrough.ts; packages/docx-compare/src/tagged/ancillaryFieldSafety.ts; packages/docx-compare/src/tagged/ancillaryFieldSafety.test.ts; packages/docx-compare/src/tagged/taggedTreeSerializer.test.ts
```

The NUMPAGES instruction follows the same emission discipline as PAGE
(` NUMPAGES `, preserved spacing, cached result required), giving
"Page X of Y" footers structurally correct field pairs.

## [ECMA-PART1-17-16-5-45] PAGEREF field instruction classification and preservation

```yaml
edition: 5
part: 1
section: "17.16.5.45"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:instrText
verifiedBy: packages/docx-core/src/shared/field-semantics.ts; packages/docx-core/src/shared/field-semantics.test.ts; packages/docx-core/src/primitives/field_evaluation.ts; packages/docx-core/test-primitives/field_evaluation.test.ts; packages/docx-compare/src/fieldComparisonSemantics.ts; packages/docx-compare/src/fieldComparisonSemantics.test.ts; packages/docx-compare/src/tagged/opaquePassthrough.ts; packages/docx-compare/src/tagged/ancillaryFieldSafety.ts; packages/docx-compare/src/tagged/ancillaryFieldSafety.test.ts; packages/docx-compare/src/tagged/taggedTreeSerializer.test.ts; packages/docx-core/src/generation/emit/run.ts; packages/docx-core/src/generation/validate-spec.ts; packages/docx-core/src/generation/generation-toc-page-numbers.test.ts; packages/docx-markdoc/src/create/toc-page-numbers.ts; packages/docx-markdoc/src/create/toc-page-numbers.test.ts
```

Tagged main-document publication classifies a self-contained PAGEREF instruction
with one bookmark argument and a bounded switch vocabulary. When the complete
field range is unchanged, comparison preserves its ordered XML topology as a
SafeDocX metamorphic invariant. Safe Docx does not paginate PAGEREF. The
opt-in refresh primitive can mark its begin marker dirty for a layout-capable
host, and TOC comparison uses the same instruction classifier to distinguish
its volatile cached result. The unchanged-publication invariant does not claim
pagination, cached-result correctness, or complete field-engine equivalence.

PAGEREF "inserts the number of the page containing the specified bookmark", and
`\h` "inserts a hyperlink to the bookmarked paragraph". Generation writes a
`pageReference` inline as `PAGEREF <bookmark> \h` with the caller's cached
result, only inside a table of contents opened with page numbers and only to a
declared `_Toc` bookmark. Generation does not paginate either: docx-markdoc
`create` measures each number from its LibreOffice render (the page on which
the bookmarked paragraph starts), rebuilds with it until a render agrees, and
otherwise fails; without a render the result is left empty.

## [ECMA-PART1-17-16-5-63] TC field emission for table-of-contents entries

```yaml
edition: 5
part: 1
section: "17.16.5.63"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:instrText
verifiedBy: packages/docx-core/src/generation/emit/run.ts; packages/docx-core/src/generation/generation-table-of-contents.test.ts; packages/docx-markdoc/src/create/readback.ts; packages/docx-markdoc/src/create/table-of-contents.test.ts
```

A TC field "defines the text and page number for a table of contents ... entry,
which is used by a TOC field"; its field value is none. Generation writes each
`TableOfContentsEntrySpec` as a begin/instruction/end complex field with no
separator or result, `TC "<text>" \l <level>`, without the `\f` list-type
switch, so "the entry is listed in a table of contents". `\l` sets the entry's
level, whose built-in `TOC <level>` style Word applies to the entry. TC entries
trail every other run of their paragraph and are written after its bookmark, so
a text REF to the paragraph never copies them. Text with a double quote or a
backslash is refused rather than escaped.

## [ECMA-PART1-17-16-5-68] TOC field emission with a cached result

```yaml
edition: 5
part: 1
section: "17.16.5.68"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:instrText
verifiedBy: packages/docx-core/src/generation/emit/run.ts; packages/docx-core/src/generation/emit/paragraph.ts; packages/docx-core/src/generation/validate-spec.ts; packages/docx-core/src/generation/generation-table-of-contents.test.ts; packages/docx-markdoc/src/create/readback.ts; packages/docx-markdoc/src/create/table-of-contents.test.ts; packages/docx-core/src/generation/generation-toc-page-numbers.test.ts; packages/docx-markdoc/src/create/toc-page-numbers.test.ts
```

A TOC field "builds a table of contents ... using the entries specified by TC
fields" and "each table entry is a separate paragraph". Generation writes
`TOC \f \l "1-N" \n`: TC entries of levels 1 to N, without page numbers. The
field opens (begin, instruction, separator) in the first paragraph of its
cached result and closes (end) in the last, and the caller writes one paragraph
per entry as that result, so a reader shows the entries before any field
update. Omitting page numbers keeps the result independent of page layout.
`\f` is written without its identifier argument, so it selects the TC entries
that carry no `\f` of their own; LibreOffice 26.2 lists exactly those entries when
it updates the index (verified headless). Word's update was not checked here.
With `pageNumbers`, generation writes `TOC \f \l "1-N"`, without `\n`, which
"without page numbers" otherwise omits; each cached entry then ends in a tab
and a PAGEREF field to the `_Toc` bookmark of the paragraph holding its TC
entry, the form Word's own update writes, so an update keeps the page numbers.

## [ECMA-PART1-17-16-5-51] REF field instruction classification and preservation

```yaml
edition: 5
part: 1
section: "17.16.5.51"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:instrText
verifiedBy: packages/docx-core/src/shared/field-semantics.ts; packages/docx-core/src/shared/field-semantics.test.ts; packages/docx-core/src/primitives/field_evaluation.ts; packages/docx-core/test-primitives/field_evaluation.test.ts; packages/docx-compare/src/fieldComparisonSemantics.ts; packages/docx-compare/src/fieldComparisonSemantics.test.ts; packages/docx-compare/src/tagged/opaquePassthrough.ts; packages/docx-compare/src/tagged/ancillaryFieldSafety.ts; packages/docx-compare/src/tagged/ancillaryFieldSafety.test.ts; packages/docx-compare/src/tagged/taggedTreeSerializer.test.ts; packages/docx-core/src/integration/nvca-coi-regression.test.ts; packages/docx-core/src/generation/emit/run.ts; packages/docx-core/src/primitives/numbering.ts; packages/docx-core/src/generation/generation-cross-references.test.ts; packages/docx-core/src/generation/generation-relative-cross-references.test.ts; packages/docx-markdoc/src/import.ts; packages/docx-markdoc/src/create/cross-references.test.ts; packages/docx-markdoc/src/create/relative-cross-references.test.ts; packages/docx-markdoc/src/create/cross-reference-style.test.ts
```

Tagged main-document publication classifies a self-contained REF instruction with
one bookmark argument and a bounded switch vocabulary; the `\d` switch requires
and consumes one separator argument. When the complete field range is unchanged,
comparison preserves its ordered XML topology as a SafeDocX metamorphic
invariant. The scoped refresh primitive resolves a unique, ID-paired bookmark
and refreshes the cached result only for the admitted bookmarked-text
projection; numbering, position, separator, and unknown projections remain
unsupported. Because Word writes a REF result structurally, the primitive also
declines any projection carrying a tab, a break, or a paragraph transition
rather than flattening it into literal characters. That separately tested
capability does not broaden unchanged publication preservation into complete
field-engine equivalence.

Generation (#1236) emits REF fields with the `\w` (full context) or `\n`
(paragraph number) switch and `\h`, the instructions Word's own Insert →
Cross-reference writes. The clause defines what the switches ask for: `\n`
the paragraph number "without trailing periods", `\w` the number "in full
context". It does not say how the context is assembled or which periods go
between its parts, so `renderReferenceNumber` follows Word 16.114 as recorded
in `scripts/oracle/word/evidence/issue-1236-word-16.114.json`: the target's
level text is preceded by its ancestors' level texts up to the one naming
level 0, one final period is removed, and a period before a part that starts
with `(` is removed (`2.` + `(b)` → `2(b)`, but `2.` + `b.` → `2.b`). The
cached result equals Word's for all recorded fields. LibreOffice keeps a
period before `(` that Word removes.

Generation (#1258) also emits `\r`, which the clause describes as "the entire
paragraph number of the bookmarked paragraph in relative context—or relative
to its position in the numbering scheme". It does not say what the position
is. `resolveReferenceNumber` follows Word 16.114 as recorded in
`scripts/oracle/word/evidence/issue-1258-word-16.114.json`: the `\w` number
less the leading levels whose values the target shares with the last
paragraph of the target's list (`w:numId`) at or before the field's
paragraph, keeping the target's own level, and the full number in a
footnote.

## [ECMA-PART1-17-4-37] w:tbl table emission

```yaml
edition: 5
part: 1
section: "17.4.37"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tbl
verifiedBy: packages/docx-core/src/generation/emit/table.ts; packages/docx-core/src/generation/validate-spec.ts
```

Tables compile as `w:tbl` with table properties, the column grid, and rows
in schema order. The emitter lives in
`packages/docx-core/src/generation/emit/table.ts`; cells dispatch back into
the shared block emitters so nested tables reuse the same path.

## [ECMA-PART1-17-4-59] w:tblPr table-properties emission

```yaml
edition: 5
part: 1
section: "17.4.59"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tblPr
verifiedBy: packages/docx-core/src/generation/emit/table.ts
```

Table-level properties are collected into a map and appended through the
`TBLPR_ORDER` table, which the ordering-schema test cross-checks against
`CT_TblPrBase` in the vendored transitional schema.

## [ECMA-PART1-17-4-63] w:tblW preferred-width consistency

```yaml
edition: 5
part: 1
section: "17.4.63"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tblW
verifiedBy: packages/docx-core/src/generation/emit/table.ts
```

`w:tblW` is always emitted in `dxa` units as the sum of the declared grid
column widths, so the preferred table width and the grid never disagree —
readers that honor one or the other render the same layout.

## [ECMA-PART1-17-4-52] w:tblLayout explicit layout algorithm

```yaml
edition: 5
part: 1
section: "17.4.52"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tblLayout
verifiedBy: packages/docx-core/src/generation/schema-enum-domains.ts; packages/docx-core/src/generation/emit/table.ts
```

The layout algorithm is always written explicitly (`fixed` by default)
because autofit is the reader-side default when the element is omitted and
silently reflows fixed designs.

## [ECMA-PART1-17-4-38] w:tblBorders table border collection

```yaml
edition: 5
part: 1
section: "17.4.38"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tblBorders
verifiedBy: packages/docx-core/src/generation/emit/table.ts; packages/docx-markdoc/src/create/theme.ts; packages/docx-markdoc/src/create/table-borders.test.ts
```

Declared table borders emit as a `w:tblBorders` collection whose edges
appear in the `CT_TblBorders` sequence (top, left, bottom, right, insideH,
insideV) with explicit size/space/color on every edge.

## [ECMA-PART1-17-4-60] w:tblPrEx table-level property exceptions

```yaml
edition: 5
part: 1
section: "17.4.60"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tblPrEx
verifiedBy: packages/docx-markdoc/src/create/pull-docx.ts; packages/docx-markdoc/src/create/table-borders.test.ts
```

A row's `w:tblPrEx` overrides the table's properties for that row, borders
and cell margins among them, so docx-markdoc pull compares each row's
exceptions with the base and reports a changed one as a table-structure
edit rather than writing it back.

## [ECMA-PART1-17-4-48] w:tblGrid table grid emission

```yaml
edition: 5
part: 1
section: "17.4.48"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tblGrid
verifiedBy: packages/docx-core/src/generation/emit/table.ts; packages/docx-core/src/generation/validate-spec.ts
```

Every generated table carries a `w:tblGrid` with one `w:gridCol` per
declared column width; spec validation rejects any row whose effective
span arithmetic diverges from this grid.

## [ECMA-PART1-17-4-16] w:gridCol grid-column definition

```yaml
edition: 5
part: 1
section: "17.4.16"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:gridCol
verifiedBy: packages/docx-core/src/generation/emit/table.ts
```

Grid columns carry their width in twentieths of a point, matching the
spec's `columnWidthsTwips` verbatim — widths are never redistributed or
normalized by the compiler.

## [ECMA-PART1-17-4-78] w:tr table-row emission

```yaml
edition: 5
part: 1
section: "17.4.78"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tr
verifiedBy: packages/docx-core/src/generation/emit/table.ts; packages/docx-compare/src/tagged/taggedTreeSerializer.ts; packages/docx-compare/src/tagged/taggedTreeSerializer.test.ts
```

Rows emit as `w:tr` with optional row properties followed by cells. Cell
grid offsets are tracked during emission so unspecified cell widths can be
derived from the columns each cell actually spans. The comparison
serializer keeps a row's `w:tblPrEx` ahead of its `w:trPr`, as `CT_Row`
orders them, when it keeps, adds or creates row properties.

## [ECMA-PART1-17-4-81] w:trPr row-properties ordering

```yaml
edition: 5
part: 1
section: "17.4.81"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:trPr
verifiedBy: packages/docx-core/src/generation/ordering.ts
```

Row properties are appended through the `TRPR_ORDER` table
(`trHeight` before `tblHeader`), cross-checked against `CT_TrPrBase` by
the ordering-schema test.

## [ECMA-PART1-17-4-80] w:trHeight row height

```yaml
edition: 5
part: 1
section: "17.4.80"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:trHeight
verifiedBy: packages/docx-core/src/generation/emit/table.ts
```

A declared row height emits `w:trHeight` with an explicit `w:hRule`
(`atLeast` unless the spec says `exact`), avoiding the reader-divergent
default when the rule attribute is omitted.

## [ECMA-PART1-17-4-49] w:tblHeader repeating header row

```yaml
edition: 5
part: 1
section: "17.4.49"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tblHeader
verifiedBy: packages/docx-core/src/generation/emit/table.ts
```

Rows marked as header rows emit `w:tblHeader` so the row repeats at the
top of every page the table spans.

## [ECMA-PART1-17-4-65] w:tc table-cell emission and trailing paragraph

```yaml
edition: 5
part: 1
section: "17.4.65"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tc
verifiedBy: packages/docx-core/src/generation/structural-checks.ts; packages/docx-core/src/generation/emit/table.ts
```

Cells emit their properties then their block content, and the emitter
guarantees by construction that every cell ends with a `w:p` — an empty
cell or one whose last block is a nested table receives a closing empty
paragraph. The structural validator independently re-checks this invariant
(and that the document body never ends with a table) over the parsed
output.

## [ECMA-PART1-17-4-69] w:tcPr cell-properties ordering

```yaml
edition: 5
part: 1
section: "17.4.69"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tcPr
verifiedBy: packages/docx-core/src/generation/emit/table.ts
```

Cell properties are appended through the `TCPR_ORDER` table
(tcW, gridSpan, vMerge, tcBorders, shd, tcMar, vAlign), cross-checked
against `CT_TcPrBase` by the ordering-schema test.

## [ECMA-PART1-17-4-71] w:tcW preferred cell width

```yaml
edition: 5
part: 1
section: "17.4.71"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tcW
verifiedBy: packages/docx-core/src/generation/emit/table.ts
```

Every cell carries an explicit `w:tcW` in `dxa` units: the declared
width when given, otherwise the sum of the grid columns the cell spans —
cell widths are deterministic, never left to reader inference.

## [ECMA-PART1-17-4-17] w:gridSpan horizontal cell span

```yaml
edition: 5
part: 1
section: "17.4.17"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:gridSpan
verifiedBy: packages/docx-core/src/generation/emit/table.ts
```

Cells spanning multiple grid columns emit `w:gridSpan`; validation
rejects rows whose summed spans diverge from the declared grid with a
typed `grid_mismatch` error before any XML is produced.

## [ECMA-PART1-17-4-23] w:hMerge legacy horizontal cell merge

```yaml
edition: 5
part: 1
section: "17.4.23"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:hMerge
verifiedBy: packages/docx-core/src/primitives/table_rows.ts
```

The structural row editor rejects legacy `w:hMerge` tables before mutation
because treating their physical continuation cells as independent grid cells
would misrepresent the authored horizontal merge.

## [ECMA-PART1-17-4-84] w:vMerge vertical cell merge

```yaml
edition: 5
part: 1
section: "17.4.84"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:vMerge
verifiedBy: packages/docx-core/src/generation/emit/table.ts
```

Merge starts emit `w:vMerge w:val="restart"`; continuations emit the
bare element form Word itself writes. Validation requires each
continuation to sit at exactly the grid position and span of a merge cell
in the previous row.

## [ECMA-PART1-17-4-32] w:shd table-cell shading

```yaml
edition: 5
part: 1
section: "17.4.32"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:shd
verifiedBy: packages/docx-core/src/generation/emit/table.ts
```

Cell shading emits as `w:shd w:val="clear"` with an explicit fill color
from the spec's six-digit hex value; the pattern value is never omitted.

## [ECMA-PART1-17-4-83] w:vAlign cell vertical alignment

```yaml
edition: 5
part: 1
section: "17.4.83"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:vAlign
verifiedBy: packages/docx-core/src/generation/emit/table.ts
```

Declared cell vertical alignment emits `w:vAlign` with the literal
top/center/bottom value at its `CT_TcPrBase` position.

## [ECMA-PART1-17-4-68] w:tcMar single-cell margins

```yaml
edition: 5
part: 1
section: "17.4.68"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tcMar
verifiedBy: packages/docx-core/src/primitives/layout.ts; packages/docx-core/src/generation/emit/table.ts
```

Per-cell margins emit a `w:tcMar` collection in schema edge order with
explicit `dxa` widths; only the edges the spec declares are written.

## [ECMA-PART1-17-4-66] w:tcBorders cell border collection

```yaml
edition: 5
part: 1
section: "17.4.66"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tcBorders
verifiedBy: packages/docx-core/src/generation/emit/borders.ts
```

Declared cell borders emit as a `w:tcBorders` collection in the
`CT_TcBorders` sequence with explicit size/space/color per edge, sitting
between `w:vMerge` and `w:shd` in the cell-property order.

## [ECMA-PART1-17-9-16] w:numbering numbering-definitions part emission

```yaml
edition: 5
part: 1
section: "17.9.16"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:numbering
verifiedBy: packages/docx-core/src/generation/emit/numbering-part.ts
```

Declared numbering definitions compile to a word/numbering.xml part whose
root holds every abstract definition before every instance, per the
CT_Numbering sequence. The emitter lives in
`packages/docx-core/src/generation/emit/numbering-part.ts`.

## [ECMA-PART1-17-9-1] w:abstractNum abstract numbering definition

```yaml
edition: 5
part: 1
section: "17.9.1"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:abstractNum
verifiedBy: packages/docx-core/src/generation/emit/numbering-part.ts
```

Each NumberingSpec becomes one abstract definition with sequential
`abstractNumId` values assigned in declaration order — ids are
deterministic compile output, never random.

## [ECMA-PART1-17-9-2] w:abstractNumId abstract definition reference

```yaml
edition: 5
part: 1
section: "17.9.2"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:abstractNumId
verifiedBy: packages/docx-core/src/generation/emit/numbering-part.ts
```

Every emitted instance references its abstract definition through
`w:abstractNumId`. A definition's default instance and each of its
additional instances name the definition's own id, which exists by
construction, so the reference can never dangle.

## [ECMA-PART1-17-9-15] w:num numbering definition instance

```yaml
edition: 5
part: 1
section: "17.9.15"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:num
verifiedBy: packages/docx-core/src/generation/emit/numbering-part.ts; packages/docx-core/src/primitives/numbering.ts; packages/docx-core/test-primitives/numbering.test.ts
```

Instances carry sequential numeric `w:numId` values: default instances take
1..N in declaration order, and additional instances (`NumberingSpec.instances`)
follow from N+1, so adding an instance never renumbers a default instance.
Additional instances' ids depend on the instances declared before them, so
numeric ids are compile-local; the spec-level string handle → numeric id map
is what paragraph references bind through. On the read side, every instance of one
abstract definition continues a single list, as Word displays it.

## [ECMA-PART1-17-9-18] w:numId numbering instance reference

```yaml
edition: 5
part: 1
section: "17.9.18"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:numId
verifiedBy: packages/docx-core/src/primitives/paragraph_numbering.ts; packages/docx-core/src/primitives/paragraph_numbering.test.ts
```

List paragraphs reference their instance via `w:numId` inside `w:numPr`.
Generation and paragraph mutation validate that the instance exists before
emitting or changing document XML.

## [ECMA-PART1-17-9-3] w:ilvl numbering level reference

```yaml
edition: 5
part: 1
section: "17.9.3"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:ilvl
verifiedBy: packages/docx-core/src/primitives/paragraph_numbering.ts; packages/docx-core/src/primitives/paragraph_numbering.test.ts
```

The paragraph's level reference is emitted before `w:numId` per the
CT_NumPr sequence. Generation and paragraph mutation require the referenced
level to exist in the bound definition.

## [ECMA-PART1-17-9-6] w:lvl numbering level definition

```yaml
edition: 5
part: 1
section: "17.9.6"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:lvl
verifiedBy: packages/docx-core/src/primitives/numbering.ts; packages/docx-core/src/generation/emit/numbering-part.ts
```

Level definitions follow the CT_Lvl child sequence (start, numFmt,
lvlRestart, pStyle, isLgl, suff, lvlText, lvlJc, pPr, rPr) through the
`LVL_ORDER` table, which a test checks against the vendored schema; level
indents and tab stops emit through `w:pPr` and level run properties reuse the
shared rPr builder.

## [ECMA-PART1-17-9-23] w:pStyle numbering-level paragraph style

```yaml
edition: 5
part: 1
section: "17.9.23"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:pStyle
verifiedBy: packages/docx-core/src/primitives/numbering.ts; packages/docx-core/test-primitives/heading_provenance.traceability.test.ts; packages/docx-core/src/generation/emit/numbering-part.ts; packages/docx-core/src/generation/emit/styles-part.ts; packages/docx-core/src/primitives/paragraph_list_numbering.ts
```

An optional `w:pStyle` on `w:lvl` associates that exact numbering level with
a paragraph style. The numbering model retains the association and exposes a
read-only active-level lookup so heading classification never consults an
unrelated level or mutates list counters. Generation emits a level's `pStyle`
only for a declared paragraph style that no other level links, and writes the
reverse link (`w:numPr` naming the definition's default instance and the
level) into that style's `w:pPr`, so a paragraph that only applies the style is
numbered at that level. Label resolution honors a style-derived number only
when this link agrees with the paragraph's nearest numbered style; a level
`w:pStyle` without the style's own `w:numPr` numbers nothing.

## [ECMA-PART1-17-9-24] w:rPr numbering-level run properties

```yaml
edition: 5
part: 1
section: "17.9.24"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_Lvl
verifiedBy: packages/docx-core/src/generation/emit/numbering-part.ts; packages/docx-markdoc/src/create/profile.ts; packages/docx-markdoc/src/create/readback.ts; packages/docx-markdoc/src/create/heading-formats.test.ts
```

A level's `w:rPr` formats its numbering symbol (the label), over the run
properties the label otherwise takes from its paragraph (the paragraph
style and the paragraph mark). Generation writes a level's run properties
through the shared rPr builder. `docx-markdoc create` writes `w:u
w:val="none"` there to keep a legal heading's label plain under a heading
style that underlines its text, or a single underline to underline the label
alone, and reads the label's effective formatting back as the level's run
properties over the heading style's.

## [ECMA-PART1-17-3-2-40] w:u run underline

```yaml
edition: 5
part: 1
section: "17.3.2.40"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:u
verifiedBy: packages/docx-core/src/generation/emit/properties.ts; packages/docx-markdoc/src/create/profile.ts; packages/docx-markdoc/src/create/heading-formats.test.ts
```

Part 1 §17.3.2.40 defines `w:u` as the underline of a run, with `w:val`
naming its pattern; `none` means no underline. Being no toggle property, the
nearest declaration replaces the value. Generation writes `single`,
`double` or `none`; `docx-markdoc create` uses `none` on a numbering level to
take a heading style's underline off its label.

## [ECMA-PART1-17-9-22] w:pPr numbering-level paragraph properties

```yaml
edition: 5
part: 1
section: "17.9.22"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:pPr
verifiedBy: packages/docx-core/src/generation/emit/numbering-part.ts
```

A level's paragraph properties carry its tab stops (`w:tabs`) and indentation
(`w:ind` with `left` plus either `hanging` or `firstLine`) in CT_PPrBase
order, through the shared paragraph-property builder. They apply to every
paragraph numbered at that level unless the paragraph overrides them.

## [ECMA-PART1-17-9-4] w:isLgl legal numbering

```yaml
edition: 5
part: 1
section: "17.9.4"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:isLgl
verifiedBy: packages/docx-core/src/generation/emit/numbering-part.ts; packages/docx-core/src/primitives/numbering.ts
```

A level authored with `isLgl: true` emits a bare `w:isLgl`, so every level
placeholder in its level text displays as an Arabic numeral: "Section %1.%2"
under an `upperRoman` article level reads "Section 2.01", not "Section II.01".
The read-side label computation applies the same conversion and keeps a
`decimalZero` level's zero padding, as Word and LibreOffice display it.

## [ECMA-PART1-17-9-10] w:lvlRestart numbering level restart threshold

```yaml
edition: 5
part: 1
section: "17.9.10"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:lvlRestart
verifiedBy: packages/docx-core/src/generation/emit/numbering-part.ts; packages/docx-core/src/generation/validate-spec.ts; packages/docx-core/src/primitives/numbering.ts
```

A level's one-based restart threshold emits as `w:lvlRestart`. Validation
accepts 0 (never restart) or a value below the level's own `ilvl`: the value
`ilvl` restates the default (restart after the previous level), and Word for
Mac drops the level's numbering when it is written explicitly; larger values
name the level itself or a later one, which readers ignore. The read-side
label computation follows Word: it restarts a deeper level only when a level
within its threshold is used. LibreOffice 26.2 ignores `w:lvlRestart`, so a
non-default threshold renders differently there.

## [ECMA-PART1-17-9-8] w:lvlOverride numbering level override

```yaml
edition: 5
part: 1
section: "17.9.8"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:lvlOverride
verifiedBy: packages/docx-core/src/generation/emit/numbering-part.ts; packages/docx-core/src/generation/validate-spec.ts
```

Each additional numbering instance emits one `w:lvlOverride` per overridden
level, in ascending `ilvl` after `w:abstractNumId` per the CT_Num sequence.
Validation requires at least one override per additional instance, each
naming a declared level at most once.

## [ECMA-PART1-17-9-26] w:startOverride numbering level start override

```yaml
edition: 5
part: 1
section: "17.9.26"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:startOverride
verifiedBy: packages/docx-core/src/generation/emit/numbering-part.ts; packages/docx-core/src/primitives/numbering.ts; packages/docx-core/test-primitives/numbering.test.ts
```

A level override carries only `w:startOverride`, so an additional instance of
a definition restarts that level at the given value. The read-side label
computation follows Word: it keeps one running sequence per abstract
definition, shared by every instance at every level; an override restarts the
shared level the first time a paragraph of its instance uses that level, and
paragraphs on any instance then continue from there. A deeper level restarted
by a paragraph resumes at that paragraph's instance's start value (its
override, if any). LibreOffice 26.2 agrees on the sharing and the first-use
restart, but restarts deeper levels at the abstract start and ignores
`w:lvlRestart`. The Word observations are recorded in
`scripts/oracle/word/evidence/issue-1243-word-16.114.json`.

## [ECMA-PART1-17-9-17] w:numFmt numbering format

```yaml
edition: 5
part: 1
section: "17.9.17"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:numFmt
verifiedBy: packages/docx-core/src/generation/schema-enum-domains.ts; packages/docx-core/src/generation/emit/numbering-part.ts; packages/docx-core/src/generation/validate-spec.ts
```

Each level carries its declared format verbatim (decimal, decimalZero,
letter, roman, bullet, none); the generated formats round-trip through the read-side
label computation in `packages/docx-core/src/primitives/numbering.ts`.

## [ECMA-PART1-17-9-11] w:lvlText numbering level text

```yaml
edition: 5
part: 1
section: "17.9.11"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:lvlText
verifiedBy: packages/docx-core/src/generation/emit/numbering-part.ts
```

The level text pattern (e.g. `%1.` / `%1.%2` / a literal bullet glyph) is
emitted verbatim from the spec; validation requires a non-empty pattern on
every level.

The clause says a placeholder naming a level deeper than its own is ignored.
Word 16.114 instead shows no number for such a level, and a REF field to it
shows `0` (recorded in `scripts/oracle/word/evidence/issue-1236-word-16.114.json`,
`deeperLevelPlaceholders`), so generated cross-references to such a level are
refused (`resolveReferenceNumber` in `packages/docx-core/src/primitives/numbering.ts`).

## [ECMA-PART1-17-18-2] ST_Border no-line border values

```yaml
edition: 5
part: 1
section: "17.18.2"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:ST_Border
verifiedBy: packages/docx-markdoc/src/create/theme.ts; packages/docx-markdoc/src/create/pull-docx.ts; packages/docx-markdoc/src/create/table-borders.test.ts
```

The type lists two values that draw no line, `nil` and `none` (both "No
Border"). A created table with `borders="outer"` or `borders="none"` writes
each edge without a line as `w:val="none"` instead of leaving the edge out,
because an omitted `w:tblBorders` edge takes the table style's border
(17.4.38). `pull` reads `nil` and `none` alike, and an omitted edge as no
line only when no default table style declares a border (#1197).

## [ECMA-PART1-17-18-10] ST_DecimalNumber annotation identifiers

```yaml
edition: 5
part: 1
section: "17.18.10"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:ST_DecimalNumber
verifiedBy: packages/docx-core/src/revisions/ids.ts; packages/docx-core/src/revisions/ids.test.ts
```

The type is "a whole decimal number (positive or negative)", a restriction
of the XML Schema integer datatype, and `CT_Markup`'s `w:id` uses it. Bounded
to reading annotation identifiers: `canonicalRevisionId` reads a `w:id` as an
exact integer, so `1`, `01`, `+1` and a padded ` 1 ` are one identifier and a
value that is not an integer reserves nothing. New revision identifiers are
safe integers (below 2^53); larger identifiers already in a document are
reserved but never handed out (#1911).

## [ECMA-PART1-17-18-33] ST_FtnEdn special footnote and endnote types

```yaml
edition: 5
part: 1
section: "17.18.33"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:ST_FtnEdn
verifiedBy: packages/docx-core/src/primitives/footnotes.ts; packages/docx-core/src/primitives/reserved_footnote_types.test.ts
```

The type lists `normal` and three special notes the application places
itself: `separator`, `continuationSeparator` ("placed between the main text
contents and the continued footnotes/endnotes on all subsequent pages") and
`continuationNotice` ("placed on the bottom of each page where the note shall
continue"). `isReservedFootnote` treats all three as reserved, so footnote
listing and display numbering skip them (#1588).

## [ECMA-PART1-17-18-59] ST_NumberFormat alphabetic list numbers

```yaml
edition: 5
part: 1
section: "17.18.59"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:ST_NumberFormat
verifiedBy: packages/docx-core/src/primitives/numbering.ts; packages/docx-core/src/generation/generation-cross-references.test.ts
```

Bounded to the `lowerLetter` and `upperLetter` values as the list-label read
side formats them: past the size of the alphabet the same letter is written
once more for each further pass (27 → `aa`, 28 → `bb`, 53 → `aaa`), as the
clause describes. Word 16.114 shows the same labels and REF results, recorded
in `scripts/oracle/word/evidence/issue-1236-word-16.114.json`
(`alphabeticPastZ`). The language-dependent alphabets the clause also
describes are not implemented; the Latin a–z set is always used.

## [ECMA-PART1-17-9-25] w:start numbering level starting value

```yaml
edition: 5
part: 1
section: "17.9.25"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:start
verifiedBy: packages/docx-core/src/generation/emit/numbering-part.ts
```

The starting value is always emitted explicitly (declared value or 1) so
readers never fall back to divergent defaults.

## [ECMA-PART1-17-9-28] w:suff content between numbering symbol and text

```yaml
edition: 5
part: 1
section: "17.9.28"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:suff
verifiedBy: packages/docx-core/src/generation/emit/numbering-part.ts; packages/docx-core/src/generation/validate-spec.ts; packages/docx-markdoc/src/create/list-numbering.ts; packages/docx-markdoc/src/create/readback.ts; packages/docx-markdoc/src/create/run-in-headings.test.ts
```

A declared suffix (tab/space/nothing) emits at its CT_Lvl position; when
absent the element is omitted and readers apply the spec default (tab),
matching the read-side parser's assumption. `docx-markdoc create` writes
`space` after a legal heading label, and `tab` for a level the style
profile runs in, and reads the suffix back (`tab` when absent).

## [ECMA-PART1-17-9-12] w:multiLevelType abstract definition type

```yaml
edition: 5
part: 1
section: "17.9.12"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:multiLevelType
verifiedBy: packages/docx-core/src/generation/emit/numbering-part.ts
```

Abstract definitions declare `multilevel` when more than one level exists
and `singleLevel` otherwise, so single-level bullet definitions don't
advertise unused depth.

## [ECMA-PART1-17-9-7] w:lvlJc numbering level justification

```yaml
edition: 5
part: 1
section: "17.9.7"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:lvlJc
verifiedBy: packages/docx-core/src/generation/emit/numbering-part.ts
```

Level justification is authorable per level via `NumberingSpec` (`left`,
`center`, or `right`, the transitional ST_Jc subset) and is always emitted
deterministically, defaulting to `left` when omitted. `right` aligns labels of
differing widths on their right edge — the standard legal-outline convention.

## [ECMA-PART1-17-3-1-19] w:numPr paragraph numbering reference

```yaml
edition: 5
part: 1
section: "17.3.1.19"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:numPr
verifiedBy: packages/docx-core/src/primitives/paragraph_numbering.ts; packages/docx-core/src/primitives/paragraph_numbering.test.ts; packages/docx-core/src/primitives/paragraph_list_numbering.ts; packages/docx-core/test-primitives/paragraph_list_numbering.test.ts
```

List paragraphs carry `w:numPr` (ilvl then numId) at its CT_PPrBase slot.
Generation binds deterministic handles; paragraph mutation can remove or
re-point a direct reference while preserving the numbering definitions.

When reading list labels, a paragraph's numbering is resolved per element:
`w:numId` and `w:ilvl` each come from the nearest layer that sets them — the
paragraph's own `w:numPr`, then its style chain through `w:basedOn` (the
default paragraph style when there is no `w:pStyle`). A missing `w:ilvl`
means level 0, and `w:numId` 0 at the winning layer removes numbering.
Conformance gap, following Microsoft Word: this clause says a style's
`w:ilvl` is ignored and the level is found through the numbering level's
`w:pStyle`; Word instead uses the style's `w:ilvl` and shows style-derived
numbering only when the resolved level links back to the nearest numbered
style in the paragraph's chain. LibreOffice follows the clause text. The
Word 16.114 and LibreOffice 26.2 results are recorded in
`scripts/oracle/word/evidence/issue-1244-word-16.114.json`.

## [ECMA-PART1-17-13-4-6] w:comments comment-collection part emission

```yaml
edition: 5
part: 1
section: "17.13.4.6"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:comments
verifiedBy: packages/docx-core/src/generation/emit/comments-part.ts; packages/docx-core/src/generation/generation-drafting-notes.test.ts
```

This claim is bounded to the runtime and test evidence listed above.

## [ECMA-PART1-17-13-4-2] w:comment comment content emission

```yaml
edition: 5
part: 1
section: "17.13.4.2"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:comment
verifiedBy: packages/docx-core/src/generation/emit/comments-part.ts; packages/docx-core/src/generation/generation-drafting-notes.test.ts
```

Each comment carries deterministic metadata: sequential ids in document
order, author falling back note.author → meta.author → 'safe-docx' with
derived initials, dates only from DraftingNoteSpec.dateIso or
meta.createdIso (never the clock), and a `w14:paraId` derived from the
comment id so commentsExtended entries pair up by construction.
The compiled checker additionally validates bounded canonical IDs and requires
definitions to be direct `w:comments` children. Extension thread graphs remain
outside scope.

## [ECMA-PART1-17-13-4-4] w:commentRangeStart comment anchor opening

```yaml
edition: 5
part: 1
section: "17.13.4.4"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:commentRangeStart
verifiedBy: packages/docx-core/src/generation/emit/paragraph.ts; packages/docx-core/src/generation/generation-drafting-notes.test.ts
```

A noted paragraph opens its comment range before its first run; range
ids always match an emitted comment, and the disabled-notes compile emits
no anchors at all, keeping the body byte-identical to a never-noted spec.
The compiled checker recognizes the schema-bound decimal `w:id` on this
`CT_MarkupRange` element in every retained physical story. It accepts
cross-paragraph and crossing ranges. Safe-DOCX additionally rejects an orphan
start under its stronger paired-or-point verification profile; ECMA-376 does
not require that pairing.

## [ECMA-PART1-17-13-4-3] w:commentRangeEnd comment anchor closing

```yaml
edition: 5
part: 1
section: "17.13.4.3"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:commentRangeEnd
verifiedBy: packages/docx-core/src/generation/emit/paragraph.ts; packages/docx-core/src/generation/generation-drafting-notes.test.ts
```

The comment range closes after the paragraph's last run, before the
reference run, so the anchored extent is exactly the paragraph content.
The compiled checker recognizes the schema-bound decimal `w:id` on this
`CT_MarkupRange` element in every retained physical story. Safe-DOCX
additionally rejects an orphan end under its stronger paired-or-point
verification profile; ECMA-376 does not require that pairing.

## [ECMA-PART1-17-13-4-5] w:commentReference comment reference mark

```yaml
edition: 5
part: 1
section: "17.13.4.5"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:commentReference
verifiedBy: packages/docx-core/src/generation/emit/paragraph.ts; packages/docx-core/src/generation/generation-drafting-notes.test.ts
```

This claim is bounded to the runtime and test evidence listed above.

## [ECMA-PART1-17-13-5-15] Deleted paragraph mark (w:del under w:pPr/w:rPr)

```yaml
edition: 5
part: 1
section: "17.13.5.15"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:del
verifiedBy: packages/docx-core/src/primitives/accept_changes.ts; packages/docx-compare/src/tagged/trackChangesAcceptorAst.ts; packages/docx-compare/src/tagged/trackChangesAcceptorAst.test.ts; packages/docx-release-verifier/src/xml.ts; packages/docx-release-verifier/src/paragraph-mark-projection.test.ts
```

ECMA-376 Part 1 §17.13.5.15 defines `w:del` inside `w:pPr/w:rPr` as a tracked
deletion of the *paragraph mark* (the glyph ending the paragraph), not of the
paragraph's contents. Accepting the revision removes the paragraph break, so
the paragraph's remaining content merges into the following paragraph; the
contents themselves are deleted only where they carry their own run-level
`w:del` wrappers. safe-docx's accept paths implement this merge in
`packages/docx-core/src/primitives/accept_changes.ts` and
`packages/docx-compare/src/tagged/trackChangesAcceptorAst.ts`.

## [ECMA-PART1-17-13-5-12] Deleted table row (w:del under w:trPr)

```yaml
edition: 5
part: 1
section: "17.13.5.12"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:del
verifiedBy: packages/docx-compare/src/tagged/taggedTreeShadow.ts; packages/docx-compare/src/tagged/taggedTreeShadow.test.ts
```

ECMA-376 Part 1 §17.13.5.12 defines an empty `w:del` inside `w:trPr` as a
tracked deletion of the enclosing table row. It is a semantic marker rather
than an empty deleted-content wrapper. It does not imply a revision state for
the row's cells or contents, which must be revision-marked independently.

## [ECMA-PART1-17-13-5-20] Inserted paragraph mark (w:ins under w:pPr/w:rPr)

```yaml
edition: 5
part: 1
section: "17.13.5.20"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:ins
verifiedBy: packages/docx-core/src/primitives/sections.ts; packages/docx-core/src/primitives/sections_insert_break.test.ts; packages/docx-core/src/primitives/reject_changes.ts; packages/docx-compare/src/tagged/trackChangesAcceptorAst.ts; packages/docx-compare/src/tagged/trackChangesAcceptorAst.test.ts; packages/docx-mcp/src/tools/insert_section_break.test.ts; packages/docx-release-verifier/src/xml.ts; packages/docx-release-verifier/src/paragraph-mark-projection.test.ts
```

ECMA-376 Part 1 §17.13.5.20 defines `w:ins` inside `w:pPr/w:rPr` as a tracked
insertion of the *paragraph mark*, not of the paragraph's contents. Rejecting
the revision removes the inserted paragraph break, so the paragraph's
surviving content merges into the following paragraph; the contents disappear
only where they carry their own run-level `w:ins` wrappers. safe-docx's reject
paths implement this merge in
`packages/docx-core/src/primitives/reject_changes.ts` and
`packages/docx-compare/src/tagged/trackChangesAcceptorAst.ts`.
Section-break insertion uses the same paragraph-mark form on a dedicated empty
boundary paragraph so rejecting removes the new topology and accepting retains
the boundary.

## [ECMA-PART1-17-13-5-17] Inserted table row (w:ins under w:trPr)

```yaml
edition: 5
part: 1
section: "17.13.5.17"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:ins
verifiedBy: packages/docx-compare/src/tagged/taggedTreeShadow.ts; packages/docx-compare/src/tagged/taggedTreeShadow.test.ts
```

ECMA-376 Part 1 §17.13.5.17 defines an empty `w:ins` inside `w:trPr` as a
tracked insertion of the enclosing table row. It must remain attached to that
row so accepting keeps it and rejecting removes it. The row's cells and contents
require their own revision markup.

## [ECMA-PART1-17-13-5-4] Custom XML deletion range end

```yaml
edition: 5
part: 1
section: "17.13.5.4"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:customXmlDelRangeEnd
verifiedBy: packages/docx-core/src/primitives/custom_xml_range_revisions.test.ts
```

`w:customXmlDelRangeEnd` is resolved by docx-core `acceptChanges`/`rejectChanges`:
accept unwraps every `w:customXml` or `w:sdt` whose start and end tags both
lie inside the range, reject keeps them, and both drop the markers. A range
that encloses no container, or only one tag of one (cross structure), is
preserved unresolved. The docx-compare acceptor does not resolve it yet (#1471).

## [ECMA-PART1-17-13-5-5] Custom XML deletion range start

```yaml
edition: 5
part: 1
section: "17.13.5.5"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:customXmlDelRangeStart
verifiedBy: packages/docx-core/src/primitives/custom_xml_range_revisions.test.ts
```

`w:customXmlDelRangeStart` is resolved by docx-core `acceptChanges`/`rejectChanges`:
accept unwraps every `w:customXml` or `w:sdt` whose start and end tags both
lie inside the range, reject keeps them, and both drop the markers. A range
that encloses no container, or only one tag of one (cross structure), is
preserved unresolved. The docx-compare acceptor does not resolve it yet (#1471).

## [ECMA-PART1-17-13-5-6] Custom XML insertion range end

```yaml
edition: 5
part: 1
section: "17.13.5.6"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:customXmlInsRangeEnd
verifiedBy: packages/docx-core/src/primitives/custom_xml_range_revisions.test.ts
```

`w:customXmlInsRangeEnd` is resolved by docx-core `acceptChanges`/`rejectChanges`:
reject unwraps every `w:customXml` or `w:sdt` whose start and end tags both
lie inside the range, accept keeps them, and both drop the markers. A range
that encloses no container, or only one tag of one (cross structure), is
preserved unresolved. The docx-compare acceptor does not resolve it yet (#1471).

## [ECMA-PART1-17-13-5-7] Custom XML insertion range start

```yaml
edition: 5
part: 1
section: "17.13.5.7"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:customXmlInsRangeStart
verifiedBy: packages/docx-core/src/primitives/custom_xml_range_revisions.test.ts
```

`w:customXmlInsRangeStart` is resolved by docx-core `acceptChanges`/`rejectChanges`:
reject unwraps every `w:customXml` or `w:sdt` whose start and end tags both
lie inside the range, accept keeps them, and both drop the markers. A range
that encloses no container, or only one tag of one (cross structure), is
preserved unresolved. The docx-compare acceptor does not resolve it yet (#1471).

## [ECMA-PART1-17-13-5-8] Custom XML move-source range end

```yaml
edition: 5
part: 1
section: "17.13.5.8"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:customXmlMoveFromRangeEnd
verifiedBy: packages/docx-core/src/primitives/custom_xml_range_revisions.test.ts
```

`w:customXmlMoveFromRangeEnd` is resolved by docx-core `acceptChanges`/`rejectChanges`:
accept unwraps every `w:customXml` or `w:sdt` whose start and end tags both
lie inside the range, reject keeps them, and both drop the markers. A range
that encloses no container, or only one tag of one (cross structure), is
preserved unresolved. The docx-compare acceptor does not resolve it yet (#1471).

## [ECMA-PART1-17-13-5-9] Custom XML move-source range start

```yaml
edition: 5
part: 1
section: "17.13.5.9"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:customXmlMoveFromRangeStart
verifiedBy: packages/docx-core/src/primitives/custom_xml_range_revisions.test.ts
```

`w:customXmlMoveFromRangeStart` is resolved by docx-core `acceptChanges`/`rejectChanges`:
accept unwraps every `w:customXml` or `w:sdt` whose start and end tags both
lie inside the range, reject keeps them, and both drop the markers. A range
that encloses no container, or only one tag of one (cross structure), is
preserved unresolved. The docx-compare acceptor does not resolve it yet (#1471).

## [ECMA-PART1-17-13-5-10] Custom XML move-destination range end

```yaml
edition: 5
part: 1
section: "17.13.5.10"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:customXmlMoveToRangeEnd
verifiedBy: packages/docx-core/src/primitives/custom_xml_range_revisions.test.ts
```

`w:customXmlMoveToRangeEnd` is resolved by docx-core `acceptChanges`/`rejectChanges`:
reject unwraps every `w:customXml` or `w:sdt` whose start and end tags both
lie inside the range, accept keeps them, and both drop the markers. A range
that encloses no container, or only one tag of one (cross structure), is
preserved unresolved. The docx-compare acceptor does not resolve it yet (#1471).

## [ECMA-PART1-17-13-5-11] Custom XML move-destination range start

```yaml
edition: 5
part: 1
section: "17.13.5.11"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:customXmlMoveToRangeStart
verifiedBy: packages/docx-core/src/primitives/custom_xml_range_revisions.test.ts
```

`w:customXmlMoveToRangeStart` is resolved by docx-core `acceptChanges`/`rejectChanges`:
reject unwraps every `w:customXml` or `w:sdt` whose start and end tags both
lie inside the range, accept keeps them, and both drop the markers. A range
that encloses no container, or only one tag of one (cross structure), is
preserved unresolved. The docx-compare acceptor does not resolve it yet (#1471).

## [ECMA-PART1-17-13-5-21] Move source paragraph (w:moveFrom)

```yaml
edition: 5
part: 1
section: "17.13.5.21"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:moveFrom
verifiedBy: packages/docx-core/src/primitives/accept_changes.ts; packages/docx-core/src/primitives/reject_changes.ts; packages/docx-core/src/integration/advanced-revision-classification.test.ts; packages/docx-release-verifier/src/xml.ts; packages/docx-release-verifier/src/paragraph-mark-projection.test.ts; packages/docx-compare/src/tagged/paragraphMoveReview.test.ts
```

This claim is bounded to the runtime and test evidence listed above.

## [ECMA-PART1-17-13-5-22] Move source run content (w:moveFrom)

```yaml
edition: 5
part: 1
section: "17.13.5.22"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:moveFrom
verifiedBy: packages/docx-core/src/integration/advanced-revision-classification.test.ts; packages/docx-compare/src/tagged/paragraphMoveReview.test.ts
```

Run-level move-source content is emitted and resolved in the bounded comparison
surface. Pair identity and arbitrary nested move semantics are not claimed.

## [ECMA-PART1-17-13-5-23] Move source range end

```yaml
edition: 5
part: 1
section: "17.13.5.23"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:moveFromRangeEnd
verifiedBy: packages/docx-core/src/integration/advanced-revision-classification.test.ts; packages/docx-compare/src/tagged/taggedTreeConstruction.test.ts
```

The engine coalesces generated source markers to one pair per logical move.
The compiled fixed-story checker requires each end to close the currently open
source range with the same unique id. Individual `w:moveFrom` revision ids are
not associated with range ids.

## [ECMA-PART1-17-13-5-24] Move source range start

```yaml
edition: 5
part: 1
section: "17.13.5.24"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:moveFromRangeStart
verifiedBy: packages/docx-core/src/integration/advanced-revision-classification.test.ts; packages/docx-compare/src/tagged/taggedTreeConstruction.test.ts
```

The engine emits one source start per logical move. In both the Strict and
Transitional schemas, `w:id` is an `ST_DecimalNumber` and the required `w:name`
is an `ST_String`, which permits the empty string. The compiled fixed-story
checker applies a stronger SafeDocX verifier policy: names must be non-empty,
source ids and names must be unique, and a destination identity with the same
name must exist. Non-empty `w:name` is not attributed to ECMA-376.

## [ECMA-PART1-17-13-5-25] Move destination run content (w:moveTo)

```yaml
edition: 5
part: 1
section: "17.13.5.25"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:moveTo
verifiedBy: packages/docx-core/src/integration/advanced-revision-classification.test.ts; packages/docx-compare/src/tagged/paragraphMoveReview.test.ts
```

Run-level move-destination content is emitted and resolved in the bounded
comparison surface. Complete pair semantics are not claimed.

## [ECMA-PART1-17-13-5-26] Move destination paragraph (w:moveTo)

```yaml
edition: 5
part: 1
section: "17.13.5.26"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:moveTo
verifiedBy: packages/docx-core/src/integration/advanced-revision-classification.test.ts; packages/docx-release-verifier/src/xml.ts; packages/docx-release-verifier/src/paragraph-mark-projection.test.ts; packages/docx-compare/src/tagged/paragraphMoveReview.test.ts
```

Paragraph-level move-destination content has the same bounded support and
pairing caveat as run-level content.

## [ECMA-PART1-17-13-5-27] Move destination range end

```yaml
edition: 5
part: 1
section: "17.13.5.27"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:moveToRangeEnd
verifiedBy: packages/docx-core/src/integration/advanced-revision-classification.test.ts; packages/docx-compare/src/tagged/taggedTreeConstruction.test.ts
```

The engine coalesces generated destination markers to one pair per logical move.
The compiled fixed-story checker requires each end to close the currently open
destination range with the same unique id. Individual `w:moveTo` revision ids
are not associated with range ids.

## [ECMA-PART1-17-13-5-28] Move destination range start

```yaml
edition: 5
part: 1
section: "17.13.5.28"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:moveToRangeStart
verifiedBy: packages/docx-core/src/integration/advanced-revision-classification.test.ts; packages/docx-compare/src/tagged/taggedTreeConstruction.test.ts
```

The engine emits one destination start per logical move. In both the Strict and
Transitional schemas, `w:id` is an `ST_DecimalNumber` and the required `w:name`
is an `ST_String`, which permits the empty string. The compiled fixed-story
checker applies a stronger SafeDocX verifier policy: names must be non-empty,
destination ids and names must be unique, and a source identity with the same
name must exist. Non-empty `w:name` is not attributed to ECMA-376.

## [ECMA-PART1-17-13-5-29] Paragraph-property revisions (w:pPrChange)

```yaml
edition: 5
part: 1
section: "17.13.5.29"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:pPrChange
verifiedBy: packages/docx-core/src/primitives/accept_changes.ts; packages/docx-core/src/primitives/reject_changes.ts; packages/docx-core/src/integration/advanced-revision-classification.test.ts
```

safe-docx emits bounded `w:pPrChange` snapshots for supported paragraph-layout
mutations and consumes existing records through accept/reject. This does not
claim complete paragraph formatting or computed style semantics.

## [ECMA-PART1-17-13-5-30] Paragraph-mark run-property revisions (w:rPrChange)

```yaml
edition: 5
part: 1
section: "17.13.5.30"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:rPrChange
verifiedBy: packages/docx-core/src/revisions/emit.ts; packages/docx-core/src/primitives/accept_changes.ts; packages/docx-core/src/primitives/reject_changes.ts; packages/docx-core/src/integration/advanced-revision-classification.test.ts
```

This claim is bounded to the runtime and test evidence listed above.

## [ECMA-PART1-17-13-5-31] Run-property revisions (w:rPrChange)

```yaml
edition: 5
part: 1
section: "17.13.5.31"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:rPrChange
verifiedBy: packages/docx-core/src/revisions/emit.ts; packages/docx-core/src/primitives/accept_changes.ts; packages/docx-core/src/primitives/reject_changes.ts; packages/docx-core/src/primitives/text.ts; packages/docx-core/src/integration/advanced-revision-classification.test.ts; packages/docx-core/test-primitives/text.test.ts; packages/docx-markdoc/src/retained-format.test.ts
```

safe-docx emits bounded run-formatting snapshots and consumes existing
`w:rPrChange` records. It does not claim complete run-property semantics.

## [ECMA-PART1-17-13-5-32] Section-property revisions (w:sectPrChange)

```yaml
edition: 5
part: 1
section: "17.13.5.32"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:sectPrChange
verifiedBy: packages/docx-core/src/revisions/emit.ts; packages/docx-core/src/primitives/sections.ts; packages/docx-core/src/primitives/accept_changes.ts; packages/docx-core/src/primitives/reject_changes.ts; packages/docx-core/src/primitives/sections.test.ts; packages/docx-core/src/primitives/sections_insert_break.test.ts; packages/docx-core/src/integration/advanced-revision-classification.test.ts; packages/docx-core/src/integration/canonical-emission-regression.test.ts; packages/docx-mcp/src/integration/canonical-emission-mcp.test.ts; packages/docx-mcp/src/tools/insert_section_break.test.ts
```

This claim is bounded to the runtime and test evidence listed above.

## [ECMA-PART1-17-13-5-33] Table-grid revisions (w:tblGridChange)

```yaml
edition: 5
part: 1
section: "17.13.5.33"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tblGridChange
verifiedBy: packages/docx-compare/src/tagged/taggedTreeConstruction.ts; packages/docx-compare/src/tagged/tableGridComparison.test.ts; packages/docx-core/src/primitives/table_cell_revisions.ts; packages/docx-core/src/primitives/accept_changes.ts; packages/docx-core/src/primitives/reject_changes.ts; packages/docx-core/src/primitives/table_cell_revisions.test.ts; packages/docx-compare/src/tagged/trackChangesAcceptorAst.ts; packages/docx-compare/src/tagged/tableLevelRevisionAcceptor.test.ts; packages/docx-compare/src/tagged/tableTopologyFootprint.test.ts; packages/docx-compare/src/tagged/tableLevelProperties.ts; packages/docx-compare/src/tagged/tableLevelPropertyComparison.test.ts
```

The comparison's projection acceptor (`acceptAllChanges`/`rejectAllChanges` in
`@usejunior/docx-compare`) resolves `w:tblGridChange`: accept keeps the live
grid, reject restores the snapshot's `w:gridCol` list. Comparison never
diffs `w:tblGrid` child by child: it keeps a pending `w:tblGridChange` that
only the original carries and drops one only the revised document carries.
Comparison emits `w:tblGridChange` for changed column widths or counts, with
Word-compatible table/row companions and id-only grid revision metadata. Rows
whose layout changes are replaced whole. Native accept/reject resolve the same
grid snapshots. Geometry remains tracked when optional formatting is ignored.

## [ECMA-PART1-17-13-5-34] Table-property revisions (w:tblPrChange)

```yaml
edition: 5
part: 1
section: "17.13.5.34"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tblPrChange
verifiedBy: packages/docx-core/src/primitives/accept_changes.ts; packages/docx-core/src/primitives/reject_changes.ts; packages/docx-core/src/integration/advanced-revision-classification.test.ts; packages/docx-compare/src/tagged/trackChangesAcceptorAst.ts; packages/docx-compare/src/tagged/tableLevelRevisionAcceptor.test.ts; packages/docx-compare/src/tagged/tableLevelProperties.ts; packages/docx-compare/src/tagged/tableLevelPropertyComparison.test.ts
```

Comparison emits `w:tblPrChange` for a changed `w:tblPr` (for example
`w:tblStyle` or `w:tblBorders`), with the original properties as its
snapshot, and never places `w:ins`/`w:del` among the children of `w:tblPr`.
This claim is bounded to the runtime and test evidence listed above.

## [ECMA-PART1-17-13-5-35] Table-property-exception revisions (w:tblPrExChange)

```yaml
edition: 5
part: 1
section: "17.13.5.35"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tblPrExChange
verifiedBy: packages/docx-compare/src/tagged/tableGridComparison.test.ts; packages/docx-core/src/primitives/table_cell_revisions.ts; packages/docx-core/src/primitives/accept_changes.ts; packages/docx-core/src/primitives/reject_changes.ts; packages/docx-core/src/primitives/table_cell_revisions.test.ts; packages/docx-compare/src/tagged/trackChangesAcceptorAst.ts; packages/docx-compare/src/tagged/tableLevelRevisionAcceptor.test.ts; packages/docx-compare/src/tagged/tableLevelProperties.ts; packages/docx-compare/src/tagged/tableLevelPropertyComparison.test.ts
```

The comparison's projection acceptor (`acceptAllChanges`/`rejectAllChanges` in
`@usejunior/docx-compare`) resolves `w:tblPrExChange`: accept keeps the live
exceptions, reject restores the snapshot's `w:tblPrEx` content. Comparison
emits `w:tblPrExChange` for a changed row `w:tblPrEx`, and on every row of a
table whose published table properties or grid gains revision history (Word
shows a table/grid property revision through a row-level `w:tblPrExChange`).
docx-core's native accept/reject also resolve these snapshots and remove empty row exceptions.

Across the targeted Part 1 §17.4, §17.7, and §17.9 generation subset,
safe-docx validates its documented API-supported enum and safe-integer subset,
duplicate declarations, table-grid arithmetic, and style/numbering references
before emission, then preserves the authored parts through package load/save.
The XML Schema integer domains can exceed JavaScript's exact-number range;
numeric claims therefore stop at `Number.MIN_SAFE_INTEGER` and
`Number.MAX_SAFE_INTEGER`. For every table, numbering, and style enum validated
by this surface, the full lexical domain is pinned to the vendored transitional
XSD. Schema-valid values outside the API subset, such as `ST_Border=thick`,
`ST_VerticalJc=both`, `ST_NumberFormat=ordinal`, wave underlining, `auto` run
color, and table/numbering style types, are reported as unsupported API
features rather than schema-invalid XML. Values absent from the applicable XSD
domain are reported as invalid. These
claims do not cover Word's
table layout algorithm or pagination, numbering rendering or complete
override/counter behavior, style cascade or latent-style semantics,
theme/font resolution, rendering, or tracked table-topology and
property-revision records. Preservation does not imply semantic
interpretation of unknown third-party markup.

## [ECMA-PART1-17-13-5-36] Table-cell-property revisions (w:tcPrChange)

```yaml
edition: 5
part: 1
section: "17.13.5.36"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tcPrChange
verifiedBy: packages/docx-core/src/revisions/emit.ts; packages/docx-core/src/primitives/accept_changes.ts; packages/docx-core/src/primitives/reject_changes.ts; packages/docx-core/src/integration/advanced-revision-classification.test.ts
```

This claim is bounded to the runtime and test evidence listed above.

## [ECMA-PART1-17-13-5-37] Table-row-property revisions (w:trPrChange)

```yaml
edition: 5
part: 1
section: "17.13.5.37"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:trPrChange
verifiedBy: packages/docx-compare/src/tagged/tableLevelProperties.ts; packages/docx-compare/src/tagged/tableGridComparison.test.ts; packages/docx-core/src/revisions/emit.ts; packages/docx-core/src/primitives/accept_changes.ts; packages/docx-core/src/primitives/reject_changes.ts; packages/docx-core/src/integration/advanced-revision-classification.test.ts
```

This claim is bounded to the runtime and test evidence listed above.

## [ECMA-PART1-17-3-3-30] Symbol character run content (w:sym)

```yaml
edition: 5
part: 1
section: "17.3.3.30"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#type:CT_Sym
verifiedBy: packages/docx-core/src/primitives/symbol_run_content.ts; packages/docx-compare/src/fieldComparisonSemantics.ts; packages/docx-compare/src/tagged/trackChangesAcceptorAst.ts; packages/docx-core/src/primitives/symbol_run_content.test.ts; packages/docx-compare/src/symbolCharacterProjection.test.ts
```

Part 1 §17.3.3.30 defines `w:sym` as run content that specifies a single
character by font (`@w:font`) and codepoint (`@w:char`), rather than by
character data. safe-docx's comparison text projections resolve `@w:char` to
that codepoint, so a symbol glyph contributes the same characters whether it is
spelled as `w:sym` or written literally inside `w:t` under a symbol font, and a
document that lost a symbol no longer projects identically to one that kept it.
`@w:font` is deliberately excluded from the projected value: these are text
projections, which exclude `w:rFonts` as well, and including it would make the
two legal spellings of one glyph unequal by construction. A change confined to
`@w:font` is therefore outside this claim, as are rendering, font substitution,
and any mapping between a symbol font's private-use codepoints and Unicode
characters with the same appearance.

## [ECMA-PART1-17-3-3-32] Tab character run content (w:tab)

```yaml
edition: 5
part: 1
section: "17.3.3.32"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:tab
verifiedBy: packages/docx-compare/src/fieldComparisonSemantics.ts; packages/docx-compare/src/tagged/trackChangesAcceptorAst.ts; packages/docx-compare/src/tagged/pipeline.ts; packages/docx-compare/src/tagged/taggedTreeSerializer.ts; packages/docx-compare/src/tagged/publicationGateLayoutTopology.test.ts; packages/docx-markdoc/src/create/theme.ts; packages/docx-markdoc/src/create/readback.ts; packages/docx-markdoc/src/create/paragraph-tab-stops.test.ts
```

Part 1 §17.3.3.32 defines run-content `w:tab` as a tab character. The tagged
publication gate projects it to U+0009, the character a literal tab inside
`w:t` also projects to, and compares with a normalization that keeps tabs
rather than folding them into spaces, so a comparison output that drops or adds
a tab fails `acceptText` and `rejectText`. `w:tab` inside `w:pPr/w:tabs` is a
tab-stop definition, not a character, and projects nothing. When a run's text
is unchanged and only its tabs differ, the serializer redlines each added or
removed tab at its own text offset rather than carrying the revised tabs into
both projections.
The claim is bounded to the comparison publication gate's text projection: it says a dropped or
added element changes the projection, not how the character is laid out or rendered.

`docx-markdoc create` writes each TAB character of a `{% paragraph-layout %}`
paragraph as a `w:tab` run, and its read-back reads it back as U+0009,
compared exactly with the source. Because a literal tab inside `w:t` reads
back as the same character, the layout comparison also counts the
paragraph's `w:tab` runs against the source's TABs.

## [ECMA-PART1-17-3-3-1] Break run content (w:br)

```yaml
edition: 5
part: 1
section: "17.3.3.1"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:br
verifiedBy: packages/docx-compare/src/fieldComparisonSemantics.ts; packages/docx-compare/src/tagged/trackChangesAcceptorAst.ts; packages/docx-compare/src/tagged/pipeline.ts; packages/docx-compare/src/tagged/publicationGateLayoutTopology.test.ts
```

Part 1 §17.3.3.1 defines `w:br` as a break whose behaviour depends on its
`@w:type`. The publication gate projects a text-wrapping break (the default
type) to U+000B, a page break to U+000C and a column break to U+000E, so a
dropped or added break, or a line break turned into a page break, fails the
text checks. `@w:clear` only governs where text restarts around floating
objects and is outside the projected identity.
The claim is bounded to the comparison publication gate's text projection: it says a dropped or
added element changes the projection, not how the character is laid out or rendered.

## [ECMA-PART1-17-3-3-4] Carriage return run content (w:cr)

```yaml
edition: 5
part: 1
section: "17.3.3.4"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:cr
verifiedBy: packages/docx-compare/src/fieldComparisonSemantics.ts; packages/docx-compare/src/tagged/trackChangesAcceptorAst.ts; packages/docx-compare/src/tagged/pipeline.ts; packages/docx-compare/src/tagged/publicationGateLayoutTopology.test.ts
```

Part 1 §17.3.3.4 defines `w:cr` as behaving identically to a `w:br` with no
type and no clear attributes. The publication gate therefore projects it to the
same U+000B as a text-wrapping break: dropping or adding it fails the text
checks, and re-spelling it as `w:br` does not.
The claim is bounded to the comparison publication gate's text projection: it says a dropped or
added element changes the projection, not how the character is laid out or rendered.

## [ECMA-PART1-17-3-3-13] Position of last calculated page break (w:lastRenderedPageBreak)

```yaml
edition: 5
part: 1
section: "17.3.3.13"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:lastRenderedPageBreak
verifiedBy: packages/docx-compare/src/tagged/wordSaveMarkers.ts; packages/docx-compare/src/tagged/pipeline-word-save-markers.test.ts
```

Part 1 §17.3.3.13 defines `w:lastRenderedPageBreak` as the position where a
page ended when an application that paginates last saved the document. It
records a past layout and breaks no page itself, so the comparison treats it
as it treats a proofing anchor (§17.13.8.1): it never makes, splits or counts
as a tracked change, and a paragraph both documents have keeps only the
revised document's page positions.

## [ECMA-PART1-17-3-3-18] Non-breaking hyphen run content (w:noBreakHyphen)

```yaml
edition: 5
part: 1
section: "17.3.3.18"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:noBreakHyphen
verifiedBy: packages/docx-compare/src/fieldComparisonSemantics.ts; packages/docx-compare/src/tagged/trackChangesAcceptorAst.ts; packages/docx-compare/src/tagged/pipeline.ts; packages/docx-compare/src/tagged/publicationGateLayoutTopology.test.ts
```

Part 1 §17.3.3.18 defines `w:noBreakHyphen` as a hyphen that is not a line
breaking position. The publication gate projects it to U+2011 NON-BREAKING
HYPHEN, so a dropped or added non-breaking hyphen fails the text checks and the
literal U+2011 spelling inside `w:t` compares equal to the element.
The claim is bounded to the comparison publication gate's text projection: it says a dropped or
added element changes the projection, not how the character is laid out or rendered.

## [ECMA-PART1-17-3-3-29] Optional hyphen run content (w:softHyphen)

```yaml
edition: 5
part: 1
section: "17.3.3.29"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:softHyphen
verifiedBy: packages/docx-compare/src/fieldComparisonSemantics.ts; packages/docx-compare/src/tagged/trackChangesAcceptorAst.ts; packages/docx-compare/src/tagged/pipeline.ts; packages/docx-compare/src/tagged/publicationGateLayoutTopology.test.ts
```

Part 1 §17.3.3.29 defines `w:softHyphen` as an optional hyphen that is shown
only when it breaks the line. The publication gate projects it to U+00AD SOFT
HYPHEN, so a dropped or added optional hyphen fails the text checks and the
literal U+00AD spelling inside `w:t` compares equal to the element.
The claim is bounded to the comparison publication gate's text projection: it says a dropped or
added element changes the projection, not how the character is laid out or rendered.

## [ECMA-PART1-2-1] Document conformance class (WML Strict) refused at load

```yaml
edition: 5
part: 1
section: "2.1"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/strict/wml.xsd#element:document
verifiedBy: packages/docx-core/src/primitives/conformance.ts; packages/docx-core/test-primitives/conformance_gate.test.ts; packages/docx-compare/src/tagged/conformanceGate.test.ts
```

Part 1 §2.1 defines the document conformance class Office Open XML Strict
("WML Strict" for the Wordprocessing category): every part is valid against the
Strict schemas, whose WordprocessingML namespace is
`http://purl.oclc.org/ooxml/wordprocessingml/main`. safe-docx consumes WML
Transitional packages only. A package whose main document root element is in
the Strict namespace is refused at load, and at either comparison input, with
`UnsupportedConformanceClassError` (code `UNSUPPORTED_CONFORMANCE_CLASS`) that
names the conformance class, instead of being read as an empty document. This
entry claims detection and refusal of the Strict class; it does not claim Strict
consumption or conversion.

## [ECMA-PART1-17-13-5-1] Table cell deletion (w:cellDel)

```yaml
edition: 5
part: 1
section: "17.13.5.1"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:cellDel
verifiedBy: packages/docx-core/src/primitives/table_cell_revisions.ts; packages/docx-core/src/primitives/accept_changes.ts; packages/docx-core/src/primitives/reject_changes.ts; packages/docx-core/src/primitives/table_cell_revisions.test.ts; packages/docx-core/src/integration/advanced-revision-classification.test.ts
```

Accept removes a deleted cell and transfers its width and grid slots to its preceding neighbour (following for a first cell). Reject keeps the cell and drops the marker. Unused grid boundaries collapse.

## [ECMA-PART1-17-13-5-2] Table cell insertion (w:cellIns)

```yaml
edition: 5
part: 1
section: "17.13.5.2"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:cellIns
verifiedBy: packages/docx-core/src/primitives/table_cell_revisions.ts; packages/docx-core/src/primitives/accept_changes.ts; packages/docx-core/src/primitives/reject_changes.ts; packages/docx-core/src/primitives/table_cell_revisions.test.ts; packages/docx-core/src/integration/advanced-revision-classification.test.ts
```

Accept keeps an inserted cell and drops the marker. Reject removes it with the same width and grid-slot transfer as an accepted cell deletion.

## [ECMA-PART1-17-13-5-3] Vertically merged or split table cells (w:cellMerge)

```yaml
edition: 5
part: 1
section: "17.13.5.3"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/wml.xsd#element:cellMerge
verifiedBy: packages/docx-core/src/primitives/table_cell_revisions.ts; packages/docx-core/src/primitives/accept_changes.ts; packages/docx-core/src/primitives/reject_changes.ts; packages/docx-core/src/primitives/table_cell_revisions.test.ts; packages/docx-core/src/integration/advanced-revision-classification.test.ts
```

Accept selects `vMerge`; reject selects `vMergeOrig`. The annotation values map to live vertical-merge states; an absent state removes the merge.

## [ECMA-PART1-22-1-2-87] Office Math run (m:r) keeps m:rPr before w:rPr

```yaml
edition: 5
part: 1
section: "22.1.2.87"
url: https://ecma-international.org/publications-and-standards/standards/ecma-376/
schemaRef: spec-compliance/ecma-376/schemas/transitional/shared-math.xsd#type:CT_R
verifiedBy: packages/docx-compare/src/tagged/taggedTreeConstruction.ts; packages/docx-compare/src/tagged/taggedTreeSerializer.ts; packages/docx-compare/src/tagged/mathRunPropertyOrder.test.ts
```

Part 1 §22.1.2.87 defines `m:r` as a run of mathematical text. Its CT_R content
model (§A.6.1) is a sequence: the math run properties `m:rPr`, then the
WordprocessingML run properties `w:EG_RPr`, then the run content. `m:r` shares
the local name `r` with `w:r`, so the comparator tells the two apart by
namespace. It preserves `m:rPr` before `w:rPr` in correctly ordered input,
in changed and unchanged equations alike, instead of hoisting `w:rPr` first
as it does for a WordprocessingML run.

## Non-Goals

Sections explicitly **out of scope** for safe-docx. Each entry below carries the
same spec section and vendored-schema binding as a targeted section, so "we do
not target this" is a first-class, reviewable statement rather than silence.

Beyond the enumerated sections, safe-docx rejects Word template packages
(`.dotx`) and makes no rendering, layout, pagination, or
cross-editor-fidelity guarantees. (From-scratch generation, formerly a
non-goal, ships in `packages/docx-core/src/generation/` under the
`docx-generation` capability.) Those boundaries have no single ECMA-376
section; they are described under
[“What Safe Docx Is Not Optimized For”](/README.md#what-safe-docx-is-not-optimized-for)
in the root README.

This claim is bounded to the runtime and test evidence listed above.

This claim is bounded to the runtime and test evidence listed above.

This claim is bounded to the runtime and test evidence listed above.

Within Part 1 §17.3, safe-docx targets the direct-formatting properties exposed
by `ParagraphSpec` and `RunProps`: paragraph style references, keep controls,
page breaks, tabs, spacing, indentation, alignment, fonts, bold/italic/caps,
color, size, highlight, and underline. The shared builders emit that bounded
subset in `CT_PPr` sequence order and emits each supported `CT_RPr` direct
property at most once. Runtime validation rejects values outside the exposed
enum and numeric domains before emission, and ordinary load/save preserves the
authored XML. This does not claim
support for every §17.3 property, Word rendering or layout, theme/font
resolution, style inheritance or cascade, computed formatting equivalence, or
semantic comparison of formatting across document versions. Property revision
records are limited to the separately enumerated §17.13.5 behavior; wrappers do
not broaden this §17.3 claim.

A source `@conformance` JSDoc tag that points at one of these Non-Goal IDs fails
the citation lint. For a deliberate divergence *inside a targeted section*, use
`@conformance-gap` with a reason instead.

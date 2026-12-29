# `@usejunior/docx-markdoc`

Brownfield DOCX authoring as readable clean document states over a hash-pinned
Word source. The redline is deterministic derived output, not canonical input.
This package's Markdoc syntax and transient comparison-attribution machinery
are intentionally kept out of the general-purpose `@usejunior/docx-core`
package.

The package is pre-1.0, so a 0.x release can make a breaking change to the
Markdoc syntax, the CLI or the API; the
[changelog](https://github.com/UseJunior/safe-docx/blob/main/CHANGELOG.md)
lists it as breaking. A release can also refuse an input that an earlier
release accepted. How `compile` groups a change into insertions and deletions
in the redline can differ between releases; the Reject All and Accept All
checks described below apply to whichever grouping it writes.

Install it from npm and inspect the complete CLI surface with:

```bash
npm install @usejunior/docx-markdoc
npx docx-markdoc --help
npx docx-markdoc create --help
```

`--help` or `-h` on any subcommand prints its usage, arguments, options and
outputs and exits 0. `create --help` also lists every frontmatter key with its
values, the `{% section %}` attributes and the block and inline tags with their
attributes, read from the grammar the build enforces. A command line the CLI
cannot run (an unknown command or option, a missing or extra argument, an
option without its value, flags that cannot be combined) prints one
`ERROR CLI_USAGE: <message> Run 'docx-markdoc <command> --help' for usage.`
line to stderr and exits 1. A path that cannot be read or written prints one
`ERROR <code>: <message>` line, such as `ERROR ENOENT: …`. Neither prints a
stack trace unless `DEBUG` is set; an unexpected internal error still prints
its stack.

```markdoc
{% source sha256="..." paragraphs=2 /%}

{% change id="_bk_..." fingerprint="sha256:nfkc:..." style="Normal" edit="update-entity-name" format="inherit-source-paragraph" %}
{% before %}
The Old Name.
{% /before %}
{% after %}
The New Name.
{% /after %}
{% /change %}

{% rationale for="update-entity-name" visibility="internal" %}
Use the entity's current legal name.
{% /rationale %}
```

`edit=` names the edit; `id=` is the source paragraph's bookmark. A rationale's
`for=`, an annotation's `edit=`, a requirement's `satisfied-by=` and a
change-set's `edits=` refer to an edit by that name, so name what the edit does
(`add-cure-period`), not the kind of edit. The former spelling (`operation=`,
and `operations=` on `change-set`) was removed after its deprecation window; a
file that still uses it fails validation with `REMOVED_EDIT_ATTRIBUTE` naming
the replacement, so rename the attribute. Import emits only `edit=`.

Compilation verifies the clean before state against the pinned source, applies
the clean after state, and writes each edit into a second copy as native
tracked changes. Only a new table column is tracked by comparing the two whole
documents. It then proves reject-all equals source and accept-all equals
clean. Inline `ins`/`del` is available only as generated display/export syntax;
models and lawyers author familiar complete sentences.

## External-facing rationale comments

Rationale visibility is required. External-facing rationales become native
comments by default when complete comment identity is available; internal
rationales remain private metadata unless each CLI export uses the deliberately
alarming internal-comment capability. Missing, misspelled, or differently cased
visibility fails validation rather than guessing.

```markdoc
{% rationale for="update-entity-name" visibility="external-facing" %}
The revised name matches the synthetic review record.
{% /rationale %}
```

Canonical Markdoc can carry replayable revision and comment identity. One build
date governs both revisions and comments; omit it to use one UTC instant captured
at compile time, or pin it for reproducible fixtures:

```markdoc
{% compilation
   revision-author="Revision Author"
   comment-author="External Reviewer"
   comment-initials="ER"
   build-date="2026-08-16T14:30:00.000Z"
   external-comments="include"
/%}
```

The CLI can perform the whole workflow without a JavaScript wrapper:

```bash
# Preserve the caller's original and create the bookmark-anchored source plus
# the initial readable revision file. Pandoc is not involved.
docx-markdoc import source.docx anchored.docx revision.mdoc

# Optional fast lint/editor/CI feedback. Compile runs this same validation
# automatically before it mutates or compares any document. (A creation
# source for `create` is linted with `validate --create`; see below.)
docx-markdoc validate revision.mdoc

# Compile the edited revision file. External-facing rationales are included by
# default and the filename and CLI output warn when comments are present.
docx-markdoc compile anchored.docx revision.mdoc output/

# Suppress external-facing comments even if the Markdoc requests them. The CLI
# override wins and warns that external rationales were present but omitted.
docx-markdoc compile anchored.docx revision.mdoc output/ --no-external-comments
```

Tracked replacements use bounded readable-whitespace grouping by default and
there is no grouping selector. It may copy only identical ordinary U+0020 bridge runs into
both sides of adjacent replacement fragments. It never absorbs common words,
punctuation, tabs, line breaks, protected structure, or incompatible formatting.
The verification certificate records the fixed policy and default provenance,
grouped-chain count, and copied-space-token count. The exact-token minimal hunk
set is still validated before grouping; callers using the short-lived old
`revision-grouping` declaration, `revisionGrouping` API option, or
`--revision-grouping` flag must remove it. The exported
`RevisionGroupingPolicy` and `RevisionGroupingSource` types were also removed;
certificate consumers can use the fixed literal fields in
`RevisionGroupingReport`.

Every CLI output path must be new, including import, edit export, and comment
conversion paths. Existing files and symlinks are refused. Compilation reserves
all output files before writing and removes files created by that invocation if
a handled error occurs. Separate paths are not a crash-atomic transaction: a
process or machine crash can leave partial files. Use a new output directory for
each build and check the command exit status before consuming its artifacts.

An explicit `before` state must exactly match the pinned source paragraph;
compilation rejects a false or empty state instead of silently correcting it.
Legacy `replace-source` and `delete-source` syntax omits that state, so compile
it against the pinned DOCX before calling `exportEditPairs(result.ir)`.
Standalone `export-edits` refuses unresolved source-only edits.

Operative text must use plain text or the declared `run-format` syntax.
Markdown links, emphasis, and arbitrary nested tags are rejected instead of
silently losing their meaning. Paragraph changes use one before/after text
block. Insertions may contain multiple paragraphs separated by blank lines;
those boundaries are preserved in the DOCX. Write a state on one line, as
`{% after %}Text.{% /after %}`, or put its opening and closing tags on their
own lines. Both give the same edit. Use the second form for a state of several
paragraphs, or for text that ends in a backslash or shows a state tag. Text on
its tag's line is never read as a Markdown block, so `- item` is plain text
there and is rejected on its own line. Text beside a state block, outside its tags, is rejected with
`TEXT_OUTSIDE_STATE`. Rationale, requirement, and waiver
bodies likewise use one plain-text block; multiple Markdown blocks are rejected
rather than concatenated.

### Cross-references in imported documents

Import restores a Word cross-reference (a REF field to a bookmarked
paragraph) as an inline tag over the result Word last showed, in body
paragraphs, table cells, footnotes and comments:

```markdoc
See {% xref to="price-adjustment" %}Section 1.01(b)(i){% /xref %}.
The {% xref to="delivery-terms" show="text" %}Delivery Terms{% /xref %} section governs.
Under {% xref bookmark="_Ref201812345" number="paragraph" hyperlink=false %}(i){% /xref %}, …
```

` REF <name> \w \h ` is the full number, ` \n ` is `number="paragraph"`,
` \r ` is `number="relative"`, and no number switch is `show="text"`. A field without `\h` adds
`hyperlink=false`. The tag names its target with `to="id"` when the bookmark
is the one `create` writes for that id (hyphens turned into underscores),
and keeps the bookmark name with `bookmark="name"` otherwise, as for Word's
hidden `_Ref…` bookmarks. Both name the same field.

Compile writes each tag back as the source's field, with the same
instruction, bookmark and target. An edit may change the text around a
reference, including words typed right before or after it, but not the
reference itself, and compile does not refresh the field's result: Word does
that when it updates fields. Compile fails before writing anything with:

- `XREF_DRIFT`: a `{% para %}` or `before` state whose tags disagree with the
  source's fields (another target, another form, or a tag removed);
- `XREF_EDIT_UNSUPPORTED`: an `after` state that changes, adds or drops a
  reference, or uses `run-format` in a paragraph holding one, or an edit of
  a paragraph whose REF marker shares its run with text outside the field
  (Word writes each marker in a run of its own);
- `XREF_SOURCE_UNSUPPORTED`: an edit of a paragraph, or any rewrite of a
  footnote or comment, holding a REF field that import kept as text;
- `XREF_TARGET_MISSING`: a note's reference to no bookmarked paragraph, or an
  edit that deletes a paragraph a reference points at;
- `XREF_PROJECTION_FAILED`: output whose REF fields do not match the
  source's;
- `INVALID_MARKDOC` with `XREF_UNSUPPORTED_LOCATION`, for a tag in an
  inserted paragraph or a header or footer paragraph, or with
  `INVALID_CROSS_REFERENCE`, for a malformed tag.

A REF field the tag cannot carry stays text, as before:

- a switch other than one of `\w`, `\n` or `\r` and `\h`, such as `\p` or
  `\* MERGEFORMAT`;
- a bookmark that is missing, repeated, or marks no paragraph;
- a nested or unterminated field, or one with no result;
- a result that is empty or holds a tab, a tracked change or other
  non-text content.

`ImportResult.crossReferences` counts the restored fields and lists those
kept as text, with a reason, and the CLI prints a
`warning XREF_KEPT_AS_TEXT` line for each. An edit of a paragraph that holds
one fails with `XREF_SOURCE_UNSUPPORTED` rather than flattening the field.

`anchored.docx` differs from `source.docx` in content only where Safe DOCX had
to add stable `_bk_*` paragraph bookmarks; its ZIP entries also all carry one
fixed date, so importing the same `source.docx` again reproduces the same
`anchored.docx` and hash. The Markdoc hash and paragraph IDs target that
anchored copy, so later compilation is stateless and never needs an editing
session. The caller's original bytes remain untouched.

### Content controls in imported documents

A content control inside a paragraph (an inline `w:sdt`, such as a company
name bound to a custom XML part) imports as its text, and its paragraph is
editable. Compile treats the control as one unit it never changes: an edit
may change any text before or after it, including words typed right at its
edge, and the control's `w:sdtPr` (alias, tag, placeholder, data binding)
and content stay byte for byte in the clean and tracked documents. Text
typed at the control's edge goes outside it and takes the formatting of the
plain text beside it, never the control's (in a paragraph with no other text,
the paragraph mark's). The diff treats the control as one unit, so a word it
shares with the plain text beside it, or a repeat of its text nearby, does
not stop an edit to that plain text. When that sharing forces compile to
place each control itself, and a control's text repeats so often in the
paragraph that its placements exceed a fixed bound, compile refuses with
`FORMATTING_ALIGNMENT_TOO_COMPLEX`; make that edit in Word. A paragraph inserted after one
takes its run formatting from text outside the control too, so a paragraph
whose only text is in a control needs a `style-source` elsewhere, and a
`format-source` must name text outside every control. Block-level controls
around whole paragraphs, in the body or a table cell, work as before.

Compile, and `validate` with the anchored source, fail before writing
anything with `CONTENT_CONTROL_EDIT_UNSUPPORTED`, naming the control by its
alias and tag, for an edit that:

- changes the control's text or inserts inside it (reason `inside`);
- removes text on both sides of its edge (`crosses-edge`);
- deletes the paragraph that holds it (`delete-paragraph`);
- uses `retain-format` on text inside it (`retain-format`).

Tracking a new table column can rewrite a control's markup without changing what
it says (it drops an empty `w:t`, for example), even in a paragraph compile
never edited; where a tracked control holds the same text and revisions as
the source control, compile puts the source control back. The certificate
then checks, in order, and fails with `CONTENT_CONTROL_PROJECTION_FAILED`
otherwise: the clean document holds every control it keeps byte for byte;
in the tracked document, the live and inserted controls (the accept-all
view) match the clean document's byte for byte, and the live and deleted
controls (the reject-all view) match the source's, a live one byte for byte
and a deleted one, whose text is `w:delText`, by its `w:sdtPr` and text.
`delete-table-row` removes the controls in its row, so the
clean document drops them and the tracked document shows each one deleted
with its source properties and text. `insert-table-column` replaces whole
rows, so it shows their controls deleted and inserted, which satisfies both
views.

Change the text inside a control, or delete it, in Word.

A control nested inside another inline element (a tracked change, smart tag
or custom XML element) has no edge compile can write beside, so its
paragraph is read-only and an edit of it fails with
`CONTENT_CONTROL_EDIT_UNSUPPORTED` (reason `nested-content-control`). A
control in a paragraph with a cross-reference, a complex field (`w:fldChar`)
or a hyperlink keeps that paragraph read-only, as those structures already
do; a simple field (`w:fldSimple`) beside a control follows the same rules as
anywhere else.

`ImportResult.contentControls` lists each `protected` control (paragraph,
offsets in its text, text, alias, tag) and each `readOnly` paragraph with
its reason; the CLI prints a `note CONTENT_CONTROL_PROTECTED` or
`warning CONTENT_CONTROL_READ_ONLY` line for each.

## Existing headers and footers

Import also inventories each relationship-selected physical header or footer
once. Its opaque `story` ID represents the complete sorted set of section
selectors that share that part; it is not a package filename. Admitted ordinary
paragraphs receive anchors in the separate `anchored.docx` copy. For example:

```markdoc
{% story id="story-header-…" kind="header" bindings="0:default,1:default" fingerprint="sha256:…" paragraphs=1 readonly=0 /%}

{% change story="story-header-…" id="_bk_…" fingerprint="sha256:…" style="Header" edit="update-date" format="inherit-source-paragraph" %}
{% before %}Draft of September 17, 2026{% /before %}
{% after %}Draft of September 18, 2026{% /after %}
{% /change %}
```

Unsupported paragraphs remain visible, in physical story order, as non-operative
`readonly` blocks. Their text, ordinal, reason, and whole-paragraph fingerprint
are pinned to the source, but they have no Markdoc anchor:

```markdoc
{% readonly story="story-header-…" ordinal=0 fingerprint="sha256:…" reason="drawing" %}
Company logo
{% /readonly %}
```

The `story` attribute also works on `insert-before`, `insert-after`, and
`delete-source`; without it, those tags still target the main body. An edit to
a shared story affects every listed selector. The compiler requires the exact
imported binding closure and source fingerprint, rejects body/other-story
anchors, and certifies accept-all and reject-all text, formatting, scaffold,
relationships, bindings, and unresolved revisions for each edited story.
Existing physical table-cell paragraphs follow the same cell-boundary and
trailing-paragraph rules as body edits. Field results and instructions remain
preserved; ordinary text beside them can be edited.

This is bounded paragraph authoring, not header/footer creation or structural
editing. Markdoc cannot add, remove, rebind, or partly alias a story; change
section selectors, tables, drawings, fields, content controls, or nested text
boxes; or materialize Word comments on side-story edits. Header and footer
paragraphs containing relationship-backed or unsupported content, content
controls included, are read-only and have no operative Markdoc anchor (body
paragraphs with an inline content control are editable around it; see
[Content controls in imported documents](#content-controls-in-imported-documents)); an attempted edit on an existing anchor there reports
`UNSUPPORTED_STORY_CONTENT`. Unselected orphan parts remain untouched. Internal rationale
may still accompany an edit without becoming a Word comment.

## Template-backed greenfield forms

`compile-greenfield` creates a new clean form in an existing one-section house
style. The template supplies styles, page setup, package metadata, and any
already-wired headers or footers; the tag-free Markdoc supplies every body
paragraph. Template placeholder body content is discarded and is never treated
as a legal-text reject state, so this command emits `clean.docx` and
`verification.json` but no redline.

```bash
docx-markdoc compile-greenfield house-template.docx form.mdoc new-output/
docx-markdoc compile-greenfield house-template.docx form.mdoc new-output/ \
  --style-profile house-styles.json
```

The body grammar admits ATX headings and plain paragraphs only. Inline emphasis,
links, code, lists, tables, block quotes, thematic breaks, Markdoc tags, and
YAML frontmatter fail with an actionable diagnostic. HTML is never interpreted:
angle-bracket text remains literal and is XML-escaped. Literal form content
such as `Name: _____`, `A & B`, and `#not-a-heading` remains plain text. A line
containing only `_____` is parsed as a thematic break and is therefore refused;
put the blank beside a label instead.

Without a profile, body paragraphs resolve to `Normal` and headings to
`Heading1` through `Heading6`. A profile names existing style IDs explicitly:

```json
{
  "bodyStyleId": "HouseBody",
  "headingStyleIds": { "1": "HouseTitle", "2": "HouseSubhead" }
}
```

The compiler admits exactly one final direct body-level section-properties
element and no pre-existing revisions in the main document or selected revision
stories. It does not create missing header/footer relationships. Every package
part outside `word/document.xml` retains identical uncompressed bytes. The
certificate binds the exact template, Markdoc, optional profile, and output
hashes; records the resolved styles and body inventory; and inventories the
preserved section/story bindings and unchanged parts. Template document
properties and statistics are deliberately preserved and can therefore remain
stale in this first bounded version.

Internal rationale never becomes a comment merely because it is present in
Markdoc. Each internal-review export requires both the alarming capability and
an explicit separate path:

```bash
docx-markdoc compile anchored.docx revision.mdoc output/ \
  --dangerously-include-internal-comments \
  --internal-output review.docx
```

The actual filename is forced to end in `INTERNAL COMMENTS INCLUDED.docx`, even
when the requested basename must be truncated to fit the filesystem limit.

Each selected rationale becomes one native root Word comment around the
tracked edit attributable to its edit name. Insertions and replacements prefer
inserted text; deletion-only edits remain anchored to deleted tracked markup;
multi-paragraph edits receive one bounded range. Accept-all and reject-all keep
the comment components balanced, collapsing the range at the edit boundary
when its tracked anchor disappears.

## Delivery completeness

Exact DOCX replay and drafting completeness are separate claims. A required
drafting decision names the edit or edits that satisfy it:

```markdoc
{% requirement id="remove-obsolete-block" satisfied-by="remove-heading,remove-body" mode="all" %}
Remove the obsolete block without leaving a heading or signature remnant.
{% /requirement %}

{% change-set id="remove-obsolete-block" edits="remove-heading,remove-body" atomic=true /%}
{% assert id="obsolete-label-absent" kind="absent" text="OBSOLETE LABEL" /%}
```

An incomplete atomic change set fails before mutation, so its surviving members
cannot apply alone. An unsatisfied requirement or failed `present`/`absent`
assertion does not falsify a successful accept/reject projection; instead it
sets `draftCompletenessPassed` and `deliveryReady` to `false`. The aggregate
field `certificate.passed` is deliberately conservative and is true only when
`deliveryReady` is true. Exact accept/reject replay is reported solely by
`projectionPassed`. Consumers that previously treated `passed` as projection-
only evidence MUST migrate to `projectionPassed`; consumers gating publication
on `passed` remain fail-safe. The API may return diagnostic clean/redline
buffers for an incomplete draft, but they MUST NOT be published when `passed`
or `deliveryReady` is false. A projection failure still throws
`VERIFICATION_FAILED`; an incomplete draft returns its distinct completeness
report so callers can repair it.

A requirement may be waived only with an explicit authority and non-empty
human-supplied reason. The package records these values verbatim and does not
infer authority or create waivers:

```markdoc
{% waiver for="remove-obsolete-block" authority="reviewing-lawyer" %}
Expressly deferred to the next instrument.
{% /waiver %}
```

These tags describe general document-workflow invariants. They intentionally do
not encode document domains, clause types, parties, or legal conclusions.

Whole-paragraph changes keep both clean states explicit:

```markdoc
{% change id="_bk_..." fingerprint="..." style="Normal" edit="revise-provision" format="inherit-source-paragraph" %}
{% before %}The original paragraph.{% /before %}
{% after %}The complete revised paragraph.{% /after %}
{% /change %}
```

When one paragraph generates more than one independently formatted span, keep
the intent inline with the clean authored text:

```markdoc
{% after %}
Dates: {% run-format underline="single" highlight="yellow" %}____{% /run-format %}
and {% run-format underline="single" highlight="yellow" %}____{% /run-format %}.
{% /after %}
```

Inline spans are stored as exact revised-text offsets, so repeated text is not
resolved by search or occurrence counting. Each span must lie wholly within one
generated replacement hunk; unchanged, empty, nested, overlapping, and
cross-hunk scopes fail before document mutation.

`run-format` is intentionally limited to generated replacement text. To change
direct formatting on text retained from the source, wrap the exact common
occurrence with `retain-format`:

```markdoc
{% after %}Status: {% retain-format highlight="none" underline="single" %}Complete{% /retain-format %}{% /after %}
```

The retained-text vocabulary is closed: `highlight="yellow" | "none"` and
`underline="single" | "none"`; omission preserves the source property. Each
non-empty declaration must map wholly to common aligned text and one coalesced
source formatting class. Generated, deleted, mixed-format, nested, overlapping,
unknown, and deterministic no-op scopes fail before mutation. Authored offsets,
not substring search, distinguish repeated visible strings. `none` removes only
an admitted direct property; formatting supplied solely by a character style is
not silently overridden and therefore remains a deterministic no-op.

Retained formatting is supported by ordinary admitted paragraph edits,
including paragraphs in existing physical table cells. It does not broaden
table topology or cross fields, hyperlinks, embedded objects, text inside content controls,
or other unsupported run containers. Tracked output uses native `w:rPrChange`;
the certificate reports declared spans, changed properties, physical property
ranges, complete character coverage, exact interval text, the declared clean
property state, and any forbidden text-revision overlap. Any mismatch blocks
delivery with `NON_COMMON_RETAINED_SCOPE`.

Text replacement and deletion of an existing numbered paragraph preserve its
source `w:pPr`, including paragraph style, `w:numPr`, level, indentation, and
list identity. Inserting a numbered item requires an explicit existing
paragraph as the formatting source so the compiler never guesses between an
adjacent list level and a list terminator:

```markdoc
{% insert-after anchor="_bk_current_item" edit="add-item" style-source="_bk_current_item" %}
{% after %}The new numbered item.{% /after %}
{% /insert-after %}
```

This supports editing text within existing list topology; changing numbering
definitions, restarting a list, or changing list levels remains out of scope.

A deleted paragraph goes, unless Word needs one in its place: the only
paragraph of the body, a header, a footer or a content control, one after the
last table, one between two tables, and one that ends a section. That one stays
and is emptied, with its formatting.

Anchored text replacement, insertion, and deletion are supported inside an
existing table cell. Inserted paragraphs must inherit formatting from that same
physical cell—a nested table's cells are distinct from the enclosing cell—and
the compiler refuses any deletion set that would leave the cell without a
trailing direct paragraph. Replace the retained paragraph instead of
combining deletion and insertion when a cell contains only one paragraph.
Vertical-merge continuation cells remain non-editable because their content is
not independently visible. These paragraph operations preserve row, cell, grid,
and merge topology.

Simple rectangular body tables also admit whole-row insertion and deletion:

```markdoc
{% insert-table-rows anchor="_bk_inventory" position="after" edit="add-inventory" %}
{% row %}
{% cell text="Acme Manufacturing, Inc." /%}
{% cell text="Pending" /%}
{% /row %}
{% row %}
{% cell text="Bravo Holdings" /%}
{% cell text="Approved" /%}
{% /row %}
{% /insert-table-rows %}

{% delete-table-row anchor="_bk_obsolete" edit="remove-obsolete" /%}
```

Rows are inserted in authored order. `position="after"` chains each new row
after the preceding inserted row; `position="before"` keeps the source row as
the anchor. Cell text is an exact single-line string (including leading or
trailing spaces); tabs and line breaks are rejected. The compiler preflights
the entire structural batch and only admits the bounded docx-core rectangular
topology—no merged, nested, offset, wrapped, or final-row deletion cases. Its
certificate additionally proves source/reject and clean/accept table topology
and zero unresolved row revisions. This is a Markdoc/compiler adapter over the
public docx-core primitives; it does not add an MCP row-editing tool.
If inserted rows duplicate adjacent source rows exactly, the structural build
can still compile, but an attached rationale may be refused as ambiguous rather
than being placed on a potentially wrong physical duplicate. Omit that
rationale or make the authored row text distinguishable.

To add responses across an existing simple rectangular table, anchor a column
to any paragraph in that table and supply one `column-cell` per source row:

```markdoc
{% insert-table-column anchor="_bk_inventory" width-twips=1800 landscape=true edit="responses" %}
{% column-cell text="Response" /%}
{% column-cell %}
Reviewed with the team.

No further comments.
{% /column-cell %}
{% /insert-table-column %}
```

The default appends; `column-index=0` inserts before the first column and an
explicit zero-based index identifies any boundary up to the source column
count. Width is a positive integer in twips. Use `text=""` for an empty cell;
a body accepts plain paragraphs without inline formatting, lists or nested
tags. Each new cell inherits its neighbour's properties and the declared width.
Original cells retain their content and properties. The compiler certifies
both tracked projections against the source and clean table topology.

`landscape=true` rotates the containing section and swaps its explicit page
width and height; other sections are preserved. `clean.docx` has no revisions;
the redline tracks the layout change so Reject restores the original page
setup. Tables must be direct body children, without merges, offsets, nested
tables, wrapped rows/cells or pending revisions. One column edit per table is
allowed per compilation; a row edit cannot target that same table. These
requests fail before any output is published. Column edits cannot be exported
as paragraph revision pairs. Selected column rationales are refused when the
whole-row comparison representation cannot provide an exact comment range;
omit that rationale rather than attaching it to an unrelated revision.

Mixed-format paragraphs are edited surgically: unchanged spans retain their
source runs, and a replacement inherits the one formatting class occupied by
the deleted source span. When an insertion lands exactly between incompatible
formats but the same text can be inserted one space away inside one run (for
example `reserves up to [Number]`, where ` up to` fits before the space), that
offset is used, provided every such offset inherits the same formatting and
no bookmark or comment range is crossed. Otherwise, and whenever a
replacement crosses formats, compilation fails closed. The
author may resolve that ambiguity by naming one unique source substring:

```markdoc
{% change id="_bk_..." fingerprint="..." style="Normal" edit="revise-defined-term" format="inherit-source-paragraph" format-source="Defined Term" %}
{% before %}The Defined Term applies.{% /before %}
{% after %}The Revised Term applies.{% /after %}
{% /change %}
```

`format-source` is formatting-only and document-domain-neutral. It must match
exactly once and occupy one coalesced formatting class; it does not change the
before/after text or relax source verification. Deleting a mixed-format
paragraph requires no formatting choice and therefore remains admitted.

Verification separately checks semantic formatting fidelity from the pinned
source to reject-all and from clean output to accept-all. Both checks tolerate
harmless run fragmentation, include at most eight property-level divergences in
the certificate, and gate projection and delivery success. They do not infer
that new text should be formatted merely because it resembles a blank, date,
signature line, or other domain convention.
The same attribute applies to `insert-before` and `insert-after` when their
anchor or `style-source` paragraph has mixed character formatting; without it,
such an insertion fails closed rather than choosing the longest source run.

Insertions consume their formatting donors before source edits are applied,
while keeping the relative order of insertion declarations. An insertion cannot
use a paragraph deleted by the same compilation as its anchor or style donor;
preflight rejects that dependency with `CONFLICTING_INSERT_DEPENDENCY`.

`format-source` only selects the inherited source template. It never authors
new formatting. One generated replacement hunk may instead declare an explicit
additive overlay using the closed `underline="single"` and
`highlight="yellow"` vocabulary:

```markdoc
{% change id="_bk_..." fingerprint="..." style="Normal" edit="blank-date" format="inherit-source-paragraph" underline="single" highlight="yellow" %}
{% before %}2026-08-12{% /before %}
{% after %}________________{% /after %}
{% /change %}
```

Only the generated replacement receives those direct properties. All
undeclared properties remain inherited from the selected source run. A
run-format declaration is rejected before mutation if its edit produces
zero or multiple generated text hunks; split the work into separate
source-anchored edits instead. An inserted paragraph is one zero-width
source hunk and may use the same overlay.

The canonical Markdoc is compact. `inspectMarkdocSource` generates normalized
formatting detail for selected paragraphs when an edit needs it. With no IDs it
returns the full document; with `paragraphIds` it returns only those anchors.
Adjacent physical Word runs with identical direct run properties are coalesced,
while `start`, `end`, `paragraphPropertySha256`, `runPropertySha256`, and
`sourceRunCount` keep
the readable view tied to the source formatting without copying raw OOXML into
canonical Markdoc. Inspection output is diagnostic and cannot be compiled.

## Structural diagnostics

When an anchored source is available, `validateMarkdocAgainstSource` and
compile preflight run the same deterministic validators used by DOCX insertion
tools. Diagnostics have stable codes, severity, operation/anchor identity,
structural evidence, and a corrective anchor when one is unambiguous.

The registry detects parent/child slicing, list-level mismatch, foreign
numbering inserted into a continuous list, and incomplete bonded paragraph
pairs. Parent/child slicing is checked for both `BEFORE` and `AFTER`
placement. A run-in heading (a deterministic heading whose paragraph mark is a
Word style separator, `w:specVanish`) that is repeatedly followed by the same
body style (for example, NVCA `Heading2` followed by `HeadingPara2`) is treated
as a two-paragraph structural unit: both halves need distinct style sources,
each heading must land immediately before its body in the insertion slot, and
operation order is checked separately for `BEFORE` and `AFTER`. An ordinary
heading followed by `Normal` text is not bonded. Ambiguous repeated follower
styles fail with an explicit diagnostic.
No title-case or legal-content regex is used as structural authority.

Junior Harness retry state, warn-once policy, Aspose adapters, legal section
classifiers, and content-specific remediation remain application concerns and
are intentionally not ported.

Leading or trailing spaces in operative text must be written as `&#32;` because
Markdown treats boundary spaces as syntax. The same goes for other white space:
write a no-break space there as `&#160;`. The importer does this
automatically, including escaping literal `&` first, so import and replay remain
exact. Ordinary interior spaces stay ordinary and readable.

`exportAdjacentRevisionPairs` compares two canonical states over the same
hash-pinned source. It copies caller-supplied labels verbatim and never infers an
actor, cause, authorization, privilege status, de-identification status, or
training eligibility; those remain downstream responsibilities.

## Generic Markdoc → DocumentSpec engine

`createMarkdocxRenderer` lowers a Markdoc AST to `@usejunior/docx-core`
`DocumentSpec` blocks. Domain conventions are supplied through its seams, not
built into it: a `Theme` (paragraph and run styling, list levels, field runs),
block and inline tag plugins, a `resolveField` callback, and a
`transformBlock` hook.

```ts
import { renderMarkdocxToDocx } from '@usejunior/docx-markdoc';

const docx = await renderMarkdocxToDocx('# Title\n\nA **bold** word.\n\n1. one');
```

The engine is deliberately lenient:

- links keep their text and lose the hyperlink;
- code spans render as plain text;
- soft and hard breaks render as spaces unless a plugin asks for line breaks;
- a paragraph with no runs renders nothing (whitespace text is not trimmed).

A node or tag no seam handles throws `MarkdocxUnhandledNodeError` rather than
being dropped.

## Creating a new document

`docx-markdoc create` builds a new Word document from Markdoc, with no
template:

```bash
docx-markdoc create consent.mdoc outbound/draft --replace
# created consent.docx: 26 paragraphs, 2 section(s); readback ok (negative control ok);
# footers ok (negative control ok); deterministic; properties ok (created 2026-01-02T00:00:00Z;
# application "safe-docx"; negative control ok); brownfield ok (26 anchored);
# round trip ok (26 paragraphs; negative controls ok); pdf skipped
```

By default, `create` verifies the Word file without looking for LibreOffice or
`pdftotext`. Choose a PDF mode if you want a preview, a check of its printed
text, or prefilled page numbers in a table of contents.

| Option | When PDF tools are available | When either tool is missing |
|---|---|---|
| No option or `--no-pdf` | Skip PDF generation | Skip PDF generation |
| `--pdf` | Render and verify a PDF | Publish the Word build and record `not_run` |
| `--require-pdf` | Render and verify a PDF | Fail the build |

A render or verification failure blocks publication in either PDF mode.
Explicit `--pdf-words fail` or `--pdf-words warn` also requests a PDF.
The latter allows word mismatches with a warning. Combine either with
`--require-pdf` to require the tools.

Word paginates the DOCX and displays footer page numbers itself. Without a
render, a page-numbered table of contents has empty page fields until you
update the table in Word. The certificate records a skipped render as
`pdf.status: skipped`.

Lint a creation source without building it with `validate --create`:

```bash
docx-markdoc validate --create consent.mdoc
docx-markdoc validate --create consent.mdoc --style-profile house.json
```

It runs the checks `create` runs before rendering anything: the source
characters, the frontmatter, the closed tag grammar, the running-text keys and
the section structure. It reports every error it finds in one run, not only
the first (#1746): one `ERROR <code>: <message> (line N)` line per error, in
source order (frontmatter errors first), the same lines `create` prints, and
exits 1; or it prints a JSON summary (sections, blocks and the parsed
frontmatter) and exits 0. It writes nothing: no DOCX, no output directory, no
lock. `create` runs the same checks before it makes its output directory or
takes its lock and, on any error, prints the same lines and writes nothing.

```text
ERROR XREF_UNKNOWN_ID: {% xref to="missing-clause" /%} names no {% #missing-clause %} target. (line 8)
ERROR UNSUPPORTED_HTML: HTML is not supported in created documents ('<b>'); use Markdoc, or wrap literal text in {% literal %}. (line 10)
ERROR UNSUPPORTED_CREATION_SYNTAX: Unsupported inline syntax 'image'. (line 12)
```

Each block, list item, table cell, inline text run or tag and frontmatter line
is checked on its own, and so is each cross-reference and footnote pairing, so
one problem gives one error: within one of them the first problem ends its
checks (a tag's content is not checked once the tag is refused), a check of a
whole paragraph (an empty block) runs only when its parts passed, and a
cross-reference to an id already refused is not reported again. Where an error
leaves nothing reliable for a later check to read, that check does not run and
a `NOTE CREATION_CHECKS_NOT_RUN: <message>` line after the errors says which: a
Markdoc parse error (an unclosed tag) stops the grammar checks; a
`heading-numbers`, `fill-ins` or `notes` line that fails stops the checks that
depend on its value; notes to draft report every error they find, and the
rest of the source is checked with them set aside; a literal heading number
that is not its heading's (`ARTICLE V` where the numbering gives `ARTICLE
III`) is reported only once nothing else failed, though a heading id
collision (`DUPLICATE_ID` for an id a literal number gives its heading) does not
hold it back; and the
`--warn-on-bare-xref` or `--fail-on-bare-xref` scan reads the rendered numbers,
so it runs only on a source without errors. Fix what is reported and validate
again to see any errors those checks find. Plain `validate` reads only brownfield
Markdoc from `import` and does not detect creation sources, so its results
are unchanged; a creation source fails it with `tag-undefined` and
`MISSING_SOURCE`.

Section references may be typed as plain text ("as set out in Section
1.01"), as most agreements are written. By default neither command checks
them: there is no warning, no `warnings` key in the JSON and no change to the
exit code, and a reference to another document ("Section 2.01 of the Credit
Agreement") needs no tag. An `{% xref %}` naming a missing id is still an
error (`XREF_UNKNOWN_ID`) in every mode.

With `--warn-on-bare-xref`, both `validate --create` and `create` report each typed
reference, which does not follow renumbering the way an `{% xref %}` does
(#1711, #1741):

```bash
docx-markdoc validate --create consent.mdoc --warn-on-bare-xref
```

```text
warning XREF_BARE_TEXT: "Section 1.01" is plain text and will not follow renumbering; did you mean {% xref to="sec-delivery" /%}? (line 10)
```

The warning names the `{% #id %}` heading, list item or run-in paragraph whose
number the text matches now, as create computes the number for the xref's
cached result, and the markup to paste over it: the whole reference
(`{% xref to="sec-delivery" /%}`) when the number already reads
"Section 1.01" or "ARTICLE II", or the typed word followed by the xref
(`Section {% xref to="price-adjustment" /%}`) when it is a bare number such as
`2(b)` or a run-in `2.01`. Nothing is rewritten, the outputs are those of the
same build without the warning, and the exit code stays 0; `validate --create`
also lists the warnings in a `warnings` array of its JSON. With
`--fail-on-bare-xref` (which implies the scan), each becomes an
`ERROR XREF_BARE_TEXT` line and the command exits 1; `create` then stops
before it makes the output directory. The rules below apply to both flags.

- Always reported: `Section` with a dotted number and optional clause parts
  (`Section 1.01`, `Section 2.04(b)(ii)`, `Section 1.01(a)(A)`,
  `Section 14.8.1`) and `Article` with an upper-case
  Roman numeral (`Article IV`), whether or not a target has that number; one
  with no target says so. The word may be `Section`, `section` or `SECTION`
  (likewise Article), not ending another word, followed by a space or a
  no-break space.
- Reported only when a target has that number: `Section` with an undotted
  number (`Section 2(b)` for a list item) and `Article` with a decimal
  (`Article 2` for a run-in article), which elsewhere usually name a statute
  or another document.
- Scanned: headings, paragraphs, list items, quotes, table cells and
  footnotes, read through bold, italic, `{% u %}`, `{% smallcaps %}` and
  note-to-draft anchors. Not scanned: the content of `{% xref %}`,
  `{% literal %}`, `{% fill %}`, `{% tc %}` and `{% esign-anchor %}`,
  `{% rationale %}` notes, attribute values and frontmatter (running headers
  and footers). Under `--warn-on-bare-xref`, one way to silence the warning for a
  reference to another document is to wrap it in `{% literal %}`
  (`{% literal %}Section 2.01 of the Credit Agreement{% /literal %}`).
- In a heading listed by `{% toc /%}`, or a heading or list item that a
  `{% xref show="text" /%}` shows, an xref is refused, so the warning names
  the target and says why, with no markup to paste. A note-to-draft anchor
  may hold an xref, so a reference wholly inside one gets markup like any
  other; one that crosses an anchor's edge gets none, since the field must
  sit wholly inside or outside the note.
- Not matched: plural and range forms (`Sections 1.01 and 1.02`, which
  `auto-xref: true` links, below;
  `Section 1.01–1.02`), `§ 1.01`, `subsection 1.01`, and numbers that run on
  into a letter, a digit, `(`, a hyphen (ASCII, Unicode or non-breaking), an
  en dash or a minus sign (`Section 409A`, the Treasury Regulations citation
  `Section 1.704-1(b)(2)`), and the first end of a range through a dash of
  any kind, spaced or not (`Section 1.01 – 1.03`, `Article IV—VI`), or,
  after a clause suffix, to another clause (`Section 1.01(a) – (c)`).

#### Linking typed references at build time (`auto-xref: true`)

Frontmatter `auto-xref: true` (#1799) turns the typed references to this
document's own parts into live cross-references when `create` builds, so a
long agreement keeps its plain-text references in the source and still gets
REF fields that follow renumbering. The source file is not changed. The key
takes `true` or `false`; absent or `false`, nothing is linked and the build is
byte-identical to the same source without the key.

```markdoc
---
heading-numbers: legal
auto-xref: true
---
# Sample Supply Agreement

## ARTICLE I — Definitions

### Section 1.01 Defined Terms.

### Section 1.02 Interpretation.

## ARTICLE II — Supply

### Section 2.01 Orders.

The Buyer may place orders under Section 2.01(a), subject to Sections 1.01, 1.02 and 2.01 and Articles I and II. Schedule 2.01 lists the products. Section 3.02 of the Master Agreement continues to apply, as does Section 1.01 of this Agreement.
```

The references are found as `--warn-on-bare-xref` finds them (the same text,
the same words and numbers, the same places an xref cannot stand), plus
plural and Schedule forms. Each one's target is the `{% #id %}` heading, list
item or run-in paragraph whose number create computes for the field's cached
result; a heading with a literal number (#1798) has its id (`s-2-01`,
`art-2`) without one written by hand. A reference is linked only where the
field shows exactly the typed text, so every paragraph reads the same with
and without the key, and the read-back, round-trip, cross-reference and PDF
word checks hold the fields to the source as for a hand-written xref.

| Typed | Built as |
|---|---|
| `Section 2.01`, `ARTICLE II` (as create numbers them) | one field showing the whole reference |
| `Article II`, `section 2.01`, `Section`+no-break space+`2.01` | the word as text, then a `number="bare"` field |
| `Section 2.01(a)` | a field to the list item numbered `Section 2.01(a)` when it has an id; else a field to Section 2.01 with `suffix="(a)"`, which writes `(a)` just after the field in its cross-reference style (when the reference is the whole paragraph, `(a)` stays text after the field, since a tag alone on its line is read as a block tag) |
| `Sections 1.01, 1.02 and 2.01`, `Articles I and II` | a `number="bare" label="Sections"` field (the word in the field's style), then one `number="bare"` field per number; the separators `, `, ` and `, ` or `, `, and `, `, or `, ` through ` stay text |
| `Section 2.01 or 2.02`, `Section 2.01(a)(i), 2.01(a)(ii) or 2.02(a)(i)`, `Article II or III` | as a plural: the first number as one field (`Section 2.01` typed as create numbers it) or a labelled bare field (`Article II`), then one `number="bare"` field per number of the first number's form |
| `Schedule 2.01` | the word as text, then a `number="bare"` field to Section 2.01 |
| `Section 2.01` for a run-in section, `Section 2` for a list item | the word as text, then a full-number field |

- **Where the #1824 links apply.** The three link rules #1824 adds (a
  list after a singular word, references inside a parenthetical, and a
  comma clause whose "of" names the parties) apply only in a paragraph,
  footnote or note anchor that names no document other than after `this`.
  A document is named by a noun such as `agreement`, `contract`,
  `facility`, `indenture`, `lease`, `purchase order`, `statement of work`,
  `side letter`, `addendum`, `annex` or `appendix` in any case, by
  the provisions, terms or sections of a definite or possessive noun
  phrase (`the following provisions of the master confirmation`, `of
  Seller's standard terms`, `of the parties' standard terms`, `of both
  parties' standard terms`; not `of this
  Agreement`, `of Section 2.01` or `of the Parties`), by `Act`, `Code`, `Plan`,
  `Terms`, `Document`, `Certificate`, `Exhibit`, `Annex`, `Letter`,
  `Notice`, `Schedule`, `Debenture`, `Guarantee`, `Constitution` or
  `Articles of` and a capitalised word capitalised (`articles of
  organization`, `certificate of designation`, `plan of merger`,
  `declaration of trust`: a certificate, plan, statement, letter, bill,
  power, memorandum, declaration or articles "of" a word other than
  `the`, `this` and the like, in any case; `promissory note`,
  `debenture`, `bond`, `mortgage`, `guaranty`, `guarantee`, `licence` and
  `license` in any case; a
  cross-reference's `label`;
  and the text a `show="text"` cross-reference shows, or may show when
  its target's text is not in the source),
  or by a
  word in capitals such as `MSA` (Roman numerals, reference words and short
  words like `AND` aside); in the text itself, two capitalised words in a
  row (`the Master Confirmation`) count too, and so does a source phrase
  before a definite or possessive noun phrase (`under the third amendment`,
  `pursuant to the court order`, `as set out in such instrument`, `under
  Seller's standard terms`; `subject to` before a possessive only,
  `subject to Seller's standard terms`; not `under this
  Agreement` or `under Section 2.01`); words in a `{% literal %}` tag count.
  A Schedule citation (`schedule 2.01 or 2.02`) is always read as before,
  since a schedule may be an attachment with numbers of its own. A section, the blocks between
  one heading and the next, is read as a whole: when such a noun appears
  in any of its blocks (before the citation, after it, or beside it in a
  table row), in its heading, or in a heading or lead-in of a section
  above it (an Article's opening paragraph carries into its Sections), the
  title (the first `#` heading) and its preamble aside unless the title
  gives a source (`Survival under the Credit Agreement`, or a document
  noun after `to`, `of`, `under` or `for`: `Amendment to Credit
  Agreement`, or an amendment's designation beside another document's
  name in a separate title part: `Credit Agreement — Amendment No. 1`), every block of the
  section, the heading's own text included, is read as before. A source
  phrase ending a lead-in with a colon also applies to the next block,
  including a whole list. A footnote
  is also read with the paragraph that refers to it, and the paragraph
  with its footnotes, a footnote that names a document naming it for the
  paragraph's whole section. Keep citations of other
  documents in a section of their own to have the rest linked. In a paragraph that
  does name one (`Under the Credit Agreement, Section 2.01 or 2.02 shall
  apply`), that document may be the citation's, wherever it stands, so the
  paragraph is read as before: Section 2.01 is linked and 2.02 stays text.
- **A list after a singular word** (#1824). After `Section` or `Article`,
  the numbers that follow in a list are linked when they have the first
  number's form: dotted numbers of as many dots, clause parts set aside
  (`Section 2.01(a)(i), 2.01(a)(ii) or 2.02(a)(i)`), or Roman numerals
  (`Article II or III`). A member of another form ends what is linked:
  `Section 2.01 and 2 other parties` and `Section 2.01 or 409A` link Section
  2.01 only, and after an undotted number (`Section 2 or 3`) only the first
  is linked. A member is linked only before punctuation, the end of the
  text or a word known to follow a citation (`and`, `or`, `of`, `except`,
  `subject`, `hereof`, …; `applies` only before punctuation, `only`,
  `equally` or `mutatis`), and a comma only before a number,
  such a word or a known `as` phrase (`, as applicable`, `, as amended`);
  anything else may make it a quantity or a value (`Section 2.01 or 2.02,
  if no multiplier is specified`, `…, as a fixed fallback`, and with it
  the members before it, whatever its form: `Section 2.01 or 2.02 or 2.03
  percent`, `… or 3 percent` and `… or 2.02, 3, or 4 percent` link
  Section 2.01 only; so does a member whose figure also stands in the
  document outside every citation's numbers, a parenthetical's prose and
  a `{% literal %}` tag's text included, `… use 2.02 if none is
  specified`, compared by value for one dot, `2.020`; `and`, `or` or `nor`
  before a word of comparison, an alternative value or punctuation does
  not follow a citation: `Section 2.01 or 2.02 or higher`, `… and above`,
  `… or later`, `… or such other numerical value`, `…, or, if lower, the
  cap`, `… or {% literal %}…{% /literal %}` link Section 2.01 only;
  `above` and `below` follow a member only before punctuation, the end of
  the text or a connective, so `… 2.02 above the baseline factor` links
  Section 2.01 only; closing punctuation counts only when no unit follows
  it, so `(the rate specified in Section 2.01 or 2.02)% per annum` links
  Section 2.01 only),
  or after
  an auxiliary such as `shall` the subject of a clause of its own, so
  `Section 2.01 and 2.02 percent`, `… 2.02%`, `… 2.02:1`, `… 2.02 : 1` and
  `… 2.02 kg of resin` link Section 2.01 only. A list joined only by
  commas (`Under Section 2.01, 2.02 is the rate`) is not a list: only the
  numbers up to the last one after `and`, `or` or `through` are linked.
  `, or` and `, and` join only after a plain comma has (a serial list):
  in `Section 2.01, or 2.02 shall apply` the comma ends the citation.
  Plain `and` before a bare decimal may join two clauses or two operands
  (`Section 2.01 and 2.02 is the maximum`, `the greater of the factor under
  Section 2.01 and 2.02`), so it ends the list too; clause parts and Roman
  numerals join with `and` (`Section 2.01(a) and 2.02(b)`, `Article II and
  III`). The range and another-document rules below read the whole list.
- **Another document.** A reference followed by "of" (after any run of
  spaces or a line break) and anything but "this" stays text, with no
  warning; a number list reads on to its "of" even past a member that is
  not itself a reference, a word sharing the qualifier (`Sections 1.01
  and 1.02, both of the Credit Agreement`, `…, respectively, of`), a repeated label (`Section 1.01 and Section
  2.01 of the Credit Agreement`) or a parenthetical title (`Section 2.01
  (Orders) of the Credit Agreement`), such as a range or a code section
  (`Sections 1.01 and 1.02 – 1.03 of the Code`, `Sections 1.01 and 409A of
  the Code`), while a number with a word run on (`3M`) ends the list. A
  range, with a dash or "to", stays text (`Sections 2.01 to 2.05`,
  `Sections 2.01 to 3`); after a singular word, "to" and a bare count is not
  a range (`Section 2.01 to 2 parties` links Section 2.01) unless "of" and
  another document follow the count (`Section 2.01 to 2 of the
  subsidiaries` stays text). Examples of other documents: `Section 3.02 of the Master Agreement`,
  `Article 9 of the UCC`, `Sections 1.01 and 1.02 of the Credit Agreement`,
  and `Section 2.01 and 2.02 of the Credit Agreement`. "of this" is this
  document, whatever follows (`of this Agreement`, `of this Amendment`), and
  `hereof` needs no rule; `thereof`, `therein`, `thereunder`, `thereto` or
  `thereby` after a citation names another document. "of the Agreement" is read as another document; type
  "of this Agreement" or write the `{% xref %}`. A reference before which the
  other document is named ("the Master Agreement's Section 3.02") is linked:
  wrap it in `{% literal %}`.
- **A parenthetical after a reference** (#1824). A parenthetical is part of
  a citation of another document only when "of" and that document follow
  it: `Section 2.01 (see Section 1.01) of the Credit Agreement` stays text,
  the reference inside it too. Otherwise the outer reference is linked and
  the references inside the parenthetical are found and linked by their
  own rules: `Article VIII (other than Section 8.04, to the extent Sections
  9.06 and 9.10 apply)` links all four numbers, while `Article II (other
  than Section 1.01 of the Credit Agreement)` links Article II only. An
  inner reference is linked only when every word around it in the
  parenthetical, up to the parenthetical's edges or the references beside
  it, is a qualifier (`other than`, `subject to`, `see`, `including`,
  `except`, `as limited in`, `to the extent`, `and`, `or`, `apply`,
  `shall`, `hereof`, …) or a word after `this` (`as defined in this
  Agreement, see Section 1.01`). Any other word may give it another
  document, so it stays text: `Article II (under the Credit Agreement, see
  Section 1.01)`, `Article II (see Section 1.01 under the credit
  facility)`, `Article II (see Section 1.01 therein)`. So does an inner
  reference with a parenthetical of its own, and a reference left as text
  keeps the next one in the parenthetical text (`(under the Credit
  Agreement, see Section 1.01 as limited in Section 2.01)`); any inner
  reference left as text keeps every other one in the parenthetical text,
  since its document may govern them (`(see Section 1.01 and also Section
  2.01 of the Credit Agreement)`). In a paragraph that names a document
  (see above) the parenthetical is not read into: in `Article II
  (including Section 1.01), as set forth in the Credit Agreement` Section
  1.01 stays text, as before. Adjacent parentheticals count
  as one: `Article II (see Section 1.01) (of the Credit Agreement)` keeps
  Section 1.01 text. A citation that is
  itself inside parentheses is not read into, since the parenthetical
  around it may name another document: in `(under the Credit Agreement, see
  Article II (subject to Section 1.01))` Section 1.01 stays text.
- **A comma clause after a citation** (#1824). A comma that ends a list
  ends the citation; the words after it name another document only through
  the read-past forms above. One of them is a word sharing the qualifier
  (`both`, `each`, `all`, `any`, `either`, `neither`, `respectively`) and
  "of": what follows "of" decides. A pronoun that names the references or
  persons (`which`, `whom`, `us`, `you`, standing alone before punctuation
  or a verb such as `survives` or `shall`, not `which agreements`) or the parties (`the Parties`,
  `such Party`, `the other parties`, with at most two words from a short
  list (`other`, `respective`, `indemnified`, `disclosing`, …) between
  `the` or `such` and the noun, so `the Charter Party` is a document; ending the phrase before punctuation or a word
  such as `hereto`, `hereby`, `shall` or `agree`) is not a document, so
  `any waiver of Sections 2.06,
  2.08, 8.04(e) and 10.13, each of the Parties hereby agrees` and `Sections
  2.01 and 2.02, each of which survives` link every number. Anything else
  is read as a document and the citation stays text, as before:
  `Sections 1.01 and 1.02, both of the Credit Agreement`, `…, respectively,
  of the Code`, and also `…, each of the Parties' Credit Agreements` (a
  possessive), `…, each of the Party Agreements` (a capitalised word after
  the noun), `…, both of the third party supply agreements`, `…, any of
  them` and `…, each of these` (pronouns that may stand for documents named
  before), and `…, all of Buyer and Seller` (a party named by name: stays
  text, a missed link rather than a wrong one). After `respectively` the
  "of" is always the citation's own: `…, respectively, of these` stays
  text.
- **A self-reference.** A reference in body text to the Section or Article
  it sits in (`this Section 3.16`, `this Article III`) is linked like any
  other; only the heading's own literal number is not.
- **Places.** Body text, list items, quotes, table cells, footnotes and the
  text of note-to-draft anchors are linked, in a heading too where the grammar
  allows an xref. `{% rationale %}` notes hold only text, so references in
  them stay text. The text inside `{% xref %}`, `{% literal %}` (the escape
  hatch for one reference), `{% fill %}`, `{% tc %}`, `{% esign-anchor %}`,
  attribute values, frontmatter and code is never read, and a heading's own
  literal number is removed before the references are found.
- **Not linked, with a warning.** A dotted Section number or Roman Article
  numeral that no `{% #id %}` renders stays text and prints `warning
  XREF_AUTO_UNRESOLVED: "Section 9.01" stays plain text (auto-xref): … (line
  N)`. A reference with a target that cannot be linked where it stands stays
  text and prints `warning XREF_AUTO_UNLINKED` with the reason: in a heading
  listed by `{% toc /%}`, in a target a `show="text"` xref shows, across a
  note-to-draft anchor's edge, in a `[bracketed]` fill-in under `fill-ins:
  brackets`, split by formatting, an escape or an HTML entity
  (`Section 2.*01*`, `Section 1&#46;01`), with several
  targets, a plain list's `2(b)` (which LibreOffice shows as `2.(b)`), or
  where validation refuses the field. No warning fails the build. An undotted
  number with no target (`Section 2`, `Article 9`) and a Schedule number no
  Section has stay text without a warning, as such numbers usually belong to
  a statute, another document or a schedule numbered on its own.
- **Not linked, no warning.** Everything `--warn-on-bare-xref` does not match:
  `Section 409A`, `Section 1.704-1(b)(2)`, ranges (`Sections 1.01–1.03`).
- **With `--warn-on-bare-xref`.** A reference auto-xref linked is no longer
  plain text, so it is not reported. If the first number of a singular list
  links but possible external-document context keeps a later number as text,
  the scan reports a later number that matches a local heading, with its
  source line. To confirm the local target, replace that number with the
  suggested bare tag, for example `{% xref to="s-1-02" number="bare" /%}`.
  An explicitly external list such as "Section 1.01 or 1.02 of the Credit
  Agreement" stays text without a partial-list warning. `--fail-on-bare-xref` treats the
  same diagnostic as an error.
- **Formatting.** A clause suffix with no target of its own (`(a)` in
  `Section 2.01(a)`) is the xref's `suffix`, written just after the field in
  the cross-reference style, so the reference reads as one (#1824). Where
  the suffix cannot go in the tag (formatting splits it from the number),
  it stays text after the field in the surrounding text's formatting.
- **`pull`.** A source pulled after an edit keeps its references typed and the
  key, and builds the same fields. Editing the text a field shows in Word (or
  updating it after a renumbering) is written back as text, and pull reports
  the paragraph if the rebuild no longer links it the same way.

`create` writes three files by default and a fourth for a successful PDF render.

- `consent.docx`;
- `consent.txt`, read back from the DOCX and never from the source;
- `consent.verification.json`;
- `consent.pdf` when requested and rendered.

Outputs are staged privately and published together only after every check
passes; any failure while publishing restores what was there before. If an
original cannot be put back, it is kept, never deleted, in a
`.<stem>.create-recovery-…` directory that the error names. Only one `create`
run may publish to the same output directory and stem at a time; a second run
fails with `CREATION_LOCKED`. If no run is active, delete the
`.<stem>.create.lock` file the error names. A rollback removes an output only
if, when checked, it is still the file this run staged. The check and the
removal are two steps, so the guarantee is complete against other `create`
runs, which the lock serializes, but not against an unrelated program
replacing the file in that instant. Without
`--replace`, the build refuses if any of the four files already exists,
including a PDF from an earlier build, and it never overwrites a file that
appears while it runs. With `--replace`, the outputs are swapped in together,
and a build without a PDF removes a previous PDF with the same stem.
Use `--replace --require-pdf` to regenerate both files together.

`--replace` rebuilds over `<stem>.docx` only when it is the DOCX the last
build certified: its SHA-256 must equal `docxSha256` in a passing
`<stem>.verification.json`. If someone edited the DOCX after the build, or
the certificate is missing or unreadable, the build fails with
`CREATION_OUTPUT_EDITED` and changes nothing. The DOCX is checked again when
it is moved aside at publication, so an edit saved during the build is caught
too. To rebuild anyway, pass `--dangerously-overwrite-edited-docx`. It keeps
the displaced DOCX, byte for byte, in
`.<stem>.create-overwritten-<uuid>/<stem>.docx` and names that path in its
output. These checks see edits saved before publication moves the DOCX aside;
a program still writing to the file after that point writes into the kept
copy. To keep the edits instead, bring them into the source with
[`docx-markdoc pull`](#pulling-word-edits-back-into-the-source): after a
complete pull, `--replace` accepts the edited DOCX when it builds exactly the
pulled source.

An output that would overwrite an input, including through a
symlinked directory or a hard link, is refused. `--style-profile
house.json` overrides any of `font`, `sizePt`, `spacingAfterPt`,
`lineSpacing`, `marginsIn`, `titleSizePt`, `signatureTabIn` and `justify`,
and may define [named paragraph styles](#named-paragraph-styles) under
`paragraphStyles`, a [cross-reference style](#cross-reference-style) under
`crossReference`, [heading formats](#heading-formats) under
`headingFormats`, the [footnote format](#footnote-format) under
`footnoteFormat` and [curly quotes](#curly-quotes) under `typography`. The default is Times New Roman 11pt on all four font
channels, 8pt after, 1.15 lines and 1" margins.

The frontmatter also sets the document properties a reader sees in Word's
File > Properties. Building never reads the clock, so the same source always
builds the same bytes:

| Key | Written as | Default |
| --- | --- | --- |
| `title` | `dc:title` | the first `#` heading |
| `author` | `dc:creator` | none |
| `subject` | `dc:subject` | none |
| `description` | `dc:description` | none |
| `keywords` | `cp:keywords` | none |
| `category` | `cp:category` | none |
| `date` | `dcterms:created`, and `dcterms:modified` unless `modified` is set | 2006-01-01T00:00:00Z |
| `modified` | `dcterms:modified`; not earlier than `date` | `date` |
| `last-modified-by` | `cp:lastModifiedBy` | none |
| `application` | `Application` in `docProps/app.xml`; `none` leaves it out | `safe-docx` |

```markdoc
---
author: Jane Roe
date: 2026-01-02
modified: 2026-02-03T09:00:00Z
last-modified-by: Outside Counsel
application: none
---
```

Use a single nonempty line for each property. Word calls `description`
Comments. Pull keeps the source values and reports changes made in Word
as `PULL_DOCUMENT_PROPERTIES`. Edit the frontmatter to adopt those changes.

The summary line names the dates it wrote. Without `date`, it says that both
are the fixed 2006 default, for example `properties ok (created and modified
2006-01-01T00:00:00Z (no frontmatter date; set date: to choose them);
application "safe-docx"; negative control ok)`. The certificate's
`checks.properties` reads the properties back from the DOCX and compares them
with the frontmatter, with a negative control. To change the properties of a
document that already exists, use the Safe-DOCX MCP tool
`set_document_properties`.

Every other frontmatter key fails with `UNSUPPORTED_CREATION_FRONTMATTER`, so a
misspelled key (`titel:`) cannot be dropped silently; the error names the key
it most likely means. For bookkeeping that should travel with the source but
never reach the document, such as a revision number or a one-line note, start
the key with `x-`:

```markdoc
---
title: Sample Services Agreement
x-version: 3
x-description: Placeholder agreement for testing
---
```

An `x-` key is `x-` (or `X-`) followed by an ASCII letter or digit, then
ASCII letters, digits, `-` or `_`. Its value is any text on the same line,
or none. It is never rendered, never checked against the fixed keys and
never written to the document properties, so the DOCX is byte-identical to the build without it.
Like the rest of the source, it may not hold a control character Word cannot
store (`INVALID_CHARACTER`). Each line is read on its own and indentation is
ignored, so a value cannot continue on the next line; `validate --create` admits it the same
way, and `pull` keeps the line when it rewrites the frontmatter. There is no
nested `meta:` map: the frontmatter is flat `key: value` lines, one per key.

The body has the same namespace for tags. Tools that produce or check a
source can leave markers in it, such as the precedent page a paragraph came
from, and `create`, `validate --create` and the lint never render them:

```markdoc
# Sample Supply Agreement

{% x-source-page n=12 file="precedent-a" /%}

The Buyer may place orders. {% x-source-page n=13 /%}Each order is binding once accepted.

1. Delivery is DAP. {% x-reviewed by="tooling" /%}
```

builds the same bytes as

```markdoc
# Sample Supply Agreement

The Buyer may place orders. Each order is binding once accepted.

1. Delivery is DAP.
```

- A tag is ignorable when its name follows the `x-` key rule: `x-` (or
  `X-`), an ASCII letter or digit, then ASCII letters, digits, `-` or `_`.
  `{% xreff %}` does not start `x-`, so a misspelled tag of the grammar still
  fails.
- It may stand at block level or inline, anywhere text may: paragraphs,
  headings (beside a `{% #id %}` or a literal number), list items, table
  cells, footnotes, note-to-draft anchors and rationales.
- Inside `{% table %}`, a line containing only ignorable markers can
  stand between cells, on either side of a row separator, or beside the
  opening or closing table tag on its own line. A matching pair on separate
  lines may span rows. The cells keep their text and order.
- The self-closing form `{% x-… /%}` renders nothing. Its attributes are not
  checked, beyond parsing as Markdoc.
- The paired form `{% x-… %}…{% /x-… %}` renders what it holds as if the two
  markers were not there, so a marker never deletes words. An unclosed or
  mismatched pair is a Markdoc parse error.
- The tags are removed before anything else reads the source (literal heading
  numbers, `auto-xref`, validation, the table of contents, bookmarks, the
  read-back, round trip and PDF word checks, `--warn-on-bare-xref`), and the
  DOCX is byte-identical to the build of the source with each tag removed this
  way:
  - a tag at the end of its line takes the spaces or tabs before it (any after
    it stay, so two of them still make a hard line break);
  - otherwise a tag at the start of its line or after a space or tab takes the
    spaces or tabs after it: `word {% x-a /%} word` and `word {% x-a /%}word`
    both read `word word`;
  - otherwise only the tag goes: `word{% x-a /%}word` reads `wordword`;
  - a line left holding nothing between two lines of text is removed, so the
    text around it reads as one paragraph or list item, as it would without
    the line, and an empty line is added after that block; a line left
    holding nothing next to a blank line stays empty, and so do all such
    lines when joining would change how the source reads (two quotes on
    either side becoming one, a `2.` list item becoming paragraph text). No
    empty paragraph is written.

  Line numbers in messages stay those of the source as written, except that
  the lines of a paragraph after a removed line read one line up.
- Since `auto-xref` reads the source without the tags, a tag inside a typed
  reference (`Section {% x-a /%}2.01`) does not stop it from linking.
- `pull` reads the source without them, so a pulled source does not hold
  them; it prints one line, `NOTE IGNORABLE_TAGS_NOT_CARRIED: N ignorable
  {% x-… %} tag(s) …`, and `--json` reports `ignorableTagsDropped`. The pull
  is still complete, and its exit code unchanged.
- A tag inside a code span is not a tag. If the tags cannot all be removed
  without changing how the rest of the source reads (a tag Markdoc reads in a
  code fence, or a removal that would turn text into frontmatter or a link
  definition), `create` removes none and reports each tag outside
  the fence as `IGNORABLE_TAG_UNREAD`.

Before anything is published, every build checks its own output. Besides the
package, determinism, read-back and brownfield-import checks:

- **Round trip.** The DOCX is re-imported with `docx-markdoc import`, and its
  body, header and footer paragraphs are compared with text read straight from the
  Markdoc source, not from the document model the build produced. Only
  Unicode NFC and whitespace collapsing are applied. A deleted word,
  paragraph, table cell and footer text must each be detected as negative
  controls. Each mismatch is recorded with its source line and the missing
  and extra words.
- **Paragraph layout.** When the source or the DOCX has a `{% paragraph-layout %}`
  paragraph, the read-back compares every body paragraph's direct `w:jc`,
  `w:ind` and `w:tabs` with what the build meant to write. For a paragraph
  that sets any of these, it also compares how many `w:tab` runs the
  paragraph has, because a TAB character inside `w:t` reads back as the
  same text. The round trip compares
  each tagged paragraph's text and the layout its attributes call for, read
  straight from the source, with the layout each DOCX paragraph sets
  directly, position by position over the non-empty body paragraphs. A layout
  lost, changed, moved to another paragraph (even one with the same text) or
  added where the source has none fails; each comparison has its own negative
  controls. A paragraph in a named profile style carries its `w:pStyle` in
  the same comparison. The source's count of a tagged paragraph's TABs is
  compared as well, so a TAB written as a character, not as a tab, fails.
- **Named styles.** When the style profile defines `paragraphStyles` (or
  styles.xml holds a style `create` does not declare for itself; the header
  style counts as its own only when the source declares a header, the
  table of contents styles only with a `{% toc /%}`, and the footnote
  styles only with a footnote), every
  named style is read back from styles.xml and compared with the profile:
  its name, the style it is based on, and exactly the alignment, indents,
  tab stops, spacing and keep flags the profile gives it, nothing more. The styles a
  named style inherits from (Normal always, Body Text when one is based on
  it) must carry only what `create` gives them, and so must the document
  defaults (the font, size and spacing from the profile). A missing,
  changed or extra style fails, and so does a named style applied in a
  header, footer or footnote, where the source cannot apply one; the
  negative control adds a property to one expected style. A profile
  `crossReference` style is compared the same way: its name and exactly its
  run properties (a single underline, or none).
- **Cross-reference style.** When the style profile defines
  `crossReference` (or a REF field carries a character style, or a
  reference has a `label`), the
  `crossReferenceStyles` check reads the character style of every run of
  each REF field, in the body and the notes, of the eight characters
  before it, and of the run of same-styled characters just before it (where
  a bare number's label sits), and compares them with the source: each number `{% xref /%}`
  without `style="none"` in the profile's style (with the `Section ` of
  `format="section"`, or a bare number's label and its space), every other field in none. The characters of body
  and note text in the style must be exactly those, no body or note run
  outside a REF field that shows no text (an empty run, a footnote
  reference mark, a run of another field) may carry it, and no header, footer or endnote may apply it. A field whose runs disagree reads as `mixed`.
  The negative controls expect one styled reference unstyled and one
  unstyled reference styled.
- **Heading formats.** When the style profile sets `headingFormats`, a
  heading's numbering label reads back formatted unlike its text, or a
  label is missing where the source numbers its headings (or present where
  it does not), the
  `headingFormats` check resolves, for Heading1 and Heading2, the effective
  bold, italic, capitals and underline of text in the style (through its
  `w:basedOn` chain and the document defaults) and its alignment, and,
  for the numbering level a paragraph in the style shows (the style's
  `w:numPr`, honoured only when the level links back to the style), the
  label's (the level's own `w:rPr` over the style's), each on its own, and
  compares them with the profile, with the style's `w:ind` and the level's
  `w:ind` and `w:suff` as written, and, for a level with `labelBreak:
  "line"`, that every heading paragraph in the style starts with a line
  break (and, for any other level, that none does). A source that numbers its headings needs a
  label at both levels, and one that does not may have none. The negative control expects the Article text underlined the
  other way. When the profile sets `headingFormats` `"title"` or
  `"unnumbered"`, it also resolves Title (and Unnumbered Heading with
  `"unnumbered"`): bold, italic, capitals, underline, alignment, size and
  space after, and checks that the first `#` heading's paragraph is in
  Title, each later one's in Unnumbered Heading, and no other paragraph in
  either; a second negative control expects each such style half a point
  larger.
- **Footnote format.** When the style profile sets `footnoteFormat`, or the
  footnotes do not read as the house ones, the `footnoteFormat` check
  resolves the `FootnoteText` style as Word does for a note paragraph (its
  `w:sz` and `w:szCs`, and `w:spacing`'s `after`, `line` and `lineRule`,
  each from the nearest of its `w:basedOn` chain, else the document
  defaults), checks that every note paragraph is in it and that no note
  paragraph or run sets its own spacing or size over it, and reads the run
  after each note's `w:footnoteRef` mark: one `w:tab` alone, a `w:t` of one
  space, or the note's text at once. A tab typed inside the text, a break,
  two tabs or anything else in the mark's own run does not count. It also
  compares the white space each note opens with against the note's text, so
  a note that opens with its own space, no-break space or tab passes under
  every separator, and a tab or space added beside the separator does not. All of it is compared with the profile over the
  house footnote text; the negative control expects the text half a point
  larger. Absent for a document without footnotes.
- **Smart quotes.** When the style profile sets `typography.smartQuotes`,
  the `smartQuotes` check projects the source a second time with each
  quote the [curly-quote rule](#curly-quotes) reads marked, and holds every
  body and footnote paragraph of the curled projection (the one the round
  trip and the PDF word check compare with the DOCX) to the rule read on the
  paragraph as it is shown: the same length, each marked quote curled the
  way the character before it says, every other character unchanged (within
  a `show="text"` cross-reference only the family is checked). Its negative
  control writes the first curled quote straight.
- **PDF words.** When a PDF is rendered, its text layer (`pdftotext -raw`)
  must match the source word for word. Generated text is worked out from the
  source, not guessed from its shape: list labels (`1.`, `(a)`, `(i)`,
  bullets) are expected words, and every page break must be explained by a
  place in the source where the page can start, which fixes the page's
  footer and page number and any table header repeated at its top. Anything
  else, missing or extra, fails with `CREATION_PDF_WORDS_MISMATCH`, and so
  does a page break the text cannot pin down, such as a table with empty
  trailing rows followed by a table with the same header. Each footnote
  number is expected where its reference sits, and each note's text is read
  from the foot of the page (a long note may continue at the foot of the
  next); a note must start on the page that holds its reference, or be set
  whole on the next page. LibreOffice does that when a reference falls in a
  page's last lines (Word keeps the note's first line on that page); the
  certificate lists such a note in `knownGenerated.deferredNotes` and the
  summary names it; a page holding nothing but such a note keeps the footer
  of the content before it. A note two or more pages later, on an earlier page, or
  running on past the next page fails, and when the words all match the
  error message names the note out of place rather than a word. A tab
  leader is drawn as a run of its character joined to the words around the
  TAB (`Definitions.....17`) or on its own, and the text layer may break the
  line beside it. After the words are aligned, a stretch where the PDF
  differs is accepted only when the source words there spell the PDF text
  with a leader run allowed at the TABs their paragraph writes itself (not
  a TAB a cross-reference copies), from that paragraph's leaders; a leader
  at a paragraph's start or end stays on its own paragraph's side and page,
  apart from the neighbouring paragraph's words. Which stop
  the TAB reaches is left to the layout checks. Every other word is compared
  as it is, so a changed word beside a leader, a leader of another
  character, and punctuation changed in any other paragraph still fail. The
  certificate's normalization says when this applied. LibreOffice
  sometimes exports a justified line without spaces, so the raw text layer
  reads it as one long token. Such a token is split back into words only when
  it spells a run of consecutive source words exactly and the page's
  `pdftotext -layout` text, which places words by glyph position, shows that
  reading spaced in a place the raw text does not (one such place per split
  token); the certificate lists it under `knownGenerated.joinedLines`. A word
  dropped from, added to or moved within that line still fails, unless the
  page's layout text shows the source reading in another place where the raw
  text does not (the evidence is counted per page, not tied to the line). A
  glyph the font lacks, such as `➔` in Times New Roman, is drawn in a fallback
  font after the rest of its line, so the raw text reads it at the line's
  end. `pdftotext -raw -bbox` gives each raw word's box, so a raw line that
  holds a word with a letter or digit and ends in tokens holding none is
  read with each of those tokens put back among the line's other words by
  the centre of its own box, when the line's other words run left to
  right without overlapping one another by the same rule (they keep their
  order) and the token has a box
  of its own, stands on their row (its vertical middle, like each of
  theirs, within the height every one of them spans by its own box) and overlaps none of them nor
  another such token by more than 0.5 pt or half the narrower box, nor
  starts at the same point as one, and leaves a gap of at least an eighth
  of the taller box beside it on each side where it lands (a glyph touching a word
  belongs to that word). A line whose glyph boxes show another order than
  the raw text on the row of its last word (a glyph before that word,
  trailing glyphs in the other order, a glyph against the token before it
  with no space's gap, a glyph whose middle is off the row, printed on
  another row or raised or lowered, a glyph whose box covers a word of
  another line, one nearer the row of another line reaching it than its
  own, one whose gap on the row holds another line's word, as in another
  column, or one against another line's word with no space's gap) but
  cannot be placed so is listed
  under `unplacedGlyphs`, and the check fails. The line keeps
  any space at either end, and the certificate
  lists it under `knownGenerated.movedGlyphs`. Every other line is read as
  is, so a glyph whose box stands elsewhere than the source puts it fails,
  and row order is read from the raw text, as for every line. A glyph drawn
  in a table cell other than its row's last (the raw line then ends in the
  next cell's words) is not recovered, and such a correct page can fail. A
  word that holds a dash, such as `re-evaluate`, can wrap right after the
  dash, so the raw text ends one line with `re-` and starts the next with
  `evaluate`. These are rejoined only when the dash token ends its raw line
  and the alignment left exactly the joined word missing at that place; the
  certificate lists them under `knownGenerated.wrappedHyphens`. The same
  holds right before an opening parenthesis or bracket, as in the adjacent
  alternatives `[Alpha][the Beta Company]` read back as `[Alpha]` and `[the`,
  and right after a lone straight or curly opening quotation mark, as in the
  defined term `(the "Lookback Date")` read back as `"` and `Lookback` (a
  straight mark looks the same opening or closing, so only its spelling and
  position count). A piece other than the last that is followed by a space
  before its line ends is not rejoined, and on one page neither is one whose
  next piece follows a blank line or a space at the start of its line.
  Such a wrap can also cross one page break, past the next page's footer
  region, when no repeated table header starts that page, the word holds no
  footnote number and it neither starts nor ends a section or the document
  (the repeated comparison must match the joined word to such a source word,
  not to another spelled the same); the joined word counts on the page where
  it starts. A stray dash, or one whose joined form is not that source word,
  still fails, and so does a word whose fragment the alignment matched to a
  neighbouring word spelled the same. `pdftotext -raw` shows no gap between
  paragraphs, so a word split across two paragraphs right after a dash also
  reads as a wrap; paragraphs are checked in the DOCX, not in the PDF. Nor
  does the raw text show where a page's body ends and its footnote area
  begins: a word that ends the body and also opens a continued note reads
  the same printed once in each as printed twice in the body with the note
  missing it. A note word wraps the same ways
  inside a page's footnote area (`Fully-` then `Diluted`, for
  `Fully-Diluted`); there the pieces are joined, and listed under
  `knownGenerated.wrappedHyphens`, when each piece but the last ends its raw
  line and they spell exactly the note word the area must show next. A
  page's last body words can spell the words its footnote area continues
  with, exactly or wrapped, and the area read first then takes them. When the
  comparison fails it is repeated, breadth first and up to 16 readings: with
  no join in any footnote area, then with one page's area at another start
  that also spells to the page end and opens a raw line (LibreOffice sets
  the area below the body), or empty, then with such starts on two pages,
  and so on: first the pages nearest at or before the first page with
  unexplained extra words, then the pages after it, in page order (all
  pages in page order when there are none). A repeat counts only if it
  passes, so a PDF that needs more readings still fails. A note word wrapped from one page's footnote area onto the next
  page's still fails. When no reading passes and the footnote areas stopped
  spelling the notes partway (LibreOffice can leave one paragraph of a long
  note out of the PDF, #1837), the result is one more reading that resumes at
  a later note. A page's area is then read as runs that each spell the note
  words exactly: from a note's number that opens a raw line and spells at
  least three words of its note (with the words right before it that spell
  the rest of the note before), from a paragraph of the note being read that
  runs to the page end, or from the next note words. Between runs there may
  be tokens no run takes, at most as many as the note words skipped there (a
  changed word); where there are none, the skipped words must open a
  paragraph, as LibreOffice drops whole ones. When a note's opening is
  printed again further down the page, the area is read opening at each
  printing, and the reading that explains more of the words is kept (a body
  too different to align is still reported over budget). Every later foot area is read as
  before, so the body after the gap still aligns, and the note words no area
  holds are listed by note under `footnoteMismatches`, as are the area tokens
  no note holds (a changed word shows as both). Body text that does not spell
  note words in this way stays body text, a body too different to align is
  still over budget, and the reading never passes once it has resumed. The certificate's `pdf.words.limitations` states what the comparison cannot
  catch.
- **Footnotes.** Each note read back from `word/footnotes.xml`, and where
  its reference sits, must match the source, with a negative control. The
  round trip re-imports the notes as footnote annotations and compares their
  paragraphs, and where each reference sits (which non-empty body paragraph,
  and the text on either side of it), with the source.
  The text mirror lists the notes after the body. A note's text opens with
  what follows its number (a space, or the tab or nothing of the profile's
  `footnoteFormat`); the round trip reads that separator as no note text.
  Under `"none"`, a note whose own text opens with a lone space run (such as
  `&#32;**Term**`) builds as a house note does, so `import` reads that space
  as the separator and drops it.
- **Cross-references.** The read-back reads each REF field as its cached
  number or text. The round trip compares it with the number the source gives its
  target, counted from the source's own lists, or with the target's text as
  the source has it. For a text reference, the check also compares the text
  the bookmark encloses with the target's source text, and the field's cached
  result with that text; its negative control shortens one bookmark by a
  character. A separate check compares
  each field's bookmark name, number switch and position with its
  `{% xref /%}`, and the paragraph each bookmark opens in with the item
  marked with that id. A field that points at another item showing the same
  number, or that sits somewhere else, also fails. LibreOffice recalculates REF fields when it renders the
  PDF and keeps the period that Word drops (`2.(a)(i)`), so the PDF checks
  expect that form.

A check that finds a mismatch publishes nothing and leaves existing outputs,
including an earlier `<stem>.verification.json`, as they were. It writes
`<stem>.failed-verification.json` with every check result and mismatch, and
the error names that file. The next failed build replaces the report and the
next successful build removes it. Missing PDF tools under `--require-pdf` are
not a mismatch and leave no report.

`--pdf-words warn` reports a failed PDF word check as a warning instead of
refusing the build. Use it when the word check fails on a correct PDF (a
layout the check cannot read yet) or when LibreOffice itself dropped text the
DOCX holds, and you still want the PDF and the page numbers a
`{% toc page-numbers=true /%}` caches from it; `--no-pdf` gives up both. The
render, the required-text check and the contents page check run as before and
still refuse (`CREATION_PDF_FAILED`, `CREATION_PDF_TOC_PAGES_MISMATCH`); only
`CREATION_PDF_WORDS_MISMATCH` becomes the warning `PDF_WORDS_MISMATCH`. The
warning goes to stderr with the mismatches listed (missing and extra words
with the words before them, wrong footers and table headers by page,
footnotes by number; the first 20, the rest in the certificate), the summary
says `pdf words NOT verified`, and the certificate carries
`"pdfWordsVerified": false`, the warning under `warnings`, and
`pdf.wordCheck` with every mismatch beside the full comparison in
`pdf.words`. The heading pages behind the contents numbers come from the same
word alignment, so when the word check has failed a heading is placed only on
plain evidence: every word of it aligned, those words consecutive in the PDF
and on one page, and no second printing of all of them among the words the comparison could
not explain. For a run-in heading these are the words of the heading and its
label, not the body text after it in the same paragraph, which can run on
across a page break. Otherwise the contents check refuses with
`CREATION_PDF_TOC_PAGES_MISMATCH` and says the placement is uncertain, rather
than cache a page taken from a stray copy of the heading. The certificate's `passed` stays `true`, as every DOCX check passed,
so `--replace` rebuilds over a warned build. A word check that passes under
`--pdf-words warn` leaves no warning and no mark. PDF builds use `fail` by
default; `--pdf-words` cannot be combined with `--no-pdf`.

```markdoc
---
title: Unanimous Written Consent of the Board of Directors
page-numbers: true
---

# ACME WIDGETS INC.

{% center %}**Unanimous Written Consent of the Board of Directors**{% /center %}

The directors of Acme Widgets Inc. (the **"Company"**) adopt these resolutions effective {% fill %}Effective Date{% /fill %}.

## Approval of the Plan

1. RESOLVED, that the Widget Plan is *approved*.
   1. The Plan reserves {% fill %}Number{% /fill %} shares.

{% table widths="40,60" %}
* Holder
* Shares
---
* {% fill %}Holder One{% /fill %}
* 1,000
{% /table %}

> The officers may execute any certificate described in these resolutions.

{% legend %}[Remainder of page intentionally left blank; signature page follows.]{% /legend %}

{% section footer="[Signature Page to Board Consent]" /%}

{% signer name="Jane Roe, Director" date="Date: ____________" /%}
```

The grammar is closed. Anything else fails with a line number before any
output is written: links, images, code, `---`, HTML (inline tags too, unless
wrapped in `{% literal %}`), unknown tags or attributes, Markdoc parse errors
such as an unclosed tag, and headings below `###`.

- `{% fill %}Effective Date{% /fill %}` is a fill-in. It renders as
  `[Effective Date]`, highlighted; the renderer adds the brackets. Fill-ins
  may nest and may sit inside bold or italic text. A signer's name can hold
  one when written as content:
  `{% signer date="Date: ___" %}{% fill %}Name{% /fill %}, Director{% /signer %}`.
  Signer content is one line of text. A second line, a line break, or a tag
  on its own line after the name fails with `INVALID_SIGNER`.
- `{% esign-anchor %}{{sig:Alice}}{% /esign-anchor %}` inserts a searchable
  placement marker for a PDF e-signature workflow. Put it immediately before
  the matching signature or date line on a white background. Use a short,
  unique plain-text marker without whitespace. The marker uses condensed
  white 1-point text and takes up a small amount of inline space.
- `{% u %}Purchase Price{% /u %}` underlines its content (single underline)
  and nothing outside it, so `{% u %}Purchase Price{% /u %}.` leaves the
  period plain. Use it for defined terms where they are defined, run-in
  headings (`Section 2.04` then a tab, then
  `{% u %}Closing Deliveries and Payments{% /u %}.`) and operator words
  (`{% u %}less{% /u %} the Closing Debt Amount`). It nests with bold,
  italic, fill-ins and `{% literal %}`, and takes no attributes. An empty
  `{% u %}` fails with `INVALID_UNDERLINE`; `<u>…</u>` fails as HTML.
- `{% b %}…{% /b %}` and `{% i %}…{% /i %}` set their content bold and
  italic whatever the style profile's `emphasisFormats` make of `**` and `*`
  (see [Emphasis formats](#emphasis-formats)). They nest and fail like
  `{% u %}` (`INVALID_BOLD`, `INVALID_ITALIC`).
- `{% smallcaps %}Certain Definitions{% /smallcaps %}` sets its content in
  small capitals (`w:smallCaps`) and nothing outside it, so an article title
  `ARTICLE I` then a tab, then
  `{% smallcaps %}Certain Definitions{% /smallcaps %}.` keeps the label and
  the period in ordinary letters. Like `{% u %}`, it nests with bold, italic,
  `{% u %}`, fill-ins and `{% literal %}`, may stand alone as a paragraph,
  and takes no attributes. An empty `{% smallcaps %}` fails with
  `INVALID_SMALL_CAPS`. It works in footnote text too, and a
  `{% xref show="text" /%}` in a footnote may point at a target that holds
  small caps.
- `{% fnref id="price" /%}` places a footnote reference, and a top-level
  `{% footnote id="price" %}See Schedule A.{% /footnote %}` block holds its
  text. Put each block anywhere at the top level, such as after the paragraph
  that references it. A note with several paragraphs puts the tags on their
  own lines and the paragraphs, separated by blank lines, between them. The id
  only pairs a reference with its block: notes are numbered 1, 2, 3 in the
  order of their references. A note may hold bold, italic, `{% u %}`,
  `{% fill %}` and `{% literal %}` text, but no line break, list, table,
  heading or other footnote. Each reference needs exactly one block and each
  block exactly one reference; a reference may sit in a heading, list item,
  quote or table cell, but not inside `{% fill %}` or `{% literal %}`. Errors
  are `INVALID_FOOTNOTE`, `NESTED_FOOTNOTE`, `DUPLICATE_FOOTNOTE_ID`,
  `DUPLICATE_FOOTNOTE_REFERENCE`, `FOOTNOTE_REFERENCE_WITHOUT_BODY` and
  `FOOTNOTE_BODY_WITHOUT_REFERENCE`, each with its line. You can also write `Delivery.[^1]`
  and a separate definition line `[^1]: See Schedule A.` Labels accept ASCII
  letters, digits, hyphens and underscores. Indent continuation lines by
  four spaces and separate paragraphs with a blank line. Both forms can be
  mixed. Escape the opening bracket as `\[^1]` for literal text. When pull
  writes a source it uses the tag form and reports `MARKDOWN_FOOTNOTES_CONVERTED`. A note's size, the space after it
  and what follows its number are the style profile's
  [footnote format](#footnote-format), not the source's:
  `{% paragraph-layout %}` is not allowed in a footnote.
- **Notes to draft.** `{% ntd id="term" %}Services within 30 days{% /ntd %}`
  marks an anchor span in body text, and top-level
  `{% rationale for="term" visibility="external-facing" %}Confirm the delivery period.{% /rationale %}`
  blocks attach notes to it (`visibility="internal"` for notes that must not
  leave the firm). `visibility` is required and exact-case, as in compile;
  any other rationale attribute, such as `precedent="Acme MSA s.4"`, is
  metadata that stays in the source and is never rendered (a misspelling of
  `for` or `visibility` fails). The anchor text always stays in the body. The
  notes mode decides what the notes become; `create --notes <mode>` wins over
  a `notes:` frontmatter key, and the default is `comments`:
  - `comments`: each external-facing note is a Word comment over exactly the
    anchor (author: the frontmatter `author`, else `safe-docx`; date: the
    frontmatter `date`, else the creation epoch). Internal notes are added
    only with `--dangerously-include-internal-comments`, which only comments
    mode takes; every output is then named
    `<stem> - INTERNAL COMMENTS INCLUDED.<ext>`.
  - `footnotes`: each external-facing note is a footnote right after the
    anchor, opened by the style profile's `noteLeadIn` (default
    `Note to Draft:`, `""` for none) in `noteLeadInStyle` (`bold` by default,
    `italic`, `bold-italic` or `plain`). Internal notes are dropped.
  - `none`: every note is dropped.

  Spaces at the start or end of an anchor stay in the body as typed, but the
  note does not cover them: `pay {% ntd id="x" %}the Purchase Price, {% /ntd %}in cash.`
  reads "pay the Purchase Price, in cash." with the comment over
  "the Purchase Price," alone, or the footnote reference right after the
  comma, before the space. (As without notes, the space before a heading's or
  list item's `{% #id %}` annotation is dropped.)

  An anchor may sit inside another anchor, at any depth and even on the same
  boundaries:
  `{% ntd id="outer" %}Sample Provider LLC, a {% ntd id="inner" %}[Delaware]{% /ntd %} limited liability company{% /ntd %}`.
  In comments mode the comments overlap: the outer one covers the whole
  phrase and the inner one "[Delaware]". In footnotes mode each footnote
  follows its own anchor, so the inner reference comes right after
  "[Delaware]" and the outer one after "company".

  An anchor may hold a cross-reference, which stays a live REF field in the
  body:
  `Text {% ntd id="n1" %}as adjusted under {% xref to="s-1-01" /%}{% /ntd %} here.`
  In comments mode the comment covers "as adjusted under Section 1.01", its
  range opening before the field and closing after it; in footnotes mode the
  reference follows the field; in none mode the field simply stays. Every
  number style (`number="bare"`, `number="relative"` and the rest) and
  `show="text"` work there, as does an xref in a nested anchor.

  An anchor holds text, bold, italic, `{% u %}`, `{% smallcaps %}` and
  `{% xref /%}`, and
  may sit in a heading, list item, quote or table cell, but not in a footnote,
  fill-in, literal text, TC entry or signer; it may also sit in another anchor. A comment
  body is the note's paragraphs as plain text joined by spaces; a footnote
  keeps their bold and italic. Errors are `ORPHAN_RATIONALE` (a `for` with no
  anchor), `DUPLICATE_NTD_ID`, `NTD_WITHOUT_RATIONALE`, `INVALID_RATIONALE`,
  `INVALID_NTD` and `INVALID_NOTES_MODE`. The certificate's `notes` check
  confirms each rendered note's placement and that the text of every note
  that is not rendered appears in no part of the package (body, footnotes,
  comments, headers, footers, docProps and every other part), each with a
  negative control. Text the source renders anyway (body, footnotes,
  headers, footers, rendered notes, and the document properties the
  frontmatter writes, such as `title` and `author`, but not settings such as
  `heading-numbers`) is not secret, so an internal
  note may quote the clause it discusses: a note paragraph, or a sentence of
  at least 16 characters, that is part of rendered text is left out of the search,
  after whitespace is collapsed and with letter case kept, and the rest of the
  note, including the whole paragraph when it holds more than the quote, is
  still searched. The check's `leak.checkedTexts` counts the texts searched,
  `leak.shownTexts` those left out as rendered text, and
  `leak.fullyShownNotes` the dropped notes with nothing left to search (the
  summary line counts them as `only quoting text the document shows`). The
  leak negative controls run whenever anything is searched, and are
  `not applicable` only when no dropped note has anything left to search. `pull` refuses a source with
  notes (`PULL_NOTES_UNSUPPORTED`) before reading the certificate or the
  edited DOCX, and writes nothing. In comments mode an anchor cannot sit in a
  heading or list item that a text cross-reference (`show="text"`) shows.
- `{% xref to="escrow-release" /%}` is a cross-reference: a Word REF field
  that shows the number of the list item marked `{% #escrow-release %}` and
  updates when the document is renumbered. Mark the target by ending a
  numbered list item (or a heading, which becomes a bookmark only) with
  `{% #id %}`, where the id is lowercase kebab-case and unique in the
  document. In the output, each id is a Word bookmark with its hyphens turned
  into underscores (`escrow_release`). A longer id than Word's 40-character
  limit keeps 31 characters plus an 8-digit hash. The field shows the full
  number by default, `2(a)(i)`, as Word writes it (the period of `2.` is
  dropped before `(`). `number="paragraph"` shows the item's own number,
  `(i)`. `format="section"` puts `Section ` in front, as plain text. The
  field is a hyperlink to its target (Ctrl-click in Word) and carries the
  number as its cached result, so the document reads correctly before
  anyone updates fields. An xref must name a numbered list item or, with
  `heading-numbers: legal` (below), a numbered heading. An xref may sit in body text, a list item, a quote, a
  table cell or a footnote, but not inside `{% fill %}` or `{% literal %}`.
  A reference may also be typed as plain text ("Section 2(b)"); only
  `--warn-on-bare-xref` reports it, as `warning XREF_BARE_TEXT` (see `validate --create`
  above).
  Errors are `XREF_UNKNOWN_ID` (naming the missing id),
  `XREF_TARGET_NOT_NUMBERED`, `INVALID_CROSS_REFERENCE`, `INVALID_ID`,
  `ID_PLACEMENT`, `DUPLICATE_ID` and `ID_COLLISION`, each with its line.
- `{% xref to="adjustment-b-ii" number="relative" /%}` shows the number
  relative to where the xref sits: Word's `\r` switch
  (` REF adjustment_b_ii \r \h `). It is the full number less the leading
  levels the target shares with that place, and the target's own level is
  always kept. From inside `Section 2.02(a)` it reads `(b)(ii)`, from
  `2.02(b)(i)` or the target itself `(ii)`, and from `Section 2.03(a)` or
  another Article `Section 2.02(b)(ii)`. Word measures the place from the
  last numbered paragraph of the target's own list at or before the xref's
  paragraph, not from the xref's paragraph. So a plain paragraph or table
  cell under `Section 2.02` reads `(b)`, and an xref under the headings to
  an item of a list before them reads `(b)` when that list last numbered
  `2(b)`. In a footnote the number is full. When the document is
  renumbered, the field follows once fields are updated (measured in Word
  16.114, `scripts/oracle/word/evidence/issue-1258-word-16.114.json`).
  `number="relative"` takes no `format`. LibreOffice, which renders the PDF,
  numbers some places differently, so these fail with their line:
  - `XREF_RELATIVE_ACROSS_LISTS`: to an item of an ordered list outside
    numbered headings, the xref must sit before every such list, or after an
    item of its target's own list (lists that continue each other count as
    one), with no other list starting in between;
  - `XREF_FULL_NUMBER_UNDER_ARTICLE`: to a clause placed directly under an
    Article, the xref must sit in or after that Article's clauses, before
    the next heading, where both show `(a)`; elsewhere Word shows
    `ARTICLE II(a)` and LibreOffice `Section 2.01(a)`. Relative xrefs to
    other targets may sit among such clauses (measured in
    `scripts/oracle/word/evidence/issue-1284-word-16.114.json`).
- `{% xref to="s-org" number="bare" /%}` shows the number of a numbered
  heading, or of a clause under a Section, without the word of its label, so one word can stand before several numbers:
  `Sections {% xref to="s-org" number="bare" /%} and {% xref to="s-auth" number="bare" /%}`
  reads "Sections 1.01 and 1.02". It is Word's `\t` switch on the full
  number (` REF s_org \w \t \h `), which suppresses the label's words and
  keeps its numbers and delimiters: a Section reads `1.01`, an Article
  `II` and a clause under a Section `1.02(b)(iii)`. Each is a live REF field in the profile's cross-reference character
  style, and it follows a renumbering once fields are updated. Only a heading
  numbered by `heading-numbers: legal`, or a clause under one, has a word to drop: a bare xref to a
  list item or a run-in paragraph fails with `XREF_BARE_WITHOUT_LABEL_WORD`
  (use the default full number, which is the same), and `number="bare"`
  takes no `format`. Word 16.115 gives these numbers both as
  cached and after a field update that renumbers the targets
  (`scripts/oracle/word/evidence/issue-1759-word-16.115.json`). A bare xref
  to a clause directly under an Article, before any Section, fails with
  `XREF_BARE_CLAUSE_UNSUPPORTED`: Word's result there is not verified.
  LibreOffice ignores `\t` and shows the full number, so a document opened
  there reads "Sections Section 1.01 and Section 1.02". The PDF `create`
  renders is therefore made from a copy of the DOCX in which each bare REF
  field is replaced by its cached text; the PDF reads "Sections 1.01 and
  1.02", and the word check expects that. The delivered DOCX keeps the live
  fields. The verification record's `pdf.renderCopy` and the summary line
  give the number of fields replaced, so the PDF is not taken as
  LibreOffice's own rendering of those fields.
- `{% xref to="s-org" number="bare" label="Sections" /%}` writes its label
  and one space just before the field, in the same cross-reference
  character style, so `{% xref to="s-org" number="bare" label="Sections" /%} and {% xref to="s-auth" number="bare" /%}`
  reads "Sections 1.01 and 1.02" with "Sections 1.01" styled as one
  reference, as house styles that underline the keyword with the first number
  ("Sections 1.01", "Article II") want. The label is literal text outside the
  field: it never renumbers or pluralizes, and it follows the profile's style
  (none without `crossReference`). Only `number="bare"` takes a label: a
  full or paragraph number already shows its word ("Section 1.01"), a
  relative one changes with where it sits, a text reference never takes the
  style, and with `style="none"` the label would be plain text you can type;
  each fails with `INVALID_CROSS_REFERENCE`, as does an empty label, one with
  edge whitespace (create writes the one space), a control character, tab or
  line break (raw or as `\n`/`\t`; a raw control character a Word document
  cannot hold fails earlier for the whole source as `INVALID_CHARACTER`, and
  a raw tab or line break inside the quotes as `INVALID_CREATION_MARKDOC`), a Markdoc tag delimiter (`{%`, `%}`), and,
  under `fill-ins: brackets`, a bracket. The verification
  checks read the label as text of the paragraph (and of a note-to-draft
  anchor holding it), and the `crossReferenceStyles` check expects every
  character of the label and its space in the style, read exactly (so a line
  break in place of its space fails); with a label it runs even without
  `crossReference` in the profile, then expecting the label unstyled. `pull` keeps the tag
  when it rewrites the words around it; an edit to the label's own text is
  refused as `PULL_EDIT_IN_GENERATED_TEXT`, like the `Section ` of
  `format="section"`.
- `{% xref to="s-2-01" suffix="(a)" /%}` writes clause parts just after the
  field, in the same cross-reference character style, so it reads
  "Section 2.01(a)" styled as one reference when clause (a) has no
  `{% #id %}` of its own (#1824; `auto-xref` writes it for such a
  reference). The suffix is text: it never renumbers. It is one or more
  letters or numbers in parentheses (`(a)`, `(a)(ii)`); any other value, a
  suffix on `show="text"` and one with `style="none"` fail with
  `INVALID_CROSS_REFERENCE`. The checks read it as text of the paragraph,
  the `crossReferenceStyles` check expects each of its characters in the
  style (running without `crossReference` too, expecting it unstyled), and
  `pull` keeps it with the tag and refuses an edit inside it as
  `PULL_EDIT_IN_GENERATED_TEXT`.
- `{% xref to="purchase-price-adjustment" show="text" /%}` shows the target's
  text instead of its number. This is a REF field with no number switch
  (` REF purchase_price_adjustment \h `), the field Word's Insert >
  Cross-reference writes for "Bookmark text". It shows the text of the heading
  or list item without its number, so a text reference to
  `Section 1.01 Purchase Price Adjustment` shows `Purchase Price Adjustment`.
  Footnote reference marks are left out too, and a fill keeps its brackets.
  The target may be any heading or list item with an id, numbered or not.
  Word copies the target's own formatting into the result, keeping an
  italic word italic and a fill highlighted, so the cached result does the
  same. `show="text"` takes no `number` or `format`. It cannot sit inside
  bold, italic, `{% u %}` or `{% smallcaps %}`, because Word drops that formatting when it
  updates the field (`INVALID_CROSS_REFERENCE`). In a bold table header row
  it is not bolded. A text target that holds an xref or a line break, or has
  no text, fails with `XREF_TEXT_TARGET_UNSUPPORTED`. When the heading is
  reworded in Word, the reference follows once fields are updated, with two
  exceptions measured in Word 16.114
  (`scripts/oracle/word/evidence/issue-1259-word-16.114.json`). The bookmark
  covers the heading's text but stops before its paragraph mark, the same
  extent Word gives a heading of its own:
  - Text typed at the start of the heading, or anywhere inside it, stays in
    the bookmark.
  - Text typed at the very end of the heading lands after the bookmark, so
    the reference keeps the old text. Replacing the heading's last word
    does the same: "Purchase Price Adjustment" edited to "Purchase Price
    True-Up" leaves the reference showing "Purchase Price". Type new words
    before the heading's last character, and delete old ones afterwards.
    Word's own heading-text cross-reference uses a bookmark of the same
    extent and behaves the same way.
  - Selecting the whole heading text and typing over it deletes the
    bookmark. Every reference to the heading, number or text, then shows
    "Error! Reference source not found." Edit inside the text instead.
- Frontmatter `heading-numbers: legal` numbers the headings. Each `##` is
  `ARTICLE I`, `ARTICLE II`, …, and each `###` is `Section 1.01`,
  `Section 1.02`, …, restarting under each Article. The title (`#`) is not
  numbered. A heading may hold only its text, or start with its own number
  as the reader sees it (see below). The numbers come from the Heading 1 and
  Heading 2 styles, so a paragraph set to Heading 2 in Word becomes the next
  Section, and every later number and cross-reference follows when fields
  are updated. Ordered lists under a numbered heading are its clauses:
  `1.` is `(a)`, a nested list `(i)`, then `(A)`. They start again at `(a)`
  under each heading. The first list under a heading starts at `1.`, and a
  later list under the same heading continues the one before it
  (`HEADING_LIST_START` otherwise). An xref to a heading shows its label in
  both forms (`Section 2.04`). An xref to a clause shows `Section 2.04(b)(i)`,
  or `(i)` with `number="paragraph"`. `format="section"` is refused for these
  targets, because their number already includes the word. A `###` needs a
  `##` before it (`HEADING_NUMBER_SKIPS_LEVEL`). Clauses may sit directly
  under an Article only when no Section of it follows
  (`SECTION_AFTER_ARTICLE_CLAUSES`: Word would number that Section N.02).
  An xref to such a clause must use `number="paragraph"`
  (`XREF_FULL_NUMBER_UNDER_ARTICLE`), because Word shows its full number as
  `ARTICLE II(a)` and LibreOffice as `Section 2.01(a)`. Without the key,
  headings are unnumbered and a literal number (`## 2.04 Purchase Price`) is
  plain text.

  So that the source reads like the agreement, a `##` heading may start with
  its own Article number and a `###` heading with its Section number:

  ```markdoc
  ---
  heading-numbers: legal
  ---
  # Sample Supply Agreement

  ## ARTICLE I — Definitions

  ### Section 1.01 Defined Terms.

  ### Section 1.02 Interpretation.

  ## ARTICLE II — Supply

  ### Section 2.01 Orders.

  Orders are placed under {% xref to="art-2" /%}, as {% xref to="s-1-01" /%} defines them.
  ```

  The word is matched in any case (`ARTICLE`, `Article`; `SECTION`,
  `Section`), and the number must be written as the numbering writes it:
  upper Roman for an Article, `N.NN` for a Section. After an Article number
  comes an em dash, en dash or colon (spaces around it optional), a hyphen
  or period and a space (`Article IV-A` and `Article IV.A` cite part of an
  Article, so they are not read as numbers), or only spaces; after a Section
  number, spaces (`### Section 4.02 - Title` is refused, not read as the
  title "- Title"). The number must be the one create computes for the
  heading: `### Section 1.03` where the heading is Section 1.02, or
  `### Section 1.2` without the numbering's zero, fails with
  `HEADING_NUMBER_MISMATCH`, which names the line, the typed number and the
  computed one (details `{ line, typed, computed }`); create never renumbers
  a literal. The check runs once the rest of the source has validated, so a
  structural error such as `SECTION_AFTER_ARTICLE_CLAUSES` is reported
  first. The word, the number and the separator are dropped,
  so the document is the same as from the source without them; the rest of
  the heading keeps its own punctuation (`Defined Terms.`). A heading with a
  number and no `{% #id %}` gets one from its number: `art-1`, `art-2` for
  Articles and `s-1-01`, `s-2-01` for Sections (the number with its point as
  a hyphen). An explicit `{% #id %}` wins. An assigned id that another
  heading or list item names explicitly fails with `DUPLICATE_ID`, naming
  both lines. Headings with and without numbers mix freely. A number-like
  start create cannot read as one, such as `### Section 2.04. Terms` (a
  period after a Section number), `## ARTICLE IV` with no text after it, or
  a number inside bold, fails with `DUPLICATE_HEADING_NUMBER`. A heading
  that starts with a regulation number (`### Section 1.409 Regulations`) is
  heading text: three digits after the point are read as a Section number
  only once the Article's Sections number from 100. `pull` reads such a source, and a source it writes after an edit
  holds the headings without their numbers and with their ids written out,
  which builds the same document.

  A heading that should not be numbered, such as RECITALS, AGREEMENT or an
  exhibit caption, is written as another `#`. The first `#` is the document
  title, in the Title style: centered, bold, 14 pt (the profile's
  `titleSizePt`). Every later `#` takes the Title style too, unless the style
  profile formats it apart (below). Each is kept with the next paragraph and
  never numbered, so it does not move the Article and Section count. The table of contents does
  not list a `#`; wrap its text in `{% tc level=1 %}` to add it. It takes an
  id like any heading, so `{% xref to="recitals" show="text" /%}` shows
  `RECITALS`:

  ```markdoc
  ---
  heading-numbers: legal
  ---
  # Asset Purchase Agreement

  {% toc /%}

  # RECITALS {% #recitals %}

  The Seller owns the Business.

  # AGREEMENT

  The parties agree as follows.

  ## Definitions

  # {% tc level=1 %}EXHIBIT A{% /tc %}
  ```

  `{% center %}**EXHIBIT A**{% /center %}` is a body paragraph instead: it
  keeps the body font size and has no heading style.

  Many forms set these captions apart from the title, such as RECITALS
  centred, underlined and not bold at the body size. The style profile's
  `headingFormats` formats the title and every later `#` separately (see
  [Heading formats](#heading-formats)):

  ```json
  {
    "headingFormats": {
      "title": { "sizePt": 16, "bold": true },
      "unnumbered": { "sizePt": 12, "bold": false, "underline": "single", "align": "center", "caps": true }
    }
  }
  ```

  With this profile, RECITALS, AGREEMENT and EXHIBIT A above take the
  Unnumbered Heading style, based on Title, and keep everything a `#` does.
- A source holding a control character that a Word document cannot hold
  (U+0000–U+001F other than tab, line feed and carriage return) fails with
  `INVALID_CHARACTER` and its line.
- Bare brackets are ordinary text, never highlighted and never an error, even
  when unbalanced: `"[t]he Company"`, `[sic]`, `Section 2[(b)]`. A legend is
  never highlighted, so `{% fill %}` is not allowed inside it.
- Frontmatter `fill-ins: brackets` restores the v0.24 behaviour, where every
  `[…]` is a highlighted fill-in and must balance. In that mode,
  `{% literal %}…{% /literal %}` keeps brackets plain, and raw brackets inside
  a `{% fill %}` still count, so a bracketed blank that crosses the tag ends
  at its own `]`.
- Ordered lists get real `1.` / `(a)` / `(i)` numbering. Each top-level list
  starts at its first marker; nested lists always start at (a) or (i).
- A line ending in `\` is a line break. In a justified paragraph, the line
  before the break keeps normal word spacing: every created document sets
  Word's `w:doNotExpandShiftReturn`, which LibreOffice honours too.
- `{% paragraph-layout %}…{% /paragraph-layout %}` gives body paragraphs their own layout, from a
  closed vocabulary: `align` is `left`, `center`, `right` or `justify`;
  `indent-left`, `indent-first` and `indent-hanging` are `0.25` to `6.5`
  inches in steps of `0.25` (`0.25`, `0.5`, `0.75`, …, `6.5`). `indent-left` moves
  every line in from the left margin; with `indent-first` the first line
  starts that much further right (`w:firstLine`), and with `indent-hanging`
  that much further left. A hanging indent needs an `indent-left` at least as
  large, and a paragraph takes `indent-first` or `indent-hanging`, not both.
  Every line must start before the right margin: `indent-left`, plus
  `indent-first` for the first line, must be less than the text width,
  which is 8.5 inches less twice the profile's `marginsIn` (6.5 with the
  default 1-inch margins, so `6.25` is the widest indent there). An indent
  that reaches the margin fails with `INVALID_PARAGRAPH_LAYOUT` before any
  output. The rule only guarantees each line some width: a column narrower
  than a word, such as the quarter inch `indent-left="6.25"` leaves, makes
  the renderer split the word across lines, and the PDF word check then
  refuses the build (`CREATION_PDF_FAILED` or `CREATION_PDF_WORDS_MISMATCH`)
  and publishes nothing. Numbers may be quoted or not (`indent-left=0.5`). Each paragraph
  inside the tag gets the same layout, and the tag holds what
  `{% center %}` holds, line breaks included:

  ```markdoc
  {% paragraph-layout indent-left="0.5" indent-hanging="0.5" %}
  "Affiliate" means any entity that controls, is controlled by, or is under common control with a party.

  "Services" means the services described in each statement of work.
  {% /paragraph-layout %}

  {% paragraph-layout align="left" indent-left="0.5" %}Acme Corporation\
  1 Example Street\
  Example City, ST 00000{% /paragraph-layout %}

  {% paragraph-layout indent-first="0.5" %}The Seller shall deliver the Shares at Closing.{% /paragraph-layout %}
  ```

  Two flags control page breaks: `keep-with-next=true` keeps the paragraph on
  the same page as the paragraph after it (`w:keepNext`), so a caption such as
  "If to the Buyer:" does not end a page alone, and `keep-lines=true` keeps
  every line of the paragraph on one page (`w:keepLines`). A flag may stand
  alone or with the other attributes. On a paragraph that `create` already
  keeps with the next one (before a legend or a first signer), the flag adds
  nothing and the paragraph still gets one `w:keepNext`. `pull` writes both
  flags back:

  ```markdoc
  {% paragraph-layout align="left" indent-left="0.5" keep-with-next=true %}If to the Buyer:{% /paragraph-layout %}
  ```

  The flags also take their WordprocessingML names, `keepNext=true` and
  `keepLines=true`, since they mean exactly what `w:keepNext` and
  `w:keepLines` mean. `create` reads them as `keep-with-next` and
  `keep-lines` (the document is the same either way). Every tag `pull`
  writes anew, for an added or retyped paragraph, uses the canonical names; a
  tag `pull` keeps around a wording edit keeps the spelling the source wrote. The other attributes have no OOXML aliases, because
  their values differ from OOXML's: indents are in inches, never twips (`w:ind
  w:left="720"` is `indent-left="0.5"`), and `align="justify"` is `w:jc`
  `both`.

  `style="Definition"` applies a [named paragraph style](#named-paragraph-styles)
  that the style profile defines, in place of direct formatting; the other
  attributes then override it.

  `tabs="..."` sets the paragraph's tab stops (`w:tabs`). Stops are separated
  by commas, and each is a position, an alignment and an optional leader:

  - the position is in inches from the left margin, `0.25` to `7.5` in steps
    of `0.25`, never twips (`w:tab w:pos="9360"` is `6.5`), and the stops are
    listed from left to right, one per position;
  - the alignment is `left` (text after the TAB starts at the stop), `center`
    (it is centred on the stop), `right` (it ends at the stop) or `decimal`
    (its decimal point sits on the stop);
  - the leader is `none` (the default), `dot`, `hyphen` or `underscore`: the
    character that fills the space the TAB spans.

  Inside a `{% paragraph-layout %}`, a TAB character typed in the text
  becomes a tab (`w:tab`) that moves to the next stop, with the formatting
  of the text it sits in: inside `{% u %}` its gap is underlined, as in
  `By: {% u %}<TAB>{% /u %}`. There is no escape for it, and `&#9;` means
  the same. Outside the tag a TAB stays text, as
  before. Markdown drops the whitespace at the start and end of a line, so
  a TAB there fails with `INVALID_PARAGRAPH_LAYOUT` and its line rather than
  vanishing (lines end at LF, CRLF or a lone CR). A TAB that ends a
  paragraph, as on a signature line, goes before the closing tag on the same
  line or before a line break (`\`), and `&#9;` is kept anywhere. Whitespace
  beside a tag standing alone on its line is not text, and a line holding
  only whitespace is a blank line between paragraphs. A
  paragraph in a [named style](#named-paragraph-styles) that has `tabs`
  keeps those stops, and the paragraph's own `tabs` are added to them; a
  stop at the same position replaces the style's, as Word reads them.
  `tab` and `tabStops` (the WordprocessingML names) are named in the error
  as meaning `tabs` but not accepted.

  These recipes use only `{% paragraph-layout %}` attributes, except the
  last signature page, a borderless `{% table %}`. `<TAB>` marks a TAB
  character.

  An exhibit index. The hanging indent and the stop are both at 1.5 inches,
  so each title starts at the stop, and a long title wraps under the title
  rather than under the label:

  ```markdoc
  {% paragraph-layout align="left" indent-left="1.5" indent-hanging="1.5" tabs="1.5 left" %}
  Exhibit A<TAB>Form of Statement of Work

  Exhibit B<TAB>Form of Acceptance Certificate
  {% /paragraph-layout %}
  ```

  A table-of-contents line, written by hand. The number sits at the margin,
  the title at a left stop, and the page number at a right stop on the
  6.5-inch right margin (Letter with 1-inch margins), with dot leaders up to
  it. A `{% toc /%}` builds the same lines from the headings, with field
  page numbers.

  ```markdoc
  {% paragraph-layout align="left" tabs="0.5 left, 6.5 right dot" %}1.<TAB>Definitions<TAB>1{% /paragraph-layout %}
  ```

  A signature line. The TAB after `By:` draws an underscore leader to the
  stop at 3.5 inches, and the line break keeps it at the end of the line:

  ```markdoc
  {% paragraph-layout align="left" tabs="3.5 left underscore" keep-with-next=true %}By:<TAB>\
  Name: Jane Doe\
  Title: Chief Executive Officer{% /paragraph-layout %}
  ```

  **Signature blocks.** Use one `signature-block` per party. Put each
  tag on its own line and type the lines and blank lines as they should
  appear. Markdown emphasis and HTML entities in the wording stay literal.
  The block sets the indentation of By, Name, Title, Its and Date labels
  even if their source lines are indented. Use `party=""` to continue
  without repeating the label.

  ```markdoc
  {% signature-block party="SELLER:" %}
  SAMPLE HOLDINGS LLC

  By: ____
  Name: Jane Roe
  Title: Manager
  {% /signature-block %}

  {% signature-block party="BUYER:" %}
  SAMPLE ACQUISITION CORP.

  By: Sample Parent LP, its Manager

  By: ____
  Name: John Doe
  Title: President
  {% /signature-block %}
  ```

  The label starts at the margin. The other text starts and wraps at
  `signatureTabIn` (3.5 inches by default for these blocks). A line with
  `By:` and one or more underscores draws a rule to `signatureRuleEndIn`
  (6.25 inches from the margin). The rule and the labels `Name:`, `Title:`,
  `Its:` and `Date:` start `signatureNameIndentIn` (0.5 inches) beyond
  the column. Allow at least two ems for `By:` and more than one em per
  party-label character before the column. Edit the party label in the
  source. Set these values in the style profile in quarter-inch steps,
  with the rule end beyond the labels and inside the text width.
  To place an e-signature marker, write
  `By: {% esign-anchor %}{{sig:Alice}}{% /esign-anchor %}____`.
  Each block is a single paragraph kept together when it fits on a page.
  Pull preserves the tag and the typed underscores when you edit a name.

  A signature page. For custom layouts, use `paragraph-layout` as below.
  `{% page-break /%}` starts the page, and each party's
  block is one paragraph: `\` line breaks separate the party name, the By
  line, the name and the title, so the block reads back in that order.
  `keep-lines=true` keeps a block on one page, which works for a block that
  fits on a page. `keep-with-next=true` keeps it on the page of the block
  after it; set it only on blocks that fit on one page together. A TAB inside
  `{% u %}` draws the signature rule, underlined up to the stop at 3.5 inches.
  An entity that signs through another adds a `By:` line for it, as the
  second block does, and a `Date:` line is added the same way:

  ```markdoc
  {% legend %}[Signature page follows.]{% /legend %}

  {% page-break /%}

  {% paragraph-layout tabs="3.5 left" keep-lines=true keep-with-next=true %}**SAMPLE PROVIDER LLC**\
  By: {% u %}<TAB>{% /u %}\
  Name: {% fill %}Name{% /fill %}\
  Title: {% fill %}Title{% /fill %}{% /paragraph-layout %}

  {% paragraph-layout tabs="3.5 left" keep-lines=true %}**SAMPLE CUSTOMER INC.**\
  By: Sample Parent LP, its Manager\
  By: {% u %}<TAB>{% /u %}\
  Name: {% fill %}Name{% /fill %}\
  Title: {% fill %}Title{% /fill %}{% /paragraph-layout %}
  ```

  Two blocks side by side are one paragraph with three stops. The first
  party's rule ends at 3 inches, and the second party's lines start at 3.5
  inches, with its rule ending at 6.5. On a line with a rule, one more TAB
  after the underlined TAB reaches the second column; a line without a rule
  needs two TABs. Nothing is drawn but the rules, so there are no borders. The
  stops suit Letter with 1-inch margins, where the text is 6.5 inches wide;
  with other margins, move them so the last stop is at the right margin
  (`2.5 left, 3 left, 5.5 left` for 1.5-inch margins):

  ```markdoc
  {% paragraph-layout tabs="3 left, 3.5 left, 6.5 left" keep-lines=true %}**SAMPLE PROVIDER LLC**<TAB><TAB>**SAMPLE CUSTOMER INC.**\
  By: {% u %}<TAB>{% /u %}<TAB>By: {% u %}<TAB>{% /u %}\
  Name: {% fill %}Name{% /fill %}<TAB><TAB>Name: {% fill %}Name{% /fill %}\
  Title: {% fill %}Title{% /fill %}<TAB><TAB>Title: {% fill %}Title{% /fill %}{% /paragraph-layout %}
  ```

  Each line of each column must fit its column: a first-column line that
  reaches the first stop pushes its TABs to later stops, and a line that wraps
  moves the rest of the row. The paragraph reads back row by row (both party
  names, then both By lines), not one party after the other. For long names,
  use stacked blocks or a borderless table.

  Side by side in a borderless table, each party's block is one cell, so a
  long name wraps inside its own column and each block reads back, and pulls,
  one party at a time: an edit to one party's name is written into that
  cell's lines only. `borders="none"` draws no line, and the table starts
  with `---`, so it has no header row (which would be bold and repeat). A cell
  is one paragraph: `\` line breaks separate the party label, the party name,
  a blank line, the By line, the name and the title, in plain capitals with
  no bold or shading. A cell has no tab stops, so the signature rule is typed
  underscores, 30 of them, which fit a column half of a 6.5-inch text width.
  The page starts with `{% page-break /%}` and the IN WITNESS WHEREOF line,
  with a half-inch first-line indent and kept with the table (a page break
  cannot come right before a table):

  ```markdoc
  {% page-break /%}

  {% paragraph-layout indent-first="0.5" keep-with-next=true %}IN WITNESS WHEREOF, the parties have executed this Agreement as of the date first written above.{% /paragraph-layout %}

  {% table borders="none" %}
  ---
  * BUYER:\
    ACME MANUFACTURING, INC.\
    \
    By: ______________________________\
    Name: Jane Doe\
    Title: Chief Executive Officer
  * SELLER:\
    NORTHEAST LOGISTICS LLC, a Delaware limited liability company\
    \
    By: ______________________________\
    Name: John Smith\
    Title: Manager
  {% /table %}
  ```

  A party's lines in a column, the traditional stacked form. With
  `indent-left="3.5" indent-hanging="3.5"` the first line starts at the
  margin, where the label sits, and every later line, a wrapped party name
  included, starts at 3.5 inches, so a long name needs no hand-made breaks.
  The stop at 3.5 inches takes the TAB after the label to the column, and
  the stop at 6.25 ends the signature rule a quarter inch short of the right
  margin (Letter with 1-inch margins); LibreOffice sets a rule that ends on
  the margin itself on a line of its own. Indents go up to the text width, so the
  column can sit anywhere short of the right margin:

  ```markdoc
  {% paragraph-layout align="left" indent-left="3.5" indent-hanging="3.5" tabs="3.5 left, 6.25 left" keep-lines=true %}BUYER:<TAB>NORTHWIND HOLDINGS AND INDUSTRIAL MANUFACTURING ACQUISITION COMPANY, LLC, a Delaware limited liability company\
  By: {% u %}<TAB>{% /u %}\
  Name: {% fill %}Name{% /fill %}\
  Title: {% fill %}Title{% /fill %}{% /paragraph-layout %}
  ```

  The same layout as a named style, for a page of parties: `"Signature
  Column": {"align": "left", "indentLeftIn": 3.5, "indentHangingIn": 3.5,
  "tabs": "3.5 left, 6.25 left", "keepLines": true}`, used as
  `{% paragraph-layout style="Signature Column" %}`.

  `{% signer %}` stays the one-line form, a name and a date. When a reviewer
  fills in a block in Word, `pull` writes a fill-in replaced with plain text
  back into the source. When text typed inside the highlighted fill-in keeps
  the highlight, `pull` writes the text as plain text and reports the
  highlight it drops (`PULL_DIRECT_FORMATTING`), so the pull is incomplete.
  Add or copy a party in the source, not in Word: `pull` writes a block copied
  in Word only in part (without the underlined rule, its fill-ins as plain
  bracketed text) and reports the difference, leaving the pull incomplete.

  To use one layout many times, define a named style with `tabs` in the
  style profile, such as `"Exhibit Index": {"align": "left", "indentLeftIn":
  1.5, "indentHangingIn": 1.5, "tabs": "1.5 left"}`. Each entry is then
  `{% paragraph-layout style="Exhibit Index" %}`.

  A tag without an attribute or text, a value outside its list, a `tabs` value
  that does not parse, a flag set to anything but `true`, a hanging indent
  larger than the left indent, or both
  spellings of one flag (`keepNext=true keep-with-next=true`) fails with
  `INVALID_PARAGRAPH_LAYOUT`. A value outside its list is reported with what
  the attribute means and its unit, and with its inch value when it reads as
  twips (`indent-left="720"`). An unknown attribute fails with
  `UNSUPPORTED_CREATION_ATTRIBUTE`; when it is an OOXML name (`left`,
  `firstLine`, `hanging`, `jc`) or a near miss of an attribute's name
  (`keepnext`, `keep_with_next`, `indent_left`), the error names the attribute
  meant and repeats its hint.
- `{% run-in-paragraph level="…" heading="…" %}…{% /run-in-paragraph %}` writes a
  paragraph in the run-in house style, its live number and heading running into
  the body text: `level` is `article` ("2."), `section` ("2.01", zero-padded,
  restarting under each article), `clause` ("(a)") or `subclause` ("(i)"),
  carried by a real Word multilevel list. The heading (required for an article
  or a section) is bold for an article and underlined below it, and gets a
  period unless it ends in punctuation. A `{% #id %}` on the tag makes it an
  xref target: `{% xref to="scope" format="section" /%}` reads "Section
  2.01(a)", and `number="paragraph"` reads "(a)".

  ```markdoc
  {% run-in-paragraph level="article" heading="Investment Management Services" /%}

  {% run-in-paragraph level="section" heading="Engagement" #engagement %}
  The Manager is appointed to manage the Account.
  {% /run-in-paragraph %}

  {% run-in-paragraph level="clause" heading="Scope" #scope %}
  The Manager shall manage the assets described in {% xref to="engagement" format="section" /%}.
  {% /run-in-paragraph %}
  ```

  Each level needs the level above it (`RUN_IN_SKIPS_LEVEL`), run-in paragraphs
  do not mix with `heading-numbers` (`RUN_IN_WITH_HEADING_NUMBERS`; there,
  `headingFormats` `runIn` runs `###` headings in, see [Heading
  formats](#heading-formats)), and a text
  or relative xref to one fails with `XREF_RUN_IN_FORM_UNSUPPORTED`. `pull`
  does not yet map edits inside run-in paragraphs; it reports them unmapped.
- `{% table widths="50,50" borders="none" %}` holds one Markdoc table, each
  cell one paragraph. `widths` sets the relative column widths, one positive
  number per column (equal columns by default). `borders` is `all` (the
  default: every edge and the rules between rows and columns, a single
  half-point black line), `outer` (the four edges only) or `none` (no line,
  for a layout table such as signature blocks side by side). An edge without
  a line is written as `w:val="none"` rather than left out, so a table
  style's table borders cannot draw it; `create` writes no table style and no
  cell borders. Rows before the first `---` are the header row, bold and
  repeated on each page; a table that starts with `---` has none. Any other
  `borders` value fails with `INVALID_TABLE_BORDERS`. `pull` writes edits to
  the cells' text but not table layout: widths or borders changed in Word are
  reported (`PULL_TABLE_STRUCTURE`). Word drops a borderless table's `none`
  edges on save; when the default table style, with the styles it is based
  on, draws no table or cell border, that reads as the same table.
- `{% toc /%}` writes a table of contents: a TOC field (`TOC \f \l "1-3" \n`,
  no page numbers) whose entries are already written, so it reads right before
  anyone updates fields. It lists each `##` and `###` heading (with its number
  under `heading-numbers: legal`), each run-in article and section ("2.01
  Engagement"), and each `{% tc level=1 %}…{% /tc %}` entry, whose content also
  shows where it sits. The build checks the cached entries against the
  document's TC fields (`checks.tableOfContents`), so a stale one fails.
  `{% toc page-numbers=true /%}` adds page numbers: the field is
  `TOC \f \l "1-3"`, each entry ends in a tab, which the `toc 1`–`toc 3`
  styles lead with dots to a right tab at the right margin, and a
  `PAGEREF _Toc… \h` field to a hidden bookmark on the paragraph holding the
  entry's TC field. With PDF generation enabled, LibreOffice supplies the page
  numbers. The first build caches none. Each later build caches the page
  each heading was printed on in the render before (in its section's
  numerals, restarts included), and the build stops when a render prints
  every heading on the page its DOCX caches. The published PDF is that last
  render, and the PDF word check expects each number after its leader. When
  three renders do not agree, or a heading cannot be found in the PDF, the
  build fails with `CREATION_PDF_TOC_PAGES_MISMATCH` and publishes nothing;
  `pdf.tableOfContentsPages` in the certificate or failure report gives each
  entry's PDF page, printed number and cached number. A number is the page
  where the heading's paragraph starts; Word's own "Update entire table"
  takes it from the TC field at the end of that paragraph, which differs only
  when the paragraph itself breaks across pages. A contents entry made only
  of the leader's character (a heading `...`) reads the same as a leader in
  the PDF text, so the word check may fail such a document rather than
  guess. The pagination is
  LibreOffice's, and Word may lay the document out differently; updating
  fields in Word recomputes the numbers. By default, with `--no-pdf`, or without
  LibreOffice or pdftotext (and no `--require-pdf`), the DOCX is still built,
  each contents page number is empty, and the build warns
  `TOC_PAGE_NUMBERS_NOT_CACHED` (also when a later render does not run, as
  none of the measured numbers is then confirmed): the reader fills them by updating fields
  (in Word, Update Field, then Update page numbers only). No field is marked
  dirty, so Word opens the file without a prompt. The certificate records the
  cached numbers (`tableOfContentsPages`), and `pull` rebuilds with them;
  page numbers Word updated in the edited DOCX are not edits.
- `{% page-break /%}` starts the next block on a new page, including a table.
  Consecutive breaks collapse to one (`DUPLICATE_PAGE_BREAK`). A section
  already starts a new page, so a break immediately before it is dropped
  (`PAGE_BREAK_BEFORE_SECTION`). A final break with no following block is
  dropped (`DANGLING_PAGE_BREAK`). Both `create` and `validate --create` report
  these adjustments as warnings at the break line.
- `{% section %}` starts a next-page section. With no `footer` or
  `page-numbers` attribute, the section keeps the previous section's footer.
  `page-numbers=false` alone gives the section its own empty footer. The
  same holds for the header (below): with no `header` or `header-first`
  attribute, the section keeps the previous section's header.

#### Named paragraph styles

A `{% paragraph-layout %}` writes its layout on each paragraph as direct
formatting. To give a kind of paragraph a style a reader can apply in Word,
and that a later house-style change edits in one place, define it in the
style profile under `paragraphStyles` and name it with `style`:

```json
{
  "paragraphStyles": {
    "Definition": { "basedOn": "Normal", "indentLeftIn": 0.5, "indentHangingIn": 0.5 }
  }
}
```

```markdoc
{% paragraph-layout style="Definition" %}
"Services" means the services described in a statement of work.

"Term" has the meaning given in Section 9.
{% /paragraph-layout %}
```

Every named style is written to styles.xml as a paragraph style, whether the
source uses it or not, and each paragraph of the tag carries `w:pStyle`
with no direct `w:ind`: the indents come from the style. A style takes the
paragraph-layout vocabulary in the profile's units: `align` (`left`,
`center`, `right`, `justify`), `indentLeftIn`, `indentFirstIn` and
`indentHangingIn` (the same `0.25` to `6.5` inch values, under the same rules:
a hanging indent at most the left indent, never with a first-line indent,
and every line starting before the right margin),
`tabs` (a string in the tag's `tabs` syntax, such as `"0.5 left, 6.5 right
dot"`),
`spacingBeforePt` and `spacingAfterPt` (0 to 72 points; a style's space
before also stands above a paragraph that follows a table, in place of the
house spacing there), and `keepWithNext`
and `keepLines` (`true` or `false`). `basedOn` is `"Body Text"`, the
default, so the style keeps the body's justification and spacing unless it
sets its own, or `"Normal"`. A style name is letters and digits, starting
with a letter, with single spaces between words and at most 40 characters
("Recital Text"); its style ID is the name without
spaces (`RecitalText`). It may not be a style `create` declares itself
(`Body Text`, `Quote`, `Title`, ...), `Normal`, a footnote style or Word's
`heading 1`-`9` and `toc 1`-`9`, and two names may not differ only in case
or spaces. The style names no next style, so a paragraph a reader adds after
one in Word takes the same style.

The tag's other attributes still apply, directly, over the style:
`{% paragraph-layout style="Definition" keep-with-next=true %}` keeps one
definition with the next. The rules on indents hold for the paragraph's
indents as a whole, its own over its style's. A `style` the profile does not
define fails with `UNKNOWN_PARAGRAPH_STYLE` before anything is written, in
`create` and in `validate --create` alike (pass the same `--style-profile`
to both). `pull` writes a paragraph a reader adds in a named style as a
`{% paragraph-layout style="..." %}` tag, and a wording edit inside a styled
paragraph keeps its tag. A change to a named style itself in Word (its
properties, type, name, next or linked style, or making it the default
style) is reported as `PULL_STYLE_CHANGED`,
since the next build takes the style from the profile again.

##### Style a run of definitions or clauses

Put one pair of `paragraph-layout` tags around each run. Separate the
paragraphs with blank lines. Save this profile as `styles.json`:

```json
{
  "paragraphStyles": {
    "Definition": { "indentFirstIn": 0.5 },
    "Clause": { "indentLeftIn": 1, "indentHangingIn": 0.5 }
  }
}
```

Save the following as `clauses.mdoc`. Replace each `<TAB>` with a tab
character or `&#9;` before running
`docx-markdoc create clauses.mdoc out --style-profile styles.json`.

```markdoc
{% paragraph-layout style="Definition" %}
"**Business Day**" means any day other than a Saturday or Sunday.

"**Widget**" means the device described in Schedule 1.
{% /paragraph-layout %}

The Seller shall:

{% paragraph-layout style="Clause" %}
(a)<TAB>deliver the Widget; and

(b)<TAB>sign the bill of sale.
{% /paragraph-layout %}

The Buyer shall acknowledge receipt.
```

Each definition starts half an inch in and wraps to the margin. Each
clause marker starts half an inch in and continuation lines start one inch
in. The lead-in and the paragraph after the closing tag keep the body
style. The tag selects the style. `create` never infers it from opening words
or markers, and Word treats `(a)` and `(b)` as typed text. If you reorder the
clauses, edit the markers yourself.

Keep inline cross-references (`xref`), footnote references (`fnref`) and
note-to-draft anchors (`ntd`) in the styled paragraph. Put the matching
`footnote` and `rationale` blocks at the top level, outside the run.
The anchor text keeps the paragraph style and `--notes` controls how the
note appears.

Use plain paragraphs in a footnote and the list's own layout inside a
Markdown list. To give typed markers this hanging indent, put the clauses
in a body-level run as above.

#### Cross-reference style

Many house styles underline every cross-reference. Define the style once in
the style profile under `crossReference`, and every number `{% xref /%}`
takes it, in the body and in footnotes:

```json
{
  "crossReference": { "styleName": "Cross Reference", "underline": "single" }
}
```

All keys are optional: `{"crossReference": {}}` writes a character style
named "Cross Reference" (style ID `CrossReference`) with a single
underline. `"underline": "none"` writes the style with no run properties:
the references still carry it, so a reader can restyle them all at once in
Word. `styleName` follows the name rules of named paragraph styles and may
not be the name or ID of one of them, apart from case and spaces.

With frontmatter `auto-xref: true`, set
`"crossReference": { "styleAutoLabel": true }` to style the whole linked
citation, for example “Schedule 1.01(a)”, including the typed space or
nonbreaking space after the word. A shared plural label is styled with the
first number if that number links. Commas, conjunctions and final punctuation retain their
original formatting. Field instructions and visible text stay the same.
The option defaults to `false`. If markup splits the label or suffix from
the number, the automatic rewrite preserves that markup.

The automatic rewrite can represent the literal label and its separator as
`lead="Schedule "` on a full or bare number xref. This attribute takes a
Section, Article or Schedule word (singular or plural) and one trailing
space or nonbreaking space. It cannot be combined with `label`, `format`
or `style`.

The style goes on every run of each number reference's REF field (begin,
instruction, separator, result and end) as `w:rStyle`, and on the
`Section ` a `format="section"` reference writes before it, so "Section
2(b)" is underlined as one, and on a bare number's `label` and its space
("Sections 1.01"). The REF instruction is unchanged (no
`\* MERGEFORMAT`). A reader that rebuilds the result when fields update
takes its formatting from the field's own runs: LibreOffice anchors the field
at its begin run, so a style on the result alone is lost there, while a style
on every run stays (measured with LibreOffice 26.2 refreshing every field;
Word for Mac could not be driven for this measurement). A text reference
(`show="text"`) never takes the style, because Word rewrites its result with
the target's runs and their formatting
(`scripts/oracle/word/evidence/issue-1259-word-16.114.json`).

`{% xref to="art-services" style="none" /%}` keeps the style off one
reference. `style` admits only `"none"`, and a text reference takes none
(`INVALID_CROSS_REFERENCE`). Without `crossReference` in the profile nothing
is written: no style and no `w:rStyle`, so documents built without it are
unchanged, and `style="none"` changes nothing. Importing a created document
restores each `{% xref %}` without a `style` attribute; inside a footnote,
the imported annotation run keeps the character style as it keeps any run
style. `pull` keeps a tag's `style="none"` when it rewrites the words around
it, and reports a change to the style in Word as `PULL_STYLE_CHANGED`.

#### Heading formats

Under `heading-numbers: legal` a `##` heading is numbered "ARTICLE I" and a
`###` heading "Section 1.01", and the label takes its heading's formatting:
bold Articles, bold italic Sections. `headingFormats` in the style profile
sets each level's formatting, level `"1"` for `##` and `"2"` for `###`:

```json
{
  "headingFormats": {
    "1": { "align": "center", "caps": true },
    "2": { "underline": "text", "bold": false, "italic": false }
  }
}
```

| Key | Values | Default |
| --- | --- | --- |
| `bold` | `true`, `false` | level 1 and 2 bold |
| `italic` | `true`, `false` | level 2 italic |
| `caps` | `true`, `false` (shown in capitals, `w:caps`; the text stays as written) | `false` |
| `underline` | `"none"`, `"text"` (the heading text only), `"label"` (the numbering label only), `"both"` | `"none"` |
| `align` | `left`, `center`, `right`, `justify` | `left` (a run-in level: the body's) |
| `indentLeftIn` | `0.25` to `6.5` in quarter inches, as `indent-left` (the line must start before the right margin) | none |
| `indentFirstIn` | `0.25` to `6.5` in quarter inches, as `indent-first` (the first line must start before the right margin) | none |
| `runIn` | `true`, `false` | `false` |
| `labelBreak` | `"none"`, `"line"` (the label on a line of its own, the heading text on the next) | `"none"` |

Every key is optional. `bold`, `italic`, `caps` and `align` go on the
heading style (Heading1, Heading2), so the label shows them too. The
underline is placed apart: an underlined heading text is underlined by its
style, and a label that should not be underlined with it gets its own
`w:u w:val="none"` in the numbering level's run properties, which Word
applies over the style's; a label underlined alone gets a single underline
there. So with the profile above, "Section 1.01" is plain and only "Tax
Matters." is underlined, and each Article is centered with its heading in
capitals. The numbers stay live and `{% xref %}` to a formatted heading
works as before. Capitals change only how the heading shows: the text
mirror keeps it as written, and the PDF word check expects its words in
capitals. A letter with no one-letter capital, such as `ß`, cannot be
verified in a rendered PDF (LibreOffice draws a capital `ẞ` that its text
layer gives out of order), so such a heading in capitals fails the PDF check;
build it with `--no-pdf`. Without heading numbering there is no label, and the
heading text alone takes the format. Any other level, key or value fails
with `INVALID_CREATION_PROFILE`, and without `headingFormats` the styles and
numbering are unchanged. Run-in paragraphs keep their own formatting. `pull`
reports a change to a heading style in Word as `PULL_STYLE_CHANGED` and a
change to a heading's label, its formatting included, as
`PULL_NUMBERING_CHANGED`, since the next build takes both from the profile.

`indentLeftIn` and `indentFirstIn` indent the heading paragraph, its label
included: they go on the heading style's `w:ind` (`w:left`, `w:firstLine`,
the side left out being 0) and the same values on the legal heading level's
own `w:ind`, so the label starts at the indent whichever of the two a reader
lets win.

`runIn: true` sets the level's headings run in, as many forms set their
Sections (#1782):

```json
{
  "headingFormats": {
    "2": { "underline": "text", "bold": false, "italic": false, "indentFirstIn": 1, "runIn": true }
  }
}
```

```markdoc
### Access {% #sec-access %}

The Seller shall give the Buyer access to the books, subject to {% xref to="sec-conf" /%}.
```

reads, one inch in, "Section 6.03", a tab, the underlined "Access", a
period, a space and "The Seller shall give the Buyer access…" in one
paragraph. The heading's text and the next paragraph's text are joined in
order, a period added after the heading unless it ends in `.`, `:`, `;`,
`?` or `!` (a heading that ends in an `{% xref %}` always takes one). The paragraph keeps the heading style, so its "Section 6.03"
stays a live number, its `{% #id %}` bookmark and table-of-contents entry
stay, and every number `{% xref %}` to it works as before. The body text
switches off the heading style's bold, italic, capitals and underline that
it does not set itself (a cross-reference keeps the profile's underlined
`crossReference` style), the label is followed by a tab (`w:suff`) instead
of a space, the level takes the body's alignment unless it sets `align`,
and the paragraph is not kept with the next one (`w:keepNext w:val="0"`).
The source stays a heading and a paragraph; only the build joins them.

A heading of a run-in level runs in only when the next block (a footnote
body skipped) is a plain paragraph. A heading followed by a list, a table, a
quotation, another heading, any block tag (such as `{% page-break /%}` or
`{% section %}`), or nothing, a heading that a `{% xref show="text" /%}`
names (it would show the body text too), and a heading whose paragraph holds
a `{% xref show="text" /%}` while the level is bold, italic, capitalised or
underlined (the reference shows its target's text, which Word rewrites on
every field update, so it would take the heading's formatting), stands alone as usual, and the
build prints `warning RUN_IN_HEADING_STANDS_ALONE: … (line N)` on stderr
(`validate --create` lists it in `warnings`). The warning never changes the
outputs. The read-back, round trip and PDF word check expect the joined
paragraph from the source and profile; a capitalised run-in heading is
expected in capitals up to its period, its body text as written. `pull`
reports an edit inside a run-in heading's paragraph as
`PULL_PARAGRAPH_NOT_MAPPED` instead of applying it.

`labelBreak: "line"` puts the level's label on a line of its own, the
traditional Article heading (#1783):

```json
{
  "headingFormats": {
    "1": { "align": "center", "caps": true, "bold": false, "labelBreak": "line" }
  }
}
```

```markdoc
## Miscellaneous {% #art-misc %}
```

reads "ARTICLE VII" on one line and "MISCELLANEOUS" on the next, both
centred, in one paragraph. A Word numbering label cannot end in a line
break, so the numbering level's suffix becomes nothing (`w:suff
w:val="nothing"`) and the heading paragraph starts with a line break
(`w:br`), which the label precedes. The paragraph keeps one style, one live
number, one bookmark and one table-of-contents entry, and the entry reads
as before, "ARTICLE VII Miscellaneous", with a space and no break, the
heading as written. A number `{% xref %}` reads "ARTICLE VII" (or "VII"
with `number="bare"`), as before. The key works on level `"2"` too
("Section 1.01" over its heading), has effect only where the source numbers
its headings (`heading-numbers: legal`; without a label there is nothing to
break after), and fails with `INVALID_CREATION_PROFILE` on a level that
also sets `runIn: true`, whose heading follows its label on the same line.
A `{% xref show="text" /%}` cannot name a heading of such a level, since its
paragraph starts with the break and a text reference shows one line of
text: it fails with `XREF_TEXT_TARGET_UNSUPPORTED`; refer to its number
instead. The text mirror (`<stem>.txt`) shows the break as a line break
before the heading text. The `headingFormats` check reads the level's
`w:suff` and expects every heading paragraph of the level to start with
the break, a `w:br` of no type (a page or column break, or a newline typed
inside the text, does not count), and
none of a level without it; the PDF word check expects the
label's words and the heading's words as without the key. `pull` reads the
break as part of the label, so an edit to the heading text pulls as usual,
and reports the break removed in Word as `PULL_PARAGRAPH_FORMATTING` (a
page or column break in its place is not the label's, and is reported too).

`"title"` and `"unnumbered"` format the `#` headings, which are never
numbered (#1796): `"title"` the first `#` of the source, the document title
(Title style), and `"unnumbered"` every later `#`, such as RECITALS,
AGREEMENT or an exhibit caption:

```json
{
  "headingFormats": {
    "title": { "sizePt": 16, "bold": true },
    "unnumbered": { "sizePt": 12, "bold": false, "underline": "single", "align": "center", "caps": true }
  }
}
```

| Key | Values | `title` default | `unnumbered` default |
| --- | --- | --- | --- |
| `sizePt` | `1` to `72` points in half-point steps | `titleSizePt` (14) | the title's |
| `spacingAfterPt` | `0` to `72` points | the document's `spacingAfterPt` | the title's |
| `bold` | `true`, `false` | `true` | the title's |
| `italic` | `true`, `false` | `false` | the title's |
| `caps` | `true`, `false` (shown in capitals, `w:caps`; the text stays as written) | `false` | the title's |
| `underline` | `"single"`, `"none"` | `"none"` | the title's |
| `align` | `left`, `center`, `right`, `justify` | `center` | the title's |

With `"unnumbered"`, every `#` after the first takes a style of its own,
Unnumbered Heading (ID `UnnumberedHeading`), based on Title and followed by
Body Text. It writes each key the profile sets, a `false` included
(`w:b w:val="0"` turns the title's bold off), and takes every other one,
keep-with-next included, from Title. So these headings keep what a `#`
does: never numbered, kept with the next paragraph, an id through
`{% #id %}`, listed in the contents through `{% tc level=1 %}`, and Word
shows a named style a reader can apply. The first `#` is the title wherever
it sits, after body text included, and the rule is the same with or without
`heading-numbers`. Without `"unnumbered"` every `#` stays in Title, so a
`"title"` format formats them all, as before the key. "Unnumbered Heading"
is create's own style name, so a named paragraph style or the
cross-reference style may not take it (or its ID `UnnumberedHeading`),
with or without the key: a profile that named a style so before this
change now fails with `INVALID_CREATION_PROFILE`.

`title.sizePt` is the title's size, which `titleSizePt` also sets: set one
of them, since two different sizes fail with `INVALID_CREATION_PROFILE`
(the same size in both is accepted). A `#` has no numbering label, so its
`underline` is `"single"` or `"none"`, as the cross-reference style's is:
`"text"`, `"label"` and `"both"` fail, and so do the keys that place a
label or run a heading in (`indentLeftIn`, `indentFirstIn`, `runIn`,
`labelBreak`), with `INVALID_CREATION_PROFILE`. A profile without the two
keys, or with them empty, builds the same bytes as before, unless it names
a style "Unnumbered Heading".

The `headingFormats` check resolves Title, and Unnumbered Heading when the
profile sets `"unnumbered"`, through the `w:basedOn` chain and the
document defaults (bold, italic, capitals, underline, alignment, size and
space after) and compares them with the profile. It requires Unnumbered
Heading to be declared only then, the paragraph of the first `#` heading to
be in Title and that of each later one in Unnumbered Heading (or Title
without the key), and no other paragraph (a contents entry, a table cell, a
body paragraph) to be in either, so a heading whose style was changed, or
moved to another paragraph, fails. The PDF word check
expects a `#` in capitals in capitals. `pull` reads a paragraph in
Unnumbered Heading as a `#` heading: an unchanged build pulls with no
change, an edit to its text pulls into its `#` line (except, as before, in
a heading whose text is a `{% tc %}` tag, which is reported as
`PULL_PARAGRAPH_NOT_MAPPED`), and a paragraph added in the style pulls as
a new `#`. A heading's style changed in Word is
reported as `PULL_PARAGRAPH_FORMATTING`, its direct formatting as
`PULL_DIRECT_FORMATTING`, and a change to either style as
`PULL_STYLE_CHANGED`. Deleting the title in Word makes the next `#` the
title of the rebuild, in Title, which `pull` reports as
`PULL_PARAGRAPH_FORMATTING`.

#### Footnote format

Every footnote is set in Word's "footnote text" style, at 10pt, single-spaced
with no space after, its number followed by a space. Reference forms often
set notes at the body size or a point under, leave a blank line between
them, and put a tab after the number. `footnoteFormat` in the style profile
sets all three:

```json
{
  "sizePt": 12,
  "footnoteFormat": { "sizePt": 11, "spacingAfterPt": 12, "numberSeparator": "tab" }
}
```

- `sizePt`: the note text's size in points, 1 to 72 in half-point steps
  (Word stores sizes in half points).
- `spacingAfterPt`: the space after each note paragraph in points, 0 to 72,
  as for a [named paragraph style](#named-paragraph-styles).
- `numberSeparator`: what follows the note's number, `"space"` (the
  default), `"tab"` (the text starts at the next default tab stop, half an
  inch in) or `"none"`.

Each key is optional; one left out keeps the house value. The format covers
every footnote: the source's `{% footnote %}` notes and, with `--notes
footnotes`, the notes to draft, which still open with the profile's
`noteLeadIn` in `noteLeadInStyle` (those two keys set only the lead-in; the
key is not called `footnotes`, which would read as that notes mode). With
`sizePt` or `spacingAfterPt`, a document with footnotes declares its own
`FootnoteText` style ("footnote text", based on Normal, single-spaced) in
place of the built-in one; `numberSeparator` writes a run holding one
`w:tab`, or no run, after each note's number in place of the space. A
profile without the key, or with only `"numberSeparator": "space"`, builds
the same bytes as before. Any other key or value fails with
`INVALID_CREATION_PROFILE`.

`sizePt` and `spacingAfterPt` are the profile's text-format vocabulary: a
later key that formats a kind of text takes the same names and limits. The
read-back and text mirror show the tab before each note's text; the
`footnoteFormat` check reads the style and each separator back. `pull`
reads the notes as built, so an unchanged build pulls with no change, and a
separator or footnote size changed in Word (a tab typed as text in place
of the tab character included) is reported as a footnote change it does not
carry.

#### Curly quotes

A source is typed with straight quotes; a typeset agreement shows curly ones.
`"typography": {"smartQuotes": true}` in the style profile curls each straight
`"` and `'` in the source's text when it is created, apostrophes included:

```markdoc
"**Widget**" means the device. The Seller's widgets are sold "as is".
```

builds as “**Widget**” means the device. The Seller’s widgets are sold “as
is”. The rule is Word's AutoFormat rule. A quote opens (`“`, `‘`) at the start
of a paragraph's text or after white space, `(`, `[`, `{`, a dash or an
opening quote; every other quote closes (`”`, `’`). The character before a
quote is the one the paragraph shows before it, across bold, italic,
`{% u %}`, `{% smallcaps %}` and note-to-draft anchors, so `**"Widget"**` and
`"**Widget**"` curl alike. A `{% fill %}` shows its brackets, a
cross-reference reads as a word (`{% xref to="s1" /%}'s` takes an
apostrophe, even when the text it shows ends in a bracket), and a footnote
mark reads as nothing. A `{% tc %}` entry's text is read where it stands in
its paragraph, and the table of contents lists it as curled there:
`See{% tc level=1 %}"Index"{% /tc %}` shows `See”Index”` and lists
`”Index”`. A double quote in a `{% tc %}` entry, which a TC field cannot
carry straight, is therefore accepted under `smartQuotes`; a backslash is
still refused.

Like Word, the rule reads only the character before the quote. A leading
apostrophe after a space therefore opens: `'90s` and `rock 'n' roll` build
as `‘90s` and `rock ‘n’ roll`, and `5'10"` builds as `5’10”`. Type the curly
character where you mean another (`’90s`): a curly quote the author typed is
kept as typed. `{% literal %}"x"{% /literal %}` keeps a straight quote.

The text of the body, headings, list items, quotes, table cells,
footnotes, notes to draft (footnotes and comments) and table-of-contents
entries is curled. Attribute and frontmatter values are written as typed:
running headers and footers, signer names and dates, a run-in paragraph's
heading, an xref `label`, and the document properties. So is an
`{% esign-anchor %}` marker. With `auto-xref: true` the references are linked
first, and the quotes then read each linked reference as the word it was
(`Section 2.01's`, `"Section 2.01"`). Nothing but a straight quote changes.

The read-back, the text mirror, the round trip, the notes check and the PDF
word check compare against the curled text. The `smartQuotes` check projects
the source a second time with each quote the rule reads marked and holds every
body and footnote paragraph to the rule, read on the paragraph as it is
shown; a table-of-contents entry and the text of a `show="text"`
cross-reference, which copy text curled where it stands, need only the right
family of quote. It also projects the source without smart quotes, so it
reserves no character. Its negative control writes the first curled quote
straight. Under `smartQuotes` the notes check searches for a dropped note's
text with curly and straight quotes alike; a note's text with quotes that the
document shows, with the same quotes or others (a `{% literal %}` phrase the
note repeats), is not reported, and any other spelling of it is searched
for.

`pull` reads the curled text as the source's straight quotes, so an unchanged
build pulls with no change and the source keeps its straight quotes. New
text typed in Word is written with each curly quote that the rule would make
at that place as a straight quote, so the source stays straight; a curly
quote the rule would not make there (a `’90s` typed with care) is kept as
typed, and rebuilds as typed. A straight quote typed in Word, which the
build would curl, is kept straight: it is written in a `{% literal %}` of its
own (`{% literal %}"{% /literal %}`) and counted in the
`straightQuotesKept` notice (`NOTE STRAIGHT_QUOTES_KEPT`), which, like the
ignorable-tags notice, leaves the pull complete.
Text going into a
`{% literal %}` or an attribute value is written as typed. An edit that
changes the character before a quote it keeps, so that the rule would curl
the source's straight quote the other way (deleting the space in `said
“Hi”`), writes that quote as the curly one the DOCX shows.

A profile without `typography`, with `{}` or with `"smartQuotes": false`
builds the same bytes, and the same certificate, as before (but for
`profileSha256`, which records the bytes of the profile file given). Any other key or value fails with
`INVALID_CREATION_PROFILE`.

#### Emphasis formats

`**text**` renders bold and `*text*` italic. A house style may set strong
emphasis another way, such as underlined and not bold.
`"emphasisFormats"` in the style profile sets how each formats its text:

```json
"emphasisFormats": {
  "strong": { "bold": false, "underline": "single" },
  "emphasis": { "italic": true }
}
```

Each of `strong` (`**`) and `emphasis` (`*`) takes `bold` and `italic`
(`true` or `false`) and `underline` (`"single"` or `"none"`), and names only
the keys it changes: strong starts as `{"bold": true}` and emphasis as
`{"italic": true}`, so `{"strong": {"underline": "single"}}` makes strong
bold and underlined. A key it names replaces the formatting the text already
has, and a key it leaves out keeps it: strong in a table's header row, which
is bold, is not bold under `"bold": false`, and `"underline": "none"` takes an
enclosing `{% u %}` off. A key set to `false` or `"none"` is written as an
explicit off (`w:b w:val="0"`, `w:u w:val="none"`), so it also turns off what
a heading's style sets. `***text***` is emphasis wrapping strong, so
emphasis's keys apply and then strong's, and strong wins a key both name.

`strongEmphasis` sets how `***text***` formats its text, as a kind of its
own, where strong and emphasis cover exactly the same text (an emphasis whose
only child is a strong, or the reverse). Unset, `***text***` takes the
combined result above. Set, the keys it names replace those of that combined
result, so a source can write every defined term as `***Purchase Price***`
and switch them all to underlined, not bold or italic, with one profile
change:

```json
"emphasisFormats": {
  "strongEmphasis": { "bold": false, "italic": false, "underline": "single" }
}
```

Partial nesting such as `*a **b** c*` keeps the combined result. It takes the
same keys and values as `strong` and `emphasis`; a key equal to what strong
and emphasis already combine to, in either nesting order, changes nothing.

The formats apply wherever `**` and `*` appear: the body, headings, list
items, quotes, table cells, footnotes and notes to draft rendered as
footnotes. The note-to-draft lead-in keeps its own `noteLeadInStyle`. Notes
rendered as comments are plain text, without bold or italic, under any
profile. The formatting is direct run
formatting (`w:b`, `w:i`, `w:u`), as `**`, `*` and `{% u %}` already write,
not a character style: `pull` and the round trip read direct formatting, and
a character style would read back as formatting `pull` does not write.

- `{% b %}Note to Draft:{% /b %}` and `{% i %}pro rata{% /i %}` always set
  bold and italic, whatever the profile says `**` and `*` mean, so a
  document whose strong is underlined can keep a plain bold word. Like
  `{% u %}`, they nest with `**`, `*`, `{% u %}`, `{% smallcaps %}`,
  fill-ins and `{% literal %}`, may sit in footnotes, `{% tc %}` entries and
  note-to-draft anchors, and take no attributes. An empty one fails with
  `INVALID_BOLD` or `INVALID_ITALIC`.

When the profile sets `emphasisFormats`, the `emphasisFormats` check maps the
source onto the build as `pull` does, and each footnote's paragraphs onto the
notes in the order the body refers to them. It holds each character in `**`,
`*`, `{% b %}`, `{% i %}` or `{% u %}`, and each character markup shows in
its place there (a fill-in's brackets, a cross-reference's number), to the
bold, italic and underline that markup sets, the inner markup winning a key
both name and `strongEmphasis` going over both in `***text***`, and a note's lead-in to its text and its `noteLeadInStyle`. A character is read as Word shows it: its direct
formatting, else its character style's, else its paragraph style's, else the
document defaults; an underline must be the single underline markup sets, not
a double or dotted one. A key no markup sets (a heading's own formatting) is not
compared. It reads through note-to-draft anchors and run-in headings. A
paragraph whose markup does not map is counted in `unmappedParagraphs` and
left out, and counted again in `unverifiedParagraphs` when it holds emphasis
markup. `footnoteParagraphs` counts the footnote paragraphs compared. Its
negative control turns the first compared key over.

`pull` keeps the source's markup for text it already holds: an edit inside
`**Widget**` stays in `**`, and a word in `{% b %}` stays in `{% b %}`. New
text typed in Word is written by its formatting: bold as `**` and italic as
`*` where the profile leaves that markup at its default, and as `{% b %}` and
`{% i %}` where it changes it, and underline as `{% u %}`. An edit inside
`***Widget***` stays in `***`. Where the profile sets `strongEmphasis`, new
bold italic text is written `{% b %}*text*{% /b %}`, since `***text***` would
take `strongEmphasis`; new text shown as `strongEmphasis` formats it (such as
underlined only) is written by that formatting (`{% u %}`), as for strong.

A profile without `emphasisFormats`, with `{}` or with formats equal to the
defaults builds the same bytes and certificate as before (but for
`profileSha256`). Any other key or value fails with
`INVALID_CREATION_PROFILE`.

### Running headers, footers and first pages

The frontmatter sets the first section's header and footer, and the same
keys as `{% section %}` attributes set the next section's:

| Key | Values | Default |
|---|---|---|
| `header` | the header text; on `{% section %}`, `header=false` for an empty header | no header |
| `header-align` | `left`, `center`, `right` | `center` |
| `header-first` | the first page's header text, or `none` | the header |
| `footer` | the footer text | no footer text |
| `footer-align` | `left`, `center`, `right` | `center` |
| `footer-italic` | `true`, `false` (upright) | `true` |
| `footer-layout` | `stacked`, `one-line` | `stacked` |
| `footer-first` | the first page's footer text, or `none` | the footer |
| `page-numbers` | `true`, `false` | `false` |
| `page-number-align` | `left`, `center`, `right` | `center` |
| `page-number-format` | `plain` (`1`), `dashed` (`- 1 -`), `page-of-total` (`Page 1 of 3`), `lower-roman` (`i`), `upper-roman` (`I`); a section showing a roman footer, its own or inherited, carries `w:pgNumType w:fmt` | `plain` |
| `page-number-start` | `{% section %}` only: the page number the section restarts at, 1 to 9999 (`w:pgNumType w:start`) | numbering continues |

```markdoc
---
title: Engagement Letter
header: Acme Matter | Engagement Letter
header-align: right
header-first: none
page-numbers: true
page-number-format: page-of-total
---

Dear Client:

**Re: Acme Matter**
```

This letter has no header on page 1 and the right-aligned header from
page 2, with a centred `Page 1 of 2`, `Page 2 of 2` on every page.

- The header is one paragraph in the Header style, aligned on the paragraph
  itself. `page-of-total` writes the total as a `NUMPAGES` field.
- `footer-layout: one-line` puts the footer text at the left margin and the
  page number at the right margin, after a right tab stop, in one paragraph.
  It needs both `footer` and `page-numbers: true` and takes no
  `footer-align` or `page-number-align`.
- `header-first` and `footer-first` are independent. A variant gives the
  section `w:titlePg`. On a first page Word and LibreOffice show only the
  first-page header and footer and never fall back to the others, so both
  are written: the variant where there is one, and a copy of the section's
  header or footer where there is not. `header-first: none` therefore keeps
  the page number on page 1. `footer-first` text replaces the footer text on
  the first page and keeps the page number when the footer has one;
  `footer-first: none` leaves the first page's footer empty. First-page text
  on its own (`header-first: Letterhead` with no `header`) gives an empty
  header on the other pages.
- A section that declares no header or footer inherits the previous one,
  first-page variant included. Without a variant there is no `w:titlePg`.
- A key that shapes text needs that text in the same place: `header-align`
  needs header text (the header's or its first page's); `footer-align` and
  `footer-italic` need footer text; `page-number-align` and
  `page-number-format` need `page-numbers: true`; `header-first: none` and
  `footer-first: none` need a header or footer. Otherwise the build fails
  with `UNSUPPORTED_CREATION_FRONTMATTER` or, on a section, `INVALID_SECTION`
  and its line.
- Verification covers them like the footer. Read-back compares each
  section's header and, under `w:titlePg`, its first-page header and footer
  (`checks.headers`, with negative controls). The round trip compares them
  with the source (controls `deletedHeaderText`, `changedFirstPageHeader`,
  `changedFirstPageFooter`). The PDF word check expects each page's header
  and then its footer at the head of the page, as LibreOffice writes them,
  with the first-page variant on the first page of each section and the
  generated words `Page`, the number, `of` and the total. The PDF must also
  contain the header and footer text each section is sure to show: its own
  without `w:titlePg`, its first-page slots with it (a one-page section never
  shows its other header and footer). These certificate
  entries appear only when the document has a header or a first-page
  variant. A source without the new keys builds the same bytes and
  certificate as before.

### Pulling Word edits back into the source

A created DOCX often goes out for review and comes back edited in Word. `pull`
reads those edits back into the creation `.mdoc`, so the source again
describes the document and the next build keeps them:

```bash
docx-markdoc create letter.mdoc out/                 # out/letter.docx + certificate
# ... the reviewer edits out/letter.docx in Word and saves it ...
docx-markdoc pull out/letter.docx letter.mdoc         # report only; exit 2 when edited
docx-markdoc pull out/letter.docx letter.mdoc --apply # writes letter.pulled.mdoc
mv letter.pulled.mdoc letter.mdoc                     # after reading the diff
docx-markdoc create letter.mdoc out/ --replace        # rebuilds over the edited DOCX
```

```text
pull letter.docx against letter.mdoc: 3 change(s) (3 applied), 0 diagnostic(s)
  line 10: paragraph 3 changed: "fees" -> "charges"; "charge" -> "bill"
  line 12: paragraph 4 deleted: "Fees"
  line 14: paragraph 5 changed: "Company" -> "Client"
wrote letter.pulled.mdoc
wrote out/letter.pull.json: create --replace accepts the edited letter.docx when it builds exactly this pulled source into that output directory
```

How it works:

- `pull` reads `<stem>.verification.json` beside the edited DOCX
  (`--certificate` names another). The `.mdoc` must be the source that
  certificate records (`PULL_SOURCE_CHANGED` otherwise). `pull` rebuilds
  that build from it (`PULL_BASE_MISMATCH` when it cannot be reproduced; pass
  the build's `--style-profile`), so the comparison is with the exact DOCX
  that went out.
- Body paragraphs are paired with the edited ones and diffed word by word.
  Each change is reported with its source line: a changed paragraph with its
  word edits, a deleted paragraph with its lines, added paragraphs after a
  line, and each section's changed header or footer at the frontmatter
  (line 1) or its `{% section %}` tag. The pairing is a heuristic: where
  several paragraphs changed at once it can report two edits where a reader
  sees a deletion and an insertion; either reading rebuilds the same text.
- With `--apply` the changes it can express go into a new file,
  `<stem>.pulled.mdoc` beside the source or `--output new.mdoc`; an existing
  file is never overwritten and the inputs are only read. Markup around
  unchanged text stays as written. Edits inside a fill-in, bold, italic,
  underlined or small-caps text, or a signer's name or date, are made in place. A deletion
  across a markup boundary deletes from each side, and new text whose
  formatting changes at the boundary goes to each side. Text typed or
  deleted at a span's edge goes inside or outside it by its own formatting:
  words typed at the end of underlined text, which Word underlines, go
  inside `{% u %}`, and words typed plain after it stay outside. Words typed
  at the end of one span and at the start of the next, one plain space
  apart, go inside each span, and deleting them is written the same way;
  deleting or typing
  over a whole fill-in, span or cross-reference (with its field) removes its
  markup; markup around text the edit keeps always stays. Deleting the first
  item of a numbered list gives its number to the next item. New text is escaped so Markdown reads it as text. Added
  paragraphs take their markup from their Word style (`#`, `##`, `###`,
  `>`, `{% center %}`, `{% legend %}`, list items, body text, a named
  profile style as `{% paragraph-layout style="..." %}`, a body paragraph with
  its own alignment, indents or tab stops as a `{% paragraph-layout %}` with
  those attributes, its TABs typed as TABs, and a TAB that would start or
  end a source line, or sits just inside a `**` or `*` delimiter, as `&#9;`; a stop aligned `start` or `end` is reported
  as formatting; a paragraph added
  between two paragraphs of one block tag is not written, and is reported
  as `PULL_UNMAPPED_INSERTION`) and their bold,
  italic, underline and small caps. A one-line header or footer text and page numbers
  map to the [running-text keys](#running-headers-footers-and-first-pages).
- The pulled source keeps the source's line endings: a file saved with
  Windows (CRLF) endings is written in CRLF, and in a file with mixed
  endings each kept line keeps its own and a rewritten line (a changed
  `header:` key, say) takes the ending of the line it replaces (a blank line
  that would follow a lone CR is written with CRLF, so the two do not read
  as one break). The
  frontmatter is found as Markdoc finds it (the first line `---`, whitespace
  and a byte-order mark aside, closed by the next `---` line), so a header or
  footer edit rewrites that block and never adds a second one.
- Every change is applied on its own and kept only when the source still
  builds and reads back as expected; then the whole pulled source must pass
  every `create` check and reproduce the edited body text, character
  formatting, headers and footers, list numbers and table structure.
- What Word for Mac changes when it merely saves a create output is not an
  edit: the outline level it states on the built-in heading styles, a left
  alignment it drops as redundant, and the cell margins it adds to a table.
  An unedited DOCX opened and saved in Word pulls as `no changes`.
- Tracked changes are refused (`PULL_TRACKED_CHANGES`) wherever they are,
  headers, footers and notes included: accept or reject them in Word first,
  so the source records what the reviewer decided.

What `pull` cannot express it reports as a `DIAGNOSTIC <code>` line and
leaves out; the paragraph it touches stays as it was, and nothing is
dropped without a line:

| Code | Edit |
|---|---|
| `PULL_EDIT_CROSSES_MARKUP` | changes markup it cannot keep: half a fill-in's brackets, an emptied span, a footnote mark or a line break |
| `PULL_EDIT_IN_CROSS_REFERENCE`, `PULL_EDIT_IN_GENERATED_TEXT` | edits the text of a cross-reference, retargets, moves or re-switches it, or edits text the markup generates (`Section `, a signature line) |
| `PULL_DIRECT_FORMATTING`, `PULL_PARAGRAPH_FORMATTING`, `PULL_STYLE_CHANGED` | formatting create does not express: a word made bold, a paragraph re-aligned or indented, a paragraph mark resized or reformatted, a changed style, a cross-reference's cached result reformatted or given a tab or line break |
| `PULL_ADDED_PARAGRAPH_STYLE` | an added paragraph in a style with no creation markup |
| `PULL_PAGE_SETUP`, `PULL_SECTION_STRUCTURE` | changed page size, margins or sections |
| `PULL_DOCUMENT_SETTINGS`, `PULL_DOCUMENT_PROPERTIES` | a layout setting (default tab stop, hyphenation, mirrored margins, book folds) or the title, author, subject, description or keywords |
| `PULL_NUMBERING_CHANGED`, `PULL_TABLE_STRUCTURE` | list numbering (a start value, a restart, a format, the label's look) or table structure and layout (merged cells, column widths, borders, captions) |
| `PULL_HEADER_UNMAPPED`, `PULL_FOOTER_UNMAPPED` | running text the keys cannot express: several lines, fields (or a page number given a switch such as `\* roman`), formatting, even-page headers and footers |
| `PULL_COMMENTS`, `PULL_FOOTNOTES_CHANGED`, `PULL_FIELD_CHANGED`, `PULL_BOOKMARKS_CHANGED`, `PULL_UNSUPPORTED_CONTENT` | comments, footnote edits or moved or reformatted footnote marks, new or changed fields, bookmarks (anchors) added, removed or moved, or a cross-referenced one resized (Word's hidden `_…` bookmarks are not compared), images, hyperlinks, content controls, equations (named with the paragraph that holds them) |
| `PULL_UNEXPRESSIBLE_TEXT` | text creation Markdoc cannot write, such as a tab outside a `{% paragraph-layout %}` paragraph |
| `PULL_PARAGRAPH_NOT_MAPPED`, `PULL_UNMAPPED_DELETION`, `PULL_UNMAPPED_INSERTION` | a paragraph, deletion or insertion pull could not place in the source |
| `PULL_EDIT_NOT_VERIFIED`, `PULL_REBUILD_DIFFERS` | a planned change that did not read back as the edited DOCX |

Some edits that creation Markdoc could express are still reported rather than
written. Make these edits in the source by hand:

- the text of a parent list item retyped from scratch while its nested items
  stay (`PULL_UNMAPPED_DELETION`);
- a separate list inserted directly before another list
  (`PULL_UNMAPPED_INSERTION`);
- the first nested item added under a list item that had none
  (`PULL_PARAGRAPH_FORMATTING`, as it is written at the outer level);
- a list item added after a paragraph that was itself added after the list,
  continuing that list in Word (`PULL_EDIT_NOT_VERIFIED`, as create starts a
  new list there);
- the last paragraph deleted after a table, which leaves the empty paragraph
  Word keeps after a final table (`PULL_UNMAPPED_INSERTION`);
- the paragraph deleted between a list and an indented paragraph that would
  then join the list (`PULL_EDIT_NOT_VERIFIED`).

When the paragraph between two lists of one kind is deleted, pull keeps them
two lists by giving the second another delimiter (`*` for `-`, `)` for `.`).
This holds when either list, or both, is wholly retyped in the same edit: the
retyped items carry their list's Word numbering, which places them.

`pull` compares the body, headers, footers, footnotes, every style the build
defines, numbering, tables, sections and page setup, the layout settings and
the document properties above. It does not compare the theme, the font
table, web and compatibility settings, custom XML parts, or table cell
margins (which Word adds when it saves a table); an edit made only there is
not reported.

The spacing above the first paragraph after a table is create's own: a
rebuild sets it on whatever paragraph follows a table. `pull` therefore does
not report that spacing where it moves with an edit. Two cases are covered:
the paragraph that now follows a table, and a paragraph added next to one
that has it, which Word gives the same spacing when you press Enter. That
spacing given to an added paragraph by hand reads the same as Word's copy,
so it is not reported either. Any other spacing is.

Keep-with-next works the same way. A rebuild sets it on the paragraph before
a legend or a signature block, so `pull` does not report it where it moves
with an edit: on the paragraph that now comes before one, or on one that has
lost it because what follows it changed. Any other keep-with-next change is
reported.

Exit codes: `0` when the edited DOCX reads as the build, `2` when changes or
diagnostics are reported (with `--apply`, after writing), `1` on an error.
`--json` prints the report as JSON.

**`create --replace` after a pull.** A pull is complete when every change
was written and no diagnostic was raised. Then `--apply` also writes
`<stem>.pull.json` beside the certificate, binding the edited DOCX's
SHA-256, the certified build and the pulled source's SHA-256. `create
--replace` accepts that one edited DOCX in place of the certified one when
it builds exactly the pulled source (copied over the original, as above). It
keeps the edited bytes in `.<stem>.create-overwritten-<uuid>/`, says so in
its output, and removes the record. Any other source, another edit to the
DOCX, or an incomplete pull still fails with `CREATION_OUTPUT_EDITED`. After
an incomplete pull, read the diagnostics, make those edits in the source by
hand, and rebuild with `--dangerously-overwrite-edited-docx`, which also
keeps the edited bytes.

### Migrating from a per-matter python-docx renderer

Projects that build new instruments (consents, resolutions, certificates)
with a copied python-docx script can replace it with one command per
document:

```bash
npx -y @usejunior/docx-markdoc create authoring/<slug>.mdoc outbound/draft --replace
```

The command writes these files into `outbound/draft/`:

- `<slug>.docx`;
- `<slug>.txt`, read back from the `.docx` and written beside it (not in a
  `text/` subfolder);
- `<slug>.verification.json`.

Add `--pdf` to generate `<slug>.pdf` when LibreOffice and `pdftotext` are
available. Use `--require-pdf` if a missing tool should fail the build. Nothing is
published unless every check that ran passes; a mismatch leaves
`<slug>.failed-verification.json` instead.

Convert each `.mdoc` once, using the table below. Clause numbers typed by
hand become Markdown ordered lists, whose real `1.` / `(a)` / `(i)`
numbering survives later redlines. Fill-ins become `{% fill %}…{% /fill %}`,
because bare `[…]` is now literal text. To keep a renderer's old
brackets-are-blanks reading while you convert, add `fill-ins: brackets` to the
frontmatter. Leftover pseudo-HTML
fails with `LEGACY_MARKUP`, and the error names the tag to use instead.
Make later edits through `docx-markdoc import` / `compile`, which produce
tracked changes. Once someone edits the `.docx` itself, `--replace` refuses
to rebuild over it (`CREATION_OUTPUT_EDITED`), so a rebuild cannot silently
discard those edits; `docx-markdoc pull` brings them back into the `.mdoc`.

### Moving from per-matter pseudo-HTML `.mdoc`

| Old convention | Markdoc |
|---|---|
| `<center>text</center>` | `{% center %}text{% /center %}` |
| `<legend>text</legend>` | `{% legend %}text{% /legend %}` |
| `<signer>Name, Title \| Date: ___</signer>` | `{% signer name="Name, Title" date="Date: ___" /%}` |
| `<!-- pagebreak -->` | `{% page-break /%}` |
| `<!-- page-numbers -->` | frontmatter `page-numbers: true` |
| `<!-- section: x footer="…" -->` | `{% section footer="…" /%}` |
| header or page number added with python-docx after the build | frontmatter `header:`, `header-first:`, `page-number-format:` (see Running headers) |
| `## 1. Heading` with a literal number, `(a) text` | `## Heading` plus an ordered list (real numbering) |
| `<u>Purchase Price</u>` | `{% u %}Purchase Price{% /u %}` |
| `[Effective Date]` as a highlighted blank | `{% fill %}Effective Date{% /fill %}` (or frontmatter `fill-ins: brackets`) |
| `document_id:` frontmatter | `title:` / `author:` / `date:`, or `x-document-id:` to keep it as unrendered metadata |

Leftover pseudo-HTML fails with `LEGACY_MARKUP`, and the error names the tag
to use instead.

The `create` command sits on the generic engine above: a closed-grammar
validator, a house theme, tag plugins and a section driver. The
template-backed `compile-greenfield` command is unchanged.

## Plain PDF render for finished documents

`renderPlainPdf` renders a finished, non-tracked DOCX with LibreOffice in a
disposable profile, then checks the `pdftotext -raw` text layer
(content-stream order, which for LibreOffice output is document order page by
page; a table row split across pages comes out cell fragment by cell
fragment). It also extracts the `pdftotext -layout` text of each page
(`layoutPageTexts`), which keeps word boundaries that the raw text can lose
when LibreOffice exports a justified line without space glyphs. Each
`requiredText` entry must appear within a single rendered page (anywhere on
it, headers and footers included, in either its raw or its layout text),
compared with whitespace collapsed and no other normalization. An empty PDF or an empty text layer fails. Missing
tools report `not_run`, never a pass. The input DOCX is copied, never
modified; an `outputPdfPath` that aliases it is refused. The PDF reaches
`outputPdfPath` only when every check passes, through a staged file renamed
over the destination, so a symlink or hard link that appears at the
destination mid-render is replaced, never written through. `pageCount` counts
form-feed-delimited pages, blank pages included. It needs LibreOffice
(`soffice`, or the path in `SAFE_DOCX_SOFFICE_BIN`) and `pdftotext` on the
machine, and no npm package beyond this one.

```ts
const verdict = await renderPlainPdf({
  docxPath: 'consent.docx',
  outputPdfPath: 'consent.pdf',
  requiredText: ['ACME WIDGETS INC.', '[Signature Page to Consent]'],
});
// verdict.status: 'passed' | 'failed' | 'not_run'; verdict.pageTexts: each page's text, when extraction ran
```

Annotation replies may be declared before their parents. Projection schedules
parents first and rejects cyclic reply graphs. A reply projected as a comment
requires its parent to be projected as a comment too.

Both edit-pair export functions reject source-only IR whose omitted before text
has not yet been resolved against the pinned source. Compile it first and export
from the resulting IR.

# Change: auto-xref links plain-text references at build time

## Why
Agreements refer to their own parts in plain text ("as set out in Section
4.02", "subject to Article IV"). `{% xref %}` turns a reference into a REF
field that follows renumbering, but converting every typed reference by hand
is a lot of markup in a long agreement, and a converter in front of `create`
is one more thing to maintain. `--warn-on-bare-xref` (#1711) already finds
these references and names the heading each one matches; it only reports them
(issue #1799).

## What Changes
- A frontmatter key `auto-xref: true` (values `true`, `false`; absent is off)
  makes `create` link each plain-text reference to a part of this document:
  `Section 2.01` and `ARTICLE II` as one field; `Article II` and other cases
  as the word and a bare-number field; `Section 2.01(a)` to the list item
  that renders it, else to Section 2.01 with `(a)` kept as text; plurals
  (`Sections 1.01, 1.02 and 2.01`, `Articles I and II`) as a labelled first
  field and one bare-number field per number; `Schedule 2.01` as the word and
  a bare-number field to Section 2.01; run-in and list numbers as the word and
  a full-number field. Body text, footnotes and note-to-draft anchors.
- A reference followed by "of" and anything but "this" names another
  document and stays text. "of this Agreement" (any "of this …") is this one.
- A reference is linked only where the field's cached result equals the
  typed text, so every paragraph reads the same with and without the key.
- A number no target renders stays text and warns `XREF_AUTO_UNRESOLVED`; a
  reference with a target that cannot be linked where it stands stays text
  and warns `XREF_AUTO_UNLINKED`. Neither fails the build.
- The rewrite is one source-normalization step (`autoCrossReferencedSource`)
  that replaces text in place on its own line. The lowering and the source
  oracle (read-back, round trip, cross-reference and PDF word checks) read
  the rewritten source; `pull` keeps the typed text.
- The bare-reference scan also treats a `[bracketed]` fill-in under
  `fill-ins: brackets` as a place an xref cannot stand.

## Impact
- Affected specs: docx-markdoc
- Affected code: `packages/docx-markdoc/src/create/{auto-cross-references,bare-references,lower,oracle,validate,cli-create}.ts`, `cli-help.ts`, README, CHANGELOG

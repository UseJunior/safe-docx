# Change: Tabbed exhibit and schedule indexes in created documents

## Why
Front matter lists exhibits and schedules as "Exhibit A [tab] Form of Note"
lines, the titles aligned in a second column. Creation Markdoc had no way to
write one: `{% table %}` always draws borders (#1197), and a plain paragraph
cannot take a tab stop, so a recreated agreement lost the aligned column
(issue #1710).

## What Changes
- A new block tag `{% front-list tab=… %}…{% /front-list %}`. Each source line
  of its content is one entry: a label, one TAB character and a title. Each
  entry becomes one `BodyText` paragraph with, in its own `w:pPr`, `w:jc`
  `left`, a left tab stop at `tab` (`w:tabs`) and `w:ind` with `w:left` and
  `w:hanging` both equal to `tab`, so the title starts at the tab stop and a
  title that wraps continues under the title column. The runs are the label,
  a `w:tab` and the title.
- Decisions:
  - **Units and default.** `tab` is in inches from the left margin, from a
    closed list `0.5`–`3` in steps of `0.25`, default `1.5` (wide enough for
    "Exhibit A" or "Schedule 1.01" in the house 12-point font). Like the
    `{% paragraph-layout %}` indents it is never twips; `tab="2160"` fails
    with a hint that 2160 twips is `tab="1.5"`, and `pos` (the `w:tab`
    attribute) is mapped to `tab` in the unknown-attribute error, not
    accepted as an alias, because its unit differs.
  - **The TAB is a literal character.** Markdoc keeps a TAB inside a line of
    text, so authors type it as is and there is no escape (`\t` stays a
    backslash and a `t`). An editor that expands tabs to spaces drops it, and
    the entry then fails rather than guessing a split at spaces. A character
    reference such as `&#9;` decodes to a TAB but fails: `pull` writes edits
    back at the TAB in the source line and would find none.
  - **A line without a TAB fails** (`INVALID_FRONT_LIST`), as do a line with
    more than one TAB (an entry has one split point, and `pull` must map the
    edited paragraph back unambiguously), a TAB inside bold, italics or a tag
    (the separator is never formatted), an empty label or title, a line
    break inside an entry (a long title wraps by itself), an entry that runs
    onto a second source line inside bold, italics or a tag, or in the
    one-line form (it would shift every later entry's source line, which is
    where `pull` writes), and content other than lines of text (a line
    starting with a list marker reads as a list).
  - **Inline formatting is allowed** in the label and the title, as in any
    paragraph: bold, italics, `{% u %}`, `{% smallcaps %}`, `{% fill %}` and
    the other inline tags, on either side of the TAB.
  - A blank line inside the tag separates content paragraphs and adds no
    entry; a one-line form `{% front-list %}A<TAB>B{% /front-list %}` is one
    entry.
- Verification: the layout token the read-back, the lowering and the source
  oracle compare gains the paragraph's direct tab stops
  (`tab.<w:val>=<w:pos>`, after the indents). The source oracle reads each
  entry's text and layout straight from the source (its own copy of the
  default tab), so a lost tab stop, hanging indent or TAB fails the build.
  The read-back compares the TAB exactly (a `w:tab` reads back as a tab).
  Because a TAB character inside `w:t` reads back as the same text, the token
  of a paragraph with tab stops also carries `tabRuns=<count>` of its
  `w:tab` run elements; the oracle expects one per entry.
- `pull` (#1406): a word edit in an entry's label or title is made in place
  (refused when the entry would be left without exactly one TAB); a deleted
  entry deletes its source line; a paragraph added in Word with an entry's
  layout (Enter at the end of an entry copies it) is written as a new line of
  the adjacent block-form front-list with the same tab (one that keeps an
  entry, so a list retyped whole is replaced by a new tag), or as a new
  `{% front-list %}` block when none is adjacent; an entry with another tab
  added between two entries of one list splits the list around a front-list
  of its own, reopening it with its own opening tag. Any other added paragraph
  holding a tab is still refused with `PULL_UNEXPRESSIBLE_TEXT`.
- `create --help` and the README document the tag; the ECMA-376 registry gains
  entries for `w:tab` and `w:tabs` (Part 1 §17.3.1.37 and §17.3.1.38).

The requirement "Paragraph layout in created documents" says no body
paragraph other than a `{% paragraph-layout %}` paragraph carries direct
`w:jc` or `w:ind`. A front-list entry is a second, separately specified
exception; the new requirement states it, the MODIFIED requirement names it,
and the round trip compares both. The MODIFIED text is built on the version
in `add-created-paragraph-layout-aliases`, which is still open: archive that
change first.

Alternatives considered: `tab-stops=` on `{% paragraph-layout %}` with an
escaped tab in text (issue #1710's second option) would spread a tab escape
through all paragraph text and leave the hanging indent to the author; and a
borderless `{% table %}` (#1197) would make an index a table, whose rows and
cells `pull` treats as structure (an added entry would be an added row). If
#1197 lands with `borders=none`, it covers side-by-side layouts such as
signature blocks; this tag stays the paragraph-level answer for indexes.

## Impact
- Affected specs: docx-markdoc (ADDED "Tabbed front-matter lists in created
  documents"; MODIFIED "Paragraph layout in created documents")
- Affected code: `packages/docx-markdoc/src/create/{validate,theme,lower,readback,oracle,pull,pull-source}.ts`,
  `src/cli-help.ts`, README; `spec-compliance/registry/ecma-376.md` and its
  generated artifacts
- No docx-core change: `ParagraphSpec.tabs` and `{ kind: 'tab' }` runs already
  exist.

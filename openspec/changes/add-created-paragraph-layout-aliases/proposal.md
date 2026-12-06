# Change: OOXML aliases and descriptive attribute errors on created paragraph layout

## Why
The main authors of creation Markdoc are AI models, and they already know
WordprocessingML. `{% paragraph-layout keepNext=true %}` failed with "Tag
'paragraph-layout' does not admit attribute 'keepNext'", which does not name
the attribute meant (`keep-with-next`). A model that guesses a unit had the
same problem: `indent-left="720"` (twips in mind) was rejected without saying
the value is in inches. Every such miss costs a failed run and a blind retry
(issue #1640).

## What Changes
- Each `{% paragraph-layout %}` attribute is one object holding its canonical
  name, its values (or `true`-only), its OOXML aliases and names, and a hint.
  There is no new central registry: the shared validator reads aliases and
  hints from these objects.
- `keepNext` and `keepLines` are accepted as aliases of `keep-with-next` and
  `keep-lines`, renamed to the canonical names before validation and
  lowering, so the document is the same either way. Giving both spellings of
  one flag fails with `INVALID_PARAGRAPH_LAYOUT` before any output. The
  indents (inches here, twips in OOXML) and `align` (`justify` here, `both` in
  `w:jc`) take no alias, only hints.
- An unknown attribute that is an attribute's OOXML name (`left`,
  `firstLine`, `hanging`, `jc`) or a near miss of a name (`keepnext`,
  `keep_with_next`) gets an error naming the attribute meant and its hint.
- A value outside an attribute's list gets the hint as well as the list, and
  its reading as OOXML where it has one (`720` twips is `indent-left="0.5"`).
- Error codes are unchanged; only the messages say more.
- Every tag `pull` writes anew (an added or retyped paragraph) uses the
  canonical names only; a tag it keeps around a wording edit keeps the
  source's spelling. `create --help` and the README
  list the aliases and units.

## Impact
- Affected specs: docx-markdoc (MODIFIED "Paragraph layout in created
  documents", "Pagination flags on created paragraph layout")
- Affected code: `packages/docx-markdoc/src/create/{validate,oracle}.ts`,
  `src/cli-help.ts`, README
- Follow-up: the same per-attribute shape for the other creation tags, where
  an attribute has an obvious OOXML counterpart; `w:`-prefixed names stay out
  of scope (Markdoc's tag grammar rejects a colon in an attribute name).

# Change: auto-xref links lists after a singular word, parenthetical references and comma clauses, and styles clause suffixes

## Why
`auto-xref: true` (#1799) left some references to this document as plain text
(issue #1824). A real agreement migrated onto it kept 2 to 3% fewer live
references than the script it replaced. Each one goes stale without a warning
when a Section is inserted above it, because the build skips it rather than
warning about it. The misses fell into these patterns:

- a list after a singular word ("Section 2.01 or 2.02"): only the first number
  was linked;
- references inside a parenthetical after a reference ("Article VIII (other than
  Section 8.04, …)"): the parenthetical a citation is read past was skipped
  whole;
- a list followed by a comma clause ("…, each of the Parties hereby agrees"): the
  sharing word read "of the Parties" as another document;
- a body reference to the Section it sits in ("this Section 3.16"), which the
  issue reports as missed;
- a clause suffix left as text after a fallback field ("(a)" of "Section
  2.01(a)") did not take the cross-reference style (disclosed in #1820).

## What Changes
- After a singular word, the numbers of a following list that have the first
  number's form (dotted numbers with as many dots, clause parts set aside, or
  Roman numerals) are linked as after a plural word; an undotted count ends the
  list. The range and another-document rules read the whole list.
- A parenthetical is part of a citation only when the citation is another
  document's. Otherwise the scan resumes before it, so a reference inside it is
  found and linked by its own rules.
- After a word sharing the qualifier, "of" and a pronoun (which, whom, them,
  these, those, us, you) or the parties ("the Parties", "such Party", "the other
  parties") name no document. Every other object still does, so every #1820
  external citation stays text.
- A body reference to the Section or Article it sits in is linked; tests pin it.
- `{% xref %}` admits `suffix`, clause parts written just after a number
  reference's field in its character style. `auto-xref` writes it for a clause
  suffix with no target of its own. The read-back, the oracle, the notes check,
  the `crossReferenceStyles` check and `pull` read it as they read a label.

## Impact
- Affected specs: docx-markdoc (MODIFIED "Plain-text references linked at build
  time", ADDED "Clause suffixes on cross-references in created documents").
  The MODIFIED requirement is added by `add-created-auto-cross-references`,
  which must be archived before this change.
- Affected code: `packages/docx-markdoc/src/create/{auto-cross-references,lower,validate,oracle,notes,readback,create,pull,pull-source}.ts`,
  `cli-help.ts`, README, CHANGELOG.

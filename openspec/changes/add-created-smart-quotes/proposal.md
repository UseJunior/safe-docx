# Change: Curly quotes from the creation style profile

## Why
A creation source is typed with straight quotes, and `docx-markdoc create`
writes them as typed. Typeset agreements use curly quotes (“ ” ‘ ’). A
converter can curl the quotes before `create`, but the source then no longer
matches what an author types, and every later edit has to be curled again
(issue #1801).

## What Changes
- The creation style profile admits `typography`, an object whose only key
  is `smartQuotes`, a boolean. Any other key or value, an explicit `null`
  included, and a `typography` that is not an object, fail with
  `INVALID_CREATION_PROFILE`, in `create` and in `validate --create` alike.
- With `smartQuotes: true`, create curls each straight `"` and `'` in the
  source's text by one rule, the rule of Word's AutoFormat: a quote opens at
  the start of a paragraph's text or after white space, `(`, `[`, `{`, a dash
  or an opening quote, and closes (or is an apostrophe) otherwise. The
  character before a quote is read across inline markup: bold, italic,
  `{% u %}`, `{% smallcaps %}` and note-to-draft anchors are read through, a
  `{% fill %}` shows its brackets, a cross-reference reads as a word and a
  footnote mark as nothing.
- It applies to the text of the body, headings, list items, quotes, table
  cells, footnotes, notes to draft (footnotes and comments) and
  table-of-contents entries. Left as typed: a curly quote the author typed,
  `{% literal %}` text (the way to keep a straight quote), an
  `{% esign-anchor %}` marker, and every attribute and frontmatter value
  (running headers and footers, signer names, a run-in paragraph's heading,
  an xref label, document properties). Code is not in the creation grammar.
- The rule runs on the parsed tree after `auto-xref` has linked the source's
  references, so a quote next to a linked reference reads it as the word it
  was (`Section 2.01's`, `"Section 2.01"`); it changes no other character.
- Verification: the source projection behind the round trip, the read-back
  comparison, the notes check and the PDF word check reads the curled text,
  so a smartQuotes build passes them and a build whose quotes were not
  curled fails them. A new `smartQuotes` certificate check projects the
  source without smart quotes and with each quote the rule reads marked, and
  holds the curled projection to the rule read on each paragraph as it is
  shown, with a negative control.
- `pull` reads curled text as the source's straight quotes, so an unchanged
  build pulls with no change. New text typed in Word is written with each
  curly quote the rule would make at that place as a straight quote, and any
  other character as typed; a straight quote typed in Word, which the build
  would curl, is written in a `{% literal %}` of its own and counted in the
  `straightQuotesKept` notice.
- A profile without `typography`, or with `smartQuotes: false` or an empty
  `typography`, builds the same DOCX as before.

## Impact
- Affected specs: docx-markdoc
- Affected code: `packages/docx-markdoc/src/create/{smart-quotes,profile,lower,oracle,create,pull,pull-source,cli-pull}.ts`, `cli-help.ts`, README, CHANGELOG

# Change: Pull keeps header and footer edits and the line endings of a CRLF or mixed source

## Why
`docx-markdoc pull` maps a header or footer edit in the edited DOCX into the
creation source's frontmatter. It found the frontmatter with a pattern that
expects `---` followed by LF, so a source saved with Windows (CRLF) line
endings had no frontmatter as far as pull was concerned. The splice then put
a second frontmatter block above the real one; the rebuild check rejected
that candidate, so the edit was reported as `PULL_HEADER_UNMAPPED` with a
misleading reason (`Unsupported block syntax 'hr'`) and the pull could never
complete (issue #1742). Every other offset and line computation in pull
assumes LF too, so body edits and added paragraphs in a CRLF file wrote LF
lines into it, and a rewritten frontmatter line in a mixed file lost its CR.

## What Changes
- Pull plans on the source as Markdoc reads it: markdown-it turns CRLF and
  a lone CR into LF before it numbers lines, so pull does the same, and its
  offsets, line numbers and fences agree with the parse.
- The frontmatter is found the way Markdoc's tokenizer finds it: the first
  line, trimmed, is `---`, and the block closes at the first later line that,
  trimmed, is `---`. A byte-order mark or whitespace around a fence no longer
  hides the block from pull either.
- The pulled source is written in the source's own line endings. A source
  with one kind of ending gets it on every line. In a mixed source pull keeps
  a piece table of where each part of the text it is writing came from: runs
  of the original source, and text its splices wrote. A newline copied from
  the original keeps its ending however far apart the edits are. Each changed
  region (the original text between two copied runs and what every batch of
  splices wrote there, so a deletion and the insertion written in its place
  later count as one replacement) is aligned on its lines of text: a line of
  text written unchanged keeps its ending; between two such lines, written
  lines of text take the endings of the removed lines of text in order, and
  blank separators those of the removed blank lines in order (blank lines
  never anchor the alignment, so a separator kept between two retyped
  paragraphs does not split the run; a region whose removed and written
  lines, after its unchanged first and last lines are set aside, multiply past
  4,000,000 (about 2,000 on each side) is anchored only by those end lines); any other new line
  takes the ending of the newline before it. The frontmatter rewrite, which gathers the
  running-text keys, names the line each written line rewrites (a key's last
  declaration, the one that sets it), so a rewritten key keeps its own ending
  when another key is removed or added. (Diffing the pulled text against the
  original after the fact cannot tell repeated lines apart, and an exact diff
  is too costly for long files with far-apart edits.) A kept lone CR before
  an empty LF line would read as one CRLF break, so that empty line is
  written with CRLF; the written text is checked to read back as exactly the
  pulled text, and pull fails with `PULL_LINE_ENDINGS`, writing nothing, if
  it ever does not. The pulled source is rebuilt, and the pull record hashed,
  in those endings, so `create --replace` builds exactly what was checked.
- An LF source pulls exactly as before.

## Impact
- Affected specs: docx-markdoc (ADDED "Pull keeps the source's line endings")
- Affected code: `packages/docx-markdoc/src/create/pull.ts`, README, CHANGELOG

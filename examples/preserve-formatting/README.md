# Replace a name across differently styled runs

This example addresses [python-docx #1604](https://github.com/python-openxml/python-docx/issues/1604). It changes **Red** *Fox* to **Blue** *Jay* in a synthetic Word document. A comment covers the name, a footnote follows the space, and a reviewer inserted “ now” after the name.

Open the [original](files/original.docx), [clean edit](files/clean.docx), [tracked edit](files/tracked.docx), [accepted edit](files/accepted.docx) and [rejected edit](files/rejected.docx). “Clean” applies our edits and leaves the reviewer's insertion open. Rejection can split the bold space into a separate run with the same formatting.

## Run and verify

From a built checkout with workspace dependencies installed, run the following command. Supply an empty output directory as the last argument to keep the generated files separate from earlier runs.

```sh
~/.local/bin/safe-docx-gate run -- node --import tsx examples/preserve-formatting/run.mts .tmp/name-example
```

[run.mts](run.mts) generates inputs, applies CLI and TypeScript edits and checks both refusal codes. The [verifier](../../packages/docx-mcp/src/testing/verify-mixed-run.ts) compares per-character emphasis, comment and footnote positions and IDs, side-part contents and the reviewer's insertion. Its checks target the synthetic document's direct formatting.

## Keep the anchor between words

Read the paragraph ID from JSON output. Use two replacements when you know which words correspond and have checked that neither lies inside a revision. The [batch plan](files/steps.json) changes Fox first, then Red. It leaves the space and note alone. Each step sets `preserve_references` to true.

```sh
cli=packages/safe-docx/bin/safe-docx.js
sample=examples/preserve-formatting/files
node "$cli" read-file "$sample/original.docx" --format json
node "$cli" batch-edit "$sample/original.docx" --plan-file-path "$PWD/$sample/steps.json" \
  --save-format tracked -o "$PWD/name-review.docx"
```

For a different file regenerate the plan using its paragraph ID and unique matches. To review selectively, use `extract-revisions` on the tracked output. Pass the new IDs as repeated `--revision-ids` flags to `accept-ai-edits` or `reject-ai-edits` with `--save-format tracked` and a new output path. The example uses author selection because the fixture has just one other author.

## Choose exact emphasis

In the [version without a note](files/without-note.docx) the entire name can be replaced at once. Compare the [tracked](files/explicit-tracked.docx) and [clean](files/explicit-clean.docx) outputs.

```sh
node "$cli" replace-text "$sample/without-note.docx" --para Target \
  --old 'Red Fox' --new '<b>Blue </b><i>Jay</i>' --instruction 'Rename the payee' \
  --formatting-mode explicit --preserve-references true --save-format tracked -o "$PWD/explicit.docx"
```

The default mode inherits the predominant run's properties. In this fixture that makes the whole untagged name bold, and an added italic tag alone leaves the second word bold too. Explicit mode sets bold, italic, underline and strike per segment using `<b>`, `<i>`, `<u>` and `<strike>`. Untagged segments turn all four off. Other properties such as color and size still come from the template. Here both new words take the first run's dark blue color. Use separate replacements to keep each word's own color.

For TypeScript use `formattingMode: 'explicit'` and `preserveReferences: true` on `DocxDocument.replaceText`, `replaceTextAtRange` or the options argument of `replaceParagraphTextRange`. Supply parts with `addRunProps` as in [run.mts](run.mts). The core API takes plain strings or parts. The MCP and CLI paths parse inline tags.

## When to stop

- `REFERENCE_IN_REPLACEMENT_RANGE` identifies live footnote or endnote anchors strictly inside the changed span. Narrow the edit to keep them. The guard defaults to false, so an unguarded edit can remove a note. It does not protect comment endpoints or relocate anchors.
- `UNSAFE_CONTAINER_BOUNDARY` can mean the match enters a reviewer's insertion. Review the revision before editing. Splitting that match can attribute new text to the reviewer or nest revisions so selective resolution fails with `AMBIGUOUS_REVISION_OVERLAP`. Leave the revision in place until you have permission to resolve it.

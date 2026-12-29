# @usejunior/safe-docx

Edit Word and OpenDocument files with coding agents.

[![npm version](https://img.shields.io/npm/v/@usejunior/safe-docx)](https://www.npmjs.com/package/@usejunior/safe-docx)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache--2.0-green.svg)](https://github.com/UseJunior/safe-docx/blob/main/LICENSE)

Safe Docx is a local MCP server and CLI for reading, searching, editing, comparing, converting, and saving document files. It preserves DOCX structure and can produce clean or tracked-changes output. Documents are processed on your machine.

## Example

Ask your coding agent:

```text
Edit NDA.docx. Change the governing law from New York to Delaware.
Save a clean copy and a tracked-changes copy. Do not change anything else.
```

Safe Docx finds the clause, applies the targeted edit, and writes both files for review. The rest of the document stays outside the requested edit.

Follow the complete [editing walkthrough](https://github.com/UseJunior/safe-docx/blob/main/docs/tutorial.md).

For a name spanning different styles, see the [mixed-run replacement example](https://github.com/UseJunior/safe-docx/tree/main/examples/preserve-formatting). Use `--formatting-mode explicit` to choose emphasis for each segment and `--preserve-references true` to refuse edits that would consume a footnote or endnote. Both options apply to DOCX body paragraphs.

## Install

```bash
npm install --global @usejunior/safe-docx
safe-docx --help
```

The package installs both `safe-docx` and `safedocx`; use `safe-docx` in new configurations.

## Configure An MCP Client

Locate the installed executable with `command -v safe-docx` (`where safe-docx` on Windows). Desktop applications may not inherit your terminal's `PATH`, so configure clients with that absolute path. The server takes no arguments and uses `stdio`.

Claude Code:

```bash
claude mcp add safe-docx -- /absolute/path/to/safe-docx
```

JSON-based clients, including Antigravity CLI (`~/.gemini/config/mcp_config.json`):

```json
{
  "mcpServers": {
    "safe-docx": {
      "command": "/absolute/path/to/safe-docx",
      "args": []
    }
  }
}
```

See [installation and verification](https://github.com/UseJunior/safe-docx/blob/main/docs/installation.md) for pinning a version, inspecting the package before install, and building from source.

## Tools

- **Read and navigate:** `read_file`, `get_document_outline`, `get_sections`, `grep`
- **Edit:** `replace_text`, `insert_paragraph`, `batch_edit`, `clear_formatting`
- **Format:** `format_layout`, `format_numbering`, `format_section`, `insert_section_break`
- **Headers and footers:** `get_headers_footers`, `set_header_footer` (header/footer paragraph ids also work in `replace_text` and `insert_paragraph`)
- **Tracked changes:** `has_tracked_changes`, `extract_revisions`, `accept_changes`, `accept_ai_edits`, `reject_ai_edits`
- **Compare:** `compare_documents`
- **Document properties:** `get_document_properties`, `set_document_properties`
- **Comments and footnotes:** `add_comment`, `get_comments`, `delete_comment`, `get_footnotes`, `add_footnote`, `update_footnote`, `delete_footnote`
- **Save and convert:** `save`, `export`, `convert_to_odt`, `get_file_status`, `close_file`

Parameters and behavior for each tool are in the [tool reference](https://github.com/UseJunior/safe-docx/blob/main/packages/docx-mcp/docs/tool-reference.generated.md).

## Compare Documents From Code

`@usejunior/safe-docx/compare` compares two DOCX files without starting the server. It is an ES module. Use 20.16 or later on Node 20, 22.3 or later on Node 22, or any later major version. On Node 18, on Node 21 and on earlier releases of Node 20 and 22 the comparison runs, but `timeBudgetMs` has no effect and the limit on XML nesting depth is not applied.

```js
import { readFile, writeFile } from 'node:fs/promises';
import { compareDocuments, comparisonErrorInfo } from '@usejunior/safe-docx/compare';

const original = await readFile('original.docx');
const revised = await readFile('revised.docx');

try {
  const { document, stats } = await compareDocuments(original, revised, { author: 'Reviewer' });
  await writeFile('redline.docx', document);
  console.log(stats.insertions, stats.deletions);
} catch (error) {
  const info = comparisonErrorInfo(error);
  if (!info) throw error;
  console.error(info.code, info.family);
}
```

`redline.docx` is the revised document with tracked changes against the original. Differences that the comparison finds but cannot write as tracked changes are listed in the result's `unrepresentedChanges`, or it throws. It does not report every difference: a changed document title, for example, is taken from the revised file and not listed. For the `TypeError` that an unsupported option throws, `comparisonErrorInfo` returns `undefined`.

The entry also exports `ComparisonError`, `DocumentTooLargeError` and the types of the options and the result. Options, limits and error handling are described in the [`@usejunior/docx-compare` README](https://github.com/UseJunior/safe-docx/blob/main/packages/docx-compare/README.md).

## Edit Documents From Code

`@usejunior/safe-docx/edit` edits a DOCX file with tracked changes without starting the server. It is an ES module.

```js
import { readFile, writeFile } from 'node:fs/promises';
import {
  DocxDocument, applyCheckedEdit, createRevisionContext, inferStartingRevisionIdState,
} from '@usejunior/safe-docx/edit';

const document = await DocxDocument.load(await readFile('contract.docx'));
document.insertParagraphBookmarks('contract'); // gives each paragraph an id; without one, readParagraphs() skips it

const { paragraphs } = document.readParagraphs();
const target = paragraphs.find(({ text }) => text.includes('30 days'));
if (!target) throw new Error('No paragraph mentions 30 days');

const tracking = createRevisionContext({
  author: 'Reviewer',
  // Numbers the new changes after those the document already holds.
  idState: inferStartingRevisionIdState(...await document.getRevisionSeedDocuments()),
});
const { doc } = await applyCheckedEdit(document, tracking, (copy, revisions) => {
  copy.replaceText({ targetParagraphId: target.id, findText: '30 days', replaceText: '45 days' }, revisions);
});

const { buffer } = await doc.toBuffer({ cleanBookmarks: true }); // leaves the ids out of the file
await writeFile('contract-edited.docx', buffer);
```

`applyCheckedEdit` makes the edit on a copy and checks it: rejecting all changes must give the document as it was, and accepting them must give the same edit made without tracking. If not, it throws `RevisionFidelityViolation`. It returns the edited copy as `doc`; `document` does not change. To make several edits, pass the returned `doc` to the next call with the same `tracking`, or make them all in one function.

The function runs twice, once with `revisions` and once with `undefined`, so pass `revisions` on to every edit and change nothing outside the copy. An edit that names a `part` (a header, footer or footnote) returns a promise: await it in the function, or return it. Calling an edit such as `replaceText` directly, without `applyCheckedEdit`, runs no check, and without `revisions` it is not tracked. `findText` must occur exactly once in the paragraph: text that is missing or repeated, or an unknown paragraph id, throws a plain `Error`. An edit that SafeDocx cannot make safely throws, often a `SafeDocxError` with a `code`. Paragraph ids belong to the open document: after you save and load a file, read them again.

## Not Optimized For

Safe Docx is not a visual editor or layout engine. It does not provide browser rendering, real-time collaboration, or pixel-level pagination guarantees. `.dotx` templates must be converted to `.docx` before use.

## Links

- [Repository](https://github.com/UseJunior/safe-docx)
- [Changelog](https://github.com/UseJunior/safe-docx/blob/main/CHANGELOG.md)
- [TypeScript library (`@usejunior/docx-core`)](https://www.npmjs.com/package/@usejunior/docx-core)
- [Standards conformance](https://usejunior.com/engineering/safe-docx/conformance)
- [Issues](https://github.com/UseJunior/safe-docx/issues)

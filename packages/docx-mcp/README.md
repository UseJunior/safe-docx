# @usejunior/docx-mcp

MCP tools for reading, editing, and comparing `.docx` and `.odt` files.

[![npm](https://img.shields.io/npm/v/%40usejunior%2Fdocx-mcp)](https://www.npmjs.com/package/@usejunior/docx-mcp)
[![Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-green.svg)](../../LICENSE)

End users should run the wrapper package:

```bash
npm install --global @usejunior/safe-docx
safe-docx
```

See [installation and verification](../../docs/installation.md) for pinned versions, package inspection, source builds, and MCP client configuration.

## Tools

- read and search document content;
- apply text, paragraph, formatting, comment, and footnote edits;
- inspect and accept tracked changes;
- save clean and tracked copies;
- compare two documents;
- export documents and structured revisions.

See the [generated tool reference](docs/tool-reference.generated.md) for the complete schemas.

Concurrent file-first opens for the same canonical path (or Google Doc ID) share one provider operation. `close_file` invalidates pending opens even when no session has been published yet; interrupted calls return `SESSION_CLOSED`. A subsequent call starts fresh work. Late completion or failure of a cancelled open cannot replace that session or remove its pending work. Explicit local `open_document` calls also respect closure, while retaining their replacement and normalization behavior.

See the [architecture](../../docs/architecture.md), [installation guide](../../docs/installation.md), and [generated tool reference](docs/tool-reference.generated.md).

### Revision fidelity

Tracked edit previews are validated before candidate session publication, and
`compare_documents` validates before writing output. On a mismatch, the tool
returns `REVISION_FIDELITY_VIOLATION` with side/part/location diagnostics and
publishes no candidate state or file. The default is enabled. Set
`SAFE_DOCX_REVISION_FIDELITY=0` in the server environment to explicitly disable
this additional round-trip check for performance; existing AI-markup validation
and comparison safety checks remain enabled.

The default applies to tracked MCP sessions. Legacy TypeScript tool helpers
that supply their own revision context without a session author retain their
existing behavior.

### Document size

Comparison memory grows with document size, so `compare_documents` refuses a
document with more than 5,000 paragraphs with `DOCUMENT_TOO_LARGE`, carrying
both documents' `paragraphs` and the `limit`, rather than letting the server
run out of heap. The count is a heuristic measured on long contracts:
unusually dense paragraphs can still exhaust a small heap below it. To compare
larger documents, start the server with
`SAFE_DOCX_COMPARE_MAX_PARAGRAPHS=<n>` and a heap to match,
`NODE_OPTIONS=--max-old-space-size=<MB>` (about 0.4 MB per paragraph; see the
docx-compare README, "Document size and memory"). `safe-docx compare` reads
the same variable, and `--max-paragraphs <n>` overrides it.

## 1. Core
- [x] 1.1 `DocxDocument.getRevisionStoryClones` / `getRevisionDefinitionPartClones` expose the parts accept/reject resolve.
- [x] 1.2 `extractRevisions` walks any story root, finds paragraphs without a session bookmark, and tags records with part and story.
- [x] 1.3 `listStylePropertyChanges` and `extractDefinitionRevisions` report definition-part records.

## 2. MCP
- [x] 2.1 `has_tracked_changes` and `extract_revisions` inspect all stories, report checked and skipped parts, and accept `include_definition_changes`.
- [x] 2.2 Catalog descriptions, generated tool reference, manifests, docs.
- [x] 2.3 Tests for footer, footnote, comment, style, numbering, body-only and a footer-only comparison redline.

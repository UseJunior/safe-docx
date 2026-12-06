## 1. docx-primitives: Footnote Primitives
- [x] 1.1 Add footnote namespace constants to `namespaces.ts`
- [x] 1.2 Create `footnotes.ts` with types, bootstrap, CRUD functions
- [x] 1.3 Add DocxDocument wrapper methods in `document.ts`
- [x] 1.4 Export `footnotes.ts` from `index.ts`
- [x] 1.5 Create `footnotes.test.ts` with allure BDD-style tests

## 2. safe-docx: MCP Tools
- [x] 2.1 Create `get_footnotes.ts` MCP tool
- [x] 2.2 Create `add_footnote.ts` MCP tool
- [x] 2.3 Create `update_footnote.ts` MCP tool
- [x] 2.4 Create `delete_footnote.ts` MCP tool
- [x] 2.5 Register all 4 tools in `server.ts`

## 3. Inline Footnote Markers
- [x] 3.1 Modify `document_view.ts` to render `[^N]` markers at footnote reference positions

## 4. Tests and Verification
- [x] 4.1 All footnote primitives unit tests pass
- [x] 4.2 All MCP tool tests pass
- [x] 4.3 Type check passes across monorepo
- [x] 4.4 View/edit isolation verified (replace_text works on paragraphs with footnote references)

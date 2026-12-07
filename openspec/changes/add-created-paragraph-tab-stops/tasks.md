## 1. Implementation
- [x] 1.1 Tab-stop vocabulary and parser in `layout-vocabulary.ts`; the `tabs` attribute spec, with its hint and OOXML names
- [x] 1.2 Lower `tabs` to `w:tabs`, and a TAB inside a paragraph-layout to a `w:tab` run; refuse a TAB at a line's start or end
- [x] 1.3 `tabs` on a profile's named paragraph style
- [x] 1.4 Tab stops and the count of tab runs in the shared layout token: lowering, read-back, source oracle (its own parser), named-style check
- [x] 1.5 The PDF checks: a TAB splits the required text; a leader run splits words on both sides of the word check
- [x] 1.6 `pull`: TABs in paragraph-layout paragraphs, added paragraphs with tab stops
- [x] 1.7 docx-core `decimal` alignment and `hyphen` leader
- [x] 1.8 `create --help`, README recipes, CHANGELOG, registry entries; tests in their own file

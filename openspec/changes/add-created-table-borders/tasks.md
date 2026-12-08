## 1. Implementation
- [x] 1.1 `borders` on `{% table %}`: the closed value list and `INVALID_TABLE_BORDERS` in `validate.ts`
- [x] 1.2 Lower each value to all six `w:tblBorders` edges, `none` for an edge without a line; `all` unchanged byte for byte
- [x] 1.3 `pull`: read table borders as what each edge draws, so Word's save of a borderless table is not a change
- [x] 1.4 `create --help`, README grammar entry and borderless signature-page recipe, CHANGELOG, registry entry for ST_Border
- [x] 1.5 Tests in their own file, including a LibreOffice render with a ruled control

## 1. Implementation
- [x] 1.1 Skip `x-` metadata lines in `parseCreationFrontmatter`, before the closed key check
- [x] 1.2 Name the key meant for a near miss, and the `x-` spelling otherwise, in the unknown-key message
- [x] 1.3 `create --help` and README document the namespace
- [x] 1.4 Tests in their own file: byte-identical DOCX with and without the keys, typo still fails, `validate --create` parity, `pull` keeps the lines

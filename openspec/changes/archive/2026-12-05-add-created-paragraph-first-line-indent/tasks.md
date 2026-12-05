## 1. Implementation
- [x] 1.1 Admit `indent-first` in the validator and reject it with `indent-hanging`
- [x] 1.2 Lower it to `indent.firstLineTwips` on the paragraph spec
- [x] 1.3 Add `ind.firstLine` to the source-oracle layout token (the read-back and lowering tokens already carry it)
- [x] 1.4 Map a direct `w:firstLine` back to `indent-first` in `pull`
- [x] 1.5 README, `create --help`, conformance registry, tests

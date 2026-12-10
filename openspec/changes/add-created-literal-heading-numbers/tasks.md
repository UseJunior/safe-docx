## 1. Implementation
- [x] 1.1 Compute the legal heading number in one place (`legalHeadingNumber`) for cached cross-reference results and the literal check
- [x] 1.2 Check, remove and assign ids for literal heading numbers in a source-normalization step (`HEADING_NUMBER_MISMATCH`, `DUPLICATE_ID`)
- [x] 1.3 Run it where the source is read: the lowering, the source oracle and `pull`
- [x] 1.4 Keep `DUPLICATE_HEADING_NUMBER` for unreadable forms, its message naming the form create reads
- [x] 1.5 `create --help`, README, CHANGELOG, tests in their own file

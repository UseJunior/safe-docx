## 1. Implementation
- [x] 1.1 Admit the frontmatter key `auto-xref` (true or false)
- [x] 1.2 Share the bare-reference scan's text assembly, places and source locations with a scan for singular, plural and Schedule references
- [x] 1.3 Plan source edits against the numbered targets the lowering computes, only where the cached result equals the typed text; warn `XREF_AUTO_UNRESOLVED` and `XREF_AUTO_UNLINKED`
- [x] 1.4 Check the edited source lowers to the same text, leaving refused references as text
- [x] 1.5 Read the edited source in the lowering and the source oracle; keep typed text in `pull`
- [x] 1.6 `create --help`, README, CHANGELOG, tests in their own file

## 1. Implementation
- [x] 1.1 Find each ignorable tag marker in the source text, checked against Markdoc's tokens and parse errors
- [x] 1.2 Remove the markers with the whitespace rule, keeping every line
- [x] 1.3 Read the source without them in auto-xref, the lowering, the source oracle, create's own checks and pull
- [x] 1.4 Report a tag the removal could not place as `IGNORABLE_TAG_UNREAD`
- [x] 1.5 `pull` notice and `ignorableTagsDropped`
- [x] 1.6 `create --help`, README, CHANGELOG, tests in their own file

## 1. Implementation
- [x] 1.1 Validate `labelBreak` in `headingFormats`; refuse it beside `runIn: true`
- [x] 1.2 Write `w:suff w:val="nothing"` on the level and a leading line break on each numbered heading paragraph of the level
- [x] 1.3 Refuse a text cross-reference to a heading of such a level (`XREF_TEXT_TARGET_UNSUPPORTED`)
- [x] 1.4 Extend the `headingFormats` check with the suffix and the leading break
- [x] 1.5 `pull`: read the break after a no-suffix label as the label's
- [x] 1.6 `create --help`, README, CHANGELOG, tests in their own file

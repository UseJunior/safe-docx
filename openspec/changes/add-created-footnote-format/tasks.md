## 1. Implementation
- [x] 1.1 docx-core: `FootnoteSpec.numberSeparator` (`space` default, `tab`, `none`), validated, emitted as the run after the note's mark
- [x] 1.2 Profile `footnoteFormat` (`sizePt`, `spacingAfterPt`, `numberSeparator`) through a shared text-format validator; a declared `FootnoteText` style only with a size or space after and a footnote
- [x] 1.3 Lowering: the separator on every footnote spec (source notes and notes to draft) and in the projection
- [x] 1.4 Read-back of each note's separator and paragraph styles and the resolved `FootnoteText` style; the `footnoteFormat` check
- [x] 1.5 Import admits only the separator tab run of a note and keeps it out of the note's text
- [x] 1.6 `pull` round trip with no change; a changed separator or size reported
- [x] 1.7 `create --help`, README, CHANGELOG, tests in their own files

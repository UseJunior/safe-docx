## 1. Implementation
- [x] 1.1 Profile `emphasisFormats`, validated, defaults dropped, absent from the resolved profile when it changes nothing
- [x] 1.2 The markdocx engine applies the formats to strong and emphasis, an inner node winning a shared key
- [x] 1.3 `{% b %}` and `{% i %}` in the creation grammar, theme, notes anchors, `{% tc %}` entries, footnotes and pull's source map
- [x] 1.4 The notes lead-in written with `{% b %}`/`{% i %}`
- [x] 1.5 The `emphasisFormats` certificate check with a negative control
- [x] 1.6 `pull` writes new bold and italic as `{% b %}`/`{% i %}` where the profile remaps `**`/`*`, and maps cells and list items that start with emphasis
- [x] 1.7 README, CHANGELOG, `create --help`, tests in their own file
- [x] 1.8 `emphasisFormats.strongEmphasis` for `***text***`: profile, engine, check, pull, docs and tests

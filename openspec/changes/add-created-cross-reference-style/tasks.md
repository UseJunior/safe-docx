## 1. Implementation
- [x] 1.1 docx-core: `characterStyleId` on text runs and number cross-references, written as `w:rStyle` on every run of the field; validated against the declared character styles
- [x] 1.2 Validate `crossReference` in the style profile and emit its character style to styles.xml
- [x] 1.3 Apply the style to every number `{% xref %}` and the "Section " before it, in the body and in notes; admit `style="none"`
- [x] 1.4 Read back the style of each REF field's runs and count the styled characters; add the `crossReferenceStyles` check and property-level run properties in the named-style token
- [x] 1.5 LibreOffice field-update job in the oracle helper; a gated test that updates the fields and reads the style back
- [x] 1.6 `create --help`, README, ECMA-376 registry, CHANGELOG, tests in their own file

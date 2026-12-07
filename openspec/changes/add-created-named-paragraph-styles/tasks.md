## 1. Implementation
- [x] 1.1 Move the paragraph-layout value lists to a leaf module both the profile and the grammar read
- [x] 1.2 Validate `paragraphStyles` in the style profile and emit each named style to styles.xml
- [x] 1.3 Admit `style` on `{% paragraph-layout %}`; fail an unknown name with `UNKNOWN_PARAGRAPH_STYLE`; check indents over the style's
- [x] 1.4 Lower a styled paragraph to `w:pStyle` with direct overrides; resolve section-break alignment through `basedOn`
- [x] 1.5 Carry `pStyle` in the read-back, lowering and source-oracle layout tokens; add the named `styles` check
- [x] 1.6 `pull` writes an added paragraph in a profile style as a styled tag
- [x] 1.7 `create --help`, README, ECMA-376 registry, tests in their own file

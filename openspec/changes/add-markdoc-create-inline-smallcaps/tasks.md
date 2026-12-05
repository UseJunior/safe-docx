## 1. Grammar and rendering

- [x] 1.1 Render `{% smallcaps %}` in the markdocx engine and carry
      `smallCaps` in `InlineStyle`, the default preset and the creation theme
      (`SDX-MDOC-SMALLCAPS-01`, `-04`).
- [x] 1.2 Admit `{% smallcaps %}` in the closed creation grammar, with no
      attributes, nesting with bold, italic, `{% u %}`, fill-ins and literal
      text (`-02`).
- [x] 1.3 Fail closed on an empty tag, attributes (also inside `{% tc %}`),
      block placement and a text cross-reference inside the tag (`-03`). The
      footnote refusals first added here were lifted by
      `admit-annotation-smallcaps` (#1622).

## 2. Verification and pull

- [x] 2.1 Confirm the round-trip oracle reads a paragraph holding only
      `{% smallcaps %}` as a body paragraph (`-02`).
- [x] 2.2 Map `{% smallcaps %}` in `pull` and write small-caps runs of an
      added paragraph back as the tag (`-05`).

## 3. Documentation and validation

- [x] 3.1 Document `{% smallcaps %}` in the docx-markdoc README, the CLI
      grammar help and the changelog.
- [x] 3.2 Run focused package tests, `openspec validate --strict` and the
      repository pre-submit chain.

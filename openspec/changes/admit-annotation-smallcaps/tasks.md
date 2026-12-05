## 1. Implementation

- [x] 1.1 Read a body run's effective small caps (on, or a direct off) from the source run during annotation import.
- [x] 1.2 Accept `smallCaps` on generated comment and footnote runs and write `w:smallCaps` (`w:val="0"` for off).
- [x] 1.3 Admit `w:smallCaps` in annotation import, keep it on canonical runs and in `{% annotation-run smallcaps=true|false %}`.
- [x] 1.4 Lift the creation refusals for `{% smallcaps %}` in a footnote and for a footnote text reference to a small-caps target.

## 2. Verification

- [x] 2.1 Build the issue's repro and check `w:smallCaps` on exactly the tagged footnote run (`SDX-MDOC-NOTESMALLCAPS-01`).
- [x] 2.2 Round-trip small caps through import, Markdoc parsing and comment/footnote projection (`-02`).
- [x] 2.3 Round-trip inherited and explicitly-off small caps, and import tag-like comment text as text (`-03`).
- [x] 2.4 Run `openspec validate --strict` and the repository pre-submit chain.

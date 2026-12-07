## 1. Implementation
- [x] 1.1 Find plain-text Section/Article references in the creation source, outside xref, literal, fill-in, TOC entry, e-sign anchor and rationale content
- [x] 1.2 Resolve each against the full numbers the lowering computes for xref cached results, and word the warning with the matching `{% #id %}`
- [x] 1.3 `validate --create` and `create` print the warnings on stderr; `validate --create` adds them to its JSON; outputs unchanged
- [x] 1.4 `--fail-on-bare-xref` fails both commands before anything is written
- [x] 1.5 Help, README and CHANGELOG
- [x] 1.6 Tests in their own file: issue repro, create output unchanged, the flag, scan scope and matching, list and run-in numbers

## 1. Implementation
- [x] 1.1 Validate `headingFormats.title` and `unnumbered` (text-format keys, run flags, `underline` single/none, `align`); refuse numbered-level keys and a conflicting `titleSizePt`
- [x] 1.2 Write the title format on Title and declare Unnumbered Heading (based on Title) only with `unnumbered`; route every `#` after the first to it
- [x] 1.3 Read back Title and Unnumbered Heading (run flags, alignment, size, space after); extend the `headingFormats` check with their formatting and placement
- [x] 1.4 Source oracle: a `#` in capitals for the PDF word check
- [x] 1.5 `pull`: a paragraph in Unnumbered Heading is a `#` heading
- [x] 1.6 `create --help`, README recipe and heading formats, CHANGELOG, tests in their own file

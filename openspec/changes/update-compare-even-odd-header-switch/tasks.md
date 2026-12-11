## 1. Implementation

- [x] 1.1 Record Word's comparison of the switch change as oracle evidence (`issue-1665-word-16.115.3.json`).
- [x] 1.2 Turn `w:evenAndOddHeaders` on in the input that has it off, in schema order, creating the settings part, its relationship and content type when absent.
- [x] 1.3 Report the switch as one `settings` entry, with its warning naming the projection whose even pages differ.
- [x] 1.4 Read revision fidelity with both inputs under the published switch.
- [x] 1.5 Replace the refusal and the old pairing tests with page-by-page checks under both appliers, the schema gate, and the review shapes from #1676.
- [x] 1.6 Document the scope in `compare_documents` and the changelog.
- [x] 1.7 Read the settings part through the document relationship in every reader (alignment, normalization, page checks, revision fidelity), keep the inserted switch in sequence around `mc:AlternateContent`, and refuse a wrapped switch.

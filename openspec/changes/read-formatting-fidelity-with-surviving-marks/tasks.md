## 1. Implementation

- [x] 1.1 Stamp removed marks with the surviving mark's paragraph and mark run properties before the fidelity projections
- [x] 1.2 Read the pipeline's source-side fidelity projections the same way
- [x] 1.3 Give the section-boundary paragraph a pending mark `w:rPrChange`'s snapshot, as it already takes a pending `w:pPrChange`'s
- [x] 1.3a Relocate a whole-paragraph mark revision onto the preceding mark only when both marks carry the same run properties
- [x] 1.4 Leave terminal paragraph-mark residue out of the fidelity alignment, only for the paragraph that carried the removed final mark
- [x] 1.4a Give a snapshot-driven removed mark the survivor's Reject All run properties inside its `w:rPrChange` snapshot
- [x] 1.5 Tests: the #1664 synthetic repro publishes; terminal residue is excused only when the final mark resolves away; a real formatting divergence still fails
- [x] 1.6 Measure the #1664 bench sample before and after
- [ ] 1.7 Record Word Reject All for an inserted paragraph merged into an empty paragraph once Word automation is available

# Change: Read formatting fidelity with the surviving paragraph mark

## Why

The publication gate checks a redline's Accept All and Reject All projections twice for paragraph formatting, and the two checks read a paragraph merge differently. When a projection removes a paragraph mark (Reject All of an inserted mark, Accept All of a deleted one), the paragraph's content joins the following paragraph.

- **Paragraph-property check (#1493):** reads the merge with the properties of the mark that survives, the following paragraph's. ECMA-376 Part 1 §17.13.5.15, Aspose.Words and Word agree on this reading; Word 16.114 was measured in `scripts/oracle/word/evidence/issue-873-word-16.114.json`, case f2.
- **Formatting-fidelity check:** reads the merge with the acceptor's own rule, characterized against LibreOffice. That rule keeps the leading paragraph's properties when the leading paragraph keeps content, or when Reject All merges it into an empty paragraph.

The two checks disagree on a common shape. A paragraph is inserted directly before an empty paragraph the original already had. Reject All removes the inserted paragraph. The fidelity check then gives the inserted paragraph's alignment, spacing, style and mark run properties to the original empty paragraph, and refuses the redline, although Word's Reject All shows the empty paragraph unchanged. Of 43 sampled refusals in #1664, nearly every paragraph divergence was on such an empty paragraph.

The fidelity check also counted the empty final paragraph that a projection leaves when it resolves the final paragraph mark away (a story's last mark cannot be removed). The topology check has excused that residue since #1027.

## What Changes

- **Merge reading.** `compareSourceProjectedFormattingFidelity` reads both projections with the surviving mark's properties. Before projecting, every paragraph whose mark the projection removes takes the paragraph properties and the mark run properties of the mark that survives; it keeps its own revision markers and section boundary. The source sides in the tagged pipeline are read the same way, through a new internal `projectWithSurvivingMarkProperties`.
- **Pending snapshots.** A mark that Reject All removes only because its pending `w:rPrChange` snapshot records it as inserted gets the survivor's Reject All run properties in that snapshot, which Reject All restores before it merges.
- **Terminal residue.** The fidelity check leaves out terminal paragraph-mark residue, under the same condition as the topology check. It drops the actual view's final empty paragraph only when that paragraph is the one paragraph beyond the expected topology and is the same paragraph that carried the removed final mark. `projectWithSurvivingMarkProperties` tags that paragraph before projecting, and the fidelity module checks the tag. The public `compareFormattingFidelity` signature is unchanged.
- **Serializer counterpart (#1465 split shape).** When an aligned paragraph gains or loses its section break, the serializer adds an empty boundary paragraph that owns the original mark. For `w:pPr` (#1493), that paragraph already takes a pending `w:pPrChange`'s snapshot. It now does the same for the mark's run properties: a pending paragraph-mark `w:rPrChange` contributes its snapshot, and the record stays on the leading paragraph. Without this, Word's Reject All keeps the boundary mark's pending value instead of the original's rejected one, and the new reading refuses those comparisons.
- **Serializer counterpart (#891 mark relocation).** A whole-paragraph deletion or note-bearing insertion moves its mark revision onto the preceding paragraph's mark when the two paragraphs' properties match or can be transferred (#891, #1493). Under the surviving-mark reading, the merged paragraph also takes the surviving mark's run properties, which neither the property match nor the transfer covers. The relocation now also requires both marks to carry the same run properties (`paragraphMarkSignature`); otherwise the paragraph keeps its own mark revision. Without this, the real-corpus gate refused a paragraph deletion after a bold heading mark (`nvca-management-rights-letter`). Where such a paragraph ends its story, LibreOffice's Accept All can again leave an empty final paragraph, the #891 symptom, in that narrower case.
- **Code moves.** `stampSurvivingMarkProperties` gains `markRunProperties` and `keepSectionBoundaries` options. `finalParagraphMarkResolvesAway` moves to `paragraphPropertyParity.ts`, and `pipeline.ts` re-exports it.

**Consequence (reverses the #1493 invariant).** #1493 described the two checks together as passing only when the LibreOffice reading and the surviving-mark reading agree. After this change both checks use the surviving-mark reading. The gate can therefore publish a redline whose Reject All in LibreOffice gives an empty original paragraph the formatting of a rejected inserted paragraph next to it: its alignment, spacing, style or mark font size. Word, Aspose.Words and the spec show the original formatting. The acceptor's merge rule (`resolveParagraphMarkRevision`) and docx-core's `reject_changes` are unchanged.

## Impact

- Affected specs: `docx-comparison`
- Affected code: `packages/docx-compare/src/tagged/formattingFidelity.ts`, `packages/docx-compare/src/tagged/paragraphPropertyParity.ts`, `packages/docx-compare/src/tagged/pipeline.ts`, `packages/docx-compare/src/tagged/taggedTreeSerializer.ts`
- Public API: unchanged; no new export.
- Ref: #1664, #1493, #1027, #873

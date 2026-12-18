# Comparison and revision projections

Accepting comparison output must reproduce revised text, structure and
formatting. Rejecting it must reproduce original text and structure. Report
formatting that Reject cannot restore. Keep independent verification of emitted
packages and both projections, including when a comparison involves an
unrepresented change or pre-existing revisions.

Keep real-corpus comparisons and Word and LibreOffice reader evidence for
changes involving table grids, cell content controls, merged cells or earlier
reviewer revisions. The remaining reader evidence for those cases is recorded in
[the table topology proposal](https://github.com/UseJunior/safe-docx/tree/b28c8e6b/openspec/changes/add-table-topology-comparison).
Run the real-corpus check before shipping a comparison-engine change.

The v1 option and export contracts remain documented in the package README.
Treat published deep imports as compatibility surfaces when removing internal
modules.

The tagged-tree migration missed its original release soak. Keep the
[pinned rollback procedure and postmortem](https://github.com/UseJunior/safe-docx/tree/b28c8e6b7753836a844defae47a83ae2d4fd3335/openspec/changes/archive/2026-08-19-refactor-tagged-tree-spine)
with the historical evidence. The real-corpus gate tests the current engine's
comparison and replay behavior.

Reader evidence for the paragraph-mark merge formatting repair records
LibreOffice output and the outstanding Word check. See the
[reader evidence](https://github.com/UseJunior/safe-docx/blob/b28c8e6b7753836a844defae47a83ae2d4fd3335/openspec/changes/archive/2026-09-17-repair-paragraph-merge-formatting/evidence.md).

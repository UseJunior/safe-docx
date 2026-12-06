## ADDED Requirements

### Requirement: ODF two-file `compare_documents` reports inline granularity

The ODF two-file `compare_documents` handler SHALL report `granularity: 'inline'` and the
`compareOdf` stats, whose three counters are defined in "ODF intra-paragraph comparison": each
successfully modified paragraph pair counts once in `modifications`, each inline span inside
it counts once in `insertions` or `deletions`, and each whole inserted or deleted paragraph
counts once, even where consecutive deleted paragraphs share one tracked-change region. The
`message` SHALL state that per-paragraph rule; it SHALL NOT claim that a modified paragraph
counts as one deletion plus one insertion, or that counts run higher than the DOCX path. (The
shipped message calls these counts "changed-regions"; the per-paragraph rule it then states is
the contract.)

All other two-file surface behavior (dispatch, output-path safety, DOCX path untouched) SHALL be
unchanged.

#### Scenario: [OPDI-01] Two-file `.odt` compare reports inline granularity and meaningful modifications
- **WHEN** `compare_documents` runs on two `.odt`s where one paragraph has a one-word edit, and that paragraph forms a modify pair whose spans map cleanly onto the document
- **THEN** the response carries `granularity: 'inline'` and `stats.modifications` of at least 1

#### Scenario: [OPDI-02] Whole-paragraph-only diffs still report zero modifications
- **WHEN** `compare_documents` runs on two `.odt`s that differ only by added and removed paragraphs (no similar pair)
- **THEN** `stats.modifications` is 0 while `stats.insertions`/`stats.deletions` count the changed paragraphs

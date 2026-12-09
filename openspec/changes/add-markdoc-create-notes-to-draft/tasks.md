## 1. Grammar and resolution

- [x] 1.1 Read and check `{% ntd %}` anchors and `{% rationale %}` blocks,
      validating `for` and `visibility` against compile's rationale schema
      (`SDX-MDOC-NTD-06`, `-07`).
- [x] 1.2 Resolve the notes mode (CLI/API over frontmatter, default comments)
      and rewrite the tree for it (`-01` to `-05`).

## 2. Rendering

- [x] 2.1 Add the docx-core `commentRange` inline and render comments mode
      anchors through it (`-01`, `-10`).
- [x] 2.2 Render footnote mode through the existing footnote path with the
      profile's lead-in (`-02`).

## 3. Verification and pull

- [x] 3.1 Read comments back and add the certificate's notes check with its
      placement and leak negative controls (`-01` to `-03`, `-08`).
- [x] 3.2 Refuse notes sources in `pull` (`-09`).
- [x] 3.3 Leave text the source renders anyway out of the leak search, so a
      dropped note may quote it, and record what was left out (`-11`, #1747).
- [x] 3.4 Keep the whitespace at an anchor's edges in the body, outside the
      comment range, with the footnote reference placed before it (`-12`,
      #1756).
- [x] 3.5 Allow an anchor inside another anchor, at any depth and on the same
      boundaries, with overlapping comment ranges and each footnote at the
      end of its own anchor (`-13`, #1755).
- [x] 3.6 Allow an `{% xref /%}` inside an anchor, in every number style, as
      a live REF field that a comment range spans whole or a footnote
      reference follows, and read its number from the source projection in
      the notes check, which fails a comment marker inside a field and an
      anchor whose references the projection does not place (`-14`, #1776).

## 4. Documentation and validation

- [x] 4.1 Document the tags, the mode switch, the opt-in and the profile keys
      in the README, CLI help and changelog.
- [x] 4.2 Run focused package tests, `openspec validate --strict` and the
      repository pre-submit chain.

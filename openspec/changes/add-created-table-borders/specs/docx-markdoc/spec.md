## ADDED Requirements

### Requirement: Table borders in created documents

The creation grammar SHALL admit a `borders` attribute on `{% table %}`, one of
`all`, `outer` or `none`, defaulting to `all`. `all` SHALL draw every edge of
the table and the rules between its rows and columns as a single half-point
black line, exactly as a table without the attribute; `outer` SHALL draw the
top, left, bottom and right edges and no rule between cells; `none` SHALL draw
no line. Each value SHALL be written as a `w:tblBorders` holding all six
edges in schema order, an edge without a line written with `w:val="none"`
rather than left out, so that a table style's table borders cannot draw it,
and the table SHALL have no table style and no cell borders. No other table
property SHALL change with the value. Any other value SHALL fail with
`INVALID_TABLE_BORDERS` before any output, the message listing the values.

`pull` SHALL read a table's borders as what each edge draws: an edge whose
`w:val` is `none` or `nil` draws no line, `w:start` and `w:end` are
`w:left` and `w:right`, and an edge left out draws what the default table
style draws, read with every style it is `w:basedOn`, which is no line when
that hierarchy declares no border that draws one. A borderless table whose
edges Word dropped on save SHALL therefore pull as unchanged, and the pulled
source SHALL keep `borders="none"`, while a line drawn in Word, a dropped edge
the default table style hierarchy would draw, cell borders that hierarchy
draws, and an edge written under both its names with different lines SHALL be
reported with `PULL_TABLE_STRUCTURE`. `pull` SHALL write edits to the text
of a borderless table's cells as it does for any table.

#### Scenario: [SDX-MDOC-TABLEBORDERS-01] borders writes every table edge, with or without a line
- **GIVEN** a notice-address table with a header row built without `borders`, and with `borders="all"`, `borders="outer"` and `borders="none"`
- **WHEN** each is created
- **THEN** the table without the attribute and the `all` table SHALL have the same document part, with six single edges
- **AND** the `outer` table SHALL have single top, left, bottom and right edges and `none` inside edges, and the `none` table six `none` edges, no cell border and no table style
- **AND** the `none` table SHALL keep its repeating header row and read back the same text, and `create --help` SHALL list `borders` with its values

#### Scenario: [SDX-MDOC-TABLEBORDERS-02] a borders value outside its list fails closed
- **GIVEN** tables with `borders="nil"`, `borders="inner"`, `borders="None"` and `borders=false`, and one with `border="none"`
- **WHEN** each is created
- **THEN** the first four SHALL fail before any output with `INVALID_TABLE_BORDERS`, the message listing the values and reading `nil` as `none`
- **AND** `border` SHALL fail with `UNSUPPORTED_CREATION_ATTRIBUTE`

#### Scenario: [SDX-MDOC-TABLEBORDERS-03] pull keeps borders on a borderless table and writes cell edits back
- **GIVEN** two signature blocks side by side in a `borders="none"` table, pulled unchanged, saved as Word saves it (the borders dropped, a default Normal Table style with no border added), saved so with a default table style that draws a border, edited to draw a line, and given a table style of its own
- **AND** the borders dropped under a default table style based on a style that draws a table border, or a cell border, or in a cycle of styles whose borders draw no line; the `none` edges kept under a default table style that draws cell borders; and a line drawn as `w:start`, or added beside a `none` `w:left`
- **AND** the same table built with `borders="all"`, its `w:left` and `w:right` written as `w:start` and `w:end`
- **WHEN** each is pulled
- **THEN** the unchanged and the Word-saved documents, the cycle of borderless styles and the renamed `all` edges SHALL pull complete with no change
- **AND** the others SHALL be reported with `PULL_TABLE_STRUCTURE`
- **AND** a signer's name edited in one cell of the Word-saved document SHALL be written into that cell's source line only, the pull complete and the source keeping `borders="none"`

#### Scenario: [SDX-MDOC-TABLEBORDERS-04] a rendered page draws the lines borders asks for and no others
- **GIVEN** the signature table built with `--require-pdf` as `none`, `outer` and `all`
- **WHEN** each first page is rendered
- **THEN** the `none` page SHALL show no dark run taller than a line of text or wider than a column, while the `outer` and `all` pages show runs spanning the table
- **AND** the second party's block SHALL start in the second column, its long name wrapping inside it

## ADDED Requirements

### Requirement: Bare cross-reference numbers in generated documents

`generateDocx` SHALL accept `number: 'bare'` on a number cross-reference and
SHALL emit it as the REF field ` REF <name> \w \t \h `. Its cached result
SHALL be the full-context number with the literal words and spaces of each
level text dropped and its periods, parentheses and level values kept, as
§ 17.16.5.51 defines `\t` ("Section 2.02(b)(iii)" reads "2.02(b)(iii)",
"ARTICLE II" reads "II", "2(b)" stays "2(b)"). Generation SHALL refuse a bare
reference, at the target's bookmark path, when a literal run of a level text
it shows mixes words with delimiters or holds any other character, or when a
level it shows is numbered in a format other than digits, letters or Roman
numerals. A spec without bare cross-references SHALL compile to the same
bytes as before.

#### Scenario: [SDX-GEN-138] bare cross-references emit REF fields with the bare-number switch whose cached results drop the label words
- **GIVEN** a legal heading definition (`ARTICLE %1`, `Section %1.%2`, `(%3)`, `(%4)`) with bare references to an Article, two Sections, a clause and a sub-clause, beside a full reference
- **WHEN** the spec is generated
- **THEN** each bare field SHALL have the instruction ` REF <name> \w \t \h ` and the cached results `2.01`, `2.02`, `2.02(b)(iii)`, `2.02(b)` and `II`, the full one ` REF <name> \w \h ` and `Section 2.03`
- **AND** the package SHALL pass the structural check and regenerate byte for byte

#### Scenario: [SDX-GEN-139] a bare number keeps delimiters and number values and refuses text it cannot classify
- **GIVEN** a plain `%1.` / `(%2)` list, level texts `Article %1` and `Sec %1.%2` (legal), and level texts `%1-A`, `Sec. %2` and an ordinal format
- **WHEN** bare numbers are resolved and generated
- **THEN** the plain list SHALL read `2(b)`, and the others `III`, `3.4` and `3.4(b)`
- **AND** `%1-A`, `Sec. %2` and the ordinal format SHALL be refused, and generating a bare reference to a `%1-A` item SHALL fail with a `GenerationSpecError` at the target's bookmark
- **AND** an unknown number value SHALL fail listing `fullContext, paragraph, relative, bare`

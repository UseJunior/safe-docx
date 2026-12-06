## ADDED Requirements

### Requirement: Compare surfaces can omit revision dates

Both compare CLIs SHALL accept `--no-date`, and the MCP `compare_documents`
tool SHALL accept `revision_date` (`'now'` default, `'none'`, or an ISO 8601
date-time) and echo the applied value. `--no-date` and `revision_date: 'none'`
SHALL produce the library `date: null` output, whose generated move-range start
markers keep the neutral date `1970-01-01T00:00:00Z`.

#### Scenario: Every compare surface can omit revision dates

- **GIVEN** a pair with replaced and reordered text
- **WHEN** it is compared with `--no-date` on both CLIs and `revision_date: 'none'` on the MCP tool
- **THEN** every output SHALL equal the library `date: null` output
- **AND** no revision the comparison generated SHALL carry a `w:date`, except the neutral date on generated move-range start markers
- **AND** revisions retained from an input SHALL keep their own `w:date`

#### Scenario: An invalid revision_date fails cleanly

- **GIVEN** the MCP `compare_documents` tool
- **WHEN** `revision_date` is neither `'now'`, `'none'` nor an ISO 8601 date-time
- **THEN** it SHALL fail with `INVALID_PARAMS` and write no output

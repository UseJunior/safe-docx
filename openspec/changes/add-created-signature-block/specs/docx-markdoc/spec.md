## ADDED Requirements

### Requirement: Signature blocks in created documents

Creation SHALL admit a top-level `signature-block` with a string `party` label. It SHALL keep the lines together, preserve blank lines, and turn a By line ending in an underscore run into a tab-leader rule. It SHALL accept inline esign-anchor markers. The profile SHALL allow signatureTabIn, signatureNameIndentIn and signatureRuleEndIn, defaulting for the block to 3.5, 0.5 and 6.25 inches respectively. Pull SHALL preserve the tag on wording edits.

#### Scenario: [SDX-MDOC-SIGBLOCK-01] each party stays together with a blank line and a rule
- **WHEN** two parties have blank lines before By rules
- **THEN** each forms a kept paragraph with the party at the margin, a blank line, a rule to the right stop and identifying lines at the rule start, and the certificate passes

#### Scenario: [SDX-MDOC-SIGBLOCK-02] long names wrap at the configured column and anchors survive
- **WHEN** a 70-character name and an e-signature anchor appear with custom stops
- **THEN** the hanging indent returns wrapped lines to the configured column and the marker survives

#### Scenario: [SDX-MDOC-SIGBLOCK-03] pull preserves the authored tag and rule
- **WHEN** a block is pulled unchanged or after a name edit
- **THEN** an unchanged rebuild is byte-identical and an edited name retains the wrapper, rule and line endings

#### Scenario: [SDX-MDOC-SIGBLOCK-04] invalid signature attributes and dimensions are refused
- **WHEN** an unsupported attribute, missing label or unusable stop is supplied
- **THEN** creation reports an error before publishing

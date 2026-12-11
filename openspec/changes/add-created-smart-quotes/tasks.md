## 1. Implementation
- [x] 1.1 Profile `typography.smartQuotes`, validated, absent from the resolved profile when not set
- [x] 1.2 The curl rule on the parsed tree (`smart-quotes.ts`), applied in the lowering after the reference scans and before notes to draft
- [x] 1.3 The source oracle, the notes check and pull's source map read the curled tree; the leak check folds quotes
- [x] 1.4 The `smartQuotes` certificate check with a negative control
- [x] 1.5 `pull` writes quotes the rule makes as straight quotes and reports a straight quote typed in Word
- [x] 1.6 README, CHANGELOG, `create --help`, tests in their own file

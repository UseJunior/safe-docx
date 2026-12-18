// Compatibility re-export. The tracked-change emitter moved to
// src/revisions/emit.ts (#1911). The package's `exports` map publishes
// `./dist/*`, so `dist/primitives/track-changes-emitter.js` is a public import
// path and has to keep resolving until that wildcard is retired (#1912). Code
// inside this repository imports from src/revisions/ directly.
export * from '../revisions/emit.js';

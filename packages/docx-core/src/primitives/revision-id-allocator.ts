// Compatibility re-export. The revision ID allocator moved to
// src/revisions/id-allocator.ts (#1911). The package's `exports` map publishes
// `./dist/*`, so `dist/primitives/revision-id-allocator.js` is a public import
// path and has to keep resolving until that wildcard is retired (#1912). Code
// inside this repository imports from src/revisions/ directly.
export * from '../revisions/id-allocator.js';

// Tracked-change (revision) code for docx-core: modules that define, create,
// read or resolve tracked-change markup. The folder is filled one move at a
// time under #1911; each move keeps behaviour unchanged and leaves the names
// exported by the package's root and primitives entries unchanged. This
// barrel itself grows with each move.
export * from './vocabulary.js';
export * from './parts.js';
export * from './emit.js';
export * from './ids.js';
export * from './id-allocator.js';

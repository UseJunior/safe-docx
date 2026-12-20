// Module behind the `@usejunior/docx-core/revisions` entry point (#1911).
//
// The entry gives tracked-change (revision) code one public import path for
// the packages built on docx-core (docx-compare, docx-mcp, docx-markdoc).
// Names the entry shares with the package root are
// the same bindings, and the root keeps its existing revision names. New
// revision plumbing is exported from this entry only, one name at a time; each
// addition is listed in API_REPORT.md and in
// test-primitives/revisions_entry.test.ts. Some root revision names are left
// out on purpose (legacy part inventories, a filename-pattern RegExp, a partial
// attribute escaper): adding a name later is free, removing one is not.
//
// The list is explicit rather than `export * from './index.js'`: the barrel
// also re-exports module-internal helpers (buildSectPrChangeElement,
// recordPPrChange, foreignPPrChangeAuthor) that are not public API.
export {
  REVISION_ANNOTATION_ELEMENT_NAMES,
  REVISION_ID_ELEMENT_NAMES,
  REVISION_ID_ELEMENT_NAME_SET,
  REVISION_RANGE_ELEMENT_NAMES,
  REVISION_WRAPPER_ELEMENT_NAMES,
  REVISION_WRAPPER_ELEMENT_NAME_SET,
  TRACKED_CHANGE_ELEMENT_NAMES,
  TRACKED_CHANGE_ELEMENT_NAME_SET,
} from './vocabulary.js';
export type { TrackedChangeElementName } from './vocabulary.js';
export {
  enumerateSelectedHeaderFooterPartPaths,
  enumerateSelectedRevisionStoryPartPaths,
  getSidePartRevisionSeedDocs,
  revisionStoryPartPathsFor,
} from './parts.js';
export {
  buildPPrChangeElement,
  buildRPrChangeElement,
  buildSectPrBaseSnapshot,
  buildTcPrChangeElement,
  buildTrPrBaseSnapshot,
  buildTrPrChangeElement,
  convertSerializedDeletionContent,
  createCustomXmlRangeStart,
  createMoveRangeStart,
  createPropertyChangeRecord,
  createRevisionContainer,
  createRevisionContext,
  createRevisionRangeEnd,
  createTableGridChangeRecord,
  formatDate,
  prepareElementForDeletion,
  wrapElementWithDel,
  wrapElementWithIns,
  wrapSerializedContentWithDel,
  wrapSerializedContentWithIns,
} from './emit.js';
export type { RevisionContext, RevisionContextOptions } from './emit.js';
export {
  allocateRevisionId,
  canonicalRevisionId,
  createRevisionIdState,
  inferStartingRevisionIdState,
  reserveRevisionId,
  reserveRevisionIds,
} from './ids.js';
export type { RevisionIdState } from './ids.js';
export { RevisionIdAllocator } from './id-allocator.js';

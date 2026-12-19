// Module behind the `@usejunior/docx-core/revisions` entry point (#1911).
//
// The entry gives tracked-change (revision) code one public import path for
// docx-compare and docx-mcp. In this first version it exports exactly the
// revision names the root entry already exports, as the same bindings, so the
// root entry stays unchanged and nothing new becomes public. New revision
// plumbing is added here only, one name at a time, each addition visible in
// API_REPORT.md and in test-primitives/revisions_entry.test.ts.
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
  NUMBERED_HEADER_FOOTER_RE,
  REVISION_SIDE_PART_PATHS,
  REVISION_STORY_PART_PATHS,
  enumerateRevisionStoryPartPaths,
  enumerateSelectedHeaderFooterPartPaths,
  enumerateSelectedRevisionStoryPartPaths,
  getSidePartRevisionSeedDocs,
  isRevisionHeaderFooterPart,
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
  createRevisionContainer,
  createRevisionContext,
  escapeXmlAttr,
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
  createRevisionIdState,
  inferStartingRevisionIdState,
} from './ids.js';
export type { RevisionIdState } from './ids.js';
export { RevisionIdAllocator } from './id-allocator.js';

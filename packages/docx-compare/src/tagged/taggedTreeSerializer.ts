import { XMLSerializer } from '@xmldom/xmldom';
import type { WmlElement } from '@usejunior/docx-core';
import {
  childElements,
  parseXml,
  WML,
  WP_NS,
} from '@usejunior/docx-core';
import {
  allocateRevisionId,
  buildRPrChangeElement,
  buildSectPrBaseSnapshot,
  buildTrPrChangeElement,
  canonicalRevisionId,
  createCustomXmlRangeStart,
  createMoveRangeStart,
  createPropertyChangeRecord,
  createRevisionContainer,
  createRevisionContext,
  createRevisionIdState,
  createRevisionRangeEnd,
  createTableGridChangeRecord,
  REVISION_ID_ELEMENT_NAME_SET,
  REVISION_WRAPPER_ELEMENT_NAME_SET,
  reserveRevisionId,
  reserveRevisionIds,
  type RevisionContext,
  type RevisionIdState,
} from '@usejunior/docx-core/revisions';
import { alignKeyedSequences } from '../textAlignment.js';
import type { RevisionAttribution, RevisionGroupingPolicy } from '../compare-types.js';
import { DEFAULT_COMPARE_REVISION_GROUPING } from '../compare-types.js';
import { getChangedPropertyNames } from '../propertyNaming.js';
import { collectMoveContentIssues, placeParagraphMarkRevisionMarker } from './revisionMarkup.js';
import { groupReadableSemanticRevisions } from './readableSemanticGrouping.js';
import { isBlockContainer } from './blockContainer.js';
import { holdsUnbalancedField } from './crossParagraphFields.js';
import {
  contentPieces,
  contentString,
  contentTokens,
  holdsOnlySelfContained,
  joinShownText,
  objectValue,
  runContent,
  runFormatting,
  runProperties,
  runsReading,
  showsAllItsText,
  type ContentPiece,
  type ContentToken,
} from './runContent.js';
import {
  cloneWithoutSetAsideMarkers,
  isWordSaveMarker,
  placeSetAsideMarkers,
  setAsideMarkers,
  setAsideParagraph,
  type SetAsideMarker,
} from './wordSaveMarkers.js';
import { declareNamedPrefixes, rememberNamedPrefixes } from './compatibilityAttributes.js';
import { unusedPrivateAttributeNames } from './privateAttributeNames.js';
import { paragraphMarkSignature, paragraphPropertySignature } from './paragraphPropertyParity.js';
import { followingBlockKind, isRangeMarkBlock } from './trackChangesAcceptorAst.js';
import { placeSinglePropertyRevision, splitLayeredRunFormatting } from './layeredFormattingRevision.js';
import {
  addRowExceptionRevisionCompanions,
  addGridRevisionCompanions,
  isTableLevelPropertyElement,
  resolveTableLevelProperty,
  tableLevelPropertyOf,
  type TableLevelProperty,
  type TableLevelRecordFactory,
} from './tableLevelProperties.js';
import {
  RANGE_BOUNDARY_LOCALS,
  paragraphJoinParts,
  PROPERTY_SCOPE_ELEMENT,
  representative,
  revisionProvenance,
  type RevisionProvenance,
  type ParagraphJoin,
  type Side,
  type TaggedMoveRelation,
  type TaggedNode,
} from './taggedTree.js';
import { ComparisonError } from '../errors.js';
import { appendAll } from '@usejunior/docx-core';

/**
 * A requested attribution range the comparison cannot express as one
 * distinct interval of tracked revisions: its edit emitted no revision, or
 * its revisions overlap another range's. A refusal of the requested ranges,
 * not an engine fault (docx-markdoc reports it as an ambiguous rationale).
 */
function revisionAttributionUnavailable(message: string, operationId: string): ComparisonError {
  return new ComparisonError(message, {
    code: 'REVISION_ATTRIBUTION_UNAVAILABLE',
    family: 'UnsupportedContent',
    detail: { operationId },
  });
}

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/**
 * A whole block-level container was inserted or deleted in a story whose
 * emptied container could not be reported.
 *
 * In the main document the container is published with its paragraph marks,
 * runs and table rows tracked, and listed in `unrepresentedChanges` (#1386).
 * Text-box, header/footer and note stories do not publish unrepresented
 * changes, so there the comparison still refuses it.
 */
export class UnsupportedBlockContainerRevisionError extends ComparisonError {
  constructor(
    readonly change: 'insert' | 'delete',
    readonly container: 'sdt' | 'customXml',
    readonly partPath: string = 'word/document.xml',
  ) {
    super(`Unsupported ${change} of a block-level ${container} container`, {
      code: 'UNSUPPORTED_BLOCK_CONTAINER_REVISION',
      family: 'UnsupportedContent',
    });
    this.name = 'UnsupportedBlockContainerRevisionError';
  }
}

const OPERATION_PROVENANCE_ATTRIBUTE = 'data-safe-docx-operation';
export const COMPARISON_REVISION_ATTRIBUTE = 'data-safe-docx-comparison-revision';
/**
 * Private marker on a run that word refinement kept as common text but
 * whose direct formatting changed (#937): its `w:rPrChange` is a format
 * change the tagged tree does not see, so the statistics count it from the
 * published story. Stripped with the revision markers. This constant is only
 * the base name: each serialization writes the mark under a name derived from
 * it that no input element of the story carries (#1953).
 */
export const COMPARISON_FORMAT_FRAGMENT_ATTRIBUTE = 'data-safe-docx-comparison-format-fragment';
const DIRECT_PROPERTY_BY_CONTAINER: Readonly<Record<string, string>> = {
  p: 'w:pPr',
  r: 'w:rPr',
  tr: 'w:trPr',
  tc: 'w:tcPr',
};
/** Tracked-change markers `CT_ParaRPr` admits on a paragraph mark, at most one of. */
const PARAGRAPH_MARK_REVISION_LOCALS = REVISION_WRAPPER_ELEMENT_NAME_SET;

/**
 * Who made the comparison's revisions and when: `date` is a `Date`, an
 * already formatted `w:date` string written as given, or `null` for a
 * dateless comparison, which leaves `w:date` out (docx-core's
 * `createRevisionContext` reads it).
 */
export interface ComparisonAttribution {
  author: string;
  date: Date | string | null;
}

export interface ComparisonRevision {
  /** The `w:id` every record built for this revision carries. */
  id: number;
  /**
   * docx-core's revision context: author, date (absent when dateless) and the
   * story's identifier state `id` came from. Records are built from it with
   * `{ id }`, so a builder allocates nothing.
   */
  context: RevisionContext;
  /**
   * The attribute name this serialization marks its own revision records
   * with (see {@link COMPARISON_REVISION_ATTRIBUTE}). `serializeTaggedTree`
   * sets it on every revision it hands out; a record built from a revision
   * without it is not one this comparison can mark.
   */
  markAttribute?: string;
  /**
   * The attribute name this serialization marks the retained fragments of a
   * refined format change with (see {@link COMPARISON_FORMAT_FRAGMENT_ATTRIBUTE}),
   * chosen like `markAttribute` so no input element carries it (#1953).
   */
  formatFragmentAttribute?: string;
  /**
   * The attribute name this serialization marks a wrapper generated for an
   * attributed operation with (see {@link OPERATION_PROVENANCE_ATTRIBUTE}),
   * chosen like `markAttribute` so no input element carries it (#1953).
   */
  operationAttribute?: string;
}

export interface PreservePlanEntry {
  node: TaggedNode;
  originalStack: readonly RevisionProvenance[];
  revisedStack: readonly RevisionProvenance[];
  /** Comparison markup is nested inside preserved wrappers, never around them. */
  comparisonNesting: 'inside-preserved';
}

/**
 * Pre-serializer proof object for PRESERVE behavior.
 *
 * The ordered stacks are captured before cloning severs parent links. Every
 * comparison identifier comes from the context's identifier state, docx-core's,
 * which reserves every `w:id` in both roots, so the serializer cannot reuse an
 * identifier owned by a prior author.
 */
export interface PreservePlan {
  /**
   * The revision context (author, date and the story's identifier state,
   * shared with tagged-tree construction) and mark attributes of every
   * revision the serialization writes.
   */
  comparison: Omit<ComparisonRevision, 'id'>;
  entries: ReadonlyMap<TaggedNode, PreservePlanEntry>;
}

/**
 * `revisionIds` is the state construction allocated the move-range ids from;
 * without it the plan starts a new state that reserves every `w:id` in both
 * roots.
 */
export function createPreservePlan(
  originalRoot: WmlElement,
  revisedRoot: WmlElement,
  tree: TaggedNode,
  attribution: ComparisonAttribution,
  revisionIds?: RevisionIdState,
): PreservePlan {
  const entries = new Map<TaggedNode, PreservePlanEntry>();
  const represented = new Set<Element>();
  const indexRepresentatives = (node: TaggedNode): void => {
    const original = representative(node, 'original');
    const revised = representative(node, 'revised');
    if (original) represented.add(original);
    if (revised) represented.add(revised);
    node.children.forEach(indexRepresentatives);
    paragraphJoinParts(node).forEach(indexRepresentatives);
  };
  indexRepresentatives(tree);
  const externalStack = (element: WmlElement): RevisionProvenance[] => {
    const stack = revisionProvenance(element);
    let representedWrapperCount = 0;
    let current: Element | null = element;
    while (current) {
      if (represented.has(current) && ['w:ins', 'w:del', 'w:moveFrom', 'w:moveTo'].includes(current.tagName)) {
        representedWrapperCount++;
      }
      current = current.parentElement;
    }
    return representedWrapperCount === 0 ? stack : stack.slice(representedWrapperCount);
  };
  const visit = (node: TaggedNode): void => {
    const original = representative(node, 'original');
    const revised = representative(node, 'revised');
    entries.set(node, {
      node,
      originalStack: original ? externalStack(original) : [],
      revisedStack: revised ? externalStack(revised) : [],
      comparisonNesting: 'inside-preserved',
    });
    node.children.forEach(visit);
    paragraphJoinParts(node).forEach(visit);
  };
  visit(tree);
  if (!revisionIds) {
    revisionIds = createRevisionIdState();
    reserveRevisionIds(revisionIds, originalRoot, revisedRoot);
  }
  return {
    comparison: { context: createRevisionContext({ author: attribution.author, date: attribution.date, idState: revisionIds }) },
    entries,
  };
}

/** Copy an input element, leaving out the save markers set aside with a paragraph around it. */
function cloneElement(element: WmlElement): WmlElement {
  const copy = cloneWithoutSetAsideMarkers(element);
  rememberNamedPrefixes(element, copy);
  return copy;
}

function replaceElementChildren(target: WmlElement, children: readonly WmlElement[]): void {
  for (const child of childElements(target)) target.removeChild(child);
  for (const child of children) target.appendChild(child);
}

/**
 * A table row's content model opens with `w:tblPrEx`, then `w:trPr`, then its
 * cells, so the row properties go after the property exceptions rather than
 * first. Other containers take their properties first.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.4.78
 */
function propertyInsertionPoint(container: WmlElement): Node | null {
  if (container.localName !== 'tr') return container.firstChild;
  const exceptions = childElements(container).find((child) => child.namespaceURI === W_NS && child.localName === 'tblPrEx');
  return exceptions ? exceptions.nextSibling : container.firstChild;
}

const TABLE_LEADING_RANGE_MARKUP = new Set([
  'bookmarkStart', 'bookmarkEnd', 'commentRangeStart', 'commentRangeEnd',
  'moveFromRangeStart', 'moveFromRangeEnd', 'moveToRangeStart', 'moveToRangeEnd',
  'customXmlInsRangeStart', 'customXmlInsRangeEnd', 'customXmlDelRangeStart', 'customXmlDelRangeEnd',
  'customXmlMoveFromRangeStart', 'customXmlMoveFromRangeEnd', 'customXmlMoveToRangeStart', 'customXmlMoveToRangeEnd',
]);

/**
 * `emitted` children of a table in `CT_Tbl` order: only bare range markup may
 * precede `w:tblPr`, and `w:tblGrid` follows it directly (§ 17.4.37). A
 * side-only boundary emitted ahead of the table properties (inside a
 * `w:ins`/`w:del`, which only row content admits) moves after `w:tblGrid`,
 * where it still opens or closes at the table's start (#1399).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.4.37
 */
function tableChildrenInSchemaOrder(container: WmlElement, emitted: WmlElement[]): WmlElement[] {
  if (container.namespaceURI !== W_NS || container.localName !== 'tbl') return emitted;
  const isProperty = (child: WmlElement, name: string) => child.namespaceURI === W_NS && child.localName === name;
  const properties = emitted.find((child) => isProperty(child, 'tblPr'));
  const grid = emitted.find((child) => isProperty(child, 'tblGrid'));
  const rest = emitted.filter((child) => child !== properties && child !== grid);
  let leading = 0;
  while (leading < rest.length && rest[leading]!.namespaceURI === W_NS &&
    TABLE_LEADING_RANGE_MARKUP.has(rest[leading]!.localName)) leading++;
  return [
    ...rest.slice(0, leading),
    ...(properties ? [properties] : []),
    ...(grid ? [grid] : []),
    ...rest.slice(leading),
  ];
}

/** `emitted` children of a table row with `w:tblPrEx` moved ahead of `w:trPr` (§ 17.4.78). */
function rowChildrenInSchemaOrder(container: WmlElement, emitted: WmlElement[]): WmlElement[] {
  if (container.localName !== 'tr') return emitted;
  const properties = emitted.findIndex((child) => child.namespaceURI === W_NS && child.localName === 'trPr');
  const exceptions = emitted.findIndex((child) => child.namespaceURI === W_NS && child.localName === 'tblPrEx');
  if (properties < 0 || exceptions < properties) return emitted;
  const ordered = [...emitted];
  const [moved] = ordered.splice(exceptions, 1);
  ordered.splice(properties, 0, moved!);
  return ordered;
}

function replaceDescendantVocabulary(
  root: WmlElement,
  sourceLocalName: string,
  replacementQualifiedName: string,
): WmlElement {
  const texts = Array.from(root.getElementsByTagNameNS(W_NS, sourceLocalName));
  if (root.namespaceURI === W_NS && root.localName === sourceLocalName) texts.unshift(root);
  let convertedRoot = root;
  for (const text of texts) {
    // A deleted shape owns its run, but each text box is a separate story.
    // Only deletions inside that story may rewrite its text (#1749).
    let ancestor = text.parentNode;
    while (ancestor && ancestor !== root && ancestor.nodeType === 1) {
      const element = ancestor as Element;
      if (element.namespaceURI === W_NS && element.localName === 'txbxContent') break;
      ancestor = ancestor.parentNode;
    }
    if (text !== root && ancestor !== root) continue;
    const replacement = text.ownerDocument!.createElementNS(W_NS, replacementQualifiedName);
    for (let i = 0; i < text.attributes.length; i++) {
      const attr = text.attributes.item(i);
      if (attr) replacement.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
    }
    // White space at an end that the text did not show stays unshown, so
    // Reject All gives back what the original showed (#1979).
    if (/\s/u.test(text.textContent ?? '') && showsAllItsText(text)) {
      replacement.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
    }
    while (text.firstChild) replacement.appendChild(text.firstChild);
    if (text === root && !text.parentNode) convertedRoot = replacement as WmlElement;
    else text.parentNode?.replaceChild(replacement, text);
  }
  return convertedRoot;
}

/**
 * Translate ordinary run text and field instructions to deletion vocabulary.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.13
 * @see https://github.com/UseJunior/safe-docx/issues/945
 */
function convertDeletedText(root: WmlElement): WmlElement {
  const withDeletedText = replaceDescendantVocabulary(root, 't', 'w:delText');
  return replaceDescendantVocabulary(withDeletedText, 'instrText', 'w:delInstrText');
}

/** The operation attribute name `serializeTaggedTreeWithMarkers` chose for this plan's serialization. */
function operationAttribute(plan: PreservePlan): string {
  if (!plan.comparison.operationAttribute) throw new Error('comparison revision has no operation attribute for this serialization');
  return plan.comparison.operationAttribute;
}

function operationProvenance(node: TaggedNode): readonly string[] {
  return node.operationProvenance ?? [];
}

function markOperationProvenance(
  element: WmlElement,
  revision: ComparisonRevision,
  operationIds: readonly string[] = [],
): void {
  if (operationIds.length > 1) {
    throw new Error('one generated revision cannot be attributed to overlapping operations');
  }
  if (!operationIds[0]) return;
  if (!revision.operationAttribute) throw new Error('comparison revision has no operation attribute for this serialization');
  element.setAttribute(revision.operationAttribute, operationIds[0]);
}

function markComparisonRevision(element: WmlElement, revision: ComparisonRevision): void {
  if (!revision.markAttribute) throw new Error('comparison revision has no mark attribute for this serialization');
  element.setAttribute(revision.markAttribute, '1');
}

function createRevisionWrapper(
  owner: WmlElement,
  kind: 'ins' | 'del' | 'moveFrom' | 'moveTo',
  revision: ComparisonRevision,
  operationIds: readonly string[],
): WmlElement {
  const wrapper = createRevisionContainer(owner.ownerDocument!, kind, revision.context, { id: revision.id }) as WmlElement;
  markComparisonRevision(wrapper, revision);
  markOperationProvenance(wrapper, revision, operationIds);
  return wrapper;
}

function isHyperlink(node: Node): boolean {
  return node.nodeType === 1 &&
    (node as WmlElement).namespaceURI === W_NS &&
    (node as WmlElement).localName === 'hyperlink';
}

/**
 * Track the content of a side-only `w:hyperlink` in place. A tracked run
 * wrapper cannot contain `w:hyperlink` (CT_RunTrackChange admits run content
 * only), but a hyperlink's EG_PContent admits the wrapper, so the
 * relationship-bearing container stays in the paragraph and each stretch of
 * its run content is wrapped, as Word writes an inserted or deleted link. A
 * hyperlink nested in it is kept the same way, recursively; each further
 * wrapper takes its own revision id.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 * @see https://github.com/UseJunior/safe-docx/issues/1381
 */
function trackHyperlinkContent(
  hyperlink: WmlElement,
  kind: 'ins' | 'del' | 'moveFrom' | 'moveTo',
  nextRevision: () => ComparisonRevision,
  operationIds: readonly string[],
): void {
  const children = Array.from(hyperlink.childNodes);
  for (const child of children) hyperlink.removeChild(child);
  let wrapper: WmlElement | undefined;
  for (const child of children) {
    if (isHyperlink(child)) {
      wrapper = undefined;
      trackHyperlinkContent(child as WmlElement, kind, nextRevision, operationIds);
      hyperlink.appendChild(child);
      continue;
    }
    if (child.nodeType !== 1) {
      (wrapper ?? hyperlink).appendChild(child);
      continue;
    }
    if (!wrapper) {
      wrapper = createRevisionWrapper(hyperlink, kind, nextRevision(), operationIds);
      hyperlink.appendChild(wrapper);
    }
    wrapper.appendChild(child);
  }
}

function wrapRevision(
  node: WmlElement,
  kind: 'ins' | 'del' | 'moveFrom' | 'moveTo',
  revision: ComparisonRevision,
  operationIds: readonly string[] = [],
  allocateRevision?: () => ComparisonRevision,
): WmlElement {
  if (kind === 'del') node = convertDeletedText(node);
  if (isHyperlink(node)) {
    // The first wrapper keeps the caller's revision; a nested hyperlink
    // splits the content into further wrappers, which need fresh ids.
    let first = true;
    trackHyperlinkContent(node, kind, () => {
      if (first) {
        first = false;
        return revision;
      }
      if (!allocateRevision) {
        throw new Error('a nested side-only hyperlink needs a revision allocator');
      }
      return allocateRevision();
    }, operationIds);
    return node;
  }
  const wrapper = createRevisionWrapper(node, kind, revision, operationIds);
  // Move sources retain ordinary text. Controlled Word 16.112.2 probes reject
  // delText in both run-level and whole-paragraph sources (issue-941 evidence).
  wrapper.appendChild(node);
  return wrapper;
}

/**
 * Deleted field characters that must stay deleted. Field characters are
 * matched into fields by nesting, separately in the story's Reject All
 * sequence (everything outside `w:ins` and `w:moveTo`) and its Accept All
 * sequence (everything outside `w:del` and `w:moveFrom`). A deleted character
 * stays deleted when Accept All removes its whole field, wherever the
 * deletions holding that field sit, or when the field it belongs to in Accept
 * All already holds an inserted character of the same type that replaces it.
 * A field can cross paragraphs and block containers, so a field whose halves
 * a comparison tracks in separate paragraphs (a field crossing the boundary
 * of a block content control or `w:customXml` element) is decided over the
 * whole story, not per deletion. When either sequence does not nest, no
 * character is kept, which leaves the per-deletion behaviour unchanged.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.29
 * @see https://github.com/UseJunior/safe-docx/issues/1462
 */
function fieldCharactersKeptDeleted(root: WmlElement): Set<Element> {
  const within = (element: Element, names: readonly string[]): boolean => {
    for (let node = element.parentNode; node && node !== root.parentNode; node = node.parentNode) {
      if (node.nodeType === 1 && (node as Element).namespaceURI === W_NS
        && names.includes((node as Element).localName)) return true;
    }
    return false;
  };
  const typeOf = (field: Element): string =>
    field.getAttributeNS(W_NS, 'fldCharType') ?? field.getAttribute('w:fldCharType') ?? '';
  const characters = Array.from(root.getElementsByTagNameNS(W_NS, WML.FLD_CHAR.localName));
  const deleted = new Set(characters.filter((field) => within(field, ['del', 'moveFrom'])));
  const inserted = new Set(characters.filter((field) => within(field, ['ins', 'moveTo'])));
  // The field each character of one projection belongs to, or undefined when
  // that projection's characters do not nest.
  const fields = (sequence: readonly Element[]): Map<Element, Element[]> | undefined => {
    const owner = new Map<Element, Element[]>();
    const stack: Array<{ members: Element[]; separated: boolean }> = [];
    for (const field of sequence) {
      const type = typeOf(field);
      if (type === 'begin') {
        const members = [field];
        owner.set(field, members);
        stack.push({ members, separated: false });
        continue;
      }
      const open = stack[stack.length - 1];
      if (!open || (type === 'separate' && open.separated) || (type !== 'separate' && type !== 'end')) return undefined;
      open.members.push(field);
      owner.set(field, open.members);
      if (type === 'separate') open.separated = true;
      else stack.pop();
    }
    return stack.length === 0 ? owner : undefined;
  };
  const rejected = fields(characters.filter((field) => !inserted.has(field)));
  const accepted = fields(characters.filter((field) => !deleted.has(field)));
  const kept = new Set<Element>();
  if (!rejected || !accepted) return kept;
  for (const field of deleted) {
    // A character that is both inserted and deleted (an earlier insertion
    // this comparison deletes, or an earlier deletion inside content this
    // comparison inserts) is in neither projection. Lifting it out of its
    // deletion would leave it inside the insertion, live after Accept All,
    // so it stays deleted.
    const members = rejected.get(field);
    if (!members) {
      kept.add(field);
      continue;
    }
    const live = members.find((member) => !deleted.has(member));
    if (!live) {
      kept.add(field);
      continue;
    }
    const replacement = (accepted.get(live) ?? [])
      .some((member) => inserted.has(member) && typeOf(member) === typeOf(field));
    if (replacement) kept.add(field);
  }
  return kept;
}

/**
 * Keep partial field-character controls live and split deletion content around
 * them. Complete field sequences (including multiple or nested fields) belong
 * inside the deletion: hoisting their controls leaves live field objects after
 * Accept and can transfer deleted paragraph formatting onto surviving content.
 * A character also stays deleted when Accept All removes its whole field,
 * even when separate deletions hold that field, or when an inserted character
 * replaces it (`fieldCharactersKeptDeleted`): hoisting one half of a field
 * deleted across a paragraph or block-container boundary would leave an extra
 * empty field, or a second end, after Accept All (#1462).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.13
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @ooxmlSpec ooxml.ecma376.5ed.part1.fields.deleted-field-code
 */
function hoistFieldCharactersFromDeletions(root: WmlElement): void {
  const keptDeleted = fieldCharactersKeptDeleted(root);
  const deletions = Array.from(root.getElementsByTagNameNS(W_NS, 'del')) as WmlElement[];
  for (const deletion of deletions) {
    const parent = deletion.parentNode;
    if (!parent) continue;
    const partial = (element: Element): Element[] =>
      Array.from(element.getElementsByTagNameNS(W_NS, WML.FLD_CHAR.localName))
        .filter((field) => !keptDeleted.has(field));
    const deletedFields = Array.from(deletion.getElementsByTagNameNS(W_NS, WML.FLD_CHAR.localName));
    const deletedFieldTypes = deletedFields.map((field) =>
      field.getAttributeNS(W_NS, 'fldCharType') ?? field.getAttribute('w:fldCharType') ?? '');
    const separators: boolean[] = [];
    const complete = deletedFieldTypes.length > 0 && deletedFieldTypes.every(type => {
      if (type === 'begin') { separators.push(false); return true; }
      if (!separators.length) return false;
      if (type === 'end') { separators.pop(); return true; }
      if (type === 'separate' && !separators[separators.length - 1]) {
        separators[separators.length - 1] = true;
        return true;
      }
      return false;
    }) && separators.length === 0;
    if (complete || partial(deletion).length === 0) continue;
    let nextElement = deletion.nextSibling;
    while (nextElement && nextElement.nodeType !== 1) nextElement = nextElement.nextSibling;
    if (deletedFields.length === 1 && nextElement && (nextElement as WmlElement).localName === 'ins') {
      const insertedFields = Array.from(
        (nextElement as WmlElement).getElementsByTagNameNS(W_NS, WML.FLD_CHAR.localName),
      );
      const fieldType = (field: Element): string | null =>
        field.getAttributeNS(W_NS, 'fldCharType') ?? field.getAttribute('w:fldCharType');
      if (insertedFields.length === 1 && fieldType(deletedFields[0]!) === fieldType(insertedFields[0]!)) {
        continue;
      }
    }
    const children = childElements(deletion);
    if (!children.some((child) => partial(child).length > 0)) continue;
    const replacement: WmlElement[] = [];
    let wrapper: WmlElement | undefined;
    const flush = (): void => {
      if (wrapper?.firstChild) replacement.push(wrapper);
      wrapper = undefined;
    };
    for (const child of children) {
      if (partial(child).length > 0) {
        flush();
        replacement.push(child);
      } else {
        if (!wrapper) {
          wrapper = deletion.cloneNode(false) as WmlElement;
        }
        wrapper.appendChild(child);
      }
    }
    flush();
    for (const item of replacement) parent.insertBefore(item, deletion);
    parent.removeChild(deletion);
  }
}

const RUN_REVISION_WRAPPERS = REVISION_WRAPPER_ELEMENT_NAME_SET;

/**
 * Re-express each simple field that sits directly in a run revision as the
 * equivalent complex field. `w:ins`, `w:del`, `w:moveFrom` and `w:moveTo`
 * admit only run content, and `w:fldSimple` is paragraph content, so a whole
 * inserted or deleted simple field (including a changed instruction, which the
 * comparison records as a deletion plus an insertion) cannot be wrapped as is.
 * The complex form carries the same instruction, lock and dirty flags, field
 * data and cached result, as begin / instruction / separate / result / end
 * runs, which is the shape the atomic complex-field revision path emits.
 * Deleted instructions use `w:delInstrText`. Simple fields outside a revision
 * are left untouched.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.13
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @see https://github.com/UseJunior/safe-docx/issues/1422
 */
function expandRevisionWrappedSimpleFields(root: WmlElement): void {
  const wrapped = (): WmlElement[] => (Array.from(root.getElementsByTagNameNS(W_NS, 'fldSimple')) as WmlElement[])
    .filter((field) => field.parentNode !== null && isRunRevisionWrapper(field.parentNode));
  // Expanding an outer field lifts any nested simple field into the wrapper.
  for (let pending = wrapped(); pending.length > 0; pending = wrapped()) {
    for (const field of pending) {
      const wrapper = field.parentNode as WmlElement;
      const document = field.ownerDocument!;
      const deleted = wrapper.localName === 'del';
      const content = childElements(field);
      const fieldData = content.find((child) => child.namespaceURI === W_NS && child.localName === 'fldData');
      const result = content.filter((child) => child !== fieldData);
      const firstResultRun = result.flatMap((child) =>
        child.localName === 'r' ? [child] : Array.from(child.getElementsByTagNameNS(W_NS, 'r')) as WmlElement[])[0];
      const resultProperties = firstResultRun
        ? childElements(firstResultRun).find((child) => child.localName === 'rPr')
        : undefined;
      const controlRun = (control: WmlElement): WmlElement => {
        const run = document.createElementNS(W_NS, 'w:r') as WmlElement;
        if (resultProperties) {
          // Field-character runs share the result's look; a formatting
          // revision belongs to the result run alone.
          const properties = cloneElement(resultProperties);
          for (const change of childElements(properties).filter((child) => child.localName === 'rPrChange')) {
            properties.removeChild(change);
          }
          run.appendChild(properties);
        }
        run.appendChild(control);
        return run;
      };
      const fieldCharacter = (type: 'begin' | 'separate' | 'end'): WmlElement => {
        const control = document.createElementNS(W_NS, 'w:fldChar') as WmlElement;
        control.setAttributeNS(W_NS, 'w:fldCharType', type);
        if (type === 'begin') {
          for (const flag of ['fldLock', 'dirty']) {
            const value = field.getAttributeNS(W_NS, flag);
            if (value !== null && value !== '') control.setAttributeNS(W_NS, `w:${flag}`, value);
          }
          if (fieldData) control.appendChild(fieldData);
        }
        return controlRun(control);
      };
      const instruction = document.createElementNS(W_NS, deleted ? 'w:delInstrText' : 'w:instrText') as WmlElement;
      instruction.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
      instruction.appendChild(document.createTextNode(field.getAttributeNS(W_NS, 'instr') ?? ''));
      const replacement = [
        fieldCharacter('begin'),
        controlRun(instruction),
        fieldCharacter('separate'),
        ...result,
        fieldCharacter('end'),
      ];
      for (const item of replacement) wrapper.insertBefore(item, field);
      wrapper.removeChild(field);
    }
  }
}

function isRunRevisionWrapper(node: Node): node is WmlElement {
  return node.nodeType === 1 &&
    (node as WmlElement).namespaceURI === W_NS &&
    RUN_REVISION_WRAPPERS.has((node as WmlElement).localName);
}

/**
 * Split a run whose aligned content (typically a `w:fldChar` sharing the run
 * with edited text) was emitted beside side-only run content. CT_R admits no
 * revision particle, so each `w:ins`/`w:del` emitted inside a `w:r` is lifted
 * out to the paragraph level around a run fragment that repeats the run's
 * properties; the run's live content stays in unwrapped fragments in order.
 * A cloned `w:rPrChange` gets a fresh revision ID so IDs stay unique (#1283).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @see https://github.com/UseJunior/safe-docx/issues/1283
 */
function splitRunsAroundRevisionWrappers(
  root: WmlElement,
  allocateRevision: () => ComparisonRevision,
): void {
  const runs = Array.from(root.getElementsByTagNameNS(W_NS, 'r')) as WmlElement[];
  for (const run of runs) {
    const parent = run.parentNode;
    if (!parent || !Array.from(run.childNodes).some(isRunRevisionWrapper)) continue;
    const properties = childElements(run).find((child) => child.localName === 'rPr');
    let fragmentCount = 0;
    const newFragment = (): WmlElement => {
      const fragment = run.cloneNode(false) as WmlElement;
      if (properties) {
        const clone = properties.cloneNode(true) as WmlElement;
        if (fragmentCount > 0) {
          for (const change of Array.from(clone.getElementsByTagNameNS(W_NS, 'rPrChange'))) {
            (change as WmlElement).setAttributeNS(W_NS, 'w:id', String(allocateRevision().id));
          }
        }
        fragment.appendChild(clone);
      }
      fragmentCount++;
      return fragment;
    };
    // Re-home a wrapper's run content into run fragments, recursing through
    // nested (preserved-provenance) wrappers.
    const rehome = (wrapper: WmlElement): void => {
      let fragment: WmlElement | undefined;
      for (const child of Array.from(wrapper.childNodes)) {
        if (isRunRevisionWrapper(child)) {
          fragment = undefined;
          rehome(child);
          continue;
        }
        if (child.nodeType !== 1) continue;
        if (!fragment) {
          fragment = newFragment();
          wrapper.insertBefore(fragment, child);
        }
        fragment.appendChild(child);
      }
    };
    const replacement: WmlElement[] = [];
    let live: WmlElement | undefined;
    for (const child of Array.from(run.childNodes)) {
      if (child === properties || child.nodeType !== 1) continue;
      if (isRunRevisionWrapper(child)) {
        live = undefined;
        rehome(child);
        replacement.push(child);
        continue;
      }
      if (!live) {
        live = newFragment();
        replacement.push(live);
      }
      live.appendChild(child);
    }
    for (const item of replacement) parent.insertBefore(item, run);
    parent.removeChild(run);
  }
}

/**
 * Keep literal replacement content outside a deleted complex-field
 * instruction. A live field skeleton may remain for consumer compatibility,
 * but Accept All must never see literal text between begin and separate when
 * the instruction itself exists only in Reject All.
 */
function hoistLiteralInsertionsFromDeletedFieldInstructions(root: WmlElement): void {
  const visit = (container: WmlElement): void => {
    for (const child of childElements(container)) visit(child);

    for (;;) {
      const siblings = childElements(container);
      const stack: Array<{ begin: WmlElement; instructionNodes: WmlElement[] }> = [];
      let changed = false;
      for (const sibling of siblings) {
        const fieldCharacters = Array.from(sibling.getElementsByTagNameNS(W_NS, WML.FLD_CHAR.localName));
        const types = fieldCharacters.map((field) => field.getAttributeNS(W_NS, 'fldCharType'));
        if (types.includes('begin')) {
          stack.push({ begin: sibling, instructionNodes: [] });
          continue;
        }
        const active = stack[stack.length - 1];
        if (!active) continue;
        if (types.includes('separate')) {
          const deletedInstruction = active.instructionNodes.some((node) =>
            (node.localName === 'del' || node.getElementsByTagNameNS(W_NS, 'del').length > 0) &&
            (node.getElementsByTagNameNS(W_NS, WML.INSTR_TEXT.localName).length > 0 ||
              node.getElementsByTagNameNS(W_NS, WML.DEL_INSTR_TEXT.localName).length > 0),
          );
          if (deletedInstruction) {
            const literalInsertions = active.instructionNodes.filter((node) => {
              if (node.localName !== 'ins') return false;
              const runs = childElements(node);
              return runs.length > 0 && runs.every((run) =>
                run.localName === 'r' && childElements(run).every((content) =>
                  ['rPr', 't'].includes(content.localName),
                ),
              );
            });
            if (literalInsertions.length > 0) {
              for (const insertion of literalInsertions) {
                container.insertBefore(insertion, active.begin);
              }
              changed = true;
              break;
            }
          }
          continue;
        }
        if (types.includes('end')) {
          stack.pop();
          continue;
        }
        active.instructionNodes.push(sibling);
      }
      if (!changed) break;
    }
  };
  visit(root);
}

/**
 * Mark both a whole paragraph's paragraph break and its run content.
 *
 * A complete paragraph cannot be a child of the run-level revision wrappers.
 * WordprocessingML instead records the paragraph-mark revision in
 * `w:p/w:pPr/w:rPr` and wraps only the paragraph's run content.
 * LibreOffice retains an empty terminal container when accepting a terminal
 * move source or rejecting a terminal move destination. Middle moves resolve
 * exactly; relocating the mark like a deletion would cross the named range.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
 * @see https://github.com/UseJunior/safe-docx/issues/941
 */
/** Record a generated revision on a paragraph's mark (`w:pPr/w:rPr`). */
function markParagraphMarkRevision(
  paragraph: WmlElement,
  kind: 'ins' | 'del' | 'moveFrom' | 'moveTo',
  revision: ComparisonRevision,
): void {
  let pPr = childElements(paragraph).find((child) => child.localName === 'pPr');
  if (!pPr) {
    pPr = paragraph.ownerDocument!.createElementNS(W_NS, 'w:pPr') as WmlElement;
    paragraph.insertBefore(pPr, paragraph.firstChild);
  }
  let paraRPr = childElements(pPr).find((child) => child.localName === 'rPr');
  if (!paraRPr) {
    paraRPr = paragraph.ownerDocument!.createElementNS(W_NS, 'w:rPr') as WmlElement;
    const boundary = childElements(pPr).find((child) => ['sectPr', 'pPrChange'].includes(child.localName));
    pPr.insertBefore(paraRPr, boundary ?? null);
  }
  // A mark keeps at most one marker of each kind (CT_ParaRPr). A prior
  // insertion (or move destination) already removes the mark on Reject All,
  // as a prior deletion (or move source) does on Accept All, so the generated
  // marker would add nothing; keep the prior author's marker (#1565).
  const equivalentPrior = kind === 'ins' ? ['ins', 'moveTo'] : kind === 'del' ? ['del', 'moveFrom'] : [kind];
  if (childElements(paraRPr).some((child) =>
    child.namespaceURI === W_NS && equivalentPrior.includes(child.localName))) return;
  const marker = createRevisionContainer(paragraph.ownerDocument!, kind, revision.context, { id: revision.id }) as WmlElement;
  markComparisonRevision(marker, revision);
  placeParagraphMarkRevisionMarker(paraRPr, marker, `w:${kind}`);
}

function markWholeParagraph(
  paragraph: WmlElement,
  kind: 'ins' | 'del' | 'moveFrom' | 'moveTo',
  revision: ComparisonRevision,
  contentRevision: ComparisonRevision,
  allocateRevision: () => ComparisonRevision,
  operationIds: readonly string[] = [],
  markParagraphMark = true,
): WmlElement {
  if (markParagraphMark) markParagraphMarkRevision(paragraph, kind, revision);
  const pPr = childElements(paragraph).find((child) => child.localName === 'pPr');

  const content = childElements(paragraph).filter((child) => child !== pPr);
  for (const child of content) paragraph.removeChild(child);
  let wrapper: WmlElement | undefined;
  let emittedContentWrapper = false;
  const flush = (): void => {
    if (wrapper?.firstChild) paragraph.appendChild(wrapper);
    wrapper = undefined;
  };
  const newContentWrapper = (): WmlElement => {
    const wrapperRevision = emittedContentWrapper ? allocateRevision() : contentRevision;
    emittedContentWrapper = true;
    const created = createRevisionContainer(paragraph.ownerDocument!, kind, wrapperRevision.context, { id: wrapperRevision.id }) as WmlElement;
    markComparisonRevision(created, wrapperRevision);
    markOperationProvenance(created, wrapperRevision, operationIds);
    return created;
  };
  for (const child of content) {
    // Boundaries follow the paragraph's source projection so original-only
    // markers continue to delimit the deleted text in the combined redline.
    // The paragraph-mark revision removes the entire paragraph on Accept All,
    // so keeping these zero-width markers live does not leak them into the
    // accepted projection.
    if (RANGE_BOUNDARY_LOCALS.has(child.localName)) {
      flush();
      paragraph.appendChild(child);
      continue;
    }
    // A tracked run wrapper cannot contain w:hyperlink. Keep the relationship-
    // bearing container in the paragraph and track its run children instead.
    //
    // @conformance ECMA-376 edition 5, Part 1 § 17.16.22
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
    // @see https://github.com/UseJunior/safe-docx/issues/998
    if (child.namespaceURI === W_NS && child.localName === 'hyperlink') {
      flush();
      const hyperlinkContent = childElements(child);
      for (const item of hyperlinkContent) child.removeChild(item);
      const hyperlinkWrapper = newContentWrapper();
      for (const item of hyperlinkContent) {
        if (kind === 'del') convertDeletedText(item);
        hyperlinkWrapper.appendChild(item);
      }
      if (hyperlinkWrapper.firstChild) child.appendChild(hyperlinkWrapper);
      paragraph.appendChild(child);
      continue;
    }
    if (!wrapper) {
      // Bookmark boundaries split a named move into independent annotations.
      // Keep the reserved first ID, then allocate an ID for each new fragment.
      wrapper = newContentWrapper();
    }
    if (kind === 'del') convertDeletedText(child);
    // Moved run content retains ordinary text vocabulary (unlike deletions).
    // Controlled Word probes reject delText in both move-source paths; see
    // scripts/oracle/word/evidence/issue-941-word-16.112.2.json.
    wrapper.appendChild(child);
  }
  flush();
  return paragraph;
}

/** @internal */
export interface WholeParagraphMoveEndpoint {
  paragraph: WmlElement;
  predecessor?: WmlElement;
  terminal: boolean;
  wholeParagraph: boolean;
}

type MoveRangeMarkerIndex = ReadonlyMap<string, WmlElement>;

function indexMoveRangeMarkers(root: WmlElement): MoveRangeMarkerIndex {
  const index = new Map<string, WmlElement>();
  for (const localName of ['moveFromRangeStart', 'moveFromRangeEnd', 'moveToRangeStart', 'moveToRangeEnd']) {
    for (const element of Array.from(root.getElementsByTagNameNS(W_NS, localName)) as WmlElement[]) {
      const key = `${localName}:${element.getAttributeNS(W_NS, 'id')}`;
      if (!index.has(key)) index.set(key, element);
    }
  }
  return index;
}

/**
 * True for `w:body`, and for the `w:sdtContent` of a block content control
 * whose closing edge is the end of the body story: nothing but range
 * boundaries and `w:sectPr` follows the control (or any control it nests in)
 * up to the body. Word treats the last paragraph of such a control exactly as
 * the last paragraph of the body: its mark is the story's terminal mark, so a
 * move that crosses it needs ordinary break ownership (#973) rather than a
 * paragraph-mark move revision. A control followed by more blocks closes
 * nothing; its final paragraph has a real break after it.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.34
 * @see https://github.com/UseJunior/safe-docx/issues/1101
 */
function closesBodyStory(container: WmlElement): boolean {
  if (container.namespaceURI !== W_NS) return false;
  if (container.localName === 'body') return true;
  if (container.localName !== 'sdtContent') return false;
  const control = container.parentNode as WmlElement | null;
  if (!control || control.namespaceURI !== W_NS || control.localName !== 'sdt') return false;
  const outer = control.parentNode as WmlElement | null;
  if (!outer || !closesBodyStory(outer)) return false;
  const siblings = childElements(outer);
  const index = siblings.indexOf(control);
  return index >= 0 && siblings.slice(index + 1).every((candidate) =>
    RANGE_BOUNDARY_LOCALS.has(candidate.localName) ||
    (candidate.namespaceURI === W_NS && candidate.localName === 'sectPr'));
}

/** @internal Exported for the #1056 guard test only. */
export function wholeParagraphMoveEndpoint(
  root: WmlElement,
  direction: 'From' | 'To',
  rangeId: number,
  markers: MoveRangeMarkerIndex = indexMoveRangeMarkers(root),
): WholeParagraphMoveEndpoint | undefined {
  const matches = (localName: string): WmlElement | undefined => markers.get(`${localName}:${rangeId}`);
  const start = matches(`move${direction}RangeStart`);
  const end = matches(`move${direction}RangeEnd`);
  if (!start || !end || start.parentNode?.nodeType !== 1 || end.parentNode?.nodeType !== 1) return undefined;
  let paragraph: WmlElement | undefined;
  const startParent = start.parentNode as WmlElement;
  const endParent = end.parentNode as WmlElement;
  let wholeParagraph = true;
  if (startParent.namespaceURI === W_NS && startParent.localName === 'p') {
    paragraph = startParent;
    if (endParent !== paragraph && endParent !== paragraph.parentNode) return undefined;
    // A body-level end belongs to this one paragraph only when nothing but
    // range boundaries lies between them; otherwise the range spans later
    // blocks, and containing its end in the paragraph would shorten it (#1056).
    if (endParent !== paragraph) {
      const blocks = childElements(endParent);
      const paragraphIndex = blocks.indexOf(paragraph);
      const endIndex = blocks.indexOf(end);
      if (paragraphIndex < 0 || endIndex <= paragraphIndex || blocks.slice(paragraphIndex + 1, endIndex)
        .some((block) => !RANGE_BOUNDARY_LOCALS.has(block.localName))) return undefined;
    }
    const children = childElements(paragraph);
    const startIndex = children.indexOf(start);
    const endIndex = endParent === paragraph ? children.indexOf(end) : children.length;
    wholeParagraph = startIndex >= 0 && endIndex > startIndex &&
      children.slice(0, startIndex).every((child) =>
        child.localName === 'pPr' || RANGE_BOUNDARY_LOCALS.has(child.localName)) &&
      children.slice(endIndex + (endParent === paragraph ? 1 : 0)).every((child) =>
        RANGE_BOUNDARY_LOCALS.has(child.localName));
  } else {
    if (startParent !== endParent) return undefined;
    const siblings = childElements(startParent);
    const startIndex = siblings.indexOf(start);
    const endIndex = siblings.indexOf(end);
    if (startIndex < 0 || endIndex <= startIndex) return undefined;
    const enclosed = siblings.slice(startIndex + 1, endIndex);
    const paragraphs = enclosed.filter((child) => child.namespaceURI === W_NS && child.localName === 'p');
    if (paragraphs.length !== 1 || enclosed.some((child) =>
      child !== paragraphs[0] && !RANGE_BOUNDARY_LOCALS.has(child.localName))) return undefined;
    paragraph = paragraphs[0]!;
  }
  const parent = paragraph.parentNode as WmlElement | null;
  // Final paragraphs inside table cells carry a structural cell terminator, not
  // the body-story terminal mark characterized by Word's native comparison.
  // A block content control that closes the body story adds no terminator of
  // its own: its last paragraph mark is the story's terminal mark (#1101).
  if (!parent || !closesBodyStory(parent)) return undefined;
  const siblings = childElements(parent);
  const paragraphIndex = siblings.indexOf(paragraph);
  if (paragraphIndex < 0) return undefined;

  let predecessor: WmlElement | undefined;
  for (let index = paragraphIndex - 1; index >= 0; index--) {
    const candidate = siblings[index]!;
    if (candidate.namespaceURI === W_NS && candidate.localName === 'p') {
      predecessor = candidate;
      break;
    }
    if (!RANGE_BOUNDARY_LOCALS.has(candidate.localName)) break;
  }
  const terminal = siblings.slice(paragraphIndex + 1).every((candidate) =>
    RANGE_BOUNDARY_LOCALS.has(candidate.localName) ||
    (candidate.namespaceURI === W_NS && candidate.localName === 'sectPr'));
  return { paragraph, predecessor, terminal, wholeParagraph };
}

function containWholeParagraphMoveRange(
  root: WmlElement,
  endpoint: WholeParagraphMoveEndpoint,
  direction: 'From' | 'To',
  rangeId: number,
  containEnd: boolean,
  markers: MoveRangeMarkerIndex = indexMoveRangeMarkers(root),
): void {
  const element = (localName: string): WmlElement | undefined => markers.get(`${localName}:${rangeId}`);
  const start = element(`move${direction}RangeStart`);
  const end = element(`move${direction}RangeEnd`);
  if (!start || !end) return;
  if (start.parentNode !== endpoint.paragraph) {
    start.parentNode!.removeChild(start);
    const { paragraphProperties } = paragraphMarkProperties(endpoint.paragraph);
    // After w:pPr when there is one (w:pPr must stay the first child), else
    // first. A w:pPr that is the last child (an empty paragraph) has a null
    // nextSibling, which means append, not "fall back to firstChild".
    endpoint.paragraph.insertBefore(
      start,
      paragraphProperties ? paragraphProperties.nextSibling : endpoint.paragraph.firstChild,
    );
  }
  if (containEnd && end.parentNode !== endpoint.paragraph) {
    end.parentNode!.removeChild(end);
    endpoint.paragraph.appendChild(end);
  }
}

function normalizeWholeParagraphMoveRangeStarts(
  root: WmlElement,
  relations: readonly TaggedMoveRelation[],
): void {
  // Index once per pass: whole-document marker scans dominate ILPA under V8 coverage.
  const markers = indexMoveRangeMarkers(root);
  for (const relation of relations) {
    const source = wholeParagraphMoveEndpoint(root, 'From', relation.sourceRangeId, markers);
    const destination = wholeParagraphMoveEndpoint(root, 'To', relation.destinationRangeId, markers);
    if (source?.wholeParagraph) containWholeParagraphMoveRange(root, source, 'From', relation.sourceRangeId, false, markers);
    if (destination?.wholeParagraph) {
      containWholeParagraphMoveRange(root, destination, 'To', relation.destinationRangeId, false, markers);
    }
  }
}

function paragraphMarkProperties(paragraph: WmlElement): {
  paragraphProperties?: WmlElement;
  runProperties?: WmlElement;
} {
  const paragraphProperties = childElements(paragraph).find((child) => child.localName === 'pPr');
  return {
    paragraphProperties,
    runProperties: paragraphProperties && childElements(paragraphProperties)
      .find((child) => child.localName === 'rPr'),
  };
}

function paragraphMarkRevision(
  paragraph: WmlElement,
  localName: 'ins' | 'del' | 'moveFrom' | 'moveTo',
): WmlElement | undefined {
  const { runProperties } = paragraphMarkProperties(paragraph);
  return runProperties && childElements(runProperties).find((child) =>
    child.namespaceURI === W_NS && child.localName === localName);
}

function ensureMoveParagraphRevisionSessionIds(body: WmlElement, seed: number): void {
  // Word for Mac 16.112 inserts a literal space while accepting an otherwise
  // native-shaped terminal move when every participating paragraph lacks both
  // revision-session attributes. Word's own Compare always supplies them.
  // Preserve existing values and synthesize one deterministic session for
  // missing attributes on every direct body paragraph (not table paragraphs)
  // in a story where terminal ownership was normalized.
  const paragraphs = childElements(body).filter((child) =>
    child.namespaceURI === W_NS && child.localName === 'p');
  const used = new Set(paragraphs.flatMap((paragraph) => [
    paragraph.getAttributeNS(W_NS, 'rsidR'),
    paragraph.getAttributeNS(W_NS, 'rsidRDefault'),
  ].filter((value): value is string => !!value)));
  let value = (0x97300000 + (seed & 0xffff)).toString(16).toUpperCase().padStart(8, '0');
  while (used.has(value)) {
    value = ((Number.parseInt(value, 16) + 1) >>> 0).toString(16).toUpperCase().padStart(8, '0');
  }
  for (const paragraph of paragraphs) {
    const existing = paragraph.getAttributeNS(W_NS, 'rsidR') ||
      paragraph.getAttributeNS(W_NS, 'rsidRDefault') || value;
    if (!paragraph.hasAttributeNS(W_NS, 'rsidR')) paragraph.setAttributeNS(W_NS, 'w:rsidR', existing);
    if (!paragraph.hasAttributeNS(W_NS, 'rsidRDefault')) {
      paragraph.setAttributeNS(W_NS, 'w:rsidRDefault', existing);
    }
  }
}

/**
 * Whether `element`'s `w:id` is one this serialization allocated, read in
 * the canonical form docx-core reserves input identifiers in. An integer
 * spelling such as `01` is reserved, so never allocated; a value that is not
 * an integer (`1.0`), which reservation ignores, is never taken for a
 * generated `1`.
 */
function carriesGeneratedRevisionId(element: WmlElement, generatedRevisionIds: ReadonlySet<number>): boolean {
  const id = canonicalRevisionId(element.getAttributeNS(W_NS, 'id') ?? '');
  return id !== null && generatedRevisionIds.has(Number(id));
}

/**
 * Give a terminal-crossing whole-paragraph move the break ownership emitted by Word.
 *
 * A middle-to-middle relocation can move the paragraph mark with its content.
 * When exactly one endpoint is the body-story terminal paragraph, however, that
 * endpoint has no following break to move. Word therefore emits ordinary `del`
 * and `ins` paragraph-mark revisions for the removed and created breaks: the
 * marker stays on the moved paragraph at a non-terminal endpoint and moves to
 * the stable predecessor at a terminal endpoint. The moved run content remains
 * inside `moveFrom`/`moveTo` ranges.
 * A last paragraph that moves away past a differently formatted one keeps its
 * own marks (#2022).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
 * @see https://github.com/UseJunior/safe-docx/issues/973
 */
function normalizeTerminalWholeParagraphMoveOwnership(
  root: WmlElement,
  relations: readonly TaggedMoveRelation[],
  generatedRevisionIds: ReadonlySet<number>,
  comparisonRevisionAttribute: string,
): void {
  const carriesSection = (paragraph: WmlElement): boolean => {
    const { paragraphProperties } = paragraphMarkProperties(paragraph);
    return !!paragraphProperties && childElements(paragraphProperties)
      .some((child) => child.namespaceURI === W_NS && child.localName === 'sectPr');
  };
  const isGenerated = (marker: WmlElement): boolean => carriesGeneratedRevisionId(marker, generatedRevisionIds);
  const canOwn = (
    paragraph: WmlElement,
    replaced?: WmlElement,
  ): boolean => {
    if (carriesSection(paragraph)) return false;
    const { runProperties } = paragraphMarkProperties(paragraph);
    return !runProperties || childElements(runProperties).every((child) =>
      child === replaced || child.namespaceURI !== W_NS || !PARAGRAPH_MARK_REVISION_LOCALS.has(child.localName));
  };
  const replaceMarker = (
    endpoint: WholeParagraphMoveEndpoint,
    oldMarker: WmlElement,
    target: WmlElement,
    kind: 'ins' | 'del',
  ): void => {
    const replacement = oldMarker.ownerDocument!.createElementNS(W_NS, `w:${kind}`) as WmlElement;
    for (let index = 0; index < oldMarker.attributes.length; index++) {
      const attribute = oldMarker.attributes.item(index);
      if (attribute) replacement.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
    }
    // Statistics still classify this ordinary break revision as part of the
    // move whose paragraph marker it replaced. The private marker is removed
    // before publication, together with all other comparison-stat markers.
    replacement.setAttribute(comparisonRevisionAttribute, oldMarker.localName);
    const origin = paragraphMarkProperties(endpoint.paragraph);
    oldMarker.parentNode!.removeChild(oldMarker);
    if (origin.runProperties && childElements(origin.runProperties).length === 0) {
      origin.paragraphProperties!.removeChild(origin.runProperties);
    }
    if (origin.paragraphProperties && childElements(origin.paragraphProperties).length === 0) {
      endpoint.paragraph.removeChild(origin.paragraphProperties);
    }

    let { paragraphProperties, runProperties } = paragraphMarkProperties(target);
    if (!paragraphProperties) {
      paragraphProperties = target.ownerDocument!.createElementNS(W_NS, 'w:pPr') as WmlElement;
      target.insertBefore(paragraphProperties, target.firstChild);
    }
    if (!runProperties) {
      runProperties = target.ownerDocument!.createElementNS(W_NS, 'w:rPr') as WmlElement;
      const boundary = childElements(paragraphProperties).find((child) =>
        ['sectPr', 'pPrChange'].includes(child.localName));
      paragraphProperties.insertBefore(runProperties, boundary ?? null);
    }
    placeParagraphMarkRevisionMarker(runProperties, replacement, `w:${kind}`);
  };

  const markers = indexMoveRangeMarkers(root);
  for (const relation of relations) {
    const source = wholeParagraphMoveEndpoint(root, 'From', relation.sourceRangeId, markers);
    const destination = wholeParagraphMoveEndpoint(root, 'To', relation.destinationRangeId, markers);
    if (!source?.wholeParagraph || !destination?.wholeParagraph || source.terminal === destination.terminal) continue;
    const sourceMarker = paragraphMarkRevision(source.paragraph, 'moveFrom');
    const destinationMarker = paragraphMarkRevision(destination.paragraph, 'moveTo');
    const sourceTarget = source.terminal ? source.predecessor : source.paragraph;
    const destinationTarget = destination.terminal ? destination.predecessor : destination.paragraph;
    if (!sourceMarker || !destinationMarker || !isGenerated(sourceMarker) || !isGenerated(destinationMarker) ||
        !sourceTarget || !destinationTarget || sourceTarget === destinationTarget ||
        !canOwn(sourceTarget, sourceTarget === source.paragraph ? sourceMarker : undefined) ||
        !canOwn(destinationTarget, destinationTarget === destination.paragraph ? destinationMarker : undefined)) {
      continue;
    }
    // Accept All merges the predecessor into the removed last paragraph, and
    // the merged paragraph takes the last one's properties. Where they differ
    // the marks stay on the moved paragraph, as for a deleted last paragraph,
    // so that the predecessor keeps its own (#2022). A w:pPrChange either
    // already holds does not count: Accept All drops it before the merge.
    if (source.terminal &&
        paragraphPropertySignature(sourceTarget) !== paragraphPropertySignature(source.paragraph)) continue;
    replaceMarker(source, sourceMarker, sourceTarget, 'del');
    replaceMarker(destination, destinationMarker, destinationTarget, 'ins');
    containWholeParagraphMoveRange(root, source, 'From', relation.sourceRangeId, true, markers);
    containWholeParagraphMoveRange(root, destination, 'To', relation.destinationRangeId, true, markers);
    ensureMoveParagraphRevisionSessionIds(
      source.paragraph.parentNode as WmlElement,
      relation.sourceRangeId,
    );
  }
}

/**
 * Encode a whole-paragraph revision's break on the preceding paragraph when safe.
 *
 * A whole-paragraph deletion has two independent edits: delete the paragraph's
 * contents and delete the break immediately before those contents.  Keeping the
 * break marker on the deleted paragraph works for Safe DOCX's internal projector,
 * but LibreOffice cannot remove a terminal paragraph container that way and leaves
 * an empty final paragraph.  Moving the marker to the preceding paragraph lets
 * Accept All merge that survivor into the deleted container.  The deleted
 * container keeps its original properties: the native merge rule retains the
 * surviving predecessor's formatting without a synthetic pPrChange. Such a
 * synthetic format revision loses numbering on LibreOffice Reject. Note-bearing
 * insertions use the symmetric boundary placement for the same reason.
 *
 * Relocation is deliberately conservative.  It never crosses a non-paragraph
 * block such as a table, because the paragraph before a table is not the
 * paragraph whose break precedes this content.  It never targets a predecessor
 * whose own paragraph mark already carries a tracked change, because relocating
 * an independent deletion there would change which paragraph break it describes.
 * It never touches a section-bearing paragraph, because moving the mark across
 * a `w:sectPr` boundary makes LibreOffice resolve Reject All incorrectly.
 * Revisions outside that envelope keep the pre-existing topology. Word
 * projections remain unverified; schema validity is a separate gate.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 * @see https://github.com/UseJunior/safe-docx/issues/891
 */
/**
 * Whether two paragraphs carry the same paragraph properties, including any
 * `w:pPrChange` snapshot, so merging one into the other keeps the same
 * properties whichever mark survives.
 */
function sameMergeProperties(left: WmlElement, right: WmlElement): boolean {
  if (paragraphPropertySignature(left) !== paragraphPropertySignature(right)) return false;
  const snapshot = (paragraph: WmlElement): string => {
    const pPr = childElements(paragraph).find((child) => child.localName === 'pPr');
    const change = pPr && childElements(pPr).find((child) => child.localName === 'pPrChange');
    const properties = change && childElements(change).find((child) => child.localName === 'pPr');
    if (!change) return 'none';
    if (!properties) return '';
    const holder = properties.cloneNode(true) as WmlElement;
    const wrapper = paragraph.ownerDocument!.createElementNS(W_NS, 'w:p') as WmlElement;
    wrapper.appendChild(holder);
    return paragraphPropertySignature(wrapper);
  };
  return snapshot(left) === snapshot(right);
}

const MERGE_BASE_EXCLUDED = new Set(['rPr', 'sectPr', 'pPrChange']);

/**
 * Whether a whole-paragraph revision whose properties differ from its
 * predecessor's can still move its mark there by transferring properties:
 * only when a table, another non-paragraph block or the end of the story
 * follows it (the LibreOffice case #891 repairs), neither paragraph is
 * numbered (a synthetic w:pPrChange loses numbering on LibreOffice Reject)
 * and the container has no pending w:pPrChange of its own. Numbering is no
 * obstacle where the container ends a run of deleted paragraphs at the end of
 * its story: with the mark left in place, Word breaks the table (#2052).
 */
function canTransferMergeProperties(paragraph: WmlElement, predecessor: WmlElement, endsDeletedRun: boolean): boolean {
  // Range markers between the paragraphs do not count: the merge target is
  // the next paragraph past them, as the projection finds it.
  if (followingBlockKind(paragraph as unknown as Element) === 'paragraph') return false;
  const pPr = (element: WmlElement) => childElements(element).find((child) => child.localName === 'pPr');
  for (const element of endsDeletedRun ? [] : [paragraph, predecessor]) {
    const properties = pPr(element);
    if (properties && properties.getElementsByTagNameNS(W_NS, 'numPr').length > 0) return false;
  }
  const own = pPr(paragraph);
  return !own || !childElements(own).some((child) => child.localName === 'pPrChange');
}

/**
 * Make the container's properties right in both projections once the merge
 * relocates its mark (#1493). For a deleted container, Accept All shows the
 * predecessor's content in it, so its live base becomes the predecessor's
 * and a w:pPrChange restores its own on Reject All. For an inserted one,
 * Reject All shows the predecessor's content in it, so it keeps its live base
 * and the w:pPrChange records the predecessor's.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 */
function transferMergeProperties(
  containerProperties: WmlElement,
  predecessorProperties: WmlElement,
  kind: 'del' | 'ins',
  revision: ComparisonRevision,
): void {
  const document = containerProperties.ownerDocument!;
  const base = (properties: WmlElement) => childElements(properties)
    .filter((child) => !MERGE_BASE_EXCLUDED.has(child.localName));
  const ownBase = base(containerProperties);
  const predecessorBase = base(predecessorProperties).map((child) => cloneElement(child));
  // Reject All shows an inserted container with the predecessor's properties
  // as the original has them: its pending w:pPrChange snapshot, if any.
  const predecessorRecord = childElements(predecessorProperties).find((child) => child.localName === 'pPrChange');
  const predecessorRejected = predecessorRecord && childElements(predecessorRecord).find((child) => child.localName === 'pPr');
  const predecessorOriginal = predecessorRecord
    ? (predecessorRejected ? base(predecessorRejected).map((child) => cloneElement(child)) : [])
    : predecessorBase.map((child) => cloneElement(child));
  const snapshot = document.createElementNS(W_NS, 'w:pPr') as WmlElement;
  for (const child of kind === 'del' ? ownBase.map((element) => cloneElement(element)) : predecessorOriginal) {
    snapshot.appendChild(child);
  }
  if (kind === 'del') {
    for (const child of ownBase) containerProperties.removeChild(child);
    const anchor = childElements(containerProperties).find((child) => MERGE_BASE_EXCLUDED.has(child.localName));
    for (const child of predecessorBase) containerProperties.insertBefore(child, anchor ?? null);
  }
  // Part of the same whole-paragraph revision, not a format change of its
  // own, so it carries no comparison-revision mark.
  const change = createPropertyChangeRecord(document, 'pPrChange', revision.context, { id: revision.id }) as WmlElement;
  change.appendChild(snapshot);
  containerProperties.appendChild(change);
}

const MARK_REVISION_LOCALS = REVISION_WRAPPER_ELEMENT_NAME_SET;

/**
 * Whether nothing but range markers and the section properties follows
 * `paragraph` in its container, so its mark is the story's last.
 */
function endsStory(paragraph: WmlElement): boolean {
  return followingBlockKind(paragraph as unknown as Element) === 'end';
}

/** Whether a paragraph's mark carries a pending `w:rPrChange`. */
function carriesMarkFormatChange(paragraph: WmlElement): boolean {
  const pPr = childElements(paragraph).find((child) => child.localName === 'pPr');
  const markProperties = pPr && childElements(pPr).find((child) => child.localName === 'rPr');
  return !!markProperties && childElements(markProperties).some((child) => child.localName === 'rPrChange');
}

/**
 * The mark-run-property counterpart of {@link transferMergeProperties}
 * (#1664). For a deleted container, Accept All shows the predecessor's
 * content on the container's mark, so the mark's live run properties become
 * the predecessor's and a w:rPrChange restores its own on Reject All. For an
 * inserted one, the mark keeps its own and the w:rPrChange records the
 * predecessor's, which Reject All shows on it. The container's mark carries no
 * pending w:rPrChange here, nor does a deletion's predecessor. Revision markers stay first and the record last, as
 * `CT_ParaRPr` orders them.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
 */
function transferMergeMarkRunProperties(
  containerMark: WmlElement,
  predecessorMark: WmlElement,
  kind: 'del' | 'ins',
  revision: ComparisonRevision,
): void {
  const document = containerMark.ownerDocument!;
  const glyphs = (mark: WmlElement) => childElements(mark)
    .filter((child) => !MARK_REVISION_LOCALS.has(child.localName) && child.localName !== 'rPrChange');
  const own = glyphs(containerMark);
  // Reject All shows the predecessor's mark as the original has it: its
  // pending w:rPrChange snapshot, if any.
  const record = kind === 'ins' && childElements(predecessorMark).find((child) => child.localName === 'rPrChange');
  const recorded = record && childElements(record).find((child) => child.localName === 'rPr');
  const predecessor = record ? (recorded ? glyphs(recorded) : []) : glyphs(predecessorMark);
  const snapshot = document.createElementNS(W_NS, 'w:rPr') as WmlElement;
  for (const child of kind === 'del' ? own : predecessor) snapshot.appendChild(cloneElement(child));
  if (kind === 'del') {
    for (const child of own) containerMark.removeChild(child);
    for (const child of predecessor) containerMark.appendChild(cloneElement(child));
  }
  // Part of the same whole-paragraph revision, not a format change of its
  // own, so it carries no comparison-revision mark.
  containerMark.appendChild(buildRPrChangeElement(snapshot, revision.context, { id: revision.id }) as WmlElement);
}

function normalizeWholeParagraphRevisionBoundaries(
  root: WmlElement,
  generatedRevisionIds: ReadonlySet<number>,
  allocateRevision: () => ComparisonRevision,
  comparisonRevisionAttribute: string,
  operationProvenanceAttribute: string,
): void {
  const revisionElements = (scope: WmlElement): WmlElement[] => {
    const revisions: WmlElement[] = [];
    const collect = (element: WmlElement): void => {
      if (element.namespaceURI === W_NS && REVISION_ID_ELEMENT_NAME_SET.has(element.localName)) {
        revisions.push(element);
      }
      for (const child of childElements(element)) collect(child);
    };
    collect(scope);
    return revisions;
  };
  const revisionWasGenerated = (element: WmlElement): boolean =>
    carriesGeneratedRevisionId(element, generatedRevisionIds);
  const paragraphProperties = (paragraph: WmlElement): WmlElement | undefined =>
    childElements(paragraph).find((child) => child.localName === 'pPr');
  const carriesSection = (paragraph: WmlElement): boolean => {
    const properties = paragraphProperties(paragraph);
    return !!properties && childElements(properties).some((child) => child.localName === 'sectPr');
  };
  const carriesParagraphMarkRevision = (paragraph: WmlElement): boolean => {
    const properties = paragraphProperties(paragraph);
    return carriesParagraphMarkRevisionMarker(
      properties && childElements(properties).find((child) => child.localName === 'rPr'),
    );
  };

  /**
   * Whether this comparison inserts or deletes all of `content`. A revision
   * cannot hold a hyperlink, so a deleted link is one whose whole content is.
   */
  const isRevised = (content: WmlElement, kind: string): boolean => {
    if (content.namespaceURI !== W_NS) return false;
    if (content.localName === kind) return revisionWasGenerated(content);
    const linked = content.localName === 'hyperlink' ? childElements(content) : [];
    return linked.length > 0 && linked.every((child) => isRevised(child, kind));
  };

  /**
   * Whether this comparison deletes `paragraph`, its break included. When
   * another author had deleted the break already, the text decides: a
   * paragraph that keeps its text only joins the next one.
   */
  const paragraphIsDeleted = (paragraph: WmlElement): boolean => {
    const properties = paragraphProperties(paragraph);
    const mark = properties && childElements(properties).find((child) => child.localName === 'rPr');
    const isDeletion = (child: WmlElement): boolean => child.namespaceURI === W_NS && child.localName === 'del';
    const deletions = mark ? childElements(mark).filter(isDeletion) : [];
    if (deletions.length === 0 || deletions.some(revisionWasGenerated)) return deletions.length > 0;
    const content = childElements(paragraph).filter((child) =>
      child !== properties && !RANGE_BOUNDARY_LOCALS.has(child.localName));
    return content.length > 0 && content.every((child) => isRevised(child, 'del'));
  };

  /** The deleted paragraphs from `paragraph` on, up to the first that is not, or another block. */
  const deletedRunFrom = (paragraph: WmlElement): WmlElement[] => {
    const run = [paragraph];
    for (let next = paragraph.nextSibling as WmlElement | null; next; next = next.nextSibling as WmlElement | null) {
      if (next.nodeType !== 1 || isRangeMarkBlock(next as unknown as Element)) continue;
      if (next.localName !== 'p' || !paragraphIsDeleted(next)) break;
      run.push(next);
    }
    return run;
  };

  const rangeMarksIn = (paragraph: WmlElement): WmlElement[] =>
    childElements(paragraph).filter((child) => RANGE_BOUNDARY_LOCALS.has(child.localName));
  /**
   * The bookmark and comment marks to delete with `run`, the deleted
   * paragraphs that end their story: the last one's break stays, and so would
   * they. `enforceConsumerCompatibility` takes a bookmark mark out of its
   * deletion again when its other end stays in the document.
   */
  const rangeMarksDeletedWith = (run: readonly WmlElement[]): WmlElement[] =>
    run.flatMap(rangeMarksIn).filter((mark) => !mark.localName.startsWith('move'));

  /** Track a bookmark or comment mark, which takes no revision of its own, inside a wrapper. */
  const reviseRangeMark = (mark: WmlElement, kind: 'ins' | 'del'): void => {
    const revision = allocateRevision();
    const wrapper = createRevisionContainer(mark.ownerDocument!, kind, revision.context, { id: revision.id }) as WmlElement;
    markComparisonRevision(wrapper, revision);
    mark.parentNode!.replaceChild(wrapper, mark);
    wrapper.appendChild(mark);
  };

  /** The `w:pPr` of `paragraph` and the `w:rPr` of its mark, created where missing. */
  const ensureMarkProperties = (paragraph: WmlElement): { properties: WmlElement; mark: WmlElement } => {
    let properties = paragraphProperties(paragraph);
    if (!properties) {
      properties = paragraph.ownerDocument!.createElementNS(W_NS, 'w:pPr') as WmlElement;
      paragraph.insertBefore(properties, paragraph.firstChild);
    }
    let mark = childElements(properties).find((child) => child.localName === 'rPr');
    if (!mark) {
      mark = paragraph.ownerDocument!.createElementNS(W_NS, 'w:rPr') as WmlElement;
      const boundary = childElements(properties).find((child) => ['sectPr', 'pPrChange'].includes(child.localName));
      properties.insertBefore(mark, boundary ?? null);
    }
    return { properties, mark };
  };

  /** Whether `block` ends the document's body, itself or through the content controls that hold it. */
  const endsBody = (block: WmlElement): boolean => {
    for (let node = block; ;) {
      for (let next = node.nextSibling; next; next = next.nextSibling) {
        if (next.nodeType === 1 && (next as WmlElement).localName !== 'sectPr' && !isRangeMarkBlock(next as unknown as Element)) return false;
      }
      const container = node.parentNode as WmlElement | null;
      if (container?.localName === 'body') return true;
      if (!container || !['sdtContent', 'sdt', 'customXml'].includes(container.localName)) return false;
      node = container;
    }
  };

  /**
   * Give the mark of `paragraph` to `predecessor`. `finalRun` holds the deleted
   * paragraphs that end their story, `paragraph` being the last of them.
   */
  const relocate = (paragraph: WmlElement, predecessor: WmlElement | undefined, finalRun?: readonly WmlElement[]): void => {
    if (!predecessor) return;
    // Never combine independent edits on one paragraph mark.
    if (carriesParagraphMarkRevision(predecessor)) return;
    // A field that runs on into the next paragraph holds this paragraph's
    // break. Word removes a deleted field with every break inside it, so the
    // break must be the deleted one: with the one before it marked instead,
    // Word joined two paragraphs that both documents keep apart (#2033). The
    // last break of a story is one that Word cannot remove, see `visit`.
    if (holdsUnbalancedField(paragraph) && !endsStory(paragraph)) return;
    // A w:sectPr boundary changes how the merged paragraph resolves on Reject All.
    if (carriesSection(paragraph) || carriesSection(predecessor)) return;
    // Accept All merges the predecessor into the deleted container (Reject
    // All, for an inserted one), and readers disagree on whose properties the
    // merged paragraph keeps: LibreOffice keeps the predecessor's,
    // ECMA-376 § 17.13.5.15, Word, Aspose.Words and the tagged acceptor the
    // surviving mark's (#1493, #2059). With equal properties the choice cannot matter. With
    // different ones, a container followed by another paragraph keeps its own
    // mark; one followed by a table, another non-paragraph block or the end
    // of its story, where
    // LibreOffice cannot resolve its own mark, takes the predecessor's
    // properties live and records its own in a w:pPrChange (see transfer).
    // The surviving mark also decides the merged paragraph mark's own run
    // properties (#1664), so marks that format differently relocate only
    // where the properties can be transferred. Before a table or a block
    // content control (w:sdt) the mark's run properties transfer through a
    // w:rPrChange; Word 16.115 resolves both projections of that shape.
    // Before any other block (w:customXml, ...) the paragraph keeps its own
    // mark revision: Word hung saving the transferred shape before a
    // w:customXml block, and it drops w:customXml when it opens a file. At the end of the story they
    // do not: Word resolves no revision on a story's last paragraph mark, a
    // deletion or a w:rPrChange alike, so the relocation leaves that mark
    // free of revisions and the merged paragraph takes its run properties,
    // which the formatting-fidelity check excuses for that paragraph alone.
    const sameMark = paragraphMarkSignature(predecessor) === paragraphMarkSignature(paragraph);
    const sameProperties = sameMergeProperties(predecessor, paragraph);
    if ((!sameProperties || !sameMark) && !canTransferMergeProperties(paragraph, predecessor, !!finalRun)) return;
    // Word does not always resolve that w:pPrChange there, see `leaveLastBreakUntracked`.
    if (!finalRun && !sameProperties && endsBody(paragraph)) return;
    const transferMark = !sameMark && !endsStory(paragraph);
    if (transferMark && !['table', 'contentControl'].includes(followingBlockKind(paragraph as unknown as Element))) return;
    if (transferMark && (carriesMarkFormatChange(predecessor) || carriesMarkFormatChange(paragraph))) return;
    const predecessorPropertiesBefore = paragraphProperties(predecessor);
    const predecessorRevisions = predecessorPropertiesBefore
      ? revisionElements(predecessorPropertiesBefore)
      : [];
    if (predecessorRevisions.some((element) => !revisionWasGenerated(element)) ||
        predecessorRevisions.some((element) => ['ins', 'moveFrom', 'moveTo'].includes(element.localName))) {
      return;
    }
    const pPr = childElements(paragraph).find((child) => child.localName === 'pPr');
    const markProperties = pPr && childElements(pPr).find((child) => child.localName === 'rPr');
    const marker = markProperties && childElements(markProperties).find((child) => {
      if (child.localName !== 'del' && child.localName !== 'ins') return false;
      return carriesGeneratedRevisionId(child, generatedRevisionIds);
    });
    const content = childElements(paragraph).filter((child) =>
      child !== pPr && !RANGE_BOUNDARY_LOCALS.has(child.localName));
    // Moving the paragraph mark would also move these zero-width anchors into
    // the predecessor on Accept All, changing bookmark/comment/move scope.
    // At the end of a story the marks are deleted one by one instead, apart
    // from those of a move.
    const carriesRangeBoundary = rangeMarksIn(paragraph).some((mark) => !finalRun || mark.localName.startsWith('move'));
    if (!pPr || !markProperties || !marker || (content.length === 0 && !finalRun) ||
        carriesRangeBoundary ||
        !content.every((child) => isRevised(child, marker.localName))) return;
    if (revisionElements(pPr).some((element) => element !== marker)) return;
    // Inserted paragraphs at the end of a story or before a table are handled
    // by `leaveLastBreakUntracked`. Elsewhere, scope the insertion-side interop
    // change to the note-bearing cases this repair characterizes. Do not move a
    // mark onto a revision-bearing or empty predecessor whose content may
    // disappear in the same projection.
    if (marker.localName === 'ins' && !paragraph.getElementsByTagNameNS(W_NS, 'footnoteReference').length &&
        !paragraph.getElementsByTagNameNS(W_NS, 'endnoteReference').length) return;
    const predecessorContent = childElements(predecessor).filter(child => child !== predecessorPropertiesBefore && !RANGE_BOUNDARY_LOCALS.has(child.localName));
    if (!finalRun &&
        (!predecessorContent.length || predecessorContent.some(child => revisionElements(child).length))) return;

    const { properties: predecessorProperties, mark: predecessorMarkProperties } = ensureMarkProperties(predecessor);
    if (!sameProperties) {
      transferMergeProperties(pPr, predecessorProperties, marker.localName as 'del' | 'ins', allocateRevision());
    }
    if (transferMark) {
      transferMergeMarkRunProperties(markProperties, predecessorMarkProperties, marker.localName as 'del' | 'ins', allocateRevision());
    }
    marker.parentNode!.removeChild(marker);
    placeParagraphMarkRevisionMarker(predecessorMarkProperties, marker, marker.localName === 'del' ? 'w:del' : 'w:ins');
    if (childElements(markProperties).length === 0) pPr.removeChild(markProperties);
    for (const mark of finalRun ? rangeMarksDeletedWith(finalRun) : []) reviseRangeMark(mark, 'del');
  };

  /** The revision marker of `kind` on the mark of a paragraph that this comparison inserts or deletes whole. */
  const wholeParagraphMarker = (paragraph: WmlElement, kind: 'ins' | 'del'): WmlElement | undefined => {
    const properties = paragraphProperties(paragraph);
    const mark = properties && childElements(properties).find((child) => child.localName === 'rPr');
    const revisions = mark ? childElements(mark).filter((child) =>
      child.namespaceURI === W_NS && PARAGRAPH_MARK_REVISION_LOCALS.has(child.localName)) : [];
    const [marker] = revisions;
    if (revisions.length !== 1 || marker!.localName !== kind || !revisionWasGenerated(marker!)) return undefined;
    const whole = childElements(paragraph).every((child) =>
      child === properties || RANGE_BOUNDARY_LOCALS.has(child.localName) || isRevised(child, kind));
    return whole ? marker : undefined;
  };

  /**
   * Leave the mark of `last`, an inserted paragraph that ends its story or
   * stands directly before a table, untracked, and track the break before the
   * inserted paragraphs instead.
   *
   * No reader can remove the last mark of a story, and LibreOffice cannot
   * remove one before a table: with that mark inserted, Reject All left an
   * empty paragraph. The original's paragraph now ends in `last` on Reject
   * All and takes its properties, so `last` records those of the original, its
   * mark's formatting included.
   *
   * At the end of the document Word often leaves such records behind, on
   * Accept All and Reject All: that of the mark's formatting always, that of
   * the paragraph's properties in some documents. So the first is not written
   * there, and where the second would be needed the usual form stays: an empty
   * paragraph too many is better than the original's last paragraph in
   * another style.
   *
   * Where a deleted paragraph stands before the inserted ones, its break
   * cannot be both deleted and inserted. Its text goes into the first inserted
   * paragraph instead, and the two share one break.
   *
   * Everything stays as it is where a break involved carries another author's
   * change or a move, where a section ends there, and where no paragraph of
   * the same container stands before the inserted ones.
   *
   * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
   * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
   * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
   * @see https://github.com/UseJunior/safe-docx/issues/2116
   */
  const leaveLastBreakUntracked = (last: WmlElement, atEnd: boolean): void => {
    const marker = wholeParagraphMarker(last, 'ins');
    if (!marker) return;
    const run = [last];
    const between: WmlElement[] = [];
    let before: WmlElement | undefined;
    for (let node = last.previousSibling; node; node = node.previousSibling) {
      if (node.nodeType !== 1) continue;
      const block = node as WmlElement;
      if (isRangeMarkBlock(block as unknown as Element)) {
        between.push(block);
      } else if (block.namespaceURI === W_NS && block.localName === 'p' && wholeParagraphMarker(block, 'ins')) {
        run.push(block);
        between.length = 0;
      } else {
        if (block.namespaceURI === W_NS && block.localName === 'p') before = block;
        break;
      }
    }
    if (!before) return;
    run.reverse();
    between.reverse();
    const first = run[0]!;
    const deletion = wholeParagraphMarker(before, 'del');
    if (!deletion && carriesParagraphMarkRevision(before)) return;
    // A w:sectPr boundary changes how the merged paragraph resolves on Reject All.
    if (carriesSection(before) || run.some(carriesSection)) return;
    const properties = paragraphProperties(last)!;
    const markProperties = marker.parentNode as WmlElement;
    if (revisionElements(properties).some((element) => element !== marker)) return;
    const propertiesBefore = paragraphProperties(before);
    if (propertiesBefore && revisionElements(propertiesBefore).some((element) => !revisionWasGenerated(element))) return;
    if ([before, ...run].flatMap(rangeMarksIn).concat(between).some((mark) => mark.localName.startsWith('move'))) return;
    const sameProperties = sameMergeProperties(before, last);
    if (!atEnd) {
      // Word reads the usual form right here, so what `relocate` refuses for
      // one of the two readers is refused too: a break inside a field (#2033)
      // and a w:pPrChange that costs a list item its number in LibreOffice.
      if (holdsUnbalancedField(before) || holdsUnbalancedField(last)) return;
      if (!sameProperties && !canTransferMergeProperties(last, before, false)) return;
    }
    const atBodyEnd = atEnd && endsBody(last);
    if (atBodyEnd && !sameProperties) return;
    const operationOf = (element: WmlElement): string | null => element.getAttribute(operationProvenanceAttribute) || null;
    const contentOf = (paragraphs: readonly WmlElement[]): WmlElement[] =>
      paragraphs.flatMap((paragraph) => revisionElements(paragraph)
        .filter((element) => element.parentNode?.parentNode !== paragraphProperties(paragraph)));
    // An operation is found by its revisions, one range for each. A break that
    // moves in front of another operation's text gives up the operation's name
    // if the inserted text carries it too.
    const release = (moved: WmlElement, passed: readonly WmlElement[], own: readonly WmlElement[]): boolean => {
      const operation = operationOf(moved);
      if (!operation || !passed.some((element) => operationOf(element) && operationOf(element) !== operation)) return true;
      if (!own.some((element) => element !== moved && operationOf(element) === operation)) return false;
      moved.removeAttribute(operationProvenanceAttribute);
      return true;
    };
    const textBefore = contentOf([before]);
    const inserted = run.flatMap(revisionElements);
    if (deletion) {
      // Both of these breaks go, so neither may be all that names its operation.
      const named = [...textBefore, ...inserted.filter((element) => element !== marker)].map(operationOf);
      if ([deletion, marker].some((element) => operationOf(element) && !named.includes(operationOf(element)))) return;
      if (first !== last && !release(wholeParagraphMarker(first, 'ins')!, textBefore, contentOf(run))) return;
    } else {
      release(marker, textBefore, contentOf(run));
    }

    // On Reject All the mark of `last` ends the original's paragraph, so it
    // records that paragraph's mark formatting too.
    const recordMark = !atBodyEnd && paragraphMarkSignature(before) !== paragraphMarkSignature(last);
    const original = propertiesBefore ?? before.ownerDocument!.createElementNS(W_NS, 'w:pPr') as WmlElement;
    const originalMark = childElements(original).find((child) => child.localName === 'rPr') ??
      before.ownerDocument!.createElementNS(W_NS, 'w:rPr') as WmlElement;
    if (!sameProperties) transferMergeProperties(properties, original, 'ins', allocateRevision());
    markProperties.removeChild(marker);
    if (recordMark) transferMergeMarkRunProperties(markProperties, originalMark, 'ins', allocateRevision());
    if (childElements(markProperties).length === 0) properties.removeChild(markProperties);

    // The last inserted paragraph stays on Reject All, and with it any
    // bookmark or comment mark that is not itself inserted. One whose other
    // end lies outside the inserted paragraphs stays with that end. The same
    // holds on Accept All for the marks of deleted text that shares its break
    // with inserted text.
    const pairOf = (mark: WmlElement): string =>
      `${mark.localName.replace(/(Start|End)$/u, '')}:${mark.getAttributeNS(W_NS, 'id') ?? ''}`;
    for (const [marks, kind] of [[run.flatMap(rangeMarksIn), 'ins'], [deletion ? rangeMarksIn(before) : [], 'del']] as const) {
      const pairs = marks.map(pairOf);
      const seen = new Set<string>();
      const paired = new Set(pairs.filter((pair) => seen.has(pair) || !seen.add(pair)));
      marks.forEach((mark, index) => {
        if (paired.has(pairs[index]!)) reviseRangeMark(mark, kind);
      });
    }

    if (!deletion) {
      placeParagraphMarkRevisionMarker(ensureMarkProperties(before).mark, marker, 'w:ins');
      // For the statistics: the break is not an edit of the paragraph it now stands on.
      before.setAttribute(comparisonRevisionAttribute, 'boundary');
      return;
    }
    if (first !== last && !sameMergeProperties(before, first)) {
      // LibreOffice gives joined paragraphs the first one's properties.
      const firstProperties = paragraphProperties(first)!;
      if (!childElements(firstProperties).some((child) => child.localName === 'pPrChange')) {
        transferMergeProperties(firstProperties, original, 'ins', allocateRevision());
      }
    }
    const start = paragraphProperties(first)?.nextSibling ?? null;
    for (const child of [...Array.from(before.childNodes).filter((node) => node !== propertiesBefore), ...between]) {
      first.insertBefore(child, start);
    }
    before.parentNode!.removeChild(before);
    // For the statistics: one paragraph deleted and one inserted, not a paragraph with changed text.
    first.setAttribute(comparisonRevisionAttribute, 'replaced');
  };

  const visit = (container: WmlElement): void => {
    if (container.localName !== 'customXml') {
      // One pass finds the paragraphs directly before a table or the end;
      // nothing else is looked at.
      let latest: WmlElement | undefined;
      for (const child of childElements(container)) {
        if (child.namespaceURI === W_NS && child.localName === 'p') {
          latest = child;
        } else if (child.localName !== 'sectPr' && !isRangeMarkBlock(child as unknown as Element)) {
          if (latest && child.namespaceURI === W_NS && child.localName === 'tbl') leaveLastBreakUntracked(latest, false);
          latest = undefined;
        }
      }
      if (latest) leaveLastBreakUntracked(latest, true);
    }
    // Track the immediately preceding sibling paragraph in a single pass.  Any
    // intervening block clears the candidate, so a marker never crosses a table,
    // and the walk stays linear in the number of children.
    let predecessor: WmlElement | undefined;
    // The same, but across bookmark and comment marks between paragraphs.
    let paragraphBefore: WmlElement | undefined;
    let inFinalRun = false;
    // Deleted paragraphs ahead whose run was looked at already.
    let runAhead = 0;
    for (const child of childElements(container)) {
      if (child.namespaceURI !== W_NS || child.localName !== 'p') {
        visit(child);
        predecessor = undefined;
        if (!isRangeMarkBlock(child as unknown as Element)) paragraphBefore = undefined;
        continue;
      }
      if (runAhead > 0) {
        runAhead--;
      } else if (paragraphIsDeleted(child)) {
        // Word cannot remove the last break of a table cell or document. When
        // deleted paragraphs stand there, the break to leave alone is the last
        // one's, and the one before the first of them is deleted instead. With
        // the last one deleted, Word moved the text before them out of its
        // table (#2052).
        const run = deletedRunFrom(child);
        const last = run.at(-1)!;
        runAhead = run.length - 1;
        if (endsStory(last)) {
          relocate(last, paragraphBefore, run);
          inFinalRun = true;
        }
      }
      if (!inFinalRun) relocate(child, predecessor);
      predecessor = child;
      paragraphBefore = child;
    }
  };
  visit(root);
}


function markWholeTableRow(
  row: WmlElement,
  kind: 'ins' | 'del',
  revision: ComparisonRevision,
  allocateRevision: () => ComparisonRevision,
  operationIds: readonly string[] = [],
  ownedParagraphsOnly = false,
): WmlElement {
  let trPr = childElements(row).find((child) => child.localName === 'trPr');
  if (!trPr) {
    trPr = row.ownerDocument!.createElementNS(W_NS, 'w:trPr') as WmlElement;
    row.insertBefore(trPr, propertyInsertionPoint(row));
  }
  // `w:trPr` holds at most one `w:ins` and one `w:del` (§ 17.4.81). A row
  // whose source already carries a pending marker of this kind projects the
  // same way without a second one: Accept/Reject resolve the existing marker.
  const existing = childElements(trPr).some((child) =>
    child.namespaceURI === W_NS && child.localName === kind);
  if (!existing) {
    const marker = createRevisionContainer(row.ownerDocument!, kind, revision.context, { id: revision.id }) as WmlElement;
    markComparisonRevision(marker, revision);
    const boundary = childElements(trPr).find((child) =>
      kind === 'ins'
        ? ['del', 'trPrChange'].includes(child.localName)
        : child.localName === 'trPrChange');
    trPr.insertBefore(marker, boundary ?? null);
  }

  const ownsParagraph = (paragraph: WmlElement): boolean => {
    if (!ownedParagraphsOnly) return true;
    for (let parent = paragraph.parentNode; parent; parent = parent.parentNode) {
      if (parent.nodeType === 1 && (parent as Element).namespaceURI === W_NS
        && (parent as Element).localName === 'tr') return parent === row;
    }
    return false;
  };
  const finalDirectParagraphs = new Set<WmlElement>();
  const cells = ownedParagraphsOnly
    ? childElements(row).filter((child) => child.namespaceURI === W_NS && child.localName === 'tc')
    : Array.from(row.getElementsByTagNameNS(W_NS, 'tc')) as WmlElement[];
  for (const cell of cells) {
    const directParagraphs = childElements(cell).filter((child) => child.localName === 'p');
    const finalParagraph = directParagraphs.at(-1);
    if (finalParagraph) finalDirectParagraphs.add(finalParagraph);
  }
  for (const paragraph of Array.from(row.getElementsByTagNameNS(W_NS, 'p')) as WmlElement[]) {
    if (!ownsParagraph(paragraph)) continue;
    markWholeParagraph(
      paragraph,
      kind,
      allocateRevision(),
      allocateRevision(),
      allocateRevision,
      operationIds,
      kind === 'ins' || !finalDirectParagraphs.has(paragraph),
    );
  }
  return row;
}

/**
 * Mark every physical row of an unmatched table without wrapping the table container.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 * @see #1043
 */
function markWholeTable(
  table: WmlElement,
  kind: 'ins' | 'del',
  revision: ComparisonRevision,
  allocateRevision: () => ComparisonRevision,
  operationIds: readonly string[],
): WmlElement {
  const rows = Array.from(table.getElementsByTagNameNS(W_NS, 'tr')) as WmlElement[];
  if (rows.length === 0) throw new Error('Cannot redline an unmatched table with no rows');
  rows.forEach((row, index) => markWholeTableRow(
    row,
    kind,
    index === 0 ? revision : allocateRevision(),
    allocateRevision,
    operationIds,
    true,
  ));
  return table;
}

/**
 * The whole inserted or deleted block containers one serialization tracked,
 * each with the kind and revision id of the custom XML markup range that
 * brackets it. Kept beside the emitted tree for that serialization only.
 */
type ContainerRangeRecords = Map<WmlElement, { kind: 'ins' | 'del'; id: number }>;

/**
 * The revised document's save markers of each written paragraph both
 * documents have, put back once nothing else will change the paragraph.
 */
type SetAsideMarkerRecords = Map<WmlElement, SetAsideMarker[]>;

/**
 * Track a whole inserted or deleted block-level `w:sdt` or `w:customXml`.
 *
 * Neither container may be a child of `w:ins`/`w:del`, so, as Word does for an
 * inserted content control, the container stays live and its content carries
 * the revision: every paragraph's mark and runs, and every row of a contained
 * table. Nested block containers are walked the same way. The outermost
 * container is recorded in `containerRanges` so `emitContainerRangeMarkers`
 * brackets it with a custom XML markup insertion or deletion range, which
 * Accept/Reject resolve by keeping or unwrapping the container, so no emptied
 * shell is left (#1471).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 * @see https://github.com/UseJunior/safe-docx/issues/1386
 */
function markWholeBlockContainer(
  container: WmlElement,
  kind: 'ins' | 'del',
  allocateRevision: () => ComparisonRevision,
  operationIds: readonly string[],
  containerRanges: ContainerRangeRecords,
  outermost = true,
): WmlElement {
  if (outermost) containerRanges.set(container, { kind, id: allocateRevision().id });
  const content = container.localName === 'sdt'
    ? childElements(container)
      .filter((child) => child.namespaceURI === W_NS && child.localName === 'sdtContent')
      .flatMap((sdtContent) => childElements(sdtContent))
    : childElements(container);
  for (const child of content) {
    if (child.namespaceURI !== W_NS) continue;
    if (child.localName === 'p') {
      markWholeParagraph(child, kind, allocateRevision(), allocateRevision(), allocateRevision, operationIds);
    } else if (child.localName === 'tbl') {
      markWholeTable(child, kind, allocateRevision(), allocateRevision, operationIds);
    } else if (isBlockContainer(child)) {
      markWholeBlockContainer(child, kind, allocateRevision, operationIds, containerRanges, false);
    }
  }
  return container;
}

/**
 * Bracket every recorded whole inserted or deleted block container with
 * `w:customXmlInsRangeStart`/`End` or `w:customXmlDelRangeStart`/`End`: the
 * start and end tags of the container were inserted or deleted with revisions
 * enabled. [MS-OE376] (notes on Part 4 §2.13.5.5(a) and §2.13.5.7(b)) records
 * that Word uses these ranges for content controls as well as custom XML. Word
 * places them inside `w:sdt` ([MS-OE376] §2.5.2.30(a)), which `CT_SdtBlock`
 * does not admit, so they go as block-level siblings, where `EG_RangeMarkupElements`
 * is allowed and both acceptors resolve them. The markers are built by
 * docx-core's revision builders (`createCustomXmlRangeStart`,
 * `createRevisionRangeEnd`).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.4
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.6
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.7
 * @see https://github.com/UseJunior/safe-docx/issues/1471
 */
function emitContainerRangeMarkers(
  root: WmlElement,
  attribution: Omit<ComparisonRevision, 'id'>,
  containerRanges: ContainerRangeRecords,
): void {
  for (const [container, { kind, id }] of containerRanges) {
    // The story root has no siblings to hold a range, and a container the
    // emitted story does not hold is not published.
    let ancestor = container.parentNode;
    while (ancestor && ancestor !== root) ancestor = ancestor.parentNode;
    if (!ancestor) continue;
    const parent = container.parentNode!;
    const name = kind === 'ins' ? 'Ins' : 'Del';
    const start = createCustomXmlRangeStart(container.ownerDocument!, `customXml${name}RangeStart`, attribution.context, { id }) as WmlElement;
    const end = createRevisionRangeEnd(container.ownerDocument!, `customXml${name}RangeEnd`, id);
    parent.insertBefore(start, container);
    parent.insertBefore(end, container.nextSibling);
  }
}

const CHANGE_ELEMENT_BY_SCOPE = {
  run: 'w:rPrChange',
  paragraphMark: 'w:rPrChange',
  paragraph: 'w:pPrChange',
  tableRow: 'w:trPrChange',
  tableCell: 'w:tcPrChange',
  section: 'w:sectPrChange',
  table: 'w:tblPrChange',
  tableRowExceptions: 'w:tblPrExChange',
  tableGrid: 'w:tblGridChange',
} as const;

/**
 * Record the old implicit portrait value when the new section sets landscape.
 * Word Reject otherwise restores dimensions but retains the live landscape
 * flag. Keep this comparison policy separate from the canonical base snapshot.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.6.13
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @see https://github.com/UseJunior/safe-docx/issues/1480
 */
function comparisonSectionSnapshot(
  original: WmlElement | null | undefined,
  revised: WmlElement | null | undefined,
  document: Document,
): Element {
  const snapshot = buildSectPrBaseSnapshot(original, document);
  const oldSize = childElements(snapshot).find(child => child.namespaceURI === W_NS && child.localName === 'pgSz');
  const newSize = revised && childElements(revised).find(child => child.namespaceURI === W_NS && child.localName === 'pgSz');
  if (oldSize && !oldSize.hasAttributeNS(W_NS, 'orient') && newSize?.getAttributeNS(W_NS, 'orient') === 'landscape') {
    oldSize.setAttributeNS(W_NS, 'w:orient', 'portrait');
  }
  return snapshot;
}

/**
 * Emit the native property-change record for an aligned node. Section
 * snapshots use the shared `CT_SectPrBase` policy, so live header/footer
 * references are never copied into `w:sectPrChange/w:sectPr` (#944).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
 * @see https://github.com/UseJunior/safe-docx/issues/944
 */
function applyPropertyDelta(
  node: WmlElement,
  tagged: TaggedNode,
  revision: ComparisonRevision,
  allocateRevision?: () => ComparisonRevision,
): void {
  if (tagged.tag !== 'both' || !tagged.propertyDelta) return;
  const delta = tagged.propertyDelta;
  // Table properties publish inline with the table's children, through
  // resolveTableLevelProperty (#1399).
  if (delta.scope === 'table' || delta.scope === 'tableRowExceptions' || delta.scope === 'tableGrid') return;
  if (delta.scope === 'paragraph') {
    applyParagraphPropertyDelta(node, delta.original, delta.revised, revision, allocateRevision);
    return;
  }
  if (delta.scope === 'section') {
    const revised = delta.revised ? cloneElement(delta.revised) : undefined;
    const original = delta.original ? cloneElement(delta.original) : undefined;
    while (node.firstChild) node.removeChild(node.firstChild);
    if (revised) {
      for (const child of childElements(revised)) {
        if (child.localName !== 'sectPrChange') node.appendChild(cloneElement(child));
      }
    }
    const snapshot = comparisonSectionSnapshot(original, revised, node.ownerDocument!);
    // Without an original record, the revised input's own prior
    // w:sectPrChange is kept as written when its snapshot is exactly the one
    // the comparison would record (including the explicit old portrait
    // orientation of #1480), so its author and date survive (#1572).
    const priorRecord = revised && !(original && childElements(original).some((child) => child.localName === 'sectPrChange'))
      ? childElements(revised).find((child) => child.namespaceURI === W_NS && child.localName === 'sectPrChange')
      : undefined;
    const priorSnapshot = priorRecord && childElements(priorRecord).find((child) => child.namespaceURI === W_NS && child.localName === 'sectPr');
    if (priorRecord && priorSnapshot && canonicalElement(priorSnapshot) === canonicalElement(snapshot)) {
      node.appendChild(cloneElement(priorRecord));
      return;
    }
    const change = createPropertyChangeRecord(node.ownerDocument!, 'sectPrChange', revision.context, { id: revision.id }) as WmlElement;
    markComparisonRevision(change, revision);
    change.appendChild(snapshot);
    node.appendChild(change);
    return;
  }
  const live = delta.revised ? cloneElement(delta.revised) : undefined;
  const original = delta.original ? cloneElement(delta.original) : undefined;
  if (original && delta.scope === 'tableRow') {
    // `w:trPrChange` holds a `CT_TrPrBase`, which has no `w:ins` or `w:del`:
    // a pending row insertion or deletion is a revision of the row, not one
    // of its properties, and stays on the live `w:trPr` (#1400).
    for (const child of childElements(original)) {
      if (child.namespaceURI === W_NS && ['ins', 'del'].includes(child.localName)) original.removeChild(child);
    }
  }
  const expectedLocalName = live?.localName ?? original?.localName;
  let property = childElements(node).find((child) => child.localName === expectedLocalName);
  if (!property && (live || original)) {
    property = live ?? node.ownerDocument!.createElementNS(
      original!.namespaceURI,
      original!.tagName,
    ) as WmlElement;
    node.insertBefore(property, propertyInsertionPoint(node));
  }
  if (!property) return;
  while (property.firstChild) property.removeChild(property.firstChild);
  if (live) {
    while (live.firstChild) property.appendChild(live.firstChild);
  }
  if (delta.scope === 'tableCell' || delta.scope === 'tableRow') {
    resolveSingleRowOrCellRecord(property, original, CHANGE_ELEMENT_BY_SCOPE[delta.scope].slice(2) as 'tcPrChange' | 'trPrChange', revision);
    return;
  }
  // Only the run and paragraph-mark scopes reach this point, and both record
  // a `w:rPrChange`: every other scope returned above.
  const change = createPropertyChangeRecord(property.ownerDocument!, CHANGE_ELEMENT_BY_SCOPE[delta.scope].slice(2) as 'rPrChange', revision.context, { id: revision.id }) as WmlElement;
  markComparisonRevision(change, revision);
  // A property addition still needs a typed, empty old-value snapshot.  A
  // self-closing *PrChange element is ambiguous to consumers (and gives the
  // reject projector nothing to restore), whereas OOXML represents the
  // absent original value as an empty container of the corresponding type.
  change.appendChild(
    original ?? property.ownerDocument!.createElementNS(property.namespaceURI, property.tagName),
  );
  property.appendChild(change);
}

/**
 * Give a published `w:tcPr` or `w:trPr` exactly one change record, since
 * CT_TcPr and CT_TrPr admit one each. The record must turn the published
 * (revised) properties back into the original's reject projection: the
 * original's own record snapshot when it has one, else its live properties.
 *
 * - When the published properties already equal that projection, no record.
 * - When the revised input's prior record has exactly that snapshot, it is
 *   kept as written (author, date, ID), as #1566 does for `w:pPrChange`.
 * - Otherwise one comparison record holds the projection.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.36
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
 * @see https://github.com/UseJunior/safe-docx/issues/1572
 */
function resolveSingleRowOrCellRecord(
  property: WmlElement,
  original: WmlElement | undefined,
  changeLocalName: 'tcPrChange' | 'trPrChange',
  revision: ComparisonRevision,
): void {
  const isRecord = (child: Element): boolean => child.namespaceURI === W_NS && child.localName === changeLocalName;
  const priorRecord = childElements(property).find(isRecord);
  for (const record of childElements(property).filter(isRecord)) property.removeChild(record);
  const originalRecord = original ? childElements(original).find(isRecord) : undefined;
  const projectionSource = originalRecord
    ? childElements(originalRecord).find((child) => child.namespaceURI === W_NS && child.localName === property.localName)
    : original;
  const signature = (element: Element | null | undefined): string => element
    ? childElements(element as WmlElement).filter((child) => !isRecord(child)).map(canonicalElement).join('')
    : '';
  const projection = signature(projectionSource);
  if (signature(property) === projection) return;
  const priorSnapshot = priorRecord && childElements(priorRecord)
    .find((child) => child.namespaceURI === W_NS && child.localName === property.localName);
  if (priorRecord && signature(priorSnapshot) === projection) {
    property.appendChild(priorRecord);
    return;
  }
  const document = property.ownerDocument!;
  const change = createPropertyChangeRecord(document, changeLocalName, revision.context, { id: revision.id }) as WmlElement;
  markComparisonRevision(change, revision);
  const snapshot = document.createElementNS(property.namespaceURI, property.tagName) as WmlElement;
  if (projectionSource) {
    for (const child of childElements(projectionSource as WmlElement)) {
      if (!isRecord(child)) snapshot.appendChild(child.cloneNode(true));
    }
  }
  change.appendChild(snapshot);
  property.appendChild(change);
}

/**
 * Empty boundary paragraphs that carry the other side of a section-break
 * revision, keyed by the aligned paragraph they follow. Filled while a
 * paragraph's property delta is applied and drained by
 * {@link insertSectionBoundaryParagraphs} once the story is assembled.
 */
const sectionBoundaryParagraphs = new WeakMap<WmlElement, WmlElement>();

/** True when paragraph-mark run properties already hold a tracked break revision. */
function carriesParagraphMarkRevisionMarker(mark: WmlElement | null | undefined): boolean {
  return !!mark && childElements(mark).some((child) =>
    child.namespaceURI === W_NS && PARAGRAPH_MARK_REVISION_LOCALS.has(child.localName));
}

/**
 * The revised input's own pending property record (`w:pPrChange` or a
 * paragraph mark's `w:rPrChange`) when its old-value snapshot equals the
 * original's current properties, so that keeping it as written already makes
 * Reject All restore the original and Accept All give the revised
 * properties. Children named in `excluded` (nested records, the mark, the
 * section) are not part of the comparison. Equality is structural and
 * namespace-aware: attribute order and prefix spelling do not matter.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
 * @see https://github.com/UseJunior/safe-docx/issues/1566
 */
function revisedRecordRestoringOriginal(
  revisedProperties: WmlElement | null | undefined,
  originalProperties: WmlElement | null | undefined,
  changeLocalName: 'pPrChange' | 'rPrChange',
  snapshotLocalName: 'pPr' | 'rPr',
  excluded: ReadonlySet<string>,
): WmlElement | undefined {
  if (!revisedProperties) return undefined;
  const record = childElements(revisedProperties).find((child) => child.localName === changeLocalName);
  if (!record) return undefined;
  const snapshot = childElements(record).find((child) => child.localName === snapshotLocalName);
  const signature = (element: Element | null | undefined): string => element
    ? childElements(element as WmlElement).filter((child) => !excluded.has(child.localName)).map(canonicalElement).join('')
    : '';
  return signature(snapshot) === signature(originalProperties) ? record : undefined;
}

/** A namespace-aware canonical form of an element, independent of attribute order and prefixes. */
function canonicalElement(element: Element): string {
  const attributes = Array.from(element.attributes)
    .filter((attribute) => attribute.namespaceURI !== 'http://www.w3.org/2000/xmlns/' && attribute.name !== 'xmlns' && !attribute.name.startsWith('xmlns:'))
    .map((attribute) => `{${attribute.namespaceURI ?? ''}}${attribute.localName}=${JSON.stringify(attribute.value)}`)
    .sort();
  const children = Array.from(element.childNodes).map((child) =>
    child.nodeType === 1 ? canonicalElement(child as Element)
      : child.nodeType === 3 || child.nodeType === 4 ? JSON.stringify(child.nodeValue ?? '') : '').join('');
  return `<{${element.namespaceURI ?? ''}}${element.localName} ${attributes.join(' ')}>${children}</>`;
}

/** The `CT_PPrBase` children of a paragraph's properties, serialized for equality. */
function paragraphBaseSignature(properties: WmlElement | null | undefined): string {
  if (!properties) return '';
  const serializer = new XMLSerializer();
  return childElements(properties)
    .filter((child) => !['rPr', 'sectPr', 'pPrChange'].includes(child.localName))
    .map((child) => serializer.serializeToString(child))
    .join('');
}

/**
 * Build the empty paragraph that owns the original paragraph mark when an
 * aligned paragraph gains or loses its section break. It keeps the original
 * base properties and mark formatting, carries a deleted paragraph mark, and,
 * when the break was removed, the original full `w:sectPr` with its
 * header/footer references and any pending `w:sectPrChange`.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @conformance ECMA-376 edition 5, Part 1 § 17.6.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @see https://github.com/UseJunior/safe-docx/issues/1144
 * @see https://github.com/UseJunior/safe-docx/issues/1465
 */
function buildSectionBoundaryParagraph(
  owner: WmlElement,
  original: WmlElement | null,
  originalSection: WmlElement | null | undefined,
  revision: ComparisonRevision,
): WmlElement {
  const document = owner.ownerDocument!;
  const paragraph = document.createElementNS(W_NS, 'w:p') as WmlElement;
  const properties = document.createElementNS(W_NS, 'w:pPr') as WmlElement;
  const originalChildren = original ? childElements(original) : [];
  // Reject All merges the leading paragraph's content into this one. Readers
  // that keep the surviving mark's properties (ECMA-376 § 17.13.5.15,
  // Aspose.Words) then show these base properties, so they are the ones the
  // original rejects to: a pending w:pPrChange's snapshot when the original
  // has one (the record itself stays on the leading paragraph), otherwise its
  // base properties (#1493).
  const pendingRecord = originalChildren.find((child) => child.localName === 'pPrChange');
  const rejectedProperties = pendingRecord && childElements(pendingRecord).find((child) => child.localName === 'pPr');
  const baseChildren = pendingRecord ? (rejectedProperties ? childElements(rejectedProperties) : []) : originalChildren;
  for (const child of baseChildren) {
    if (!['rPr', 'sectPr', 'pPrChange'].includes(child.localName)) properties.appendChild(cloneElement(child));
  }
  const mark = document.createElementNS(W_NS, 'w:rPr') as WmlElement;
  const originalMark = originalChildren.find((child) => child.localName === 'rPr');
  // The paragraph mark's run properties follow the same rule: the surviving
  // mark shows them after Reject All, so a pending w:rPrChange contributes its
  // snapshot here while the record itself stays on the leading paragraph
  // (#1664).
  const pendingMarkRecord = originalMark && childElements(originalMark).find((child) => child.localName === 'rPrChange');
  const rejectedMark = pendingMarkRecord && childElements(pendingMarkRecord).find((child) => child.localName === 'rPr');
  const markChildren = pendingMarkRecord
    ? (rejectedMark ? childElements(rejectedMark) : []).filter((child) =>
      !REVISION_WRAPPER_ELEMENT_NAME_SET.has(child.localName))
    : originalMark ? childElements(originalMark) : [];
  for (const child of markChildren) {
    if (child.localName !== 'rPrChange') mark.appendChild(cloneElement(child));
  }
  // The break is still one section-property revision in the statistics, so
  // the mark carries no comparison-revision marker.
  const marker = createRevisionContainer(document, 'del', revision.context, { id: revision.id }) as WmlElement;
  placeParagraphMarkRevisionMarker(mark, marker, 'w:del');
  properties.appendChild(mark);
  // The original section's pending w:sectPrChange stays as written: it
  // already restores the section properties the original rejects to, and
  // this boundary paragraph is where that section survives Reject All (#1465).
  if (originalSection) properties.appendChild(cloneElement(originalSection));
  paragraph.appendChild(properties);
  return paragraph;
}

/**
 * Keep revised paragraph properties live and append the original CT_PPrBase
 * snapshot as the final child required by CT_PPr.
 *
 * A paragraph that gains or loses its section break is not a section-property
 * change: `w:sectPrChange` holds `CT_SectPrBase`, so it cannot restore the
 * removed section's header/footer references, and an added break restored
 * from an empty snapshot is still a live section. Record the break on the
 * paragraph mark instead, as Word does: this paragraph keeps the revised mark
 * (marked inserted, with the revised `w:sectPr` when the break was added) and
 * an empty boundary paragraph after it keeps the original mark (marked
 * deleted, with the original `w:sectPr` when the break was removed). Reject
 * All merges the content into the original mark; Accept All merges the empty
 * boundary away. `w:sectPrChange` remains for page-setup changes to a section
 * that exists on both sides.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 * @see https://github.com/UseJunior/safe-docx/issues/679
 * @see https://github.com/UseJunior/safe-docx/issues/1144
 */
function applyParagraphPropertyDelta(
  paragraph: WmlElement,
  original: WmlElement | null,
  revised: WmlElement | null,
  revision: ComparisonRevision,
  allocateRevision?: () => ComparisonRevision,
): void {
  const live = revised ? cloneElement(revised) : paragraph.ownerDocument!.createElementNS(W_NS, 'w:pPr') as WmlElement;
  for (const stale of childElements(live).filter((child) => child.localName === 'pPrChange')) live.removeChild(stale);
  const liveMark = childElements(live).find((child) => child.localName === 'rPr');
  const originalMark = original && childElements(original).find((child) => child.localName === 'rPr');
  const liveSection = childElements(live).find((child) => child.localName === 'sectPr');
  const originalSection = original && childElements(original).find((child) => child.localName === 'sectPr');
  // A mark that already carries a tracked break revision cannot take another.
  const splitsSectionBoundary = !!allocateRevision &&
    !liveSection !== !originalSection &&
    !carriesParagraphMarkRevisionMarker(liveMark) &&
    !carriesParagraphMarkRevisionMarker(originalMark);
  let mark = liveMark;
  const ensureMark = (): WmlElement => {
    if (mark) return mark;
    mark = paragraph.ownerDocument!.createElementNS(W_NS, 'w:rPr') as WmlElement;
    const boundary = childElements(live).find((child) => ['sectPr', 'pPrChange'].includes(child.localName));
    live.insertBefore(mark, boundary ?? null);
    return mark;
  };
  // One w:rPrChange per paragraph mark: the original's pending record, when
  // it has one, stays as written; the revised input's own record is dropped
  // (#1461).
  const priorOriginalMarkRecord = (originalMark && childElements(originalMark).find((child) => child.localName === 'rPrChange')) ?? undefined;
  const markSignature = (element: WmlElement | null | undefined): string => element
    ? childElements(element).filter((child) => child.localName !== 'rPrChange')
      .map((child) => new XMLSerializer().serializeToString(child)).join('')
    : '';
  const markChanged = markSignature(liveMark) !== markSignature(originalMark);
  // As for w:pPrChange below: a prior revised record whose snapshot is the
  // original mark formatting is kept as written (#1566).
  const originalMarkRecord = priorOriginalMarkRecord ??
    revisedRecordRestoringOriginal(liveMark, originalMark ?? null, 'rPrChange', 'rPr', new Set(['rPrChange']));
  if (markChanged || originalMarkRecord || (liveMark && childElements(liveMark).some((child) => child.localName === 'rPrChange'))) {
    placeSinglePropertyRevision(ensureMark(), 'rPrChange', originalMarkRecord, markChanged, () => {
      const snapshot = paragraph.ownerDocument!.createElementNS(W_NS, 'w:rPr') as WmlElement;
      if (originalMark) {
        for (const child of childElements(originalMark)) {
          if (child.localName !== 'rPrChange') snapshot.appendChild(cloneElement(child));
        }
      }
      const markChange = buildRPrChangeElement(snapshot, revision.context, { id: revision.id }) as WmlElement;
      markComparisonRevision(markChange, revision);
      return markChange;
    });
  }
  // A prior w:sectPrChange in the revised input is not this comparison's
  // revision; drop it whether or not a new one is recorded below.
  if (liveSection) {
    for (const stale of childElements(liveSection).filter((child) => child.localName === 'sectPrChange')) {
      liveSection.removeChild(stale);
    }
  }
  // Compare the `CT_SectPrBase` snapshots, not the raw elements: a section
  // that differs only in header/footer references has nothing for
  // `w:sectPrChange` to record (#944, #1100).
  const serialize = (element: WmlElement | null | undefined): string =>
    element ? new XMLSerializer().serializeToString(buildSectPrBaseSnapshot(element, paragraph.ownerDocument!)) : '';
  if (splitsSectionBoundary) {
    const markRevision = allocateRevision!();
    const marker = createRevisionContainer(paragraph.ownerDocument!, 'ins', markRevision.context, { id: markRevision.id }) as WmlElement;
    placeParagraphMarkRevisionMarker(ensureMark(), marker, 'w:ins');
    sectionBoundaryParagraphs.set(
      paragraph,
      buildSectionBoundaryParagraph(paragraph, original, originalSection, allocateRevision!()),
    );
  } else if (serialize(liveSection) !== serialize(originalSection)) {
    const section = liveSection ?? paragraph.ownerDocument!.createElementNS(W_NS, 'w:sectPr') as WmlElement;
    if (!liveSection) live.appendChild(section);
    const change = createPropertyChangeRecord(paragraph.ownerDocument!, 'sectPrChange', revision.context, { id: revision.id }) as WmlElement;
    markComparisonRevision(change, revision);
    change.appendChild(comparisonSectionSnapshot(originalSection, liveSection, paragraph.ownerDocument!));
    section.appendChild(change);
  }
  // The original's pending w:pPrChange, when it has one, is the paragraph's
  // one record: it already restores what the original rejects to (#1461).
  // With a split boundary, rejecting the inserted mark merges this
  // paragraph's content into the boundary paragraph and keeps the leading
  // (this) paragraph's base properties, so the original's record must stay
  // here, not on the boundary paragraph, even when the base properties are
  // unchanged (#1465). Without one, a comparison record is needed only for a
  // real base change.
  //
  // Without an original record, the revised input's own prior w:pPrChange is
  // kept as written (author, date, ID) when its old-value snapshot is exactly
  // the original's base properties: it then already turns the revised
  // properties back into the original ones, so re-authoring it as this
  // comparison's record would only lose its provenance (#1566). When the
  // snapshot differs, the comparison's record (old value = the original's
  // properties) is the paragraph's one record, because CT_PPr admits a single
  // w:pPrChange and Reject All must restore the original.
  const originalParagraphRecord = (original && childElements(original).find((child) => child.localName === 'pPrChange')) ?? undefined;
  const preservedParagraphRecord = originalParagraphRecord ??
    revisedRecordRestoringOriginal(revised, original, 'pPrChange', 'pPr', new Set(['rPr', 'sectPr', 'pPrChange']));
  if (!splitsSectionBoundary || preservedParagraphRecord ||
    paragraphBaseSignature(live) !== paragraphBaseSignature(original)) {
    placeSinglePropertyRevision(live, 'pPrChange', preservedParagraphRecord, true, () => {
      const pPrChange = createPropertyChangeRecord(paragraph.ownerDocument!, 'pPrChange', revision.context, { id: revision.id }) as WmlElement;
      markComparisonRevision(pPrChange, revision);
      const snapshot = paragraph.ownerDocument!.createElementNS(W_NS, 'w:pPr') as WmlElement;
      if (original) {
        for (const child of childElements(original)) {
          if (!['rPr', 'sectPr', 'pPrChange'].includes(child.localName)) snapshot.appendChild(cloneElement(child));
        }
      }
      pPrChange.appendChild(snapshot);
      return pPrChange;
    });
  }
  const current = childElements(paragraph).find((child) => child.localName === 'pPr');
  if (current) paragraph.replaceChild(live, current);
  else paragraph.insertBefore(live, paragraph.firstChild);
}

/**
 * Place each section-break boundary paragraph directly after the aligned
 * paragraph whose break changed.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1144
 */
function insertSectionBoundaryParagraphs(root: WmlElement): void {
  for (const paragraph of Array.from(root.getElementsByTagNameNS(W_NS, 'p')) as WmlElement[]) {
    const boundary = sectionBoundaryParagraphs.get(paragraph);
    if (!boundary || !paragraph.parentNode) continue;
    sectionBoundaryParagraphs.delete(paragraph);
    paragraph.parentNode.insertBefore(boundary, paragraph.nextSibling);
  }
}

/**
 * Move a deleted anchored drawing, such as a text box, behind the inserted
 * text that directly follows it.
 *
 * LibreOffice drops the drawing on Reject All when inserted text follows it in
 * the paragraph and a paragraph break there is inserted too, and a text box
 * takes its words along. Nothing that stays stands between the two, so Accept
 * All and Reject All give the same content in either order. The drawing does not
 * pass the text of another operation: an operation is found by its first and
 * last revision, and two must not overlap.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @see https://github.com/UseJunior/safe-docx/issues/2116
 */
function placeDeletedDrawingsBehindInsertedText(
  root: WmlElement,
  comparisonRevisionAttribute: string,
  operationProvenanceAttribute: string,
): void {
  const isOwn = (node: WmlElement | undefined, kind: 'ins' | 'del'): node is WmlElement =>
    node?.namespaceURI === W_NS && node.localName === kind && node.hasAttribute(comparisonRevisionAttribute);
  const holdsOnlyAnchoredDrawings = (deletion: WmlElement): boolean => childElements(deletion).every((run) =>
    run.localName === 'r' && childElements(run).every((part) =>
      part.localName === 'rPr' || part.getElementsByTagNameNS(WP_NS, 'anchor').length > 0));
  const holdsText = (insertion: WmlElement): boolean => childElements(insertion).some((run) =>
    childElements(run).some((part) => part.namespaceURI === W_NS && part.localName === 't'));
  const deletions = new Set(Array.from(root.getElementsByTagNameNS(WP_NS, 'anchor')).flatMap((anchor) => {
    for (let node = anchor.parentNode; node && node !== root; node = node.parentNode) {
      if (isOwn(node as WmlElement, 'del')) return [node as WmlElement];
    }
    return [];
  }));
  for (const deletion of deletions) {
    if (!holdsOnlyAnchoredDrawings(deletion)) continue;
    const next = (node: WmlElement): WmlElement | undefined => {
      let sibling = node.nextSibling;
      while (sibling && sibling.nodeType !== 1) sibling = sibling.nextSibling;
      return (sibling as WmlElement | null) ?? undefined;
    };
    const operation = deletion.getAttribute(operationProvenanceAttribute);
    let last: WmlElement | undefined;
    for (let node = next(deletion); isOwn(node, 'ins') && holdsText(node); node = next(node)) {
      if (node.getAttribute(operationProvenanceAttribute) !== operation) break;
      last = node;
    }
    if (last) last.parentNode!.insertBefore(deletion, last.nextSibling);
  }
}

/**
 * Remove comparison-authored content revisions that hold no content: a
 * `w:ins`/`w:del` whose runs carry nothing but `w:rPr` (#1150). Such a run
 * renders nothing and Accept and Reject give the same text with or without
 * it, but Word lists the wrapper as an empty revision and the range
 * statistics counted it (a one-word edit reported two deletions). Paragraph
 * mark and table row markers are not content revisions and stay.
 */
function dropContentFreeComparisonRevisions(root: WmlElement, comparisonRevisionAttribute: string): void {
  const wrappers = Array.from(root.getElementsByTagNameNS(W_NS, '*')).filter((element) =>
    (element.localName === 'ins' || element.localName === 'del')
    && element.getAttribute(comparisonRevisionAttribute) === '1'
    && !['rPr', 'trPr', 'tcPr'].includes((element.parentNode as Element | null)?.localName ?? ''));
  for (const wrapper of wrappers) {
    const children = childElements(wrapper as WmlElement);
    const contentFree = children.length > 0 && children.every((child) =>
      child.namespaceURI === W_NS && child.localName === 'r'
      && childElements(child).every((part) => part.localName === 'rPr'));
    if (contentFree) wrapper.parentNode?.removeChild(wrapper);
  }
}

function wrapPreserved(node: WmlElement, stack: readonly RevisionProvenance[]): WmlElement {
  let current = node;
  for (let index = stack.length - 1; index >= 0; index--) {
    const prior = stack[index]!;
    // A wrapper represented as the node itself is already present in the clone.
    if (current.tagName === prior.kind) continue;
    const wrapper = current.ownerDocument!.createElementNS(W_NS, prior.kind) as WmlElement;
    if (prior.id !== null) wrapper.setAttributeNS(W_NS, 'w:id', prior.id);
    if (prior.author !== null) wrapper.setAttributeNS(W_NS, 'w:author', prior.author);
    if (prior.date !== null) wrapper.setAttributeNS(W_NS, 'w:date', prior.date);
    wrapper.appendChild(current);
    current = wrapper;
  }
  return current;
}

function moveFor(node: TaggedNode, moves: readonly TaggedMoveRelation[]): TaggedMoveRelation | undefined {
  return moves.find((move) => move.source === node || move.destination === node);
}

/** The run a side-only node holds, when its content can be compared piece by piece. */
function refinableRun(node: TaggedNode, side: Side): WmlElement | undefined {
  const run = representative(node, side);
  return run && holdsOnlySelfContained(run) && revisionProvenance(run).length === 0 ? run : undefined;
}

const fragmentSource = new WeakMap<WmlElement, WmlElement>();

function setRunText(text: WmlElement, value: string): void {
  text.textContent = value;
  if (/^\s|\s$/u.test(value)) text.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
  else text.removeAttributeNS('http://www.w3.org/XML/1998/namespace', 'space');
}

/**
 * A copy of `run` holding only one piece of its content: `element`, `text` in
 * its place, or the white space it does not show, still not shown.
 */
function runFragment(run: WmlElement, piece: ContentPiece, text: string): WmlElement {
  const fragment = run.cloneNode(false) as WmlElement;
  fragmentSource.set(fragment, run);
  const properties = runProperties(run);
  if (properties) fragment.appendChild(cloneElement(properties));
  const content = piece.isText || piece.unshown ? piece.element.cloneNode(false) as WmlElement : cloneElement(piece.element);
  if (piece.isText) setRunText(content, text);
  if (piece.unshown) {
    content.textContent = piece.text;
    content.removeAttributeNS('http://www.w3.org/XML/1998/namespace', 'space');
  }
  fragment.appendChild(content);
  return fragment;
}

function emitCommonRun(
  original: WmlElement,
  piece: ContentPiece,
  text: string,
  allocateRevision: () => ComparisonRevision,
): WmlElement {
  const revised = piece.owner;
  const live = runFragment(revised, piece, text);
  if (runFormatting(original) !== runFormatting(revised)) {
    const before = runProperties(original);
    const after = runProperties(revised);
    const revision = allocateRevision();
    applyPropertyDelta(live, {
      tag: 'both', original, revised, children: [], opaque: true,
      propertyDelta: {
        scope: 'run',
        original: before,
        revised: after,
        changedProperties: getChangedPropertyNames(before, after),
      },
    }, revision);
    if (!revision.formatFragmentAttribute) {
      throw new Error('comparison revision has no format-fragment attribute for this serialization');
    }
    live.setAttribute(revision.formatFragmentAttribute, '1');
  }
  return live;
}

/**
 * Append a fragment. One cut from the same run as the fragment before it, and
 * written alike, goes back into that run, so content that stays together keeps
 * its run.
 *
 * Unchanged, `joinObjects` decides whether text also rejoins the tab, break or
 * other element beside it: the semantic grouping reads a run of text alone, so
 * beside a change they stay apart. In a tracked change, `joinRuns` puts
 * neighbouring runs of one kind into one wrapper.
 */
function appendFragment(
  emitted: WmlElement[],
  next: WmlElement,
  operationMarkName: string,
  { joinObjects, joinRuns }: { joinObjects: boolean; joinRuns: boolean },
): void {
  const previous = emitted[emitted.length - 1];
  const tracked = next.localName !== 'r';
  if (!previous || previous.localName !== next.localName ||
      previous.getAttribute(operationMarkName) !== next.getAttribute(operationMarkName)) {
    emitted.push(next);
    return;
  }
  const previousRun = tracked ? childElements(previous).at(-1)! : previous;
  const nextRun = tracked ? childElements(next)[0]! : next;
  const source = fragmentSource.get(previousRun);
  if (source && source === fragmentSource.get(nextRun) && runFormatting(previousRun) === runFormatting(nextRun)) {
    // A fragment holds one piece of content.
    const content = runContent(nextRun)[0]!;
    const last = childElements(previousRun).at(-1)!;
    // Text joins text, and white space that does not show stays apart from it.
    if (['t', 'delText'].includes(content.localName) && last.localName === content.localName &&
        joinShownText(last, content)) {
      // Marked preserved only where white space starts or ends it.
      setRunText(last, last.textContent ?? '');
      return;
    }
    if (tracked || joinObjects) {
      previousRun.appendChild(content);
      return;
    }
  }
  if (tracked && joinRuns) previous.appendChild(nextRun);
  else emitted.push(next);
}

/**
 * A side-only zero-width range boundary (bookmark or comment range) found
 * inside a run gap, positioned by the offset of the content on its own side.
 */
interface GapRangeMarker {
  side: 'original' | 'revised';
  offset: number;
  build: () => WmlElement;
}

const GAP_RANGE_MARKERS = new Set([
  'bookmarkStart', 'bookmarkEnd', 'commentRangeStart', 'commentRangeEnd',
]);

/**
 * True for a side-only node the run-gap refinement may step over: a range
 * boundary, or a run that carries only a comment reference mark. Neither
 * contributes text to either projection.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
 * @see https://github.com/UseJunior/safe-docx/issues/1022
 */
function isGapRangeMarker(node: TaggedNode): boolean {
  if (node.tag === 'both') return false;
  const element = representative(node, node.tag);
  if (!element || element.namespaceURI !== W_NS) return false;
  if (GAP_RANGE_MARKERS.has(element.localName)) return true;
  if (element.localName !== 'r' || revisionProvenance(element).length > 0) return false;
  const content = runContent(element);
  return content.length === 1 && content[0]!.localName === 'commentReference';
}

/**
 * The revised runs standing at `start`, when everything the two documents hold
 * there reads the same and only the division into runs differs. Nothing
 * changed, so they are written as they are. Unlike refinement, this takes
 * runs of any content: a field divided differently is still the same field.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
 * @see https://github.com/UseJunior/safe-docx/issues/1979
 */
function redividedRuns(
  siblings: readonly TaggedNode[],
  start: number,
  plan: PreservePlan,
  moves: readonly TaggedMoveRelation[],
): { runs: WmlElement[]; end: number } | undefined {
  const sideOnlyRun = (node: TaggedNode | undefined): node is Exclude<TaggedNode, { tag: 'both' }> =>
    node !== undefined && node.tag !== 'both' && node.node.namespaceURI === W_NS && node.node.localName === 'r' &&
    !moveFor(node, moves) &&
    plan.entries.get(node)![node.tag === 'original' ? 'originalStack' : 'revisedStack'].length === 0;
  // Decided once, where the stretch begins.
  if (!sideOnlyRun(siblings[start]) || sideOnlyRun(siblings[start - 1])) return undefined;
  const runs = { original: [] as WmlElement[], revised: [] as WmlElement[] };
  let end = start;
  for (let node = siblings[end]; sideOnlyRun(node); node = siblings[++end]) runs[node.tag].push(node.node);
  return JSON.stringify(runsReading(runs.original)) === JSON.stringify(runsReading(runs.revised))
    ? { runs: runs.revised.filter((run) => runContent(run).length > 0), end }
    : undefined;
}

const isNoteReference = ({ element }: ContentPiece): boolean =>
  ['footnoteReference', 'endnoteReference'].includes(element.localName);

/** A stretch of a gap's content that both documents hold, or only one does. */
interface GapStep {
  kind: 'common' | 'del' | 'ins';
  /** Where it starts among the content of each side. */
  original: number;
  revised: number;
  length: number;
}

/**
 * The tokens of a gap whose text is the same on both sides: text cut where
 * either side has a piece edge, each named by its place in the text. Aligned
 * by these, all the text is common, and at each place the tabs, breaks and
 * other elements both sides hold there are; the rest are deletions and
 * insertions (#1026).
 */
function tokensByPlace(side: readonly ContentPiece[], other: readonly ContentPiece[]): ContentToken[] {
  const placesOf = (pieces: readonly ContentPiece[]): number[] => {
    let place = 0;
    return pieces.map(({ isText, text }) => (place += isText ? text.length : 0) - (isText ? text.length : 0));
  };
  const cuts = [...new Set([...placesOf(side), ...placesOf(other)])].sort((a, b) => a - b);
  const places = placesOf(side);
  return side.flatMap((piece, index) => {
    const place = places[index]!;
    if (!piece.isText) return [{ value: `${place}:${objectValue(piece)}`, start: piece.start, length: 1, piece }];
    const inside = [place, ...cuts.filter((cut) => cut > place && cut < place + piece.length), place + piece.length];
    return inside.slice(0, -1).map((from, cut) => ({
      value: `${from}`, start: piece.start + from - place, length: inside[cut + 1]! - from, piece,
    }));
  });
}

/**
 * Align a gap's content from both documents into what is common and what only
 * one of them holds.
 *
 * Where the text differs, words decide. Among equally long alignments, one
 * that keeps the elements between the words wins, so a word that crosses an
 * unchanged tab is what moved (#1017), and one that pairs text of the same
 * formatting wins, so a space beside an inserted formatted word is not taken
 * for the differently formatted space already there (#743).
 *
 * A token whose formatting changed is common and carries a formatting
 * revision (#937), except where both documents hold text and a tab, break or
 * other element in one run and the text changed: there, only text whose
 * formatting agrees is common (#1017).
 */
function alignGap(
  original: readonly ContentPiece[],
  revised: readonly ContentPiece[],
  provenanceByRun: ReadonlyMap<WmlElement, readonly string[]>,
  bridgeSpaces: boolean,
): { steps: GapStep[]; bridged: boolean } {
  const textOf = (pieces: readonly ContentPiece[]): string => pieces.map(({ isText, text }) => isText ? text : '').join('');
  const sameText = textOf(original) === textOf(revised);
  // A token never mixes formatting or operation attribution (#1142).
  const divides = (left: ContentPiece, right: ContentPiece): boolean => left.owner !== right.owner && (
    runFormatting(left.owner) !== runFormatting(right.owner) ||
    JSON.stringify(provenanceByRun.get(left.owner) ?? []) !== JSON.stringify(provenanceByRun.get(right.owner) ?? []));
  const left = sameText ? tokensByPlace(original, revised) : contentTokens(original, divides);
  const right = sameText ? tokensByPlace(revised, original) : contentTokens(revised, divides);
  // An element beside text, not white space that does not show.
  const textLike = ({ isText, unshown }: ContentPiece): boolean => isText || unshown;
  const holdsMixedRun = (side: readonly ContentPiece[]): boolean => side.some((piece, index) =>
    index > 0 && side[index - 1]!.owner === piece.owner && textLike(side[index - 1]!) !== textLike(piece));
  const formattingAgrees = !sameText && holdsMixedRun(original) && holdsMixedRun(revised);
  const formatting = new Map([...left, ...right].map((token) => [token, runFormatting(token.piece.owner)]));
  // References to different notes stand in for each other when nothing better
  // aligns: a note replaced in place is then a deletion next to an insertion,
  // which its definitions are compared through (#979).
  const key = (token: ContentToken): string => isNoteReference(token.piece)
    ? token.value.replace(objectValue(token.piece), token.piece.element.localName)
    : formattingAgrees ? JSON.stringify([token.value, formatting.get(token)]) : token.value;
  const oneFormatting = new Set(formatting.values()).size === 1;
  const preference = (token: ContentToken): string | undefined =>
    !token.piece.isText ? token.value : oneFormatting ? undefined : formatting.get(token);
  const { matches: longest } = alignKeyedSequences(left.map(key), right.map(key), {
    original: left.map(preference), revised: right.map(preference),
  });
  // The readable bridges (#998) stay limited to gaps with one formatting, so
  // they never coalesce a deletion/insertion chain across a formatting change.
  const bridging = bridgeSpaces && oneFormatting;
  const matches = longest.filter((match, index) => {
    if (!bridging || !/^ +$/u.test(left[match.originalIndex]!.value)) return true;
    const previous = longest[index - 1] ?? { originalIndex: -1, revisedIndex: -1 };
    const next = longest[index + 1] ?? { originalIndex: left.length, revisedIndex: right.length };
    return !(match.originalIndex > previous.originalIndex + 1 && match.revisedIndex > previous.revisedIndex + 1 &&
      next.originalIndex > match.originalIndex + 1 && next.revisedIndex > match.revisedIndex + 1);
  });
  const steps: GapStep[] = [];
  const at = { original: 0, revised: 0 };
  const take = (kind: GapStep['kind'], { length }: ContentToken): void => {
    steps.push({ kind, ...at, length });
    if (kind !== 'ins') at.original += length;
    if (kind !== 'del') at.revised += length;
  };
  let i = 0;
  let j = 0;
  for (const match of [...matches, { originalIndex: left.length, revisedIndex: right.length }]) {
    while (i < match.originalIndex) take('del', left[i++]!);
    while (j < match.revisedIndex) take('ins', right[j++]!);
    const before = left[i++];
    const after = right[j++];
    if (!before || !after) break;
    if (before.value === after.value) take('common', before);
    else {
      take('del', before);
      take('ins', after);
    }
  }
  return { steps, bridged: matches.length < longest.length };
}

/**
 * Refine a gap between aligned siblings, holding runs of self-contained
 * content from both documents, into the content that is common and conforming
 * deletion/insertion wrappers around the rest. The content is aligned without
 * regard to how either side divides it into runs, so runs that were only
 * divided or joined yield no revision.
 *
 * The readable policy may deliberately place an identical U+0020 bridge in
 * both wrapper sides while retaining exact reject/accept projections.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @see https://github.com/UseJunior/safe-docx/issues/998
 * @see https://github.com/UseJunior/safe-docx/issues/1979
 */
function refineRunGap(
  originals: readonly WmlElement[],
  revised: readonly WmlElement[],
  allocateRevision: () => ComparisonRevision,
  provenanceByRun: ReadonlyMap<WmlElement, readonly string[]>,
  revisionGrouping: RevisionGroupingPolicy,
  operationMarkName: string,
  markers: readonly GapRangeMarker[] = [],
): WmlElement[] | undefined {
  if (originals.length === 0 || revised.length === 0) return undefined;
  const pieces = { original: contentPieces(originals), revised: contentPieces(revised) };
  const { steps, bridged } = alignGap(
    pieces.original, pieces.revised, provenanceByRun, revisionGrouping === 'readable-whitespace');
  const joining = {
    joinObjects: steps.every(({ kind }) => kind === 'common'),
    // The semantic grouping joins neighbouring insertions, or deletions, of
    // text alone; those holding other elements are joined here instead.
    joinRuns: bridged || (revisionGrouping !== 'token-minimal' &&
      [...pieces.original, ...pieces.revised].some(({ isText }) => !isText)),
  };
  const emitted: WmlElement[] = [];
  // Side-only range markers go at their exact offset on their own side, so
  // each projection keeps the boundary between the same characters.
  const pending = {
    original: markers.filter((marker) => marker.side === 'original'),
    revised: markers.filter((marker) => marker.side === 'revised'),
  };
  /** Whether what was written last takes nothing more: a marker, or a note reference's own wrapper. */
  let closed = false;
  const placeMarkers = (original: number, revisedAt: number): void => {
    for (const [side, at] of [['original', original], ['revised', revisedAt]] as const) {
      while (pending[side].length > 0 && pending[side][0]!.offset <= at) {
        emitted.push(pending[side].shift()!.build());
        closed = true;
      }
    }
  };
  // One character per position, so a stretch of text is a slice of its side.
  const flatten = (side: readonly ContentPiece[]): string => side.map(({ isText, text }) => isText ? text : '\0').join('');
  const flat = { original: flatten(pieces.original), revised: flatten(pieces.revised) };
  // Positions are asked for in order, so each side is read once.
  const reached = { original: 0, revised: 0 };
  const pieceAt = (side: Side, position: number): ContentPiece => {
    while (pieces[side][reached[side]]!.start + pieces[side][reached[side]]!.length <= position) reached[side]++;
    return pieces[side][reached[side]]!;
  };
  /** Where in `step` content is cut: at markers and, in common content, at the edges of both sides' pieces. */
  const cutsIn = (step: GapStep): number[] => {
    const offsets = (['original', 'revised'] as const)
      .filter((side) => step.kind !== (side === 'original' ? 'ins' : 'del'))
      .flatMap((side) => {
        const positions = pending[side].map(({ offset }) => offset);
        for (let index = reached[side]; step.kind === 'common' && index < pieces[side].length; index++) {
          const { start } = pieces[side][index]!;
          if (start >= step[side] + step.length) break;
          positions.push(start);
        }
        return positions.map((position) => position - step[side]);
      });
    return [...new Set([0, ...offsets.filter((offset) => offset > 0 && offset < step.length), step.length])]
      .sort((a, b) => a - b);
  };
  for (const step of steps) {
    const side = step.kind === 'del' ? 'original' : 'revised';
    // A changed token is one fragment, in the formatting its runs share.
    const first = pieceAt(side, step[side]);
    const provenance = provenanceByRun.get(first.owner) ?? [];
    const cuts = cutsIn(step);
    cuts.slice(0, -1).forEach((from, index) => {
      placeMarkers(step.original + (step.kind === 'ins' ? 0 : from), step.revised + (step.kind === 'del' ? 0 : from));
      const text = flat[side].slice(step[side] + from, step[side] + cuts[index + 1]!);
      const next = step.kind === 'common'
        ? emitCommonRun(pieceAt('original', step.original + from).owner, pieceAt('revised', step.revised + from), text, allocateRevision)
        : wrapRevision(runFragment(first.owner, first, text), step.kind, allocateRevision(), provenance);
      const apart = step.kind !== 'common' && isNoteReference(first);
      if (closed || apart) emitted.push(next);
      else appendFragment(emitted, next, operationMarkName, joining);
      closed = apart;
    });
  }
  placeMarkers(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
  return emitted;
}

/**
 * Emit a tracked-move range boundary with the attributes admitted by its type.
 * Starts carry the shared pairing name and revision attribution; ends carry
 * only the range identity inherited from `CT_MarkupRange`.
 * Both are built by docx-core's revision builders (`createMoveRangeStart`,
 * `createRevisionRangeEnd`) with the range id the move relation holds.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
 * @see https://github.com/UseJunior/safe-docx/issues/941
 */
function moveMarker(
  owner: Document,
  relation: TaggedMoveRelation,
  direction: 'From' | 'To',
  boundary: 'Start' | 'End',
  attribution: Omit<ComparisonRevision, 'id'>,
): WmlElement {
  const id = direction === 'From' ? relation.sourceRangeId : relation.destinationRangeId;
  return boundary === 'Start'
    ? createMoveRangeStart(owner, `move${direction}RangeStart`, relation.name, attribution.context, { id }) as WmlElement
    : createRevisionRangeEnd(owner, `move${direction}RangeEnd`, id) as WmlElement;
}

function renumberOriginalBookmarkRanges(
  root: WmlElement,
  replacements: Map<string, string>,
  allocateBookmarkId: () => number,
): void {
  const boundaries = [
    ...(root.localName === 'bookmarkStart' || root.localName === 'bookmarkEnd' ? [root] : []),
    ...Array.from(root.getElementsByTagNameNS(W_NS, 'bookmarkStart')),
    ...Array.from(root.getElementsByTagNameNS(W_NS, 'bookmarkEnd')),
  ];
  for (const boundary of boundaries) {
    const id = boundary.getAttributeNS(W_NS, 'id');
    if (!id) continue;
    const replacement = replacements.get(id) ?? String(allocateBookmarkId());
    replacements.set(id, replacement);
    boundary.setAttributeNS(W_NS, 'w:id', replacement);
  }
}

function splitSharedBookmarkBoundaries(
  base: WmlElement,
  original: WmlElement,
  splitBookmarkIds: ReadonlySet<string>,
  originalBookmarkIds: Map<string, string>,
  allocateBookmarkId: () => number,
  allocateRevision: () => ComparisonRevision,
): void {
  for (const tag of ['bookmarkStart', 'bookmarkEnd'] as const) {
    const originalById = new Map(childElements(original)
      .filter((boundary) => boundary.namespaceURI === W_NS && boundary.localName === tag)
      .map((boundary) => [boundary.getAttributeNS(W_NS, 'id'), boundary] as const)
      .filter((entry): entry is [string, Element] => entry[0] !== null));
    for (const revisedBoundary of childElements(base)
      .filter((boundary) => boundary.namespaceURI === W_NS && boundary.localName === tag)) {
      const id = revisedBoundary.getAttributeNS(W_NS, 'id');
      const originalBoundary = id ? originalById.get(id) : undefined;
      if (!id || !splitBookmarkIds.has(id) || !originalBoundary || !revisedBoundary.parentNode) continue;
      const originalClone = cloneElement(originalBoundary as WmlElement);
      const revisedClone = cloneElement(revisedBoundary as WmlElement);
      renumberOriginalBookmarkRanges(originalClone, originalBookmarkIds, allocateBookmarkId);
      const parent = revisedBoundary.parentNode;
      parent.insertBefore(wrapRevision(originalClone, 'del', allocateRevision()), revisedBoundary);
      parent.replaceChild(wrapRevision(revisedClone, 'ins', allocateRevision()), revisedBoundary);
    }
  }
}

function splitCrossParagraphBookmarkCounterparts(
  root: WmlElement,
  originalBookmarkIds: ReadonlyMap<string, string>,
  allocateRevision: () => ComparisonRevision,
): void {
  const markers = (tag: 'bookmarkStart' | 'bookmarkEnd', id: string): Element[] => [
    ...(root.localName === tag && root.getAttributeNS(W_NS, 'id') === id ? [root] : []),
    ...Array.from(root.getElementsByTagNameNS(W_NS, tag))
      .filter((marker) => marker.getAttributeNS(W_NS, 'id') === id),
  ];
  const split = (marker: Element, replacementId: string): void => {
    const parent = marker.parentNode;
    if (!parent) return;
    const originalClone = cloneElement(marker as WmlElement);
    originalClone.setAttributeNS(W_NS, 'w:id', replacementId);
    const revisedClone = cloneElement(marker as WmlElement);
    parent.insertBefore(wrapRevision(originalClone, 'del', allocateRevision()), marker);
    parent.replaceChild(wrapRevision(revisedClone, 'ins', allocateRevision()), marker);
  };
  for (const [sourceId, replacementId] of originalBookmarkIds) {
    const replacementStarts = markers('bookmarkStart', replacementId);
    const replacementEnds = markers('bookmarkEnd', replacementId);
    if (replacementStarts.length === 0 && replacementEnds.length > 0) {
      const sharedStart = markers('bookmarkStart', sourceId)[0];
      if (sharedStart) split(sharedStart, replacementId);
    } else if (replacementEnds.length === 0 && replacementStarts.length > 0) {
      const sharedEnd = markers('bookmarkEnd', sourceId)[0];
      if (sharedEnd) split(sharedEnd, replacementId);
    }
  }
}

/**
 * The fields in which LibreOffice joins a deleted and an inserted result into
 * one untracked text, page numbers excepted. Word keeps a changed result of
 * any field inside the field, and page numbers change without an edit, so
 * PAGE, NUMPAGES and PAGEREF keep Word's form (#854).
 */
const REPLACED_WHOLE = /^(?:=|(?:REF|SEQ|DOCPROPERTY|MERGEFIELD)(?=\s|$))/iu;

/**
 * Whether two field results differ and share no word, as "9.1.3" and "7.1.3"
 * do. Then the whole field can be replaced: the reader sees the same words
 * struck and added. LibreOffice needs that form, because it joins a deleted
 * and an inserted number inside one field into one untracked text. A longer
 * result that keeps a word is still tracked inside the field, so that no
 * unchanged word is struck.
 */
function resultKeepsNoWord(original: readonly WmlElement[], revised: readonly WmlElement[]): boolean {
  // Notes, comments and pictures in a result keep their own tracking.
  const holdsOnlyText = (run: WmlElement): boolean => runContent(run).every(({ namespaceURI, localName }) =>
    namespaceURI === W_NS && ['t', 'instrText', 'fldChar'].includes(localName));
  if (![...original, ...revised].every(holdsOnlyText) || contentString(original) === contentString(revised)) return false;
  const words = (runs: readonly WmlElement[]): string[] => contentTokens(contentPieces(runs))
    .map(({ value }) => value).filter((value) => /[\p{L}\p{N}]/u.test(value));
  const before = new Set(words(original));
  return !words(revised).some((word) => before.has(word));
}

/** The named operation of each change in `nodes`, or undefined for a change that has none. */
function operationsOfChanges(nodes: readonly TaggedNode[]): Set<string | undefined> {
  return new Set(nodes.flatMap((node): Array<string | undefined> => {
    if (node.tag !== 'both') return node.operationProvenance?.length ? [...node.operationProvenance] : [undefined];
    return [...(node.propertyDelta ? [undefined] : []), ...operationsOfChanges(node.children)];
  }));
}

/**
 * Emit a changed field as the whole old field deleted and the whole new one
 * inserted: when its code or field characters changed, or when its result
 * did and keeps no word (`resultKeepsNoWord`).
 *
 * For a changed result alone, the field stays when a run at its edge also
 * holds text outside it, or when its changes do not all belong to one named
 * operation or all to none. Only the kinds in `REPLACED_WHOLE` take this form,
 * and only without a field inside: that one is looked at by itself.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @see https://github.com/UseJunior/safe-docx/issues/2116
 */
function emitAtomicChangedField(
  children: readonly TaggedNode[],
  start: number,
  plan: PreservePlan,
  allocateRevision: () => ComparisonRevision,
): { emitted: WmlElement[]; end: number } | undefined {
  const originals: WmlElement[] = [];
  const revised: WmlElement[] = [];
  const instructions = { original: [] as string[], revised: [] as string[] };
  const controls = { original: [] as string[], revised: [] as string[] };
  let depth = 0;
  let sawBegin = false;
  let sawSeparate = false;
  let sawEnd = false;
  let cursor = start;
  /** Where the result starts on each side: at the run of its separator. */
  const result = { original: 0, revised: 0 };
  let dividedOtherwise = false;
  let holdsField = false;
  while (cursor < children.length) {
    const oldNode = children[cursor]!;
    const paired = oldNode.tag === 'both' ? oldNode : children[cursor + 1];
    if (oldNode.tag !== 'both' && (oldNode.tag !== 'original' || paired?.tag !== 'revised')) {
      // Code or result text that the other document divides into other runs, or lacks.
      const run = oldNode.node;
      const entry = plan.entries.get(oldNode);
      const content = run.localName === 'r' ? runContent(run) : [];
      const holdsCode = content.length > 0 && content.every(({ localName }) => localName === WML.INSTR_TEXT.localName);
      if (cursor === start || !(holdsCode || (sawSeparate && holdsOnlySelfContained(run))) ||
          (oldNode.tag === 'original' ? entry?.originalStack : entry?.revisedStack)?.length) break;
      (oldNode.tag === 'original' ? originals : revised).push(run);
      if (holdsCode) instructions[oldNode.tag].push(run.textContent ?? '');
      dividedOtherwise = true;
      cursor++;
      continue;
    }
    const oldRun = representative(oldNode, 'original');
    const newRun = representative(paired!, 'revised');
    if (
      plan.entries.get(oldNode)?.originalStack.length ||
      plan.entries.get(paired!)?.revisedStack.length
    ) break;
    if (!oldRun || !newRun || oldRun.localName !== 'r' || newRun.localName !== 'r') break;
    const fieldTypes = (run: WmlElement): string[] => Array.from(
      run.getElementsByTagNameNS(W_NS, WML.FLD_CHAR.localName),
      (field) => field.getAttributeNS(W_NS, 'fldCharType') ?? field.getAttribute('w:fldCharType') ?? '',
    );
    const oldTypes = fieldTypes(oldRun);
    const newTypes = fieldTypes(newRun);
    if (oldTypes.join('|') !== newTypes.join('|')) break;
    if (cursor === start && oldTypes[0] !== 'begin') break;
    appendAll(instructions.original, Array.from(
      oldRun.getElementsByTagNameNS(W_NS, WML.INSTR_TEXT.localName),
      (instruction) => instruction.textContent ?? '',
    ));
    appendAll(instructions.revised, Array.from(
      newRun.getElementsByTagNameNS(W_NS, WML.INSTR_TEXT.localName),
      (instruction) => instruction.textContent ?? '',
    ));
    appendAll(controls.original, Array.from(
      oldRun.getElementsByTagNameNS(W_NS, WML.FLD_CHAR.localName),
      (field) => new XMLSerializer().serializeToString(field),
    ));
    appendAll(controls.revised, Array.from(
      newRun.getElementsByTagNameNS(W_NS, WML.FLD_CHAR.localName),
      (field) => new XMLSerializer().serializeToString(field),
    ));
    originals.push(oldRun);
    revised.push(newRun);
    for (const type of oldTypes) {
      if (type === 'begin') {
        depth++;
        sawBegin = true;
        holdsField ||= depth > 1;
      } else if (type === 'separate' && depth === 1) {
        sawSeparate = true;
        result.original = originals.length - 1;
        result.revised = revised.length - 1;
      } else if (type === 'end') {
        depth--;
        if (depth < 0) return undefined;
        if (depth === 0) sawEnd = true;
      }
    }
    cursor += oldNode.tag === 'both' ? 1 : 2;
    if (sawEnd) break;
  }
  if (!sawBegin || !sawSeparate || !sawEnd || depth !== 0) return undefined;
  const oldInstruction = instructions.original.join('').trim().replace(/\s+/gu, ' ');
  const newInstruction = instructions.revised.join('').trim().replace(/\s+/gu, ' ');
  const controlsDiffer = controls.original.join('|') !== controls.revised.join('|');
  if (!oldInstruction || !newInstruction) return undefined;
  const onlyResultDiffers = oldInstruction === newInstruction && !controlsDiffer;
  let operation: string | undefined;
  if (onlyResultDiffers || dividedOtherwise) {
    if (holdsField || !REPLACED_WHOLE.test(oldInstruction) || !REPLACED_WHOLE.test(newInstruction)) return undefined;
    const sides = [originals, revised];
    if (sides.some((runs) => runContent(runs[0]!)[0]?.localName !== WML.FLD_CHAR.localName ||
        runContent(runs.at(-1)!).at(-1)?.localName !== WML.FLD_CHAR.localName)) return undefined;
    if (!resultKeepsNoWord(originals.slice(result.original), revised.slice(result.revised))) return undefined;
    const named = operationsOfChanges(children.slice(start, cursor));
    if (named.size > 1) return undefined;
    [operation] = named;
  }

  const operationIds = operation ? [operation] : [];
  const oldWrapper = wrapRevision(cloneElement(originals[0]!), 'del', allocateRevision(), operationIds);
  const newWrapper = wrapRevision(cloneElement(revised[0]!), 'ins', allocateRevision(), operationIds);
  for (const run of originals.slice(1)) oldWrapper.appendChild(cloneElement(run));
  for (const run of revised.slice(1)) newWrapper.appendChild(cloneElement(run));
  convertDeletedText(oldWrapper);
  return { emitted: [oldWrapper, newWrapper], end: cursor };
}

function emitAtomicSideOnlyField(
  children: readonly TaggedNode[],
  start: number,
  plan: PreservePlan,
  allocateRevision: () => ComparisonRevision,
): { emitted: WmlElement; end: number } | undefined {
  const side = children[start]?.tag;
  if (side !== 'original' && side !== 'revised') return undefined;
  const runs: WmlElement[] = [];
  let depth = 0;
  let sawBegin = false;
  let sawSeparate = false;
  let sawEnd = false;
  let cursor = start;
  for (; cursor < children.length && children[cursor]!.tag === side; cursor++) {
    const child = children[cursor]!;
    const entry = plan.entries.get(child);
    if ((side === 'original' ? entry?.originalStack : entry?.revisedStack)?.length) break;
    const run = representative(child, side);
    if (!run || run.localName !== 'r') break;
    const types = Array.from(
      run.getElementsByTagNameNS(W_NS, WML.FLD_CHAR.localName),
      (field) => field.getAttributeNS(W_NS, 'fldCharType') ?? field.getAttribute('w:fldCharType') ?? '',
    );
    if (cursor === start && types[0] !== 'begin') break;
    runs.push(run);
    for (const type of types) {
      if (type === 'begin') { depth++; sawBegin = true; }
      else if (type === 'separate' && depth === 1) sawSeparate = true;
      else if (type === 'end') {
        depth--;
        if (depth < 0) return undefined;
        if (depth === 0) sawEnd = true;
      }
    }
    if (sawEnd) { cursor++; break; }
  }
  if (!sawBegin || !sawSeparate || !sawEnd || depth !== 0) return undefined;
  const wrapper = wrapRevision(
    cloneElement(runs[0]!),
    side === 'original' ? 'del' : 'ins',
    allocateRevision(),
  );
  for (const run of runs.slice(1)) wrapper.appendChild(cloneElement(run));
  if (side === 'original') convertDeletedText(wrapper);
  return { emitted: wrapper, end: cursor };
}

/**
 * Emit a paragraph split or merge as its aligned parts. Each part is an
 * ordinary aligned paragraph, so unchanged text stays live; only the marks
 * between parts change: inserted for a split, deleted for a merge. Revised
 * paragraph properties stay live with a `w:pPrChange` to the original ones,
 * as for any aligned paragraph.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 * @see https://github.com/UseJunior/safe-docx/issues/873
 */
function emitParagraphJoin(
  join: ParagraphJoin,
  emitPart: (part: TaggedNode) => WmlElement,
  allocateRevision: () => ComparisonRevision,
): WmlElement[] {
  const paragraphs = join.parts.map(emitPart);
  paragraphs.slice(0, -1).forEach((paragraph) => markParagraphMarkRevision(
    paragraph,
    join.kind === 'split' ? 'ins' : 'del',
    allocateRevision(),
  ));
  return paragraphs;
}

function emitNode(
  node: TaggedNode,
  plan: PreservePlan,
  bothSide: Side = 'revised',
  moves: readonly TaggedMoveRelation[] = [],
  allocateRevision: () => ComparisonRevision,
  allocateBookmarkId: () => number,
  originalBookmarkIds: Map<string, string>,
  splitBookmarkIds: ReadonlySet<string>,
  revisionGrouping: RevisionGroupingPolicy,
  containerRanges: ContainerRangeRecords,
  setAside: SetAsideMarkerRecords,
): WmlElement {
  const nodeRevision = allocateRevision();
  const base = cloneElement(representative(node, node.tag === 'original' ? 'original' : node.tag === 'revised' ? 'revised' : bothSide)!);
  if (!node.opaque && node.children.length > 0) {
    // Only WordprocessingML containers: an Office Math run (m:r) shares the
    // local name `r` but keeps its own m:rPr before w:rPr (shared-math.xsd
    // CT_R), so it is emitted as it stands.
    const directPropertyTag = base.namespaceURI === W_NS ? DIRECT_PROPERTY_BY_CONTAINER[base.localName] : undefined;
    const retainedProperty = directPropertyTag
      ? childElements(base).find((child) => child.tagName === directPropertyTag)
      : undefined;
    const emitted: WmlElement[] = retainedProperty ? [retainedProperty] : [];
    const propertyTag = node.tag === 'both' && node.propertyDelta
      ? PROPERTY_SCOPE_ELEMENT[node.propertyDelta.scope]
      : directPropertyTag;
    const tableLevelRecords: TableLevelRecordFactory = {
      comparison: (localName, document) => {
        const revision = allocateRevision();
        if (localName === 'tblGridChange') {
          // CT_TblGridChange extends CT_Markup, not CT_TrackChange: it
          // carries `w:id` only, so it has its own docx-core builder and no
          // author, date or comparison mark.
          return createTableGridChangeRecord(document, revision.context, { id: revision.id }) as WmlElement;
        }
        const change = createPropertyChangeRecord(document, localName, revision.context, { id: revision.id }) as WmlElement;
        markComparisonRevision(change, revision);
        return change;
      },
      rowPropertiesChange: (rowProperties) => {
        const revision = allocateRevision();
        const change = buildTrPrChangeElement(rowProperties, revision.context, { id: revision.id }) as WmlElement;
        markComparisonRevision(change, revision);
        return change;
      },
      freshId: () => allocateRevision().id,
    };
    const publishedTableLevel = new Set<string>();
    let tablePropertiesRecord: 'none' | 'unchanged' | 'preserved' | 'comparison' = 'none';
    let tableGridRecord: typeof tablePropertiesRecord | 'unchanged' | 'preserved' | 'comparison' = 'none';
    // Save markers never stand between siblings that are written together.
    // Those not set aside with a paragraph (between blocks, or inside an
    // input's own revision) are written live in place; the original's go.
    const siblings: TaggedNode[] = [];
    const liveMarkers: Array<{ before: number; marker: WmlElement }> = [];
    for (const child of node.children) {
      const element = representative(child, child.tag === 'original' ? 'original' : 'revised')!;
      if (!isWordSaveMarker(element)) siblings.push(child);
      else if (child.tag !== 'original' && !setAsideParagraph(element)) {
        liveMarkers.push({ before: siblings.length, marker: element });
      }
    }
    const writeMarkersBefore = (index: number): void => {
      while (liveMarkers.length > 0 && liveMarkers[0]!.before <= index) {
        emitted.push(cloneElement(liveMarkers.shift()!.marker));
      }
    };
    for (let index = 0; index < siblings.length; index++) {
      writeMarkersBefore(index);
      const child = siblings[index]!;
      const childElement = representative(child, child.tag === 'original' ? 'original' : 'revised');
      if (node.tag === 'both' && isTableLevelPropertyElement(childElement)) {
        // w:tblPr, w:tblGrid and w:tblPrEx take no w:ins/w:del among their
        // children. Publish each once, at its first position, from the two
        // sides' elements, with its own revision record when needed (#1399).
        const localName = childElement!.localName as TableLevelProperty;
        if (publishedTableLevel.has(localName)) continue;
        publishedTableLevel.add(localName);
        const allowComparisonRecord = localName === 'tblPr'
          ? node.propertyDelta?.scope === 'table'
          : localName === 'tblGrid' ? !!node.gridDelta
          : localName === 'tblPrEx' && !!node.rowExceptionsDelta;
        const resolution = resolveTableLevelProperty(
          tableLevelPropertyOf(node.original, localName),
          tableLevelPropertyOf(node.revised, localName),
          localName,
          base.ownerDocument!,
          tableLevelRecords,
          allowComparisonRecord,
        );
        if (localName === 'tblPr') tablePropertiesRecord = resolution.record;
        if (localName === 'tblGrid') tableGridRecord = resolution.record;
        if (resolution.element) emitted.push(resolution.element);
        continue;
      }
      if (propertyTag && childElement?.tagName === propertyTag) {
        continue;
      }
      if (child.tag !== 'both' && child.paragraphJoin) {
        if (child.paragraphJoin.members[0] === child) {
          appendAll(emitted, emitParagraphJoin(child.paragraphJoin, (part) => emitNode(
            part, plan, 'revised', moves, allocateRevision, allocateBookmarkId,
            originalBookmarkIds, splitBookmarkIds, revisionGrouping, containerRanges, setAside,
          ), allocateRevision));
        }
        continue;
      }
      if (
        childElement?.namespaceURI === W_NS &&
        childElement.localName === 'sectPr' &&
        child.tag !== 'both'
      ) {
        // A body-level final section property cannot sit inside w:ins/w:del.
        // Keep the revised-base section live and report the topology/property
        // delta through unrepresentedChanges. Aligned section properties use
        // the native w:sectPrChange path in applyPropertyDelta instead.
        if (child.tag === 'revised') emitted.push(cloneElement(childElement));
        continue;
      }
      if (
        childElement?.namespaceURI === W_NS &&
        ['sdtPr', 'sdtEndPr', 'customXmlPr'].includes(childElement.localName) &&
        child.tag !== 'both'
      ) {
        // CT_SdtBlock/CT_SdtRun carry w:sdtPr (and CT_CustomXml* their
        // w:customXmlPr) outside any revision particle, so a side-only
        // property element cannot be wrapped. Keep the revised properties
        // live; the difference is reported through unrepresentedChanges
        // (#1095, #1102).
        if (child.tag === 'revised') emitted.push(cloneElement(childElement));
        continue;
      }
      if (
        child.tag === 'both' &&
        (childElement?.localName === 'bookmarkStart' || childElement?.localName === 'bookmarkEnd')
      ) {
        const originalBoundary = representative(child, 'original')!;
        const revisedBoundary = representative(child, 'revised')!;
        const originalId = originalBoundary.getAttributeNS(W_NS, 'id');
        if (originalId && splitBookmarkIds.has(originalId)) {
          const originalClone = cloneElement(originalBoundary);
          renumberOriginalBookmarkRanges(originalClone, originalBookmarkIds, allocateBookmarkId);
          const entry = plan.entries.get(child)!;
          emitted.push(wrapPreserved(
            wrapRevision(originalClone, 'del', allocateRevision()),
            entry.originalStack,
          ));
          emitted.push(wrapPreserved(
            wrapRevision(cloneElement(revisedBoundary), 'ins', allocateRevision()),
            entry.revisedStack,
          ));
          continue;
        }
      }
      const redivided = redividedRuns(siblings, index, plan, moves);
      if (redivided) {
        appendAll(emitted, redivided.runs.map(cloneElement));
        index = redivided.end - 1;
        continue;
      }
      const atomicField = emitAtomicChangedField(siblings, index, plan, allocateRevision);
      if (atomicField) {
        appendAll(emitted, atomicField.emitted);
        index = atomicField.end - 1;
        continue;
      }
      const sideOnlyField = emitAtomicSideOnlyField(siblings, index, plan, allocateRevision);
      if (sideOnlyField) {
        emitted.push(sideOnlyField.emitted);
        index = sideOnlyField.end - 1;
        continue;
      }
      if (child.tag === 'original' || child.tag === 'revised') {
        let refinedGap = false;
        // First try a gap that steps over side-only bookmark and comment range
        // boundaries (#1022); without them, alignment stops at the boundary and
        // unchanged text after it is deleted and re-inserted. Fall back to the
        // boundary-delimited gap when that refinement is not possible.
        for (const spanMarkers of [true, false]) {
          let end = index;
          let lastRunEnd = index;
          const originals: WmlElement[] = [];
          const revisions: WmlElement[] = [];
          const provenanceByRun = new Map<WmlElement, readonly string[]>();
          const markers: Array<GapRangeMarker & { index: number }> = [];
          const contentLength = { original: 0, revised: 0 };
          while (end < siblings.length) {
            const candidate = siblings[end]!;
            if (candidate.tag === 'both' || moveFor(candidate, moves)) break;
            const run = refinableRun(candidate, candidate.tag);
            if (!run) {
              if (!spanMarkers || !isGapRangeMarker(candidate)) break;
              markers.push({
                index: end,
                side: candidate.tag,
                offset: contentLength[candidate.tag],
                build: () => emitNode(candidate, plan, 'revised', moves, allocateRevision, allocateBookmarkId, originalBookmarkIds, splitBookmarkIds, revisionGrouping, containerRanges, setAside),
              });
              end++;
              continue;
            }
            (candidate.tag === 'original' ? originals : revisions).push(run);
            provenanceByRun.set(run, operationProvenance(candidate));
            contentLength[candidate.tag] += contentPieces([run]).reduce((sum, { length }) => sum + length, 0);
            end++;
            lastRunEnd = end;
          }
          // Trailing boundaries stay with the ordinary emission path.
          end = lastRunEnd;
          const spanned = markers.filter((marker) => marker.index < end);
          if (spanMarkers && (spanned.length === 0 || originals.length === 0 || revisions.length === 0)) continue;
          if (end > index + 1) {
            const refined = refineRunGap(
              originals,
              revisions,
              allocateRevision,
              provenanceByRun,
              revisionGrouping,
              operationAttribute(plan),
              spanned,
            );
            if (refined) {
              appendAll(emitted, refined);
              index = end - 1;
              refinedGap = true;
              break;
            }
          }
        }
        if (refinedGap) continue;
      }
      const relation = moveFor(child, moves);
      if (relation) {
        const direction = relation.source === child ? 'From' : 'To';
        emitted.push(moveMarker(base.ownerDocument!, relation, direction, 'Start', plan.comparison));
        emitted.push(emitNode(child, plan, 'revised', moves, allocateRevision, allocateBookmarkId, originalBookmarkIds, splitBookmarkIds, revisionGrouping, containerRanges, setAside));
        emitted.push(moveMarker(base.ownerDocument!, relation, direction, 'End', plan.comparison));
      } else emitted.push(emitNode(child, plan, 'revised', moves, allocateRevision, allocateBookmarkId, originalBookmarkIds, splitBookmarkIds, revisionGrouping, containerRanges, setAside));
    }
    writeMarkersBefore(siblings.length);
    replaceElementChildren(base, tableChildrenInSchemaOrder(base, rowChildrenInSchemaOrder(base, emitted)));
    if (tableGridRecord === 'comparison' || tableGridRecord === 'preserved') {
      addGridRevisionCompanions(base, tableLevelRecords);
    } else if (tablePropertiesRecord === 'comparison' || tablePropertiesRecord === 'preserved') {
      addRowExceptionRevisionCompanions(base, tableLevelRecords);
    }
  }
  if (node.tag === 'both' && base.namespaceURI === W_NS && base.localName === 'p') {
    setAside.set(base, setAsideMarkers(node.revised));
  }
  if (node.tag === 'both') {
    splitSharedBookmarkBoundaries(
      base,
      node.original,
      splitBookmarkIds,
      originalBookmarkIds,
      allocateBookmarkId,
      allocateRevision,
    );
  }
  if (node.tag === 'both' && node.opaque && base.namespaceURI === W_NS && base.localName === 'sectPr') {
    // An aligned section is published whole from the revised side (#1100).
    // A prior w:sectPrChange in that input is not this comparison's revision
    // and would be reverted by Reject All; drop it as the delta path does,
    // unless the original carries the same record: then Reject All of the
    // original reverts it too, and it is preserved like any prior revision
    // (#1632).
    const originalRecord = node.original.namespaceURI === W_NS && node.original.localName === 'sectPr'
      ? childElements(node.original).find((child) => child.namespaceURI === W_NS && child.localName === 'sectPrChange')
      : undefined;
    for (const stale of childElements(base).filter((child) => child.localName === 'sectPrChange')) {
      if (originalRecord && canonicalElement(stale) === canonicalElement(originalRecord)) continue;
      base.removeChild(stale);
    }
  }
  applyPropertyDelta(base, node, nodeRevision, allocateRevision);
  const entry = plan.entries.get(node)!;
  if (node.tag === 'original') {
    const relation = moveFor(node, moves);
    // Original and revised packages allocate bookmark IDs independently. Give
    // every original-only boundary a serializer-wide namespace so aligned,
    // deleted, moved, and cross-paragraph ranges cannot collide in the combined
    // tracked document. Opaque subtrees are handled here; expanded subtrees
    // renumber their individual original nodes during recursive emission.
    if (node.opaque || base.localName === 'bookmarkStart' || base.localName === 'bookmarkEnd') {
      renumberOriginalBookmarkRanges(base, originalBookmarkIds, allocateBookmarkId);
    }
    const revision = nodeRevision;
    if (base.namespaceURI === W_NS && base.localName === 'p') {
      return wrapPreserved(markWholeParagraph(
        base,
        relation ? 'moveFrom' : 'del',
        revision,
        allocateRevision(),
        allocateRevision,
        operationProvenance(node),
      ), entry.originalStack);
    }
    if (!relation && base.namespaceURI === W_NS && base.localName === 'tr') {
      return wrapPreserved(markWholeTableRow(
        base,
        'del',
        revision,
        allocateRevision,
        operationProvenance(node),
      ), entry.originalStack);
    }
    if (!relation && base.namespaceURI === W_NS && base.localName === 'tbl') {
      return wrapPreserved(markWholeTable(
        base, 'del', revision, allocateRevision, operationProvenance(node),
      ), entry.originalStack);
    }
    if (isBlockContainer(base)) {
      return wrapPreserved(markWholeBlockContainer(
        base, 'del', allocateRevision, operationProvenance(node), containerRanges,
      ), entry.originalStack);
    }
    return wrapPreserved(wrapRevision(
      base,
      relation ? 'moveFrom' : 'del',
      revision,
      operationProvenance(node),
      allocateRevision,
    ), entry.originalStack);
  }
  if (node.tag === 'revised') {
    const relation = moveFor(node, moves);
    const revision = nodeRevision;
    if (base.namespaceURI === W_NS && base.localName === 'p') {
      return wrapPreserved(markWholeParagraph(
        base,
        relation ? 'moveTo' : 'ins',
        revision,
        allocateRevision(),
        allocateRevision,
        operationProvenance(node),
      ), entry.revisedStack);
    }
    if (!relation && base.namespaceURI === W_NS && base.localName === 'tr') {
      return wrapPreserved(markWholeTableRow(
        base,
        'ins',
        revision,
        allocateRevision,
        operationProvenance(node),
      ), entry.revisedStack);
    }
    if (!relation && base.namespaceURI === W_NS && base.localName === 'tbl') {
      return wrapPreserved(markWholeTable(
        base, 'ins', revision, allocateRevision, operationProvenance(node),
      ), entry.revisedStack);
    }
    if (isBlockContainer(base)) {
      return wrapPreserved(markWholeBlockContainer(
        base, 'ins', allocateRevision, operationProvenance(node), containerRanges,
      ), entry.revisedStack);
    }
    return wrapPreserved(wrapRevision(
      base,
      relation ? 'moveTo' : 'ins',
      revision,
      operationProvenance(node),
      allocateRevision,
    ), entry.revisedStack);
  }
  const stack = entry.revisedStack.length > 0 ? entry.revisedStack : entry.originalStack;
  return wrapPreserved(base, stack);
}

/** Serialize a tagged tree to shadow-only OOXML tracked markup. */
export interface TaggedTreeSerializerOptions {
  /** Package/story skeleton. Tracked content still projects to both sides. */
  baseSide?: Side;
  moves?: readonly TaggedMoveRelation[];
  /**
   * @internal Retain private markers until publication statistics are read.
   * The markers carry a per-serialization name; a caller that retains them
   * must call `serializeTaggedTreeWithMarkers` to learn it.
   */
  retainComparisonRevisionMarkers?: boolean;
  /**
   * Presentation policy for generated run revisions: `readable-whitespace`
   * clones eligible inter-word spaces into both revision sides;
   * `readable-semantic` regroups each paragraph's change clusters
   * (see `readableSemanticGrouping.ts`). Omitted, it falls back to the public
   * default {@link DEFAULT_COMPARE_REVISION_GROUPING} (#1526); a caller that
   * needs `token-minimal` must ask for it explicitly.
   */
  revisionGrouping?: RevisionGroupingPolicy;
}

/**
 * Emit run-level revisions inside their retained structural wrappers, including
 * hyperlinks whose relationship identity comes from the selected package base.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 * @see https://github.com/UseJunior/safe-docx/issues/368
 */
export function serializeTaggedTree(
  tree: TaggedNode,
  plan: PreservePlan,
  options: TaggedTreeSerializerOptions = {},
): string {
  return serializeTaggedTreeWithMarkers(tree, plan, options).xml;
}

/** A serialized story and the name its comparison-revision markers use. */
export interface MarkedTaggedSerialization {
  xml: string;
  /**
   * The attribute name this serialization marked its own revision records
   * with: {@link COMPARISON_REVISION_ATTRIBUTE}, or that name with the first
   * numeric suffix no input element carries (#1953). A reader of markers kept
   * with `retainComparisonRevisionMarkers` reads this name, never the constant.
   */
  comparisonRevisionAttribute: string;
  /**
   * The attribute name this serialization marked the retained fragments of
   * refined format changes with: {@link COMPARISON_FORMAT_FRAGMENT_ATTRIBUTE}
   * or its first free suffixed form (#1953). Read after re-parsing, never the
   * constant.
   */
  formatFragmentAttribute: string;
  /**
   * The attribute name this serialization marked wrappers generated for an
   * attributed operation with: {@link OPERATION_PROVENANCE_ATTRIBUTE} or its
   * first free suffixed form (#1953). `resolveTaggedRevisionAttributions`
   * reads this name, never the constant.
   */
  operationProvenanceAttribute: string;
}

/**
 * {@link serializeTaggedTree}, also returning the attribute name the
 * comparison-revision markers use, for a caller that keeps the markers and
 * reads them after re-parsing the story.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5
 * @see https://github.com/UseJunior/safe-docx/issues/1953
 */
export function serializeTaggedTreeWithMarkers(
  tree: TaggedNode,
  inputPlan: PreservePlan,
  options: TaggedTreeSerializerOptions = {},
): MarkedTaggedSerialization {
  if (!inputPlan.entries.has(tree)) throw new Error('PreservePlan does not belong to this TaggedTree');
  const representatives = tree.tag === 'both' ? [tree.original, tree.revised] : [tree.node];
  const privateAttributes = unusedPrivateAttributeNames(
    representatives,
    [COMPARISON_REVISION_ATTRIBUTE, COMPARISON_FORMAT_FRAGMENT_ATTRIBUTE, OPERATION_PROVENANCE_ATTRIBUTE],
  );
  const comparisonRevisionAttribute = privateAttributes[COMPARISON_REVISION_ATTRIBUTE];
  const formatFragmentAttribute = privateAttributes[COMPARISON_FORMAT_FRAGMENT_ATTRIBUTE];
  const operationProvenanceAttribute = privateAttributes[OPERATION_PROVENANCE_ATTRIBUTE];
  // Every revision this serialization hands out, from the plan or allocated
  // below, carries the chosen mark name, so the records it builds are marked
  // with a name no input element carries.
  const plan: PreservePlan = {
    ...inputPlan,
    comparison: {
      ...inputPlan.comparison,
      markAttribute: comparisonRevisionAttribute,
      formatFragmentAttribute,
      operationAttribute: operationProvenanceAttribute,
    },
  };
  // One docx-core identifier state per story, from construction (move ranges)
  // through every revision and bookmark written here. A plan made without the
  // construction's state still skips the range ids the relations hold.
  const revisionIds = plan.comparison.context.idState;
  for (const move of options.moves ?? []) {
    reserveRevisionId(revisionIds, String(move.sourceRangeId));
    reserveRevisionId(revisionIds, String(move.destinationRangeId));
  }
  const generatedRevisionIds = new Set<number>();
  const allocateRevision = (): ComparisonRevision => {
    const revision = { ...plan.comparison, id: allocateRevisionId(revisionIds) };
    generatedRevisionIds.add(revision.id);
    return revision;
  };
  // A bookmark this serialization creates (a renamed original range or a
  // split counterpart) takes its identifier from the same state, so it shares
  // none with an input annotation, a move range or a revision written here.
  const allocateBookmarkId = (): number => allocateRevisionId(revisionIds);
  const originalBookmarkIds = new Map<string, string>();
  // When one endpoint of an original range is side-only but its counterpart is
  // aligned on both sides, the aligned marker cannot remain unconditional: it
  // would pair with both the deleted original endpoint and the inserted revised
  // endpoint. Split that shared marker into del/ins alternatives atomically.
  const splitBookmarkIds = new Set<string>();
  const findSplitBookmarkIds = (node: TaggedNode, joinPart = false): void => {
    if (node.tag === 'original') {
      const boundary = representative(node, 'original');
      if (boundary?.localName === 'bookmarkStart' || boundary?.localName === 'bookmarkEnd') {
        const id = boundary.getAttributeNS(W_NS, 'id');
        if (id) splitBookmarkIds.add(id);
      } else if (boundary && node.children.length === 0 && !node.paragraphJoin && !joinPart) {
        // A deleted paragraph (or other leaf) is emitted whole, so an endpoint
        // inside it is not a node of its own: a bookmark starting at the
        // opening of a deleted paragraph and ending in a kept one (#1533).
        // A paragraph join (or one of its parts) is not deleted, only its
        // mark is, so its markers stay where they are.
        for (const tag of ['bookmarkStart', 'bookmarkEnd'] as const) {
          for (const inner of Array.from(boundary.getElementsByTagNameNS(W_NS, tag))) {
            const id = inner.getAttributeNS(W_NS, 'id');
            if (id) splitBookmarkIds.add(id);
          }
        }
      }
    }
    for (const child of node.children) findSplitBookmarkIds(child, joinPart);
    for (const part of paragraphJoinParts(node)) findSplitBookmarkIds(part, true);
  };
  findSplitBookmarkIds(tree);
  const revisionGrouping = options.revisionGrouping ?? DEFAULT_COMPARE_REVISION_GROUPING;
  const containerRanges: ContainerRangeRecords = new Map();
  const setAside: SetAsideMarkerRecords = new Map();
  const emitted = emitNode(
    tree,
    plan,
    options.baseSide ?? 'revised',
    options.moves ?? [],
    allocateRevision,
    allocateBookmarkId,
    originalBookmarkIds,
    splitBookmarkIds,
    revisionGrouping,
    containerRanges,
    setAside,
  );
  emitContainerRangeMarkers(emitted, plan.comparison, containerRanges);
  splitRunsAroundRevisionWrappers(emitted, allocateRevision);
  splitLayeredRunFormatting(emitted, {
    isComparisonRecord: (record) => record.hasAttribute(comparisonRevisionAttribute),
    nextRevisionId: () => allocateRevision().id,
    wrap: (run, kind) => wrapRevision(run, kind, allocateRevision()),
  });
  insertSectionBoundaryParagraphs(emitted);
  splitCrossParagraphBookmarkCounterparts(emitted, originalBookmarkIds, allocateRevision);
  normalizeTerminalWholeParagraphMoveOwnership(emitted, options.moves ?? [], generatedRevisionIds, comparisonRevisionAttribute);
  normalizeWholeParagraphMoveRangeStarts(emitted, options.moves ?? []);
  normalizeWholeParagraphRevisionBoundaries(
    emitted, generatedRevisionIds, allocateRevision, comparisonRevisionAttribute, operationProvenanceAttribute);
  hoistFieldCharactersFromDeletions(emitted);
  // After hoisting: partial-field hoisting lifts every field character out of
  // a deletion, which must not include fields re-expressed from simple ones.
  expandRevisionWrappedSimpleFields(emitted);
  hoistLiteralInsertionsFromDeletedFieldInstructions(emitted);
  dropContentFreeComparisonRevisions(emitted, comparisonRevisionAttribute);
  if (revisionGrouping === 'readable-semantic') {
    groupReadableSemanticRevisions(emitted, {
      allocateRevision,
      comparisonRevisionAttribute,
      operationProvenanceAttribute,
    });
  }
  placeDeletedDrawingsBehindInsertedText(emitted, comparisonRevisionAttribute, operationProvenanceAttribute);
  for (const [paragraph, markers] of setAside) placeSetAsideMarkers(paragraph, markers);
  if (!options.retainComparisonRevisionMarkers) {
    for (const element of [emitted, ...Array.from(emitted.getElementsByTagName('*'))]) {
      element.removeAttribute(comparisonRevisionAttribute);
      element.removeAttribute(formatFragmentAttribute);
    }
  }
  declareNamedPrefixes(emitted);
  return {
    xml: new XMLSerializer().serializeToString(emitted),
    comparisonRevisionAttribute,
    formatFragmentAttribute,
    operationProvenanceAttribute,
  };
}

/**
 * Resolve private serializer provenance after all wrapper-splitting rewrites,
 * then remove it before the OOXML story reaches validation or publication.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5
 * @see #895
 */
export function resolveTaggedRevisionAttributions(
  xml: string,
  expectedOperationIds: readonly string[],
  operationProvenanceAttribute: string,
): { xml: string; attributions: RevisionAttribution[] } {
  const document = parseXml(xml);
  const revisionKinds = REVISION_WRAPPER_ELEMENT_NAME_SET;
  const attributed = new Map<string, Array<{
    index: number;
    type: RevisionAttribution['startRevision']['type'];
    id: string;
  }>>();
  const elements = Array.from(document.getElementsByTagName('*'));
  elements.forEach((element, index) => {
    const operationId = element.getAttribute(operationProvenanceAttribute);
    if (!operationId) return;
    element.removeAttribute(operationProvenanceAttribute);
    if (!revisionKinds.has(element.localName)) {
      throw new Error(`operation ${operationId} provenance is not attached to a tracked revision`);
    }
    const id = element.getAttributeNS(W_NS, 'id');
    if (!id) throw new Error(`operation ${operationId} revision has no w:id`);
    const entries = attributed.get(operationId) ?? [];
    entries.push({
      index,
      type: element.localName as RevisionAttribution['startRevision']['type'],
      id,
    });
    attributed.set(operationId, entries);
  });

  const expected = [...new Set(expectedOperationIds)];
  const unexpected = [...attributed.keys()].filter((operationId) => !expected.includes(operationId));
  if (unexpected.length > 0) {
    throw new Error(`unexpected operation provenance: ${unexpected.join(', ')}`);
  }
  const intervals = expected.map((operationId) => {
    const entries = attributed.get(operationId) ?? [];
    if (entries.length === 0) {
      throw revisionAttributionUnavailable(`operation ${operationId} has no emitted attributed revision`, operationId);
    }
    return { operationId, entries, start: entries[0]!.index, end: entries.at(-1)!.index };
  });
  const ordered = [...intervals].sort((left, right) => left.start - right.start);
  for (let index = 1; index < ordered.length; index++) {
    if (ordered[index]!.start <= ordered[index - 1]!.end) {
      throw revisionAttributionUnavailable(
        `operation attribution ranges overlap: ${ordered[index - 1]!.operationId} and ${ordered[index]!.operationId}`,
        ordered[index]!.operationId,
      );
    }
  }
  for (const interval of intervals) {
    for (const boundary of [interval.entries[0]!, interval.entries.at(-1)!]) {
      const count = elements.filter((element) =>
        element.localName === boundary.type && element.getAttributeNS(W_NS, 'id') === boundary.id).length;
      if (count !== 1) {
        throw new Error(
          `operation ${interval.operationId} boundary ${boundary.type}#${boundary.id} must be unique; found ${count}`,
        );
      }
    }
  }
  const cleaned = new XMLSerializer().serializeToString(document);
  return {
    xml: cleaned,
    attributions: intervals.map(({ operationId, entries }) => ({
      operationId,
      startRevision: { type: entries[0]!.type, id: entries[0]!.id },
      endRevision: { type: entries.at(-1)!.type, id: entries.at(-1)!.id },
    })),
  };
}

/**
 * Certify exactly one balanced range in each direction for every logical move.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
 * @see https://github.com/UseJunior/safe-docx/issues/941
 */
export function verifySerializedMoveRanges(
  xml: string,
  relations: readonly TaggedMoveRelation[],
): string[] {
  const document = parseXml(xml);
  const markers = indexMoveRangeMarkers(document.documentElement as WmlElement);
  const violations: string[] = collectMoveContentIssues(document.documentElement);
  const stacks: Record<'From' | 'To', string[]> = { From: [], To: [] };
  const elements = Array.from(document.getElementsByTagName('*'));
  for (const element of elements) {
    if (element.namespaceURI !== W_NS) continue;
    const match = /^move(From|To)Range(Start|End)$/.exec(element.localName ?? '');
    if (!match) continue;
    const direction = match[1] as 'From' | 'To';
    const boundary = match[2] as 'Start' | 'End';
    const id = element.getAttributeNS(W_NS, 'id') ?? '';
    if (boundary === 'Start') stacks[direction].push(id);
    else if (stacks[direction].pop() !== id) violations.push(`${direction.toLowerCase()} move ranges cross or close out of order`);
  }
  for (const direction of ['From', 'To'] as const) {
    if (stacks[direction].length > 0) violations.push(`${direction.toLowerCase()} move ranges are unbalanced`);
  }
  for (const relation of relations) {
    for (const [direction, id] of [
      ['From', relation.sourceRangeId],
      ['To', relation.destinationRangeId],
    ] as const) {
      for (const boundary of ['Start', 'End'] as const) {
        const matches = Array.from(document.getElementsByTagNameNS(W_NS, `move${direction}Range${boundary}`))
          .filter((element) => element.getAttributeNS(W_NS, 'id') === String(id) &&
            (boundary === 'End' || element.getAttributeNS(W_NS, 'name') === relation.name));
        if (matches.length !== 1) {
          violations.push(`${relation.name} ${direction.toLowerCase()} range ${boundary.toLowerCase()} count is ${matches.length}`);
        }
        if (boundary === 'Start' && matches.length === 1 &&
            (!matches[0]!.getAttributeNS(W_NS, 'author') || !matches[0]!.getAttributeNS(W_NS, 'date'))) {
          violations.push(`${relation.name} ${direction.toLowerCase()} range start lacks attribution`);
        }
        if (boundary === 'End' && matches.some((element) => element.hasAttributeNS(W_NS, 'name'))) {
          violations.push(`${relation.name} ${direction.toLowerCase()} range end has an illegal name`);
        }
      }
    }
    const source = wholeParagraphMoveEndpoint(
      document.documentElement as WmlElement,
      'From',
      relation.sourceRangeId,
      markers,
    );
    const destination = wholeParagraphMoveEndpoint(
      document.documentElement as WmlElement,
      'To',
      relation.destinationRangeId,
      markers,
    );
    if (source?.wholeParagraph && destination?.wholeParagraph && source.terminal !== destination.terminal &&
        !paragraphMarkRevision(source.paragraph, 'moveFrom') &&
        !paragraphMarkRevision(destination.paragraph, 'moveTo')) {
      const sourceTarget = source.terminal ? source.predecessor : source.paragraph;
      const destinationTarget = destination.terminal ? destination.predecessor : destination.paragraph;
      if (!sourceTarget || !paragraphMarkRevision(sourceTarget, 'del') ||
          !destinationTarget || !paragraphMarkRevision(destinationTarget, 'ins')) {
        violations.push(`${relation.name} terminal paragraph move lacks Word-native break ownership`);
      }
    }
  }
  const rangeIds = new Set(relations.flatMap((relation) => [
    String(relation.sourceRangeId),
    String(relation.destinationRangeId),
  ]));
  for (const localName of ['moveFrom', 'moveTo']) {
    for (const wrapper of Array.from(document.getElementsByTagNameNS(W_NS, localName))) {
      if (rangeIds.has(wrapper.getAttributeNS(W_NS, 'id') ?? '')) {
        violations.push(`${localName} revision wrapper reuses a move range id`);
      }
    }
  }
  return violations;
}

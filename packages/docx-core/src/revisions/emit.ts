import { parseXml, serializeXml } from '../primitives/xml.js';
import { childElements, createWmlElement, renameElement } from '../primitives/dom-helpers.js';
import { OOXML, W } from '../primitives/namespaces.js';
import { allocateRevisionId, createRevisionIdState, type RevisionIdState } from './ids.js';
import type { REVISION_WRAPPER_ELEMENT_NAMES } from './vocabulary.js';

type RevisionWrapperElementName = (typeof REVISION_WRAPPER_ELEMENT_NAMES)[number];

export {
  allocateRevisionId,
  createRevisionIdState,
  inferStartingRevisionIdState,
} from './ids.js';
export type { RevisionIdState } from './ids.js';

const SYNTHETIC_DOC = parseXml(
  '<root xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>',
);

const EXCLUDED_PPR_CHANGE_CHILDREN = new Set(['w:rPr', 'w:rPrChange', 'w:pPrChange', 'w:sectPr']);
const EXCLUDED_TRPR_CHANGE_CHILDREN = new Set(['trPrChange', 'ins', 'del']);
// CT_TcPrInner (the inner pPr under <w:tcPrChange>) preserves cell-topology
// revision children (w:cellIns, w:cellDel, w:cellMerge). Only the
// change-of-a-change marker w:tcPrChange itself is excluded. See:
// https://learn.microsoft.com/en-us/dotnet/api/documentformat.openxml.wordprocessing.previoustablecellproperties
const EXCLUDED_TCPR_CHANGE_CHILDREN = new Set(['w:tcPrChange']);
// CT_SectPrBase is EG_SectPrContents only: the live CT_SectPr adds
// EG_HdrFtrReferences and the w:sectPrChange record itself, neither of which
// may appear in the historical snapshot. Matched by namespace + local name so
// the policy does not depend on the source document's prefix.
const EXCLUDED_SECTPR_CHANGE_CHILDREN = new Set([
  'headerReference',
  'footerReference',
  'sectPrChange',
]);
const SECTPR_BASE_ATTRIBUTE_NAMES = new Set([
  'rsidRPr',
  'rsidDel',
  'rsidR',
  'rsidSect',
]);

/**
 * Serialized metadata shared by tracked-change emitters.
 *
 * `date` is the `w:date` value every revision built from the context carries.
 * A context without a date builds dateless revisions: `w:date` is optional on
 * every revision whose schema type is `CT_TrackChange` or derives from it, so
 * the builders leave the attribute out. The move-range start markers are the
 * exception, because their type `CT_MoveBookmark` requires `w:date`; see
 * `createMoveRangeStart`.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 */
export interface RevisionContext {
  author: string;
  date?: string;
  idState: RevisionIdState;
}

/**
 * Options for constructing a revision context.
 *
 * `date` is a `Date` (formatted with `formatDate`), an already formatted
 * string (written as given), `null` for dateless revisions, or `undefined`
 * for the current time.
 */
export interface RevisionContextOptions {
  author: string;
  date?: Date | string | null;
  idState?: RevisionIdState;
}

/**
 * The `w:date` a move-range start marker built from a dateless context
 * carries. `CT_MoveBookmark` requires the attribute, so a dateless marker
 * gets the Unix epoch, which records nothing about when the revision was made.
 */
const DATELESS_MOVE_RANGE_START_DATE = '1970-01-01T00:00:00Z';

/**
 * Format a revision timestamp as OOXML-friendly ISO 8601.
 */
export function formatDate(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Escape XML attribute text used in serialized revision markup.
 */
export function escapeXmlAttr(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Create a reusable revision context for tracked-change emission.
 *
 * Without `options.date` the context carries the current time. With
 * `date: null` it carries no date, and every builder in this module writes
 * its revision without `w:date` (move-range start markers excepted, see
 * `createMoveRangeStart`).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 */
export function createRevisionContext(options: RevisionContextOptions): RevisionContext {
  const { author, date, idState = createRevisionIdState() } = options;
  if (date === null) return { author, idState };
  return {
    author,
    date: typeof date === 'string' ? date : formatDate(date ?? new Date()),
    idState,
  };
}

/**
 * Create a fresh tracked-change container (`<w:ins>`, `<w:del>`,
 * `<w:moveFrom>` or `<w:moveTo>`) into which the caller appends owned child
 * nodes.
 *
 * As run-level containers all four kinds are `CT_RunTrackChange`, and the same
 * element names serve as paragraph-mark and table-row markers typed
 * `CT_TrackChange`, its base. Either way each carries the same `w:id`,
 * `w:author` and `w:date` attributes, set in that order; `w:date` is optional
 * in both types and left out when `ctx` has no date. The id is allocated
 * from `ctx.idState`; the element is created on `doc`. The container has no
 * children and no move-range markers: the caller emits the
 * `w:moveFromRangeStart` / `w:moveFromRangeEnd` and `w:moveToRangeStart` /
 * `w:moveToRangeEnd` pairs itself. Moved content keeps `w:t`; only deleted
 * content uses `w:delText`.
 *
 * Use this when wrapping multiple sibling elements under one revision marker.
 * For single-element wrapping, prefer `wrapElementWithIns` / `wrapElementWithDel`.
 *
 * `options.id` is an identifier the caller already holds, for example one
 * allocated earlier from the same `ctx.idState` because the caller needed it
 * before building the element (a range start and its end, or an identifier
 * recorded elsewhere first). It is written as `String(id)` and nothing is
 * allocated from `ctx.idState`; the caller is responsible for it being an
 * allocated, unique identifier.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
 */
export function createRevisionContainer(
  doc: Document,
  kind: RevisionWrapperElementName,
  ctx: RevisionContext,
  options?: { id?: number },
): Element {
  const container = createRevisionElement(doc, kind, ctx, options?.id);
  containerContexts.set(container, ctx);
  return container;
}

/** The context each container above was built from. A copy or a reparsed document has none. */
const containerContexts = new WeakMap<Element, RevisionContext>();

/**
 * Whether `container` was built from this very context. `applyCheckedEdit`
 * makes one context per edit, so this tells the edit's own revisions from
 * those the document held before it, whoever their author is.
 */
export function isRevisionContainerFrom(container: Element, ctx: RevisionContext): boolean {
  return containerContexts.get(container) === ctx;
}

/**
 * The property-change records whose schema type is `CT_TrackChange` with no
 * further attribute: `w:id`, `w:author` and `w:date` are their only
 * attributes.
 */
// The kinds `createPropertyChangeRecord` accepts. The type is derived from
// this list so that API_REPORT.md prints the literal kinds in the function's
// signature: a change to the list then shows up in the report.
const PROPERTY_CHANGE_RECORD_KINDS = [
  'rPrChange',
  'pPrChange',
  'sectPrChange',
  'tblPrChange',
  'tblPrExChange',
  'trPrChange',
  'tcPrChange',
] as const;
type PropertyChangeRecordKind = (typeof PROPERTY_CHANGE_RECORD_KINDS)[number];

/**
 * Create an empty property-change record (`<w:rPrChange>`, `<w:pPrChange>`,
 * `<w:sectPrChange>`, `<w:tblPrChange>`, `<w:tblPrExChange>`,
 * `<w:trPrChange>` or `<w:tcPrChange>`) on `doc`, in the WordprocessingML
 * namespace with the `w` prefix.
 *
 * The record carries the namespaced attributes `w:id`, `w:author` and
 * `w:date`, set in that order. The id is the next one allocated from
 * `ctx.idState` (one id per call); author and date come from `ctx`. When
 * `ctx` has no date, `w:date` is left out, which `CT_TrackChange` allows.
 *
 * The record has no children. The caller builds the snapshot of the previous
 * properties and appends it, so the snapshot rules stay with the caller. Until
 * the snapshot is appended the record is schema-invalid for every kind except
 * `sectPrChange`, whose snapshot is optional. The `build*ChangeElement`
 * helpers in this module create their record with this function and then add
 * a snapshot filtered by their own rules.
 *
 * The accepted kinds are the property-change elements whose schema type
 * extends `CT_TrackChange` without adding an attribute. Two property-change
 * elements are left out of the `kind` type. `w:tblGridChange` has the type
 * `CT_TblGridChange`, based on `CT_Markup`: it takes `w:id` only, so
 * `w:author` and `w:date` would be schema-invalid on it. `w:numberingChange`
 * has the type `CT_TrackChangeNumbering`, which adds the `w:original`
 * attribute, and exists only in the transitional schema. The type is the only
 * check: like `createRevisionContainer`, the function does not validate
 * `kind` at run time.
 *
 * `options.id` is an identifier the caller already holds, written instead of
 * an allocated one, as for `createRevisionContainer`.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.34
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.35
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.36
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
export function createPropertyChangeRecord(
  doc: Document,
  kind: PropertyChangeRecordKind,
  ctx: RevisionContext,
  options?: { id?: number },
): Element {
  return createRevisionElement(doc, kind, ctx, options?.id);
}

// The kinds `createMoveRangeStart` accepts, typed from this list so that
// API_REPORT.md prints the literals.
const MOVE_RANGE_START_KINDS = ['moveFromRangeStart', 'moveToRangeStart'] as const;
type MoveRangeStartKind = (typeof MOVE_RANGE_START_KINDS)[number];

// The kinds `createCustomXmlRangeStart` accepts, typed from this list so that
// API_REPORT.md prints the literals.
const CUSTOM_XML_RANGE_START_KINDS = [
  'customXmlInsRangeStart',
  'customXmlDelRangeStart',
  'customXmlMoveFromRangeStart',
  'customXmlMoveToRangeStart',
] as const;
type CustomXmlRangeStartKind = (typeof CUSTOM_XML_RANGE_START_KINDS)[number];

// The kinds `createRevisionRangeEnd` accepts, typed from this list so that
// API_REPORT.md prints the literals.
const REVISION_RANGE_END_KINDS = [
  'moveFromRangeEnd',
  'moveToRangeEnd',
  'customXmlInsRangeEnd',
  'customXmlDelRangeEnd',
  'customXmlMoveFromRangeEnd',
  'customXmlMoveToRangeEnd',
] as const;
type RevisionRangeEndKind = (typeof REVISION_RANGE_END_KINDS)[number];

/**
 * Create the start marker of a move range (`<w:moveFromRangeStart>` or
 * `<w:moveToRangeStart>`) on `doc`, in the WordprocessingML namespace with the
 * `w` prefix.
 *
 * The marker carries the namespaced attributes `w:id`, `w:name`, `w:author`
 * and `w:date`, set in that order. The id is the next one allocated from
 * `ctx.idState` (one id per call); author and date come from `ctx`; `name` is
 * written unchanged. The schema type `CT_MoveBookmark` requires all four, so
 * unlike the other builders this one writes `w:date` even when `ctx` has no
 * date: it is then the Unix epoch, `1970-01-01T00:00:00Z`, which records
 * nothing about when the move was made. The
 * source and destination start markers of one move carry the same `name`,
 * which is how a consumer pairs them; the caller chooses it.
 *
 * The marker has no children. The caller places it before the moved content
 * and closes the range with `createRevisionRangeEnd`, passing this marker's
 * id. The optional `w:colFirst`, `w:colLast` and `w:displacedByCustomXml`
 * attributes are not written. Like `createRevisionContainer`, the function
 * does not validate `kind` at run time: the type is the only check.
 * `options.id` is a range id the caller already holds (the move relation's),
 * written instead of an allocated one, as for `createRevisionContainer`.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
export function createMoveRangeStart(
  doc: Document,
  kind: MoveRangeStartKind,
  name: string,
  ctx: RevisionContext,
  options?: { id?: number },
): Element {
  return createWmlElement(doc, kind, {
    'w:id': String(options?.id ?? allocateRevisionId(ctx.idState)),
    'w:name': name,
    'w:author': ctx.author,
    'w:date': ctx.date ?? DATELESS_MOVE_RANGE_START_DATE,
  });
}

/**
 * Create the start marker of a revision to custom XML markup
 * (`<w:customXmlInsRangeStart>`, `<w:customXmlDelRangeStart>`,
 * `<w:customXmlMoveFromRangeStart>` or `<w:customXmlMoveToRangeStart>`) on
 * `doc`, in the WordprocessingML namespace with the `w` prefix.
 *
 * The marker has the schema type `CT_TrackChange` and carries the namespaced
 * attributes `w:id`, `w:author` and `w:date`, set in that order. The id is
 * the next one allocated from `ctx.idState` (one id per call); author and
 * date come from `ctx`, and `w:date` is left out when `ctx` has no date.
 *
 * The marker has no children. The caller places it and closes the range with
 * `createRevisionRangeEnd`, passing this marker's id. Like
 * `createRevisionContainer`, the function does not validate `kind` at run
 * time: the type is the only check. `options.id` is an identifier the caller
 * already holds, written instead of an allocated one, as for
 * `createRevisionContainer`.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.7
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.9
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.11
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
export function createCustomXmlRangeStart(
  doc: Document,
  kind: CustomXmlRangeStartKind,
  ctx: RevisionContext,
  options?: { id?: number },
): Element {
  return createRevisionElement(doc, kind, ctx, options?.id);
}

/**
 * Create the end marker of a move range or a custom XML revision range
 * (`<w:moveFromRangeEnd>`, `<w:moveToRangeEnd>`, `<w:customXmlInsRangeEnd>`,
 * `<w:customXmlDelRangeEnd>`, `<w:customXmlMoveFromRangeEnd>` or
 * `<w:customXmlMoveToRangeEnd>`) on `doc`, in the WordprocessingML namespace
 * with the `w` prefix.
 *
 * The marker carries one namespaced attribute, `w:id`, written as
 * `String(id)`. It has no author and no date: the move end markers have the
 * schema type `CT_MarkupRange` and the custom XML end markers `CT_Markup`.
 * No id is allocated and no revision context is read.
 *
 * The caller must pass the id of the start marker this end closes (the value
 * of its `w:id`), and must place the end after that start with the matching
 * kind: `moveFromRangeEnd` closes `moveFromRangeStart`, `customXmlInsRangeEnd`
 * closes `customXmlInsRangeStart`, and so on. The function checks neither.
 * `id` must be a non-negative integer, as an allocated revision id is: the
 * schema type of `w:id` is an integer, and the function does not check, so
 * `1.5` or `NaN` would be written as given and be schema-invalid. The
 * optional `w:displacedByCustomXml` attribute of the two move end markers is
 * not written (the custom XML end markers do not allow it). Like
 * `createRevisionContainer`, the function does not validate `kind` at run
 * time: the type is the only check.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.4
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.6
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.8
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.10
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
export function createRevisionRangeEnd(
  doc: Document,
  kind: RevisionRangeEndKind,
  id: number,
): Element {
  return createWmlElement(doc, kind, { 'w:id': String(id) });
}

/**
 * Create an empty table-grid change record (`<w:tblGridChange>`) on `doc`, in
 * the WordprocessingML namespace with the `w` prefix.
 *
 * The record carries one namespaced attribute, `w:id`, the next id allocated
 * from `ctx.idState` (one id per call). Author and date are not written: the
 * schema type `CT_TblGridChange` is based on `CT_Markup`, which has `w:id`
 * only, so `w:author` and `w:date` would be schema-invalid on it. Only
 * `ctx.idState` is read.
 *
 * The record has no children. The caller builds the previous `w:tblGrid` and
 * appends it; the schema requires exactly that one child, so the record is
 * schema-invalid until it is appended. `options.id` is an identifier the
 * caller already holds, written instead of an allocated one (`ctx` is then
 * not read), as for `createRevisionContainer`.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.33
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
export function createTableGridChangeRecord(
  doc: Document,
  ctx: RevisionContext,
  options?: { id?: number },
): Element {
  return createWmlElement(doc, 'tblGridChange', { 'w:id': String(options?.id ?? allocateRevisionId(ctx.idState)) });
}

/**
 * Rewrite `<w:t>` → `<w:delText>` and `<w:instrText>` → `<w:delInstrText>`
 * on the given element and all its descendants, for use inside a `<w:del>`
 * container.
 *
 * **CALLERS MUST USE THE RETURN VALUE.** When the input element itself is a
 * root `<w:t>` or `<w:instrText>`, this helper creates a renamed replacement
 * node (you cannot rename a DOM element in place); the input element is
 * detached from the tree and the new node is returned. Pattern:
 *
 *   const ready = prepareElementForDeletion(detachedElement);
 *   wrapper.appendChild(ready);
 *
 * The element MUST already be detached from any parent. Calling on an
 * attached element will leave the original tree in an inconsistent state.
 */
export function prepareElementForDeletion(element: Element): Element {
  return normalizeDeletionElement(element);
}

/**
 * Wrap an xmldom element in `<w:ins>`.
 *
 * The source element is cloned; the original DOM node is left untouched.
 */
export function wrapElementWithIns(element: Element, ctx: RevisionContext): Element {
  const wrapper = createRevisionContainer(getOwnerDocument(element), 'ins', ctx);
  wrapper.appendChild(element.cloneNode(true));
  return wrapper;
}

/**
 * Wrap an xmldom element in `<w:del>`.
 *
 * Any descendant `<w:t>` and `<w:instrText>` nodes are converted to the OOXML
 * deletion equivalents before the cloned element is appended.
 */
export function wrapElementWithDel(element: Element, ctx: RevisionContext): Element {
  const wrapper = createRevisionContainer(getOwnerDocument(element), 'del', ctx);
  const cloned = prepareElementForDeletion(element.cloneNode(true) as Element);
  wrapper.appendChild(cloned);
  return wrapper;
}

/**
 * Build a `<w:pPrChange>` wrapper containing the previous paragraph properties.
 *
 * The nested snapshot excludes children that are not valid in `CT_PPrBase`.
 */
export function buildPPrChangeElement(oldPPr: Element | null, ctx: RevisionContext): Element {
  const pPrChange = createPropertyChangeRecord(getOwnerDocument(oldPPr), 'pPrChange', ctx);
  const previousPPr = createWmlElement(getOwnerDocument(oldPPr), 'pPr');

  if (oldPPr) {
    for (const child of childElements(oldPPr)) {
      if (!EXCLUDED_PPR_CHANGE_CHILDREN.has(child.tagName)) {
        previousPPr.appendChild(child.cloneNode(true));
      }
    }
  }

  pPrChange.appendChild(previousPPr);
  return pPrChange;
}

function revisionAuthor(el: Element): string | null {
  return el.getAttributeNS(OOXML.W_NS, 'author') || el.getAttribute('w:author') || null;
}

/**
 * The author of a paragraph's existing direct `w:pPrChange` when it differs
 * from `ctx.author`, otherwise `null`.
 */
export function foreignPPrChangeAuthor(pPr: Element | null, ctx: RevisionContext): string | null {
  if (!pPr) return null;
  for (const child of childElements(pPr)) {
    if (child.namespaceURI === OOXML.W_NS && child.localName === 'pPrChange') {
      const author = revisionAuthor(child);
      if (author !== ctx.author) return author ?? '';
    }
  }
  return null;
}

/**
 * Record a paragraph-property edit on `pPr` as a `w:pPrChange`.
 *
 * CT_PPr permits at most one `w:pPrChange`. When the paragraph already has one
 * by the same author, it is kept: its snapshot is the older baseline, so a
 * reject restores the state before every edit in the series (Word likewise
 * keeps the original snapshot when a tracked paragraph is reformatted). Any
 * other wrapper is replaced by a new snapshot of `oldPPr`.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 */
export function recordPPrChange(pPr: Element, oldPPr: Element | null, ctx: RevisionContext): void {
  const existing = childElements(pPr)
    .filter((child) => child.namespaceURI === OOXML.W_NS && child.localName === 'pPrChange');
  if (existing.length === 1 && revisionAuthor(existing[0]!) === ctx.author) return;
  for (const stale of existing) pPr.removeChild(stale);
  pPr.appendChild(buildPPrChangeElement(oldPPr, ctx));
}

/**
 * Build a `<w:trPrChange>` wrapper containing the previous row properties.
 *
 * The nested snapshot excludes children that are not valid in `CT_TrPrBase`.
 * `options.id` is an identifier the caller already holds, written instead of
 * an allocated one, as for `createRevisionContainer`.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
 */
export function buildTrPrChangeElement(
  oldTrPr: Element | null,
  ctx: RevisionContext,
  options?: { id?: number },
): Element {
  const trPrChange = createPropertyChangeRecord(getOwnerDocument(oldTrPr), 'trPrChange', ctx, options);
  const previousTrPr = buildTrPrBaseSnapshot(oldTrPr, getOwnerDocument(oldTrPr));

  trPrChange.appendChild(previousTrPr);
  return trPrChange;
}

/**
 * Capture the row-property base shared by native edits and table-grid companions.
 * Row insertion/deletion markers and prior history are separate revisions.
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
 */
export function buildTrPrBaseSnapshot(oldTrPr: Element | null, doc: Document): Element {
  const snapshot = createWmlElement(doc, 'trPr');
  if (oldTrPr) for (const child of childElements(oldTrPr)) {
    if (child.namespaceURI !== OOXML.W_NS || !EXCLUDED_TRPR_CHANGE_CHILDREN.has(child.localName)) {
      snapshot.appendChild(child.cloneNode(true));
    }
  }
  return snapshot;
}

/**
 * Build a `<w:tcPrChange>` wrapper containing the previous cell properties.
 *
 * The nested snapshot excludes children that are not valid in `CT_TcPrBase`.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.36
 */
export function buildTcPrChangeElement(oldTcPr: Element | null, ctx: RevisionContext): Element {
  const tcPrChange = createPropertyChangeRecord(getOwnerDocument(oldTcPr), 'tcPrChange', ctx);
  const previousTcPr = createWmlElement(getOwnerDocument(oldTcPr), 'tcPr');

  if (oldTcPr) {
    for (const child of childElements(oldTcPr)) {
      if (!EXCLUDED_TCPR_CHANGE_CHILDREN.has(child.tagName)) {
        previousTcPr.appendChild(child.cloneNode(true));
      }
    }
  }

  tcPrChange.appendChild(previousTcPr);
  return tcPrChange;
}

/**
 * Build the `CT_SectPrBase` snapshot recorded inside `<w:sectPrChange>`.
 *
 * The snapshot keeps only `EG_SectPrContents` and the base `rsid*`
 * attributes. Header/footer references (`EG_HdrFtrReferences`) are
 * relationship-bound properties of the live `CT_SectPr` only, and a prior
 * `w:sectPrChange` would be a change-of-a-change; both are excluded. This is
 * the single snapshot policy shared by every emitter of section-property
 * revisions, including the comparison serializer (#944).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @conformance ECMA-376 edition 5, Part 1 § 17.6.17
 * @see https://github.com/UseJunior/safe-docx/issues/944
 */
export function buildSectPrBaseSnapshot(
  oldSectPr: Element | null | undefined,
  ownerDocument: Document,
): Element {
  const previousSectPr = createWmlElement(ownerDocument, W.sectPr);
  if (!oldSectPr) return previousSectPr;

  for (let i = 0; i < oldSectPr.attributes.length; i++) {
    const attribute = oldSectPr.attributes.item(i);
    if (
      attribute
      && attribute.namespaceURI === OOXML.W_NS
      && SECTPR_BASE_ATTRIBUTE_NAMES.has(attribute.localName)
    ) {
      previousSectPr.setAttributeNS(
        OOXML.W_NS,
        `w:${attribute.localName}`,
        attribute.value,
      );
    }
  }

  for (const child of childElements(oldSectPr)) {
    if (
      child.namespaceURI === OOXML.W_NS
      && EXCLUDED_SECTPR_CHANGE_CHILDREN.has(child.localName)
    ) {
      continue;
    }
    previousSectPr.appendChild(child.cloneNode(true));
  }
  return previousSectPr;
}

/**
 * Build a `<w:sectPrChange>` wrapper containing the previous section
 * properties as a `CT_SectPrBase` snapshot (see `buildSectPrBaseSnapshot`).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @see #654
 */
export function buildSectPrChangeElement(
  oldSectPr: Element,
  ctx: RevisionContext,
): Element {
  const ownerDocument = getOwnerDocument(oldSectPr);
  const sectPrChange = createPropertyChangeRecord(ownerDocument, 'sectPrChange', ctx);
  sectPrChange.appendChild(buildSectPrBaseSnapshot(oldSectPr, ownerDocument));
  return sectPrChange;
}

/**
 * Build a `<w:rPrChange>` wrapper containing the previous run properties.
 *
 * The nested snapshot excludes any existing `w:rPrChange` child. This filtering
 * is intentional: OOXML does not permit recursively nested `w:rPrChange` (a
 * change-of-a-change is undefined), so the helper drops it. Note this is a
 * stricter contract than the legacy reconstructor's per-child loop, which
 * would have passed a nested `w:rPrChange` through verbatim. The reconstructor
 * still uses its own per-child path; this helper is for new primitive code
 * (#136 onward). `options.id` is an identifier the caller already holds,
 * written instead of an allocated one, as for `createRevisionContainer`.
 */
export function buildRPrChangeElement(
  oldRPr: Element | null,
  ctx: RevisionContext,
  options?: { id?: number },
): Element {
  const rPrChange = createPropertyChangeRecord(getOwnerDocument(oldRPr), 'rPrChange', ctx, options);
  const previousRPr = createWmlElement(getOwnerDocument(oldRPr), 'rPr');

  if (oldRPr) {
    for (const child of childElements(oldRPr)) {
      if (!(child.namespaceURI === OOXML.W_NS && child.localName === 'rPrChange')) {
        previousRPr.appendChild(child.cloneNode(true));
      }
    }
  }

  rPrChange.appendChild(previousRPr);
  return rPrChange;
}

/**
 * Wrap serialized OOXML content in a `<w:ins>` element.
 *
 * This keeps the reconstructor on its string-based emission path while sharing
 * revision metadata handling with the DOM-aware helpers above: the open tag
 * carries `w:id`, `w:author` and, when `ctx` has a date, `w:date`.
 */
export function wrapSerializedContentWithIns(content: string, ctx: RevisionContext): string {
  return `${createSerializedRevisionOpenTag('w:ins', ctx)}${content}</w:ins>`;
}

/**
 * Wrap serialized OOXML content in a `<w:del>` element.
 *
 * Visible text nodes are rewritten to their deletion-tag equivalents before
 * the wrapper is serialized.
 */
export function wrapSerializedContentWithDel(content: string, ctx: RevisionContext): string {
  return `${createSerializedRevisionOpenTag('w:del', ctx)}${convertSerializedDeletionContent(content)}</w:del>`;
}

/**
 * Matches a `<w:t>` or `<w:instrText>` open tag (including the self-closing
 * form). Used as a fast path: content with no convertible tags is returned
 * byte-for-byte unchanged, skipping the parse/serialize round-trip.
 */
const CONVERTIBLE_TEXT_TAG = /<w:(?:t|instrText)[\s/>]/;

/**
 * Convert serialized run content from insertion-style text tags to deletion
 * equivalents (`w:t` -> `w:delText`, `w:instrText` -> `w:delInstrText`).
 *
 * The fragment is parsed into a DOM and renamed via the same traversal as
 * `prepareElementForDeletion`, so attribute order is preserved and shapes a
 * regex sweep mishandles (self-closing `<w:t/>`, attribute values containing
 * `>`) convert correctly. Namespace prefixes the fragment uses without an
 * inline declaration are bound on a temporary wrapper root that is stripped
 * from the returned serialization.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/102
 */
export function convertSerializedDeletionContent(content: string): string {
  if (!CONVERTIBLE_TEXT_TAG.test(content)) {
    return content;
  }

  const doc = parseXml(`<root${declareContentPrefixes(content)}>${content}</root>`);
  for (const child of childElements(doc.documentElement)) {
    normalizeDeletionElement(child);
  }

  // Strip the wrapper root: everything between the end of its open tag and
  // the start of its close tag. Safe because the declared URIs contain no '>'.
  const serialized = serializeXml(doc);
  return serialized.slice(serialized.indexOf('>') + 1, serialized.lastIndexOf('<'));
}

/**
 * Matches a `prefix:` occurrence in markup context — after `<`, `</`, or
 * whitespace (attribute position). May over-match inside text content, which
 * is harmless: it only yields an unused declaration on the wrapper root.
 */
const PREFIX_SCAN = /[<\s]\/?([A-Za-z_][A-Za-z0-9_.-]*):/g;

/**
 * Build `xmlns` declarations for every namespace prefix a serialized fragment
 * uses, so the fragment parses under a wrapper root (xmldom rejects
 * undeclared prefixes). `w` binds to the real WordprocessingML namespace —
 * the deletion rename produces elements in that namespace — while unknown
 * prefixes get placeholder URIs. The wrapper root carrying these declarations
 * is stripped after serialization, so placeholders never reach the output;
 * fragments serialized from a real document carry their own inline
 * declarations, which take precedence over the wrapper's.
 */
function declareContentPrefixes(content: string): string {
  const declarations = new Map<string, string>([['w', OOXML.W_NS]]);
  for (const match of content.matchAll(PREFIX_SCAN)) {
    const prefix = match[1]!;
    if (prefix !== 'xml' && prefix !== 'xmlns' && !declarations.has(prefix)) {
      declarations.set(prefix, `urn:safe-docx:undeclared-prefix:${prefix}`);
    }
  }
  return [...declarations].map(([prefix, uri]) => ` xmlns:${prefix}="${uri}"`).join('');
}

function getOwnerDocument(element: Element | null): Document {
  return element?.ownerDocument ?? SYNTHETIC_DOC;
}

/**
 * The revision attributes in the order every builder writes them: `w:id`
 * (`id`, or allocated here), `w:author`, then `w:date` when `ctx` has one.
 */
function revisionAttributes(ctx: RevisionContext, id?: number): Record<string, string> {
  const attributes: Record<string, string> = {
    'w:id': String(id ?? allocateRevisionId(ctx.idState)),
    'w:author': ctx.author,
  };
  if (ctx.date !== undefined) attributes['w:date'] = ctx.date;
  return attributes;
}

/**
 * The one place this module creates a DOM revision element: a `w:`-prefixed element in
 * the WordprocessingML namespace with `w:id`, `w:author` and, when `ctx` has a
 * date, `w:date`.
 */
function createRevisionElement(
  doc: Document,
  tag: RevisionWrapperElementName | PropertyChangeRecordKind | CustomXmlRangeStartKind,
  ctx: RevisionContext,
  id?: number,
): Element {
  return createWmlElement(doc, tag, revisionAttributes(ctx, id));
}

function createSerializedRevisionOpenTag(
  tagName: 'w:ins' | 'w:del',
  ctx: RevisionContext,
): string {
  const attributes = Object.entries(revisionAttributes(ctx))
    .map(([name, value]) => ` ${name}="${escapeXmlAttr(value)}"`)
    .join('');
  return `<${tagName}${attributes}>`;
}

function normalizeDeletionElement(element: Element): Element {
  for (const child of childElements(element)) {
    normalizeDeletionElement(child);
  }

  if (element.tagName === 'w:t') {
    return renameElement(element, 'w:delText');
  }
  if (element.tagName === 'w:instrText') {
    return renameElement(element, 'w:delInstrText');
  }

  return element;
}

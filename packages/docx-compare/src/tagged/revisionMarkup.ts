import {
  childElements,
  DocxArchive,
  findChildByTagName,
  insertAfterElement,
  normalizeOpcRelationshipTarget,
  parseXml,
  serializeXml,
  wrapElement,
} from '@usejunior/docx-core';
import {
  REVISION_ANNOTATION_ELEMENT_NAMES,
  REVISION_WRAPPER_ELEMENT_NAMES,
} from '@usejunior/docx-core/revisions';
import { createTrackChangeWrapper } from './revisionWrapperEmission.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const SYNTHETIC_DOC = parseXml(
  '<root xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>',
);

function createRevisionElement(tag: string, attrs?: Record<string, string>): Element {
  const element = SYNTHETIC_DOC.createElementNS(
    'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
    tag,
  );
  if (attrs) {
    for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
  }
  return element;
}

export interface RevisionIdState {
  nextId: number;
  /** Canonical decimal identities already present or allocated in this output. */
  usedRevisionIds: Set<string>;
  /** Track which run elements have already been wrapped. */
  wrappedRuns: Set<Element>;
}

export function createRevisionIdState(preservedRoots: readonly Element[] = []): RevisionIdState {
  const state: RevisionIdState = {
    nextId: 1,
    usedRevisionIds: new Set(),
    wrappedRuns: new Set(),
  };
  for (const root of preservedRoots) seedRevisionIdsFromMarkup(state, root);
  return state;
}

function canonicalDecimalId(value: string): string | null {
  const collapsed = value.trim();
  if (!/^[+-]?\d+$/.test(collapsed)) return null;
  try {
    return BigInt(collapsed).toString();
  } catch {
    return null;
  }
}

/**
 * Reserve every numeric `w:id` in markup that can survive into the comparison
 * output. Numeric aliases such as `1`, `01`, and `+1` reserve one identity.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
 * @see https://github.com/UseJunior/safe-docx/issues/446
 */
export function seedRevisionIdsFromMarkup(state: RevisionIdState, root: Element): void {
  const visit = (element: Element): void => {
    const rawId = element.getAttribute('w:id');
    if (rawId !== null) {
      const canonical = canonicalDecimalId(rawId);
      if (canonical !== null) state.usedRevisionIds.add(canonical);
    }
    for (const child of childElements(element)) visit(child);
  };
  visit(root);
}

export function allocateRevisionId(state: RevisionIdState): number {
  while (state.usedRevisionIds.has(String(state.nextId))) state.nextId++;
  const id = state.nextId++;
  state.usedRevisionIds.add(String(id));
  return id;
}

/** Elements that each carry one revision identifier; see `REVISION_ANNOTATION_ELEMENT_NAMES`. */
export const REVISION_ANNOTATION_LOCAL_NAMES: ReadonlySet<string> = new Set(REVISION_ANNOTATION_ELEMENT_NAMES);

const MC_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006';

/**
 * The revision annotations under `root` in document order, each with the
 * `*RangeEnd` markers that close it. Content inside `mc:Fallback` is skipped:
 * a consumer processes either the `mc:Choice` or the fallback copy of the same
 * content, never both (Part 3 §9.3), so the two copies do not form
 * duplicates.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
 */
export function collectRevisionAnnotations(root: Element): Array<{ element: Element; ends: Element[] }> {
  const out: Array<{ element: Element; ends: Element[] }> = [];
  const open = new Map<string, Array<{ element: Element; ends: Element[] }>>();
  const visit = (element: Element): void => {
    if (element.namespaceURI === MC_NS && element.localName === 'Fallback') return;
    if (element.namespaceURI === W_NS) {
      const name = element.localName;
      const raw = element.getAttributeNS(W_NS, 'id') ?? '';
      const id = canonicalDecimalId(raw) ?? raw;
      if (REVISION_ANNOTATION_LOCAL_NAMES.has(name)) {
        const entry = { element, ends: [] as Element[] };
        out.push(entry);
        if (name.endsWith('RangeStart')) {
          const key = `${name.slice(0, -'Start'.length)}:${id}`;
          const stack = open.get(key) ?? [];
          stack.push(entry);
          open.set(key, stack);
        }
      } else if (name.endsWith('RangeEnd')) {
        open.get(`${name.slice(0, -'End'.length)}:${id}`)?.pop()?.ends.push(element);
      }
    }
    for (const child of childElements(element)) visit(child);
  };
  visit(root);
  return out;
}

export interface RenumberRevisionIdOptions {
  /** Identifiers another part of the same document already holds. */
  reserved?: ReadonlySet<string>;
  /**
   * Revisions that keep their identifier ahead of an earlier copy, such as
   * the comparison's own revisions, whose identifiers callers may already
   * hold (revision attributions, selective accept/reject by identifier).
   */
  keep?: (element: Element) => boolean;
}

/**
 * Give every revision under `root` its own identifier. A revision `keep`
 * selects holds its identifier first; otherwise the first annotation that
 * holds an identifier keeps it. Each other copy, and the range end that
 * closes it, gets a fresh identifier from `allocate`.
 *
 * Splitting a run repeats its pending `w:rPrChange` on every fragment, and a
 * run kept from both documents can carry the same pending record twice; each
 * copy must still be its own revision. The identifier carries no meaning
 * beyond identity (author and date stay), and range pairs are renumbered
 * together, so no pairing changes. Returns the number of renumbered
 * annotations.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @see https://github.com/UseJunior/safe-docx/issues/1466
 */
export function renumberDuplicateRevisionIds(
  root: Element,
  allocate: () => number,
  options: RenumberRevisionIdOptions = {},
): number {
  return renumberAnnotations(revisionAnnotationsWithIds(root), allocate, options).size;
}

interface IdentifiedAnnotation {
  element: Element;
  ends: Element[];
  id: string;
}

function revisionAnnotationsWithIds(root: Element): IdentifiedAnnotation[] {
  return collectRevisionAnnotations(root).flatMap(({ element, ends }) => {
    const raw = element.getAttributeNS(W_NS, 'id');
    return raw === null ? [] : [{ element, ends, id: canonicalDecimalId(raw) ?? raw }];
  });
}

/** Renumber repeated identifiers in `annotations` (in order); returns the renumbered elements. */
function renumberAnnotations(
  annotations: readonly IdentifiedAnnotation[],
  allocate: () => number,
  options: RenumberRevisionIdOptions,
): Set<Element> {
  const reserved = options.reserved ?? new Set<string>();
  const owners = new Map<string, Element>();
  if (options.keep) {
    for (const { element, id } of annotations) {
      if (!reserved.has(id) && !owners.has(id) && options.keep(element)) owners.set(id, element);
    }
  }
  const renumbered = new Set<Element>();
  for (const { element, ends, id } of annotations) {
    const owner = owners.get(id);
    if (owner === element) continue;
    if (owner === undefined && !reserved.has(id)) {
      owners.set(id, element);
      continue;
    }
    let fresh = String(allocate());
    while (owners.has(fresh) || reserved.has(fresh)) fresh = String(allocate());
    owners.set(fresh, element);
    element.setAttributeNS(W_NS, 'w:id', fresh);
    for (const end of ends) end.setAttributeNS(W_NS, 'w:id', fresh);
    renumbered.add(element);
  }
  return renumbered;
}

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

const MAIN_STORY_PART = 'word/document.xml';
const PACKAGE_RELATIONSHIPS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
/** Conventional names of the story parts other than the main story. */
const REVISION_STORY_PART = /^word\/(header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/u;
/** Relationship types of the main story's parts that hold their own stories. */
const STORY_RELATIONSHIP_TYPE = /\/officeDocument\/2006\/relationships\/(header|footer|footnotes|endnotes|comments)$/u;

/**
 * The main story first, then every other part that holds a story: each
 * header, footer, footnotes, endnotes or comments part the main story's
 * relationships target (whatever its file name), plus any part with the
 * conventional name.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 */
export async function revisionStoryPartPaths(archive: DocxArchive): Promise<string[]> {
  const paths = new Set(archive.listFiles().filter((path) => REVISION_STORY_PART.test(path)));
  const relationshipsXml = await archive.getFile('word/_rels/document.xml.rels');
  if (relationshipsXml !== null) {
    const relationships = parseXml(relationshipsXml).getElementsByTagNameNS(PACKAGE_RELATIONSHIPS_NS, 'Relationship');
    for (const relationship of Array.from(relationships)) {
      if (relationship.getAttribute('TargetMode') === 'External') continue;
      if (!STORY_RELATIONSHIP_TYPE.test(relationship.getAttribute('Type') ?? '')) continue;
      const target = relationship.getAttribute('Target');
      if (!target) continue;
      const path = normalizeOpcRelationshipTarget({ ownerPart: MAIN_STORY_PART, target }).target;
      if (path && archive.hasFile(path)) paths.add(path);
    }
  }
  paths.delete(MAIN_STORY_PART);
  return [MAIN_STORY_PART, ...[...paths].sort()];
}

/**
 * Make revision identifiers unique across the whole document. Parts are
 * visited main story first; within and across parts a revision whose
 * identifier is already held gets a fresh one above every numeric `w:id` in
 * the package, except that a revision `keep` selects (the comparison's own)
 * holds its identifier first. Returns the input buffer when nothing changes.
 *
 * A header, footer or note compared on its own keeps the identifier of a
 * pending revision it carries from either document, and the main story can
 * hold the same identifier from the other document.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5
 * @see https://github.com/UseJunior/safe-docx/issues/1466
 */
export async function renumberDuplicateRevisionIdsAcrossParts(
  document: Buffer,
  keep?: (element: Element) => boolean,
): Promise<Buffer> {
  const archive = await DocxArchive.load(document);
  const parts: Array<{ path: string; root: Element }> = [];
  const state = createRevisionIdState();
  for (const path of await revisionStoryPartPaths(archive)) {
    const xml = await archive.getFile(path);
    if (xml === null) continue;
    const root = parseXml(xml).documentElement;
    seedRevisionIdsFromMarkup(state, root);
    parts.push({ path, root });
  }
  // Fresh identifiers go above the largest one held, counting only those a
  // number can hold exactly: an identifier at or past 2^53 cannot collide
  // with one allocated below it, and the reservation set compares exact
  // decimal strings. If even the largest exact identifier leaves too little
  // room, allocation fills gaps from 1 instead; it still skips every held one.
  const annotations = parts.flatMap(({ root }) => revisionAnnotationsWithIds(root));
  let maximum = 0;
  for (const id of state.usedRevisionIds) {
    const value = Number(id);
    if (Number.isSafeInteger(value) && value > maximum) maximum = value;
  }
  state.nextId = maximum < Number.MAX_SAFE_INTEGER - annotations.length ? maximum + 1 : 1;
  // One pass over every part in order, so the comparison's own revisions keep
  // their identifiers against a copy in any part.
  const renumbered = renumberAnnotations(annotations, () => allocateRevisionId(state), { keep });
  if (renumbered.size === 0) return document;
  for (const { path, root } of parts) {
    if (!annotations.some(({ element }) => renumbered.has(element) && element.ownerDocument === root.ownerDocument)) continue;
    const serialized = serializeXml(root.ownerDocument!);
    archive.setFile(path, serialized.startsWith('<?xml') ? serialized : XML_DECLARATION + serialized);
  }
  return archive.save();
}

function convertToDeletedText(element: Element): void {
  // An outer deletion cannot own deleted text inside another story (#1749).
  if (element.namespaceURI === W_NS && element.localName === 'txbxContent') return;
  if (element.tagName === 'w:t' || element.tagName === 'w:instrText') {
    const replacement = createRevisionElement(
      element.tagName === 'w:t' ? 'w:delText' : 'w:delInstrText',
    );
    while (element.firstChild) replacement.appendChild(element.firstChild);
    for (let index = 0; index < element.attributes.length; index++) {
      const attribute = element.attributes[index]!;
      replacement.setAttribute(attribute.name, attribute.value);
    }
    element.parentNode?.replaceChild(replacement, element);
    return;
  }
  for (const child of childElements(element)) convertToDeletedText(child);
}

export type TrackChangeTag = 'w:ins' | 'w:del' | 'w:moveFrom' | 'w:moveTo';

export interface WrapRunOptions {
  run: Element;
  tagName: TrackChangeTag;
  author: string;
  /** The `w:date` to write, or `null` for none (see `formatRevisionDate`). */
  dateStr: string | null;
  state: RevisionIdState;
  convertTextToDelText?: boolean;
}

export function wrapRunWithTrackChange(options: WrapRunOptions): boolean {
  const {
    run,
    tagName,
    author,
    dateStr,
    state,
    convertTextToDelText = false,
  } = options;
  if (state.wrappedRuns.has(run) || !run.parentNode) return false;

  if (convertTextToDelText) convertToDeletedText(run);
  const kind = tagName.slice(2) as 'ins' | 'del' | 'moveFrom' | 'moveTo';
  const wrapper = createTrackChangeWrapper(run.ownerDocument!, kind, allocateRevisionId(state), author, dateStr);
  wrapElement(run, wrapper);
  state.wrappedRuns.add(run);
  return true;
}

export function addParagraphMarkRevisionMarker(
  paragraph: Element,
  markerTag: 'w:ins' | 'w:del',
  author: string,
  dateStr: string | null,
  state: RevisionIdState,
): void {
  let paragraphProperties = findChildByTagName(paragraph, 'w:pPr');
  if (!paragraphProperties) {
    paragraphProperties = createRevisionElement('w:pPr');
    paragraph.insertBefore(paragraphProperties, paragraph.firstChild);
  }

  const existingMarker = findParagraphMarkRevisionMarker(paragraphProperties, markerTag);
  let runProperties = findChildByTagName(paragraphProperties, 'w:rPr');
  if (!runProperties) {
    runProperties = createRevisionElement('w:rPr');
    const insertBefore =
      findChildByTagName(paragraphProperties, 'w:sectPr') ??
      findChildByTagName(paragraphProperties, 'w:pPrChange') ??
      null;
    paragraphProperties.insertBefore(runProperties, insertBefore);
  }

  if (existingMarker) {
    existingMarker.setAttribute('w:author', author);
    if (dateStr === null) existingMarker.removeAttribute('w:date');
    else existingMarker.setAttribute('w:date', dateStr);
    if (!existingMarker.getAttribute('w:id')) {
      existingMarker.setAttribute('w:id', String(allocateRevisionId(state)));
    }
    placeParagraphMarkRevisionMarker(runProperties, existingMarker, markerTag);
    return;
  }

  const marker = createTrackChangeWrapper(
    paragraph.ownerDocument!,
    markerTag === 'w:ins' ? 'ins' : 'del',
    allocateRevisionId(state),
    author,
    dateStr,
  );
  placeParagraphMarkRevisionMarker(runProperties, marker, markerTag);
}

/**
 * Keep paragraph-mark revisions in the EG_ParaRPrTrackChanges sequence:
 * ins, del, moveFrom, moveTo, followed by ordinary run properties.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
 * @see https://github.com/UseJunior/safe-docx/issues/941
 */
export function placeParagraphMarkRevisionMarker(
  runProperties: Element,
  marker: Element,
  markerTag: 'w:ins' | 'w:del' | 'w:moveFrom' | 'w:moveTo',
): void {
  const order: readonly string[] = REVISION_WRAPPER_ELEMENT_NAMES;
  const preceding = order.slice(0, order.indexOf(markerTag.slice(2)));
  const insertionSibling = childElements(runProperties).filter(child =>
    child.namespaceURI === W_NS &&
    preceding.includes(child.localName)).pop();
  if (insertionSibling) {
    if (insertionSibling.nextSibling !== marker) insertAfterElement(insertionSibling, marker);
  } else if (runProperties.firstChild !== marker) {
    runProperties.insertBefore(marker, runProperties.firstChild);
  }
}

/**
 * A move in paragraph-mark properties is not a moved-content container.
 * CT_RPr (ordinary run properties) does not admit these paragraph markers.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
 */
export function isParagraphMoveMarker(element: Element): boolean {
  const namespace = W_NS;
  const parent = element.parentNode as Element | null;
  const grandparent = parent?.parentNode as Element | null;
  return element.namespaceURI === namespace && ['moveFrom', 'moveTo'].includes(element.localName) &&
    parent?.namespaceURI === namespace && parent.localName === 'rPr' &&
    grandparent?.namespaceURI === namespace && grandparent.localName === 'pPr';
}

/**
 * Each named range must enclose moved content, not just a paragraph mark.
 * Multiple independently identified wrappers can represent split content.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
 * @see https://github.com/UseJunior/safe-docx/issues/941
 */
export function collectMoveContentIssues(root: Element): string[] {
  const namespace = W_NS;
  const elements = Array.from(root.getElementsByTagName('*'));
  const positions = new Map(elements.map((element, index) => [element, index]));
  const issues: string[] = [];
  const revisionIds = new Set<string>();
  for (const direction of ['moveFrom', 'moveTo']) {
    const content = elements.filter(element => element.namespaceURI === namespace &&
      element.localName === direction && !isParagraphMoveMarker(element));
    const starts = elements.filter(element => element.namespaceURI === namespace &&
      element.localName === `${direction}RangeStart`);
    const covered = new Set<Element>();
    for (const start of starts) {
      const id = start.getAttributeNS(namespace, 'id');
      const startIndex = positions.get(start)!;
      const endIndex = elements.findIndex((element, index) => index > startIndex &&
        element.namespaceURI === namespace && element.localName === `${direction}RangeEnd` &&
        element.getAttributeNS(namespace, 'id') === id);
      const enclosed = content.filter(element => {
        const index = positions.get(element)!;
        return index > startIndex && index < endIndex;
      });
      if (enclosed.length === 0) issues.push(`${direction}:${id}:range-without-content`);
      for (const wrapper of enclosed) covered.add(wrapper);
    }
    for (const wrapper of content) {
      const id = wrapper.getAttributeNS(namespace, 'id') ?? '';
      if (revisionIds.has(id)) issues.push(`${direction}:${id}:duplicate-content-revision-id`);
      revisionIds.add(id);
      if (starts.length > 0 && !covered.has(wrapper)) issues.push(`${direction}:${id}:content-outside-range`);
    }
  }
  return issues;
}

export function findParagraphMarkRevisionMarker(
  paragraphProperties: Element,
  markerTag: 'w:ins' | 'w:del',
): Element | null {
  for (const child of childElements(paragraphProperties)) {
    if (child.tagName !== 'w:rPr') continue;
    const marker = findChildByTagName(child, markerTag);
    if (marker) return marker;
  }
  return null;
}

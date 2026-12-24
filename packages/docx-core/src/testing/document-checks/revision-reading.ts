/**
 * Independent text reader for the accept-all and reject-all checks.
 *
 * This module imports nothing from the product's accept/reject code or the
 * helpers it uses; it shares only namespace URIs (declared locally in
 * package-reader.ts). It reads a story's XML and produces its paragraphs of
 * text in one of three modes:
 *
 * - `accepted`: the text a reader sees with every tracked change accepted.
 * - `rejected`: the text a reader sees with every tracked change rejected.
 * - `as-is`: every `w:t` and `w:delText` counts and nothing is dropped, so
 *   leftover deletions in a product output show up as text.
 *
 * Reading choices for ambiguous constructs are listed in README.md; each one
 * applies identically in all three modes.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5
 */
import {
  MC_NS,
  R_NS,
  W14_NS,
  W15_NS,
  W_NS,
  type PackageContents,
  childElements,
  elementsNS,
  isW,
  loadParts,
  readPackage,
  readRelationships,
  relTypeIs,
  tryParsePart,
} from './package-reader.js';

export type ReadingMode = 'accepted' | 'rejected' | 'as-is';

/** A story part's paragraphs, in document order. */
export interface StoryText {
  part: string;
  paragraphs: string[];
}

/**
 * Inserted run content (`w:ins`) is kept when accepting and dropped when
 * rejecting.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 */
const INSERTED_CONTENT = 'ins';

/**
 * Deleted run content (`w:del`) is dropped when accepting and kept, with its
 * `w:delText` as text, when rejecting.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 */
const DELETED_CONTENT = 'del';

/**
 * Move source content (`w:moveFrom`) reads like a deletion; move destination
 * content (`w:moveTo`) reads like an insertion.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
 */
const MOVE_SOURCE = 'moveFrom';

/**
 * Deleted field instructions (`w:delInstrText`) read exactly like
 * `w:delText`. Reading `w:instrText` like `w:t` is the harness's own
 * projection rule (no field-state tracking); the citation covers only
 * `w:delInstrText`.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.13
 */
export const FIELD_INSTRUCTIONS_READ_AS_TEXT = true;
const MOVE_DESTINATION = 'moveTo';

/** Elements whose subtree never contributes text in any mode. */
const SKIPPED_SUBTREES = new Set([
  'pPr', 'rPr', 'sectPr', 'tblPr', 'tblGrid', 'trPr', 'tcPr', 'tblPrEx',
  'sdtPr', 'sdtEndPr',
  'pPrChange', 'rPrChange', 'sectPrChange', 'tblPrChange', 'trPrChange', 'tcPrChange', 'tblGridChange', 'numberingChange',
]);

/** Containers a paragraph-mark merge never crosses. */
const MERGE_BARRIERS = new Set(['tc', 'tbl', 'footnote', 'endnote', 'comment']);

function dropsContent(local: string, mode: ReadingMode): boolean {
  if (mode === 'accepted') return local === DELETED_CONTENT || local === MOVE_SOURCE;
  if (mode === 'rejected') return local === INSERTED_CONTENT || local === MOVE_DESTINATION;
  return false;
}

/** Every revision marker on a paragraph mark (a mark may be inserted and then deleted). */
function paragraphMarkRevisions(p: Element): string[] {
  const pPr = childElements(p).find((el) => isW(el, 'pPr'));
  const rPr = pPr ? childElements(pPr).find((el) => isW(el, 'rPr')) : undefined;
  if (!rPr) return [];
  return childElements(rPr)
    .filter((el) => isW(el, 'del') || isW(el, 'ins') || isW(el, 'moveFrom') || isW(el, 'moveTo'))
    .map((el) => el.localName);
}

/**
 * A paragraph whose mark is tracked-deleted merges with the following
 * paragraph when accepting; one whose mark is tracked-inserted merges when
 * rejecting. Moved marks read as deleted (source) or inserted (destination).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
 */
export function paragraphMarkMerges(p: Element, mode: ReadingMode): boolean {
  return paragraphMarkRevisions(p).some((kind) => dropsContent(kind, mode));
}

/** Every revision marker on a row (a row may be inserted and then deleted). */
function rowRevisions(tr: Element): string[] {
  const trPr = childElements(tr).find((el) => isW(el, 'trPr'));
  if (!trPr) return [];
  return childElements(trPr).filter((el) => isW(el, 'del') || isW(el, 'ins')).map((el) => el.localName);
}

/**
 * A row marked deleted is dropped when accepting; a row marked inserted is
 * dropped when rejecting.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 */
export function rowIsDropped(tr: Element, mode: ReadingMode): boolean {
  return rowRevisions(tr).some((kind) => dropsContent(kind, mode));
}

/**
 * A cell marked `w:cellDel` is dropped when accepting; a cell marked
 * `w:cellIns` is dropped when rejecting. `w:cellMerge` is not read: it changes
 * vertical merging, not which cells' text exists.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.1
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.2
 */
export function cellIsDropped(tc: Element, mode: ReadingMode): boolean {
  if (mode === 'as-is') return false;
  const tcPr = childElements(tc).find((el) => isW(el, 'tcPr'));
  if (!tcPr) return false;
  const marker = mode === 'accepted' ? 'cellDel' : 'cellIns';
  return childElements(tcPr).some((el) => isW(el, marker));
}

/**
 * A table every one of whose rows is dropped in the reading is gone, so it is
 * not a merge barrier (README: "Rules where the standard is silent").
 */
function tableIsDropped(tbl: Element, mode: ReadingMode): boolean {
  if (mode === 'as-is') return false;
  const { rows, surviving } = countTableRows(tbl, mode);
  return rows > 0 && surviving === 0;
}

/**
 * Count a table's rows with the text walk's traversal: row-level content
 * controls and custom XML are entered, `mc:AlternateContent` reads its first
 * `mc:Choice` only, nested tables are not entered. A row inside a revision
 * wrapper the reading drops counts as a row but never survives. Other
 * children (range markers, bookmarks) hold no rows.
 */
export function countTableRows(tbl: Element, mode: ReadingMode): { rows: number; surviving: number } {
  let rows = 0;
  let surviving = 0;
  const stack: Array<[Element, boolean]> = childElements(tbl).reverse().map((el) => [el, false]);
  while (stack.length > 0) {
    const [el, dropped] = stack.pop()!;
    const pushKids = (node: Element, d: boolean): void => {
      for (const child of childElements(node).reverse()) stack.push([child, d]);
    };
    if (el.namespaceURI === MC_NS) {
      if (el.localName === 'AlternateContent') {
        const choice = childElements(el).find((c) => c.namespaceURI === MC_NS && c.localName === 'Choice');
        if (choice) pushKids(choice, dropped);
      }
      continue;
    }
    if (el.namespaceURI === W_NS) {
      if (SKIPPED_SUBTREES.has(el.localName) || el.localName === 'tbl') continue;
      if (el.localName === 'tr') {
        rows += 1;
        if (!dropped && !(mode !== 'as-is' && rowIsDropped(el, mode))) surviving += 1;
        continue;
      }
      if (dropsContent(el.localName, mode)) { pushKids(el, true); continue; }
    }
    pushKids(el, dropped);
  }
  return { rows, surviving };
}

/** Tables in a story with no row at all (see countTableRows), outside unread markup. */
export function countRowlessTables(root: Element): number {
  const tables = root.getElementsByTagNameNS(W_NS, 'tbl');
  let n = 0;
  for (let i = 0; i < tables.length; i += 1) {
    const tbl = tables.item(i)!;
    if (!inUnreadMarkup(tbl) && countTableRows(tbl, 'as-is').rows === 0) n += 1;
  }
  return n;
}

/**
 * A block-level content control (its `w:sdtContent` holds paragraphs or
 * tables) is a merge barrier (README: "Rules where the standard is silent").
 */
function isBlockLevelSdt(sdt: Element): boolean {
  const content = childElements(sdt).find((el) => isW(el, 'sdtContent'));
  return !!content && childElements(content).some((el) => isW(el, 'p') || isW(el, 'tbl'));
}

/** The only `w:p` of its table cell: never removed as an empty carry. */
function isOnlyParagraphOfCell(p: Element): boolean {
  const parent = p.parentNode as Element | null;
  if (!parent || parent.nodeType !== 1 || !isW(parent, 'tc')) return false;
  return childElements(parent).filter((el) => isW(el, 'p')).length === 1;
}

class ParagraphCollector {
  readonly paragraphs: string[] = [];
  private buffer = '';
  private pending = false;
  private protectedCarry = false;
  /** The last block emitted in this container was a table that survives the reading. */
  private afterTable = false;

  append(text: string): void {
    this.buffer += text;
    this.pending = true;
  }

  /**
   * End a paragraph. When `merge`, its text carries into the next one;
   * `keep` marks a carry that must not be removed even when empty.
   */
  endParagraph(merge: boolean, keep = false): void {
    this.pending = true;
    if (merge) { this.protectedCarry ||= keep; return; }
    this.flush();
  }

  /** Set aside the current paragraph while a nested story (a text box) is read. */
  suspend(): { buffer: string; pending: boolean; protectedCarry: boolean } {
    const saved = { buffer: this.buffer, pending: this.pending, protectedCarry: this.protectedCarry };
    this.buffer = '';
    this.pending = false;
    this.protectedCarry = false;
    return saved;
  }

  resume(saved: { buffer: string; pending: boolean; protectedCarry: boolean }): void {
    this.buffer = saved.buffer;
    this.pending = saved.pending;
    this.protectedCarry = saved.protectedCarry;
  }

  /**
   * Close any carried-over text at a container a merge cannot cross. When
   * `dropEmpty`, an empty carry disappears instead of becoming a paragraph
   * (README: "Rules where the standard is silent").
   */
  barrier(dropEmpty = false, reachingTable = false): void {
    const betweenTables = reachingTable && this.afterTable;
    this.afterTable = false;
    if (!this.pending) return;
    // A paragraph directly between two surviving tables stays: without it
    // the tables would join.
    if (dropEmpty && this.buffer === '' && !this.protectedCarry && !betweenTables) {
      this.pending = false;
      return;
    }
    this.flush();
  }

  /** A surviving table has just ended. */
  tableEnded(): void {
    this.afterTable = true;
  }

  private flush(): void {
    this.afterTable = false;
    this.paragraphs.push(this.buffer);
    this.buffer = '';
    this.pending = false;
    this.protectedCarry = false;
  }
}

/** Note and comment references met while reading. */
export interface ReferenceSink {
  footnote: Set<string>;
  endnote: Set<string>;
  comment: Set<string>;
  /** Every surviving note reference in story order. */
  ordered?: Array<{ kind: 'footnote' | 'endnote'; id: string }>;
}

export interface WalkOptions {
  /** Collects the ids of note and comment references in content the reading keeps. */
  references?: ReferenceSink;
  /** Elements to leave out entirely (used to drop notes and comments whose references are gone). */
  skip?: (el: Element) => boolean;
}

type WalkTask = Element | (() => void);

/**
 * Iterative document-order walk (an explicit stack, so deeply nested
 * documents cannot overflow the call stack). A function on the stack runs
 * when the walk leaves the element that pushed it.
 */
function walk(root: Element, mode: ReadingMode, out: ParagraphCollector, options: WalkOptions): void {
  const stack: WalkTask[] = [];
  const pushChildren = (node: Element): void => {
    const children = childElements(node);
    for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]!);
  };
  // Leaving a cell, note, comment or block content control drops an empty
  // carry, unless the container emitted no paragraph at all: then the empty
  // paragraph is its only content and stays.
  const enterBarrier = (): void => {
    out.barrier(true);
    const start = out.paragraphs.length;
    stack.push(() => out.barrier(out.paragraphs.length > start));
  };
  pushChildren(root);
  while (stack.length > 0) {
    const task = stack.pop()!;
    if (typeof task === 'function') { task(); continue; }
    const el = task;
    if (options.skip?.(el)) continue;
    if (el.namespaceURI === MC_NS) {
      // mc:AlternateContent: read the first mc:Choice only; ignore mc:Fallback.
      if (el.localName === 'AlternateContent') {
        const choice = childElements(el).find((c) => c.namespaceURI === MC_NS && c.localName === 'Choice');
        if (choice) pushChildren(choice);
      }
      continue;
    }
    if (el.namespaceURI !== W_NS) {
      // Foreign elements (drawings, math, extensions) are traversed for
      // nested WordprocessingML text; text boxes are skipped below.
      pushChildren(el);
      continue;
    }
    const local = el.localName;
    if (SKIPPED_SUBTREES.has(local)) continue;
    if (dropsContent(local, mode)) continue;
    switch (local) {
      case 't':
      case 'instrText':
        // Field instructions read exactly like run text, in every mode.
        out.append(el.textContent ?? '');
        break;
      case 'delText':
      case 'delInstrText':
        if (mode !== 'accepted') out.append(el.textContent ?? '');
        break;
      case 'footnoteReference':
      case 'endnoteReference': {
        const id = el.getAttributeNS(W_NS, 'id');
        if (id && options.references) {
          const kind = local === 'footnoteReference' ? 'footnote' : 'endnote';
          options.references[kind].add(id);
          options.references.ordered?.push({ kind, id });
        }
        break;
      }
      case 'commentReference': {
        const id = el.getAttributeNS(W_NS, 'id');
        if (id) options.references?.comment.add(id);
        break;
      }
      case 'txbxContent': {
        // A text box's paragraphs are emitted where the text box occurs,
        // behind a merge barrier; the enclosing paragraph continues after it.
        const saved = out.suspend();
        stack.push(() => { out.barrier(); out.resume(saved); });
        pushChildren(el);
        break;
      }
      case 'tab':
        // w:tab inside w:pPr/w:tabs is a tab stop; pPr is skipped above.
        out.append('\t');
        break;
      case 'br':
      case 'cr':
        out.append('\n');
        break;
      case 'noBreakHyphen':
        out.append('-');
        break;
      case 'p': {
        const merge = mode !== 'as-is' && paragraphMarkMerges(el, mode);
        const keep = merge && isOnlyParagraphOfCell(el);
        stack.push(() => out.endParagraph(merge, keep));
        pushChildren(el);
        break;
      }
      case 'tr':
        if (mode !== 'as-is' && rowIsDropped(el, mode)) break;
        pushChildren(el);
        break;
      case 'tc':
        if (cellIsDropped(el, mode)) break;
        enterBarrier();
        pushChildren(el);
        break;
      case 'tbl':
        if (tableIsDropped(el, mode)) break;
        out.barrier(true, true);
        stack.push(() => { out.barrier(); out.tableEnded(); });
        pushChildren(el);
        break;
      case 'sdt':
        if (isBlockLevelSdt(el)) enterBarrier();
        pushChildren(el);
        break;
      default:
        if (MERGE_BARRIERS.has(local)) enterBarrier();
        pushChildren(el);
    }
  }
}

/** Read the paragraphs of one story root element. */
export function readStoryParagraphs(root: Element, mode: ReadingMode, options: WalkOptions = {}): string[] {
  const out = new ParagraphCollector();
  walk(root, mode, out, options);
  out.barrier(true);
  return out.paragraphs;
}

// ── story discovery ─────────────────────────────────────────────────────────

export type HarnessReadKind = 'NoMainStory' | 'UnparseableStory';

/** The harness could not read a package the product loaded or produced. */
export class HarnessReadError extends Error {
  constructor(readonly kind: HarnessReadKind, detail: string) {
    super(`${kind}: ${detail}`);
  }
}

export type StoryKind = 'main' | 'header' | 'footer' | 'footnotes' | 'endnotes' | 'comments' | 'glossary';

/** One header or footer reference of a section that survives the reading. */
export interface SectionBinding {
  /** Index of the surviving `w:sectPr` in document order. */
  section: number;
  kind: 'header' | 'footer';
  /** `w:type` (default, first, even); absent reads as `default`. */
  type: string;
  part: string;
}

export interface StoryDiscovery {
  main: string;
  parts: string[];
  kinds: Map<string, StoryKind>;
  bindings: SectionBinding[];
}

/** True when `el` sits in markup the reader never reads (an `mc:Fallback`, a later `mc:Choice` or a `*Change` element). */
function inUnreadMarkup(el: Element): boolean {
  for (let node = el.parentNode as Element | null; node && node.nodeType === 1; node = node.parentNode as Element | null) {
    if (node.namespaceURI === MC_NS && node.localName === 'Fallback') return true;
    if (node.namespaceURI === MC_NS && node.localName === 'Choice') {
      const parent = node.parentNode as Element | null;
      const first = parent ? childElements(parent).find((c) => c.namespaceURI === MC_NS && c.localName === 'Choice') : undefined;
      if (first !== node) return true;
    }
    if (node.namespaceURI === W_NS && node.localName.endsWith('Change')) return true;
  }
  return false;
}

/** True when an ancestor of `el` is content the reading drops. */
function inDroppedContent(el: Element, mode: ReadingMode): boolean {
  if (mode === 'as-is') return false;
  for (let node = el.parentNode as Element | null; node && node.nodeType === 1; node = node.parentNode as Element | null) {
    if (node.namespaceURI !== W_NS) continue;
    if (dropsContent(node.localName, mode)) return true;
    if (isW(node, 'tr') && rowIsDropped(node, mode)) return true;
    if (isW(node, 'tc') && cellIsDropped(node, mode)) return true;
  }
  return false;
}

/**
 * The `w:sectPr` elements that survive a reading, in document order. A
 * `w:sectPr` in the properties of a paragraph whose mark merges in the
 * reading goes with the mark (§ 17.13.5.15 covers the mark; for the section
 * properties this follows the product, see README).
 */
export function survivingSectionProperties(mainDoc: Document, mode: ReadingMode): Element[] {
  const all = mainDoc.getElementsByTagNameNS(W_NS, 'sectPr');
  const out: Element[] = [];
  for (let i = 0; i < all.length; i += 1) {
    const sectPr = all.item(i)!;
    if (inUnreadMarkup(sectPr) || inDroppedContent(sectPr, mode)) continue;
    const pPr = sectPr.parentNode as Element | null;
    if (pPr && pPr.nodeType === 1 && isW(pPr, 'pPr')) {
      const p = pPr.parentNode as Element | null;
      if (p && p.nodeType === 1 && isW(p, 'p') && mode !== 'as-is' && paragraphMarkMerges(p, mode)) continue;
    }
    out.push(sectPr);
  }
  return out;
}

/**
 * The stories the checks compare: the main document, every header and footer
 * referenced from a section that survives the reading, footnotes, endnotes,
 * comments and the glossary document. Discovered through relationships,
 * independently of the product, and read whatever their file extension.
 * Stories related to the glossary document are not read.
 *
 * Throws HarnessReadError `NoMainStory` when no main story is positively
 * identified: the officeDocument target must parse to a `w:document` root
 * with a `w:body`.
 */
export async function discoverStories(pkg: PackageContents, mode: ReadingMode = 'as-is'): Promise<StoryDiscovery> {
  const main = readRelationships(pkg, '').find((r) => !r.external && relTypeIs(r, 'officeDocument'));
  if (!main) throw new HarnessReadError('NoMainStory', 'no officeDocument relationship');
  await loadParts(pkg, [main.target]);
  if (!pkg.bytes.has(main.target)) throw new HarnessReadError('NoMainStory', `missing ${main.target}`);
  const mainDoc = tryParsePart(pkg, main.target);
  if (!mainDoc) throw new HarnessReadError('NoMainStory', `${main.target} does not parse`);
  const root = mainDoc.documentElement;
  if (!root || !isW(root, 'document') || !childElements(root).some((el) => isW(el, 'body'))) {
    throw new HarnessReadError('NoMainStory', `${main.target} is not a w:document with a w:body`);
  }
  const kinds = new Map<string, StoryKind>([[main.target, 'main']]);
  const rels = readRelationships(pkg, main.target);
  const byId = new Map(rels.map((r) => [r.id, r]));
  const candidates: Array<[string, StoryKind]> = [];
  const rawBindings: SectionBinding[] = [];
  survivingSectionProperties(mainDoc, mode).forEach((sectPr, section) => {
    for (const ref of childElements(sectPr)) {
      const kind = isW(ref, 'headerReference') ? 'header' : isW(ref, 'footerReference') ? 'footer' : undefined;
      if (!kind) continue;
      const id = ref.getAttributeNS(R_NS, 'id');
      const rel = id ? byId.get(id) : undefined;
      if (!rel || rel.external) continue;
      candidates.push([rel.target, kind]);
      rawBindings.push({ section, kind, type: ref.getAttributeNS(W_NS, 'type') || 'default', part: rel.target });
    }
  });
  const relKinds: Array<[string, StoryKind]> = [['footnotes', 'footnotes'], ['endnotes', 'endnotes'], ['comments', 'comments'], ['glossaryDocument', 'glossary']];
  for (const rel of rels) {
    if (rel.external) continue;
    const match = relKinds.find(([suffix]) => relTypeIs(rel, suffix));
    if (match) candidates.push([rel.target, match[1]]);
  }
  await loadParts(pkg, candidates.map(([target]) => target));
  for (const [target, kind] of candidates) if (pkg.bytes.has(target) && !kinds.has(target)) kinds.set(target, kind);
  const bindings = rawBindings.filter((b) => pkg.bytes.has(b.part));
  return { main: main.target, parts: [...kinds.keys()].sort(), kinds, bindings };
}

/** Story part names (see discoverStories). */
export async function discoverStoryParts(pkg: PackageContents, mode: ReadingMode = 'as-is'): Promise<string[]> {
  return (await discoverStories(pkg, mode)).parts;
}

/** Read a package for story reading: relationship parts first, stories on demand. */
export async function readStoryPackage(data: Uint8Array): Promise<PackageContents> {
  return readPackage(data, { only: (name) => /\.rels$/i.test(name) || name === '[Content_Types].xml' });
}

/** A section's header or footer reference with the text of the part it binds. */
export interface BoundStoryText {
  section: number;
  kind: 'header' | 'footer';
  type: string;
  paragraphs: string[];
}

/** A surviving note reference, in story order, with the paragraphs of the note it points to. */
export interface BoundNoteText {
  story: string;
  kind: 'footnote' | 'endnote';
  /** Null when no note with that id exists. */
  paragraphs: string[] | null;
}

export interface StoryReading {
  stories: StoryText[];
  bindings: BoundStoryText[];
  noteBindings: BoundNoteText[];
}

function parseStory(pkg: PackageContents, part: string): Element {
  const doc = tryParsePart(pkg, part);
  if (!doc) throw new HarnessReadError('UnparseableStory', part);
  return doc.documentElement;
}

/** Ids of every note and comment reference in content the reader reads at all (any mode keeps or drops it). */
function allReferences(root: Element): ReferenceSink {
  const sink: ReferenceSink = { footnote: new Set(), endnote: new Set(), comment: new Set() };
  for (const [local, key] of [['footnoteReference', 'footnote'], ['endnoteReference', 'endnote'], ['commentReference', 'comment']] as const) {
    const refs = root.getElementsByTagNameNS(W_NS, local);
    for (let i = 0; i < refs.length; i += 1) {
      const ref = refs.item(i)!;
      const id = ref.getAttributeNS(W_NS, 'id');
      if (id && !inUnreadMarkup(ref)) sink[key].add(id);
    }
  }
  return sink;
}

/**
 * Ids of the comments a reading drops: those that had references and lost all
 * of them, and every reply below them. `commentsExtended.xml` names a comment
 * by the `w14:paraId` of its last paragraph.
 */
async function droppedComments(
  pkg: PackageContents, main: string, comments: Element, present: Set<string>, kept: Set<string>,
): Promise<Set<string>> {
  const extended = readRelationships(pkg, main).find((r) => !r.external && r.type.endsWith('/commentsExtended'));
  if (extended) await loadParts(pkg, [extended.target]);
  const threads = extended ? tryParsePart(pkg, extended.target) : null;
  const parentOf = new Map<string, string>();
  for (const row of threads ? elementsNS(threads, W15_NS, 'commentEx') : []) {
    const child = row.getAttributeNS(W15_NS, 'paraId');
    const parent = row.getAttributeNS(W15_NS, 'paraIdParent');
    if (child && parent && !parentOf.has(child)) parentOf.set(child, parent);
  }
  const idOf = new Map<string, string>();
  for (const comment of childElements(comments)) {
    const paraId = elementsNS(comment, W_NS, 'p').at(-1)?.getAttributeNS(W14_NS, 'paraId');
    if (paraId) idOf.set(paraId, comment.getAttributeNS(W_NS, 'id') ?? '');
  }
  const lost = (id: string): boolean => present.has(id) && !kept.has(id);
  const dropped = new Set([...present].filter(lost));
  for (const [paraId, id] of idOf) {
    const seen = new Set<string>();
    for (let at = parentOf.get(paraId); at && !seen.has(at); at = parentOf.get(at)) {
      seen.add(at);
      if (lost(idOf.get(at) ?? '')) dropped.add(id);
    }
  }
  return dropped;
}

/**
 * Read every story of a package, with the section bindings of its headers
 * and footers. A story that does not parse throws `UnparseableStory`.
 *
 * Notes: a footnote or endnote all of whose references are dropped in the
 * reading is dropped with them; a note never referenced (separators,
 * continuation notices) stays. Comments follow the same rule, and a comment
 * that is dropped takes its replies with it, as in Word.
 */
export async function readStoryReading(pkg: PackageContents, mode: ReadingMode): Promise<StoryReading> {
  const found = await discoverStories(pkg, mode);
  const kept: ReferenceSink = { footnote: new Set(), endnote: new Set(), comment: new Set() };
  const present: ReferenceSink = { footnote: new Set(), endnote: new Set(), comment: new Set() };
  const addPresent = (root: Element): void => {
    const all = allReferences(root);
    for (const key of ['footnote', 'endnote', 'comment'] as const) for (const id of all[key]) present[key].add(id);
  };
  const texts = new Map<string, string[]>();
  const noteParts: string[] = [];
  const orderedRefs = new Map<string, Array<{ kind: 'footnote' | 'endnote'; id: string }>>();
  for (const part of found.parts) {
    const kind = found.kinds.get(part);
    if (kind === 'footnotes' || kind === 'endnotes') { noteParts.push(part); continue; }
    const root = parseStory(pkg, part);
    const ordered: Array<{ kind: 'footnote' | 'endnote'; id: string }> = [];
    orderedRefs.set(part, ordered);
    const references = kind === 'glossary' ? undefined : { ...kept, ordered };
    texts.set(part, readStoryParagraphs(root, mode, references ? { references } : {}));
    if (kind !== 'glossary') addPresent(root);
  }
  const noteTexts: Record<'footnote' | 'endnote', Map<string, string[]>> = { footnote: new Map(), endnote: new Map() };
  for (const part of noteParts) {
    const root = parseStory(pkg, part);
    const key = found.kinds.get(part) === 'footnotes' ? 'footnote' : 'endnote';
    for (const note of childElements(root)) {
      const id = note.getAttributeNS(W_NS, 'id');
      if (isW(note, key) && id && !noteTexts[key].has(id)) noteTexts[key].set(id, readStoryParagraphs(note, mode));
    }
    const skip = (el: Element): boolean => {
      if (el.parentNode !== root || !isW(el, key)) return false;
      const id = el.getAttributeNS(W_NS, 'id');
      return !!id && present[key].has(id) && !kept[key].has(id);
    };
    texts.set(part, readStoryParagraphs(root, mode, mode === 'as-is' ? { references: kept } : { skip, references: kept }));
    addPresent(root);
  }
  // Comments last: a note that is dropped can hold a comment's only reference.
  for (const part of mode === 'as-is' ? [] : found.parts.filter((p) => found.kinds.get(p) === 'comments')) {
    const root = parseStory(pkg, part);
    const dropped = await droppedComments(pkg, found.main, root, present.comment, kept.comment);
    const skip = (el: Element): boolean =>
      el.parentNode === root && isW(el, 'comment') && dropped.has(el.getAttributeNS(W_NS, 'id') ?? '');
    texts.set(part, readStoryParagraphs(root, mode, { skip }));
  }
  const stories = found.parts.map((part) => ({ part, paragraphs: texts.get(part)! }));
  const bindings = found.bindings.map((b) => ({ section: b.section, kind: b.kind, type: b.type, paragraphs: texts.get(b.part)! }));
  const noteBindings: BoundNoteText[] = [];
  for (const part of found.parts) {
    for (const ref of orderedRefs.get(part) ?? []) {
      noteBindings.push({ story: part, kind: ref.kind, paragraphs: noteTexts[ref.kind].get(ref.id) ?? null });
    }
  }
  return { stories, bindings, noteBindings };
}

/** Read every story of a package. A story that does not parse throws `UnparseableStory`. */
export async function readStories(pkg: PackageContents, mode: ReadingMode): Promise<StoryText[]> {
  return (await readStoryReading(pkg, mode)).stories;
}

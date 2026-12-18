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
  W_NS,
  type PackageContents,
  childElements,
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
 * Field instructions read exactly like run text: `w:instrText` like `w:t`
 * and `w:delInstrText` like `w:delText`, in every mode, with no field-state
 * tracking.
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

class ParagraphCollector {
  readonly paragraphs: string[] = [];
  private buffer = '';
  private pending = false;

  append(text: string): void {
    this.buffer += text;
    this.pending = true;
  }

  /** End a paragraph. When `merge`, its text carries into the next one. */
  endParagraph(merge: boolean): void {
    this.pending = true;
    if (merge) return;
    this.paragraphs.push(this.buffer);
    this.buffer = '';
    this.pending = false;
  }

  /** Set aside the current paragraph while a nested story (a text box) is read. */
  suspend(): { buffer: string; pending: boolean } {
    const saved = { buffer: this.buffer, pending: this.pending };
    this.buffer = '';
    this.pending = false;
    return saved;
  }

  resume(saved: { buffer: string; pending: boolean }): void {
    this.buffer = saved.buffer;
    this.pending = saved.pending;
  }

  /** Close any carried-over text at a container a merge cannot cross. */
  barrier(): void {
    if (!this.pending) return;
    this.paragraphs.push(this.buffer);
    this.buffer = '';
    this.pending = false;
  }
}

type WalkTask = Element | (() => void);

/**
 * Iterative document-order walk (an explicit stack, so deeply nested
 * documents cannot overflow the call stack). A function on the stack runs
 * when the walk leaves the element that pushed it.
 */
function walk(root: Element, mode: ReadingMode, out: ParagraphCollector): void {
  const stack: WalkTask[] = [];
  const pushChildren = (node: Element): void => {
    const children = childElements(node);
    for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]!);
  };
  pushChildren(root);
  while (stack.length > 0) {
    const task = stack.pop()!;
    if (typeof task === 'function') { task(); continue; }
    const el = task;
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
        stack.push(() => out.endParagraph(merge));
        pushChildren(el);
        break;
      }
      case 'tr':
        if (mode !== 'as-is' && rowIsDropped(el, mode)) break;
        pushChildren(el);
        break;
      default:
        if (MERGE_BARRIERS.has(local)) {
          out.barrier();
          stack.push(() => out.barrier());
        }
        pushChildren(el);
    }
  }
}

/** Read the paragraphs of one story root element. */
export function readStoryParagraphs(root: Element, mode: ReadingMode): string[] {
  const out = new ParagraphCollector();
  walk(root, mode, out);
  out.barrier();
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

/**
 * The stories the checks compare: the main document, every header and footer
 * a section references, footnotes, endnotes, comments and the glossary
 * document. Discovered through relationships, independently of the product,
 * and read whatever their file extension. Stories related to the glossary
 * document (its own notes, comments, headers, footers) are not read.
 *
 * Throws HarnessReadError `NoMainStory` when no parseable main story is
 * positively identified.
 */
export async function discoverStoryParts(pkg: PackageContents): Promise<string[]> {
  const main = readRelationships(pkg, '').find((r) => !r.external && relTypeIs(r, 'officeDocument'));
  if (!main) throw new HarnessReadError('NoMainStory', 'no officeDocument relationship');
  await loadParts(pkg, [main.target]);
  if (!pkg.bytes.has(main.target)) throw new HarnessReadError('NoMainStory', `missing ${main.target}`);
  const mainDoc = tryParsePart(pkg, main.target);
  if (!mainDoc) throw new HarnessReadError('NoMainStory', `${main.target} does not parse`);
  const stories = new Set<string>([main.target]);
  const rels = readRelationships(pkg, main.target);
  const byId = new Map(rels.map((r) => [r.id, r]));
  const candidates: string[] = [];
  for (const local of ['headerReference', 'footerReference']) {
    const refs = mainDoc.getElementsByTagNameNS(W_NS, local);
    for (let i = 0; i < refs.length; i += 1) {
      const id = refs.item(i)!.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
      const rel = id ? byId.get(id) : undefined;
      if (rel && !rel.external) candidates.push(rel.target);
    }
  }
  for (const rel of rels) {
    if (rel.external) continue;
    if (relTypeIs(rel, 'footnotes') || relTypeIs(rel, 'endnotes') || relTypeIs(rel, 'comments') || relTypeIs(rel, 'glossaryDocument')) {
      candidates.push(rel.target);
    }
  }
  await loadParts(pkg, candidates);
  for (const target of candidates) if (pkg.bytes.has(target)) stories.add(target);
  return [...stories].sort();
}

/** Read a package for story reading: relationship parts first, stories on demand. */
export async function readStoryPackage(data: Uint8Array): Promise<PackageContents> {
  return readPackage(data, { only: (name) => /\.rels$/i.test(name) || name === '[Content_Types].xml' });
}

/** Read every story of a package. A story that does not parse throws `UnparseableStory`. */
export async function readStories(pkg: PackageContents, mode: ReadingMode): Promise<StoryText[]> {
  return (await discoverStoryParts(pkg)).map((part) => {
    const doc = tryParsePart(pkg, part);
    if (!doc) throw new HarnessReadError('UnparseableStory', part);
    return { part, paragraphs: readStoryParagraphs(doc.documentElement, mode) };
  });
}

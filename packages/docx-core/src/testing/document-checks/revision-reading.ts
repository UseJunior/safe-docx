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
const MOVE_DESTINATION = 'moveTo';

/** Elements whose subtree never contributes text in any mode. */
const SKIPPED_SUBTREES = new Set([
  'pPr', 'rPr', 'sectPr', 'tblPr', 'tblGrid', 'trPr', 'tcPr', 'tblPrEx',
  'instrText', 'delInstrText',
  'sdtPr', 'sdtEndPr',
  'txbxContent',
  'pPrChange', 'rPrChange', 'sectPrChange', 'tblPrChange', 'trPrChange', 'tcPrChange', 'tblGridChange', 'numberingChange',
]);

/** Containers a paragraph-mark merge never crosses. */
const MERGE_BARRIERS = new Set(['tc', 'tbl', 'footnote', 'endnote', 'comment']);

function dropsContent(local: string, mode: ReadingMode): boolean {
  if (mode === 'accepted') return local === DELETED_CONTENT || local === MOVE_SOURCE;
  if (mode === 'rejected') return local === INSERTED_CONTENT || local === MOVE_DESTINATION;
  return false;
}

function paragraphMarkRevision(p: Element): string | null {
  const pPr = childElements(p).find((el) => isW(el, 'pPr'));
  const rPr = pPr ? childElements(pPr).find((el) => isW(el, 'rPr')) : undefined;
  if (!rPr) return null;
  for (const el of childElements(rPr)) {
    if (isW(el, 'del') || isW(el, 'ins') || isW(el, 'moveFrom') || isW(el, 'moveTo')) return el.localName;
  }
  return null;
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
  const kind = paragraphMarkRevision(p);
  if (!kind) return false;
  return dropsContent(kind, mode);
}

function rowRevision(tr: Element): string | null {
  const trPr = childElements(tr).find((el) => isW(el, 'trPr'));
  if (!trPr) return null;
  for (const el of childElements(trPr)) {
    if (isW(el, 'del') || isW(el, 'ins')) return el.localName;
  }
  return null;
}

/**
 * A row marked deleted is dropped when accepting; a row marked inserted is
 * dropped when rejecting.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 */
export function rowIsDropped(tr: Element, mode: ReadingMode): boolean {
  const kind = rowRevision(tr);
  return kind !== null && dropsContent(kind, mode);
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
        out.append(el.textContent ?? '');
        break;
      case 'delText':
        if (mode !== 'accepted') out.append(el.textContent ?? '');
        break;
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

/**
 * The stories the checks compare: the main document, every header and footer
 * a section references, footnotes, endnotes, comments and the glossary
 * document. Discovered through relationships, independently of the product.
 */
export function discoverStoryParts(pkg: PackageContents): string[] {
  const main = readRelationships(pkg, '').find((r) => !r.external && relTypeIs(r, 'officeDocument'));
  if (!main || !pkg.bytes.has(main.target)) return [];
  const stories = new Set<string>([main.target]);
  const rels = readRelationships(pkg, main.target);
  const byId = new Map(rels.map((r) => [r.id, r]));
  const mainDoc = tryParsePart(pkg, main.target);
  if (mainDoc) {
    for (const local of ['headerReference', 'footerReference']) {
      const refs = mainDoc.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', local);
      for (let i = 0; i < refs.length; i += 1) {
        const id = refs.item(i)!.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
        const rel = id ? byId.get(id) : undefined;
        if (rel && !rel.external && pkg.bytes.has(rel.target)) stories.add(rel.target);
      }
    }
  }
  for (const rel of rels) {
    if (rel.external || !pkg.bytes.has(rel.target)) continue;
    if (relTypeIs(rel, 'footnotes') || relTypeIs(rel, 'endnotes') || relTypeIs(rel, 'comments') || relTypeIs(rel, 'glossaryDocument')) {
      stories.add(rel.target);
    }
  }
  return [...stories].sort();
}

/** Read every story of a package. Unparseable stories read as no paragraphs. */
export function readStories(pkg: PackageContents, mode: ReadingMode): StoryText[] {
  return discoverStoryParts(pkg).map((part) => {
    const doc = tryParsePart(pkg, part);
    return { part, paragraphs: doc ? readStoryParagraphs(doc.documentElement, mode) : [] };
  });
}

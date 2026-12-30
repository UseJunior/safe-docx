/**
 * extract_revisions — walk tracked-change markup in a story (the document
 * body, or a header, footer, note, comment or glossary part) and return
 * structured per-paragraph revision records with before/after text. The
 * property-change records of the style and numbering definition parts are
 * reported separately by {@link extractDefinitionRevisions}.
 *
 * Algorithm:
 * 1. Clone DOM twice → acceptChanges() on one, rejectChanges() on the other
 * 2. Walk the *original* tracked DOM in document order, visiting every w:tr
 *    and every w:p (including inside w:tc table cells)
 * 3. For each table row whose w:trPr carries a row-level marker (w:ins, w:del,
 *    w:trPrChange), emit one `scope: 'row'` record keyed by the row's first
 *    paragraph, with the whole-row text before/after
 * 4. For each paragraph with revision wrappers, look up before_text (rejected clone)
 *    and after_text (accepted clone) by _bk_* bookmark ID (or, for a paragraph
 *    without one, by a marker stamped on an internal copy before cloning)
 * 5. Collect individual revision entries with type, text, author, and the
 *    markup's w:id / w:date when present
 * 6. Join comments by anchoredParagraphId
 * 7. Apply offset/limit pagination
 */

import { OOXML } from './namespaces.js';
import { acceptChanges } from './accept_changes.js';
import { rejectChanges } from './reject_changes.js';
import { RANGE_MARKUP_BLOCK_SIBLING_LOCALS, findFollowingSiblingParagraph } from './paragraph_structure.js';
import { getParagraphText } from './text.js';
import { getParagraphBookmarkId, findParagraphByBookmarkId } from './bookmarks.js';
import type { Comment } from './comments.js';
import { appendAll } from './bounded_spread.js';
import { listStylePropertyChanges } from './style_revisions.js';
import { listNumberingPropertyChanges } from './numbering_revisions.js';

const W_NS = OOXML.W_NS;

// ── Types ───────────────────────────────────────────────────────────

export type RevisionType =
  | 'INSERTION'
  | 'DELETION'
  | 'MOVE_FROM'
  | 'MOVE_TO'
  | 'FORMAT_CHANGE'
  | 'ROW_INSERTION'
  | 'ROW_DELETION'
  | 'CELL_INSERTION'
  | 'CELL_DELETION';

export type RevisionEntry = {
  type: RevisionType;
  text: string;
  author: string;
  /** `w:id` of the revision element, when the markup carries one. */
  id?: string;
  /** `w:date` of the revision element (ISO 8601), when the markup carries one. */
  date?: string;
};

/**
 * The story a revision record comes from. Content stories are the ones the
 * accept/reject sweeps visit; `style_definitions` and `numbering_definitions`
 * are the definition parts whose property-change records accept/reject also
 * resolve.
 */
export type RevisionStory =
  | 'body'
  | 'header'
  | 'footer'
  | 'footnote'
  | 'endnote'
  | 'comment'
  | 'glossary'
  | 'style_definitions'
  | 'numbering_definitions';

/** What a definition-part record (`scope: 'definition'`) revises. */
export type DefinitionRevisionTarget = {
  /**
   * `style`: a style definition; `table_style_condition`: a table style's
   * conditional override (`w:tblStylePr`); `document_defaults`:
   * `w:pPrDefault` / `w:rPrDefault`; `numbering_level`: a level (`w:lvl`) of
   * an abstract numbering definition or of a numbering instance's override.
   */
  kind: 'style' | 'table_style_condition' | 'document_defaults' | 'numbering_level';
  /** The property container the record revises. */
  property: 'pPr' | 'rPr' | 'trPr' | 'tcPr';
  style_id?: string;
  /** `w:type` of the table-style conditional override. */
  condition?: string;
  abstract_num_id?: string;
  num_id?: string;
  ilvl?: string;
};

export type RevisionComment = {
  author: string;
  text: string;
  date: string | null;
  replies?: RevisionComment[];
};

export type ParagraphRevision = {
  /**
   * The paragraph's session `_bk_*` id. `null` when the paragraph carries
   * none (a side story the session has not indexed, or a definition record).
   */
  para_id: string | null;
  /**
   * `row` on table-row records: the record describes the whole `w:tr`
   * (a row inserted or deleted as a unit, or a row property change) rather
   * than one paragraph. `para_id` is then the row's first paragraph, and
   * `before_text` / `after_text` are the row's cell texts joined by tabs
   * (paragraphs within a cell joined by newlines).
   *
   * `cell` on table-cell records: a cell inserted or deleted (`w:cellIns`,
   * `w:cellDel`), a merge revision (`w:cellMerge`) or a cell property change
   * (`w:tcPrChange`); `para_id` is the cell's first paragraph and the texts
   * are the cell's paragraphs joined by newlines. `table` on records for a
   * table property or grid change (`w:tblPrChange`, `w:tblGridChange`),
   * keyed by the table's first paragraph, with empty texts. `section` on a
   * body-level section property change, `range` on a custom XML range
   * revision outside any paragraph, and `block` on an insertion, deletion or
   * move wrapper that sits at block level rather than inside a paragraph;
   * these have `para_id: null` and empty texts (a `block` entry carries the
   * wrapped text). These revisions live outside a paragraph, so the paragraph walk
   * alone would miss them, although accept/reject resolve them.
   *
   * `definition` on records from a definition part (a style or numbering
   * level property change); `definition` then says what was revised and the
   * texts are empty. Paragraph records omit `scope`.
   */
  scope?: 'row' | 'cell' | 'table' | 'section' | 'range' | 'block' | 'definition';
  /** Package part the record comes from, when the caller named it. */
  part?: string;
  /** Story the record comes from, when the caller named the part. */
  story?: RevisionStory;
  /** Present on `scope: 'definition'` records. */
  definition?: DefinitionRevisionTarget;
  before_text: string;
  after_text: string;
  revisions: RevisionEntry[];
  comments: RevisionComment[];
};

export type ExtractRevisionsResult = {
  changes: ParagraphRevision[];
  total_changes: number;
  has_more: boolean;
};

// ── Internal helpers ────────────────────────────────────────────────

function isW(node: Node, localName: string): node is Element {
  return (
    node.nodeType === 1 &&
    (node as Element).namespaceURI === W_NS &&
    (node as Element).localName === localName
  );
}

// Revision wrapper local names
const REVISION_WRAPPER_LOCALS = new Set(['ins', 'del', 'moveFrom', 'moveTo']);

// Property change local names
const PR_CHANGE_LOCALS = new Set([
  'rPrChange', 'pPrChange', 'sectPrChange',
  'tblPrChange', 'trPrChange', 'tcPrChange',
]);

/** Custom XML range revision starts and the revision type each records. */
const CUSTOM_XML_RANGE_STARTS: ReadonlyArray<[string, RevisionType]> = [
  ['customXmlInsRangeStart', 'INSERTION'],
  ['customXmlDelRangeStart', 'DELETION'],
  ['customXmlMoveFromRangeStart', 'MOVE_FROM'],
  ['customXmlMoveToRangeStart', 'MOVE_TO'],
];
const CUSTOM_XML_RANGE_START_TYPES = new Map<string, RevisionType>(CUSTOM_XML_RANGE_STARTS);

/** Content revision wrappers and the revision type each records. */
const CONTENT_WRAPPER_TYPES = new Map<string, RevisionType>([
  ['ins', 'INSERTION'],
  ['del', 'DELETION'],
  ['moveFrom', 'MOVE_FROM'],
  ['moveTo', 'MOVE_TO'],
]);

/** The tracked insertion of the paragraph's mark: w:pPr > w:rPr > w:ins. */
function insertedMark(p: Element): Element | undefined {
  return directChildren(p, 'pPr').flatMap((pPr) => directChildren(pPr, 'rPr')).flatMap((rPr) => directChildren(rPr, 'ins'))[0];
}

/** Inline elements that only hold content. Most take no revision of their own, so an inserted one is one whose content is. */
const INLINE_WRAPPERS = new Set(['hyperlink', 'sdt', 'sdtContent', 'smartTag', 'customXml', 'fldSimple', 'dir', 'bdo']);
const WRAPPER_PROPERTIES = new Set(['pPr', 'sdtPr', 'sdtEndPr', 'smartTagPr', 'customXmlPr', 'fldData']);

/** The pieces of content in a paragraph, those inside links, content controls and the like included. */
function contentPieces(owner: Element): Element[] {
  return Array.from(owner.childNodes).filter((child): child is Element => child.nodeType === 1).flatMap((child) => {
    if (child.namespaceURI !== W_NS) return [child];
    if (WRAPPER_PROPERTIES.has(child.localName) || RANGE_MARKUP_BLOCK_SIBLING_LOCALS.has(child.localName)) return [];
    return INLINE_WRAPPERS.has(child.localName) ? contentPieces(child) : [child];
  });
}

/** True iff every piece of a paragraph's content is a tracked insertion (`w:ins` / `w:moveTo`); an empty paragraph too. */
function holdsOnlyInsertedContent(p: Element): boolean {
  return contentPieces(p).every((piece) => isW(piece, 'ins') || isW(piece, 'moveTo'));
}

/** The paragraph directly before `p`, bookmark and comment marks between them aside. */
function precedingParagraph(p: Element): Element | undefined {
  for (let node = p.previousSibling; node; node = node.previousSibling) {
    if (node.nodeType !== 1) continue;
    if (isW(node, 'p')) return node;
    if (!RANGE_MARKUP_BLOCK_SIBLING_LOCALS.has((node as Element).localName)) return undefined;
  }
  return undefined;
}

/**
 * Check if a paragraph is entirely inserted: its mark is, or all its content.
 * Such paragraphs have no "before" state — they didn't exist before the edit.
 */
function paragraphIsEntirelyInserted(p: Element): boolean {
  return !!insertedMark(p) || (holdsOnlyInsertedContent(p) && contentPieces(p).length > 0);
}

/**
 * The new paragraphs after `p`, when `p` was there before and the inserted
 * breaks from its own on open them. The last mark of a story cannot be
 * removed, so paragraphs inserted there are tracked by the break before each,
 * and Reject All leaves the text of `p` in the last of them. That one's
 * `w:pPrChange` gives `p` its own properties back, and is no change of its words.
 *
 * None in a split paragraph, where the text after the break is not inserted,
 * and none after an inserted paragraph that carries its own break.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 * @see https://github.com/UseJunior/safe-docx/issues/2116
 */
function paragraphsOpenedByInsertedBreaks(p: Element): Element[] {
  if (!insertedMark(p)) return [];
  if (holdsOnlyInsertedContent(p)) {
    if (contentPieces(p).length > 0) return [];
    // An empty paragraph after another inserted break is not the first of them.
    const before = precedingParagraph(p);
    if (before && insertedMark(before)) return [];
  }
  const opened: Element[] = [];
  for (let next = findFollowingSiblingParagraph(p); next; next = findFollowingSiblingParagraph(next)) {
    if (!holdsOnlyInsertedContent(next)) return [];
    opened.push(next);
    if (!insertedMark(next)) return opened;
  }
  return [];
}

/**
 * True iff nothing but range marks and section properties follows `p` in its
 * story, cell or content control, or a table comes next. Only there is a new
 * paragraph left with an untracked mark.
 */
function endsStoryOrPrecedesTable(p: Element): boolean {
  for (let node = p.nextSibling; node; node = node.nextSibling) {
    if (node.nodeType !== 1 || isW(node, 'sectPr') || RANGE_MARKUP_BLOCK_SIBLING_LOCALS.has((node as Element).localName)) continue;
    return isW(node, 'tbl');
  }
  return !(p.parentNode && isW(p.parentNode, 'customXml'));
}

/**
 * Check if a paragraph is entirely deleted (all content is inside w:del).
 * Such paragraphs have no "after" state — they were fully removed.
 */
function paragraphIsEntirelyDeleted(p: Element): boolean {
  // Check for paragraph-level deletion marker: w:pPr > w:rPr > w:del
  for (let i = 0; i < p.childNodes.length; i++) {
    const child = p.childNodes[i]!;
    if (!isW(child, 'pPr')) continue;
    for (let j = 0; j < child.childNodes.length; j++) {
      if (!isW(child.childNodes[j]!, 'rPr')) continue;
      for (let k = 0; k < child.childNodes[j]!.childNodes.length; k++) {
        if (isW(child.childNodes[j]!.childNodes[k]!, 'del')) return true;
      }
    }
  }
  // Check if all content-bearing children are inside w:del
  let hasContent = false;
  for (let i = 0; i < p.childNodes.length; i++) {
    const child = p.childNodes[i]!;
    if (child.nodeType !== 1) continue;
    const el = child as Element;
    if (el.namespaceURI !== W_NS) continue;
    const local = el.localName;
    if (local === 'pPr' || local === 'bookmarkStart' || local === 'bookmarkEnd') continue;
    if (local === 'del' || local === 'moveFrom') { hasContent = true; continue; }
    // Any content outside del/moveFrom means not entirely deleted
    if (local === 'r' || local === 'ins' || local === 'moveTo') return false;
  }
  return hasContent;
}

/**
 * Elements that own the revision markup beneath them. Text-box content
 * (`w:txbxContent`) holds block-level content (its schema type
 * `CT_TxbxContent` is `EG_BlockLevelElts` in the Transitional wml.xsd), so a
 * wrapper directly inside it sits at block level and no enclosing paragraph
 * owns it.
 */
const OWNER_LOCALS = new Set(['p', 'tbl', 'tr', 'tc', 'txbxContent']);

/** True when `node` is an element that owns the revision markup beneath it. */
function isOwnerElement(node: Node): boolean {
  return node.nodeType === 1 && (node as Element).namespaceURI === W_NS && OWNER_LOCALS.has((node as Element).localName);
}

/**
 * The revision elements of one kind that belong to paragraph `p`: those whose
 * nearest paragraph, table, row, cell or text-box content ancestor is `p`
 * itself. A paragraph holding a text box (`w:txbxContent`) contains the text
 * box's own block content, whose revisions are reported by its own records,
 * never a second time by the enclosing paragraph.
 */
function ownedRevisionElements(p: Element, localName: string): Element[] {
  const owned: Element[] = [];
  const all = p.getElementsByTagNameNS(W_NS, localName);
  for (let i = 0; i < all.length; i++) {
    const el = all[i]!;
    let cur: Node | null = el.parentNode;
    while (cur && cur !== p) {
      if (isOwnerElement(cur)) break;
      cur = cur.parentNode;
    }
    if (cur === p) owned.push(el);
  }
  return owned;
}

/**
 * Check if a paragraph contains any revision wrappers or property change records.
 */
function paragraphHasRevisions(p: Element): boolean {
  // Check for revision wrappers (w:ins, w:del, w:moveFrom, w:moveTo)
  for (const local of REVISION_WRAPPER_LOCALS) {
    if (ownedRevisionElements(p, local).length > 0) return true;
  }
  // Check for property change records
  for (const local of PR_CHANGE_LOCALS) {
    if (ownedRevisionElements(p, local).length > 0) return true;
  }
  // Check for custom XML range revisions
  for (const [local] of CUSTOM_XML_RANGE_STARTS) {
    if (ownedRevisionElements(p, local).length > 0) return true;
  }
  return false;
}

/**
 * Extract text content from an element's w:t and w:delText children (recursive through runs).
 */
function getRevisionText(el: Element): string {
  const parts: string[] = [];
  const ts = el.getElementsByTagNameNS(W_NS, 't');
  for (let i = 0; i < ts.length; i++) {
    parts.push(ts[i]!.textContent ?? '');
  }
  const delTs = el.getElementsByTagNameNS(W_NS, 'delText');
  for (let i = 0; i < delTs.length; i++) {
    parts.push(delTs[i]!.textContent ?? '');
  }
  return parts.join('');
}

function getAttr(el: Element, localName: string): string {
  return el.getAttributeNS(W_NS, localName) ?? el.getAttribute(`w:${localName}`) ?? '';
}

/**
 * Build one revision entry from a revision element, carrying its `w:id` and
 * `w:date` when the markup has them (both are optional in the schema, and
 * comparison output from some engines omits them).
 */
function makeEntry(el: Element, type: RevisionType, text: string): RevisionEntry {
  const entry: RevisionEntry = { type, text, author: getAttr(el, 'author') };
  const id = getAttr(el, 'id');
  if (id) entry.id = id;
  const date = getAttr(el, 'date');
  if (date) entry.date = date;
  return entry;
}

/**
 * Collect individual revision entries from a paragraph's revision wrappers.
 */
function collectRevisionEntries(p: Element): RevisionEntry[] {
  const entries: RevisionEntry[] = [];

  // Content wrappers. Paragraph-level markers of w:ins / w:del (inside
  // pPr/rPr) mark the paragraph mark itself, not content, and are skipped.
  const wrappers: ReadonlyArray<[string, RevisionType, boolean]> = [
    ['ins', 'INSERTION', true],
    ['del', 'DELETION', true],
    ['moveFrom', 'MOVE_FROM', false],
    ['moveTo', 'MOVE_TO', false],
  ];
  for (const [localName, type, skipParagraphMark] of wrappers) {
    for (const el of ownedRevisionElements(p, localName)) {
      if (skipParagraphMark && isInsidePPrOrRPr(el, p)) continue;
      entries.push(makeEntry(el, type, getRevisionText(el)));
    }
  }

  // Collect FORMAT_CHANGE from *PrChange records
  for (const localName of PR_CHANGE_LOCALS) {
    for (const el of ownedRevisionElements(p, localName)) {
      entries.push(makeEntry(el, 'FORMAT_CHANGE', ''));
    }
  }

  // Custom XML range revisions (the range's own start marker; its content is
  // reported by the wrappers above when it carries any)
  for (const [localName, type] of CUSTOM_XML_RANGE_STARTS) {
    for (const el of ownedRevisionElements(p, localName)) {
      entries.push(makeEntry(el, type, ''));
    }
  }

  return entries;
}

// ── Table-row revisions ─────────────────────────────────────────────

function directChildren(el: Element, localName: string): Element[] {
  const out: Element[] = [];
  for (let i = 0; i < el.childNodes.length; i++) {
    const child = el.childNodes[i]!;
    if (isW(child, localName)) out.push(child);
  }
  return out;
}

/**
 * The row-level revision markers of a `w:tr`: direct children of its `w:trPr`
 * that revise the row itself rather than wrapping a span of content.
 *
 * An empty `w:del` under `w:trPr` marks the enclosing row as a tracked
 * deletion, an empty `w:ins` marks it as a tracked insertion, and
 * `w:trPrChange` records a revision to the row's properties. None of them
 * imply a revision state for the row's cell content, which is revision-marked
 * independently and reported by the per-paragraph walk.
 *
 * A `w:tblPrExChange` under the row's `w:tblPrEx` records a revision to the
 * row's table-property exceptions and is reported with the row too.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
 * @see https://github.com/UseJunior/safe-docx/issues/868
 */
function rowRevisionMarkers(tr: Element): Element[] {
  const markers: Element[] = [];
  for (const trPr of directChildren(tr, 'trPr')) {
    for (let i = 0; i < trPr.childNodes.length; i++) {
      const child = trPr.childNodes[i]!;
      if (isW(child, 'ins') || isW(child, 'del') || isW(child, 'trPrChange')) {
        markers.push(child);
      }
    }
  }
  for (const tblPrEx of directChildren(tr, 'tblPrEx')) {
    appendAll(markers, directChildren(tblPrEx, 'tblPrExChange'));
  }
  return markers;
}

/** The cell-level revision markers of a `w:tc`, all children of its `w:tcPr`. */
function cellRevisionMarkers(tc: Element): Element[] {
  const markers: Element[] = [];
  for (const tcPr of directChildren(tc, 'tcPr')) {
    for (let i = 0; i < tcPr.childNodes.length; i++) {
      const child = tcPr.childNodes[i]!;
      if (isW(child, 'cellIns') || isW(child, 'cellDel') || isW(child, 'cellMerge') || isW(child, 'tcPrChange')) {
        markers.push(child);
      }
    }
  }
  return markers;
}

/** The table-level revision markers of a `w:tbl`: its property and grid changes. */
function tableRevisionMarkers(tbl: Element): Element[] {
  return [
    ...directChildren(tbl, 'tblPr').flatMap((tblPr) => directChildren(tblPr, 'tblPrChange')),
    ...directChildren(tbl, 'tblGrid').flatMap((grid) => directChildren(grid, 'tblGridChange')),
  ];
}

/** The cell's own paragraphs' text, joined by newlines. */
function getCellText(tc: Element): string {
  return cellParagraphs(tc).map(getParagraphText).join('\n');
}

/**
 * Children of `el` with the given local name, looking through the structured
 * document tag and custom XML wrappers the schema allows at that level
 * (`w:sdt > w:sdtContent > …`, `w:customXml > …`), but never into a nested
 * table: `w:tbl` is not a wrapper, and its cells belong to another row.
 */
function ownChildrenThroughWrappers(el: Element, localName: string): Element[] {
  const out: Element[] = [];
  for (let i = 0; i < el.childNodes.length; i++) {
    const child = el.childNodes[i]!;
    if (isW(child, localName)) {
      out.push(child);
    } else if (isW(child, 'sdt')) {
      for (const content of directChildren(child, 'sdtContent')) {
        appendAll(out, ownChildrenThroughWrappers(content, localName));
      }
    } else if (isW(child, 'customXml')) {
      appendAll(out, ownChildrenThroughWrappers(child, localName));
    }
  }
  return out;
}

/** The row's own cells, including cells wrapped in `w:sdt` / `w:customXml`. */
function rowCells(tr: Element): Element[] {
  return ownChildrenThroughWrappers(tr, 'tc');
}

/** The cell's own paragraphs, including ones wrapped in `w:sdt` / `w:customXml`; paragraphs of a nested table are excluded. */
function cellParagraphs(tc: Element): Element[] {
  return ownChildrenThroughWrappers(tc, 'p');
}

/**
 * The first paragraph in the row's own cells (not one inside a nested table),
 * falling back to the first descendant paragraph when the row has none of its
 * own. It keys the row record (`para_id`); the row itself is found in the
 * accepted/rejected clones through its own stamp.
 */
function firstRowParagraph(tr: Element): Element | null {
  for (const tc of rowCells(tr)) {
    const p = cellParagraphs(tc)[0];
    if (p) return p;
  }
  return tr.getElementsByTagNameNS(W_NS, 'p').item(0);
}

/**
 * Whole-row text: each of the row's own cells' own paragraphs joined by
 * newlines, cells joined by tabs. Uses the same visible-text rule as
 * paragraph records. Content of a nested table is not part of the row text.
 */
function getRowText(tr: Element): string {
  return rowCells(tr)
    .map((tc) => cellParagraphs(tc).map(getParagraphText).join('\n'))
    .join('\t');
}

/**
 * Check if an element is nested inside w:pPr or w:rPr within the given paragraph.
 * These are paragraph-level revision markers, not content revisions.
 */
function isInsidePPrOrRPr(el: Element, paragraph: Element): boolean {
  let cur: Node | null = el.parentNode;
  while (cur && cur !== paragraph) {
    if (cur.nodeType === 1) {
      const cel = cur as Element;
      if (cel.namespaceURI === W_NS && cel.localName === 'pPr') return true;
      const parent = cel.parentNode as Element | null;
      if (cel.namespaceURI === W_NS && cel.localName === 'rPr' &&
          parent && parent.namespaceURI === W_NS && parent.localName === 'pPr') {
        return true;
      }
    }
    cur = cur.parentNode;
  }
  return false;
}

/**
 * Convert a Comment (from getComments()) to a RevisionComment.
 */
function commentToRevisionComment(c: Comment): RevisionComment {
  const rc: RevisionComment = {
    author: c.author,
    text: c.text,
    date: c.date || null,
  };
  if (c.replies.length > 0) {
    rc.replies = c.replies.map(commentToRevisionComment);
  }
  return rc;
}

// ── Paragraph lookup across the accepted / rejected clones ──────────

/**
 * Namespace of the marker attribute stamped on every paragraph of the
 * internal working copy, so a paragraph without a session `_bk_*` bookmark
 * (a header, footer, note or comment the session has not indexed) can still
 * be found in the accepted and rejected clones. The working copy is never
 * serialized, so the attribute never reaches the package.
 */
const STAMP_NS = 'urn:usejunior:safe-docx:extract-revisions';
const STAMP_LOCAL = 'k';
/**
 * Elements stamped. Rows and cells are stamped as well as paragraphs: a row
 * or cell survives accept/reject as a whole or not at all, while its first
 * paragraph can be merged away (rejecting an inserted paragraph mark), so a
 * row or cell is found through its own stamp, never through a paragraph.
 */
const STAMPED_LOCALS = ['p', 'tr', 'tc'] as const;

function stampElements(doc: Document): void {
  for (const local of STAMPED_LOCALS) {
    const elements = doc.getElementsByTagNameNS(W_NS, local);
    for (let i = 0; i < elements.length; i++) {
      elements[i]!.setAttributeNS(STAMP_NS, `xr:${STAMP_LOCAL}`, `${local}${i}`);
    }
  }
}

function stampOf(el: Element): string {
  return el.getAttributeNS(STAMP_NS, STAMP_LOCAL) || '';
}

function indexStamps(doc: Document): Map<string, Element> {
  const index = new Map<string, Element>();
  for (const local of STAMPED_LOCALS) {
    const elements = doc.getElementsByTagNameNS(W_NS, local);
    for (let i = 0; i < elements.length; i++) {
      const el = elements[i]!;
      const stamp = stampOf(el);
      if (stamp && !index.has(stamp)) index.set(stamp, el);
    }
  }
  return index;
}

/** How a paragraph of the working copy is found again in a clone. */
type ParagraphKey = { bookmarkId: string | null; stamp: string };

/**
 * Classify a story part by its root element: the main document, a header or
 * footer, the footnotes, endnotes or comments part, or the glossary
 * document. Classifying by root rather than by part name keeps the result
 * right whatever path the package stores the part at. `null` for any other
 * root.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.4
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.3
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.15
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.6
 * @see https://github.com/UseJunior/safe-docx/issues/1643
 */
export function classifyRevisionStory(doc: Document): RevisionStory | null {
  const root = doc.documentElement;
  if (!root || root.namespaceURI !== W_NS) return null;
  switch (root.localName) {
    case 'document': return 'body';
    case 'hdr': return 'header';
    case 'ftr': return 'footer';
    case 'footnotes': return 'footnote';
    case 'endnotes': return 'endnote';
    case 'comments': return 'comment';
    case 'glossaryDocument': return 'glossary';
    default: return null;
  }
}

// ── Public API ──────────────────────────────────────────────────────

/**
 * Extract structured revision data from a story with tracked changes: the
 * main document (its `w:body`), or a header, footer, footnotes, endnotes,
 * comments or glossary part (its root element). `doc` is not modified.
 *
 * @param doc - The original story DOM with tracked changes
 * @param comments - Comments from getComments() (with anchoredParagraphId resolved)
 * @param opts - Pagination options: offset (0-based) and limit. `part` tags
 *   every record with that part name and its story (`story`, or the story
 *   {@link classifyRevisionStory} derives from the root element).
 */
export function extractRevisions(
  doc: Document,
  comments: Comment[],
  opts?: { offset?: number; limit?: number; part?: string; story?: RevisionStory },
): ExtractRevisionsResult {
  // Work on a copy: paragraphs are stamped so ones without a session
  // bookmark can be found again in the accepted and rejected clones.
  const source = doc.cloneNode(true) as Document;
  const isMainDocument = source.documentElement?.namespaceURI === W_NS
    && source.documentElement.localName === 'document';
  const root = isMainDocument
    ? source.getElementsByTagNameNS(W_NS, 'body').item(0)
    : source.documentElement;
  if (!root) {
    return { changes: [], total_changes: 0, has_more: false };
  }
  stampElements(source);

  // Clone DOM twice and apply accept/reject
  const acceptedDoc = source.cloneNode(true) as Document;
  const rejectedDoc = source.cloneNode(true) as Document;
  acceptChanges(acceptedDoc);
  rejectChanges(rejectedDoc);
  const acceptedStamps = indexStamps(acceptedDoc);
  const rejectedStamps = indexStamps(rejectedDoc);
  const locate = (which: 'accepted' | 'rejected', key: ParagraphKey): Element | null => {
    if (key.bookmarkId) {
      return findParagraphByBookmarkId(which === 'accepted' ? acceptedDoc : rejectedDoc, key.bookmarkId);
    }
    return (which === 'accepted' ? acceptedStamps : rejectedStamps).get(key.stamp) ?? null;
  };
  const keyOf = (p: Element): ParagraphKey => ({ bookmarkId: getParagraphBookmarkId(p), stamp: stampOf(p) });
  /** A row or cell's copy in a clone, by its own stamp. */
  const locateStamped = (which: 'accepted' | 'rejected', el: Element): Element | null =>
    (which === 'accepted' ? acceptedStamps : rejectedStamps).get(stampOf(el)) ?? null;
  const origin: Pick<ParagraphRevision, 'part' | 'story'> = {};
  if (opts?.part) {
    origin.part = opts.part;
    const story = opts.story ?? classifyRevisionStory(doc);
    if (story) origin.story = story;
  }

  // Build comment lookup by anchoredParagraphId
  const commentsByParaId = new Map<string, Comment[]>();
  for (const c of comments) {
    if (c.anchoredParagraphId) {
      const existing = commentsByParaId.get(c.anchoredParagraphId);
      if (existing) {
        existing.push(c);
      } else {
        commentsByParaId.set(c.anchoredParagraphId, [c]);
      }
    }
  }

  const changedParagraphs: ParagraphRevision[] = [];

  // A row inserted or deleted as a whole, or a row property change, lives in
  // w:tr > w:trPr and is invisible to a per-paragraph walk. Report it as one
  // record for the row, keyed by the row's first paragraph, in document order
  // (the w:tr precedes its paragraphs, so the row record precedes theirs).
  const visitRow = (tr: Element): void => {
    const markers = rowRevisionMarkers(tr);
    if (markers.length === 0) return;

    // A row with no paragraph (no cells) still reports its markers, with a
    // null paragraph id.
    const first = firstRowParagraph(tr);
    const paraId = first ? getParagraphBookmarkId(first) : null;
    const rowIn = (which: 'accepted' | 'rejected'): string => {
      const row = locateStamped(which, tr);
      return row ? getRowText(row) : '';
    };

    const isInserted = markers.some((m) => m.localName === 'ins');
    const isDeleted = markers.some((m) => m.localName === 'del');
    const rowText = getRowText(tr);

    // An inserted row does not exist once rejected; a deleted row does not
    // exist once accepted. Do not look those up: the row's bookmarks leave
    // with it, so a lookup could only hit some other paragraph.
    const beforeText = isInserted ? '' : rowIn('rejected');
    const afterText = isDeleted ? '' : rowIn('accepted');

    const revisions = markers.map((marker) => {
      if (marker.localName === 'ins') return makeEntry(marker, 'ROW_INSERTION', rowText);
      if (marker.localName === 'del') return makeEntry(marker, 'ROW_DELETION', rowText);
      return makeEntry(marker, 'FORMAT_CHANGE', '');
    });

    // Comments are anchored to paragraphs, not rows; they stay on the
    // paragraph record so they are never reported twice.
    changedParagraphs.push({
      para_id: paraId,
      scope: 'row',
      ...origin,
      before_text: beforeText,
      after_text: afterText,
      revisions,
      comments: [],
    });
  };

  /**
   * The paragraphs that an inserted break before them opens, each with that
   * break where it is the paragraph's own revision: at the end of a story or
   * before a table. Elsewhere it may belong to an empty paragraph before.
   */
  const openingBreaks = new Map<Element, Element | undefined>();

  const visitParagraph = (p: Element): void => {
    // Paragraphs are visited in document order, so before those that they open.
    const opened = paragraphsOpenedByInsertedBreaks(p);
    const last = opened.at(-1);
    const listed = !!last && endsStoryOrPrecedesTable(last);
    opened.forEach((next, index) => openingBreaks.set(next, listed ? insertedMark(opened[index - 1] ?? p) : undefined));
    const openingBreak = openingBreaks.get(p);
    if (!openingBreak && !paragraphHasRevisions(p)) return;

    const key = keyOf(p);
    const paraId = key.bookmarkId;

    // Detect entirely-inserted/deleted paragraphs to avoid stale bookmark lookups.
    // When rejectChanges() removes an inserted paragraph, it relocates bookmarks
    // to adjacent paragraphs, which would give the wrong before_text.
    const isFullyInserted = openingBreaks.has(p) || paragraphIsEntirelyInserted(p);
    const isFullyDeleted = paragraphIsEntirelyDeleted(p);

    // Look up before_text in rejected clone by bookmark
    let beforeText: string;
    // An unchanged paragraph's text stands in the last paragraph opened after it.
    const joined = holdsOnlyInsertedContent(p) ? undefined : last;
    if (joined) {
      const rejectedP = locate('rejected', keyOf(joined));
      beforeText = rejectedP ? getParagraphText(rejectedP) : '';
    } else if (isFullyInserted) {
      beforeText = ''; // Didn't exist before
    } else {
      const rejectedP = locate('rejected', key);
      beforeText = rejectedP ? getParagraphText(rejectedP) : '';
    }

    // Look up after_text in accepted clone by bookmark
    let afterText: string;
    if (isFullyDeleted) {
      afterText = ''; // Doesn't exist after
    } else {
      const acceptedP = locate('accepted', key);
      afterText = acceptedP ? getParagraphText(acceptedP) : '';
    }

    // Collect revision entries
    const revisions = collectRevisionEntries(p);
    // Nothing in an empty new paragraph may be inserted but the break before it.
    if (openingBreak && !revisions.some(({ type }) => type === 'INSERTION' || type === 'MOVE_TO')) {
      revisions.unshift(makeEntry(openingBreak, 'INSERTION', ''));
    }

    // Skip structurally-empty paragraphs with only paragraph-level markers
    // (e.g. empty inserted paragraphs from comparison engines with pPr/rPr/ins only)
    if (revisions.length === 0 && beforeText === '' && afterText === '') return;
    // A paragraph that only carries the break of the paragraphs inserted after it
    if (joined && revisions.length === 0 && beforeText === afterText) return;

    // Associate comments
    const paraComments = paraId ? commentsByParaId.get(paraId) ?? [] : [];
    const revisionComments = paraComments.map(commentToRevisionComment);

    changedParagraphs.push({
      para_id: paraId,
      ...origin,
      before_text: beforeText,
      after_text: afterText,
      revisions,
      comments: revisionComments,
    });
  };

  // A cell inserted, deleted, merge-revised or with a property change lives
  // in w:tc > w:tcPr, outside every paragraph: one record per cell, keyed by
  // the cell's first paragraph, with the cell's texts.
  const visitCell = (tc: Element): void => {
    const markers = cellRevisionMarkers(tc);
    if (markers.length === 0) return;
    const firstP = cellParagraphs(tc)[0] ?? tc.getElementsByTagNameNS(W_NS, 'p').item(0);
    const cellText = getCellText(tc);
    const isInserted = markers.some((m) => m.localName === 'cellIns');
    const isDeleted = markers.some((m) => m.localName === 'cellDel');
    const cellIn = (which: 'accepted' | 'rejected'): string => {
      const cell = locateStamped(which, tc);
      return cell ? getCellText(cell) : '';
    };
    changedParagraphs.push({
      para_id: firstP ? getParagraphBookmarkId(firstP) : null,
      scope: 'cell',
      ...origin,
      before_text: isInserted ? '' : cellIn('rejected'),
      after_text: isDeleted ? '' : cellIn('accepted'),
      revisions: markers.map((marker) => {
        if (marker.localName === 'cellIns') return makeEntry(marker, 'CELL_INSERTION', cellText);
        if (marker.localName === 'cellDel') return makeEntry(marker, 'CELL_DELETION', cellText);
        return makeEntry(marker, 'FORMAT_CHANGE', '');
      }),
      comments: [],
    });
  };

  // Records whose revision is not tied to one paragraph's text: a table
  // property or grid change, a body-level section property change, or a
  // custom XML range revision outside any paragraph.
  const pushStructural = (scope: 'table' | 'section' | 'range' | 'block', paraId: string | null, revisions: RevisionEntry[]): void => {
    if (revisions.length === 0) return;
    changedParagraphs.push({
      para_id: paraId,
      scope,
      ...origin,
      before_text: '',
      after_text: '',
      revisions,
      comments: [],
    });
  };

  // Pre-order walk of the original tracked DOM. This visits the same w:p
  // elements in the same order as getElementsByTagNameNS('p') did (including
  // paragraphs nested in text boxes), and additionally sees every w:tbl, w:tr
  // and w:tc, and the revision markers that sit outside any paragraph.
  // `insideParagraph`: the nearest paragraph / table / row / cell ancestor
  // is a paragraph, which then reports this element's revisions itself.
  // True when a content wrapper lies between `el` and its nearest owner; that
  // wrapper's block record reports `el`'s formatting change.
  const wrappedBeforeOwner = (el: Element): boolean => {
    for (let cur: Node | null = el.parentNode; cur && cur !== root; cur = cur.parentNode) {
      if (isOwnerElement(cur)) return false;
      if (cur.nodeType === 1 && (cur as Element).namespaceURI === W_NS && CONTENT_WRAPPER_TYPES.has((cur as Element).localName)) return true;
    }
    return false;
  };
  const walk = (el: Element, insideParagraph: boolean): void => {
    const rangeType = el.namespaceURI === W_NS ? CUSTOM_XML_RANGE_START_TYPES.get(el.localName) : undefined;
    const self: Element = el; // not narrowed by the isW() guards below
    const parent = el.parentNode;
    const blockType = el.namespaceURI === W_NS && !(parent && isW(parent, 'trPr'))
      ? CONTENT_WRAPPER_TYPES.get(el.localName)
      : undefined;
    if (isW(el, 'tbl')) {
      const firstP = el.getElementsByTagNameNS(W_NS, 'p').item(0);
      pushStructural('table', firstP ? getParagraphBookmarkId(firstP) : null,
        tableRevisionMarkers(el).map((m) => makeEntry(m, 'FORMAT_CHANGE', '')));
    } else if (isW(el, 'tr')) {
      visitRow(el);
    } else if (isW(el, 'tc')) {
      visitCell(el);
    } else if (isW(el, 'p')) {
      visitParagraph(el);
    } else if (!insideParagraph && isW(el, 'sectPr')) {
      pushStructural('section', null, directChildren(el, 'sectPrChange').map((m) => makeEntry(m, 'FORMAT_CHANGE', '')));
    } else if (!insideParagraph && rangeType) {
      pushStructural('range', null, [makeEntry(el, rangeType, '')]);
    } else if (!insideParagraph && isW(el, 'rPrChange') && !wrappedBeforeOwner(el)) {
      // A run property change that neither a paragraph nor a block wrapper
      // owns: in block-level math (m:r > w:rPr) or a block content control's
      // end properties (w:sdtEndPr > w:rPr).
      pushStructural('block', null, [makeEntry(el, 'FORMAT_CHANGE', '')]);
    } else if (!insideParagraph && blockType) {
      // A content wrapper at block level (body, cell, note, comment): no
      // paragraph owns it. Row markers under w:trPr are the row record's.
      // Run property changes of the wrapped runs belong to the nearest
      // enclosing wrapper, so nested wrappers never report them twice. A
      // paragraph, table, row, cell or text box inside the wrapper owns its
      // own changes and reports them in its own record.
      const formatChanges = Array.from(self.getElementsByTagNameNS(W_NS, 'rPrChange')).filter((change) => {
        let cur: Node | null = change.parentNode;
        while (cur && cur !== self) {
          if (isOwnerElement(cur)) return false;
          if (cur.nodeType === 1 && (cur as Element).namespaceURI === W_NS && CONTENT_WRAPPER_TYPES.has((cur as Element).localName)) return false;
          cur = cur.parentNode;
        }
        return cur === self;
      });
      pushStructural('block', null, [
        makeEntry(self, blockType, getRevisionText(self)),
        ...formatChanges.map((change) => makeEntry(change, 'FORMAT_CHANGE', '')),
      ]);
    }
    // Same ownership rule as ownedRevisionElements: the nearest paragraph,
    // table, row, cell or text-box content owns what lies beneath it, so the
    // block content of a text box takes its markup back from the paragraph
    // holding the text box.
    const childInsideParagraph = isW(el, 'p') ? true : isOwnerElement(el) ? false : insideParagraph;
    for (let i = 0; i < el.childNodes.length; i++) {
      const child = el.childNodes[i]!;
      if (child.nodeType === 1) walk(child as Element, childInsideParagraph);
    }
  };
  walk(root, false);

  // Apply pagination
  const totalChanges = changedParagraphs.length;
  const offset = opts?.offset ?? 0;
  const limit = opts?.limit ?? totalChanges;
  const page = changedParagraphs.slice(offset, offset + limit);
  const hasMore = offset + limit < totalChanges;

  return {
    changes: page,
    total_changes: totalChanges,
    has_more: hasMore,
  };
}

/** A definition part to report: its part name and a DOM of it. */
export type DefinitionPartInput = { part: string; doc: Document };

/**
 * Report the property-change records of the style-definitions and
 * numbering-definitions parts as `scope: 'definition'` records: one per
 * record, with the part, the story (`style_definitions` /
 * `numbering_definitions`) and what the record revises. These are exactly
 * the records accept/reject resolve in those parts
 * ({@link listStylePropertyChanges}, {@link listNumberingPropertyChanges});
 * the parts hold no story text, so `before_text` / `after_text` are empty.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.9.6
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @see https://github.com/UseJunior/safe-docx/issues/1643
 */
export function extractDefinitionRevisions(parts: {
  styles?: DefinitionPartInput | null;
  numbering?: DefinitionPartInput | null;
}): ParagraphRevision[] {
  const records: ParagraphRevision[] = [];
  const push = (part: string, story: RevisionStory, record: Element, definition: DefinitionRevisionTarget): void => {
    records.push({
      para_id: null,
      scope: 'definition',
      part,
      story,
      definition,
      before_text: '',
      after_text: '',
      revisions: [makeEntry(record, 'FORMAT_CHANGE', '')],
      comments: [],
    });
  };
  if (parts.styles) {
    for (const change of listStylePropertyChanges(parts.styles.doc)) {
      const definition: DefinitionRevisionTarget = {
        kind: change.hostKind === 'style'
          ? 'style'
          : change.hostKind === 'tblStylePr' ? 'table_style_condition' : 'document_defaults',
        property: change.containerName,
      };
      if (change.styleId) definition.style_id = change.styleId;
      if (change.tableStyleCondition) definition.condition = change.tableStyleCondition;
      push(parts.styles.part, 'style_definitions', change.record, definition);
    }
  }
  if (parts.numbering) {
    for (const change of listNumberingPropertyChanges(parts.numbering.doc)) {
      const definition: DefinitionRevisionTarget = {
        kind: 'numbering_level',
        property: change.containerName,
        ilvl: change.ilvl,
      };
      if (change.abstractNumId !== undefined) definition.abstract_num_id = change.abstractNumId;
      if (change.numId !== undefined) definition.num_id = change.numId;
      push(parts.numbering.part, 'numbering_definitions', change.record, definition);
    }
  }
  return records;
}

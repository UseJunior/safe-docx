/**
 * Unchanged-run elision: compare only what changed, then put the rest back.
 *
 * Comparison memory and time grow with the whole document, because every
 * stage (story preparation, tagged construction, publication, the
 * Accept/Reject proof) walks all of it. Most redlines change a few clauses of
 * a long contract. So before comparing, both bodies are split into top-level
 * blocks, unchanged blocks are paired by their XML, and the middle of each
 * long run of unchanged blocks is replaced, on both sides, by one marker
 * paragraph. The ordinary comparison then runs on the reduced pair, with
 * every changed window still in one document, so a move between windows is
 * still found and the proof still covers every change. Each marker in the
 * redline is then replaced by the revised side's blocks it stood for.
 *
 * A block is set aside only when nothing about it depends on the rest of the
 * document (see {@link isSelfContainedBlock}), and only inside a run long
 * enough to be worth it, with context blocks kept at both ends. If a marker
 * does not come back exactly once and unchanged, the caller compares the
 * full documents instead.
 *
 * The identifiers of revisions, and of bookmarks the comparison creates, are
 * the one visible difference: the comparison allocates them from a counter
 * that advances for every element it considers, so they depend on how much
 * unchanged content was compared.
 * `w:id` only has to be unique, and the identifiers the set-aside blocks
 * hold stay reserved, so none is reused.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1740
 */

import type { WmlElement } from '@usejunior/docx-core';
import {
  advanceListLabel,
  DocxArchive,
  isBlankedParagraphWithDeletedMark,
  parseNumberingXml,
  parseStylesXml,
  parseXml,
  resolveParagraphNumbering,
} from '@usejunior/docx-core';
import { XMLSerializer } from '@xmldom/xmldom';
import { countWordprocessingParagraphs } from '../admission.js';
import { checkTimeBudget, currentTimeBudget } from '../timeBudget.js';
import { MAX_WEIGHTED_CELLS } from '../weightedAlignment.js';
import { GENERATED_NAME_PREFIX, renameBookmarkTargetsInXml } from './bookmarkProjectionCompatibility.js';
import { numberingListMembership } from './numberingIntegration.js';
import { revisionStoryPartPaths } from './revisionMarkup.js';
import { alignmentKey } from './taggedTreeConstruction.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const W14_NS = 'http://schemas.microsoft.com/office/word/2010/wordml';

/** Unchanged blocks kept at each end of a set-aside run, as alignment context. */
export const ELISION_CONTEXT_BLOCKS = 2;
/** The shortest run worth setting aside: shorter runs are compared as they are. */
export const MIN_ELIDED_BLOCKS = 8;

const MARKER_PREFIX = 'safe-docx-elided:';
/** Name of the hidden bookmark a marker uses to hold its run's highest bookmark id. */
const RESERVED_BOOKMARK_PREFIX = '_SafeDocxElided';
const MARKER_SUFFIX = '';
const RESERVE_NS = 'urn:usejunior:docx-compare:elided';

interface Block {
  start: number;
  end: number;
  /** Qualified name as written, e.g. `w:p`. */
  name: string;
}

interface ElidedRun {
  original: [number, number];
  revised: [number, number];
}

export interface ElisionPlan {
  original: Buffer;
  /** The marker paragraph each run was replaced with, by marker index. */
  markers: string[];
  revised: Buffer;
  /** Paragraphs the reduced pair still holds, marker paragraphs included. */
  paragraphs: { original: number; revised: number };
  /** Top-level body blocks set aside on each side. */
  elidedBlocks: number;
  /**
   * The key the plan expects the comparison to align each child of the
   * reduced bodies by, and whether it was read exactly (a key holding
   * identifiers the comparison rewrites first is only known up to equality).
   */
  alignment: { original: string[]; revised: string[]; exact: { original: boolean[]; revised: boolean[] } };
  /** The revised blocks each marker stands for, re-serialized, by marker index. */
  restore: string[];
  /** The revised document's root start tag, which binds the prefixes `restore` uses. */
  restoreRoot: string;
}

/** Index just past the `>` that ends the tag starting at `open`, honouring quoted values; -1 if unterminated. */
function tagEnd(xml: string, open: number): number {
  let quote = '';
  for (let index = open + 1; index < xml.length; index++) {
    const char = xml[index]!;
    if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '>') {
      return index + 1;
    }
  }
  return -1;
}

/** The qualified name of the tag at `open` (start or end tag). */
function tagName(xml: string, open: number): string {
  let index = open + 1;
  if (xml[index] === '/') index += 1;
  const start = index;
  while (index < xml.length && !/[\s/>]/u.test(xml[index]!)) index += 1;
  return xml.slice(start, index);
}

/**
 * The attributes of the start tag `tag` (from `<` through `>`), in order, as
 * `[qualified name, raw value]`, or undefined unless the whole tag reads as
 * a name followed by `name = "value"` or `name = 'value'` pairs. Read in
 * sequence, so text inside one value is never taken for another attribute.
 */
function startTagAttributes(tag: string): Array<[string, string]> | undefined {
  const name = tagName(tag, 0);
  if (!name || tag[1] === '/' || tag[1] === '!' || tag[1] === '?') return undefined;
  const attribute = /\s+([^\s=/>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/uy;
  const attributes: Array<[string, string]> = [];
  let at = 1 + name.length;
  for (;;) {
    attribute.lastIndex = at;
    const match = attribute.exec(tag);
    if (!match) break;
    attributes.push([match[1]!, match[2] ?? match[3]!]);
    at = attribute.lastIndex;
  }
  return /^\s*\/?>$/u.test(tag.slice(at)) ? attributes : undefined;
}

/**
 * The top-level children of `w:body` as source offsets, or undefined when the
 * body cannot be read this simply (no body, or markup this scan does not
 * model). Comments, processing instructions and CDATA between blocks are
 * skipped; one inside a block belongs to that block.
 */
function bodyBlocks(xml: string): { blocks: Block[]; bodyClose: number } | undefined {
  const bodyOpen = xml.search(/<w:body[\s>]/u);
  if (bodyOpen < 0) return undefined;
  let at = tagEnd(xml, bodyOpen);
  if (at < 0 || xml[at - 2] === '/') return undefined;
  // A declaration on the body would scope prefixes the block checks read by spelling.
  if (/\sxmlns(?::|\s*=)/u.test(xml.slice(bodyOpen, at))) return undefined;
  const blocks: Block[] = [];
  let depth = 0;
  let blockStart = -1;
  let blockName = '';
  while (at < xml.length) {
    const open = xml.indexOf('<', at);
    if (open < 0) return undefined;
    if (xml.startsWith('<!--', open)) {
      const end = xml.indexOf('-->', open + 4);
      if (end < 0) return undefined;
      at = end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', open)) {
      const end = xml.indexOf(']]>', open + 9);
      if (end < 0) return undefined;
      at = end + 3;
      continue;
    }
    if (xml.startsWith('<?', open)) {
      const end = xml.indexOf('?>', open + 2);
      if (end < 0) return undefined;
      at = end + 2;
      continue;
    }
    if (xml.startsWith('<!', open)) return undefined;
    const end = tagEnd(xml, open);
    if (end < 0) return undefined;
    const name = tagName(xml, open);
    if (xml[open + 1] === '/') {
      if (depth === 0) return name === 'w:body' ? { blocks, bodyClose: open } : undefined;
      depth -= 1;
      if (depth === 0) {
        if (name !== blockName) return undefined;
        blocks.push({ start: blockStart, end, name: blockName });
      }
    } else if (xml[end - 2] === '/') {
      if (depth === 0) blocks.push({ start: open, end, name });
    } else {
      if (depth === 0) {
        blockStart = open;
        blockName = name;
      }
      depth += 1;
    }
    at = end;
  }
  return undefined;
}

/**
 * Elements whose meaning reaches outside their block, or that tie it to
 * other package parts or to a revision already in the input. Matched by
 * local name under any prefix, so an unfamiliar prefix errs toward keeping
 * the block.
 */
const CROSS_BLOCK_ELEMENTS = new RegExp(
  '<(?:[\\w.-]+:)?(?:' + [
    'sectPr', 'sectPrChange', 'fldSimple',
    'commentReference', 'footnoteReference', 'endnoteReference',
    'moveFrom', 'moveTo', 'moveFromRangeStart', 'moveFromRangeEnd', 'moveToRangeStart', 'moveToRangeEnd',
    'ins', 'del', 'pPrChange', 'rPrChange', 'tblPrChange', 'tblPrExChange', 'trPrChange', 'tcPrChange',
    'tblGridChange', 'numberingChange', 'cellIns', 'cellDel', 'cellMerge',
    'customXmlInsRangeStart', 'customXmlInsRangeEnd', 'customXmlDelRangeStart', 'customXmlDelRangeEnd',
    'customXmlMoveFromRangeStart', 'customXmlMoveFromRangeEnd', 'customXmlMoveToRangeStart', 'customXmlMoveToRangeEnd',
    'permStart', 'permEnd', 'pict', 'drawing', 'object', 'AlternateContent', 'txbxContent', 'altChunk', 'subDoc',
    'dataBinding', 'commentRangeStart', 'commentRangeEnd',
  ].join('|') + ')[\\s/>]',
  'u',
);

/**
 * Whether every tag in `xml` is written the plain way the checks below read
 * by spelling: attribute values in double quotes with no entity or character
 * references, no space around `=`, no namespace declaration (so `w` and `r`
 * keep the bindings the root gives them), and no comment, processing
 * instruction or CDATA section. Word writes blocks this way; anything else
 * is compared rather than proven.
 */
function hasPlainTagSyntax(xml: string): boolean {
  let at = 0;
  while (at < xml.length) {
    const open = xml.indexOf('<', at);
    if (open < 0) return true;
    if (xml[open + 1] === '!' || xml[open + 1] === '?') return false;
    const end = tagEnd(xml, open);
    if (end < 0) return false;
    const tag = xml.slice(open, end);
    // A `>` before the tag's own end sits inside a value, where the range and field patterns would stop early.
    if (/['&]|\s=|=\s|\sxmlns[:=]/u.test(tag) || tag.indexOf('>') !== tag.length - 1) return false;
    at = end;
  }
  return true;
}

/**
 * Whether a top-level block can be set aside: a paragraph or table, written
 * plainly (see {@link hasPlainTagSyntax}), that holds no cross-block element,
 * no relationship reference (`r:` attribute), no complex field that opens,
 * separates or closes outside it, no bookmark that starts or ends outside it
 * or whose id is not a plain decimal, and no comment range (comment ids are
 * renumbered across a range, its reference and its comment together). Such a
 * block, unchanged, is copied through the comparison as it is; nothing
 * elsewhere reads it.
 */
export function isSelfContainedBlock(xml: string, name: string): boolean {
  if (name !== 'w:p' && name !== 'w:tbl') return false;
  if (!hasPlainTagSyntax(xml)) return false;
  if (CROSS_BLOCK_ELEMENTS.test(xml) || /\sr:[\w.-]+=/u.test(xml)) return false;
  let depth = 0;
  for (const match of xml.matchAll(/<(?:[\w.-]+:)?fldChar\b[^>]*/gu)) {
    const type = match[0].match(/\sw:fldCharType="([^"]*)"/u)?.[1];
    if (type === 'begin') depth += 1;
    else if (type === 'end') depth -= 1;
    else if (type !== 'separate') return false;
    if (depth < 0 || (type === 'separate' && depth === 0)) return false;
  }
  if (depth !== 0) return false;
  // The comparison reads bookmark ids as numbers; only the plain spelling is reserved and counted as the same id.
  // Ids past 2^53 are ignored by the comparison's allocator, so a marker could not reserve them.
  for (const match of xml.matchAll(/<w:bookmark(?:Start|End)\b[^>]*/gu)) {
    const id = /\sw:id="(0|[1-9]\d*)"/u.exec(match[0])?.[1];
    if (id === undefined || !Number.isSafeInteger(Number(id))) return false;
  }
  const ids = (tag: string): string => [...xml.matchAll(new RegExp(`<w:${tag}\\b[^>]*?\\sw:id="([^"]*)"`, 'gu'))]
    .map((match) => match[1]).sort().join('\u0000');
  return ids('bookmarkStart') === ids('bookmarkEnd') &&
    ids('commentRangeStart') === ids('commentRangeEnd');
}

/**
 * Whether each top-level block starts outside every complex field, from the
 * `w:fldChar` types the story scan read in document order (parsed and decoded
 * as the comparison and its bookmark rewriter read them). A block inside a
 * field that opens in an earlier block is part of that field even when it
 * holds no field character of its own (an instruction-only paragraph, a TOC
 * entry), so it is not self-contained. Unbalanced field characters leave
 * every later block inside.
 */
function outsideComplexFields(fieldCharacters: ReadonlyArray<readonly string[]>): boolean[] {
  let depth = 0;
  return fieldCharacters.map((types) => {
    const outside = depth === 0;
    for (const type of types) {
      if (depth < 0) break;
      if (type === 'begin') depth += 1;
      else if (type === 'end') depth -= 1;
    }
    return outside;
  });
}

/**
 * A block's identity for pairing: its XML with the revision-session stamps
 * removed from its start tags (`w:rsid*`, and `w14:paraId`/`w14:textId` when
 * `w14` names the Word 2010 namespace on both sides; under any other binding
 * they are content). Text is never touched, and a start tag whose
 * attributes do not read plainly is kept whole, so such a block pairs only
 * with an identical one.
 */
function blockKey(xml: string, stripW14: boolean): string {
  if (!xml.includes(':rsid') && !(stripW14 && xml.includes('w14:'))) return xml;
  const stamp = stripW14 ? /^(?:w:rsid\w*|w14:(?:paraId|textId))$/u : /^w:rsid\w*$/u;
  let key = '';
  let at = 0;
  while (at < xml.length) {
    const open = xml.indexOf('<', at);
    if (open < 0) break;
    const end = tagEnd(xml, open);
    if (end < 0) break;
    const tag = xml.slice(open, end);
    const attributes = tag.includes(':rsid') || (stripW14 && tag.includes('w14:')) ? startTagAttributes(tag) : undefined;
    key += xml.slice(at, open);
    if (attributes && attributes.some(([name]) => stamp.test(name))) {
      const name = tagName(tag, 0);
      const kept = attributes.filter(([attributeName]) => !stamp.test(attributeName))
        .map(([attributeName, value]) => ` ${attributeName}="${value}"`).join('');
      key += `<${name}${kept}${tag.endsWith('/>') ? '/>' : '>'}`;
    } else {
      key += tag;
    }
    at = end;
  }
  return key + xml.slice(at);
}

/**
 * Block visits {@link patienceAnchors} may spend per block of input. Real
 * bodies settle in a few passes; input built so that every window yields one
 * new anchor would otherwise rescan the body once per anchor.
 */
const ANCHOR_WORK_PER_BLOCK = 16;

/**
 * Pairs of equal keys in order: the common prefix and suffix, then the
 * longest increasing chain of keys that occur once on each side, applied
 * again between consecutive pairs (patience anchoring). Iterative, so a long
 * body cannot overflow the stack, and bounded: once the work budget is spent
 * the windows still pending get no anchors, which only sets less aside.
 */
export function patienceAnchors(original: readonly string[], revised: readonly string[]): Array<[number, number]> {
  const pairs: Array<[number, number]> = [];
  const pending: Array<[number, number, number, number]> = [[0, original.length, 0, revised.length]];
  let budget = ANCHOR_WORK_PER_BLOCK * (original.length + revised.length + 1);
  while (pending.length > 0) {
    let [a0, a1, b0, b1] = pending.pop()!;
    while (a0 < a1 && b0 < b1 && original[a0] === revised[b0]) pairs.push([a0++, b0++]);
    while (a0 < a1 && b0 < b1 && original[a1 - 1] === revised[b1 - 1]) pairs.push([--a1, --b1]);
    if (a0 >= a1 || b0 >= b1) continue;
    budget -= (a1 - a0) + (b1 - b0);
    if (budget < 0) break;
    const counts = new Map<string, [number, number, number]>();
    for (let index = a0; index < a1; index++) {
      const entry = counts.get(original[index]!) ?? [0, 0, -1];
      entry[0] += 1;
      counts.set(original[index]!, entry);
    }
    for (let index = b0; index < b1; index++) {
      const entry = counts.get(revised[index]!);
      if (!entry) continue;
      entry[1] += 1;
      entry[2] = index;
    }
    const unique: Array<[number, number]> = [];
    for (let index = a0; index < a1; index++) {
      const entry = counts.get(original[index]!)!;
      if (entry[0] === 1 && entry[1] === 1) unique.push([index, entry[2]]);
    }
    // Longest chain increasing in the revised index (patience sorting).
    const tails: number[] = [];
    const tailAt: number[] = [];
    const previous = new Int32Array(unique.length).fill(-1);
    for (let n = 0; n < unique.length; n++) {
      const revisedIndex = unique[n]![1];
      let low = 0;
      let high = tails.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (tails[middle]! < revisedIndex) low = middle + 1;
        else high = middle;
      }
      if (low > 0) previous[n] = tailAt[low - 1]!;
      tails[low] = revisedIndex;
      tailAt[low] = n;
    }
    const chain: Array<[number, number]> = [];
    for (let n = tails.length > 0 ? tailAt[tails.length - 1]! : -1; n >= 0; n = previous[n]!) chain.push(unique[n]!);
    chain.reverse();
    let originalStart = a0;
    let revisedStart = b0;
    for (const [i, j] of chain) {
      pending.push([originalStart, i, revisedStart, j]);
      pairs.push([i, j]);
      originalStart = i + 1;
      revisedStart = j + 1;
    }
    if (chain.length > 0) pending.push([originalStart, a1, revisedStart, b1]);
  }
  return pairs.sort((left, right) => left[0] - right[0]);
}

/**
 * Runs of consecutive anchored blocks that may be set aside, minus context,
 * long enough to be worth it. `elidable(o, r)` says whether the pair may be
 * set aside; `joined(o, r)` whether nothing but white space separates it from
 * the previous pair's blocks on both sides, since the run is replaced whole.
 */
function elidedRuns(
  anchors: ReadonlyArray<[number, number]>,
  elidable: (original: number, revised: number) => boolean,
  joined: (original: number, revised: number) => boolean,
): ElidedRun[] {
  const runs: ElidedRun[] = [];
  let index = 0;
  while (index < anchors.length) {
    const start = index;
    while (index < anchors.length) {
      const [o, r] = anchors[index]!;
      const continues = index === start ||
        (anchors[index - 1]![0] === o - 1 && anchors[index - 1]![1] === r - 1 && joined(o, r));
      if (!continues || !elidable(o, r)) break;
      index += 1;
    }
    if (index - start >= MIN_ELIDED_BLOCKS + 2 * ELISION_CONTEXT_BLOCKS) {
      const first = anchors[start + ELISION_CONTEXT_BLOCKS]!;
      const last = anchors[index - 1 - ELISION_CONTEXT_BLOCKS]!;
      runs.push({ original: [first[0], last[0] + 1], revised: [first[1], last[1] + 1] });
    }
    if (index === start) index += 1;
  }
  return runs;
}

/**
 * The marker paragraph for run `n`, reserving the identifiers its blocks
 * hold: each numeric `w:id` through an inert element, and the run's highest
 * bookmark id through a hidden bookmark, since an original bookmark whose id
 * the revised document gives to another name is renumbered after the highest
 * bookmark id seen (see `disambiguateOriginalBookmarkIds`).
 */
function markerParagraph(n: number, reservedIds: readonly string[], highestBookmarkId: number | undefined): string {
  const reserves = reservedIds
    .map((id) => `<sdx:reserve xmlns:sdx="${RESERVE_NS}" w:id="${id}"/>`)
    .join('');
  const bookmark = highestBookmarkId === undefined ? ''
    : `<w:bookmarkStart w:id="${highestBookmarkId}" w:name="${RESERVED_BOOKMARK_PREFIX}${n}"/><w:bookmarkEnd w:id="${highestBookmarkId}"/>`;
  return `<w:p>${bookmark}<w:r><w:t>${MARKER_PREFIX}${n}${MARKER_SUFFIX}</w:t></w:r>${reserves}</w:p>`;
}

function replaceRuns(xml: string, blocks: readonly Block[], spans: ReadonlyArray<[number, number]>, markers: readonly string[]): string {
  let result = '';
  let at = 0;
  spans.forEach(([first, end], n) => {
    result += xml.slice(at, blocks[first]!.start) + markers[n];
    at = blocks[end - 1]!.end;
  });
  return result + xml.slice(at);
}

/**
 * The namespace bindings the root start tag declares, by prefix, as an XML
 * parser reads them (character references decoded, any prefix spelling), or
 * undefined unless they bind `w`, and where present `r`, to their usual
 * namespaces, no other prefix to either, and no default namespace. The block
 * checks read `w:` and `r:` by spelling, so they see every
 * WordprocessingML element and relationship reference only under these
 * bindings.
 */
function rootBindings(xml: string): Map<string, string> | undefined {
  const rootOpen = xml.search(/<w:document[\s>]/u);
  if (rootOpen < 0) return undefined;
  const end = tagEnd(xml, rootOpen);
  if (end < 0) return undefined;
  const startTag = xml.slice(rootOpen, end);
  const root = parseXml(startTag.endsWith('/>') ? startTag : `${startTag}</w:document>`).documentElement;
  const bindings = new Map<string, string>();
  for (let index = 0; index < root.attributes.length; index++) {
    const attribute = root.attributes.item(index)!;
    if (attribute.name === 'xmlns') return undefined;
    if (attribute.prefix === 'xmlns') bindings.set(attribute.localName, attribute.value);
  }
  if (bindings.get('w') !== W_NS) return undefined;
  for (const [prefix, uri] of bindings) {
    if ((uri === R_NS && prefix !== 'r') || (uri === W_NS && prefix !== 'w')) return undefined;
  }
  return bindings;
}

/** Prefixes used by element and attribute names in plainly written markup. */
function prefixesUsed(xml: string): Set<string> {
  const prefixes = new Set<string>();
  let at = 0;
  while (at < xml.length) {
    const open = xml.indexOf('<', at);
    if (open < 0) break;
    const end = tagEnd(xml, open);
    if (end < 0) break;
    for (const match of xml.slice(open, end).replace(/"[^"]*"/gu, '""').matchAll(/(?:^<\/?|\s)([^\s<>/="':]+):/gu)) {
      prefixes.add(match[1]!);
    }
    at = end;
  }
  return prefixes;
}

/** The document element's start tag. */
function rootStartTag(xml: string): string {
  const rootOpen = xml.search(/<w:document[\s>]/u);
  return xml.slice(rootOpen, tagEnd(xml, rootOpen));
}

/**
 * Re-serialize revised blocks as the comparison's publication serializes an
 * unchanged block: parsed under the revised root's namespace declarations
 * and written back by xmldom, so attribute and empty-element spelling match.
 */
function reserializeBlocks(revisedXml: string, blockXml: string): string {
  const wrapped = `${rootStartTag(revisedXml)}<w:body>${blockXml}</w:body></w:document>`;
  const serialized = new XMLSerializer().serializeToString(parseXml(wrapped));
  const open = serialized.indexOf('<w:body>');
  const close = serialized.lastIndexOf('</w:body>');
  return serialized.slice(open + '<w:body>'.length, close);
}

const PREDEFINED_ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/**
 * An attribute value as the comparison reads it, after it parses, serializes
 * and parses each document again: literal line endings (xmldom's set, NEL
 * and the Unicode separators included) and tabs normalized to spaces, then
 * character and predefined entity references decoded (a reference to a
 * tab, carriage return or line feed stays one, because the serializer
 * escapes it), then the NEL and separators that references produced, which
 * the serializer writes as they are, normalized to spaces on the second
 * parse. With `afterRoundTrip` false, the value after the first parse
 * alone, for decisions the comparison makes before it re-serializes.
 */
function decodedAttributeValue(value: string, afterRoundTrip = true): string {
  const once = value.replace(/\r[\n\u0085]/gu, '\n').replace(/[\r\u0085\u2028\u2029]/gu, '\n').replace(/[\t\n]/gu, ' ').replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(\w+));/gu, (reference, hex: string | undefined, decimal: string | undefined, name: string | undefined) => {
    if (name !== undefined) return PREDEFINED_ENTITIES[name] ?? reference;
    const code = Number.parseInt(hex ?? decimal!, hex ? 16 : 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : reference;
  });
  return afterRoundTrip ? once.replace(/[\u0085\u2028\u2029]/gu, ' ') : once;
}

/** A decimal id as the number it names (`+2`, `02` and `2` alike); other spellings as written. */
function numericKey(value: string): string {
  const trimmed = value.trim();
  return /^[+-]?\d+$/u.test(trimmed) ? BigInt(trimmed).toString() : value;
}

/**
 * The document-wide identifiers in `xml` that the comparison keeps unique
 * across the package, each as a key: `p:` + paragraph id (any prefix's
 * `paraId`), `b:` + bookmark id and `n:` + bookmark name (upper-cased, as
 * Word matches names), and `c:` + comment range id. Values have their
 * references decoded and are read attribute by attribute from start tags
 * only, so text, comments, CDATA, processing instructions and other
 * attribute values cannot hide or imitate one; matching by local name under
 * any prefix only sets less aside. Undefined when a start tag that may hold
 * one does not read plainly, so the caller cannot rely on the count.
 */
export function documentWideKeys(xml: string): string[] | undefined {
  const keys: string[] = [];
  let at = 0;
  while (at < xml.length) {
    const open = xml.indexOf('<', at);
    if (open < 0) break;
    const skipTo = (terminator: string, from: number): number => {
      const end = xml.indexOf(terminator, from);
      return end < 0 ? xml.length : end + terminator.length;
    };
    if (xml.startsWith('<!--', open)) { at = skipTo('-->', open + 4); continue; }
    if (xml.startsWith('<![CDATA[', open)) { at = skipTo(']]>', open + 9); continue; }
    if (xml.startsWith('<?', open)) { at = skipTo('?>', open + 2); continue; }
    const end = tagEnd(xml, open);
    if (end < 0) break;
    const tag = xml.slice(open, end);
    if (xml[open + 1] !== '/' && xml[open + 1] !== '!' && /paraId|bookmarkStart|commentRangeStart/u.test(tag)) {
      const attributes = startTagAttributes(tag);
      if (!attributes) return undefined;
      const local = tagName(tag, 0).replace(/^[^:]*:/u, '');
      for (const [name, value] of attributes) {
        const attribute = name.replace(/^[^:]*:/u, '');
        const decoded = decodedAttributeValue(value);
        if (name.endsWith(':paraId')) keys.push(`p:${decoded.toUpperCase()}`);
        else if (local === 'bookmarkStart' && attribute === 'id') keys.push(`b:${numericKey(decoded)}`);
        else if (local === 'bookmarkStart' && attribute === 'name') keys.push(`n:${decoded.toUpperCase()}`);
        else if (local === 'commentRangeStart' && attribute === 'id') keys.push(`c:${numericKey(decoded)}`);
      }
    }
    at = end;
  }
  return keys;
}

/**
 * The parts that may hold document-wide identifiers: every `.xml` part, and
 * every story part the main document's relationships name, whatever its
 * extension (as de-duplication finds them). Media are not decoded.
 */
export async function documentWideKeyPartPaths(archive: DocxArchive): Promise<string[]> {
  const paths = new Set(archive.listFiles().filter((path) => /\.xml$/iu.test(path)));
  for (const path of await revisionStoryPartPaths(archive)) paths.add(path);
  return [...paths].sort();
}

/**
 * How often each document-wide identifier occurs across a package's parts
 * (see {@link documentWideKeyPartPaths}); undefined when a part cannot be
 * read plainly.
 */
async function documentWideKeyCensus(archive: DocxArchive): Promise<Map<string, number> | undefined> {
  const census = new Map<string, number>();
  for (const path of await documentWideKeyPartPaths(archive)) {
    const xml = await archive.getFile(path);
    if (xml === null || !/paraId|bookmarkStart|commentRangeStart/u.test(xml)) continue;
    const keys = documentWideKeys(xml);
    if (!keys) return undefined;
    for (const key of keys) census.set(key, (census.get(key) ?? 0) + 1);
  }
  return census;
}

/**
 * Whether the main part is one element after at most an XML declaration,
 * with no comment, CDATA section, processing instruction or document type
 * declaration anywhere: markup the string scan would have to interpret
 * before it could trust any tag it reads. Word writes none of these.
 */
function plainDocument(xml: string): boolean {
  const prolog = xml.match(/^\uFEFF?(?:<\?xml\s[^?]*\?>)?\s*/u)![0];
  if (!xml.startsWith('<w:document', prolog.length)) return false;
  return !/<!--|<!\[CDATA\[|<\?|<!DOCTYPE/u.test(xml.slice(prolog.length));
}

/* -------------------------------------------------------------------------
 * The comparison's own alignment of the body, read from the source text.
 *
 * The comparison pairs body blocks by a key that leaves out most of a
 * block's XML (see `alignmentKey`): a paragraph with text is keyed by its
 * text, its list and the field around it, not by its formatting. Blocks that
 * differ in XML can therefore share a key, and among several longest
 * alignments the comparison picks one by rules of its own. A block is set
 * aside only when every longest alignment of the two bodies pairs it with
 * its copy, so no rule could have paired it otherwise (#1740).
 * ---------------------------------------------------------------------- */

/** A paragraph anywhere in the main story, as the list model reads it. */
interface ScannedParagraph {
  /** The top-level block that holds it, or -1. */
  block: number;
  /** Whether it is that block. */
  topLevel: boolean;
  /** Its direct `w:pStyle` and `w:numPr` as written: all the list model reads of a paragraph whose mark is live. */
  numbering: string;
  /** A `w:del` or `w:moveFrom` inside its `w:pPr`: the mark may be deleted, and the list model then reads its text. */
  markMayBeDeleted: boolean;
  start: number;
  end: number;
}

interface ScannedBlock {
  /** Character data as the comparison reads it, each text node decoded on its own (see `decodedText`). */
  text: string;
  /** Whether every text node could be read exactly. */
  textExact: boolean;
  /** Whether every element child is named `pPr`. */
  onlyParagraphProperties: boolean;
  /** `w:instrText` contents, decoded as `decodedText` reads them, and `w:fldChar` types, each in document order. */
  instructions: string[];
  fieldCharacters: string[];
}

/**
 * One pass over the story's tags: each top-level block's text and field
 * markers, and every paragraph with the numbering it names. Undefined when
 * a tag it must read does not read plainly. The caller has checked that the
 * document holds no comment, CDATA section or processing instruction and
 * that `w` alone names the WordprocessingML namespace.
 */
function scanStory(xml: string, blocks: readonly Block[]): { blocks: ScannedBlock[]; paragraphs: ScannedParagraph[] } | undefined {
  const scanned: ScannedBlock[] = blocks.map(() => ({ text: '', textExact: true, onlyParagraphProperties: true, instructions: [], fieldCharacters: [] }));
  const paragraphs: ScannedParagraph[] = [];
  /** Open paragraphs, innermost last, with the depth of their children and whether `w:pPr` is unseen (0), open (1) or closed (2). */
  const open: Array<{ paragraph: ScannedParagraph; childDepth: number; properties: 0 | 1 | 2 }> = [];
  let propertiesOwner: (typeof open)[number] | undefined;
  let numberingStart = -1;
  let instructionStart = -1;
  let depth = 0;
  let next = 0;
  let current = -1;
  let blockChildDepth = -1;
  let at = tagEnd(xml, xml.search(/<w:document[\s>]/u));
  while (at >= 0 && at < xml.length) {
    const tagOpen = xml.indexOf('<', at);
    if (tagOpen < 0) break;
    const end = tagEnd(xml, tagOpen);
    if (end < 0) return undefined;
    // Each text node is read on its own: a tag between a carriage return and a line feed keeps them two line endings.
    if (current >= 0 && tagOpen > at) {
      const text = decodedText(xml.slice(at, tagOpen));
      if (text === undefined) scanned[current]!.textExact = false;
      else scanned[current]!.text += text;
    }
    const name = tagName(xml, tagOpen);
    if (xml[tagOpen + 1] === '/') {
      depth -= 1;
      if (name === 'w:instrText' && instructionStart >= 0) {
        const instruction = xml.slice(instructionStart, tagOpen);
        // Read as the comparison reads it; an instruction that cannot be read exactly leaves no plan.
        const decoded = instruction.includes('<') ? undefined : decodedText(instruction);
        if (decoded === undefined) return undefined;
        if (current >= 0) scanned[current]!.instructions.push(decoded);
        instructionStart = -1;
      }
      if (propertiesOwner) {
        if (numberingStart >= 0 && depth === propertiesOwner.childDepth + 1) {
          propertiesOwner.paragraph.numbering += xml.slice(numberingStart, end);
          numberingStart = -1;
        } else if (depth === propertiesOwner.childDepth) {
          propertiesOwner.properties = 2;
          propertiesOwner = undefined;
        }
      }
      const innermost = open[open.length - 1];
      if (innermost && depth === innermost.childDepth - 1) {
        innermost.paragraph.end = end;
        open.pop();
      }
      if (current >= 0 && end === blocks[current]!.end) current = -1;
      if (depth < 0) break;
    } else {
      const selfClosing = xml[end - 2] === '/';
      if (next < blocks.length && tagOpen === blocks[next]!.start) {
        current = next++;
        blockChildDepth = depth + 1;
      } else if (current >= 0 && depth === blockChildDepth && !/^(?:[^:]*:)?pPr$/u.test(name)) {
        scanned[current]!.onlyParagraphProperties = false;
      }
      const innermost = open[open.length - 1];
      if (propertiesOwner) {
        if (name === 'w:del' || name === 'w:moveFrom') propertiesOwner.paragraph.markMayBeDeleted = true;
        if (depth === propertiesOwner.childDepth + 1 && numberingStart < 0) {
          if (name === 'w:pStyle' || (name === 'w:numPr' && selfClosing)) propertiesOwner.paragraph.numbering += xml.slice(tagOpen, end);
          else if (name === 'w:numPr') numberingStart = tagOpen;
        }
      } else if (innermost && innermost.properties === 0 && depth === innermost.childDepth && name === 'w:pPr') {
        innermost.properties = selfClosing ? 2 : 1;
        if (!selfClosing) propertiesOwner = innermost;
      }
      if (name === 'w:p') {
        const paragraph: ScannedParagraph = {
          block: current, topLevel: current >= 0 && tagOpen === blocks[current]!.start,
          numbering: '', markMayBeDeleted: false, start: tagOpen, end,
        };
        paragraphs.push(paragraph);
        if (!selfClosing) open.push({ paragraph, childDepth: depth + 1, properties: 0 });
      } else if (name === 'w:fldChar') {
        const attributes = startTagAttributes(xml.slice(tagOpen, end));
        if (!attributes) return undefined;
        const type = attributes.find(([attribute]) => attribute === 'w:fldCharType')?.[1];
        // A field character outside the body's blocks (in a root child before the body) can open a field
        // that runs into them; the comparison reads it in document order, so this plan does not model it.
        if (current < 0) return undefined;
        scanned[current]!.fieldCharacters.push(type === undefined ? '' : decodedAttributeValue(type));
      } else if (name === 'w:instrText' && !selfClosing) {
        instructionStart = end;
      }
      if (selfClosing) {
        if (current >= 0 && end === blocks[current]!.end) current = -1;
      } else {
        depth += 1;
      }
    }
    at = end;
  }
  return { blocks: scanned, paragraphs };
}

/** xmldom's line endings: each becomes a line feed when it parses text. */
const LINE_ENDINGS = /\r[\n\u0085]|[\r\u0085\u2028\u2029]/gu;

/**
 * Character data as the comparison reads it, or undefined when it holds a
 * reference this does not model. The comparison parses each document,
 * serializes it and parses it again before it aligns, so line endings are
 * normalized, references decoded, and the line endings that references
 * produced (`&#13;`, `&#x85;`, `&#x2028;`) normalized in turn.
 */
function decodedText(written: string): string | undefined {
  const raw = written.replace(LINE_ENDINGS, '\n');
  if (!raw.includes('&')) return raw;
  let unread = false;
  const text = raw.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(\w+));?/gu, (reference, hex: string | undefined, decimal: string | undefined, name: string | undefined) => {
    if (!reference.endsWith(';')) { unread = true; return reference; }
    if (name !== undefined) {
      const value = PREDEFINED_ENTITIES[name];
      if (value === undefined) unread = true;
      return value ?? reference;
    }
    const code = Number.parseInt(hex ?? decimal!, hex ? 16 : 10);
    if (!(code > 0 && code <= 0x10ffff) || (code >= 0xd800 && code <= 0xdfff)) { unread = true; return reference; }
    return String.fromCodePoint(code);
  });
  return unread || /&(?![#\w]+;)/u.test(raw) ? undefined : text.replace(LINE_ENDINGS, '\n');
}

function parsedPart(xml: string | null): Document | null {
  if (!xml) return null;
  try {
    return parseXml(xml);
  } catch {
    return null;
  }
}

/**
 * The numbering identity (`numId:ilvl:label`) the comparison gives each
 * scanned paragraph, as `computeNumberingIdentities` does over the parsed
 * story: the same resolver and counters, fed each paragraph's own
 * `w:pStyle` and `w:numPr`. The returned function numbers the story with
 * the paragraphs of the given block ranges left out and one plain
 * paragraph, the marker, counted where each range began.
 */
function numberingIdentities(
  xml: string,
  rootStartTag: string,
  paragraphs: readonly ScannedParagraph[],
  numberingXml: string | null,
  stylesXml: string | null,
): (setAside?: ReadonlyArray<[number, number]>) => Array<string | undefined> {
  const numberingDocument = parsedPart(numberingXml);
  const numbering = numberingDocument ? parseNumberingXml(numberingDocument) : undefined;
  if (!numbering || numbering.abstractNums.size === 0) return () => new Array<string | undefined>(paragraphs.length).fill(undefined);
  const styles = parseStylesXml(parsedPart(stylesXml));
  const resolved = new Map<string, ReturnType<typeof resolveParagraphNumbering>>();
  const resolve = (signature: string): ReturnType<typeof resolveParagraphNumbering> => {
    if (!resolved.has(signature)) {
      // Read after the same parse, serialize and parse the comparison applies to the document.
      const once = parseXml(`<w:p xmlns:w="${W_NS}"><w:pPr>${signature}</w:pPr></w:p>`);
      const paragraph = parseXml(new XMLSerializer().serializeToString(once)).documentElement;
      resolved.set(signature, resolveParagraphNumbering(paragraph, styles, numbering));
    }
    return resolved.get(signature)!;
  };
  // A paragraph whose mark is deleted and which holds no live text does not count; that reads its content.
  // Read after the comparison's parse, serialize and parse: a separator there trims as white space.
  const blanked = paragraphs.map((paragraph) => paragraph.markMayBeDeleted && isBlankedParagraphWithDeletedMark(
    (parseXml(new XMLSerializer().serializeToString(
      parseXml(`${rootStartTag}<w:body>${xml.slice(paragraph.start, paragraph.end)}</w:body></w:document>`),
    )).documentElement.firstChild as Element).firstChild as Element,
  ));
  return (setAside = []) => {
    const identities = new Array<string | undefined>(paragraphs.length).fill(undefined);
    const counters = new Map<string, number[]>();
    const advance = (signature: string): string | undefined => {
      const numbered = resolve(signature);
      const snapshot = numbered ? advanceListLabel(numbering, counters, numbered) : null;
      return snapshot?.label ? `${snapshot.numId}:${snapshot.ilvl}:${snapshot.label}` : undefined;
    };
    let run = 0;
    paragraphs.forEach((paragraph, index) => {
      while (run < setAside.length && paragraph.block >= setAside[run]![0]) {
        advance('');
        run += 1;
      }
      if (run > 0 && paragraph.block >= 0 && paragraph.block < setAside[run - 1]![1]) return;
      if (!blanked[index]) identities[index] = advance(paragraph.numbering);
    });
    return identities;
  };
}

/** Elements whose identifiers the comparison rewrites before it aligns, so their signature cannot be read from the source. */
const REWRITTEN_ID_ELEMENTS = new Set(['footnoteReference', 'endnoteReference', 'commentReference', 'commentRangeStart', 'commentRangeEnd']);
const BOOKMARK_ELEMENTS = new Set(['bookmarkStart', 'bookmarkEnd']);
/** Body children whose identifiers the comparison rewrites, or that it keys through a revision around them. */
const CONTEXT_KEYED_ELEMENTS = new Set([
  'commentRangeStart', 'commentRangeEnd',
  'moveFromRangeStart', 'moveFromRangeEnd', 'moveToRangeStart', 'moveToRangeEnd',
]);

/** The first `w:bookmarkStart` tag for each id as written, which is how the comparison finds a bookmark end's start. */
function bookmarkStartTags(xml: string): Map<string, string> | undefined {
  const starts = new Map<string, string>();
  for (const match of xml.matchAll(/<w:bookmarkStart[\s/>]/gu)) {
    const tag = xml.slice(match.index, tagEnd(xml, match.index));
    const attributes = startTagAttributes(tag);
    if (!attributes) return undefined;
    const id = attributes.find(([name]) => name === 'w:id')?.[1];
    if (id !== undefined && !starts.has(decodedAttributeValue(id))) starts.set(decodedAttributeValue(id), tag.endsWith('/>') ? tag : `${tag.slice(0, -1)}/>`);
  }
  return starts;
}

/**
 * Whether the comparison leaves the original's bookmark ids as written: it
 * renumbers an original bookmark whose id the revised document gives only
 * to bookmarks of other names (see `disambiguateOriginalBookmarkIds`).
 */
function bookmarkIdsKept(originalXml: string, revisedXml: string): boolean {
  const startsById = (xml: string): Map<string, string[]> | undefined => {
    const starts = new Map<string, string[]>();
    for (const match of xml.matchAll(/<w:bookmarkStart[\s/>]/gu)) {
      const attributes = startTagAttributes(xml.slice(match.index, tagEnd(xml, match.index)));
      if (!attributes) return undefined;
      const id = attributes.find(([name]) => name === 'w:id')?.[1];
      const name = attributes.find(([attribute]) => attribute === 'w:name')?.[1];
      if (!id) continue;
      // The comparison decides this before it re-serializes the documents, so values are read after one parse.
      const key = decodedAttributeValue(id, false);
      starts.set(key, [...(starts.get(key) ?? []), name === undefined ? '\u0000' : decodedAttributeValue(name, false)]);
    }
    return starts;
  };
  const original = startsById(originalXml);
  const revised = startsById(revisedXml);
  if (!original || !revised) return false;
  for (const [id, names] of original) {
    if (names.length !== 1 || names[0] === '\u0000' || names[0] === '') continue;
    const revisedNames = (revised.get(id) ?? []).filter((name) => name !== '\u0000');
    if (revisedNames.length > 0 && !revisedNames.includes(names[0]!)) return false;
  }
  return true;
}

interface BodyKeys {
  /** Each block's alignment key without its field context. */
  alignment: string[];
  /** Blocks whose key holds identifiers the comparison rewrites first: it may differ from the one read here. */
  uncertain: boolean[];
}

/**
 * The key `alignmentKey` gives each top-level block. A paragraph or table
 * with text and no attribute but revision stamps is keyed from the source
 * text; any other block is parsed alone and keyed by `alignmentKey` itself.
 * Undefined when the body holds a child the comparison keys through its
 * siblings' text (a run).
 */
function bodyAlignmentKeys(
  xml: string,
  rootStartTag: string,
  w14Stamps: boolean,
  blocks: readonly Block[],
  scanned: readonly ScannedBlock[],
  identity: (block: number) => string | undefined,
  bookmarkIdsAsWritten: boolean,
): BodyKeys | undefined {
  const stamp = w14Stamps ? /^(?:w:rsid\w*|w14:(?:paraId|textId))$/u : /^w:rsid\w*$/u;
  const parsed = new Map<string, { alignment: string; uncertain: boolean }>();
  let bookmarkStarts: Map<string, string> | undefined;
  const alignment: string[] = [];
  const uncertain: boolean[] = [];
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index]!;
    const blockXml = xml.slice(block.start, block.end);
    const membership = numberingListMembership(block.name === 'w:p' ? identity(index) : undefined);
    if ((block.name === 'w:p' || block.name === 'w:tbl') && !blockXml.includes('xmlns')) {
      const attributes = startTagAttributes(blockXml.slice(0, tagEnd(blockXml, 0)));
      const text = scanned[index]!.textExact ? scanned[index]!.text : undefined;
      if (attributes?.every(([name]) => stamp.test(name)) && text !== undefined &&
          (text !== '' || (block.name === 'w:p' && scanned[index]!.onlyParagraphProperties))) {
        alignment.push(JSON.stringify([W_NS, block.name.slice(2), text, '', [], '', '[]', membership]));
        uncertain.push(false);
        continue;
      }
    }
    // A bookmark end standing between blocks is keyed with its start, wherever that is.
    let bookmarkStart = '';
    if (block.name === 'w:bookmarkEnd') {
      const id = startTagAttributes(blockXml.slice(0, tagEnd(blockXml, 0)))?.find(([name]) => name === 'w:id')?.[1];
      bookmarkStarts ??= bookmarkStartTags(xml);
      if (!bookmarkStarts) return undefined;
      bookmarkStart = id === undefined ? '' : bookmarkStarts.get(decodedAttributeValue(id)) ?? '';
    }
    const cacheKey = `${membership}\u0000${bookmarkStart}\u0000${blockXml}`;
    let entry = parsed.get(cacheKey);
    if (!entry) {
      // The comparison re-serializes each document before it aligns, so the block is read after the same round trip.
      const once = parseXml(`${rootStartTag}<w:body>${bookmarkStart}${blockXml}</w:body></w:document>`);
      const element = (parseXml(new XMLSerializer().serializeToString(once))
        .documentElement.firstChild as Element).lastChild as WmlElement;
      if (element.localName === 'r') return undefined;
      const identities = new Map<WmlElement, string>();
      const own = identity(index);
      if (block.name === 'w:p' && own !== undefined) identities.set(element, own);
      let rewritten = element.namespaceURI === W_NS && (CONTEXT_KEYED_ELEMENTS.has(element.localName ?? '') ||
        (!bookmarkIdsAsWritten && BOOKMARK_ELEMENTS.has(element.localName ?? '')));
      const elementChildren = Array.from(element.childNodes).filter((child) => child.nodeType === 1) as Element[];
      const signed = (element.textContent ?? '') === '' && element.localName !== 'sectPr' &&
        !(element.localName === 'p' && elementChildren.every((child) => child.localName === 'pPr'));
      if (signed && !rewritten) {
        for (const node of [element, ...Array.from(element.getElementsByTagName('*'))]) {
          if (node.namespaceURI === W_NS && (REWRITTEN_ID_ELEMENTS.has(node.localName ?? '') ||
              (!bookmarkIdsAsWritten && BOOKMARK_ELEMENTS.has(node.localName ?? '')))) rewritten = true;
          for (let n = 0; n < node.attributes.length && !rewritten; n++) {
            if (node.attributes.item(n)!.namespaceURI === R_NS) rewritten = true;
          }
          if (rewritten) break;
        }
      }
      entry = { alignment: alignmentKey(element, identities), uncertain: rewritten };
      parsed.set(cacheKey, entry);
    }
    alignment.push(entry.alignment);
    uncertain.push(entry.uncertain);
  }
  return { alignment, uncertain };
}

/** The field instruction around each block, as the comparison's sibling alignment reads it (see `siblingAlignmentKeys`). */
function fieldContexts(scanned: readonly ScannedBlock[]): Map<number, string> {
  const contexts = new Map<number, string>();
  const stack: Array<{ start: number; instruction: string[]; separated: boolean }> = [];
  scanned.forEach((block, index) => {
    for (const instruction of block.instructions) {
      const active = stack[stack.length - 1];
      if (active && !active.separated) active.instruction.push(instruction);
    }
    for (const type of block.fieldCharacters) {
      if (type === 'begin') stack.push({ start: index, instruction: [], separated: false });
      else if (type === 'separate' && stack.length > 0) stack[stack.length - 1]!.separated = true;
      else if (type === 'end' && stack.length > 0) {
        const completed = stack.pop()!;
        const identity = completed.instruction.join('').trim().replace(/\s+/gu, ' ');
        if (identity) for (let member = completed.start; member <= index; member++) contexts.set(member, identity);
      }
    }
  });
  return contexts;
}

/** Equal-key pairs past which the alignment is not examined, and nothing is set aside. */
const MAX_EXAMINED_ANCHORS = 4_000_000;

/** The longest alignments of two key sequences, by what they agree on. */
export interface LongestAlignments {
  /** For each original index, the revised index every longest alignment pairs it with, or -1. */
  forced: Int32Array;
  /** Pairs that some longest alignments hold and others do not: where the comparison's tie rules decide. */
  contested: Array<[number, number]>;
}

/**
 * What every longest common subsequence of the two key sequences agrees on.
 * A pair of equal keys (an anchor) lies on a longest chain when the longest
 * chain ending at it and the longest starting at it add up to the whole
 * length; its position in such a chain is fixed, so it is in all of them
 * exactly when no other anchor on a longest chain has that position. Chains
 * are found per anchor (Hunt and Szymanski 1977), so the cost follows the
 * number of equal-key pairs, not the product of the lengths. Undefined past
 * the anchor cap.
 */
export function longestAlignments(original: readonly string[], revised: readonly string[]): LongestAlignments | undefined {
  const budget = currentTimeBudget();
  budget.check('elision.plan');
  const ids = new Map<string, number>();
  const positions: number[][] = [];
  revised.forEach((key, j) => {
    let id = ids.get(key);
    if (id === undefined) { id = ids.size; ids.set(key, id); positions.push([]); }
    positions[id]!.push(j);
  });
  const candidates = original.map((key) => { const id = ids.get(key); return id === undefined ? undefined : positions[id]!; });
  const offsets = new Int32Array(original.length + 1);
  for (let i = 0; i < original.length; i++) {
    offsets[i + 1] = offsets[i]! + (candidates[i]?.length ?? 0);
    if (offsets[i + 1]! > MAX_EXAMINED_ANCHORS) return undefined;
  }
  const total = offsets[original.length]!;
  const ending = new Int32Array(total);
  const starting = new Int32Array(total);
  /** `tails[k]`: the smallest last column of a chain of length k + 1 seen so far. */
  const chainLengths = (lengths: Int32Array, forward: boolean): void => {
    const tails: number[] = [];
    for (let step = 0; step < original.length; step++) {
      const i = forward ? step : original.length - 1 - step;
      const columns = candidates[i];
      if (!columns) continue;
      budget.check('elision.plan');
      // Largest column first, so two anchors of one row never chain.
      for (let n = 0; n < columns.length; n++) {
        const slot = forward ? columns.length - 1 - n : n;
        const column = forward ? columns[slot]! : revised.length - 1 - columns[slot]!;
        let low = 0;
        let high = tails.length;
        while (low < high) {
          const middle = (low + high) >> 1;
          if (tails[middle]! < column) low = middle + 1;
          else high = middle;
        }
        tails[low] = column;
        lengths[offsets[i]! + slot] = low + 1;
      }
    }
  };
  chainLengths(ending, true);
  chainLengths(starting, false);
  let longest = 0;
  for (let n = 0; n < total; n++) if (ending[n]! > longest) longest = ending[n]!;
  const atPosition = new Int32Array(longest + 1);
  for (let n = 0; n < total; n++) if (ending[n]! + starting[n]! - 1 === longest) atPosition[ending[n]!]! += 1;
  budget.check('elision.plan');
  const forced = new Int32Array(original.length).fill(-1);
  const contested: Array<[number, number]> = [];
  for (let i = 0; i < original.length; i++) {
    const columns = candidates[i];
    if (!columns) continue;
    budget.check('elision.plan');
    for (let slot = 0; slot < columns.length; slot++) {
      const n = offsets[i]! + slot;
      if (ending[n]! + starting[n]! - 1 !== longest) continue;
      if (atPosition[ending[n]!] === 1) forced[i] = columns[slot]!;
      else contested.push([i, columns[slot]!]);
    }
  }
  return { forced, contested };
}

/**
 * Whether setting the runs aside leaves the comparison's list-label
 * preference as it was. Among equally long alignments the comparison prefers
 * to pair two equal-key paragraphs that show the same list label, and a
 * set-aside run no longer advances the counters behind those labels.
 *
 * Between body children the preference decides only among contested pairs,
 * so each of those must be preferred now exactly when it was with nothing
 * set aside. Paragraphs inside blocks are aligned only when their blocks
 * are, and a block can be aligned only with its forced partner, or with a
 * block in the same gap between forced pairs; their keys are not read here,
 * so within each such place the old labels must map one-to-one onto the
 * new, which keeps every agreement whatever the keys.
 */
function labelPreferenceUnchanged(original: AlignmentKeys, revised: AlignmentKeys, alignments: LongestAlignments): boolean {
  const own = (side: AlignmentKeys): Map<number, AlignmentKeys['labels'][number]> =>
    new Map(side.labels.filter((label) => label.topLevel).map((label) => [label.position, label]));
  const originalOwn = own(original);
  const revisedOwn = own(revised);
  for (const [i, j] of alignments.contested) {
    const left = originalOwn.get(i);
    const right = revisedOwn.get(j);
    const before = left !== undefined && right !== undefined && left.before !== '' && left.before === right.before;
    const after = left !== undefined && right !== undefined && left.after !== '' && left.after === right.after;
    if (before !== after) return false;
  }
  // Where a block may find a partner: its forced pair, else the gap after the forced pairs before it.
  const originalPlace: string[] = [];
  const revisedPlace = new Array<string>(revised.keys.length);
  let pairs = 0;
  let next = 0;
  alignments.forced.forEach((j) => {
    if (j < 0) { originalPlace.push(`gap${pairs}`); return; }
    for (; next < j; next++) revisedPlace[next] = `gap${pairs}`;
    originalPlace.push(`pair${pairs}`);
    revisedPlace[next++] = `pair${pairs}`;
    pairs += 1;
  });
  for (; next < revisedPlace.length; next++) revisedPlace[next] = `gap${pairs}`;
  const relabelled = new Map<string, string>();
  const taken = new Map<string, string>();
  for (const [side, place] of [[original, originalPlace], [revised, revisedPlace]] as const) {
    for (const label of side.labels) {
      if (label.topLevel) continue;
      const from = `${place[label.position]}\u0000${label.before}`;
      const to = `${place[label.position]}\u0000${label.after}`;
      if ((relabelled.get(from) ?? to) !== to || (taken.get(to) ?? from) !== from) return false;
      relabelled.set(from, to);
      taken.set(to, from);
    }
  }
  return true;
}

export interface ElisionPlanOptions {
  /** Whether the comparison reads list numbering (its `numbering.enabled` option). Default: true. */
  numberingEnabled?: boolean;
}

interface AlignmentKeys {
  /** The key the comparison aligns each body child by, a marker standing for each set-aside range. */
  keys: string[];
  /** Position of each marker in `keys`. */
  markerAt: number[];
  /** Whether every kept block has the key it has with nothing set aside. */
  keptKeysUnchanged: boolean;
  /**
   * Per kept paragraph with a list label on either reading: the position in
   * `keys` of the block that holds it, whether it is that block, and its
   * label with nothing set aside and now ('' for none).
   */
  labels: Array<{ position: number; topLevel: boolean; before: string; after: string }>;
  /** Per key, whether it was read exactly: false for a marker and for a block holding identifiers the comparison rewrites. */
  exact: boolean[];
}

/**
 * One side's body as the comparison aligns it, for any choice of set-aside
 * block ranges (ascending). Undefined when the story cannot be read this way.
 */
async function alignmentView(
  archive: DocxArchive,
  xml: string,
  blocks: readonly Block[],
  w14Stamps: boolean,
  bookmarkIdsAsWritten: boolean,
  numberingEnabled: boolean,
): Promise<{
  /** Whether each top-level block starts outside every complex field. */
  outsideFields: boolean[];
  keys(setAside: ReadonlyArray<[number, number]>): AlignmentKeys | undefined;
} | undefined> {
  // One prefix for the WordprocessingML namespace, so `w:` names every element the scan reads.
  if (xml.split(W_NS + '"').length !== 2 || xml.split('xmlns:w=').length !== 2) return undefined;
  const rootOpen = xml.search(/<w:document[\s>]/u);
  const rootStartTag = xml.slice(rootOpen, tagEnd(xml, rootOpen));
  const scan = scanStory(xml, blocks);
  if (!scan) return undefined;
  const numbered = numberingIdentities(
    xml, rootStartTag, scan.paragraphs,
    numberingEnabled ? await archive.getNumberingXml() : null, numberingEnabled ? await archive.getStylesXml() : null,
  );
  const topLevel = new Map<number, number>();
  scan.paragraphs.forEach((paragraph, index) => { if (paragraph.topLevel) topLevel.set(paragraph.block, index); });
  const fullIdentities = numbered();
  const full = bodyAlignmentKeys(
    xml, rootStartTag, w14Stamps, blocks, scan.blocks,
    (block) => { const index = topLevel.get(block); return index === undefined ? undefined : fullIdentities[index]; },
    bookmarkIdsAsWritten,
  );
  if (!full) return undefined;
  const fullFields = fieldContexts(scan.blocks);
  const fullKey = (block: number): string => JSON.stringify([fullFields.get(block) ?? null, full.alignment[block]]);
  return {
    outsideFields: outsideComplexFields(scan.blocks.map((block) => block.fieldCharacters)),
    keys(setAside) {
      if (setAside.length === 0) {
        return {
          keys: blocks.map((_, block) => fullKey(block)), markerAt: [], keptKeysUnchanged: true, labels: [],
          exact: full.uncertain.map((uncertain) => !uncertain),
        };
      }
      const identities = numbered(setAside);
      const keptBlocks: number[] = [];
      const markerAt: number[] = [];
      let run = 0;
      for (let block = 0; block < blocks.length; block++) {
        if (run < setAside.length && block === setAside[run]![0]) {
          markerAt.push(keptBlocks.length);
          keptBlocks.push(-1 - run);
          block = setAside[run]![1] - 1;
          run += 1;
          continue;
        }
        keptBlocks.push(block);
      }
      const empty: ScannedBlock = { text: '', textExact: true, onlyParagraphProperties: false, instructions: [], fieldCharacters: [] };
      const fields = fieldContexts(keptBlocks.map((block) => block < 0 ? empty : scan.blocks[block]!));
      // A kept block's key can change only through the field around it or, below, the list it is numbered in.
      let keptKeysUnchanged = true;
      const keys = keptBlocks.map((block, position) => {
        // A marker's text is its own, so only the field around it could pair it with anything else.
        if (block < 0) return JSON.stringify([fields.get(position) ?? null, `marker:${-1 - block}`]);
        if ((fields.get(position) ?? null) !== (fullFields.get(block) ?? null)) keptKeysUnchanged = false;
        return fullKey(block);
      });
      const labels: AlignmentKeys['labels'] = [];
      const positionOf = new Map<number, number>();
      keptBlocks.forEach((block, position) => { if (block >= 0) positionOf.set(block, position); });
      scan.paragraphs.forEach((paragraph, index) => {
        const position = positionOf.get(paragraph.block);
        if (position === undefined || (fullIdentities[index] === undefined && identities[index] === undefined)) return;
        // The list a paragraph is numbered in is part of its key, at any depth.
        if (numberingListMembership(identities[index]) !== numberingListMembership(fullIdentities[index])) keptKeysUnchanged = false;
        labels.push({ position, topLevel: paragraph.topLevel, before: fullIdentities[index] ?? '', after: identities[index] ?? '' });
      });
      return { keys, markerAt, keptKeysUnchanged, labels, exact: keptBlocks.map((block) => block >= 0 && !full.uncertain[block]) };
    },
  };
}

/**
 * Plan the reduced pair, or undefined when nothing worth setting aside was
 * found (or the bodies use markup this plan does not model).
 *
 * A pair is set aside only when the revised block's document-wide
 * identifiers (paragraph ids, bookmark ids and names, comment range ids)
 * occur nowhere else in either package, the original's copy of the block
 * aside. The comparison keeps those unique across the package (dropping a
 * repeated paragraph id, renumbering or renaming a colliding original
 * bookmark), so a block whose identifier is held elsewhere is compared,
 * where the collision is seen.
 */
export async function planUnchangedRunElision(
  original: Buffer,
  revised: Buffer,
  options: ElisionPlanOptions = {},
): Promise<ElisionPlan | undefined> {
  const [originalArchive, revisedArchive] = await Promise.all([DocxArchive.load(original), DocxArchive.load(revised)]);
  const originalXml = await originalArchive.getDocumentXml();
  const revisedXml = await revisedArchive.getDocumentXml();
  for (const xml of [originalXml, revisedXml]) {
    if (xml.includes(MARKER_PREFIX) || xml.includes(RESERVED_BOOKMARK_PREFIX)) return undefined;
  }
  if (!plainDocument(originalXml) || !plainDocument(revisedXml)) return undefined;
  const originalBindings = rootBindings(originalXml);
  const revisedBindings = rootBindings(revisedXml);
  if (!originalBindings || !revisedBindings) return undefined;
  const originalBody = bodyBlocks(originalXml);
  const revisedBody = bodyBlocks(revisedXml);
  if (!originalBody || !revisedBody) return undefined;
  const originalBlocks = originalBody.blocks.map((block) => originalXml.slice(block.start, block.end));
  const revisedBlocks = revisedBody.blocks.map((block) => revisedXml.slice(block.start, block.end));
  const stripW14 = originalBindings.get('w14') === W14_NS && revisedBindings.get('w14') === W14_NS;
  checkTimeBudget('elision.plan');
  const anchors = patienceAnchors(
    originalBlocks.map((xml) => blockKey(xml, stripW14)),
    revisedBlocks.map((xml) => blockKey(xml, stripW14)),
  );
  // Past this size the full comparison aligns the bodies without its list-label preference, and reports
  // that; the reduced pair would be under the cap and keep it. Such a pair is compared in full.
  if (originalBlocks.length * revisedBlocks.length > MAX_WEIGHTED_CELLS) return undefined;
  // The comparison's view of both bodies: a pair is set aside only when every longest alignment holds it.
  const bookmarkIdsAsWritten = bookmarkIdsKept(originalXml, revisedXml);
  const numberingEnabled = options.numberingEnabled ?? true;
  const originalView = await alignmentView(originalArchive, originalXml, originalBody.blocks, stripW14, bookmarkIdsAsWritten, numberingEnabled);
  const revisedView = await alignmentView(revisedArchive, revisedXml, revisedBody.blocks, stripW14, bookmarkIdsAsWritten, numberingEnabled);
  if (!originalView || !revisedView) return undefined;
  checkTimeBudget('elision.plan');
  const originalFull = originalView.keys([]);
  const revisedFull = revisedView.keys([]);
  if (!originalFull || !revisedFull) return undefined;
  const partners = longestAlignments(originalFull.keys, revisedFull.keys)?.forced;
  if (!partners) return undefined;
  const originalSelfContained = originalBlocks.map((xml, index) =>
    originalView.outsideFields[index]! && isSelfContainedBlock(xml, originalBody.blocks[index]!.name));
  const revisedSelfContained = revisedBlocks.map((xml, index) =>
    revisedView.outsideFields[index]! && isSelfContainedBlock(xml, revisedBody.blocks[index]!.name));
  const holdsKeys = (xml: string) => /paraId|bookmarkStart|commentRangeStart/u.test(xml);
  let censuses: [Map<string, number>, Map<string, number>] | undefined;
  if (revisedBlocks.some(holdsKeys) || originalBlocks.some(holdsKeys)) {
    const originalCensus = await documentWideKeyCensus(originalArchive);
    const revisedCensus = await documentWideKeyCensus(revisedArchive);
    if (!originalCensus || !revisedCensus) return undefined;
    censuses = [originalCensus, revisedCensus];
  }
  const uniqueDocumentWideKeys = (o: number, r: number): boolean => {
    if (!censuses) return true;
    const [originalCensus, revisedCensus] = censuses;
    const own = new Map<string, number>();
    const originalKeys = documentWideKeys(originalBlocks[o]!);
    const revisedKeys = documentWideKeys(revisedBlocks[r]!);
    if (!originalKeys || !revisedKeys) return false;
    for (const key of originalKeys) own.set(key, (own.get(key) ?? 0) + 1);
    return revisedKeys.every((key) =>
      revisedCensus.get(key) === 1 && (originalCensus.get(key) ?? 0) === (own.get(key) ?? 0) && (own.get(key) ?? 0) <= 1);
  };
  const plainGap = (xml: string, blocks: readonly Block[], index: number): boolean =>
    index === 0 || xml.slice(blocks[index - 1]!.end, blocks[index]!.start).trim() === '';
  // Equal text means equal content only where every prefix it uses names the same namespace on both sides.
  const sameBindings = (r: number): boolean => [...prefixesUsed(revisedBlocks[r]!)]
    .every((prefix) => originalBindings.get(prefix) === revisedBindings.get(prefix));
  let runs = elidedRuns(
    anchors,
    (o, r) => partners[o] === r && originalFull.exact[o]! && revisedFull.exact[r]! &&
      originalSelfContained[o]! && revisedSelfContained[r]! && sameBindings(r) && uniqueDocumentWideKeys(o, r),
    (o, r) => plainGap(originalXml, originalBody.blocks, o) && plainGap(revisedXml, revisedBody.blocks, r),
  );
  // The reduced pair must align as the full pair does: every kept block keeps its key, every longest
  // alignment of the reduced bodies holds every marker, and list labels, which choose among equal
  // alignments, agree between two kept paragraphs exactly when they did before.
  let alignment: ElisionPlan['alignment'];
  for (;;) {
    if (runs.length === 0) return undefined;
    checkTimeBudget('elision.plan');
    const originalReduced = originalView.keys(runs.map((run) => run.original));
    const revisedReduced = revisedView.keys(runs.map((run) => run.revised));
    if (!originalReduced || !revisedReduced) return undefined;
    if (!originalReduced.keptKeysUnchanged || !revisedReduced.keptKeysUnchanged) return undefined;
    const reducedAlignments = longestAlignments(originalReduced.keys, revisedReduced.keys);
    if (!reducedAlignments) return undefined;
    const held = runs.filter((_, n) => reducedAlignments.forced[originalReduced.markerAt[n]!] === revisedReduced.markerAt[n]);
    if (held.length < runs.length) {
      runs = held;
      continue;
    }
    if (!labelPreferenceUnchanged(originalReduced, revisedReduced, reducedAlignments)) return undefined;
    alignment = {
      original: originalReduced.keys, revised: revisedReduced.keys,
      exact: { original: originalReduced.exact, revised: revisedReduced.exact },
    };
    break;
  }

  const markers = runs.map((run, n) => {
    const ids = new Set<string>();
    let highestBookmarkId: number | undefined;
    for (const [blocks, [first, end]] of [[originalBlocks, run.original], [revisedBlocks, run.revised]] as const) {
      for (let index = first; index < end; index++) {
        for (const match of blocks[index]!.matchAll(/\sw:id="(\d+)"/gu)) ids.add(match[1]!);
        for (const match of blocks[index]!.matchAll(/<w:bookmark(?:Start|End)\b[^>]*?\sw:id="(\d+)"/gu)) {
          highestBookmarkId = Math.max(highestBookmarkId ?? 0, Number(match[1]));
        }
      }
    }
    return markerParagraph(n, [...ids], highestBookmarkId);
  });
  const reducedOriginal = replaceRuns(originalXml, originalBody.blocks, runs.map((run) => run.original), markers);
  const reducedRevised = replaceRuns(revisedXml, revisedBody.blocks, runs.map((run) => run.revised), markers);
  const restore = runs.map((run) => reserializeBlocks(
    revisedXml,
    revisedXml.slice(revisedBody.blocks[run.revised[0]]!.start, revisedBody.blocks[run.revised[1] - 1]!.end),
  ));
  originalArchive.setDocumentXml(reducedOriginal);
  revisedArchive.setDocumentXml(reducedRevised);
  return {
    original: await originalArchive.save(),
    markers,
    revised: await revisedArchive.save(),
    paragraphs: {
      original: countWordprocessingParagraphs(reducedOriginal),
      revised: countWordprocessingParagraphs(reducedRevised),
    },
    elidedBlocks: runs.reduce((sum, run) => sum + run.revised[1] - run.revised[0], 0),
    alignment,
    restore,
    restoreRoot: rootStartTag(revisedXml),
  };
}

/**
 * Whether the comparison's original-side bookmark renames leave the set-aside
 * blocks as the full comparison would. The full comparison rewrites every
 * bookmark, field instruction and hyperlink anchor naming a renamed bookmark
 * (checked here with its own rewriter, so a field split across instruction
 * runs counts), and picks the generated names around every name in either
 * package, which the reduced comparison cannot see for set-aside blocks.
 */
export function setAsideUntouchedByRenames(plan: ElisionPlan, renames: ReadonlyMap<string, string>): boolean {
  if (renames.size === 0) return true;
  const xml = `${plan.restoreRoot}<w:body>${plan.restore.join('')}</w:body></w:document>`;
  const rewritten = renameBookmarkTargetsInXml(xml, renames);
  if (rewritten.renamedBookmarks + rewritten.rewrittenFields + rewritten.rewrittenHyperlinks > 0) return false;
  for (const start of Array.from(parseXml(xml).getElementsByTagName('w:bookmarkStart'))) {
    if ((start.getAttribute('w:name') ?? '').startsWith(GENERATED_NAME_PREFIX)) return false;
  }
  return true;
}

/**
 * The keys the plan reads for both bodies with nothing set aside, for
 * checking them against `siblingAlignmentKeys` over the parsed bodies.
 * @internal
 */
export async function planAlignmentKeys(
  original: Buffer,
  revised: Buffer,
  options: ElisionPlanOptions = {},
): Promise<{ original: string[]; revised: string[]; uncertain: number } | undefined> {
  const [originalArchive, revisedArchive] = await Promise.all([DocxArchive.load(original), DocxArchive.load(revised)]);
  const originalXml = await originalArchive.getDocumentXml();
  const revisedXml = await revisedArchive.getDocumentXml();
  if (!plainDocument(originalXml) || !plainDocument(revisedXml)) return undefined;
  const originalBindings = rootBindings(originalXml);
  const revisedBindings = rootBindings(revisedXml);
  const originalBody = bodyBlocks(originalXml);
  const revisedBody = bodyBlocks(revisedXml);
  if (!originalBindings || !revisedBindings || !originalBody || !revisedBody) return undefined;
  const stripW14 = originalBindings.get('w14') === W14_NS && revisedBindings.get('w14') === W14_NS;
  const kept = bookmarkIdsKept(originalXml, revisedXml);
  const numberingEnabled = options.numberingEnabled ?? true;
  const originalKeys = (await alignmentView(originalArchive, originalXml, originalBody.blocks, stripW14, kept, numberingEnabled))?.keys([]);
  const revisedKeys = (await alignmentView(revisedArchive, revisedXml, revisedBody.blocks, stripW14, kept, numberingEnabled))?.keys([]);
  if (!originalKeys || !revisedKeys) return undefined;
  return {
    original: originalKeys.keys, revised: revisedKeys.keys,
    uncertain: [...originalKeys.exact, ...revisedKeys.exact].filter((exact) => !exact).length,
  };
}

/**
 * Whether the comparison aligned the reduced bodies by the keys the plan
 * expected: the same number of children, the same key wherever the plan read
 * it exactly, and the same keys equal to one another everywhere (so a key
 * the comparison rewrote still matches exactly the blocks the plan thought
 * it would). Otherwise the plan's reasoning about the alignment does not
 * hold and the caller compares the full documents.
 */
export function alignsAsPlanned(plan: ElisionPlan, original: readonly string[], revised: readonly string[]): boolean {
  const { alignment } = plan;
  if (original.length !== alignment.original.length || revised.length !== alignment.revised.length) return false;
  const classes = (keys: readonly string[][]): number[] => {
    const ids = new Map<string, number>();
    return keys.flat().map((key) => ids.get(key) ?? (ids.set(key, ids.size), ids.size - 1));
  };
  const planned = classes([alignment.original, alignment.revised]);
  const actual = classes([[...original], [...revised]]);
  return planned.every((id, index) => id === actual[index]) &&
    alignment.original.every((key, index) => !alignment.exact.original[index] || key === original[index]) &&
    alignment.revised.every((key, index) => !alignment.exact.revised[index] || key === revised[index]);
}

/** The value of attribute `name` on the start tag at the head of `xml`, if present. */
function startTagAttribute(xml: string, name: string): string | undefined {
  const startTag = xml.slice(0, tagEnd(xml, 0));
  return startTag.match(new RegExp(`\\s${name}="([^"]*)"`, 'u'))?.[1];
}

/**
 * Give restored top-level paragraphs the revision-session ids the comparison
 * gave every other body paragraph. After a move across the body's last
 * paragraph the comparison fills a missing `w:rsidR` or `w:rsidRDefault` on
 * every direct body paragraph, from the paragraph's other attribute or one
 * new session id (see `ensureMoveParagraphRevisionSessionIds`); the marker,
 * which has neither, shows whether that happened and which id it chose.
 * Returns undefined when a restored paragraph already holds that id, since
 * the full comparison would then have chosen another.
 */
function withRevisionSessionIds(blocksXml: string, sessionId: string): string | undefined {
  const blocks = bodyBlocks(`<w:body>${blocksXml}</w:body>`);
  if (!blocks) return undefined;
  const offset = '<w:body>'.length;
  let result = '';
  let at = 0;
  for (const block of blocks.blocks) {
    if (block.name !== 'w:p') continue;
    const start = block.start - offset;
    const xml = blocksXml.slice(start, block.end - offset);
    const rsidR = startTagAttribute(xml, 'w:rsidR');
    const rsidRDefault = startTagAttribute(xml, 'w:rsidRDefault');
    if (rsidR === sessionId || rsidRDefault === sessionId) return undefined;
    if (rsidR !== undefined && rsidRDefault !== undefined) continue;
    const existing = rsidR || rsidRDefault || sessionId;
    const added = (rsidR === undefined ? ` w:rsidR="${existing}"` : '') +
      (rsidRDefault === undefined ? ` w:rsidRDefault="${existing}"` : '');
    const close = tagEnd(xml, 0) - (xml[tagEnd(xml, 0) - 2] === '/' ? 2 : 1);
    result += blocksXml.slice(at, start) + xml.slice(0, close) + added;
    at = start + close;
  }
  return result + blocksXml.slice(at);
}

/** A marker paragraph as the redline holds it, without the session ids a terminal move may add. */
function withoutSessionIds(xml: string): string {
  const end = tagEnd(xml, 0);
  return xml.slice(0, end).replace(/\sw:rsid(?:R|RDefault)="[^"]*"/gu, '') + xml.slice(end);
}

/**
 * Replace each marker paragraph in the redline with the blocks it stands
 * for. Returns undefined, so the caller compares the full documents, unless
 * every marker comes back once, as a top-level body paragraph, exactly as
 * planned (apart from the session ids a terminal move adds).
 */
export async function restoreElidedRuns(redline: Buffer, plan: ElisionPlan): Promise<Buffer | undefined> {
  const archive = await DocxArchive.load(redline);
  const xml = await archive.getDocumentXml();
  const body = bodyBlocks(xml);
  if (!body) return undefined;
  const found = new Map<number, Block>();
  for (const block of body.blocks) {
    if (block.name !== 'w:p') continue;
    const text = xml.slice(block.start, block.end);
    const at = text.indexOf(MARKER_PREFIX);
    if (at < 0) continue;
    const n = Number(text.slice(at + MARKER_PREFIX.length, text.indexOf(MARKER_SUFFIX, at + MARKER_PREFIX.length)));
    if (!Number.isInteger(n) || n < 0 || n >= plan.restore.length || found.has(n)) return undefined;
    if (withoutSessionIds(text) !== plan.markers[n]) return undefined;
    found.set(n, block);
  }
  if (found.size !== plan.restore.length || xml.split(MARKER_PREFIX).length - 1 !== plan.restore.length) return undefined;
  let result = '';
  let at = 0;
  for (const block of body.blocks) {
    const text = xml.slice(block.start, block.end);
    const marker = text.indexOf(MARKER_PREFIX);
    if (block.name !== 'w:p' || marker < 0) continue;
    const n = Number(text.slice(marker + MARKER_PREFIX.length, text.indexOf(MARKER_SUFFIX, marker + MARKER_PREFIX.length)));
    const sessionId = startTagAttribute(text, 'w:rsidR');
    const restored = sessionId === undefined ? plan.restore[n]! : withRevisionSessionIds(plan.restore[n]!, sessionId);
    if (restored === undefined) return undefined;
    result += xml.slice(at, block.start) + restored;
    at = block.end;
  }
  archive.setDocumentXml(result + xml.slice(at));
  return archive.save();
}

/** A marker stands for unchanged blocks without revisions, sections or nested stories. */
export function restoredParagraphIndexes(plan: ElisionPlan, reduced: readonly string[]): number[] {
  let offset = 0;
  return reduced.map((text, index) => {
    const ordinal = index + offset;
    if (text.startsWith(MARKER_PREFIX) && text.endsWith(MARKER_SUFFIX)) {
      const marker = Number(text.slice(MARKER_PREFIX.length, -MARKER_SUFFIX.length));
      const fragment = plan.restore[marker]!;
      offset += countWordprocessingParagraphs(
        `${plan.restoreRoot}<w:body>${fragment}</w:body></w:document>`,
      ) - 1;
    }
    return ordinal;
  });
}

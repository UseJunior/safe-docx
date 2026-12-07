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
 * Revision identifiers are the one visible difference: the comparison
 * allocates them from a counter that advances for every element it
 * considers, so they depend on how much unchanged content was compared.
 * `w:id` only has to be unique, and the identifiers the set-aside blocks
 * hold stay reserved, so none is reused.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1740
 */

import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { XMLSerializer } from '@xmldom/xmldom';
import { countWordprocessingParagraphs } from '../admission.js';
import { revisionStoryPartPaths } from './revisionMarkup.js';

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
  /** The revised blocks each marker stands for, re-serialized, by marker index. */
  restore: string[];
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
  for (const match of xml.matchAll(/<w:bookmark(?:Start|End)\b[^>]*/gu)) {
    if (!/\sw:id="(?:0|[1-9]\d*)"/u.test(match[0])) return false;
  }
  const ids = (tag: string): string => [...xml.matchAll(new RegExp(`<w:${tag}\\b[^>]*?\\sw:id="([^"]*)"`, 'gu'))]
    .map((match) => match[1]).sort().join('\u0000');
  return ids('bookmarkStart') === ids('bookmarkEnd') &&
    ids('commentRangeStart') === ids('commentRangeEnd');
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
 * hold: each revision-numbering `w:id` through an inert element, and the
 * run's highest bookmark id through a hidden bookmark, since the comparison
 * numbers new bookmarks after the highest bookmark id it sees.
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

/**
 * Re-serialize revised blocks as the comparison's publication serializes an
 * unchanged block: parsed under the revised root's namespace declarations
 * and written back by xmldom, so attribute and empty-element spelling match.
 */
function reserializeBlocks(revisedXml: string, blockXml: string): string {
  const rootOpen = revisedXml.search(/<w:document[\s>]/u);
  const rootStartTag = revisedXml.slice(rootOpen, tagEnd(revisedXml, rootOpen));
  const wrapped = `${rootStartTag}<w:body>${blockXml}</w:body></w:document>`;
  const serialized = new XMLSerializer().serializeToString(parseXml(wrapped));
  const open = serialized.indexOf('<w:body>');
  const close = serialized.lastIndexOf('</w:body>');
  return serialized.slice(open + '<w:body>'.length, close);
}

const PREDEFINED_ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/**
 * An attribute value as a parser reads it: literal line breaks and tabs
 * normalized to spaces, then character and predefined entity references
 * decoded (a reference to a tab stays a tab).
 */
function decodedAttributeValue(value: string): string {
  return value.replace(/\r\n?/gu, '\n').replace(/[\t\n]/gu, ' ').replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(\w+));/gu, (reference, hex: string | undefined, decimal: string | undefined, name: string | undefined) => {
    if (name !== undefined) return PREDEFINED_ENTITIES[name] ?? reference;
    const code = Number.parseInt(hex ?? decimal!, hex ? 16 : 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : reference;
  });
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
export async function planUnchangedRunElision(original: Buffer, revised: Buffer): Promise<ElisionPlan | undefined> {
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
  const anchors = patienceAnchors(
    originalBlocks.map((xml) => blockKey(xml, stripW14)),
    revisedBlocks.map((xml) => blockKey(xml, stripW14)),
  );
  const originalSelfContained = originalBlocks.map((xml, index) => isSelfContainedBlock(xml, originalBody.blocks[index]!.name));
  const revisedSelfContained = revisedBlocks.map((xml, index) => isSelfContainedBlock(xml, revisedBody.blocks[index]!.name));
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
  const runs = elidedRuns(
    anchors,
    (o, r) => originalSelfContained[o]! && revisedSelfContained[r]! && sameBindings(r) && uniqueDocumentWideKeys(o, r),
    (o, r) => plainGap(originalXml, originalBody.blocks, o) && plainGap(revisedXml, revisedBody.blocks, r),
  );
  if (runs.length === 0) return undefined;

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
    restore,
  };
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
 * Whether restored blocks may refer to one of `names` (bookmark names,
 * compared without case, as Word matches them): through a field instruction
 * or an internal hyperlink anchor. Read loosely, by substring, so any
 * mention counts.
 */
export function restoredBlocksMentionBookmarks(plan: ElisionPlan, names: Iterable<string>): boolean {
  const wanted = [...names].map((name) => name.toUpperCase());
  if (wanted.length === 0) return false;
  for (const blocks of plan.restore) {
    if (!/instrText|w:anchor=|fldSimple/u.test(blocks)) continue;
    const upper = blocks.toUpperCase();
    if (wanted.some((name) => upper.includes(name))) return true;
  }
  return false;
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

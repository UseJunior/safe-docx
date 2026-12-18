/**
 * Independent package reader for the document checks.
 *
 * Reads a .docx with `jszip` and parses XML parts with `@xmldom/xmldom`
 * directly. It deliberately does not use the product's `DocxZip` or
 * `DocxDocument`, so the checks observe product output through a separate
 * reading path.
 */
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';

export const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
export const MC_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';

const REL_TYPE_BASES = [
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/',
  'http://purl.oclc.org/ooxml/officeDocument/relationships/',
];

export interface PackageContents {
  /** Part names without a leading slash, sorted. Directory entries excluded. */
  names: string[];
  bytes: Map<string, Uint8Array>;
}

/**
 * Read every part of a ZIP package. Throws whatever jszip throws when the
 * bytes are not a readable ZIP.
 */
export async function readPackage(
  data: Uint8Array,
  opts: { onlyXmlLike?: boolean } = {},
): Promise<PackageContents> {
  const zip = await JSZip.loadAsync(data);
  const bytes = new Map<string, Uint8Array>();
  const names: string[] = [];
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    names.push(entry.name);
    // With onlyXmlLike, skip decompressing media and other binary parts.
    if (opts.onlyXmlLike && !/\.(xml|rels)$/i.test(entry.name)) continue;
    bytes.set(entry.name, await entry.async('uint8array'));
  }
  names.sort();
  return { names, bytes };
}

export function isZipBytes(data: Uint8Array): boolean {
  return data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b && (data[2] === 0x03 || data[2] === 0x05 || data[2] === 0x07);
}

/** Parse XML text strictly; throws on any parser error or warning-level fatal. */
export function parseXmlStrict(text: string): Document {
  const onError = (level: string, message: string): void => {
    if (level !== 'warning') throw new Error(`XML ${level}: ${message}`);
  };
  const doc = new DOMParser({ onError }).parseFromString(text, 'application/xml') as unknown as Document;
  if (!doc.documentElement || doc.getElementsByTagName('parsererror').length > 0) {
    throw new Error('XML parse error');
  }
  return doc;
}

export function decodeUtf(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  return new TextDecoder('utf-8').decode(bytes);
}

/** Parse a part as XML, or return null when it is absent or not parseable. */
export function tryParsePart(pkg: PackageContents, name: string): Document | null {
  const bytes = pkg.bytes.get(name);
  if (!bytes) return null;
  try {
    return parseXmlStrict(decodeUtf(bytes));
  } catch {
    return null;
  }
}

/**
 * XML parts are recognised by extension (.xml, .rels) or by a content type in
 * `[Content_Types].xml` that is XML (`…+xml`, `application/xml`, `text/xml`).
 */
export function xmlPartNames(pkg: PackageContents): Set<string> {
  const result = new Set<string>();
  const ct = tryParsePart(pkg, '[Content_Types].xml');
  const defaults = new Map<string, string>();
  const overrides = new Map<string, string>();
  if (ct) {
    for (const el of elementsNS(ct.documentElement, CT_NS, 'Default')) {
      defaults.set((el.getAttribute('Extension') ?? '').toLowerCase(), el.getAttribute('ContentType') ?? '');
    }
    for (const el of elementsNS(ct.documentElement, CT_NS, 'Override')) {
      overrides.set((el.getAttribute('PartName') ?? '').replace(/^\//, ''), el.getAttribute('ContentType') ?? '');
    }
  }
  const isXmlType = (type: string | undefined): boolean =>
    !!type && (type.endsWith('+xml') || type === 'application/xml' || type === 'text/xml');
  for (const name of pkg.names) {
    const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
    if (ext === 'xml' || ext === 'rels' || isXmlType(overrides.get(name)) || isXmlType(defaults.get(ext))) {
      result.add(name);
    }
  }
  return result;
}

export function elementsNS(root: Element | Document, ns: string, local: string): Element[] {
  return Array.from((root as Element).getElementsByTagNameNS(ns, local));
}

export function childElements(node: Node): Element[] {
  const out: Element[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling) if (c.nodeType === 1) out.push(c as Element);
  return out;
}

export function isW(el: Element, local: string): boolean {
  return el.namespaceURI === W_NS && el.localName === local;
}

// ── relationships ────────────────────────────────────────────────────────────

export interface Relationship { id: string; type: string; target: string; external: boolean }

function relsPartFor(partName: string): string {
  const slash = partName.lastIndexOf('/');
  const dir = slash >= 0 ? partName.slice(0, slash + 1) : '';
  return `${dir}_rels/${partName.slice(slash + 1)}.rels`;
}

function resolveTarget(sourcePart: string, target: string): string {
  if (target.startsWith('/')) return normalizePath(target.slice(1));
  const slash = sourcePart.lastIndexOf('/');
  const dir = slash >= 0 ? sourcePart.slice(0, slash + 1) : '';
  return normalizePath(dir + target);
}

function normalizePath(path: string): string {
  const out: string[] = [];
  for (const seg of path.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
}

/** Relationships of a part (`''` for the package), with resolved targets. */
export function readRelationships(pkg: PackageContents, sourcePart: string): Relationship[] {
  const doc = tryParsePart(pkg, sourcePart === '' ? '_rels/.rels' : relsPartFor(sourcePart));
  if (!doc) return [];
  return elementsNS(doc.documentElement, PKG_REL_NS, 'Relationship').map((el) => {
    const external = el.getAttribute('TargetMode') === 'External';
    const rawTarget = el.getAttribute('Target') ?? '';
    return {
      id: el.getAttribute('Id') ?? '',
      type: el.getAttribute('Type') ?? '',
      target: external ? rawTarget : resolveTarget(sourcePart, decodeURIComponentSafe(rawTarget)),
      external,
    };
  });
}

function decodeURIComponentSafe(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

export function relTypeIs(rel: Relationship, suffix: string): boolean {
  return REL_TYPE_BASES.some((base) => rel.type === base + suffix);
}

// ── XML equality ────────────────────────────────────────────────────────────

/**
 * Compare two parsed XML documents. Element and attribute names compare by
 * namespace URI + local name, attributes as an unordered set, text and
 * comments exactly. Namespace declarations (`xmlns`, `xmlns:*`) and the XML
 * declaration are ignored, so prefix spelling does not matter.
 *
 * Returns null when equal, else a short path to the first difference.
 */
export function firstXmlDifference(a: Document, b: Document): string | null {
  return compareNodes(a.documentElement, b.documentElement, '');
}

function nodeLabel(el: Element): string {
  return el.namespaceURI === W_NS ? `w:${el.localName}` : (el.localName ?? el.nodeName);
}

function significantChildren(node: Node): Node[] {
  const out: Node[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.nodeType === 7 /* PI */ && (c as ProcessingInstruction).target === 'xml') continue;
    if (c.nodeType === 1 || c.nodeType === 3 || c.nodeType === 4 || c.nodeType === 7 || c.nodeType === 8) out.push(c);
  }
  return out;
}

function attributeMap(el: Element): Map<string, string> {
  const map = new Map<string, string>();
  for (let i = 0; i < el.attributes.length; i += 1) {
    const attr = el.attributes.item(i)!;
    if (attr.namespaceURI === XMLNS_NS || attr.name === 'xmlns' || attr.name.startsWith('xmlns:')) continue;
    map.set(`{${attr.namespaceURI ?? ''}}${attr.localName ?? attr.name}`, attr.value);
  }
  return map;
}

/** Iterative depth-first comparison, so deeply nested parts cannot overflow the stack. */
function compareNodes(rootA: Element, rootB: Element, rootPath: string): string | null {
  const stack: Array<[Element, Element, string]> = [[rootA, rootB, rootPath]];
  while (stack.length > 0) {
    const [a, b, path] = stack.pop()!;
    const here = `${path}/${nodeLabel(a)}`;
    if (a.namespaceURI !== b.namespaceURI || a.localName !== b.localName) return `${path}/${nodeLabel(a)}≠${nodeLabel(b)}`;
    const aa = attributeMap(a);
    const ba = attributeMap(b);
    for (const [key, value] of aa) {
      if (!ba.has(key)) return `${here}/@${key.slice(key.indexOf('}') + 1)} removed`;
      if (ba.get(key) !== value) return `${here}/@${key.slice(key.indexOf('}') + 1)} changed`;
    }
    for (const key of ba.keys()) if (!aa.has(key)) return `${here}/@${key.slice(key.indexOf('}') + 1)} added`;
    const ac = significantChildren(a);
    const bc = significantChildren(b);
    const n = Math.min(ac.length, bc.length);
    const nested: Array<[Element, Element, string]> = [];
    for (let i = 0; i < n; i += 1) {
      const x = ac[i]!;
      const y = bc[i]!;
      const xKind = x.nodeType === 4 ? 3 : x.nodeType;
      const yKind = y.nodeType === 4 ? 3 : y.nodeType;
      if (xKind !== yKind) return `${here}[${i}] node kind changed`;
      if (xKind === 1) nested.push([x as Element, y as Element, `${here}[${i}]`]);
      else if ((x.nodeValue ?? '') !== (y.nodeValue ?? '')) return `${here}[${i}] text changed`;
    }
    if (ac.length !== bc.length) return `${here} child count ${ac.length}→${bc.length}`;
    for (let i = nested.length - 1; i >= 0; i -= 1) stack.push(nested[i]!);
  }
  return null;
}

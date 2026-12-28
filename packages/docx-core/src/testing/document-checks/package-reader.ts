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
export const W14_NS = 'http://schemas.microsoft.com/office/word/2010/wordml';
export const W15_NS = 'http://schemas.microsoft.com/office/word/2012/wordml';

const REL_TYPE_BASES = [
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/',
  'http://purl.oclc.org/ooxml/officeDocument/relationships/',
];

export interface PackageContents {
  /** Part names without a leading slash, sorted. Directory entries excluded. */
  names: string[];
  bytes: Map<string, Uint8Array>;
  /** The open archive, for loading parts not read up front (see loadParts). */
  zip?: JSZip;
}

/**
 * Read every part of a ZIP package. Throws whatever jszip throws when the
 * bytes are not a readable ZIP.
 */
export async function readPackage(
  data: Uint8Array,
  opts: { only?: (name: string) => boolean } = {},
): Promise<PackageContents> {
  const zip = await JSZip.loadAsync(data);
  const bytes = new Map<string, Uint8Array>();
  const names: string[] = [];
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    names.push(entry.name);
    // With `only`, other parts are listed but not decompressed yet.
    if (opts.only && !opts.only(entry.name)) continue;
    bytes.set(entry.name, await entry.async('uint8array'));
  }
  names.sort();
  return { names, bytes, zip };
}

/** Decompress named parts that `readPackage({ only })` skipped. */
export async function loadParts(pkg: PackageContents, names: Iterable<string>): Promise<void> {
  for (const name of names) {
    if (pkg.bytes.has(name)) continue;
    const entry = pkg.zip?.file(name);
    if (entry) pkg.bytes.set(name, await entry.async('uint8array'));
  }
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

/**
 * The XML part declares an encoding the harness does not decode (anything
 * but UTF-8 and UTF-16). The class name is the reported error name:
 * `HarnessRead:UnsupportedEncoding`.
 */
export class UnsupportedEncoding extends Error {}

const XML_DECL_ENCODING = /^<\?xml\s[^>]*?\bencoding\s*=\s*(["'])([^"']*)\1/;

/** Encoding named in an XML declaration's text, lower-cased; `utf-8` when absent. */
export function declaredEncoding(declarationOrText: string): string {
  const match = XML_DECL_ENCODING.exec(declarationOrText);
  return match ? match[2]!.trim().toLowerCase() : 'utf-8';
}

function encodingFamily(label: string): 'utf-8' | 'utf-16' | null {
  if (label === 'utf-8' || label === 'utf8') return 'utf-8';
  if (label === 'utf-16' || label === 'utf-16le' || label === 'utf-16be') return 'utf-16';
  return null;
}

/**
 * Decode XML bytes by their byte-order mark and declared encoding, with
 * `fatal: true` so malformed bytes throw instead of becoming U+FFFD.
 * UTF-8 (with or without BOM) and UTF-16 (BOM, or a declaration-led
 * `<` pattern) are decoded. Any other declared encoding throws
 * UnsupportedEncoding; a BOM that contradicts the declaration throws Error.
 */
export function decodeUtf(bytes: Uint8Array): string {
  let text: string;
  let bomFamily: 'utf-8' | 'utf-16' | null = null;
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    bomFamily = 'utf-16';
    text = new TextDecoder('utf-16le', { fatal: true }).decode(bytes.subarray(2));
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    bomFamily = 'utf-16';
    text = new TextDecoder('utf-16be', { fatal: true }).decode(bytes.subarray(2));
  } else if (bytes.length >= 4 && bytes[0] === 0x3c && bytes[1] === 0x00 && bytes[2] === 0x3f && bytes[3] === 0x00) {
    text = new TextDecoder('utf-16le', { fatal: true }).decode(bytes);
    bomFamily = 'utf-16';
  } else if (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x3c && bytes[2] === 0x00 && bytes[3] === 0x3f) {
    text = new TextDecoder('utf-16be', { fatal: true }).decode(bytes);
    bomFamily = 'utf-16';
  } else {
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) bomFamily = 'utf-8';
    // The declaration is ASCII; read it before choosing a decoder.
    const head = Array.from(bytes.subarray(bomFamily ? 3 : 0, (bomFamily ? 3 : 0) + 200), (b) => String.fromCharCode(b)).join('');
    const label = declaredEncoding(head);
    const family = encodingFamily(label);
    if (family === null) throw new UnsupportedEncoding(`declared encoding ${label}`);
    if (family !== 'utf-8') throw new Error(`declared encoding ${label} without a UTF-16 byte pattern`);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes); // strips a UTF-8 BOM
  }
  const label = declaredEncoding(text);
  const family = encodingFamily(label);
  // A UTF-16 entity may omit the declaration's encoding only with a BOM.
  if (!XML_DECL_ENCODING.test(text) && bomFamily === 'utf-16' && bytes[0] !== 0xff && bytes[0] !== 0xfe) {
    throw new Error('UTF-16 without a byte-order mark or encoding declaration');
  }
  if (XML_DECL_ENCODING.test(text)) {
    if (family === null) throw new UnsupportedEncoding(`declared encoding ${label}`);
    if (family !== 'utf-16') throw new Error(`declared encoding ${label} contradicts a UTF-16 byte pattern`);
  }
  return text;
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
 * namespace URI + local name, attributes as an unordered set. Namespace
 * declarations (`xmlns`, `xmlns:*`) are compared like any other attribute,
 * element by element, so a change of prefix binding is a difference.
 * Processing instructions compare by target and data; comments exactly.
 * Adjacent text and CDATA are coalesced into one logical string. Nodes
 * outside the root element are compared too, including a document type
 * declaration (added, removed or changed is a difference). From the XML
 * declaration only the declared encoding is compared (case-insensitive;
 * absent means UTF-8), since it decides how the part's bytes are read.
 *
 * Returns null when equal, else a short path to the first difference.
 */
export function firstXmlDifference(a: Document, b: Document): string | null {
  const ea = documentEncoding(a);
  const eb = documentEncoding(b);
  if (ea !== eb) return `XML declaration encoding ${ea}→${eb}`;
  return compareChildren(a as unknown as Node, b as unknown as Node, '');
}

function documentEncoding(doc: Document): string {
  for (let c = doc.firstChild; c; c = c.nextSibling) {
    if (c.nodeType === 7 && (c as ProcessingInstruction).target === 'xml') {
      return declaredEncoding(`<?xml ${(c as ProcessingInstruction).data ?? ''}?>`);
    }
  }
  return 'utf-8';
}

function nodeLabel(el: Element): string {
  return el.namespaceURI === W_NS ? `w:${el.localName}` : (el.localName ?? el.nodeName);
}

type LogicalNode =
  | { kind: 'element'; el: Element }
  | { kind: 'text'; value: string }
  | { kind: 'comment'; value: string }
  | { kind: 'pi'; target: string; value: string }
  | { kind: 'doctype'; value: string };

function logicalChildren(node: Node): LogicalNode[] {
  const out: LogicalNode[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.nodeType === 3 || c.nodeType === 4) {
      const last = out[out.length - 1];
      if (last && last.kind === 'text') last.value += c.nodeValue ?? '';
      else out.push({ kind: 'text', value: c.nodeValue ?? '' });
    } else if (c.nodeType === 1) {
      out.push({ kind: 'element', el: c as Element });
    } else if (c.nodeType === 8) {
      out.push({ kind: 'comment', value: c.nodeValue ?? '' });
    } else if (c.nodeType === 7) {
      const pi = c as ProcessingInstruction;
      if (pi.target === 'xml') continue; // the XML declaration
      out.push({ kind: 'pi', target: pi.target, value: pi.data ?? '' });
    } else if (c.nodeType === 10) {
      const dt = c as DocumentType;
      const internal = (dt as unknown as { internalSubset?: string }).internalSubset ?? '';
      out.push({ kind: 'doctype', value: JSON.stringify([dt.name, dt.publicId ?? '', dt.systemId ?? '', internal]) });
    }
  }
  return out;
}

function attributeMap(el: Element): Map<string, string> {
  const map = new Map<string, string>();
  for (let i = 0; i < el.attributes.length; i += 1) {
    const attr = el.attributes.item(i)!;
    if (attr.name === 'xmlns' || attr.name.startsWith('xmlns:')) {
      map.set(`{decl}${attr.name}`, attr.value);
      continue;
    }
    map.set(`{${attr.namespaceURI ?? ''}}${attr.localName ?? attr.name}`, attr.value);
  }
  return map;
}

function attrLabel(key: string): string {
  return key.startsWith('{decl}') ? key.slice(6) : key.slice(key.indexOf('}') + 1);
}

/** Compare the logical children of two nodes; descends iteratively. */
function compareChildren(rootA: Node, rootB: Node, rootPath: string): string | null {
  const stack: Array<[Node, Node, string]> = [[rootA, rootB, rootPath]];
  while (stack.length > 0) {
    const [a, b, here] = stack.pop()!;
    const ac = logicalChildren(a);
    const bc = logicalChildren(b);
    const n = Math.min(ac.length, bc.length);
    const nested: Array<[Node, Node, string]> = [];
    for (let i = 0; i < n; i += 1) {
      const x = ac[i]!;
      const y = bc[i]!;
      if (x.kind !== y.kind) return `${here}[${i}] node kind changed`;
      if (x.kind === 'element' && y.kind === 'element') {
        const path = `${here}[${i}]/${nodeLabel(x.el)}`;
        if (x.el.namespaceURI !== y.el.namespaceURI || x.el.localName !== y.el.localName) {
          return `${here}[${i}]/${nodeLabel(x.el)}≠${nodeLabel(y.el)}`;
        }
        const aa = attributeMap(x.el);
        const ba = attributeMap(y.el);
        for (const [key, value] of aa) {
          if (!ba.has(key)) return `${path}/@${attrLabel(key)} removed`;
          if (ba.get(key) !== value) return `${path}/@${attrLabel(key)} changed`;
        }
        for (const key of ba.keys()) if (!aa.has(key)) return `${path}/@${attrLabel(key)} added`;
        nested.push([x.el, y.el, path]);
      } else if (x.kind === 'pi' && y.kind === 'pi') {
        if (x.target !== y.target || x.value !== y.value) return `${here}[${i}] processing instruction changed`;
      } else if ((x as { value: string }).value !== (y as { value: string }).value) {
        return `${here}[${i}] ${x.kind} changed`;
      }
    }
    if (ac.length !== bc.length) return `${here} child count ${ac.length}→${bc.length}`;
    for (let i = nested.length - 1; i >= 0; i -= 1) stack.push(nested[i]!);
  }
  return null;
}

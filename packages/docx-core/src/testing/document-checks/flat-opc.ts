/**
 * Flat OPC: a whole Word package in one XML file (root `pkg:package`, one
 * `pkg:part` per part). The checks run on the ZIP package unpacked here, so
 * a round-trip result for a flat-OPC file describes the unpacked package.
 *
 * Unpacking is deterministic: `[Content_Types].xml` first, then parts in
 * document order, with a fixed timestamp.
 */
import JSZip from 'jszip';
import { XMLSerializer } from '@xmldom/xmldom';
import { childElements, decodeUtf, parseXmlStrict } from './package-reader.js';

export const PKG_NS = 'http://schemas.microsoft.com/office/2006/xmlPackage';
const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const RELS_CONTENT_TYPE = 'application/vnd.openxmlformats-package.relationships+xml';
const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const FIXED_DATE = new Date(Date.UTC(1980, 0, 1, 0, 0, 0));

/** The flat-OPC file could not be read; reported as `HarnessRead:FlatOpc`. */
export class FlatOpcError extends Error {}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
const XML_WHITESPACE = /[\x20\x09\x0a\x0d]/g;

/**
 * Serialize the document-level content of one `pkg:xmlData`: the part root
 * plus any comments and processing instructions around it, in order. The
 * root is copied and given every namespace declaration in scope from its
 * flat-OPC ancestors that it does not declare itself (nearest ancestor wins),
 * so a prefix used only in an attribute value such as
 * `mc:Choice Requires="w14"` or `mc:Ignorable` stays bound in the part.
 */
function serializeXmlData(xmlData: Element, serializer: XMLSerializer): string {
  let root: Element | null = null;
  const nodes: Node[] = [];
  for (let c = xmlData.firstChild; c; c = c.nextSibling) {
    if (c.nodeType === 1) {
      if (root) throw new FlatOpcError('pkg:xmlData without exactly one child element');
      root = c as Element;
      nodes.push(c);
    } else if (c.nodeType === 7 || c.nodeType === 8) {
      nodes.push(c);
    } else if ((c.nodeType === 3 || c.nodeType === 4) && (c.nodeValue ?? '').replace(XML_WHITESPACE, '') !== '') {
      throw new FlatOpcError('pkg:xmlData with text outside the part root');
    }
  }
  if (!root) throw new FlatOpcError('pkg:xmlData without exactly one child element');

  const inherited = new Map<string, string>();
  for (let anc = xmlData as Node | null; anc && anc.nodeType === 1; anc = anc.parentNode) {
    const el = anc as Element;
    for (let i = 0; i < el.attributes.length; i += 1) {
      const attr = el.attributes.item(i)!;
      if ((attr.name === 'xmlns' || attr.name.startsWith('xmlns:')) && !inherited.has(attr.name)) {
        inherited.set(attr.name, attr.value);
      }
    }
  }
  const copy = root.cloneNode(true) as Element;
  for (const [declName, value] of inherited) {
    if (!copy.hasAttribute(declName)) copy.setAttributeNS(XMLNS_NS, declName, value);
  }
  return nodes.map((n) => serializer.serializeToString((n === root ? copy : n) as unknown as Node)).join('');
}

/**
 * Decode `pkg:binaryData` text. XML whitespace is removed; what remains must
 * be canonical-alphabet base64 with correct padding. `Buffer.from` would
 * silently skip invalid characters instead.
 */
function decodeBase64Strict(text: string): Uint8Array {
  const base64 = text.replace(XML_WHITESPACE, '');
  const match = /^([A-Za-z0-9+/]*)(={0,2})$/.exec(base64);
  // Strict alphabet; '=' only at the end, at most two. Missing padding is
  // accepted (a remainder of 2 or 3 decodes as if padded; real flat-OPC
  // files omit it, e.g. Test27097.xml); a remainder of 1 is never valid.
  const data = match?.[1] ?? '';
  const pad = match?.[2] ?? '';
  const rest = data.length % 4;
  const valid = !!match && rest !== 1 && (pad === '' || (pad.length === 1 && rest === 3) || (pad.length === 2 && rest === 2));
  if (!valid) throw new FlatOpcError('pkg:binaryData is not valid base64');
  return new Uint8Array(Buffer.from(data, 'base64'));
}

/** True when the bytes parse as XML with a `pkg:package` root. Never throws. */
export function looksLikeFlatOpc(data: Uint8Array): boolean {
  if (data.length >= 2 && data[0] === 0x50 && data[1] === 0x4b) return false; // ZIP
  try {
    const root = parseXmlStrict(decodeUtf(data)).documentElement;
    return root.namespaceURI === PKG_NS && root.localName === 'package';
  } catch {
    return false;
  }
}

/** Convert flat-OPC bytes into ZIP package bytes. Throws FlatOpcError. */
export async function flatOpcToZip(data: Uint8Array): Promise<Uint8Array> {
  let doc: Document;
  try {
    doc = parseXmlStrict(decodeUtf(data));
  } catch {
    throw new FlatOpcError('not well-formed XML');
  }
  const root = doc.documentElement;
  if (root.namespaceURI !== PKG_NS || root.localName !== 'package') throw new FlatOpcError('root is not pkg:package');
  const parts = childElements(root).filter((el) => el.namespaceURI === PKG_NS && el.localName === 'part');
  if (parts.length === 0) throw new FlatOpcError('no pkg:part');

  const serializer = new XMLSerializer();
  const members: Array<{ name: string; bytes: Uint8Array | string }> = [];
  const overrides: string[] = [];
  const seen = new Set<string>();
  let relsDefault = false;
  let xmlDefault = false;
  for (const part of parts) {
    const rawName = part.getAttributeNS(PKG_NS, 'name') || part.getAttribute('pkg:name') || '';
    const contentType = part.getAttributeNS(PKG_NS, 'contentType') || part.getAttribute('pkg:contentType') || '';
    const name = rawName.replace(/^\//, '');
    if (!name || name.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
      throw new FlatOpcError('part with an unusable pkg:name');
    }
    // OPC part names are equivalent when they differ only in ASCII case.
    const key = name.toLowerCase();
    if (key === '[content_types].xml') throw new FlatOpcError('pkg:part named [Content_Types].xml');
    if (seen.has(key)) throw new FlatOpcError(`duplicate pkg:part ${rawName}`);
    seen.add(key);
    if (!contentType) throw new FlatOpcError(`pkg:part ${rawName} without pkg:contentType`);
    const payloads = childElements(part).filter((el) => el.namespaceURI === PKG_NS && (el.localName === 'xmlData' || el.localName === 'binaryData'));
    if (payloads.length !== 1) throw new FlatOpcError(`pkg:part ${rawName} needs exactly one of pkg:xmlData and pkg:binaryData`);
    const payload = payloads[0]!;
    if (payload.localName === 'xmlData') {
      members.push({ name, bytes: XML_DECLARATION + serializeXmlData(payload, serializer) });
    } else {
      members.push({ name, bytes: decodeBase64Strict(payload.textContent ?? '') });
    }
    if (name.toLowerCase().endsWith('.rels') && contentType === RELS_CONTENT_TYPE) {
      relsDefault = true;
    } else if (name.toLowerCase().endsWith('.xml') && contentType === 'application/xml') {
      xmlDefault = true;
    } else {
      overrides.push(`<Override PartName="/${escapeAttr(name)}" ContentType="${escapeAttr(contentType)}"/>`);
    }
  }

  const defaults = [
    relsDefault ? `<Default Extension="rels" ContentType="${RELS_CONTENT_TYPE}"/>` : '',
    xmlDefault ? '<Default Extension="xml" ContentType="application/xml"/>' : '',
  ].join('');
  const contentTypes = `${XML_DECLARATION}<Types xmlns="${CT_NS}">${defaults}${overrides.join('')}</Types>`;

  const zip = new JSZip();
  // JSZip would date the folder entries it adds itself with the current time.
  const options = { date: FIXED_DATE, createFolders: false };
  zip.file('[Content_Types].xml', contentTypes, options);
  for (const member of members) zip.file(member.name, member.bytes, options);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

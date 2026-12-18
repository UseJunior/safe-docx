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
  let relsDefault = false;
  let xmlDefault = false;
  for (const part of parts) {
    const rawName = part.getAttributeNS(PKG_NS, 'name') || part.getAttribute('pkg:name') || '';
    const contentType = part.getAttributeNS(PKG_NS, 'contentType') || part.getAttribute('pkg:contentType') || '';
    const name = rawName.replace(/^\//, '');
    if (!name || name.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
      throw new FlatOpcError('part with an unusable pkg:name');
    }
    const xmlData = childElements(part).find((el) => el.namespaceURI === PKG_NS && el.localName === 'xmlData');
    const binaryData = childElements(part).find((el) => el.namespaceURI === PKG_NS && el.localName === 'binaryData');
    if (xmlData) {
      const children = childElements(xmlData);
      if (children.length !== 1) throw new FlatOpcError('pkg:xmlData without exactly one child element');
      members.push({ name, bytes: XML_DECLARATION + serializer.serializeToString(children[0] as unknown as Node) });
    } else if (binaryData) {
      const base64 = (binaryData.textContent ?? '').replace(/\s+/g, '');
      members.push({ name, bytes: new Uint8Array(Buffer.from(base64, 'base64')) });
    } else {
      throw new FlatOpcError('pkg:part with neither pkg:xmlData nor pkg:binaryData');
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
  zip.file('[Content_Types].xml', contentTypes, { date: FIXED_DATE });
  for (const member of members) zip.file(member.name, member.bytes, { date: FIXED_DATE });
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

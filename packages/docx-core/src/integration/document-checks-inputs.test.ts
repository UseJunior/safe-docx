/**
 * Document checks (#1907): input hardening. Flat OPC unpacking and
 * validation, XML encoding and DOCTYPE handling in the round-trip
 * comparison, and the pure helpers of scripts/run_document_checks.ts
 * (worker reply validation, timeouts as incomplete runs).
 */
import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { flatOpcToZip, FlatOpcError } from '../testing/document-checks/flat-opc.js';
import { CHECK_NAMES, type DocumentCheckRecord } from '../testing/document-checks/types.js';
import { runDocumentChecks } from '../testing/document-checks/run-document-checks.js';
import {
  UnsupportedEncoding,
  decodeUtf,
  firstXmlDifference,
  parseXmlStrict,
  readPackage,
} from '../testing/document-checks/package-reader.js';
import { comparePackages } from '../testing/document-checks/round-trip-check.js';
import type { CheckOutcome } from '../testing/document-checks/types.js';

// The run script lives outside this package's rootDir, so load it at run
// time (a static import would pull it into the package's tsc program).
interface RunScript {
  HARNESS_FAILURE_ERROR_NAMES: string[];
  classifyRecords: <T extends { record: DocumentCheckRecord }>(results: T[]) => { harnessFailures: T[]; incomplete: T[] };
  isHarnessFailure: (outcome: CheckOutcome) => boolean;
  validateReply: (reply: unknown, sha256: string) => DocumentCheckRecord | null;
}
const RUN_SCRIPT = new URL('../../../../scripts/run_document_checks.ts', import.meta.url).href;
const { HARNESS_FAILURE_ERROR_NAMES, classifyRecords, isHarnessFailure, validateReply } =
  (await import(/* @vite-ignore */ RUN_SCRIPT)) as RunScript;

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const PKG = 'http://schemas.microsoft.com/office/2006/xmlPackage';
const RELS_TYPE = 'application/vnd.openxmlformats-package.relationships+xml';
const MAIN_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const RELS_PART =
  `<pkg:part pkg:name="/_rels/.rels" pkg:contentType="${RELS_TYPE}"><pkg:xmlData>` +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
  `</Relationships></pkg:xmlData></pkg:part>`;
const pkg = (parts: string, packageAttrs = ''): string =>
  `<?xml version="1.0" encoding="UTF-8"?><pkg:package xmlns:pkg="${PKG}"${packageAttrs}>${parts}</pkg:package>`;
const docPart = (inner: string, partAttrs = '', name = '/word/document.xml'): string =>
  `<pkg:part pkg:name="${name}" pkg:contentType="${MAIN_TYPE}"${partAttrs}><pkg:xmlData>${inner}</pkg:xmlData></pkg:part>`;
const binPart = (name: string, data: string): string =>
  `<pkg:part pkg:name="${name}" pkg:contentType="application/octet-stream"><pkg:binaryData>${data}</pkg:binaryData></pkg:part>`;
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

async function unpackedPart(flat: string, name: string): Promise<string> {
  const unpacked = await readPackage(await flatOpcToZip(enc(flat)));
  return new TextDecoder().decode(unpacked.bytes.get(name));
}

describe('document checks — flat OPC namespaces and document-level nodes', () => {
  it('declares a prefix inherited from pkg:package and used only in mc:Choice Requires', async () => {
    const body =
      `<w:document xmlns:w="${W}" xmlns:mc="${MC}" mc:Ignorable="w14"><w:body>` +
      `<mc:AlternateContent><mc:Choice Requires="w14"><w:p/></mc:Choice><mc:Fallback><w:p/></mc:Fallback></mc:AlternateContent>` +
      `<w:sectPr/></w:body></w:document>`;
    const part = await unpackedPart(pkg(RELS_PART + docPart(body), ` xmlns:w14="${W14}"`), 'word/document.xml');
    const root = parseXmlStrict(part).documentElement;
    expect(root.getAttribute('xmlns:w14')).toBe(W14);
    expect(root.lookupNamespaceURI('w14')).toBe(W14);
  });

  it('nearest ancestor wins and the part root keeps its own declaration', async () => {
    const shadowed = 'urn:outer';
    const nearest = 'urn:nearest';
    const own = 'urn:own';
    const body = `<w:document xmlns:w="${W}" xmlns:o="${own}"><w:body><w:sectPr/></w:body></w:document>`;
    const flat = pkg(RELS_PART + docPart(body, ` xmlns:x="${nearest}" xmlns:o="urn:ignored"`), ` xmlns:x="${shadowed}"`);
    const root = parseXmlStrict(await unpackedPart(flat, 'word/document.xml')).documentElement;
    expect(root.getAttribute('xmlns:x')).toBe(nearest);
    expect(root.getAttribute('xmlns:o')).toBe(own);
  });

  it('keeps comments and processing instructions around the part root, in order', async () => {
    const body = `<!--before--><?app one?><w:document xmlns:w="${W}"><w:body><w:sectPr/></w:body></w:document><?app two?><!--after-->`;
    const part = await unpackedPart(pkg(RELS_PART + docPart(body)), 'word/document.xml');
    const kinds: string[] = [];
    for (let c = parseXmlStrict(part).firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 7 && (c as ProcessingInstruction).target === 'xml') continue;
      kinds.push(c.nodeType === 8 ? `comment:${c.nodeValue}` : c.nodeType === 7 ? `pi:${(c as ProcessingInstruction).data}` : `el:${(c as Element).localName}`);
    }
    expect(kinds).toEqual(['comment:before', 'pi:one', 'el:document', 'pi:two', 'comment:after']);
  });
});

describe('document checks — flat OPC input validation', () => {
  const body = `<w:document xmlns:w="${W}"><w:body><w:sectPr/></w:body></w:document>`;
  const cases: Array<[string, string]> = [
    ['duplicate part names (case-insensitive)', pkg(RELS_PART + docPart(body) + docPart(body, '', '/WORD/Document.xml'))],
    ['a part named [Content_Types].xml', pkg(RELS_PART + docPart(body) + `<pkg:part pkg:name="/[Content_Types].xml" pkg:contentType="application/xml"><pkg:xmlData><Types/></pkg:xmlData></pkg:part>`)],
    ['a part without pkg:contentType', pkg(RELS_PART + `<pkg:part pkg:name="/word/document.xml"><pkg:xmlData>${body}</pkg:xmlData></pkg:part>`)],
    ['a part with both payloads', pkg(RELS_PART + `<pkg:part pkg:name="/word/document.xml" pkg:contentType="${MAIN_TYPE}"><pkg:xmlData>${body}</pkg:xmlData><pkg:binaryData>AA==</pkg:binaryData></pkg:part>`)],
    ['a part with neither payload', pkg(RELS_PART + docPart(body) + `<pkg:part pkg:name="/x.bin" pkg:contentType="application/octet-stream"/>`)],
    ['base64 with a character outside the alphabet', pkg(RELS_PART + docPart(body) + binPart('/x.bin', 'Y!Q=='))],
    ['base64 whose length leaves a remainder of 1', pkg(RELS_PART + docPart(body) + binPart('/x.bin', 'AQIDB'))],
    ['base64 with too much padding', pkg(RELS_PART + docPart(body) + binPart('/x.bin', 'AQ==='))],
    ['base64 with misplaced padding', pkg(RELS_PART + docPart(body) + binPart('/x.bin', 'A=AA'))],
  ];

  for (const [label, flat] of cases) {
    it(`refuses ${label} as HarnessRead:FlatOpc`, async () => {
      await expect(flatOpcToZip(enc(flat))).rejects.toBeInstanceOf(FlatOpcError);
      const record = await runDocumentChecks('4'.repeat(64), enc(flat), 'flat-opc');
      for (const name of CHECK_NAMES) expect(record.checks[name]).toMatchObject({ status: 'error', errorName: 'HarnessRead:FlatOpc' });
    });
  }

  it('accepts base64 split by XML whitespace', async () => {
    const unpacked = await readPackage(await flatOpcToZip(enc(pkg(RELS_PART + docPart(body) + binPart('/x.bin', ' AQID\r\n\tBA== ')))));
    expect([...unpacked.bytes.get('x.bin')!]).toEqual([1, 2, 3, 4]);
  });

  it('accepts base64 with missing padding (remainder 2 or 3)', async () => {
    const bytesOf = async (data: string) => [...(await readPackage(await flatOpcToZip(enc(pkg(RELS_PART + docPart(body) + binPart('/x.bin', data)))))).bytes.get('x.bin')!];
    expect(await bytesOf('AQIDBA')).toEqual([1, 2, 3, 4]);
    expect(await bytesOf('AQIDBAU')).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('document checks — XML encoding and DOCTYPE in round-trip comparison', () => {
  async function zipOf(files: Record<string, Uint8Array | string>): Promise<Uint8Array> {
    const zip = new JSZip();
    for (const [name, data] of Object.entries(files)) zip.file(name, data);
    return zip.generateAsync({ type: 'uint8array' });
  }
  async function compareItem(before: Uint8Array | string, after: Uint8Array | string) {
    return comparePackages(
      await readPackage(await zipOf({ 'customXml/item1.xml': before })),
      await readPackage(await zipOf({ 'customXml/item1.xml': after })),
    );
  }

  it('a declaration changed from UTF-8 to US-ASCII over UTF-8 bytes is a difference', async () => {
    const before = '<?xml version="1.0" encoding="UTF-8"?><item>Café</item>';
    expect(await compareItem(before, before.replace('UTF-8', 'US-ASCII'))).toMatchObject({ status: 'fail', reason: 'xml-part-changed' });
    // Case of the label alone is not a difference.
    expect(await compareItem(before, before.replace('UTF-8', 'utf-8'))).toBeNull();
    // Absent means UTF-8.
    expect(await compareItem(before, '<?xml version="1.0"?><item>Café</item>')).toBeNull();
  });

  it('declared encodings compare in firstXmlDifference', () => {
    const a = parseXmlStrict('<?xml version="1.0" encoding="UTF-8"?><item/>');
    const b = parseXmlStrict('<?xml version="1.0" encoding="UTF-16"?><item/>');
    expect(firstXmlDifference(a, b)).toMatch(/encoding/);
  });

  it('adding a DOCTYPE is a difference', async () => {
    expect(await compareItem('<item/>', '<!DOCTYPE item><item/>')).toMatchObject({ status: 'fail', reason: 'xml-part-changed' });
    expect(await compareItem('<!DOCTYPE item><item/>', '<item/>')).toMatchObject({ status: 'fail', reason: 'xml-part-changed' });
  });

  it('a UTF-16 part with a byte-order mark decodes and compares equal to itself', async () => {
    const text = '<?xml version="1.0" encoding="UTF-16"?><item>Café</item>';
    const utf16 = new Uint8Array(2 + text.length * 2);
    utf16[0] = 0xff; utf16[1] = 0xfe;
    for (let i = 0; i < text.length; i += 1) { utf16[2 + i * 2] = text.charCodeAt(i) & 0xff; utf16[3 + i * 2] = text.charCodeAt(i) >> 8; }
    expect(decodeUtf(utf16)).toBe(text);
    expect(await compareItem(utf16, utf16.slice())).toBeNull();
    // Same content, re-encoded as UTF-8 with a matching declaration change, still differs by declaration.
    expect(await compareItem(utf16, text.replace('UTF-16', 'UTF-8'))).toMatchObject({ reason: 'xml-part-changed' });
  });

  it('an unsupported declared encoding throws UnsupportedEncoding', () => {
    expect(() => decodeUtf(enc('<?xml version="1.0" encoding="ISO-8859-1"?><item/>'))).toThrow(UnsupportedEncoding);
    expect(new UnsupportedEncoding('x').constructor.name).toBe('UnsupportedEncoding');
  });

  it('the same unsupported encoding on both sides is a harness read error, not a pass or a binary difference', async () => {
    const latin = (body: string) => enc(`<?xml version="1.0" encoding="ISO-8859-1"?><item>${body}</item>`);
    await expect(compareItem(latin('a'), latin('b'))).rejects.toThrow(UnsupportedEncoding);
  });
});

describe('document checks — run script worker replies and timeouts', () => {
  const sha = '5'.repeat(64);
  const pass = { status: 'pass' };
  const record = (checks: Record<string, unknown>): unknown => ({ sha256: sha, checks });

  it('accepts only a reply with the expected sha256 and a known outcome for every check', () => {
    expect(validateReply(record({ roundTrip: pass, acceptAll: pass, rejectAll: pass }), sha)).not.toBeNull();
    expect(validateReply(record({ roundTrip: pass, acceptAll: pass, rejectAll: pass }), '6'.repeat(64))).toBeNull();
    expect(validateReply({ sha256: sha }, sha)).toBeNull();
    expect(validateReply(record({ roundTrip: pass, acceptAll: pass }), sha)).toBeNull();
    expect(validateReply(record({ roundTrip: pass, acceptAll: pass, rejectAll: { status: 'weird' } }), sha)).toBeNull();
    expect(validateReply(null, sha)).toBeNull();
    expect(validateReply('x', sha)).toBeNull();
  });

  it('an IPC send failure is a harness failure', () => {
    expect(HARNESS_FAILURE_ERROR_NAMES).toContain('HarnessSendFailed');
    expect(isHarnessFailure({ status: 'error', errorName: 'HarnessSendFailed' })).toBe(true);
    expect(isHarnessFailure({ status: 'error', errorName: 'ChildProcessError' })).toBe(false);
  });

  it('a timed-out document is listed as incomplete, apart from harness failures', () => {
    const rec = (checks: DocumentCheckRecord['checks']): { record: DocumentCheckRecord } => ({ record: { sha256: sha, checks } });
    const timeout = rec({ roundTrip: { status: 'timeout' }, acceptAll: { status: 'timeout' }, rejectAll: { status: 'timeout' } });
    const ok = rec({ roundTrip: { status: 'pass' }, acceptAll: { status: 'pass' }, rejectAll: { status: 'pass' } });
    const harness = rec({ roundTrip: { status: 'error', errorName: 'HarnessReplyMismatch' }, acceptAll: { status: 'pass' }, rejectAll: { status: 'pass' } });
    const { incomplete, harnessFailures } = classifyRecords([timeout, ok, harness]);
    expect(incomplete).toEqual([timeout]);
    expect(harnessFailures).toEqual([harness]);
  });
});

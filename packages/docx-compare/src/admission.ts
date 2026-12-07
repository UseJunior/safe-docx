/**
 * Input admission (openspec change add-docx-compare-v1-contract, "Comparison
 * Admits Input Once Within Limits").
 *
 * Before either public entry point opens an input archive, each input is
 * checked once: its type, that it is not a CFB/OLE2 file (a legacy `.doc` or
 * an encrypted package), that it is a zip archive without duplicate entry
 * names, its entry count, each entry's and the total inflated size (counted
 * on the inflate stream, so a size header that lies is caught), the
 * compression ratio, that no XML part declares a DOCTYPE, that the required
 * parts exist, and that the main part
 * is `word/document.xml`. A failed check is a `ComparisonInputError` (or an
 * `UnsupportedContent` refusal for a relocated main part) before any
 * comparison work starts.
 */

import JSZip from 'jszip';
import { countOperation, parseXml } from '@usejunior/docx-core';
import type { ComparisonLimits } from './compare-types.js';
import { ComparisonError, ComparisonInputError, DocumentTooLargeError, comparisonOptionError } from './errors.js';

export type { ComparisonLimits };

const MIB = 1024 * 1024;

/**
 * Defaults far above the largest document in the pinned corpus (44 entries,
 * a 1 MB largest entry, 1.4 MB inflated, ratio 53, XML nesting 24), sized
 * for real contracts with embedded media. The depth default is about a third
 * of the depth where the engine's recursion first overflowed (between 1,600
 * and 2,000 nested content controls; 120 nested tables, depth 363, still
 * compare). Callers tighten them with the `limits` option.
 *
 * `maxParagraphs` is set from measured heap, not from the corpus: comparison
 * heap grows by about 0.32 MB per paragraph. Cuts of the GOV.UK MSC schedules
 * pair compared under `--max-old-space-size=2048`: 6,000 paragraphs finished
 * with 1,986 MB live and 8,000 ran out of heap; the whole pair (12,640
 * paragraphs) needs about 3.9 GB. 5,000 leaves headroom under a 2 GB heap,
 * Node's default on an 8 GB machine, and admits every other corpus pair
 * (the largest has 1,579 paragraphs). Callers raise it together with
 * `--max-old-space-size`; the README gives the heap each size needs.
 * @see https://github.com/UseJunior/safe-docx/issues/1725
 */
export const DEFAULT_COMPARISON_LIMITS: Readonly<ComparisonLimits> = Object.freeze({
  maxInputBytes: 256 * MIB,
  maxEntries: 10_000,
  maxEntryBytes: 256 * MIB,
  maxTotalBytes: 1024 * MIB,
  maxCompressionRatio: 500,
  maxXmlDepth: 256,
  maxParagraphs: 5_000,
});

/** Entries smaller than this are not ratio-checked: small XML compresses very well legitimately. */
const RATIO_CHECK_MIN_BYTES = MIB;

const WORDPROCESSINGML_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/**
 * The number of WordprocessingML paragraph start tags (`<w:p>`, `<w:p/>`, or
 * with attributes) in a part, under every prefix the part binds to the
 * WordprocessingML namespace, the default namespace included. A linear scan
 * of the string admission already holds, not a parse: the point is to size
 * the document before anything allocates a DOM for it. An element named
 * `p` in another namespace under a prefix rebound locally would be counted;
 * the count bounds memory, so an overcount by such markup only refuses
 * sooner.
 */
export function countWordprocessingParagraphs(xml: string): number {
  const prefixes = new Set<string>();
  for (const match of xml.matchAll(/\sxmlns(?::([A-Za-z_][\w.-]*))?\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) {
    if ((match[2] ?? match[3]) === WORDPROCESSINGML_NS) prefixes.add(match[1] ?? '');
  }
  let count = 0;
  for (const prefix of prefixes) {
    const tag = prefix === '' ? '<p' : `<${prefix}:p`;
    for (let at = xml.indexOf(tag); at !== -1; at = xml.indexOf(tag, at + tag.length)) {
      const next = xml.charCodeAt(at + tag.length);
      // `>`, `/`, or XML whitespace: not `<w:pPr`, `<w:proofErr`, ...
      if (next === 0x3e || next === 0x2f || next === 0x20 || next === 0x09 || next === 0x0a || next === 0x0d) count += 1;
    }
  }
  return count;
}

const CFB_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const EOCD_SIGNATURE = 0x06054b50;
const PACKAGE_RELATIONSHIPS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_DOCUMENT_TYPE = /\/officeDocument$/u;

export function resolveComparisonLimits(overrides: Partial<ComparisonLimits> | undefined): ComparisonLimits {
  const limits = { ...DEFAULT_COMPARISON_LIMITS, ...overrides };
  for (const [name, value] of Object.entries(limits)) {
    if (typeof value !== 'number' || !(value > 0)) {
      throw comparisonOptionError(`Unsupported limits.${name}: expected a positive number.`);
    }
  }
  return limits;
}

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((byte, index) => bytes[index] === byte);
}

/** Total entries the end-of-central-directory record declares, or undefined when it is absent or ZIP64. */
function declaredEntryCount(bytes: Uint8Array): number | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const earliest = Math.max(0, bytes.length - 22 - 0xffff);
  for (let offset = bytes.length - 22; offset >= earliest; offset -= 1) {
    if (view.getUint32(offset, true) !== EOCD_SIGNATURE) continue;
    const total = view.getUint16(offset + 10, true);
    return total === 0xffff ? undefined : total;
  }
  return undefined;
}

const CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50;
/**
 * True when an XML prolog declares a DOCTYPE: after an optional BOM, the XML
 * declaration, comments and processing instructions. A linear scan, not a
 * regular expression: a pattern with a lazy match inside a repeated group
 * backtracks exponentially on a crafted prolog (CodeQL js/redos), and this
 * runs on untrusted input.
 */
function prologDeclaresDoctype(xml: string): boolean {
  let at = xml.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (;;) {
    while (at < xml.length && /\s/u.test(xml[at]!)) at += 1;
    if (xml.startsWith('<?', at)) {
      const end = xml.indexOf('?>', at + 2);
      if (end === -1) return false;
      at = end + 2;
    } else if (xml.startsWith('<!--', at)) {
      const end = xml.indexOf('-->', at + 4);
      if (end === -1) return false;
      at = end + 3;
    } else {
      return xml.slice(at, at + 9).toUpperCase() === '<!DOCTYPE';
    }
  }
}

/**
 * Count the central-directory records by walking them from the offset the
 * end record gives, as JSZip does, instead of trusting the end record's
 * entry count: JSZip reads every record present, so an end record that
 * declares fewer entries would otherwise hide a duplicate name. Undefined
 * when the archive is ZIP64 or the walk leaves the buffer.
 */
function centralDirectoryRecordCount(bytes: Uint8Array): number | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const earliest = Math.max(0, bytes.length - 22 - 0xffff);
  for (let end = bytes.length - 22; end >= earliest; end -= 1) {
    if (view.getUint32(end, true) !== EOCD_SIGNATURE) continue;
    let offset = view.getUint32(end + 16, true);
    if (offset === 0xffffffff) return undefined;
    let count = 0;
    while (offset + 46 <= end && view.getUint32(offset, true) === CENTRAL_DIRECTORY_SIGNATURE) {
      count += 1;
      offset += 46 + view.getUint16(offset + 28, true) + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    }
    return count;
  }
  return undefined;
}

function inputError(side: string, code: string, message: string, detail: Record<string, unknown> = {}, cause?: unknown) {
  return new ComparisonInputError(code, `The ${side} document ${message}`, { detail: { side, ...detail }, cause });
}

/** Inflate one entry, counting bytes as they arrive and stopping at the limit. */
function inflatedSize(entry: JSZip.JSZipObject, limit: number): Promise<number> {
  return new Promise((resolve, reject) => {
    let size = 0;
    let over = false;
    // internalStream is JSZip's chunked reader: output arrives as it inflates.
    const stream = (entry as unknown as {
      internalStream(type: 'uint8array'): {
        on(event: 'data', listener: (chunk: Uint8Array) => void): unknown;
        on(event: 'error', listener: (error: unknown) => void): unknown;
        on(event: 'end', listener: () => void): unknown;
        pause(): unknown;
        resume(): unknown;
      };
    }).internalStream('uint8array');
    stream.on('data', (chunk) => {
      if (over) return;
      size += chunk.length;
      if (size > limit) {
        over = true;
        stream.pause();
        resolve(size);
      }
    });
    stream.on('error', (error) => { if (!over) reject(error); });
    stream.on('end', () => { if (!over) resolve(size); });
    stream.resume();
  });
}

/**
 * Check one input. Throws on the first failed check; when the input is
 * admitted, returns the paragraph count of its main document part (checked
 * against `maxParagraphs` by admitComparisonInputs, once both are counted).
 */
export async function admitComparisonInput(
  input: unknown,
  side: 'original' | 'revised',
  limits: ComparisonLimits,
): Promise<number> {
  if (!(input instanceof Uint8Array)) {
    throw new ComparisonInputError('INPUT_TYPE_INVALID',
      `The ${side} document must be a Uint8Array or Buffer, got ${input === null ? 'null' : typeof input}.`,
      { detail: { side } });
  }
  countOperation('admission.input');
  if (input.length > limits.maxInputBytes) {
    throw inputError(side, 'INPUT_TOO_LARGE', `is ${input.length} bytes, over the ${limits.maxInputBytes}-byte limit.`,
      { bytes: input.length, limit: limits.maxInputBytes });
  }
  if (startsWith(input, CFB_SIGNATURE)) {
    throw new ComparisonInputError('INPUT_IS_CFB',
      `The ${side} document is a CFB/OLE2 file, not a .docx package.`,
      { hint: 'Save a legacy .doc as .docx, or remove the password from an encrypted package, then compare again.', detail: { side } });
  }
  if (!startsWith(input, [0x50, 0x4b, 0x03, 0x04]) && !startsWith(input, [0x50, 0x4b, 0x05, 0x06])) {
    throw inputError(side, 'INPUT_NOT_ZIP', 'is not a zip archive, so it is not a .docx package.');
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(input);
  } catch (error) {
    throw inputError(side, 'INPUT_ZIP_CORRUPT', 'is a damaged zip archive.', {}, error);
  }
  const entries = Object.values(zip.files).filter((entry) => !entry.dir);
  const declared = declaredEntryCount(input);
  const unique = Object.keys(zip.files).length;
  if (declared !== undefined && declared > limits.maxEntries) {
    throw inputError(side, 'INPUT_TOO_MANY_ENTRIES', `has ${declared} entries, over the ${limits.maxEntries}-entry limit.`,
      { entries: declared, limit: limits.maxEntries });
  }
  if (entries.length > limits.maxEntries) {
    throw inputError(side, 'INPUT_TOO_MANY_ENTRIES', `has ${entries.length} entries, over the ${limits.maxEntries}-entry limit.`,
      { entries: entries.length, limit: limits.maxEntries });
  }
  const records = Math.max(declared ?? 0, centralDirectoryRecordCount(input) ?? 0);
  if (records > unique) {
    // JSZip keeps the last of two entries with one name; which one a reader
    // would use is not defined, so the package is refused.
    throw inputError(side, 'INPUT_DUPLICATE_ENTRY', 'holds two or more zip entries with the same name.',
      { declaredEntries: records, uniqueNames: unique });
  }

  let total = 0;
  for (const entry of entries) {
    const header = (entry as unknown as { _data?: { uncompressedSize?: number; compressedSize?: number } })._data;
    const declaredSize = header?.uncompressedSize;
    if (typeof declaredSize === 'number' && declaredSize > limits.maxEntryBytes) {
      throw inputError(side, 'INPUT_ENTRY_TOO_LARGE', `has an entry ${entry.name} of ${declaredSize} bytes, over the ${limits.maxEntryBytes}-byte limit.`,
        { entry: entry.name, bytes: declaredSize, limit: limits.maxEntryBytes });
    }
    let size: number;
    try {
      size = await inflatedSize(entry, Math.min(limits.maxEntryBytes, limits.maxTotalBytes - total));
    } catch (error) {
      throw inputError(side, 'INPUT_ZIP_CORRUPT', `has an entry ${entry.name} that does not inflate.`, { entry: entry.name }, error);
    }
    if (size > limits.maxEntryBytes) {
      throw inputError(side, 'INPUT_ENTRY_TOO_LARGE', `has an entry ${entry.name} that inflates past the ${limits.maxEntryBytes}-byte limit.`,
        { entry: entry.name, limit: limits.maxEntryBytes });
    }
    total += size;
    if (total > limits.maxTotalBytes) {
      throw inputError(side, 'INPUT_TOTAL_TOO_LARGE', `inflates past the ${limits.maxTotalBytes}-byte total limit.`,
        { limit: limits.maxTotalBytes });
    }
    const compressed = header?.compressedSize;
    if (size > RATIO_CHECK_MIN_BYTES && typeof compressed === 'number' && compressed > 0 &&
        size / compressed > limits.maxCompressionRatio) {
      throw inputError(side, 'INPUT_COMPRESSION_RATIO_EXCEEDED',
        `has an entry ${entry.name} compressed ${Math.round(size / compressed)}:1, over the ${limits.maxCompressionRatio}:1 limit.`,
        { entry: entry.name, ratio: size / compressed, limit: limits.maxCompressionRatio });
    }
  }

  // A DOCTYPE is refused in every XML part, not only in parts a comparison
  // happens to parse: [Content_Types].xml and parts copied through from the
  // revised package are never parsed with the hardened parser, and a
  // best-effort reader must not be the only line of defence.
  let paragraphs = 0;
  for (const entry of entries) {
    if (!/\.(?:xml|rels)$/iu.test(entry.name)) continue;
    const xml = await entry.async('string');
    if (entry.name === 'word/document.xml') paragraphs = countWordprocessingParagraphs(xml);
    if (prologDeclaresDoctype(xml)) {
      throw new ComparisonInputError('XML_DOCTYPE_REFUSED',
        `The ${side} document's ${entry.name} part declares a DOCTYPE, which is refused.`,
        { detail: { side, part: entry.name } });
    }
  }

  for (const required of ['[Content_Types].xml', 'word/document.xml']) {
    if (!zip.file(required)) {
      throw inputError(side, 'INPUT_MISSING_PART', `has no ${required} part.`, { part: required });
    }
  }
  const relationships = await zip.file('_rels/.rels')?.async('string');
  if (relationships !== undefined) {
    // Parsed, not pattern-matched: single-quoted attributes, spaces around
    // `=`, a `>` inside a value and character references are all legal XML
    // a regular expression misreads (a decoy word/document.xml would then be
    // compared while Word opens the real main part). Parse failures surface
    // as XML_PART_UNPARSEABLE / XML_DOCTYPE_REFUSED through the boundary.
    const document = parseXml(relationships);
    for (const relationship of Array.from(document.getElementsByTagNameNS(PACKAGE_RELATIONSHIPS_NS, 'Relationship'))) {
      const type = relationship.getAttribute('Type') ?? '';
      if (!OFFICE_DOCUMENT_TYPE.test(type)) continue;
      const target = (relationship.getAttribute('Target') ?? '').replace(/^\//u, '');
      if (target !== 'word/document.xml') {
        throw new ComparisonError(
          `The ${side} document's main part is ${target}; only word/document.xml is supported.`,
          { code: 'MAIN_PART_RELOCATED', family: 'UnsupportedContent', detail: { side, target } },
        );
      }
    }
  }
  return paragraphs;
}

/**
 * Admit both inputs, original first, then refuse the pair as
 * `DOCUMENT_TOO_LARGE` when either main document part holds more than
 * `maxParagraphs` paragraphs. The size check runs after both inputs pass
 * the archive checks, so the error carries both counts.
 */
export async function admitComparisonInputs(
  original: unknown,
  revised: unknown,
  overrides: Partial<ComparisonLimits> | undefined,
): Promise<void> {
  const limits = resolveComparisonLimits(overrides);
  const paragraphs = {
    original: await admitComparisonInput(original, 'original', limits),
    revised: await admitComparisonInput(revised, 'revised', limits),
  };
  if (Math.max(paragraphs.original, paragraphs.revised) > limits.maxParagraphs) {
    throw new DocumentTooLargeError(paragraphs, limits.maxParagraphs);
  }
}

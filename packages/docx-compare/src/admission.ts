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
import { assertSafeZipEntryNames, countOperation, parseXml } from '@usejunior/docx-core';
import type { ComparisonLimits } from './compare-types.js';
import {
  ComparisonError,
  ComparisonInputError,
  DocumentTooLargeError,
  comparisonOptionError,
  type ComparisonParagraphCounts,
} from './errors.js';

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
 * `maxParagraphs` is set from measured heap, not from the corpus, and is a
 * heuristic calibrated on long contracts: on them comparison heap grew by
 * about 0.3 MB per paragraph. Cuts of the GOV.UK MSC schedules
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

const PREDEFINED_ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** An attribute value as an XML parser reports it: literal whitespace normalized, references expanded. */
function attributeValue(raw: string): string {
  return raw.replace(/[\t\n\r\u0085\u2028\u2029]/gu, ' ').replace(/&(#x[0-9A-Fa-f]+|#[0-9]+|[A-Za-z]+);/gu, (reference, body: string) => {
    if (body.startsWith('#')) {
      const code = body[1] === 'x' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : reference;
    }
    return PREDEFINED_ENTITIES[body] ?? reference;
  });
}

/**
 * A character that ends a name inside a tag, as the comparison's parser
 * (xmldom 0.9) reads it: XML whitespace, but also every other control
 * character up to U+0020 and U+0080, which its tag scanner treats as space,
 * and U+0085, U+2028 and U+2029, which it normalizes to a line feed first.
 * Matching it, not the XML grammar, keeps a parser-recovered `w:p` counted.
 */
function isTagSeparator(code: number): boolean {
  return code <= 0x20 || code === 0x80 || code === 0x85 || code === 0x2028 || code === 0x2029;
}

/**
 * Start tags whose local name is `p`, under any prefix or none, wherever they
 * are: no namespace, comment or quoting is honoured. Every element a lenient
 * parser could recover as `w:p` has such a start tag, so this never counts
 * fewer WordprocessingML paragraphs than the parser sees.
 */
function countLocalNameParagraphTags(xml: string): number {
  let count = 0;
  for (let open = xml.indexOf('<'); open !== -1; open = xml.indexOf('<', open + 1)) {
    let end = open + 1;
    while (end < xml.length) {
      const code = xml.charCodeAt(end);
      if (isTagSeparator(code) || code === 0x2f || code === 0x3e || code === 0x3c) break;
      end += 1;
    }
    const name = xml.slice(open + 1, end);
    if (name === 'p' || name.endsWith(':p')) count += 1;
  }
  return count;
}

/**
 * The number of WordprocessingML paragraph elements (`w:p`, under whatever
 * prefix, or the default namespace, binds the WordprocessingML namespace at
 * that element) in a part.
 *
 * One pass over the string admission already holds, without building a DOM:
 * the point is to size a document before anything allocates one for it.
 * Comments, CDATA sections and processing instructions are skipped, so
 * tag-shaped text inside them is not counted; an attribute value is read to
 * its closing quote, so a `>` or tag-shaped text inside it is inert. Names
 * are read up to their delimiters, so any XML name (a non-ASCII prefix
 * included) resolves, and `xmlns` values are compared after reference
 * expansion, as the parser compares them. Namespace declarations are scoped
 * to their element: each prefix has a stack of bindings and each open
 * element records which it pushed, so a lookup is constant time and the scan
 * is linear in the part whatever the number of prefixes. Both branches of an
 * `mc:AlternateContent` are counted, which errs toward refusing sooner.
 *
 * The comparison's parser recovers some malformed markup (an unquoted
 * attribute value, say) instead of refusing it, and how it reads such markup
 * is not something to mirror. So when the part is not well formed in any way
 * this scan can see (an attribute without `=` or a quoted value, an
 * unterminated tag, comment, CDATA section or processing instruction, an end
 * tag that does not close the open element, an element left open), the
 * count falls back to {@link countLocalNameParagraphTags}, which can only
 * count more: malformed input is refused sooner, never admitted larger.
 */
export function countWordprocessingParagraphs(xml: string): number {
  const bindings = new Map<string, string[]>();
  const frames: Array<{ name: string; prefixes: string[] }> = [];
  const resolve = (prefix: string): string | undefined => {
    const stack = bindings.get(prefix);
    return stack ? stack[stack.length - 1] : undefined;
  };
  const unwind = (prefixes: readonly string[]) => {
    for (const prefix of prefixes) {
      const stack = bindings.get(prefix)!;
      stack.pop();
      if (stack.length === 0) bindings.delete(prefix);
    }
  };
  let malformed = false;
  let count = 0;
  let at = 0;
  const skipTo = (terminator: string, from: number): number => {
    const end = xml.indexOf(terminator, from);
    if (end === -1) {
      malformed = true;
      return xml.length;
    }
    return end + terminator.length;
  };
  while (!malformed) {
    const open = xml.indexOf('<', at);
    if (open === -1) break;
    if (xml.startsWith('<!--', open)) { at = skipTo('-->', open + 4); continue; }
    if (xml.startsWith('<![CDATA[', open)) { at = skipTo(']]>', open + 9); continue; }
    if (xml.startsWith('<?', open)) { at = skipTo('?>', open + 2); continue; }
    // A DOCTYPE is refused before counting; any other `<!` is not markup a part can hold.
    if (xml.startsWith('<!', open)) { at = skipTo('>', open + 2); continue; }
    if (xml.charCodeAt(open + 1) === 0x2f) {
      let index = open + 2;
      while (index < xml.length && !isTagSeparator(xml.charCodeAt(index)) && xml.charCodeAt(index) !== 0x3e) index += 1;
      const name = xml.slice(open + 2, index);
      while (index < xml.length && isTagSeparator(xml.charCodeAt(index))) index += 1;
      const frame = frames.pop();
      if (xml.charCodeAt(index) !== 0x3e || !frame || name !== frame.name) {
        malformed = true;
        break;
      }
      unwind(frame.prefixes);
      at = index + 1;
      continue;
    }
    // Start tag: the name runs to a separator, `/`, `>` or `<`.
    let index = open + 1;
    while (index < xml.length) {
      const code = xml.charCodeAt(index);
      if (isTagSeparator(code) || code === 0x2f || code === 0x3e || code === 0x3c) break;
      index += 1;
    }
    const name = xml.slice(open + 1, index);
    const declared: Array<[string, string]> = [];
    let selfClosing = false;
    let closed = false;
    while (index < xml.length && !malformed) {
      const code = xml.charCodeAt(index);
      if (isTagSeparator(code)) { index += 1; continue; }
      if (code === 0x3e) { index += 1; closed = true; break; }
      if (code === 0x2f && xml.charCodeAt(index + 1) === 0x3e) { index += 2; closed = selfClosing = true; break; }
      const attributeStart = index;
      while (index < xml.length) {
        const c = xml.charCodeAt(index);
        if (isTagSeparator(c) || c === 0x3d || c === 0x2f || c === 0x3e || c === 0x3c) break;
        index += 1;
      }
      const attribute = xml.slice(attributeStart, index);
      while (index < xml.length && isTagSeparator(xml.charCodeAt(index))) index += 1;
      if (attribute === '' || xml.charCodeAt(index) !== 0x3d) { malformed = true; break; }
      index += 1;
      while (index < xml.length && isTagSeparator(xml.charCodeAt(index))) index += 1;
      const quote = xml[index];
      if (quote !== '"' && quote !== "'") { malformed = true; break; }
      const valueEnd = xml.indexOf(quote, index + 1);
      if (valueEnd === -1) { malformed = true; break; }
      if (attribute === 'xmlns') declared.push(['', xml.slice(index + 1, valueEnd)]);
      else if (attribute.startsWith('xmlns:')) declared.push([attribute.slice(6), xml.slice(index + 1, valueEnd)]);
      index = valueEnd + 1;
    }
    if (name === '' || !closed) malformed = true;
    if (malformed) break;
    at = index;
    const prefixes: string[] = [];
    for (const [prefix, raw] of declared) {
      let stack = bindings.get(prefix);
      if (!stack) bindings.set(prefix, stack = []);
      stack.push(attributeValue(raw));
      prefixes.push(prefix);
    }
    const colon = name.indexOf(':');
    const prefix = colon === -1 ? '' : name.slice(0, colon);
    const local = colon === -1 ? name : name.slice(colon + 1);
    if (local === 'p' && resolve(prefix) === WORDPROCESSINGML_NS) count += 1;
    if (selfClosing) unwind(prefixes);
    else frames.push({ name, prefixes });
  }
  if (frames.length > 0) malformed = true;
  return malformed ? Math.max(count, countLocalNameParagraphTags(xml)) : count;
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
  // Names as the archive stores them, before any entry is inflated or read:
  // JSZip drops `..` segments, so `../word/document.xml` loads as the main
  // part. DocxArchive.load refuses the same names later; refusing here keeps
  // admission from reading such parts and reports an input error.
  try {
    assertSafeZipEntryNames(input, Object.keys(zip.files));
  } catch (error) {
    // Matched on the fixed prefix: the entry name quoted after it is the
    // archive's own text and may contain either phrase.
    const reason = error instanceof Error ? error.message : String(error);
    if (reason.startsWith('Invalid DOCX: duplicate entry path ')) {
      throw inputError(side, 'INPUT_DUPLICATE_ENTRY', 'holds two or more zip entries that load under the same name.', {}, error);
    }
    if (reason.startsWith('Invalid DOCX: unsafe entry path ')) {
      throw inputError(side, 'INPUT_UNSAFE_ENTRY_NAME',
        `holds a zip entry whose name is not a relative package path (${reason.replace('Invalid DOCX: ', '')}).`, {}, error);
    }
    throw inputError(side, 'INPUT_ZIP_CORRUPT', 'is a damaged zip archive.', {}, error);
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
    if (prologDeclaresDoctype(xml)) {
      throw new ComparisonInputError('XML_DOCTYPE_REFUSED',
        `The ${side} document's ${entry.name} part declares a DOCTYPE, which is refused.`,
        { detail: { side, part: entry.name } });
    }
    // Counted only once the part is known to declare no DOCTYPE.
    if (entry.name === 'word/document.xml') paragraphs = countWordprocessingParagraphs(xml);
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

/** What admission learned about a pair: each main part's paragraph count and the limit that applies. */
export interface AdmittedComparisonInputs {
  paragraphs: ComparisonParagraphCounts;
  maxParagraphs: number;
}

/**
 * Admit both inputs, original first, and count each main document part's
 * paragraphs. The size limit is applied by {@link enforceParagraphLimit}
 * once the comparison knows how many paragraphs it will actually compare:
 * unchanged runs set aside before comparing do not count (#1740).
 */
export async function admitComparisonInputs(
  original: unknown,
  revised: unknown,
  overrides: Partial<ComparisonLimits> | undefined,
): Promise<AdmittedComparisonInputs> {
  const limits = resolveComparisonLimits(overrides);
  const paragraphs = {
    original: await admitComparisonInput(original, 'original', limits),
    revised: await admitComparisonInput(revised, 'revised', limits),
  };
  return { paragraphs, maxParagraphs: limits.maxParagraphs };
}

/**
 * Refuse the pair as `DOCUMENT_TOO_LARGE` when either side would compare
 * more than the limit: `compared` when unchanged runs were set aside,
 * otherwise each document's own count. Runs before any comparison work.
 */
export function enforceParagraphLimit(
  admitted: AdmittedComparisonInputs,
  compared?: ComparisonParagraphCounts,
): void {
  const counts = compared ?? admitted.paragraphs;
  if (Math.max(counts.original, counts.revised) > admitted.maxParagraphs) {
    throw new DocumentTooLargeError(counts, admitted.maxParagraphs, admitted.paragraphs);
  }
}

/**
 * Entry names as a ZIP stores them, read before any extractor normalises
 * them.
 *
 * JSZip rewrites names while loading: it drops `..` segments, keeps no
 * original spelling for directory records, and lets a later entry with the
 * same name replace an earlier one. So its file map cannot show what the
 * archive stored. This reader locates the same records JSZip reads, the same
 * way (JSZip 3.10 `zipEntries.js` and `zipEntry.js`), and returns every
 * spelling of each name an extractor might use, plus the one JSZip uses.
 */

/** One entry's names. */
export interface ZipEntryNames {
  /** The name in the central directory record. */
  central: string;
  /** The name in the local file header. */
  local: string;
  /** The Info-ZIP Unicode Path extra field (0x7075) name, when present. */
  unicodePath?: string;
  /**
   * The key JSZip files the entry under, before it normalises the path: the
   * name it decodes, with a trailing `/` forced onto a directory record.
   */
  effective: string;
}

/**
 * Whether `name` is safe to use as an archive entry name: relative, `/`
 * separated, and unable to resolve outside the folder it is extracted into.
 * Refuses an empty name, a leading `/`, a drive letter, a backslash, a NUL,
 * and any `.`, `..` or empty segment. Open Packaging Conventions part names
 * allow none of these, so a well-formed package never trips it. A
 * directory entry's single trailing `/` is allowed.
 */
export function isSafeArchiveEntryName(name: string): boolean {
  const path = name.endsWith('/') ? name.slice(0, -1) : name;
  if (path === '' || path.startsWith('/') || path.includes('\\') || path.includes('\0')) return false;
  if (/^[A-Za-z]:/u.test(path)) return false;
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/**
 * Throw unless every entry of the ZIP in `bytes` has safe, unique names.
 * Zip Slip: an entry name that could resolve outside an extraction folder is
 * refused, not rewritten. JSZip quietly drops `..` segments
 * (`../word/document.xml` loads as `word/document.xml`, shadowing the real
 * part), keeps absolute and backslash names as they are, and lets a later
 * entry replace an earlier one of the same name. So every spelling the archive
 * stores for each entry (central directory, local header, Unicode Path field)
 * is checked before normalisation, the key JSZip files it under must be
 * unique, and `loadedNames` (the keys JSZip kept) are checked again.
 *
 * Call it after JSZip has loaded `bytes`, so a malformed archive still fails
 * with JSZip's own error. `format` names the package in the error message
 * (`Invalid ODF: …` for an OpenDocument package).
 */
export function assertSafeZipEntryNames(bytes: Uint8Array, loadedNames: Iterable<string>, format = 'DOCX'): void {
  const recorded = readZipEntryNames(bytes);
  if (!recorded) throw new Error(`Invalid ${format}: unreadable ZIP entry records`);
  const seen = new Set<string>();
  for (const { central, local, unicodePath, effective } of recorded) {
    for (const name of [central, local, unicodePath]) {
      if (name !== undefined && !isSafeArchiveEntryName(name)) {
        throw new Error(`Invalid ${format}: unsafe entry path ${JSON.stringify(name)}`);
      }
    }
    if (seen.has(effective)) throw new Error(`Invalid ${format}: duplicate entry path ${JSON.stringify(effective)}`);
    seen.add(effective);
  }
  for (const name of loadedNames) {
    if (!isSafeArchiveEntryName(name)) throw new Error(`Invalid ${format}: unsafe entry path ${JSON.stringify(name)}`);
  }
}

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const ZIP64_END_LOCATOR = 0x07064b50;
const ZIP64_END_RECORD = 0x06064b50;
const CENTRAL_FILE_HEADER = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;
const ZIP64_FIELD = 0x0001;
const UNICODE_PATH_FIELD = 0x7075;
const UTF8_NAME_FLAG = 0x0800;
const MAX_16 = 0xffff;
const MAX_32 = 0xffffffff;
const MADE_BY_UNIX = 3;
const DOS_DIRECTORY = 0x0010;
const UNIX_DIRECTORY = 0x4000;

/**
 * Every entry's names, in central directory order, or undefined when the
 * records cannot be read. Call it only on bytes JSZip has already loaded:
 * where JSZip throws on a malformed archive, this returns undefined.
 */
export function readZipEntryNames(bytes: Uint8Array): ZipEntryNames[] | undefined {
  try {
    return readNames(bytes);
  } catch {
    // A read past the end of the data.
    return undefined;
  }
}

function readNames(bytes: Uint8Array): ZipEntryNames[] | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const u64 = (at: number) => u32(at) + u32(at + 4) * 2 ** 32;
  // JSZip keeps a leading U+FEFF in a name, so the decoder must too.
  const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });
  const lastIndexOf = (signature: number) => {
    for (let at = bytes.length - 4; at >= 0; at--) if (u32(at) === signature) return at;
    return -1;
  };

  const end = lastIndexOf(END_OF_CENTRAL_DIRECTORY);
  if (end < 0) return undefined;
  let records = u16(end + 10);
  let size = u32(end + 12);
  let offset = u32(end + 16);
  let expectedEnd = offset + size;
  const zip64 = u16(end + 4) === MAX_16 || u16(end + 6) === MAX_16 || u16(end + 8) === MAX_16
    || records === MAX_16 || size === MAX_32 || offset === MAX_32;
  if (zip64) {
    const locator = lastIndexOf(ZIP64_END_LOCATOR);
    if (locator < 0) return undefined;
    let record = u64(locator + 8);
    if (record + 4 > bytes.length || u32(record) !== ZIP64_END_RECORD) record = lastIndexOf(ZIP64_END_RECORD);
    if (record < 0) return undefined;
    records = u64(record + 32);
    size = u64(record + 40);
    offset = u64(record + 48);
    expectedEnd = offset + size + 20 + 12 + u64(record + 4);
  }
  // Bytes prepended to the archive shift every stored offset; JSZip measures
  // the shift from where the end record actually is and reads from there.
  const zero = end - expectedEnd;
  if (zero < 0) return undefined;

  const names: ZipEntryNames[] = [];
  let at = zero + offset;
  while (at + 46 <= bytes.length && u32(at) === CENTRAL_FILE_HEADER) {
    const madeBy = u16(at + 4) >> 8;
    const flags = u16(at + 8);
    const compressedSize = u32(at + 20);
    const uncompressedSize = u32(at + 24);
    const nameLength = u16(at + 28);
    const extraLength = u16(at + 30);
    const commentLength = u16(at + 32);
    const externalAttributes = u32(at + 38);
    let localOffset = u32(at + 42);
    const nameStart = at + 46;
    const extraStart = nameStart + nameLength;
    const extraEnd = extraStart + extraLength;

    // As JSZip reads them: a later field with the same id replaces an earlier one.
    const fields = new Map<number, Uint8Array>();
    for (let field = extraStart; field + 4 < extraEnd;) {
      const length = u16(field + 2);
      fields.set(u16(field), bytes.subarray(field + 4, field + 4 + length));
      field += 4 + length;
    }
    const zip64Field = fields.get(ZIP64_FIELD);
    if (zip64Field && localOffset === MAX_32) {
      const fieldView = new DataView(zip64Field.buffer, zip64Field.byteOffset, zip64Field.byteLength);
      const skip = (uncompressedSize === MAX_32 ? 8 : 0) + (compressedSize === MAX_32 ? 8 : 0);
      localOffset = fieldView.getUint32(skip, true) + fieldView.getUint32(skip + 4, true) * 2 ** 32;
    }

    // JSZip extracts under the local header's name, not the central one.
    const local = zero + localOffset;
    if (u32(local) !== LOCAL_FILE_HEADER) return undefined;
    const localName = bytes.subarray(local + 30, local + 30 + u16(local + 26));

    const entry: ZipEntryNames = {
      central: utf8.decode(bytes.subarray(nameStart, extraStart)),
      local: utf8.decode(localName),
      effective: utf8.decode(localName),
    };
    const unicodePath = fields.get(UNICODE_PATH_FIELD);
    if (unicodePath && unicodePath.length >= 5) {
      entry.unicodePath = utf8.decode(unicodePath.subarray(5));
      // JSZip takes it only without the UTF-8 flag, at version 1, and while
      // its CRC still matches the local name.
      const crc = (unicodePath[1]! | (unicodePath[2]! << 8) | (unicodePath[3]! << 16) | (unicodePath[4]! << 24)) >>> 0;
      if ((flags & UTF8_NAME_FLAG) === 0 && unicodePath[0] === 1 && crc === crc32(localName)) {
        entry.effective = entry.unicodePath;
      }
    }
    // JSZip's directory test (zipEntry.processAttributes, object.fileAdd):
    // the DOS directory bit, a Unix S_IFDIR mode, or a trailing `/`; a
    // directory's key always ends in `/`, so `word/a` and `word/a/` collide.
    const directory = (externalAttributes & DOS_DIRECTORY) !== 0
      || (madeBy === MADE_BY_UNIX && ((externalAttributes >>> 16) & UNIX_DIRECTORY) !== 0)
      || entry.effective.endsWith('/');
    if (directory && !entry.effective.endsWith('/')) entry.effective += '/';
    names.push(entry);
    at = extraEnd + commentLength;
  }
  // JSZip refuses a directory that promised records and held none.
  if (names.length === 0 && records !== 0) return undefined;
  return names;
}

let crcTable: Uint32Array | undefined;

function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let bit = 0; bit < 8; bit++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

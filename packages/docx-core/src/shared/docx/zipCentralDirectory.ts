/**
 * Entry names as a ZIP's central directory records them, read before any
 * extractor normalises them.
 *
 * JSZip rewrites names while loading (it drops `..` segments, keeps a
 * directory's original spelling nowhere, and lets a later entry with the same
 * name replace an earlier one), so its file map cannot show what the archive
 * actually stored. Other extractors read the stored name or the Info-ZIP
 * Unicode Path extra field, so both are returned.
 */

/** One central directory record's names. */
export interface ZipEntryNames {
  /** The name bytes stored in the record, decoded as UTF-8. */
  stored: string;
  /** The Info-ZIP Unicode Path extra field (0x7075) name, when present. */
  unicodePath?: string;
}

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const ZIP64_END_LOCATOR = 0x07064b50;
const ZIP64_END_RECORD = 0x06064b50;
const CENTRAL_FILE_HEADER = 0x02014b50;
const UNICODE_PATH_FIELD = 0x7075;

/**
 * Every central directory record's names, in archive order, or undefined when
 * the central directory cannot be located or a record is malformed.
 */
export function readZipCentralDirectoryNames(bytes: Uint8Array): ZipEntryNames[] | undefined {
  try {
    return readNames(bytes);
  } catch {
    // A DataView read past the end: the directory is truncated.
    return undefined;
  }
}

function readNames(bytes: Uint8Array): ZipEntryNames[] | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const u64 = (at: number) => u32(at) + u32(at + 4) * 2 ** 32;
  const utf8 = new TextDecoder('utf-8');

  // The end record sits in the last 22 bytes plus a comment of at most 64 KiB.
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--) {
    if (u32(at) === END_OF_CENTRAL_DIRECTORY) {
      end = at;
      break;
    }
  }
  if (end < 0) return undefined;

  let count = u16(end + 10);
  let size = u32(end + 12);
  // The directory ends where the record that describes it starts. Measuring
  // back from there, not from the stored offset, tolerates bytes prepended to
  // the archive, as JSZip does.
  let directoryEnd = end;
  if (count === 0xffff || size === 0xffffffff) {
    const locator = end - 20;
    if (locator < 0 || u32(locator) !== ZIP64_END_LOCATOR) return undefined;
    // Usually directly before the locator; with an extensible data sector, at
    // the offset the locator stores.
    let record = locator - 56;
    if (record < 0 || u32(record) !== ZIP64_END_RECORD) record = u64(locator + 8);
    if (record < 0 || record + 56 > bytes.length || u32(record) !== ZIP64_END_RECORD) return undefined;
    count = u64(record + 32);
    size = u64(record + 40);
    directoryEnd = record;
  }

  const names: ZipEntryNames[] = [];
  let at = directoryEnd - size;
  if (at < 0) return undefined;
  for (let index = 0; index < count; index++) {
    if (u32(at) !== CENTRAL_FILE_HEADER) return undefined;
    const nameLength = u16(at + 28);
    const extraLength = u16(at + 30);
    const commentLength = u16(at + 32);
    const nameStart = at + 46;
    const extraStart = nameStart + nameLength;
    if (extraStart + extraLength > bytes.length) return undefined;
    const entry: ZipEntryNames = { stored: utf8.decode(bytes.subarray(nameStart, extraStart)) };
    for (let field = extraStart; field + 4 <= extraStart + extraLength;) {
      const id = u16(field);
      const length = u16(field + 2);
      // Version (1 byte) and the stored name's CRC-32 (4 bytes) precede the name.
      if (id === UNICODE_PATH_FIELD && length >= 5) {
        entry.unicodePath = utf8.decode(bytes.subarray(field + 9, field + 4 + length));
      }
      field += 4 + length;
    }
    names.push(entry);
    at = extraStart + extraLength + commentLength;
  }
  return names;
}

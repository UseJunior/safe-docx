import JSZip from 'jszip';
import { isXmlPartPath, stripXmlLeadingNoise } from './xml.js';
import { assertSafeZipEntryNames } from '../shared/docx/zipEntryNames.js';

export type ZipCompression = 'STORE' | 'DEFLATE';

/**
 * Fixed ZIP entry date for archives whose bytes must depend only on their
 * content. JSZip stamps each entry it writes with the current time, and the
 * DOS timestamp has 2-second resolution, so two otherwise-identical archives
 * produced on different ticks differ byte-for-byte (issue #1110). Any date on
 * or after 1980-01-01 works; 2006-01-01T00:00:00Z is the OOXML vintage.
 */
export const ZIP_EPOCH = new Date(Date.UTC(2006, 0, 1));

export type ZipEntryInfo = {
  name: string;
  isDirectory: boolean;
  compressedSize: number;
  uncompressedSize: number;
};

type ZipEntryStats = {
  compressedSize?: unknown;
  uncompressedSize?: unknown;
};

function safeNonNegativeInt(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.floor(parsed);
}

/**
 * XML parts may legally begin with a BOM (and some producers emit whitespace
 * before `<?xml`); strip it at read time so every consumer sees markup first.
 * Re-emitted parts are written without it (#1024).
 */
function normalizePartText(path: string, text: string): string {
  return isXmlPartPath(path) ? stripXmlLeadingNoise(text) : text;
}

export class DocxZip {
  private zip: JSZip;
  /** Current text of the parts that `keepText` named; null for a part that does not exist. */
  private kept = new Map<string, string | null>();

  private constructor(zip: JSZip) {
    this.zip = zip;
  }

  static async load(buffer: Uint8Array): Promise<DocxZip> {
    const zip = await JSZip.loadAsync(buffer);
    // The same Zip Slip refusal as DocxArchive.load: every document the
    // primitives and the MCP tools open comes through here.
    assertSafeZipEntryNames(buffer, Object.keys(zip.files));
    return new DocxZip(zip);
  }

  /** Isolate the entry table and metadata; compressed payloads are immutable. */
  fork(): DocxZip {
    const zip = new JSZip();
    for (const file of Object.values(this.zip.files)) {
      zip.files[file.name] = Object.assign(Object.create(Object.getPrototypeOf(file)), file, {
        date: new Date(file.date.getTime()),
        options: { ...file.options },
      });
    }
    (zip as JSZip & { comment?: string | null }).comment =
      (this.zip as JSZip & { comment?: string | null }).comment;
    const fork = new DocxZip(zip);
    fork.kept = new Map(this.kept);
    return fork;
  }

  async readText(path: string): Promise<string> {
    const file = this.zip.file(path);
    if (!file) throw new Error(`Missing file in .docx: ${path}`);
    return normalizePartText(path, await file.async('text'));
  }

  async readTextOrNull(path: string): Promise<string | null> {
    const file = this.zip.file(path);
    if (!file) return null;
    return normalizePartText(path, await file.async('text'));
  }

  /** Read portable bytes without decoding a binary package part. */
  async readBytes(path: string): Promise<Uint8Array | null> {
    const file = this.zip.file(path);
    return file ? file.async('uint8array') : null;
  }

  /** Read a part and keep its text current, so that `keptText` needs no wait. */
  async keepText(path: string): Promise<string | null> {
    const file = this.zip.file(path);
    const text = await this.readTextOrNull(path);
    // A write during the read is newer than what was read.
    if (this.zip.file(path) === file) this.kept.set(path, text);
    return text;
  }

  /** The current text of a part that `keepText` named, or null. */
  keptText(path: string): string | null {
    return this.kept.get(path) ?? null;
  }

  writeText(path: string, text: string): void {
    if (this.kept.has(path)) this.kept.set(path, normalizePartText(path, text));
    // createFolders defaults to true and would add a directory entry (e.g.
    // `word/`) absent from the Word-authored input archive.
    this.zip.file(path, text, { createFolders: false });
  }

  hasFile(path: string): boolean {
    return this.zip.file(path) !== null;
  }

  listFiles(): string[] {
    const files: string[] = [];
    this.zip.forEach((relativePath) => {
      files.push(relativePath);
    });
    return files;
  }

  /**
   * Serialize the archive. With `fileDate`, every entry is written with that
   * date instead of the time it was (re)written, so the output depends only on
   * the entries' content. Entry metadata and the file map are snapshotted
   * synchronously so concurrent exports never change the live archive.
   * `textOverrides` replaces or adds parts only in that call's output.
   */
  async toBuffer(opts?: { fileDate?: Date; textOverrides?: Readonly<Record<string, string>> }): Promise<Buffer> {
    const snapshot = new JSZip();
    const comment = (this.zip as JSZip & { comment?: string | null }).comment;
    // OPC packages never need directory entries (Word does not emit them);
    // drop any that came in via the source archive or earlier writes so the
    // output contract is simply "zero directory entries". NOT zip.remove():
    // that deletes a folder's contents recursively.
    for (const file of Object.values(this.zip.files)) {
      if (file.dir) continue;
      // Loaded compressed data and writeText strings are immutable here; share
      // those payloads while preserving methods and isolating mutable metadata.
      snapshot.files[file.name] = Object.assign(Object.create(Object.getPrototypeOf(file)), file, {
        date: new Date((opts?.fileDate ?? file.date).getTime()),
        options: { ...file.options },
      });
    }
    for (const [name, text] of Object.entries(opts?.textOverrides ?? {})) {
      snapshot.file(name, text, {
        createFolders: false,
        ...(opts?.fileDate ? { date: new Date(opts.fileDate.getTime()) } : {}),
      });
    }
    // jszip defaults to STORE, which inflated saves ~6x.
    const out = await snapshot.generateAsync({
      type: typeof Buffer === 'undefined' ? 'uint8array' : 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
      comment: comment ?? undefined,
    });
    return out as Buffer;
  }
}

export async function createZipBuffer(
  files: Record<string, string | Buffer | Uint8Array>,
  opts?: { compression?: ZipCompression; compressionLevel?: number; fileDate?: Date },
): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, value] of Object.entries(files)) {
    // JSZip stamps each entry with the current time by default, which makes
    // otherwise-identical archives differ byte-for-byte across runs; callers
    // needing deterministic output pass a fixed fileDate. Directory entries
    // are unnecessary in OPC packages and otherwise retain wall-clock dates.
    zip.file(name, value, {
      createFolders: false,
      ...(opts?.fileDate ? { date: opts.fileDate } : {}),
    });
  }
  const out = await zip.generateAsync({
    type: typeof Buffer === 'undefined' ? 'uint8array' : 'nodebuffer',
    compression: opts?.compression ?? 'STORE',
    compressionOptions: { level: opts?.compressionLevel ?? 9 },
  });
  return out as Buffer;
}

/**
 * Read one entry of a zip buffer as text, or null when the entry is missing.
 * An XML part is normalized like `DocxZip.readText`: a leading byte-order
 * mark (and whitespace before the first `<`) is dropped, so the result can be
 * handed straight to `parseXml`.
 */
export async function readZipText(buffer: Buffer, path: string): Promise<string | null> {
  const zip = await JSZip.loadAsync(buffer);
  const file = zip.file(path);
  if (!file) return null;
  return normalizePartText(path, await file.async('text'));
}

export async function inspectZipEntries(buffer: Buffer): Promise<ZipEntryInfo[]> {
  const zip = await JSZip.loadAsync(buffer);
  return Object.values(zip.files).map((file) => {
    const stats = (file as { _data?: ZipEntryStats })._data;
    return {
      name: file.name,
      isDirectory: file.dir,
      compressedSize: safeNonNegativeInt(stats?.compressedSize),
      uncompressedSize: safeNonNegativeInt(stats?.uncompressedSize),
    };
  });
}

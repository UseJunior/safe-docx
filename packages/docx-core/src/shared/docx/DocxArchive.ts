/**
 * DOCX archive handler using JSZip.
 *
 * Handles reading and writing DOCX files as ZIP archives,
 * providing access to document.xml and other parts.
 */

import JSZip from 'jszip';
import { isXmlPartPath, stripXmlLeadingNoise } from '../../primitives/xml.js';
import { countOperation } from '../diagnostics/operationCounters.js';
import { readZipEntryNames } from './zipEntryNames.js';

/**
 * The timestamp a part written without an explicit date gets: the DOS epoch
 * Word itself writes for every part. JSZip otherwise stamps each written part
 * with the system clock, so identical content saved twice gave different
 * bytes. JSZip encodes it in UTC, so the bytes do not depend on the host time
 * zone. Parts loaded from an input keep their own dates; a caller-pinned date
 * still wins.
 */
const ZIP_ENTRY_DATE = new Date(Date.UTC(1980, 0, 1, 0, 0, 0));
import { findRelatedPartPath, relatedPartRelationshipTypes, type MainDocumentRelatedPart } from '../../primitives/part-paths.js';

/** Standard paths within a DOCX archive */
export const DOCX_PATHS = {
  DOCUMENT: 'word/document.xml',
  STYLES: 'word/styles.xml',
  NUMBERING: 'word/numbering.xml',
  SETTINGS: 'word/settings.xml',
  COMMENTS: 'word/comments.xml',
  FOOTNOTES: 'word/footnotes.xml',
  ENDNOTES: 'word/endnotes.xml',
  RELS: 'word/_rels/document.xml.rels',
  CONTENT_TYPES: '[Content_Types].xml',
} as const;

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
 * Represents a DOCX file as a ZIP archive.
 *
 * Provides methods to read and modify the XML parts of a DOCX file.
 */
export class DocxArchive {
  private zip: JSZip;
  private modified: Set<string> = new Set();

  private constructor(zip: JSZip) {
    this.zip = zip;
  }

  /**
   * Load a DOCX file from a Buffer.
   *
   * @param buffer - The DOCX file contents
   * @returns A DocxArchive instance
   */
  static async load(buffer: Uint8Array): Promise<DocxArchive> {
    countOperation('archive.load');
    countOperation('archive.loadBytes', buffer.byteLength);
    const zip = await JSZip.loadAsync(buffer);

    // Zip Slip: an entry name that could resolve outside an extraction folder
    // is refused, not rewritten. JSZip quietly drops `..` segments
    // (`../word/document.xml` loads as `word/document.xml`, shadowing the real
    // part), keeps absolute and backslash names as they are, and lets a later
    // entry replace an earlier one of the same name. So every spelling the
    // archive stores for each entry (central directory, local header, Unicode
    // Path field) is checked before normalisation, the name JSZip uses must be
    // unique, and the names JSZip kept are checked again.
    const recorded = readZipEntryNames(buffer);
    if (!recorded) throw new Error('Invalid DOCX: unreadable ZIP entry records');
    const seen = new Set<string>();
    for (const { central, local, unicodePath, effective } of recorded) {
      for (const name of [central, local, unicodePath]) {
        if (name !== undefined && !isSafeArchiveEntryName(name)) {
          throw new Error(`Invalid DOCX: unsafe entry path ${JSON.stringify(name)}`);
        }
      }
      if (seen.has(effective)) throw new Error(`Invalid DOCX: duplicate entry path ${JSON.stringify(effective)}`);
      seen.add(effective);
    }
    for (const entry of Object.values(zip.files)) {
      if (!isSafeArchiveEntryName(entry.name)) {
        throw new Error(`Invalid DOCX: unsafe entry path ${JSON.stringify(entry.name)}`);
      }
    }

    // Verify this is a valid DOCX
    if (!zip.file(DOCX_PATHS.DOCUMENT)) {
      throw new Error('Invalid DOCX: missing word/document.xml');
    }
    if (!zip.file(DOCX_PATHS.CONTENT_TYPES)) {
      throw new Error('Invalid DOCX: missing [Content_Types].xml');
    }

    return new DocxArchive(zip);
  }

  /**
   * Create a new empty DOCX archive.
   *
   * @returns A new DocxArchive with minimal structure
   */
  static async create(): Promise<DocxArchive> {
    const zip = new JSZip();

    // Add minimal content types
    zip.file(
      DOCX_PATHS.CONTENT_TYPES,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
      { date: ZIP_ENTRY_DATE },
    );

    // Add minimal document
    zip.file(
      DOCX_PATHS.DOCUMENT,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body/>
</w:document>`,
      { date: ZIP_ENTRY_DATE },
    );

    // Add relationships
    zip.file(
      '_rels/.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
      { date: ZIP_ENTRY_DATE },
    );

    return new DocxArchive(zip);
  }

  /**
   * Get the main document.xml content.
   */
  async getDocumentXml(): Promise<string> {
    const file = this.zip.file(DOCX_PATHS.DOCUMENT);
    if (!file) {
      throw new Error('Document XML not found');
    }
    // A leading BOM or whitespace before `<?xml` is legal on disk but breaks
    // xmldom and string scans; parts are re-emitted without it (#1024).
    return stripXmlLeadingNoise(await file.async('string'));
  }

  /**
   * Set the main document.xml content.
   */
  setDocumentXml(xml: string, options?: { date?: Date }): void {
    this.zip.file(DOCX_PATHS.DOCUMENT, xml, {
      createFolders: false,
      date: options?.date ?? ZIP_ENTRY_DATE,
    });
    this.modified.add(DOCX_PATHS.DOCUMENT);
  }

  /**
   * Get an arbitrary file from the archive.
   *
   * @param path - Path within the archive
   * @returns File contents as string, or null if not found
   */
  async getFile(path: string): Promise<string | null> {
    const file = this.zip.file(path);
    if (!file) {
      return null;
    }
    const text = await file.async('string');
    return isXmlPartPath(path) ? stripXmlLeadingNoise(text) : text;
  }

  /** Get an arbitrary archive entry without decoding binary payloads as text. */
  async getFileBuffer(path: string): Promise<Uint8Array | null> {
    const file = this.zip.file(path);
    if (!file) return null;
    return file.async(typeof Buffer === 'undefined' ? 'uint8array' : 'nodebuffer');
  }

  /**
   * Set an arbitrary file in the archive.
   *
   * @param path - Path within the archive
   * @param content - File contents
   */
  setFile(path: string, content: string | Uint8Array, options?: { date?: Date }): void {
    this.zip.file(path, content, {
      createFolders: false,
      date: options?.date ?? ZIP_ENTRY_DATE,
    });
    this.modified.add(path);
  }

  /**
   * Check if a file exists in the archive.
   */
  hasFile(path: string): boolean {
    return this.zip.file(path) !== null;
  }

  /**
   * List all files in the archive.
   */
  listFiles(): string[] {
    const files: string[] = [];
    this.zip.forEach((relativePath) => {
      // load() refuses unsafe names; this keeps every caller of listFiles safe
      // to join a name onto a folder even for an archive built in memory.
      if (isSafeArchiveEntryName(relativePath)) files.push(relativePath);
    });
    return files;
  }

  /**
   * The part one of the main document's relationships of `part`'s type names,
   * or undefined. The archive's main document is always `word/document.xml`
   * (comparison reads it there), so its relationships are the ones followed.
   *
   * @see https://github.com/UseJunior/safe-docx/issues/1645
   */
  async mainDocumentRelatedPartPath(part: MainDocumentRelatedPart): Promise<string | undefined> {
    return findRelatedPartPath(
      { readTextOrNull: (path) => this.getFile(path), hasFile: (path) => this.hasFile(path) },
      DOCX_PATHS.DOCUMENT,
      relatedPartRelationshipTypes(part),
    );
  }

  /**
   * Get the style definitions part content if present: the part the main
   * document's styles relationship names, else `word/styles.xml`.
   */
  async getStylesXml(): Promise<string | null> {
    return this.getFile(await this.mainDocumentRelatedPartPath('styles') ?? DOCX_PATHS.STYLES);
  }

  /**
   * Get the numbering definitions part content if present: the part the
   * main document's numbering relationship names, else `word/numbering.xml`.
   */
  async getNumberingXml(): Promise<string | null> {
    return this.getFile(await this.mainDocumentRelatedPartPath('numbering') ?? DOCX_PATHS.NUMBERING);
  }

  /**
   * Save the archive to a Buffer.
   *
   * @returns The DOCX file as a Buffer
   */
  async save(): Promise<Buffer> {
    // OPC packages address parts by file name and do not need directory records.
    // JSZip may synthesize folder objects while adding nested paths; remove only
    // those objects before serialization without deleting their child parts.
    for (const entry of Object.values(this.zip.files)) {
      if (entry.dir) delete this.zip.files[entry.name];
    }
    const content = await this.zip.generateAsync({
      type: typeof Buffer === 'undefined' ? 'uint8array' : 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });
    return content as Buffer;
  }

  /**
   * Clone this archive (deep copy).
   */
  async clone(): Promise<DocxArchive> {
    countOperation('archive.clone');
    const buffer = await this.save();
    return DocxArchive.load(buffer);
  }

  /**
   * Get list of modified paths since loading.
   */
  getModifiedPaths(): string[] {
    return Array.from(this.modified);
  }
}

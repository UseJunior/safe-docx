import { describe, expect, test } from 'vitest';
import JSZip from 'jszip';
import { DocxArchive, DOCX_PATHS, isSafeArchiveEntryName } from './DocxArchive.js';
import * as fs from 'fs/promises';
import * as path from 'path';
import { fileURLToPath } from 'url';


const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('DocxArchive', () => {
  describe('create', () => {
    test('creates a valid minimal DOCX', async () => {
      let archive: DocxArchive;


      archive = await DocxArchive.create();

      {
        // Should have required files
        expect(archive.hasFile(DOCX_PATHS.DOCUMENT)).toBe(true);
        expect(archive.hasFile(DOCX_PATHS.CONTENT_TYPES)).toBe(true);
        expect(archive.hasFile('_rels/.rels')).toBe(true);

        // Document should have body element
        const docXml = await archive.getDocumentXml();
        expect(docXml).toContain('w:document');
        expect(docXml).toContain('w:body');
      }
    });

    test('can save and reload a created DOCX', async () => {
      let archive: DocxArchive;
      let buffer: Buffer;

      archive = await DocxArchive.create();

      buffer = await archive.save();

      {
        // Should be a valid buffer
        expect(buffer).toBeInstanceOf(Buffer);
        expect(buffer.length).toBeGreaterThan(0);

        // Should start with PK (ZIP magic bytes)
        expect(buffer[0]).toBe(0x50); // P
        expect(buffer[1]).toBe(0x4b); // K

        // Should be reloadable
        const reloaded = await DocxArchive.load(buffer);
        const docXml = await reloaded.getDocumentXml();
        expect(docXml).toContain('w:document');
      }
    });

    test('serializes only real file entries while preserving readable nested parts', async () => {
      let buffer: Buffer;

      {
        const archive = await DocxArchive.create();
        archive.setFile('word/media/image.bin', Buffer.from([0x01, 0x02]));
        buffer = await archive.save();
      }

      {
        const JSZip = (await import('jszip')).default;
        const zip = await JSZip.loadAsync(buffer);
        expect(Object.values(zip.files).filter((entry) => entry.dir)).toEqual([]);
      }

      {
        const reloaded = await DocxArchive.load(buffer);
        expect(await reloaded.getDocumentXml()).toContain('w:document');
        expect(await reloaded.getFileBuffer('word/media/image.bin')).toEqual(
          Buffer.from([0x01, 0x02]),
        );
      }
    });
  });

  describe('setDocumentXml', () => {
    test('modifies the document XML', async () => {
      let archive: DocxArchive;
      let retrieved: string;

      archive = await DocxArchive.create();

      {
        const newXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r>
        <w:t>Hello World</w:t>
      </w:r>
    </w:p>
  </w:body>
</w:document>`;

        archive.setDocumentXml(newXml);
        retrieved = await archive.getDocumentXml();
      }

      expect(retrieved).toContain('Hello World');
      expect(archive.getModifiedPaths()).toContain(DOCX_PATHS.DOCUMENT);
    });

    test('can pin replacement metadata for deterministic projection', async () => {
      const archive = await DocxArchive.create();
      const epoch = new Date('2006-01-01T00:00:00.000Z');
      archive.setDocumentXml(await archive.getDocumentXml(), { date: epoch });
      const JSZip = (await import('jszip')).default;
      const zip = await JSZip.loadAsync(await archive.save());
      expect(zip.file(DOCX_PATHS.DOCUMENT)?.date.toISOString()).toBe(epoch.toISOString());
    });
  });

  describe('binary package entries', () => {
    test('returns exact bytes without text decoding', async () => {
      let archive: DocxArchive;
      const payload = Buffer.from([0x00, 0xff, 0x89, 0x50, 0x4e, 0x47]);

      archive = await DocxArchive.create();
      archive.setFile('word/media/image.bin', payload);
      expect(await archive.getFileBuffer('word/media/image.bin')).toEqual(payload);
      expect(await archive.getFileBuffer('word/media/missing.bin')).toBeNull();
    });

    test('stamps parts written without a date with the fixed 1980 epoch, so saves do not depend on the clock', async () => {
      const archive = await DocxArchive.create();
      archive.setFile('word/media/image.bin', Buffer.from([1, 2, 3]));
      archive.setDocumentXml(await archive.getDocumentXml());
      const JSZip = (await import('jszip')).default;
      const zip = await JSZip.loadAsync(await archive.save());
      const dates = Object.values(zip.files).filter((entry) => !entry.dir).map((entry) => entry.date.toISOString());
      expect(new Set(dates)).toEqual(new Set(['1980-01-01T00:00:00.000Z']));
    });

    test('can pin arbitrary replacement metadata for deterministic projection', async () => {
      const archive = await DocxArchive.create();
      const epoch = new Date('2006-01-01T00:00:00.000Z');
      const path = 'word/media/image.bin';
      const payload = Buffer.from([0x00, 0xff, 0x89, 0x50, 0x4e, 0x47]);

      archive.setFile(path, payload, { date: epoch });

      const JSZip = (await import('jszip')).default;
      const zip = await JSZip.loadAsync(await archive.save());
      expect(zip.file(path)?.date.toISOString()).toBe(epoch.toISOString());
      await expect(zip.file(path)?.async('nodebuffer')).resolves.toEqual(payload);
    });
  });

  describe('clone', () => {
    test('creates an independent copy', async () => {
      let original: DocxArchive;
      let clone: DocxArchive;

      original = await DocxArchive.create();
      clone = await original.clone();

      original.setDocumentXml('<w:document><w:body><w:p/></w:body></w:document>');

      {
        const cloneXml = await clone.getDocumentXml();
        expect(cloneXml).not.toContain('<w:p/>');
      }
    });
  });

  describe('load', () => {
    test('throws on invalid buffer', async () => {
      let invalidBuffer: Buffer;

      invalidBuffer = Buffer.from('not a zip file');


      await expect(DocxArchive.load(invalidBuffer)).rejects.toThrow();
    });

    test('throws on ZIP without document.xml', async () => {
      let buffer: Buffer;

      {
        // Create a ZIP that's not a DOCX
        const JSZip = (await import('jszip')).default;
        const zip = new JSZip();
        zip.file('hello.txt', 'Hello World');
        buffer = await zip.generateAsync({ type: 'nodebuffer' });
      }


      await expect(DocxArchive.load(buffer)).rejects.toThrow('Invalid DOCX');
    });
  });

  describe('listFiles', () => {
    test('lists all files in archive', async () => {
      let archive: DocxArchive;
      let files: string[];

      archive = await DocxArchive.create();

      files = archive.listFiles();

      expect(files).toContain(DOCX_PATHS.DOCUMENT);
      expect(files).toContain(DOCX_PATHS.CONTENT_TYPES);
      expect(files).toContain('_rels/.rels');
    });
  });
  describe('zip slip', () => {
    /** A minimal package plus one extra entry stored under exactly `name`. */
    async function packageWithEntry(name: string): Promise<Buffer> {
      const zip = new JSZip();
      zip.file(DOCX_PATHS.CONTENT_TYPES, '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
      zip.file(DOCX_PATHS.DOCUMENT, '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>');
      zip.file(name, 'payload', { createFolders: false });
      return zip.generateAsync({ type: 'nodebuffer' });
    }

    const crafted = [
      '../evil.xml',
      '../../../../tmp/evil.xml',
      'word/../../evil.xml',
      '../word/document.xml',
      '/etc/evil.xml',
      'C:/Windows/evil.xml',
      '..\\..\\evil.xml',
      'word\\..\\..\\evil.xml',
      './word/evil.xml',
      'word//evil.xml',
    ];

    for (const name of crafted) {
      test(`load refuses the crafted entry ${JSON.stringify(name)}`, async () => {
        let buffer: Buffer;
        let load: Promise<DocxArchive>;

        buffer = await packageWithEntry(name);

        load = DocxArchive.load(buffer);

        {
          await expect(load).rejects.toThrow(`Invalid DOCX: unsafe entry path ${JSON.stringify(name)}`);
        }
      });
    }

    // JSZip cannot write these shapes (duplicates, a shadowing entry ahead of the real part, a
    // traversal directory record, a Unicode Path extra field), so they are built byte by byte.
    type RawEntry = { name: string; data?: string; unicodePath?: string; localName?: string; utf8Flag?: boolean; directory?: boolean };

    function crc32(bytes: Uint8Array): number {
      let crc = 0xffffffff;
      for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
      }
      return (crc ^ 0xffffffff) >>> 0;
    }

    /** A stored (uncompressed) ZIP holding `entries` exactly as given, in order. */
    function rawZip(entries: RawEntry[]): Buffer {
      const locals: Buffer[] = [];
      const centrals: Buffer[] = [];
      let offset = 0;
      for (const entry of entries) {
        const name = Buffer.from(entry.name, 'utf8');
        const localName = Buffer.from(entry.localName ?? entry.name, 'utf8');
        const flags = entry.utf8Flag === false ? 0 : 0x0800;
        const data = Buffer.from(entry.data ?? '', 'utf8');
        let extra = Buffer.alloc(0);
        if (entry.unicodePath !== undefined) {
          const path = Buffer.from(entry.unicodePath, 'utf8');
          extra = Buffer.alloc(9 + path.length);
          extra.writeUInt16LE(0x7075, 0);
          extra.writeUInt16LE(5 + path.length, 2);
          extra.writeUInt8(1, 4);
          extra.writeUInt32LE(crc32(localName), 5);
          path.copy(extra, 9);
        }
        const crc = crc32(data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(flags, 6);
        local.writeUInt16LE(0x21, 12);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(localName.length, 26);
        local.writeUInt16LE(0, 28);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(flags, 8);
        central.writeUInt16LE(0x21, 14);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(name.length, 28);
        central.writeUInt16LE(extra.length, 30);
        central.writeUInt32LE(entry.directory || entry.name.endsWith('/') ? 0x10 : 0, 38);
        central.writeUInt32LE(offset, 42);
        const localRecord = Buffer.concat([local, localName, data]);
        locals.push(localRecord);
        centrals.push(Buffer.concat([central, name, extra]));
        offset += localRecord.length;
      }
      const directory = Buffer.concat(centrals);
      const end = Buffer.alloc(22);
      end.writeUInt32LE(0x06054b50, 0);
      end.writeUInt16LE(entries.length, 8);
      end.writeUInt16LE(entries.length, 10);
      end.writeUInt32LE(directory.length, 12);
      end.writeUInt32LE(offset, 16);
      return Buffer.concat([...locals, directory, end]);
    }

    const REQUIRED: RawEntry[] = [
      { name: DOCX_PATHS.CONTENT_TYPES, data: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>' },
      { name: DOCX_PATHS.DOCUMENT, data: '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>' },
    ];

    const rawCases: Array<{ title: string; entries: RawEntry[]; message: string }> = [
      {
        title: 'a traversal entry stored ahead of the part it would shadow',
        entries: [{ name: '../word/document.xml', data: 'shadow' }, ...REQUIRED],
        message: 'Invalid DOCX: unsafe entry path "../word/document.xml"',
      },
      {
        title: 'a traversal directory record',
        entries: [...REQUIRED, { name: '../' }],
        message: 'Invalid DOCX: unsafe entry path "../"',
      },
      {
        title: 'a benign stored name whose Unicode Path field traverses',
        entries: [...REQUIRED, { name: 'word/evil.xml', data: 'x', unicodePath: '../evil.xml' }],
        message: 'Invalid DOCX: unsafe entry path "../evil.xml"',
      },
      {
        title: 'a benign central name whose local header name traverses',
        entries: [...REQUIRED, { name: 'word/evil.xml', localName: '../evil.xml', data: 'x' }],
        message: 'Invalid DOCX: unsafe entry path "../evil.xml"',
      },
      {
        title: 'two stored names that JSZip reads as one through their Unicode Path fields',
        entries: [
          ...REQUIRED,
          { name: 'word/a.xml', data: 'first', unicodePath: 'word/same.xml', utf8Flag: false },
          { name: 'word/b.xml', data: 'second', unicodePath: 'word/same.xml', utf8Flag: false },
        ],
        message: 'Invalid DOCX: duplicate entry path "word/same.xml"',
      },
      {
        title: 'a directory record without its slash beside the same directory with one',
        entries: [...REQUIRED, { name: 'word/empty', directory: true }, { name: 'word/empty/' }],
        message: 'Invalid DOCX: duplicate entry path "word/empty/"',
      },
      {
        title: 'two entries with the same name',
        entries: [...REQUIRED, { name: DOCX_PATHS.DOCUMENT, data: 'second copy' }],
        message: 'Invalid DOCX: duplicate entry path "word/document.xml"',
      },
    ];

    for (const { title, entries, message } of rawCases) {
      test(`load refuses ${title}`, async () => {
        let buffer: Buffer;
        let load: Promise<DocxArchive>;

        buffer = rawZip(entries);

        load = DocxArchive.load(buffer);

        await expect(load).rejects.toThrow(message);
      });
    }

    test('load keeps a leading U+FEFF in a name distinct and tolerates prepended bytes', async () => {
      let archive: DocxArchive;

      {
        const zip = rawZip([...REQUIRED, { name: 'word/notes.xml', data: 'a' }, { name: '\uFEFFword/notes.xml', data: 'b' }]);
        archive = await DocxArchive.load(Buffer.concat([Buffer.alloc(64, 0x41), zip]));
      }


      expect(archive.listFiles()).toEqual(expect.arrayContaining(['word/notes.xml', '\uFEFFword/notes.xml']));
    });

    test('load accepts the same byte-built package without the crafted entry', async () => {
      let archive: DocxArchive;

      archive = await DocxArchive.load(rawZip([
        ...REQUIRED,
        { name: 'word/' },
        { name: 'word/media/image1.png', data: 'png', unicodePath: 'word/media/image1.png' },
      ]));


      expect(archive.listFiles()).toEqual(expect.arrayContaining([DOCX_PATHS.DOCUMENT, 'word/media/image1.png']));
    });

    test('every listed name stays inside an extraction folder', async () => {
      let archive: DocxArchive;
      const root = path.resolve('/extract-root');

      archive = await DocxArchive.create();
      archive.setFile('word/media/image1.png', new Uint8Array([1]));
      archive.setFile('../escape.xml', 'x');
      archive.setFile('/abs.xml', 'x');


      {
        const files = archive.listFiles();
        expect(files).toContain('word/media/image1.png');
        expect(files).not.toContain('../escape.xml');
        expect(files).not.toContain('/abs.xml');
        for (const name of files) {
          expect(path.resolve(root, name).startsWith(root + path.sep)).toBe(true);
        }
      }
    });

    test('isSafeArchiveEntryName accepts OPC part names and refuses traversal', async () => {
      {
        for (const ok of ['word/document.xml', '[Content_Types].xml', '_rels/.rels', 'word/', 'customXml/item1.xml', 'word/media/a..b.png']) {
          expect(isSafeArchiveEntryName(ok), ok).toBe(true);
        }
        for (const bad of [...crafted, '', '/', '..', 'word/..', 'a\0b.xml']) {
          expect(isSafeArchiveEntryName(bad), JSON.stringify(bad)).toBe(false);
        }
      }
    });
  });
});

// Integration test with real DOCX if available
describe('DocxArchive with real files', () => {
  const fixturesDir = path.join(__dirname, '../../../../docx-compare/src/testing/fixtures');

  test('loads and round-trips a real DOCX', async () => {
    // Reuse the existing committed real-DOCX fixture rather than a duplicate.
    const docxPath = path.join(fixturesDir, 'simple-word-change/original.docx');
    let archive: DocxArchive;
    let docXml: string;

    {
      const buffer = await fs.readFile(docxPath);
      archive = await DocxArchive.load(buffer);
    }

    {
      docXml = await archive.getDocumentXml();
      const saved = await archive.save();
      const reloaded = await DocxArchive.load(saved);
      const reloadedXml = await reloaded.getDocumentXml();
      expect(reloadedXml).toBe(docXml);
    }

    expect(docXml).toContain('w:document');
  });
});

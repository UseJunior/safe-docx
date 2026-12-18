/**
 * Regression tests for issue #408's archive symptoms: saves came back with
 * STORED (uncompressed) entries — ~6x on-disk inflation — plus a stray
 * `word/` directory entry the Word-authored input never had.
 */

import JSZip from 'jszip';
import { describe, expect, test } from 'vitest';
import { parseXml } from './xml.js';
import { DocxZip, ZIP_EPOCH, createZipBuffer, inspectZipEntries, readZipText } from './zip.js';


const COMPRESSIBLE_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document>` +
  `<w:p><w:r><w:t>repeat me </w:t></w:r></w:p>`.repeat(200) +
  `</w:document>`;

/** Source archive that, like fixture-built packages, carries directory entries. */
async function buildArchiveWithDirectoryEntries(): Promise<Buffer> {
  const zip = new JSZip();
  // createFolders defaults to true: this adds `word/` and `_rels/` entries.
  zip.file('word/document.xml', COMPRESSIBLE_XML);
  zip.file('_rels/.rels', '<Relationships/>');
  zip.file('[Content_Types].xml', '<Types/>');
  return (await zip.generateAsync({ type: 'nodebuffer' })) as Buffer;
}

describe('DocxZip archive packing (issue #408)', () => {
  test('saves entries DEFLATE-compressed', async () => {
    let source: Buffer;
    let output: Buffer;

    source = await buildArchiveWithDirectoryEntries();

    {
      const zip = await DocxZip.load(source);
      zip.writeText('word/document.xml', COMPRESSIBLE_XML);
      output = await zip.toBuffer();
    }

    {
      const entries = await inspectZipEntries(output);
      const doc = entries.find((e) => e.name === 'word/document.xml')!;
      expect(doc.compressedSize).toBeGreaterThan(0);
      expect(doc.compressedSize).toBeLessThan(doc.uncompressedSize);
      expect(await readZipText(output, 'word/document.xml')).toBe(COMPRESSIBLE_XML);
    }
  });

  test('emits zero directory entries, including ones inherited from the source archive', async () => {
    let source: Buffer;
    let output: Buffer;

    {
      source = await buildArchiveWithDirectoryEntries();
      const sourceEntries = await inspectZipEntries(source);
      expect(sourceEntries.some((e) => e.isDirectory)).toBe(true);
    }

    {
      const zip = await DocxZip.load(source);
      zip.writeText('word/settings.xml', '<w:settings/>');
      output = await zip.toBuffer();
    }

    {
      const entries = await inspectZipEntries(output);
      expect(entries.some((e) => e.isDirectory)).toBe(false);
      const names = entries.map((e) => e.name).sort();
      expect(names).toEqual(['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/settings.xml']);
    }
  });
});

async function entryDates(buffer: Buffer): Promise<Set<number>> {
  const zip = await JSZip.loadAsync(buffer);
  return new Set(Object.values(zip.files).map((file) => file.date.getTime()));
}

describe('DocxZip fixed entry dates (issue #1110)', () => {
  const SOURCE_DATE = new Date(Date.UTC(2020, 5, 15, 12, 0, 0));

  async function buildDatedArchive(): Promise<Buffer> {
    const zip = new JSZip();
    zip.file('word/document.xml', COMPRESSIBLE_XML, { createFolders: false, date: SOURCE_DATE });
    zip.file('[Content_Types].xml', '<Types/>', { createFolders: false, date: SOURCE_DATE });
    return (await zip.generateAsync({ type: 'nodebuffer' })) as Buffer;
  }

  test('a fileDate save stamps every entry, and an overlapping default save keeps the source dates', async () => {
    let zip: DocxZip;
    let fixed: Buffer;
    let concurrentDefault: Buffer;
    let laterDefault: Buffer;

    zip = await DocxZip.load(await buildDatedArchive());

    {
      const fixedSave = zip.toBuffer({ fileDate: ZIP_EPOCH });
      const defaultSave = zip.toBuffer();
      [fixed, concurrentDefault] = await Promise.all([fixedSave, defaultSave]);
      laterDefault = await zip.toBuffer();
    }

    expect(await entryDates(fixed)).toEqual(new Set([ZIP_EPOCH.getTime()]));
    expect(await entryDates(concurrentDefault)).toEqual(new Set([SOURCE_DATE.getTime()]));
    expect(await entryDates(laterDefault)).toEqual(new Set([SOURCE_DATE.getTime()]));
    expect(laterDefault.equals(concurrentDefault)).toBe(true);
  });
});

describe('readZipText byte-order mark', () => {
  const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>';

  test('drops a leading UTF-8 BOM from an XML part so the text parses', async () => {
    let archive: Buffer;
    let text: string | null;

    archive = await createZipBuffer({
      'word/_rels/document.xml.rels': Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(XML, 'utf8')]),
    });

    text = await readZipText(archive, 'word/_rels/document.xml.rels');

    expect(text).toBe(XML);
    expect(parseXml(text!).documentElement.localName).toBe('Relationships');
  });

  test('keeps a BOM-free part and a missing entry unchanged', async () => {
    let archive: Buffer;

    archive = await createZipBuffer({ 'word/document.xml': XML });

    expect(await readZipText(archive, 'word/document.xml')).toBe(XML);
    expect(await readZipText(archive, 'word/missing.xml')).toBeNull();
  });

  test('drops whitespace before the declaration of an XML part and leaves a non-XML entry untouched', async () => {
    let archive: Buffer;
    const BOM_TEXT = '\uFEFF \nnot xml';

    {
      archive = await createZipBuffer({ 'word/document.xml': `\n  ${XML}`, 'notes.txt': BOM_TEXT });
    }

    expect(await readZipText(archive, 'word/document.xml')).toBe(XML);
    expect(await readZipText(archive, 'notes.txt')).toBe(BOM_TEXT);
  });
});


describe('DocxZip zip slip', () => {
  // DocxDocument and every MCP tool open packages through DocxZip.load, so it applies the same
  // entry-name refusal as DocxArchive.load (code-scanning alert #47).
  for (const crafted of ['../word/document.xml', '../../tmp/evil.xml', '/etc/evil.xml', 'C:/evil.xml', '..\\..\\evil.xml']) {
    test(`load refuses the crafted entry ${JSON.stringify(crafted)}`, async () => {
      let buffer: Buffer;
      let load: Promise<DocxZip>;

      {
        const zip = new JSZip();
        zip.file('[Content_Types].xml', '<Types/>');
        zip.file('word/document.xml', COMPRESSIBLE_XML);
        zip.file(crafted, 'payload', { createFolders: false });
        buffer = await zip.generateAsync({ type: 'nodebuffer' });
      }

      load = DocxZip.load(buffer);

      {
        await expect(load).rejects.toThrow(`Invalid DOCX: unsafe entry path ${JSON.stringify(crafted)}`);
      }
    });
  }
});

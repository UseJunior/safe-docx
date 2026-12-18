import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import JSZip from 'jszip';
import { describe, it, expect } from 'vitest';

import { validateOdfArchiveSafety } from '../../odf_archive_safety.js';
import { OdfArchive } from './OdfArchive.js';
import { ODF_PATHS, ODT_MIMETYPE } from './namespaces.js';

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../__fixtures__/sample.odt');
const sampleBuffer = (): Buffer => readFileSync(FIXTURE);

/**
 * The real package with one more entry, written under `name` exactly as given.
 * `mimetype` stays first and stored; `beforeContent` puts the new entry right
 * after it, ahead of the real `content.xml`. JSZip drops the `..` segment of a
 * `../content.xml` and keeps whichever of the two colliding entries comes
 * later, so only the stored names show the crafted one.
 */
async function withEntry(name: string, data: string, beforeContent: boolean): Promise<Buffer> {
  const source = await JSZip.loadAsync(sampleBuffer());
  const crafted = new JSZip();
  crafted.file(ODF_PATHS.MIMETYPE, ODT_MIMETYPE, { compression: 'STORE' });
  if (beforeContent) crafted.file(name, data, { createFolders: false });
  for (const file of Object.values(source.files)) {
    if (file.dir || file.name === ODF_PATHS.MIMETYPE) continue;
    crafted.file(file.name, await file.async('uint8array'), { createFolders: false });
  }
  if (!beforeContent) crafted.file(name, data, { createFolders: false });
  return (await crafted.generateAsync({ type: 'nodebuffer' })) as Buffer;
}

const SHADOW_CONTENT = '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>Shadow body</text:p></office:text></office:body></office:document-content>';

const CASES: Array<{ title: string; name: string; data: string; beforeContent: boolean }> = [
  { title: 'a parent-traversal entry', name: '../evil.xml', data: '<x/>', beforeContent: false },
  { title: 'an absolute entry', name: '/evil.xml', data: '<x/>', beforeContent: false },
  { title: 'a drive-letter entry', name: 'C:/evil.xml', data: '<x/>', beforeContent: false },
  { title: 'a backslash traversal entry', name: '..\\evil.xml', data: '<x/>', beforeContent: false },
  { title: 'a ../content.xml stored ahead of the real content.xml', name: '../content.xml', data: SHADOW_CONTENT, beforeContent: true },
];

describe('ODF ZIP entry-name safety', () => {
  it('loads and admits the real sample.odt, before and after a save round trip', async () => {
    const archive = await OdfArchive.load(sampleBuffer());
    expect(await archive.getContentXml()).toContain('office:document-content');
    expect((await validateOdfArchiveSafety(sampleBuffer())).ok).toBe(true);
    const saved = await archive.save();
    expect((await validateOdfArchiveSafety(saved)).ok).toBe(true);
    expect(await (await OdfArchive.load(saved)).getContentXml()).toContain('office:document-content');
  });

  for (const { title, name, data, beforeContent } of CASES) {
    it(`OdfArchive.load refuses ${title}`, async () => {
      const crafted = await withEntry(name, data, beforeContent);
      await expect(OdfArchive.load(crafted)).rejects.toThrow(`Invalid ODF: unsafe entry path ${JSON.stringify(name)}`);
    });

    it(`validateOdfArchiveSafety refuses ${title}`, async () => {
      const result = await validateOdfArchiveSafety(await withEntry(name, data, beforeContent));
      expect(result).toMatchObject({
        ok: false,
        code: 'INVALID_ODF_ARCHIVE',
        message: `Invalid ODF: unsafe entry path ${JSON.stringify(name)}`,
      });
    });
  }
});

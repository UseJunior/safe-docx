import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { describe, expect } from 'vitest';
import { testAllure } from '../../docx-core/src/testing/allure-test.js';
import { readPullDocx } from './create/pull-docx.js';
import { importDocxToMarkdoc } from './import.js';

const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: 'ZIP Entry Name Safety',
  story: 'Issue 1738 refuse unsafe or shadowing ZIP entry names on pull and import',
  severity: 'critical',
});

const REAL_DOCX = new URL('../../../tests/test_documents/open-agreements/letter-of-intent.docx', import.meta.url);

/**
 * The real package with one more entry, written under `name` exactly as given.
 * `first` stores it ahead of every real part. JSZip drops the `..` segment of
 * a `../word/document.xml` and keeps whichever of the two colliding entries
 * comes later, so only the stored names show the crafted one.
 */
async function withEntry(real: Buffer, name: string, data: string, first: boolean): Promise<Buffer> {
  const source = await JSZip.loadAsync(real);
  const crafted = new JSZip();
  if (first) crafted.file(name, data, { createFolders: false });
  for (const file of Object.values(source.files)) {
    if (file.dir) continue;
    crafted.file(file.name, await file.async('uint8array'), { createFolders: false });
  }
  if (!first) crafted.file(name, data, { createFolders: false });
  return crafted.generateAsync({ type: 'nodebuffer' });
}

const SHADOW_BODY = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Shadow body</w:t></w:r></w:p></w:body></w:document>';

const CASES: Array<{ title: string; name: string; data: string; first: boolean }> = [
  { title: 'a parent-traversal entry', name: '../evil.xml', data: '<x/>', first: false },
  { title: 'an absolute entry', name: '/evil.xml', data: '<x/>', first: false },
  { title: 'a drive-letter entry', name: 'C:/evil.xml', data: '<x/>', first: false },
  { title: 'a backslash traversal entry', name: '..\\evil.xml', data: '<x/>', first: false },
  { title: 'a ../word/document.xml stored ahead of the real body', name: '../word/document.xml', data: SHADOW_BODY, first: true },
];

describe('docx-markdoc ZIP entry-name safety', () => {
  test('pull and import still read the real letter-of-intent DOCX', async () => {
    const real = await readFile(REAL_DOCX);
    const pulled = await readPullDocx(real);
    expect(pulled.paragraphs.length).toBeGreaterThan(0);
    const imported = await importDocxToMarkdoc(real);
    expect(imported.markdoc).toContain('{% source sha256=');
  });

  for (const { title, name, data, first } of CASES) {
    test(`pull refuses ${title}`, async () => {
      const crafted = await withEntry(await readFile(REAL_DOCX), name, data, first);
      await expect(readPullDocx(crafted)).rejects.toMatchObject({
        code: 'PULL_UNREADABLE_DOCX',
        message: expect.stringContaining(`unsafe entry path ${JSON.stringify(name)}`),
      });
    });

    test(`import refuses ${title}`, async () => {
      const crafted = await withEntry(await readFile(REAL_DOCX), name, data, first);
      await expect(importDocxToMarkdoc(crafted)).rejects.toThrow(`unsafe entry path ${JSON.stringify(name)}`);
    });
  }
});

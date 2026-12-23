import { describe, expect, test } from 'vitest';
import JSZip from 'jszip';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DocxDocument, parseXml } from '@usejunior/docx-core';
import { compareDocuments } from '../index.js';

// #1645: comparison finds the styles and numbering parts through the main
// document's relationships, but accept/reject read them only at
// word/styles.xml and word/numbering.xml. In a package that names them
// otherwise, Accept All kept the comparison's definition records and Reject
// All kept the revised definitions.

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const schemaScript = fileURLToPath(new URL('../../../../scripts/check_emitted_document_schema.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('../testing/fixtures/simple-price-change/original.docx', import.meta.url));
const STYLES = 'word/custom/styles-alt.xml';
const NUMBERING = 'word/lists.xml';

/**
 * The `simple-price-change` fixture with its styles and numbering parts moved
 * to `word/custom/styles-alt.xml` and `word/lists.xml` (relationships and
 * content-type overrides follow), its first paragraph numbered, and the
 * caller's edits applied to the two definition parts.
 */
async function build(revise: boolean): Promise<Buffer> {
  const zip = await JSZip.loadAsync(await readFile(fixture));
  let styles = await zip.file('word/styles.xml')!.async('string');
  let numbering = await zip.file('word/numbering.xml')!.async('string');
  if (revise) {
    // A run property of the default paragraph style, and the indent of the
    // numbered paragraph's list level.
    styles = styles.replace('<w:rsid w:val="00FC693F"/></w:style>', '<w:rsid w:val="00FC693F"/><w:rPr><w:b/></w:rPr></w:style>');
    numbering = numbering.replace(/<w:ind w:left="\d+" w:hanging="360"\/>/gu, '<w:ind w:left="2880" w:hanging="720"/>');
  }
  zip.remove('word/styles.xml');
  zip.remove('word/numbering.xml');
  zip.file(STYLES, styles);
  zip.file(NUMBERING, numbering);
  const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
  zip.file('word/_rels/document.xml.rels', rels
    .replace('Target="styles.xml"', 'Target="custom/styles-alt.xml"')
    .replace('Target="numbering.xml"', 'Target="lists.xml"'));
  const types = await zip.file('[Content_Types].xml')!.async('string');
  zip.file('[Content_Types].xml', types
    .replace('PartName="/word/styles.xml"', `PartName="/${STYLES}"`)
    .replace('PartName="/word/numbering.xml"', `PartName="/${NUMBERING}"`));
  const document = await zip.file('word/document.xml')!.async('string');
  zip.file('word/document.xml', document.replace('<w:body><w:p>',
    '<w:body><w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="9"/></w:numPr></w:pPr>'));
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function part(docx: Buffer, path: string): Promise<string | null> {
  return (await JSZip.loadAsync(docx)).file(path)?.async('string') ?? null;
}

function records(xml: string | null): number {
  if (!xml) return 0;
  const doc = parseXml(xml);
  return doc.getElementsByTagNameNS(W, 'pPrChange').length + doc.getElementsByTagNameNS(W, 'rPrChange').length;
}

function normalHasBold(styles: string): boolean {
  const normal = Array.from(parseXml(styles).getElementsByTagNameNS(W, 'style'))
    .find((style) => style.getAttributeNS(W, 'styleId') === 'Normal')!;
  return normal.getElementsByTagNameNS(W, 'b').length > 0;
}

/** Validate the package's main document and each relocated definition part against the schema. */
async function assertSchema(docx: Buffer): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'sdx-relocated-defs-'));
  try {
    const inputs = [join(directory, 'package.docx')];
    await writeFile(inputs[0]!, docx);
    // The script reads only word/document.xml from a package, so each
    // relocated definition part is validated as its own instance.
    for (const [name, path] of [['styles.xml', STYLES], ['numbering.xml', NUMBERING]] as const) {
      const file = join(directory, name);
      await writeFile(file, (await part(docx, path))!);
      inputs.push(file);
    }
    for (const input of inputs) {
      const check = spawnSync(process.execPath, [schemaScript, input], { encoding: 'utf8' });
      expect(check.status, check.stdout + check.stderr).toBe(0);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * `docx` with a change record in every revised list level of the relocated
 * part. The comparison writes none there (#2035), but a document may hold
 * them, and accept and reject still resolve them.
 */
async function withLevelRecords(docx: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  let id = 90000;
  zip.file(NUMBERING, (await zip.file(NUMBERING)!.async('string')).replaceAll(
    '<w:ind w:left="2880" w:hanging="720"/>',
    () => `<w:ind w:left="2880" w:hanging="720"/><w:pPrChange w:id="${id++}" w:author="Comparison">` +
      '<w:pPr><w:ind w:left="1800" w:hanging="360"/></w:pPr></w:pPrChange>'));
  return zip.generateAsync({ type: 'nodebuffer' });
}

type Resolution = (doc: DocxDocument) => Promise<unknown>;

const RESOLUTIONS: Array<{ name: string; mode: 'accept' | 'reject'; run: Resolution }> = [
  { name: 'acceptChanges', mode: 'accept', run: (doc) => doc.acceptChanges() },
  { name: 'rejectChanges', mode: 'reject', run: (doc) => doc.rejectChanges() },
  { name: 'acceptAIEdits', mode: 'accept', run: (doc) => doc.acceptAIEdits({ author: 'Comparison' }) },
  { name: 'rejectAIEdits', mode: 'reject', run: (doc) => doc.rejectAIEdits({ author: 'Comparison' }) },
];

describe('comparison and accept/reject on relocated styles and numbering parts', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('comparison records style changes and lists list changes in the relocated parts', async () => {
    const result = await compareDocuments(await build(false), await build(true), { author: 'Comparison' });
    expect(records(await part(result.document, STYLES))).toBeGreaterThan(0);
    expect(await part(result.document, NUMBERING)).toBe(await part(await build(true), NUMBERING));
    const lists = (result.unrepresentedChanges ?? []).filter((change) => change.scope === 'numbering');
    expect(lists.length).toBeGreaterThan(0);
    expect(lists.every((change) => change.numbering?.partPath === NUMBERING)).toBe(true);
    expect(await part(result.document, 'word/styles.xml')).toBeNull();
    expect(await part(result.document, 'word/numbering.xml')).toBeNull();
    await assertSchema(result.document);
  }, 60000);

  for (const resolution of RESOLUTIONS) {
    // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
    // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
    test(`${resolution.name} resolves every record in the relocated parts and writes them back there`, async () => {
      const original = await build(false);
      const revised = await build(true);
      const result = await compareDocuments(original, revised, { author: 'Comparison' });

      const redline = await withLevelRecords(result.document);
      expect(records(await part(redline, NUMBERING))).toBeGreaterThan(0);
      const doc = await DocxDocument.load(redline);
      await resolution.run(doc);
      const out = (await doc.toBuffer({ cleanBookmarks: true })).buffer;

      const styles = await part(out, STYLES);
      const numbering = await part(out, NUMBERING);
      expect(records(styles)).toBe(0);
      expect(records(numbering)).toBe(0);
      expect(await part(out, 'word/styles.xml')).toBeNull();
      expect(await part(out, 'word/numbering.xml')).toBeNull();

      const expected = resolution.mode === 'accept' ? revised : original;
      expect(normalHasBold(styles!)).toBe(normalHasBold((await part(expected, STYLES))!));
      expect(numbering).toContain(resolution.mode === 'accept' ? 'w:left="2880" w:hanging="720"' : 'w:hanging="360"');
      if (resolution.mode === 'reject') expect(numbering).not.toContain('w:left="2880" w:hanging="720"');
      await assertSchema(out);
    }, 60000);
  }
});

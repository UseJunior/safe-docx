/**
 * Round-Trip Tests (Inplace Reconstruction)
 *
 * These tests ensure the inplace reconstructor preserves Word's accept/reject semantics:
 * 1. Accept all changes -> matches revised
 * 2. Reject all changes -> matches original
 */

import { describe, expect, test } from 'vitest';
import { readFile } from 'fs/promises';
import { join, dirname } from 'path';
import JSZip from 'jszip';
import { compareDocuments } from '@usejunior/docx-compare';
import { DocxArchive } from '../shared/docx/DocxArchive.js';
import {
  acceptAllChanges,
  rejectAllChanges,
  extractTextWithParagraphs,
  compareTexts,
} from '@usejunior/docx-compare';


const fixturesPath = join(dirname(import.meta.url.replace('file://', '')), '../testing/fixtures');

const FIXTURES = [
  'simple-word-change',
  'paragraph-insert',
  'paragraph-delete',
  'no-change',
] as const;

describe('Round-Trip Tests - Inplace Reconstruction', () => {
  for (const name of FIXTURES) {
    test(`${name}: accept changes should match revised`, async () => {
      let original: Buffer;
      let revised: Buffer;
      let result: Awaited<ReturnType<typeof compareDocuments>>;
      let acceptedText: string;
      let revisedText: string;

      original = await readFile(join(fixturesPath, name, 'original.docx'));
      revised = await readFile(join(fixturesPath, name, 'revised.docx'));

      {
        result = await compareDocuments(original, revised, {
        });

        const resultArchive = await DocxArchive.load(result.document);
        const resultXml = await resultArchive.getDocumentXml();
        acceptedText = extractTextWithParagraphs(acceptAllChanges(resultXml));

        const revisedArchive = await DocxArchive.load(revised);
        revisedText = extractTextWithParagraphs(await revisedArchive.getDocumentXml());
      }

      expect(compareTexts(revisedText, acceptedText).normalizedIdentical).toBe(true);
    });

    test(`${name}: reject changes should match original`, async () => {
      let original: Buffer;
      let revised: Buffer;
      let result: Awaited<ReturnType<typeof compareDocuments>>;
      let rejectedText: string;
      let originalText: string;

      original = await readFile(join(fixturesPath, name, 'original.docx'));
      revised = await readFile(join(fixturesPath, name, 'revised.docx'));

      {
        result = await compareDocuments(original, revised, {
        });

        const resultArchive = await DocxArchive.load(result.document);
        const resultXml = await resultArchive.getDocumentXml();
        rejectedText = extractTextWithParagraphs(rejectAllChanges(resultXml));

        const originalArchive = await DocxArchive.load(original);
        originalText = extractTextWithParagraphs(await originalArchive.getDocumentXml());
      }

      expect(compareTexts(originalText, rejectedText).normalizedIdentical).toBe(true);
    });
  }
});

test('multiple-changes inplace: deleted text preserves xml:space on whitespace fragments', async () => {
  let original: Buffer;
  let revised: Buffer;
  let resultXml: string;

  original = await readFile(join(fixturesPath, 'multiple-changes', 'original.docx'));
  revised = await readFile(join(fixturesPath, 'multiple-changes', 'revised.docx'));

  {
    const result = await compareDocuments(original, revised, {
    });
    const resultArchive = await DocxArchive.load(result.document);
    resultXml = await resultArchive.getDocumentXml();
  }

  {
    // Parse the result XML and check every w:delText element
    const { DOMParser } = require('@xmldom/xmldom');
    const doc = new DOMParser().parseFromString(resultXml, 'application/xml');
    const delTexts = doc.getElementsByTagName('w:delText');
    for (let i = 0; i < delTexts.length; i++) {
      const el = delTexts[i]!;
      const text = el.textContent ?? '';
      if (/\s/.test(text)) {
        expect(
          el.getAttribute('xml:space'),
          `w:delText with whitespace "${text}" must have xml:space="preserve"`,
        ).toBe('preserve');
      }
    }
    // Sanity check: there should be at least one deleted whitespace fragment
    expect(delTexts.length).toBeGreaterThan(0);
  }
});

test('multiple-changes inplace: produces word-level inline changes, not full paragraph replacement', async () => {
  let original: Buffer;
  let revised: Buffer;
  let result: Awaited<ReturnType<typeof compareDocuments>>;

  original = await readFile(join(fixturesPath, 'multiple-changes', 'original.docx'));
  revised = await readFile(join(fixturesPath, 'multiple-changes', 'revised.docx'));

  result = await compareDocuments(original, revised, {
  });

  expect(result.stats.insertions).toBeLessThanOrEqual(6);
  expect(result.stats.deletions).toBeLessThanOrEqual(6);

  {
    const resultArchive = await DocxArchive.load(result.document);
    const resultXml = await resultArchive.getDocumentXml();
    const acceptedText = extractTextWithParagraphs(acceptAllChanges(resultXml));

    const revisedArchive = await DocxArchive.load(revised);
    const revisedText = extractTextWithParagraphs(await revisedArchive.getDocumentXml());

    expect(compareTexts(revisedText, acceptedText).normalizedIdentical).toBe(true);
  }

  {
    const resultArchive = await DocxArchive.load(result.document);
    const resultXml = await resultArchive.getDocumentXml();
    const rejectedText = extractTextWithParagraphs(rejectAllChanges(resultXml));

    const originalArchive = await DocxArchive.load(original);
    const originalText = extractTextWithParagraphs(await originalArchive.getDocumentXml());

    expect(compareTexts(originalText, rejectedText).normalizedIdentical).toBe(true);
  }
});

test('split-run-boundary-change: reject changes should match original', async () => {
  const makeDocxWithRuns = async (runs: string[]): Promise<Buffer> => {
    const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
    const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      ${runs.map((t) => `<w:r><w:t>${t.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</w:t></w:r>`).join('')}
    </w:p>
    <w:sectPr/>
  </w:body>
</w:document>`;
    const zip = new JSZip();
    zip.file('[Content_Types].xml', contentTypes);
    zip.file('_rels/.rels', rootRels);
    zip.file('word/document.xml', documentXml);
    return (await zip.generateAsync({ type: 'nodebuffer' })) as Buffer;
  };

  let original: Buffer;
  let revised: Buffer;
  let result: Awaited<ReturnType<typeof compareDocuments>>;
  let rejectedText: string;
  let originalText: string;

  original = await makeDocxWithRuns([
    'THIS CONFIDENTIALITY AGREEMENT ("Agreement") is made as of t',
    'he ______ day of _________, 201_',
    ' by and between the parties.',
  ]);
  revised = await makeDocxWithRuns([
    'THIS CONFIDENTIALITY AGREEMENT ("Agreement") is made as of ',
    'January 15, 2025',
    ' by and between the parties.',
  ]);

  {
    result = await compareDocuments(original, revised, {
    });

    const resultArchive = await DocxArchive.load(result.document);
    const resultXml = await resultArchive.getDocumentXml();
    rejectedText = extractTextWithParagraphs(rejectAllChanges(resultXml));

    const originalArchive = await DocxArchive.load(original);
    originalText = extractTextWithParagraphs(await originalArchive.getDocumentXml());
  }

  expect(compareTexts(originalText, rejectedText).normalizedIdentical).toBe(true);
});

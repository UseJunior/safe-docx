import { describe, expect } from 'vitest';
import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseXml } from '@usejunior/docx-core';
import { compareDocuments } from './index.js';
import { testAllure } from './testing/allure-test.js';

const TEST_FEATURE = 'report-definition-change-statistics';
const test = testAllure.epic('Document Comparison').withLabels({ feature: TEST_FEATURE });
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const DATE = new Date('2026-12-06T12:00:00Z');
// Each comparison takes about a second on an idle machine; a shared CI runner can be far slower.
const COMPARISON_TIMEOUT_MS = 30000;
// A Word-saved package with a styles part and nine single-level lists.
const FIXTURE = fileURLToPath(new URL('./testing/fixtures/simple-price-change/original.docx', import.meta.url));

/** Every count that describes the stories, all zero when only definitions differ. */
const ZERO_STORY_STATS = {
  insertions: 0,
  deletions: 0,
  modifications: 0,
  insertedRanges: 0,
  deletedRanges: 0,
  insertedAtoms: 0,
  deletedAtoms: 0,
  modifiedParagraphs: 0,
  formatChanges: 0,
  formatChangeAtoms: 0,
  insertedTableRows: 0,
  deletedTableRows: 0,
  moves: 0,
  movedParagraphs: 0,
  moveFromRanges: 0,
  moveToRanges: 0,
};

/** The fixture with its first paragraph numbered by list 9 and its parts rewritten by `edit`. */
async function build(edit: { styles?: (xml: string) => string; numbering?: (xml: string) => string; body?: (xml: string) => string } = {}): Promise<Buffer> {
  const zip = await JSZip.loadAsync(await readFile(FIXTURE));
  const rewrite = async (part: string, change: ((xml: string) => string) | undefined) => {
    if (change) zip.file(part, change(await zip.file(part)!.async('string')));
  };
  await rewrite('word/document.xml', (xml) => {
    const numbered = xml.replace('<w:body><w:p>', '<w:body><w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="9"/></w:numPr></w:pPr>');
    return edit.body ? edit.body(numbered) : numbered;
  });
  await rewrite('word/styles.xml', edit.styles);
  await rewrite('word/numbering.xml', edit.numbering);
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** `Normal` gains a 14-point font size; the fixture's `Normal` sets no run properties. */
const NORMAL_FONT_SIZE = (xml: string): string => {
  const normal = '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:rsid w:val="00FC693F"/>';
  expect(xml).toContain(normal);
  return xml.replace(normal, `${normal}<w:rPr><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr>`);
};

/** Every list level indented 720 twips moves to 1440 with a 720-twip hanging indent. */
const LEVEL_INDENT = (xml: string): string => {
  expect(xml).toContain('<w:ind w:left="720" w:hanging="360"/>');
  return xml.replaceAll('<w:ind w:left="720" w:hanging="360"/>', '<w:ind w:left="1440" w:hanging="720"/>');
};

/** The property-change records (`w:pPrChange` / `w:rPrChange`) in one part of the redline. */
async function propertyChangeRecords(docx: Buffer, part: string): Promise<number> {
  const root = parseXml(await (await JSZip.loadAsync(docx)).file(part)!.async('string'));
  return root.getElementsByTagNameNS(W, 'pPrChange').length + root.getElementsByTagNameNS(W, 'rPrChange').length;
}

describe('public comparison statistics report definition formatting changes (#1703)', () => {
  test.openspec('A style-only redline reports its style definition changes')(
    'reports a Normal font-size change in styleDefinitionChanges with every story count at zero',
    async () => {
      const original = await build();
      const revised = await build({ styles: NORMAL_FONT_SIZE });
      expect(await propertyChangeRecords(original, 'word/styles.xml')).toBe(0);

      const result = await compareDocuments(original, revised, { date: DATE });
      const records = await propertyChangeRecords(result.document, 'word/styles.xml');

      expect(records).toBe(1);
      expect(result.stats).toEqual({
        atomMetricVersion: 'tagged-token-v1',
        ...ZERO_STORY_STATS,
        styleDefinitionChanges: records,
        numberingLevelChanges: 0,
      });
      expect(result.stats.formatChanges).toBe(0);
    },
    COMPARISON_TIMEOUT_MS,
  );

  test.openspec('A style-only redline reports its style definition changes')(
    'counts one record per changed property container across style definitions and the document defaults',
    async () => {
      const original = await build();
      const revised = await build({
        styles: (xml) => NORMAL_FONT_SIZE(xml)
          .replace('<w:sz w:val="22"/><w:szCs w:val="22"/><w:lang', '<w:sz w:val="24"/><w:szCs w:val="24"/><w:lang')
          .replace('<w:spacing w:after="200" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>', '<w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>'),
      });

      const result = await compareDocuments(original, revised, { date: DATE });
      const records = await propertyChangeRecords(result.document, 'word/styles.xml');

      // Normal's w:rPr, the defaults' w:rPr and the defaults' w:pPr.
      expect(records).toBe(3);
      expect(result.stats).toMatchObject({ ...ZERO_STORY_STATS, styleDefinitionChanges: records, numberingLevelChanges: 0 });
    },
    COMPARISON_TIMEOUT_MS,
  );

  test.openspec('A list-level indent change reports its numbering level changes')(
    'reports a list-level indent change in numberingLevelChanges',
    async () => {
      const original = await build();
      const revised = await build({ numbering: LEVEL_INDENT });
      expect(await propertyChangeRecords(original, 'word/numbering.xml')).toBe(0);

      const result = await compareDocuments(original, revised, { date: DATE });
      const records = await propertyChangeRecords(result.document, 'word/numbering.xml');

      expect(records).toBeGreaterThan(0);
      expect(result.stats).toMatchObject({ ...ZERO_STORY_STATS, numberingLevelChanges: records });
      expect(result.stats.styleDefinitionChanges).toBe(0);
    },
    COMPARISON_TIMEOUT_MS,
  );

  test.openspec('Definition fields are zero without definition changes')(
    'reports zero definition fields for a text edit and an identical pair',
    async () => {
      const original = await build();
      const edited = await build({ body: (xml) => xml.replace('</w:t>', ' amended</w:t>') });
      const textEdit = await compareDocuments(original, edited, { date: DATE });
      expect(textEdit.stats.insertions).toBeGreaterThan(0);
      expect(textEdit.stats).toMatchObject({ styleDefinitionChanges: 0, numberingLevelChanges: 0 });

      const identical = await compareDocuments(original, await build(), { date: DATE });
      expect(identical.stats).toMatchObject({ ...ZERO_STORY_STATS, styleDefinitionChanges: 0, numberingLevelChanges: 0 });
    },
    COMPARISON_TIMEOUT_MS,
  );

  test.openspec('Definition fields are zero without definition changes')(
    'reports zero definition fields and writes no records with format detection off',
    async () => {
      const original = await build();
      const both = await build({ styles: NORMAL_FONT_SIZE, numbering: LEVEL_INDENT });
      const disabled = await compareDocuments(original, both, { date: DATE, ignoreFormatting: true });
      expect(await propertyChangeRecords(disabled.document, 'word/styles.xml')).toBe(0);
      expect(await propertyChangeRecords(disabled.document, 'word/numbering.xml')).toBe(0);
      expect(disabled.stats).toMatchObject({ styleDefinitionChanges: 0, numberingLevelChanges: 0 });
    },
    COMPARISON_TIMEOUT_MS,
  );
});

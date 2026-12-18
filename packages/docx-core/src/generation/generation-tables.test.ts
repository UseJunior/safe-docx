import { describe, expect, test } from 'vitest';
import { DocxDocument } from '../primitives/document.js';
import { readZipText } from '../primitives/zip.js';
import { parseXml } from '../primitives/xml.js';
import { generateDocx } from './compile.js';
import { GenerationSpecError } from './errors.js';
import { checkGeneratedPackage } from './structural-checks.js';
import type { DocumentSpec, TableSpec } from './types.js';

function para(text: string): { kind: 'paragraph'; runs: [{ kind: 'text'; text: string }] } {
  return { kind: 'paragraph', runs: [{ kind: 'text', text }] };
}

function specWith(table: TableSpec): DocumentSpec {
  return {
    meta: { title: 'Generation tables', createdIso: '2026-06-11T00:00:00Z' },
    sections: [{ blocks: [para('Before the table'), table, para('After the table')] }],
  };
}

async function documentDom(spec: DocumentSpec): Promise<Document> {
  const buffer = await generateDocx(spec);
  const xml = await readZipText(buffer, 'word/document.xml');
  expect(xml).not.toBeNull();
  return parseXml(xml!);
}

function elementChildNames(el: Element): string[] {
  const names: string[] = [];
  for (let child = el.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) names.push((child as Element).tagName);
  }
  return names;
}

describe('Traceability: table generation', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.4.48
  // @conformance ECMA-376 edition 5, Part 1 § 17.4.52
  // @conformance ECMA-376 edition 5, Part 1 § 17.4.63
  test(
    'Scenario: a fixed-layout table carries its grid',
    async () => {
      let spec!: DocumentSpec;
      spec = specWith({
        kind: 'table',
        layout: 'fixed',
        columnWidthsTwips: [2880, 6480],
        rows: [{ cells: [{ blocks: [para('Label')] }, { blocks: [para('Value')] }] }],
      });
      expect(spec.sections[0]!.blocks).toHaveLength(3);

      let tbl!: Element;
      {
        const dom = await documentDom(spec);
        tbl = dom.getElementsByTagName('w:tbl').item(0)!;
        expect(tbl).toBeTruthy();
              }

      {
        const tblLayout = tbl.getElementsByTagName('w:tblLayout').item(0)!;
        expect(tblLayout.getAttribute('w:type')).toBe('fixed');
        const gridCols = Array.from(tbl.getElementsByTagName('w:gridCol'));
        expect(gridCols.map((c) => c.getAttribute('w:w'))).toEqual(['2880', '6480']);
        const tblW = tbl.getElementsByTagName('w:tblW').item(0)!;
        expect(tblW.getAttribute('w:w')).toBe('9360');
        expect(tblW.getAttribute('w:type')).toBe('dxa');
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.4.66
  // @conformance ECMA-376 edition 5, Part 1 § 17.4.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.4.83
  // @conformance ECMA-376 edition 5, Part 1 § 17.4.68
  test(
    'Scenario: cell decoration is emitted',
    async () => {
      let spec!: DocumentSpec;
      spec = specWith({
        kind: 'table',
        columnWidthsTwips: [9360],
        rows: [
          {
            cells: [
              {
                borders: { bottom: { style: 'single', sizeEighthPt: 8, colorHex: '1F4E79' } },
                shadingHex: 'D9D9D9',
                vAlign: 'center',
                marginsTwips: { top: 120, left: 240, bottom: 120, right: 240 },
                blocks: [para('Decorated cell')],
              },
            ],
          },
        ],
      });
      expect(spec.sections[0]!.blocks[1]!.kind).toBe('table');

      let tcPr!: Element;
      {
        const dom = await documentDom(spec);
        tcPr = dom.getElementsByTagName('w:tcPr').item(0)!;
        expect(tcPr).toBeTruthy();
              }

      {
        expect(elementChildNames(tcPr)).toEqual(['w:tcW', 'w:tcBorders', 'w:shd', 'w:tcMar', 'w:vAlign']);
        const bottom = tcPr.getElementsByTagName('w:tcBorders').item(0)!.getElementsByTagName('w:bottom').item(0)!;
        expect(bottom.getAttribute('w:val')).toBe('single');
        expect(bottom.getAttribute('w:sz')).toBe('8');
        expect(bottom.getAttribute('w:color')).toBe('1F4E79');
        const shd = tcPr.getElementsByTagName('w:shd').item(0)!;
        expect(shd.getAttribute('w:fill')).toBe('D9D9D9');
        const vAlign = tcPr.getElementsByTagName('w:vAlign').item(0)!;
        expect(vAlign.getAttribute('w:val')).toBe('center');
        const tcMarLeft = tcPr.getElementsByTagName('w:tcMar').item(0)!.getElementsByTagName('w:left').item(0)!;
        expect(tcMarLeft.getAttribute('w:w')).toBe('240');
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.4.84
  test(
    'Scenario: merged cells keep the grid arithmetic consistent',
    async () => {
      let undersizedRow!: DocumentSpec;
      let danglingContinue!: DocumentSpec;
      let merged!: DocumentSpec;
      undersizedRow = specWith({
        kind: 'table',
        columnWidthsTwips: [3120, 3120, 3120],
        rows: [
          { cells: [{ blocks: [para('a')] }, { blocks: [para('b')] }, { blocks: [para('c')] }] },
          { cells: [{ gridSpan: 2, blocks: [para('d')] }] },
        ],
      });
      danglingContinue = specWith({
        kind: 'table',
        columnWidthsTwips: [4680, 4680],
        rows: [
          { cells: [{ blocks: [para('plain')] }, { blocks: [para('plain')] }] },
          { cells: [{ vMerge: 'continue', blocks: [] }, { blocks: [para('e')] }] },
        ],
      });
      merged = specWith({
        kind: 'table',
        columnWidthsTwips: [3120, 3120, 3120],
        rows: [
          { cells: [{ gridSpan: 2, blocks: [para('Spanning head')] }, { vMerge: 'restart', blocks: [para('Tall')] }] },
          { cells: [{ blocks: [para('x')] }, { blocks: [para('y')] }, { vMerge: 'continue', blocks: [] }] },
        ],
      });

      let undersizedError: unknown;
      let danglingError: unknown;
      let mergedDom!: Document;
      undersizedError = await generateDocx(undersizedRow).then(() => null, (err: unknown) => err);
      danglingError = await generateDocx(danglingContinue).then(() => null, (err: unknown) => err);
      mergedDom = await documentDom(merged);

      expect(undersizedError).toBeInstanceOf(GenerationSpecError);
      expect((undersizedError as GenerationSpecError).code).toBe('grid_mismatch');
      expect((undersizedError as GenerationSpecError).path).toBe('/sections/0/blocks/1/rows/1');
      expect(danglingError).toBeInstanceOf(GenerationSpecError);
      expect((danglingError as GenerationSpecError).code).toBe('grid_mismatch');
      expect((danglingError as GenerationSpecError).path).toBe('/sections/0/blocks/1/rows/1/cells/0/vMerge');

      {
        const gridSpan = mergedDom.getElementsByTagName('w:gridSpan').item(0)!;
        expect(gridSpan.getAttribute('w:val')).toBe('2');
        const merges = Array.from(mergedDom.getElementsByTagName('w:vMerge'));
        expect(merges).toHaveLength(2);
        expect(merges[0]!.getAttribute('w:val')).toBe('restart');
        // The continuation is the bare element form Word itself writes.
        expect(merges[1]!.hasAttribute('w:val')).toBe(false);
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.4.65
  test(
    'Scenario: table structural invariants hold',
    async () => {
      let spec!: DocumentSpec;
      spec = {
        meta: { title: 'Trailing table', createdIso: '2026-06-11T00:00:00Z' },
        sections: [
          {
            blocks: [
              para('Only paragraph'),
              {
                kind: 'table',
                columnWidthsTwips: [4680, 4680],
                rows: [
                  {
                    cells: [
                      {
                        blocks: [
                          {
                            kind: 'table',
                            columnWidthsTwips: [4200],
                            rows: [{ cells: [{ blocks: [para('Nested')] }] }],
                          },
                        ],
                      },
                      { blocks: [] },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      };
      expect(spec.sections[0]!.blocks[1]!.kind).toBe('table');

      let buffer!: Buffer;
      let dom!: Document;
      {
        buffer = await generateDocx(spec);
        const xml = await readZipText(buffer, 'word/document.xml');
        dom = parseXml(xml!);
      }

      {
        const cells = Array.from(dom.getElementsByTagName('w:tc'));
        expect(cells.length).toBe(3);
        for (const tc of cells) {
          const names = elementChildNames(tc);
          expect(names[names.length - 1]).toBe('w:p');
        }
      }

      {
        const body = dom.getElementsByTagName('w:body').item(0)!;
        const bodyChildren = elementChildNames(body);
        expect(bodyChildren[bodyChildren.length - 1]).toBe('w:sectPr');
        expect(bodyChildren[bodyChildren.length - 2]).toBe('w:p');
        const structural = await checkGeneratedPackage(buffer);
                expect(structural.issues).toEqual([]);
      }
    },
  );

  test('phase 4 tables artifact loads through the document façade with the grid intact', async () => {
    const artifactSpec: DocumentSpec = {
      meta: { title: 'SDX generation phase 4', author: 'safe-docx tests', createdIso: '2026-06-11T00:00:00Z' },
      sections: [
        {
          blocks: [
            para('Cover terms'),
            {
              kind: 'table',
              columnWidthsTwips: [2880, 6480],
              borders: {
                top: { style: 'single' },
                bottom: { style: 'single' },
                left: { style: 'single' },
                right: { style: 'single' },
                insideH: { style: 'single' },
                insideV: { style: 'single' },
              },
              rows: [
                {
                  header: true,
                  cells: [{ gridSpan: 2, shadingHex: 'D9D9D9', vAlign: 'center', blocks: [para('Key Terms')] }],
                },
                { cells: [{ blocks: [para('Effective Date')] }, { blocks: [para('June 11, 2026')] }] },
                { cells: [{ blocks: [para('Term')] }, { blocks: [para('2 years')] }] },
              ],
            },
          ],
        },
      ],
    };
    const buffer = await generateDocx(artifactSpec);
    const doc = await DocxDocument.load(buffer);
    doc.insertParagraphBookmarks('sdx-gen-phase4');
    const texts = doc.readParagraphs().paragraphs.map((p) => p.text);
    expect(texts.join('\n')).toContain('Effective Date');
    expect(texts.join('\n')).toContain('2 years');
    const { writeIntegrationArtifact } = await import('../integration/output-artifacts.js');
    const outputPath = await writeIntegrationArtifact('generation-phase4-tables.docx', buffer);
    expect(outputPath).toContain('generation-phase4-tables.docx');
  });
});

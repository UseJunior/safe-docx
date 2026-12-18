import { describe, expect, test } from 'vitest';
import { DocxDocument } from '../primitives/document.js';
import {
  computeListLabelForParagraph,
  parseNumberingXml,
  type NumberingCounters,
} from '../primitives/numbering.js';
import { readZipText } from '../primitives/zip.js';
import { parseXml } from '../primitives/xml.js';
import { generateDocx } from './compile.js';
import { checkGeneratedPackage } from './structural-checks.js';
import type { DocumentSpec, NumberingSpec } from './types.js';

function listItem(text: string, numId: string, ilvl: number): DocumentSpec['sections'][number]['blocks'][number] {
  return { kind: 'paragraph', list: { numId, ilvl }, runs: [{ kind: 'text', text }] };
}

/** Article/section/clause: decimal, multi-level decimal, lowerRoman. */
function legalNumbering(): NumberingSpec {
  return {
    numId: 'articles',
    levels: [
      { ilvl: 0, numFmt: 'decimal', lvlText: '%1.', indentTwips: { left: 720, hanging: 360 } },
      { ilvl: 1, numFmt: 'decimal', lvlText: '%1.%2', indentTwips: { left: 1440, hanging: 360 } },
      { ilvl: 2, numFmt: 'lowerRoman', lvlText: '(%3)', indentTwips: { left: 2160, hanging: 360 } },
    ],
  };
}

function nestedListSpec(): DocumentSpec {
  return {
    meta: { title: 'Generation numbering', createdIso: '2026-06-11T00:00:00Z' },
    numbering: [legalNumbering()],
    sections: [
      {
        blocks: [
          listItem('Definitions', 'articles', 0),
          listItem('Confidential Information', 'articles', 1),
          listItem('Exclusions', 'articles', 1),
          listItem('publicly available information', 'articles', 2),
          listItem('Obligations', 'articles', 0),
          listItem('Standard of care', 'articles', 1),
        ],
      },
    ],
  };
}

describe('Traceability: numbering and legal-document recipes', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.16
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.1.19
  test(
    'Scenario: numbering definitions are emitted',
    async () => {
      let buffer!: Buffer;
      buffer = await generateDocx(nestedListSpec());
      expect((await checkGeneratedPackage(buffer)).ok).toBe(true);

      let numberingXml!: string;
      let documentXml!: string;
      numberingXml = (await readZipText(buffer, 'word/numbering.xml'))!;
      documentXml = (await readZipText(buffer, 'word/document.xml'))!;
      expect(numberingXml).toBeTruthy();

      {
        const numberingDoc = parseXml(numberingXml);
        const abstract = numberingDoc.getElementsByTagName('w:abstractNum').item(0)!;
        expect(abstract.getAttribute('w:abstractNumId')).toBe('0');
        expect(abstract.getElementsByTagName('w:lvl')).toHaveLength(3);
        const num = numberingDoc.getElementsByTagName('w:num').item(0)!;
        expect(num.getAttribute('w:numId')).toBe('1');
        expect(num.getElementsByTagName('w:abstractNumId').item(0)!.getAttribute('w:val')).toBe('0');
      }

      {
        const documentDoc = parseXml(documentXml);
        const numPrs = Array.from(documentDoc.getElementsByTagName('w:numPr'));
        expect(numPrs).toHaveLength(6);
        const first = numPrs[0]!;
        expect(first.getElementsByTagName('w:ilvl').item(0)!.getAttribute('w:val')).toBe('0');
        expect(first.getElementsByTagName('w:numId').item(0)!.getAttribute('w:val')).toBe('1');
        expect(numPrs[3]!.getElementsByTagName('w:ilvl').item(0)!.getAttribute('w:val')).toBe('2');
      }
    },
  );

  test(
    'Scenario: generated labels match the read-side computation',
    async () => {
      let buffer!: Buffer;
      buffer = await generateDocx(nestedListSpec());
      expect(buffer.length).toBeGreaterThan(0);

      let labels!: string[];
      {
        const doc = await DocxDocument.load(buffer);
        const numberingXml = (await readZipText(buffer, 'word/numbering.xml'))!;
        const model = parseNumberingXml(parseXml(numberingXml));
        const documentDoc = doc.getDocumentXmlClone();
        const counters: NumberingCounters = new Map();
        labels = [];
        for (const numPr of Array.from(documentDoc.getElementsByTagName('w:numPr'))) {
          const ilvl = Number(numPr.getElementsByTagName('w:ilvl').item(0)!.getAttribute('w:val'));
          const numId = numPr.getElementsByTagName('w:numId').item(0)!.getAttribute('w:val')!;
          labels.push(computeListLabelForParagraph(model, counters, { numId, ilvl }));
        }
              }

      expect(labels).toEqual(['1.', '1.1', '1.2', '(i)', '2.', '2.1']);
      expect(new Set(labels).size).toBe(labels.length);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.9.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.11
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.25
  test(
    'Scenario: bullet and ordinal formats are both supported',
    async () => {
      let spec!: DocumentSpec;
      spec = {
        numbering: [
          {
            numId: 'mixed',
            levels: [
              { ilvl: 0, numFmt: 'bullet', lvlText: '•', suff: 'tab', runProps: { font: 'Symbol' } },
              { ilvl: 1, numFmt: 'decimal', start: 3, lvlText: '%2)' },
              { ilvl: 2, numFmt: 'upperRoman', lvlText: '%3.' },
            ],
          },
        ],
        sections: [
          {
            blocks: [
              listItem('bullet item', 'mixed', 0),
              listItem('decimal item', 'mixed', 1),
              listItem('roman item', 'mixed', 2),
            ],
          },
        ],
      };
      expect(spec.numbering![0]!.levels).toHaveLength(3);

      let levels!: Element[];
      {
        const buffer = await generateDocx(spec);
        const numberingXml = (await readZipText(buffer, 'word/numbering.xml'))!;
                levels = Array.from(parseXml(numberingXml).getElementsByTagName('w:lvl'));
        expect(levels).toHaveLength(3);
      }

      {
        const fmt = (lvl: Element) => lvl.getElementsByTagName('w:numFmt').item(0)!.getAttribute('w:val');
        const text = (lvl: Element) => lvl.getElementsByTagName('w:lvlText').item(0)!.getAttribute('w:val');
        expect(levels.map(fmt)).toEqual(['bullet', 'decimal', 'upperRoman']);
        expect(levels.map(text)).toEqual(['•', '%2)', '%3.']);
        expect(levels[1]!.getElementsByTagName('w:start').item(0)!.getAttribute('w:val')).toBe('3');
        expect(levels[0]!.getElementsByTagName('w:rFonts').item(0)!.getAttribute('w:ascii')).toBe('Symbol');
      }
    },
  );

  test('phase 5 numbering artifact loads through the document façade with labels intact', async () => {
    const spec: DocumentSpec = {
      meta: { title: 'SDX generation phase 5', author: 'safe-docx tests', createdIso: '2026-06-11T00:00:00Z' },
      numbering: [legalNumbering()],
      sections: [
        {
          blocks: [
            listItem('Definitions', 'articles', 0),
            listItem('Confidential Information means non-public information.', 'articles', 1),
            listItem('Obligations', 'articles', 0),
            { kind: 'paragraph', runs: [{ kind: 'text', text: 'IN WITNESS WHEREOF, the parties execute this Agreement.' }] },
          ],
        },
      ],
    };
    const buffer = await generateDocx(spec);
    const doc = await DocxDocument.load(buffer);
    doc.insertParagraphBookmarks('sdx-gen-phase5');
    const texts = doc.readParagraphs().paragraphs.map((p) => p.text);
    expect(texts.join('\n')).toContain('Definitions');
    expect(texts.join('\n')).toContain('Obligations');
    const { writeIntegrationArtifact } = await import('../integration/output-artifacts.js');
    const outputPath = await writeIntegrationArtifact('generation-phase5-numbering.docx', buffer);
    expect(outputPath).toContain('generation-phase5-numbering.docx');
  });
});

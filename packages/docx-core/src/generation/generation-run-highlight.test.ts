import { describe, expect, test } from 'vitest';
import { DocxDocument } from '../primitives/document.js';
import { childElements, getDirectChildrenByName } from '../primitives/dom-helpers.js';
import { OOXML } from '../primitives/namespaces.js';
import { parseXml } from '../primitives/xml.js';
import { readZipText } from '../primitives/zip.js';
import { generateDocx } from './compile.js';
import { checkGeneratedPackage } from './structural-checks.js';
import type { DocumentSpec, HighlightColor } from './types.js';

async function loadDocumentXml(buffer: Buffer): Promise<{ xml: string; dom: Document }> {
  const xml = await readZipText(buffer, 'word/document.xml');
  expect(xml, 'word/document.xml missing from package').not.toBeNull();
  return { xml: xml!, dom: parseXml(xml!) };
}

function wChildNames(el: Element): string[] {
  return childElements(el)
    .filter((child) => child.namespaceURI === OOXML.W_NS)
    .map((child) => child.localName);
}

function highlightValues(dom: Document): string[] {
  return Array.from(dom.getElementsByTagName('w:highlight')).map((el) => el.getAttribute('w:val') ?? '');
}

function runHighlightSpec(): DocumentSpec {
  return {
    sections: [
      {
        blocks: [
          {
            kind: 'paragraph',
            runs: [
              {
                kind: 'text',
                text: '{employer_name}',
                colorHex: '1F4E79',
                sizePt: 12,
                highlight: 'yellow',
                underline: 'single',
              },
              { kind: 'text', text: ' cleared', highlight: 'none' },
            ],
          },
        ],
      },
    ],
  };
}

describe('Traceability: run highlight generation', () => {
  test(
    'Scenario: highlighted runs emit ordered highlight properties',
    async () => {
      let buffer!: Buffer;
      buffer = await generateDocx(runHighlightSpec());

      let documentXml!: string;
      let documentDoc!: Document;
      let firstRPr!: Element;
      {
        ({ xml: documentXml, dom: documentDoc } = await loadDocumentXml(buffer));
                const firstRun = documentDoc.getElementsByTagName('w:r').item(0)!;
        firstRPr = getDirectChildrenByName(firstRun, 'rPr')[0]!;
        expect(firstRPr).toBeTruthy();
      }

      expect(documentXml).toContain('<w:highlight w:val="yellow"/>');
      expect(highlightValues(documentDoc)).toEqual(['yellow', 'none']);

      {
        const names = wChildNames(firstRPr);
                expect(names).toEqual(['color', 'sz', 'szCs', 'highlight', 'u']);
      }

      {
        const structural = await checkGeneratedPackage(buffer);
                expect(structural.issues).toEqual([]);
        expect(parseXml(documentXml).getElementsByTagName('w:highlight')).toHaveLength(2);
      }

      {
        const loaded = await DocxDocument.load(buffer);
        const saved = await loaded.toBuffer();
        const { dom: savedDoc } = await loadDocumentXml(saved.buffer);
        expect(highlightValues(savedDoc)).toEqual(['yellow', 'none']);
      }

      {
        const invalidSpec: DocumentSpec = {
          sections: [
            {
              blocks: [
                {
                  kind: 'paragraph',
                  // Simulate a JSON/JS caller bypassing the closed union at runtime.
                  runs: [{ kind: 'text', text: 'x', highlight: 'notAHighlight' as HighlightColor }],
                },
              ],
            },
          ],
        };
        await expect(generateDocx(invalidSpec)).rejects.toThrow(/highlight must be one of/);
      }
    },
  );
});

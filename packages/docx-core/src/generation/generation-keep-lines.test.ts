import { describe, expect, test } from 'vitest';
import { childElements, getDirectChildrenByName } from '../primitives/dom-helpers.js';
import { parseXml } from '../primitives/xml.js';
import { readZipText } from '../primitives/zip.js';
import { generateDocx } from './compile.js';
import { checkGeneratedPackage } from './structural-checks.js';
import type { DocumentSpec } from './types.js';

function specWithKeepLines(): DocumentSpec {
  return {
    meta: { title: 'Keep lines', createdIso: '2026-06-15T00:00:00Z' },
    styles: [
      {
        styleId: 'SignerBlock',
        name: 'Signer Block',
        type: 'paragraph',
        basedOn: 'Normal',
        paragraph: { keepLines: true },
      },
    ],
    sections: [
      {
        blocks: [
          // keepNext + keepLines together: lets us assert both emit and their order.
          { kind: 'paragraph', keepNext: true, keepLines: true, runs: [{ kind: 'text', text: 'Kept together' }] },
          // No keep* flags: must emit no w:keepLines.
          { kind: 'paragraph', runs: [{ kind: 'text', text: 'Free to break' }] },
        ],
      },
    ],
  };
}

async function generatePackage(spec: DocumentSpec): Promise<Buffer> {
  const buffer = await generateDocx(spec);
  const structural = await checkGeneratedPackage(buffer);
  expect(structural.issues).toEqual([]);
  return buffer;
}

describe('Traceability: paragraph keep-lines pagination', () => {
  test(
    'Scenario: keepLines emits w:keepLines after w:keepNext and is absent when unset',
    async () => {
      let spec!: DocumentSpec;
      spec = specWithKeepLines();
              expect(spec.sections[0]!.blocks[0]!.kind).toBe('paragraph');

      let documentDom!: Document;
      let stylesDom!: Document;
      {
        const buffer = await generatePackage(spec);
        const documentXml = (await readZipText(buffer, 'word/document.xml'))!;
        const stylesXml = (await readZipText(buffer, 'word/styles.xml'))!;
                        documentDom = parseXml(documentXml);
        stylesDom = parseXml(stylesXml);
      }

      {
        const firstPPr = documentDom.getElementsByTagName('w:pPr').item(0)!;
        const order = childElements(firstPPr).map((el) => el.localName ?? el.nodeName.replace(/^w:/, ''));
        expect(order).toContain('keepNext');
        expect(order).toContain('keepLines');
        expect(order.indexOf('keepLines')).toBe(order.indexOf('keepNext') + 1);
      }

      expect(documentDom.getElementsByTagName('w:keepLines')).toHaveLength(1);

      {
        const styleEls = Array.from(stylesDom.getElementsByTagName('w:style'));
        const signer = styleEls.find((el) => el.getAttribute('w:styleId') === 'SignerBlock');
        expect(signer, 'SignerBlock style missing').toBeTruthy();
        const pPr = getDirectChildrenByName(signer!, 'pPr')[0];
        expect(pPr, 'style pPr missing').toBeTruthy();
        expect(getDirectChildrenByName(pPr!, 'keepLines')).toHaveLength(1);
      }
    },
  );
});

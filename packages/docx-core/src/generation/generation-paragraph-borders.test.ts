import { describe, expect, test } from 'vitest';
import { DocxDocument } from '../primitives/document.js';
import { getDirectChildrenByName } from '../primitives/dom-helpers.js';
import { readZipText } from '../primitives/zip.js';
import { parseXml } from '../primitives/xml.js';
import { generateDocx } from './compile.js';
import { checkGeneratedPackage } from './structural-checks.js';
import type { DocumentSpec } from './types.js';

function borderedHeaderSpec(): DocumentSpec {
  return {
    sections: [{
      headers: {
        default: {
          blocks: [{
            kind: 'paragraph',
            borders: { bottom: { style: 'single', sizeEighthPt: 8, colorHex: '2F75B5' } },
            runs: [{ kind: 'text', text: 'CONFIDENTIAL' }],
          }],
        },
      },
      blocks: [{ kind: 'paragraph', runs: [{ kind: 'text', text: 'Body' }] }],
    }],
  };
}

/**
 * A body paragraph that exercises every supported edge plus the three default
 * behaviours: `left` omits size (→ w:sz="4"), `right` uses the `none` style
 * (→ w:sz="0"), and `between` omits color (→ w:color="auto"). Because the edge
 * lives in the body, its `w:pBdr` lands in `word/document.xml` — the only part
 * the emitted-document schema gate validates.
 */
function bodyAllEdgesSpec(): DocumentSpec {
  return {
    sections: [{
      blocks: [{
        kind: 'paragraph',
        borders: {
          top: { style: 'single', sizeEighthPt: 8, colorHex: '2F75B5' },
          left: { style: 'single', colorHex: '2F75B5' },
          bottom: { style: 'double', sizeEighthPt: 12, colorHex: 'FF0000' },
          right: { style: 'none' },
          between: { style: 'single', sizeEighthPt: 6 },
        },
        runs: [{ kind: 'text', text: 'Bordered body paragraph' }],
      }],
    }],
  };
}

async function readBottomBorder(buffer: Buffer): Promise<Element> {
  const headerXml = await readZipText(buffer, 'word/header1.xml');
  expect(headerXml).not.toBeNull();
  const header = parseXml(headerXml!);
  const paragraph = header.getElementsByTagName('w:p').item(0)!;
  const pPr = getDirectChildrenByName(paragraph, 'pPr')[0]!;
  const pBdr = getDirectChildrenByName(pPr, 'pBdr')[0]!;
  return getDirectChildrenByName(pBdr, 'bottom')[0]!;
}

async function readBodyPBdr(buffer: Buffer): Promise<Element> {
  const documentXml = await readZipText(buffer, 'word/document.xml');
  expect(documentXml).not.toBeNull();
  const doc = parseXml(documentXml!);
  const paragraph = doc.getElementsByTagName('w:p').item(0)!;
  const pPr = getDirectChildrenByName(paragraph, 'pPr')[0]!;
  return getDirectChildrenByName(pPr, 'pBdr')[0]!;
}

describe('Paragraph border generation', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.1.24
  test(
    'Scenario: a paragraph border survives document workflows',
    async () => {
      let generated!: Buffer;
      generated = await generateDocx(borderedHeaderSpec());
      expect((await checkGeneratedPackage(generated)).ok).toBe(true);

      let saved!: Buffer;
      {
        const loaded = await DocxDocument.load(generated);
        saved = (await loaded.toBuffer()).buffer;
      }

      {
        for (const buffer of [generated, saved]) {
          const bottom = await readBottomBorder(buffer);
          expect(bottom.getAttribute('w:val')).toBe('single');
          expect(bottom.getAttribute('w:sz')).toBe('8');
          expect(bottom.getAttribute('w:space')).toBe('0');
          expect(bottom.getAttribute('w:color')).toBe('2F75B5');
        }
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.1.24
  test(
    'Scenario: all paragraph border edges emit in schema order with defaults',
    async () => {
      let pBdr!: Element;
      {
        const generated = await generateDocx(bodyAllEdgesSpec());
        expect((await checkGeneratedPackage(generated)).ok).toBe(true);
        pBdr = await readBodyPBdr(generated);
      }


      {
        const edgeElements = Array.from(pBdr.children) as Element[];
        const edges = edgeElements.map((el) => el.localName ?? el.nodeName.replace(/^w:/, ''));
        expect(edges).toEqual(['top', 'left', 'bottom', 'right', 'between']);

        // left omits size → default w:sz="4"; omits nothing else it declares.
        const left = getDirectChildrenByName(pBdr, 'left')[0]!;
        expect(left.getAttribute('w:sz')).toBe('4');
        expect(left.getAttribute('w:color')).toBe('2F75B5');

        // right uses the `none` style → w:sz="0" and default w:color="auto".
        const right = getDirectChildrenByName(pBdr, 'right')[0]!;
        expect(right.getAttribute('w:val')).toBe('none');
        expect(right.getAttribute('w:sz')).toBe('0');
        expect(right.getAttribute('w:color')).toBe('auto');

        // between omits color → default w:color="auto"; every edge carries w:space="0".
        const between = getDirectChildrenByName(pBdr, 'between')[0]!;
        expect(between.getAttribute('w:sz')).toBe('6');
        expect(between.getAttribute('w:color')).toBe('auto');
        for (const edge of edgeElements) {
          expect(edge.getAttribute('w:space')).toBe('0');
        }
      }
    },
  );
});

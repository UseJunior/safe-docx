import { describe, expect, test } from 'vitest';
import { childElements } from '../primitives/dom-helpers.js';
import { parseXml } from '../primitives/xml.js';
import { readZipText } from '../primitives/zip.js';
import { generateDocx } from './compile.js';
import { GenerationSpecError } from './errors.js';
import { checkGeneratedPackage } from './structural-checks.js';
import type { DocumentSpec, NumberingSpec } from './types.js';

/** One numbering definition whose levels opt into right/center and omit (default left). */
function justificationNumbering(): NumberingSpec {
  return {
    numId: 'clauses',
    levels: [
      { ilvl: 0, numFmt: 'decimal', lvlText: '%1.', lvlJc: 'right', indentTwips: { left: 720, hanging: 360 } },
      { ilvl: 1, numFmt: 'decimal', lvlText: '%1.%2', lvlJc: 'center', indentTwips: { left: 1440, hanging: 360 } },
      { ilvl: 2, numFmt: 'lowerRoman', lvlText: '(%3)', indentTwips: { left: 2160, hanging: 360 } },
    ],
  };
}

function justificationSpec(): DocumentSpec {
  return {
    meta: { title: 'Numbering level justification', createdIso: '2026-06-16T00:00:00Z' },
    numbering: [justificationNumbering()],
    sections: [
      {
        blocks: [
          { kind: 'paragraph', list: { numId: 'clauses', ilvl: 0 }, runs: [{ kind: 'text', text: 'Definitions' }] },
          { kind: 'paragraph', list: { numId: 'clauses', ilvl: 1 }, runs: [{ kind: 'text', text: 'Confidential Information' }] },
          { kind: 'paragraph', list: { numId: 'clauses', ilvl: 2 }, runs: [{ kind: 'text', text: 'public information' }] },
        ],
      },
    ],
  };
}

describe('Traceability: numbering level justification', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.7
  test(
    'Scenario: level justification is authorable',
    async () => {
      let buffer!: Buffer;
      let generatedBytes!: Buffer;
      buffer = await generateDocx(justificationSpec());
      generatedBytes = Buffer.from(buffer);
      expect((await checkGeneratedPackage(buffer)).ok).toBe(true);

      let levels!: Element[];
      {
        const numberingXml = (await readZipText(buffer, 'word/numbering.xml'))!;
        expect(numberingXml).toBeTruthy();
                const abstract = parseXml(numberingXml).getElementsByTagName('w:abstractNum').item(0)!;
        levels = Array.from(abstract.getElementsByTagName('w:lvl'));
        expect(levels).toHaveLength(3);
      }

      {
        const lvlJc = (lvl: Element) => lvl.getElementsByTagName('w:lvlJc').item(0)!.getAttribute('w:val');
        expect(lvlJc(levels[0]!)).toBe('right');
        expect(lvlJc(levels[1]!)).toBe('center');
        expect(lvlJc(levels[2]!)).toBe('left');
      }

      {
        const names = childElements(levels[0]!).map((el) => el.tagName);
        expect(names.indexOf('w:lvlJc')).toBe(names.indexOf('w:lvlText') + 1);
        expect(names.indexOf('w:lvlJc')).toBeLessThan(names.indexOf('w:pPr'));
      }

      {
        const second = await generateDocx(justificationSpec());
        expect(second.equals(generatedBytes)).toBe(true);
      }

      let rejection!: unknown;
      {
        const invalidSpec: DocumentSpec = {
          meta: { title: 'Invalid', createdIso: '2026-06-16T00:00:00Z' },
          numbering: [
            {
              numId: 'bad',
              // Bypass the type to simulate a JSON/JS caller supplying a bad value.
              levels: [{ ilvl: 0, numFmt: 'decimal', lvlText: '%1.', lvlJc: 'justify' as never }],
            },
          ],
          sections: [{ blocks: [{ kind: 'paragraph', list: { numId: 'bad', ilvl: 0 }, runs: [{ kind: 'text', text: 'x' }] }] }],
        };
        rejection = await generateDocx(invalidSpec).then(
          () => null,
          (err: unknown) => err,
        );
        expect(rejection).toBeInstanceOf(GenerationSpecError);
        const specError = rejection as GenerationSpecError;
        expect(specError.code).toBe('invalid_value');
        expect(specError.path).toBe('/numbering/0/levels/0/lvlJc');
        expect(specError.message).toMatch(/outside the ST_Jc schema domain/);
      }
    },
  );
});

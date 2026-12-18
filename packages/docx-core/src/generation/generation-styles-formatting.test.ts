import { describe, expect, test } from 'vitest';
import { DocxDocument } from '../primitives/document.js';
// Imported from the package entry point deliberately: these two are public
// surface (issue #684) and this import breaks if they fall off the barrel.
import { parseStylesXml, extractEffectiveRunFormatting } from '../index.js';
import { getDirectChildrenByName, childElements } from '../primitives/dom-helpers.js';
import { readZipText } from '../primitives/zip.js';
import { parseXml } from '../primitives/xml.js';
import { OOXML } from '../primitives/namespaces.js';
import { generateDocx } from './compile.js';
import { buildRunPropsElement } from './emit/properties.js';
import { GenerationSpecError } from './errors.js';
import { checkGeneratedPackage } from './structural-checks.js';
import type { DocumentSpec, HighlightColor } from './types.js';

function styledSpec(): DocumentSpec {
  return {
    meta: { title: 'Styled generation', createdIso: '2026-06-10T00:00:00Z' },
    styles: [
      {
        styleId: 'SectionHeading',
        name: 'Section Heading',
        type: 'paragraph',
        basedOn: 'Normal',
        next: 'Normal',
        paragraph: { alignment: 'center', spacing: { beforeTwips: 240, afterTwips: 120 }, keepNext: true },
        run: { bold: true, sizePt: 14, font: 'Georgia' },
      },
    ],
    sections: [
      {
        blocks: [
          { kind: 'paragraph', styleId: 'SectionHeading', runs: [{ kind: 'text', text: 'ARTICLE I — DEFINITIONS' }] },
          {
            kind: 'paragraph',
            alignment: 'justify',
            borders: { bottom: { style: 'single', sizeEighthPt: 8, colorHex: '2F75B5' } },
            spacing: { beforeTwips: 0, afterTwips: 200, lineTwips: 276, lineRule: 'auto' },
            indent: { leftTwips: 720, hangingTwips: 360 },
            tabs: [{ posTwips: 4320, align: 'center', leader: 'dot' }],
            runs: [
              { kind: 'text', text: 'Confidential Information', bold: true, italic: true },
              { kind: 'text', text: ' means information disclosed by either party, marked ' },
              { kind: 'text', text: 'confidential', underline: 'single', colorHex: 'C00000', font: 'Georgia', sizePt: 11.5 },
              { kind: 'text', text: '.' },
            ],
          },
        ],
      },
    ],
  };
}

async function loadPart(buffer: Buffer, part: string): Promise<Document> {
  const xml = await readZipText(buffer, part);
  expect(xml, `${part} missing from package`).not.toBeNull();
  return parseXml(xml!);
}

function wChildNames(el: Element): string[] {
  return childElements(el).filter((c) => c.namespaceURI === OOXML.W_NS).map((c) => c.localName);
}

describe('Traceability: styles and run/paragraph formatting emission', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.43
  test(
    'emits character width in run properties and rejects out-of-range widths',
    async () => {
      const spec = (characterScalePercent: number): DocumentSpec => ({
        sections: [{ blocks: [{ kind: 'paragraph', runs: [
          { kind: 'text', text: 'Condensed', colorHex: 'FFFFFF', characterScalePercent, sizePt: 1 },
        ] }] }],
      });
      const buffer = Buffer.from(await generateDocx(spec(20)));
      const document = await loadPart(buffer, 'word/document.xml');
      const runProps = document.getElementsByTagNameNS(OOXML.W_NS, 'rPr').item(0)!;
      expect(wChildNames(runProps)).toEqual(['color', 'w', 'sz', 'szCs']);
      expect(getDirectChildrenByName(runProps, 'w')[0]!.getAttributeNS(OOXML.W_NS, 'val')).toBe('20');

      for (const scale of [0, 601, 1.5]) {
        await expect(generateDocx(spec(scale))).rejects.toMatchObject({
          code: 'invalid_value',
          path: '/sections/0/blocks/0/runs/0/characterScalePercent',
        });
      }
    },
  );

  test(
    'Scenario: dangling references are rejected before emission',
    async () => {
      let spec!: DocumentSpec;
      let listSpec!: DocumentSpec;
      spec = styledSpec();
      spec.sections[0]!.blocks.push({ kind: 'paragraph', styleId: 'GhostStyle', runs: [{ kind: 'text', text: 'x' }] });
      listSpec = {
        sections: [
          { blocks: [{ kind: 'paragraph', list: { numId: 'ghostList', ilvl: 0 }, runs: [{ kind: 'text', text: 'x' }] }] },
        ],
      };

      let error: unknown;
      let numberingError: unknown;
      error = await generateDocx(spec).then(
        () => null,
        (err: unknown) => err,
      );
      numberingError = await generateDocx(listSpec).then(
        () => null,
        (err: unknown) => err,
      );

      {
        expect(error).toBeInstanceOf(GenerationSpecError);
        const specError = error as GenerationSpecError;
        expect(specError.code).toBe('dangling_style_reference');
        expect(specError.path).toBe('/sections/0/blocks/2/styleId');
        expect(specError.message).toContain('GhostStyle');
        expect(numberingError).toBeInstanceOf(GenerationSpecError);
        const numError = numberingError as GenerationSpecError;
        expect(numError.code).toBe('dangling_numbering_reference');
        expect(numError.path).toBe('/sections/0/blocks/0/list/numId');
              }
    },
  );

  test('StyleSpec paragraph properties use the same runtime validation as authored paragraphs', async () => {
    const cases: Array<[string, (paragraph: NonNullable<NonNullable<DocumentSpec['styles']>[number]['paragraph']>) => void]> = [
      ['alignment', (paragraph) => { paragraph.alignment = 'distributed' as never; }],
      ['borders/bottom/colorHex', (paragraph) => { paragraph.borders = { bottom: { style: 'single', colorHex: '#blue' } }; }],
      ['spacing/beforeTwips', (paragraph) => { paragraph.spacing = { beforeTwips: -1 }; }],
      ['tabs/0/posTwips', (paragraph) => { paragraph.tabs = [{ posTwips: -1, align: 'left' }]; }],
      ['indent/firstLineTwips', (paragraph) => { paragraph.indent = { firstLineTwips: -1 }; }],
      ['indent', (paragraph) => { paragraph.indent = { firstLineTwips: 120, hangingTwips: 120 }; }],
    ];

    for (const [suffix, mutate] of cases) {
      const spec = styledSpec();
      const paragraph = spec.styles![0]!.paragraph!;
      mutate(paragraph);
      await expect(generateDocx(spec)).rejects.toMatchObject({
        code: 'invalid_value',
        path: `/styles/0/paragraph/${suffix}`,
      });
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.5.1
  test(
    'Scenario: declared styles are emitted into the style table',
    async () => {
      let buffer!: Buffer;
      buffer = await generateDocx(styledSpec());
      expect((await checkGeneratedPackage(buffer)).ok).toBe(true);

      let stylesDoc!: Document;
      stylesDoc = await loadPart(buffer, 'word/styles.xml');

      {
        const model = parseStylesXml(stylesDoc);
        expect(model.byId.has('Normal')).toBe(true);
        const declared = model.byId.get('SectionHeading');
        expect(declared?.basedOn).toBe('Normal');
        expect(stylesDoc.getElementsByTagName('w:docDefaults')).toHaveLength(1);
      }

      {
        const documentDoc = await loadPart(buffer, 'word/document.xml');
        const firstParagraph = documentDoc.getElementsByTagName('w:p').item(0)!;
        const pStyle = firstParagraph.getElementsByTagName('w:pStyle').item(0);
        expect(pStyle?.getAttribute('w:val')).toBe('SectionHeading');
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.28
  test(
    'Scenario: run properties are emitted at most once',
    async () => {
      let buffer!: Buffer;
      {
        const spec = styledSpec();
        spec.sections[0]!.blocks = [
          {
            kind: 'paragraph',
            runs: [{ kind: 'text', text: 'kitchen sink', bold: true, italic: true, underline: 'single', colorHex: '1F4E79', font: 'Georgia', sizePt: 12 }],
          },
        ];
        buffer = await generateDocx(spec);
      }

      let rPr!: Element;
      let documentDoc!: Document;
      documentDoc = await loadPart(buffer, 'word/document.xml');
      rPr = documentDoc.getElementsByTagName('w:rPr').item(0)!;
      expect(rPr).toBeTruthy();

      {
        const names = wChildNames(rPr);
                expect(names).toEqual(['rFonts', 'b', 'bCs', 'i', 'iCs', 'color', 'sz', 'szCs', 'u']);
        expect(new Set(names).size).toBe(names.length);
        expect(getDirectChildrenByName(rPr, 'rFonts')[0]!.getAttribute('w:ascii')).toBe('Georgia');
        expect(getDirectChildrenByName(rPr, 'rFonts')[0]!.getAttribute('w:hAnsi')).toBe('Georgia');
        expect(getDirectChildrenByName(rPr, 'rFonts')[0]!.getAttribute('w:cs')).toBe('Georgia');
        expect(getDirectChildrenByName(rPr, 'color')[0]!.getAttribute('w:val')).toBe('1F4E79');
        expect(getDirectChildrenByName(rPr, 'sz')[0]!.getAttribute('w:val')).toBe('24');
        expect(getDirectChildrenByName(rPr, 'szCs')[0]!.getAttribute('w:val')).toBe('24');
        expect(getDirectChildrenByName(rPr, 'u')[0]!.getAttribute('w:val')).toBe('single');
      }

      {
        const run = documentDoc.getElementsByTagName('w:r').item(0)!;
        const stylesDoc = await loadPart(buffer, 'word/styles.xml');
        const formatting = extractEffectiveRunFormatting({
          run,
          paragraphPPr: null,
          paragraphStyleId: null,
          styles: parseStylesXml(stylesDoc),
        });
        expect(formatting).toMatchObject({
          bold: true,
          italic: true,
          underline: true,
          colorHex: '1F4E79',
          fontName: 'Georgia',
          fontSizePt: 12,
        });
      }

      {
        const loaded = await DocxDocument.load(buffer);
        const saved = await loaded.toBuffer();
        const savedDocument = await loadPart(saved.buffer, 'word/document.xml');
        const savedRPr = savedDocument.getElementsByTagNameNS(OOXML.W_NS, 'rPr').item(0)!;
        expect(wChildNames(savedRPr)).toEqual(wChildNames(rPr));
        expect(savedRPr.toString()).toBe(rPr.toString());
      }

      {
        const malformed: DocumentSpec = {
          sections: [{ blocks: [{ kind: 'paragraph', runs: [{ kind: 'text', text: 'x', colorHex: '#red', sizePt: 0, highlight: 'glow' as HighlightColor }] }] }],
        };
        await expect(generateDocx(malformed)).rejects.toMatchObject({
          code: 'invalid_value',
          path: '/sections/0/blocks/0/runs/0/colorHex',
        });
        const invalidUnderline = styledSpec();
        (invalidUnderline.sections[0]!.blocks[0] as any).runs = [{ kind: 'text', text: 'x', underline: 'zigzag' }];
        await expect(generateDocx(invalidUnderline)).rejects.toMatchObject({ code: 'invalid_value', path: '/sections/0/blocks/0/runs/0/underline' });
      }

      {
        const host = parseXml(`<x:root xmlns:x="urn:test" xmlns:q="${OOXML.W_NS}"/>`);
        const live = buildRunPropsElement(host, { font: 'Georgia', underline: 'single' })!;
        const font = getDirectChildrenByName(live, 'rFonts')[0]!;
        const underline = getDirectChildrenByName(live, 'u')[0]!;
        expect(font.getAttributeNodeNS(OOXML.W_NS, 'ascii')?.value).toBe('Georgia');
        expect(underline.getAttributeNodeNS(OOXML.W_NS, 'val')?.value).toBe('single');
        const reparsed = parseXml(live.toString()).documentElement;
        expect(getDirectChildrenByName(reparsed, 'u')[0]!.getAttributeNS(OOXML.W_NS, 'val')).toBe('single');
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.1.26
  test(
    'Scenario: paragraph properties are emitted in schema order',
    async () => {
      let buffer!: Buffer;
      buffer = await generateDocx(styledSpec());

      let pPr!: Element;
      {
        const documentDoc = await loadPart(buffer, 'word/document.xml');
        const paragraph = documentDoc.getElementsByTagName('w:p').item(1)!;
        pPr = getDirectChildrenByName(paragraph, 'pPr')[0]!;
        expect(pPr).toBeTruthy();
      }

      {
        const names = wChildNames(pPr);
                expect(names).toEqual(['pBdr', 'tabs', 'spacing', 'ind', 'jc']);
        const pBdr = getDirectChildrenByName(pPr, 'pBdr')[0]!;
        const bottom = getDirectChildrenByName(pBdr, 'bottom')[0]!;
        expect(bottom.getAttribute('w:val')).toBe('single');
        expect(bottom.getAttribute('w:sz')).toBe('8');
        expect(bottom.getAttribute('w:space')).toBe('0');
        expect(bottom.getAttribute('w:color')).toBe('2F75B5');
        const jc = pPr.getElementsByTagName('w:jc').item(0)!;
        expect(jc.getAttribute('w:val')).toBe('both');
        const tab = pPr.getElementsByTagName('w:tab').item(0)!;
        expect(tab.getAttribute('w:pos')).toBe('4320');
        expect(tab.getAttribute('w:leader')).toBe('dot');
        const spacing = getDirectChildrenByName(pPr, 'spacing')[0]!;
        expect(spacing.getAttribute('w:before')).toBe('0');
        expect(spacing.getAttribute('w:after')).toBe('200');
        expect(spacing.getAttribute('w:line')).toBe('276');
        expect(spacing.getAttribute('w:lineRule')).toBe('auto');
        const ind = getDirectChildrenByName(pPr, 'ind')[0]!;
        expect(ind.getAttribute('w:left')).toBe('720');
        expect(ind.getAttribute('w:hanging')).toBe('360');
      }

      {
        const loaded = await DocxDocument.load(buffer);
        const saved = await loaded.toBuffer();
        const savedDocument = await loadPart(saved.buffer, 'word/document.xml');
        const savedParagraph = savedDocument.getElementsByTagNameNS(OOXML.W_NS, 'p').item(1)!;
        const savedPPr = getDirectChildrenByName(savedParagraph, 'pPr')[0]!;
        expect(wChildNames(savedPPr)).toEqual(wChildNames(pPr));
        expect(savedPPr.toString()).toBe(pPr.toString());
      }

      {
        const malformed: DocumentSpec = {
          sections: [{ blocks: [{ kind: 'paragraph', tabs: [{ posTwips: -1, align: 'left' }], runs: [{ kind: 'text', text: 'x' }] }] }],
        };
        await expect(generateDocx(malformed)).rejects.toMatchObject({
          code: 'invalid_value',
          path: '/sections/0/blocks/0/tabs/0/posTwips',
        });
        const probes: Array<{ path: string; mutate: (paragraph: any) => void }> = [
          { path: '/sections/0/blocks/0/alignment', mutate: (p) => { p.alignment = 'diagonal'; } },
          { path: '/sections/0/blocks/0/borders/bottom/style', mutate: (p) => { p.borders = { bottom: { style: 'bogus' } }; } },
          { path: '/sections/0/blocks/0/spacing/beforeTwips', mutate: (p) => { p.spacing = { beforeTwips: -1 }; } },
          { path: '/sections/0/blocks/0/tabs/0/posTwips', mutate: (p) => { p.tabs = [{ posTwips: 1.5, align: 'left' }]; } },
          { path: '/sections/0/blocks/0/indent/firstLineTwips', mutate: (p) => { p.indent = { firstLineTwips: -1 }; } },
          { path: '/sections/0/blocks/0/indent', mutate: (p) => { p.indent = { firstLineTwips: 120, hangingTwips: 120 }; } },
        ];
        for (const probe of probes) {
          const invalid = styledSpec();
          invalid.sections[0]!.blocks = [{ kind: 'paragraph', runs: [{ kind: 'text', text: 'x' }] }];
          probe.mutate(invalid.sections[0]!.blocks[0]);
          await expect(generateDocx(invalid)).rejects.toMatchObject({ code: 'invalid_value', path: probe.path });
        }
      }
    },
  );

  test('a tab run carries the run formatting and character style of the text it sits in', async () => {
    const spec: DocumentSpec = {
      styles: [{ styleId: 'Strong', type: 'character', name: 'Strong', run: { bold: true } }],
      sections: [{ blocks: [{ kind: 'paragraph', tabs: [{ posTwips: 5040, align: 'left' }], runs: [
        { kind: 'text', text: 'By:' },
        { kind: 'tab', underline: 'single' },
        { kind: 'tab', characterStyleId: 'Strong' },
        { kind: 'tab' },
      ] }] }],
    };
    const xml = parseXml((await readZipText(Buffer.from(await generateDocx(spec)), 'word/document.xml'))!);
    const tabRuns = Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'tab')).filter((tab) => (tab.parentNode as Element).localName === 'r').map((tab) => tab.parentNode as Element);
    expect(tabRuns.map((run) => childElements(getDirectChildrenByName(run, 'rPr')[0] ?? run).filter((child) => child.localName !== 'tab').map((child) => `${child.localName}=${child.getAttribute('w:val')}`))).toEqual([
      ['u=single'],
      ['rStyle=Strong'],
      [],
    ]);
    // The tab run's formatting is checked as a text run's is, and its character style must be declared.
    await expect(generateDocx({ sections: [{ blocks: [{ kind: 'paragraph', runs: [{ kind: 'tab', font: ' ' }] }] }] })).rejects.toMatchObject({ code: 'invalid_value', path: '/sections/0/blocks/0/runs/0/font' });
    await expect(generateDocx({ sections: [{ blocks: [{ kind: 'paragraph', runs: [{ kind: 'tab', characterStyleId: 'Missing' }] }] }] })).rejects.toMatchObject({ code: 'dangling_style_reference' });
  });

  test('phase 2 styled artifact loads through the document façade with formatting intact', async () => {
    const buffer = await generateDocx(styledSpec());
    const doc = await DocxDocument.load(buffer);
    doc.insertParagraphBookmarks('sdx-gen-phase2');
    const texts = doc.readParagraphs().paragraphs.map((p) => p.text);
    expect(texts[0]).toContain('ARTICLE I');
    expect(texts[1]).toContain('Confidential Information');
    const { writeIntegrationArtifact } = await import('../integration/output-artifacts.js');
    const outputPath = await writeIntegrationArtifact('generation-phase2-styled.docx', buffer);
    expect(outputPath).toContain('generation-phase2-styled.docx');
  });
});

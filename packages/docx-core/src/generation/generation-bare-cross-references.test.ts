import { describe, expect } from 'vitest';
import { parseNumberingXml, resolveReferenceNumber } from '../primitives/numbering.js';
import { parseXml } from '../primitives/xml.js';
import { readZipText } from '../primitives/zip.js';
import { testAllure } from '../testing/allure-test.js';
import { generateDocx } from './compile.js';
import { GenerationSpecError } from './errors.js';
import { checkGeneratedPackage } from './structural-checks.js';
import type { BlockSpec, DocumentSpec, InlineSpec, NumberingSpec, ParagraphSpec, StyleSpec } from './types.js';

const TEST_FEATURE = 'add-created-bare-cross-reference-numbers';
const test = testAllure.epic('Document Generation').withLabels({ feature: TEST_FEATURE });
const refConforming = test
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.16.5.51' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.16.18' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const text = (value: string): InlineSpec => ({ kind: 'text', text: value });
const bare = (bookmark: string): InlineSpec => ({ kind: 'crossReference', bookmark, number: 'bare' });
const full = (bookmark: string): InlineSpec => ({ kind: 'crossReference', bookmark });
const para = (runs: InlineSpec[], extra: Partial<ParagraphSpec> = {}): ParagraphSpec => ({ kind: 'paragraph', runs, ...extra });

const HEADING_STYLES: StyleSpec[] = [
  { styleId: 'Heading1', name: 'heading 1', type: 'paragraph', basedOn: 'Normal', run: { bold: true } },
  { styleId: 'Heading2', name: 'heading 2', type: 'paragraph', basedOn: 'Normal', run: { bold: true } },
];
/** create's legal heading definition: ARTICLE I / Section 1.01 / (a) / (i). */
const LEGAL: NumberingSpec = {
  numId: 'legal',
  levels: [
    { ilvl: 0, numFmt: 'upperRoman', lvlText: 'ARTICLE %1', pStyle: 'Heading1' },
    { ilvl: 1, numFmt: 'decimalZero', lvlText: 'Section %1.%2', isLgl: true, pStyle: 'Heading2' },
    { ilvl: 2, numFmt: 'lowerLetter', lvlText: '(%3)' },
    { ilvl: 3, numFmt: 'lowerRoman', lvlText: '(%4)' },
  ],
};
const PLAIN: NumberingSpec = {
  numId: 'plain',
  levels: [{ ilvl: 0, numFmt: 'decimal', lvlText: '%1.' }, { ilvl: 1, numFmt: 'lowerLetter', lvlText: '(%2)' }],
};
const h1 = (title: string, bookmark?: string) => para([text(title)], { styleId: 'Heading1', ...(bookmark ? { bookmark } : {}) });
const h2 = (title: string, bookmark?: string) => para([text(title)], { styleId: 'Heading2', ...(bookmark ? { bookmark } : {}) });
const item = (numId: string, ilvl: number, runs: InlineSpec[], bookmark?: string): ParagraphSpec =>
  para(runs, { list: { numId, ilvl }, ...(bookmark ? { bookmark } : {}) });

function doc(blocks: BlockSpec[], numbering: NumberingSpec[] = [LEGAL, PLAIN]): DocumentSpec {
  return { meta: { createdIso: '2026-12-08T00:00:00Z' }, styles: HEADING_STYLES, numbering, sections: [{ blocks }] };
}

/** Each REF field's instruction and result text, in document order. */
function refFields(root: Document): Array<{ instruction: string; result: string }> {
  const out: Array<{ instruction: string; result: string }> = [];
  let open: { instruction: string; result: string; inResult: boolean } | null = null;
  for (const run of Array.from(root.getElementsByTagNameNS(W, 'r'))) {
    const type = run.getElementsByTagNameNS(W, 'fldChar').item(0)?.getAttributeNS(W, 'fldCharType');
    if (type === 'begin') { open = { instruction: '', result: '', inResult: false }; continue; }
    if (!open) continue;
    if (type === 'separate') { open.inResult = true; continue; }
    if (type === 'end') { if (open.instruction.includes('REF')) out.push({ instruction: open.instruction, result: open.result }); open = null; continue; }
    for (const node of Array.from(run.getElementsByTagNameNS(W, 'instrText'))) open.instruction += node.textContent ?? '';
    if (open.inResult) for (const node of Array.from(run.getElementsByTagNameNS(W, 't'))) open.result += node.textContent ?? '';
  }
  return out;
}

async function generatedFields(spec: DocumentSpec): Promise<{ buffer: Buffer; fields: Array<{ instruction: string; result: string }> }> {
  const buffer = await generateDocx(spec);
  return { buffer, fields: refFields(parseXml((await readZipText(buffer, 'word/document.xml'))!)) };
}

async function specError(spec: DocumentSpec): Promise<GenerationSpecError> {
  const error = await generateDocx(spec).catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(GenerationSpecError);
  return error as GenerationSpecError;
}

/** Article II with three Sections, a clause and a sub-clause under its second Section, then a plain list. */
function probe(references: InlineSpec[]): DocumentSpec {
  return doc([
    h1('Definitions'), h2('Terms.'),
    h1('Representations', 'art2'),
    h2('Organization.', 's201'),
    h2('Authority.', 's202'),
    item('legal', 2, [text('first clause.')]),
    item('legal', 2, [text('second clause.')], 'c202b'),
    item('legal', 3, [text('first sub-clause.')]),
    item('legal', 3, [text('second sub-clause.')]),
    item('legal', 3, [text('third sub-clause.')], 'c202biii'),
    h2('Survival.', 's203'),
    para(references),
  ]);
}

describe('Traceability: generated bare cross-references', () => {
  refConforming.openspec('[SDX-GEN-138] bare cross-references emit REF fields with the bare-number switch whose cached results drop the label words')(
    'Scenario: bare cross-references emit REF fields with the bare-number switch whose cached results drop the label words',
    async () => {
      const spec = probe([
        text('Sections '), bare('s201'), text(' and '), bare('s202'), text(' survive; see '), bare('c202biii'), text(', '),
        bare('c202b'), text(', Article '), bare('art2'), text(' and '), full('s203'), text('.'),
      ]);
      const { buffer, fields } = await generatedFields(spec);
      expect(fields).toEqual([
        { instruction: ' REF s201 \\w \\t \\h ', result: '2.01' },
        { instruction: ' REF s202 \\w \\t \\h ', result: '2.02' },
        { instruction: ' REF c202biii \\w \\t \\h ', result: '2.02(b)(iii)' },
        { instruction: ' REF c202b \\w \\t \\h ', result: '2.02(b)' },
        { instruction: ' REF art2 \\w \\t \\h ', result: 'II' },
        { instruction: ' REF s203 \\w \\h ', result: 'Section 2.03' },
      ]);
      expect((await checkGeneratedPackage(buffer)).ok).toBe(true);
      // Generation stays deterministic with bare references.
      expect(Buffer.compare(await generateDocx(spec), buffer)).toBe(0);
    },
  );

  refConforming.openspec('[SDX-GEN-139] a bare number keeps delimiters and number values and refuses text it cannot classify')(
    'Scenario: a bare number keeps delimiters and number values and refuses text it cannot classify',
    async () => {
      // A level text without words: the bare number is the full one, its trailing period dropped.
      const plain = await generatedFields(doc([item('plain', 0, [text('one.')]), item('plain', 0, [text('two.')]), item('plain', 1, [text('two (a).')]), item('plain', 1, [text('two (b).')], 'p2b'), para([text('See '), bare('p2b'), text('.')])]));
      expect(plain.fields).toEqual([{ instruction: ' REF p2b \\w \\t \\h ', result: '2(b)' }]);

      const numbering = parseNumberingXml(parseXml(`<w:numbering xmlns:w="${W}">
        <w:abstractNum w:abstractNumId="0">
          <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="Article %1"/></w:lvl>
          <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:isLgl/><w:lvlText w:val="Sec %1.%2"/></w:lvl>
          <w:lvl w:ilvl="2"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="(%3)"/></w:lvl>
        </w:abstractNum>
        <w:abstractNum w:abstractNumId="1">
          <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1-A"/></w:lvl>
          <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="Sec. %2"/></w:lvl>
        </w:abstractNum>
        <w:abstractNum w:abstractNumId="2">
          <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="ordinal"/><w:lvlText w:val="%1"/></w:lvl>
        </w:abstractNum>
        <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
        <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
        <w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num>
      </w:numbering>`));
      const snapshot = (numId: string, ilvl: number, levelValues: number[]) => ({ numId, ilvl, levelValues });
      expect(resolveReferenceNumber(numbering, snapshot('1', 0, [3]), 'bare')).toEqual({ text: 'III' });
      expect(resolveReferenceNumber(numbering, snapshot('1', 1, [3, 4]), 'bare')).toEqual({ text: '3.4' });
      expect(resolveReferenceNumber(numbering, snapshot('1', 2, [3, 4, 2]), 'bare')).toEqual({ text: '3.4(b)' });
      expect(resolveReferenceNumber(numbering, snapshot('1', 2, [3, 4, 2]), 'fullContext')).toEqual({ text: 'Sec 3.4(b)' });
      // A hyphen and an ordinal format are text whose treatment by \t is not measured.
      expect(resolveReferenceNumber(numbering, snapshot('2', 0, [2]), 'bare')).toEqual({ refused: 'unmeasuredBare' });
      expect(resolveReferenceNumber(numbering, snapshot('2', 0, [2]), 'fullContext')).toEqual({ text: '2-A' });
      expect(resolveReferenceNumber(numbering, snapshot('3', 0, [2]), 'bare')).toEqual({ refused: 'unmeasuredBare' });
      // A word with a period ("Sec. ") mixes text with a delimiter: whether Word keeps the period is not measured.
      expect(resolveReferenceNumber(numbering, snapshot('2', 1, [2, 1]), 'paragraph')).toEqual({ text: 'Sec. 1' });
      expect(resolveReferenceNumber(numbering, snapshot('2', 1, [2, 1]), 'bare')).toEqual({ refused: 'unmeasuredBare' });

      const hyphen: NumberingSpec = { numId: 'hyphen', levels: [{ ilvl: 0, numFmt: 'decimal', lvlText: '%1-A' }] };
      const error = await specError(doc([item('hyphen', 0, [text('one.')], 'h1'), para([text('See '), bare('h1'), text('.')])], [hyphen]));
      expect(error.path).toBe('/sections/0/blocks/0/bookmark');
      expect(error.message).toContain('bare');

      const unknown = await specError(doc([h1('One', 'a1'), para([{ kind: 'crossReference', bookmark: 'a1', number: 'naked' as never }])]));
      expect(unknown.message).toContain('fullContext, paragraph, relative, bare');
    },
  );
});

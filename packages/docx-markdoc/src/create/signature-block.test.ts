import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { joinColumnWords } from '../pdf/plain-render.js';
import { defaultPdfRenderTools } from '../pdf/tools.js';
import { runCreateCommand } from './cli-create.js';
import { expandSignatureBlocks } from './signature-block.js';
import { comparePdfWords, projectSourceText } from './oracle.js';
import JSZip from 'jszip';
import { parseXml } from '@usejunior/docx-core';
import { describe, expect } from 'vitest';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { createDocumentFromMarkdoc } from './create.js';
import { assertPullableSource, pullCreationEdits } from './pull.js';

const TEST_FEATURE = 'add-created-signature-block';
const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Issue 1842 Signature Blocks',
  severity: 'critical',
}).conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.3.1.38' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const sample = `{% signature-block party="SELLER:" %}
SAMPLE HOLDINGS LLC

By: ____
Name: Jane Roe
Title: Manager
{% /signature-block %}

{% signature-block party="BUYER:" %}
SAMPLE ACQUISITION CORP.

By: Sample Parent LP, its Manager

By: ____
Name: John Doe
Title: President
{% /signature-block %}
`;

async function paragraphs(docx: Buffer) {
  const archive = await JSZip.loadAsync(docx);
  const xml = await archive.file('word/document.xml')!.async('string');
  return Array.from(parseXml(xml).getElementsByTagNameNS(W, 'p'));
}

describe('Created signature blocks', () => {
  test('rendered: a literal trailing backslash keeps the rule on its own line', async () => {
    const tools = defaultPdfRenderTools();
    const reader = tools.resolve('pdftotext');
    if (!reader || !tools.resolve('soffice')) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), 'signature-break-'));
    try {
      const unbroken = path.join(dir, 'unbroken.mdoc');
      await writeFile(unbroken, sample.replace('SAMPLE HOLDINGS LLC', 'SampleHoldings'.repeat(5)).replace('By: ____', 'By: {% esign-anchor %}{{sig:AliceWithAVeryLongSyntheticMarkerName}}{% /esign-anchor %}____'));
      const style = path.join(dir, 'double.json');
      await writeFile(style, JSON.stringify({ lineSpacing: 2 }));
      const wrapped = await runCreateCommand([unbroken, path.join(dir, 'wrapped'), '--require-pdf', '--style-profile', style]);
      expect(wrapped.pdf).toMatchObject({ status: 'passed' });
      const file = path.join(dir, 'sample.mdoc');
      await writeFile(file, '{% signature-block party="SELLER:" %}\nA \\* B\nEntity\\\nBy: ____\n{% /signature-block %}\n');
      const result = await runCreateCommand([file, path.join(dir, 'out'), '--require-pdf']);
      const text = await tools.run(reader, ['-layout', result.outputs.pdf!, '-']);
      expect(text.code).toBe(0);
      expect(text.stdout).toContain('A \\* B');
      expect(text.stdout).toMatch(/Entity\\[ \t]*\r?\n[ \t]*By:\s*_+/u);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);

  test.openspec('[SDX-MDOC-SIGBLOCK-01] each party stays together with a blank line and a rule')(
    'Scenario: each party stays together with a blank line and a rule',
    async () => {
      const built = await createDocumentFromMarkdoc(sample);
      expect(built.certificate.passed).toBe(true);
      const body = await paragraphs(built.docx);
      expect(body).toHaveLength(2);
      const literal = '1. Manager\n  1. Manager\n---\n  # Manager\n===\n_ _ _';
      const protectedLines = await createDocumentFromMarkdoc(sample.replace('Title: Manager', literal));
      expect(protectedLines.lowering.projection.paragraphs[0]).toContain('\n' + literal);
      for (const entity of ['Entity\\', 'Entity\\\\']) {
        const withSlash = await createDocumentFromMarkdoc(sample.replace('SAMPLE HOLDINGS LLC\n\n', entity + '\n'));
        const first = (await paragraphs(withSlash.docx))[0]!;
        expect(first.getElementsByTagNameNS(W, 'br')).toHaveLength(3);
        expect(withSlash.lowering.projection.paragraphs[0]).toContain(entity + '\nBy:\t\t');
      }
      const indented = sample.replace('SAMPLE HOLDINGS LLC', 'A &amp; B **LLC**')
        .replace('By: ____', '  By: ____').replace('Name: Jane', '  Name: Jane');
      const literalBlock = await createDocumentFromMarkdoc(indented);
      expect(literalBlock.lowering.projection.paragraphs[0]).toBe('SELLER:\tA &amp; B **LLC**\n\nBy:\t\t\n\tName: Jane Roe\n\tTitle: Manager');
      const indentedFile = await JSZip.loadAsync(literalBlock.docx);
      const indentedXml = await indentedFile.file('word/document.xml')!.async('string');
      indentedFile.file('word/document.xml', indentedXml.replace('Jane Roe', 'Jane Smith'));
      const pulledIndent = await pullCreationEdits({ source: indented, base: literalBlock, edited: await indentedFile.generateAsync({ type: 'nodebuffer' }) });
      expect(pulledIndent.pulledSource).toBe(indented.replace('Jane Roe', 'Jane Smith'));
      const inline = 'A {% b %}B{% /b %} {% i %}C{% /i %}';
      const typed = await createDocumentFromMarkdoc(sample.replace('SAMPLE HOLDINGS LLC', inline));
      expect((await paragraphs(typed.docx))[0]!.textContent).toContain(inline);
      const special = 'A \\* B\n```';
      const fenced = await createDocumentFromMarkdoc(sample.replace('SAMPLE HOLDINGS LLC', special));
      expect(fenced.lowering.projection.paragraphs[0]).toContain(special + '\n\nBy:\t\t');
      expect(fenced.lowering.projection.paragraphs).toHaveLength(2);
      for (const fence of ['```', '~~~']) {
        const metadata = sample.replace('SAMPLE HOLDINGS LLC', fence + '\nA {% x-note /%}B') + '\nC {% x-note /%}D\n';
        const builtMetadata = await createDocumentFromMarkdoc(metadata);
        expect(builtMetadata.lowering.projection.paragraphs[0]).toContain(fence + '\nA B');
        expect(builtMetadata.lowering.projection.paragraphs.at(-1)).toBe('C D');
      }
      const numberedParty = await createDocumentFromMarkdoc(sample.replace('SELLER:', '1. SELLER:'));
      expect(numberedParty.lowering.projection.paragraphs[0]).toContain('1. SELLER:');
      const mixed = await createDocumentFromMarkdoc(sample + '\n{% signer name="Jane Roe" date="December 13" /%}\n');
      const styles = parseXml(await (await JSZip.loadAsync(mixed.docx)).file('word/styles.xml')!.async('string'));
      const signer = Array.from(styles.getElementsByTagNameNS(W, 'style')).find(style => style.getAttributeNS(W, 'styleId') === 'Signature');
      expect(signer!.getElementsByTagNameNS(W, 'tab').item(0)!.getAttributeNS(W, 'pos')).toBe('6120');
      for (const [index, paragraph] of body.entries()) {
        expect(paragraph.getElementsByTagNameNS(W, 'keepLines')).toHaveLength(1);
        expect(paragraph.getElementsByTagNameNS(W, 'br')).toHaveLength(index ? 6 : 4);
        const stops = paragraph.getElementsByTagNameNS(W, 'tabs').item(0)!;
        const tabs = Array.from(stops.getElementsByTagNameNS(W, 'tab'));
        expect(tabs.map(tab => tab.getAttributeNS(W, 'pos'))).toEqual(['5040', '5760', '9000']);
        expect(tabs[2]!.getAttributeNS(W, 'leader')).toBe('underscore');
        expect(paragraph.textContent).not.toContain('_');
      }
      expect(built.lowering.projection.paragraphs[0]).toBe('SELLER:\tSAMPLE HOLDINGS LLC\n\nBy:\t\t\n\tName: Jane Roe\n\tTitle: Manager');
    },
  );

  test.openspec('[SDX-MDOC-SIGBLOCK-02] long names wrap at the configured column and anchors survive')(
    'Scenario: long names wrap at the configured column and anchors survive',
    async () => {
      const marker = '{{sig:AliceWithAVeryLongSyntheticMarkerName}}';
      const narrow = { sizePt: 9, signatureNameIndentIn: 0.25 };
      const anchored = '{% signature-block party="" %}\nBy: {% esign-anchor %}' + marker + '{% /esign-anchor %}____\n{% /signature-block %}';
      const projection = projectSourceText(expandSignatureBlocks(anchored, narrow).source, { profile: narrow });
      const checkRule = (xMin: number) => comparePdfWords(projection, ['By:' + marker + ' _____'], undefined, {
        wordBoxes: [[
          { word: 'By:' + marker, xMin: 324, xMax: 341.3, yMin: 96, yMax: 106 },
          { word: '_____', xMin, xMax: 522, yMin: 96, yMax: 106 },
        ]],
      });
      expect(checkRule(342).passed).toBe(true);
      expect(checkRule(340).passed).toBe(false);
      const name = 'SampleHoldings'.repeat(5);
      const parts = [name.slice(0, 41), name.slice(41)];
      const boxes = parts.map((word, i) => ({ word, xMin: 324, xMax: 510, yMin: 100 + i * 14, yMax: 112 + i * 14 }));
      const raw = parts.join('\n');
      expect(joinColumnWords(raw, boxes, new Set([name]))).toBe(name);
      const spaced = [boxes[0]!, { ...boxes[1]!, yMin: 125.3, yMax: 137.3 }];
      expect(joinColumnWords(raw, spaced, new Set([name]), 2)).toBe(name);
      expect(joinColumnWords(raw, spaced, new Set([name]), 1)).toBe(raw);
      expect(joinColumnWords(raw, boxes, new Set([name + 'X']))).toBe(raw);
      expect(joinColumnWords(raw, [boxes[0]!, { ...boxes[1]!, xMin: 72 }], new Set([name]))).toBe(raw);
      const longName = 'Sample Holdings '.repeat(4) + 'LLC US';
      expect(longName).toHaveLength(70);
      const source = sample.replace('SAMPLE HOLDINGS LLC', longName)
        .replace('Title: Manager', 'Its: Manager\nDate: {% esign-anchor %}{{date:Alice}}{% /esign-anchor %}');
      const profile = { signatureTabIn: 3, signatureNameIndentIn: 0.75, signatureRuleEndIn: 6 };
      const built = await createDocumentFromMarkdoc(source, { profile });
      const first = (await paragraphs(built.docx))[0]!;
      const indent = first.getElementsByTagNameNS(W, 'ind').item(0)!;
      expect(indent.getAttributeNS(W, 'left')).toBe('4320');
      expect(indent.getAttributeNS(W, 'hanging')).toBe('4320');
      const stops = first.getElementsByTagNameNS(W, 'tabs').item(0)!;
      expect(Array.from(stops.getElementsByTagNameNS(W, 'tab'), tab => tab.getAttributeNS(W, 'pos'))).toEqual(['4320', '5400', '8640']);
      expect(first.textContent).toContain(longName);
      expect(first.textContent).toContain('{{date:Alice}}');
      const continuation = sample.replace('party="SELLER:"', 'party=""')
        .replace('By: ____', 'By: {% esign-anchor %}{{sig:Alice}}{% /esign-anchor %}_');
      const signed = await createDocumentFromMarkdoc(continuation);
      expect(signed.lowering.projection.paragraphs[0]).toContain('By:{{sig:Alice}}\t\t');
    },
  );

  test.openspec('[SDX-MDOC-SIGBLOCK-03] pull preserves the authored tag and rule')(
    'Scenario: pull preserves the authored tag and rule',
    async () => {
      const noteText = sample.replace('SAMPLE HOLDINGS LLC', 'A {% ntd %}Synthetic note{% /ntd %}');
      expect(() => assertPullableSource(noteText)).not.toThrow();
      expect(() => assertPullableSource(noteText + '\nA {% ntd %}Actual note{% /ntd %}\n')).toThrow();
      const marked = sample.replace('Title: Manager', '1. Manager\n---');
      const original = await createDocumentFromMarkdoc(marked);
      const file = await JSZip.loadAsync(original.docx);
      const doc = await file.file('word/document.xml')!.async('string');
      file.file('word/document.xml', doc.replace('1. Manager', '2. Manager').replace('---', '+++'));
      const result = await pullCreationEdits({ source: marked, base: original, edited: await file.generateAsync({ type: 'nodebuffer' }) });
      expect(result.diagnostics).toEqual([]);
      expect(result.pulledSource).toBe(marked.replace('1. Manager', '2. Manager').replace('---', '+++'));
      const source = sample.replaceAll('\n', '\r\n');
      const base = await createDocumentFromMarkdoc(source);
      const unchanged = await pullCreationEdits({ source, base, edited: base.docx });
      expect(unchanged).toMatchObject({ complete: true, changes: [], diagnostics: [] });
      const rebuilt = await createDocumentFromMarkdoc(unchanged.pulledSource ?? source);
      expect(rebuilt.docx.equals(base.docx)).toBe(true);
      const archive = await JSZip.loadAsync(base.docx);
      const xml = await archive.file('word/document.xml')!.async('string');
      archive.file('word/document.xml', xml.replace('Jane Roe', 'Jane Smith'));
      const edited = await archive.generateAsync({ type: 'nodebuffer' });
      const pulled = await pullCreationEdits({ source, base, edited });
      archive.file('word/document.xml', xml.replace('SELLER:', 'PROPERTY SELLER:'));
      const relabeled = await pullCreationEdits({ source, base, edited: await archive.generateAsync({ type: 'nodebuffer' }) });
      expect(relabeled.complete).toBe(false);
      expect(relabeled.pulledSource).toBeUndefined();
      expect(relabeled.changes.every(change => !change.applied)).toBe(true);
      expect(pulled).toMatchObject({ complete: true, diagnostics: [], pulledSource: source.replace('Jane Roe', 'Jane Smith') });
    },
  );

  test.openspec('[SDX-MDOC-SIGBLOCK-04] invalid signature attributes and dimensions are refused')(
    'Scenario: invalid signature attributes and dimensions are refused',
    async () => {
      for (const tag of ['party="A label long enough to extend beyond the requested signature column:"', 'extra="x" party="A"', 'party=3', '']) {
        await expect(createDocumentFromMarkdoc(sample.replace('party="SELLER:"', tag))).rejects.toMatchObject({ code: 'INVALID_SIGNATURE_BLOCK' });
      }
      for (const profile of [{ signatureNameIndentIn: 0.25, sizePt: 18 }, { signatureNameIndentIn: 0 }, { signatureRuleEndIn: 4 }, { signatureTabIn: 3.1 }, { marginsIn: 1.5 }]) {
        await expect(createDocumentFromMarkdoc(sample, { profile })).rejects.toMatchObject({ code: 'INVALID_CREATION_PROFILE' });
      }
    },
  );
});

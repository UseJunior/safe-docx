import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { describe, expect } from 'vitest';
import { parseXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { commandHelp } from '../cli-help.js';
import { runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc } from './create.js';
import { projectSourceText } from './oracle.js';
import { pullCreationEdits } from './pull.js';

const TEST_FEATURE = 'add-created-paragraph-layout-aliases';
const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Issue 1640 OOXML aliases and descriptive attribute errors on paragraph layout',
  severity: 'critical',
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** A synthetic notices clause, with the keep flags spelled `keepNext` / `keepLines` the way a model that knows OOXML writes them. */
const NOTICES_OOXML = [
  '---',
  'title: Notices',
  '---',
  '',
  'All notices under this Agreement must be in writing and delivered to the addresses below.',
  '',
  '{% paragraph-layout align="left" indent-left="0.5" keepNext=true %}If to the Buyer:{% /paragraph-layout %}',
  '',
  '{% paragraph-layout align="left" indent-left="1" keepLines=true %}Example Corp\\',
  '1 Example Street\\',
  'Example City, ST 00000{% /paragraph-layout %}',
  '',
  'The parties sign this Agreement below.',
  '',
  '{% signer name="Example Corp" /%}',
  '',
].join('\n');
/** The same clause with the canonical names. */
const NOTICES_CANONICAL = NOTICES_OOXML.replace('keepNext=true', 'keep-with-next=true').replace('keepLines=true', 'keep-lines=true');

/** Each body paragraph's text and the local names of its own w:pPr children, read through the DOM. */
async function paragraphProperties(docx: Buffer): Promise<Array<{ text: string; pPr: string[] }>> {
  const document = parseXml(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'));
  const body = document.getElementsByTagNameNS(W, 'body')[0]!;
  return Array.from(body.childNodes)
    .filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === 'p')
    .map((paragraph) => {
      const pPr = Array.from(paragraph.childNodes).find((node): node is Element => node.nodeType === 1 && (node as Element).localName === 'pPr');
      return {
        text: Array.from(paragraph.getElementsByTagNameNS(W, 't')).map((t) => t.textContent ?? '').join(''),
        pPr: pPr ? Array.from(pPr.childNodes).filter((node): node is Element => node.nodeType === 1).map((node) => node.localName) : [],
      };
    });
}

function keeps(properties: Array<{ text: string; pPr: string[] }>, text: string): string[] {
  return properties.find((paragraph) => paragraph.text.startsWith(text))!.pPr.filter((name) => name === 'keepNext' || name === 'keepLines');
}

async function failure(source: string): Promise<{ code?: string; message: string } | undefined> {
  return createDocumentFromMarkdoc(source).then(() => undefined, (caught: { code?: string; message: string }) => caught);
}

async function editDocument(docx: Buffer, change: (xml: string) => string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  zip.file('word/document.xml', change(await zip.file('word/document.xml')!.async('string')));
  return zip.generateAsync({ type: 'nodebuffer' });
}

const layout = (attributes: string) => `{% paragraph-layout ${attributes} %}Text.{% /paragraph-layout %}\n`;

describe('Traceability: OOXML aliases and descriptive attribute errors on created paragraph layout', () => {
  test.openspec('[SDX-MDOC-PARALIAS-01] the OOXML flag names produce the same document')(
    'Scenario: the OOXML flag names produce the same document',
    async () => {
      const ooxml = await createDocumentFromMarkdoc(NOTICES_OOXML);
      const canonical = await createDocumentFromMarkdoc(NOTICES_CANONICAL);
      expect(ooxml.certificate.passed).toBe(true);
      expect(canonical.certificate.passed).toBe(true);
      expect(Buffer.compare(ooxml.docx, canonical.docx)).toBe(0);

      const properties = await paragraphProperties(ooxml.docx);
      expect(keeps(properties, 'If to the Buyer:')).toEqual(['keepNext']);
      expect(keeps(properties, 'Example Corp1')).toEqual(['keepLines']);
      expect(keeps(properties, 'All notices')).toEqual([]);
      expect(ooxml.certificate.checks.roundTrip.paragraphLayout).toMatchObject({ passed: true, mismatches: [] });

      // The source oracle reads the alias itself, not through the validator's renaming.
      expect(projectSourceText(NOTICES_OOXML).body.map((entry) => entry.layout ?? null).slice(0, 3)).toEqual([
        null, 'jc=left ind.left=720 keepNext', 'jc=left ind.left=1440 keepLines',
      ]);

      const help = commandHelp('create')!;
      const line = help.split('\n').find((candidate) => candidate.startsWith('  paragraph-layout ('))!;
      expect(line).toContain('keepNext=true for keep-with-next');
      expect(line).toContain('keepLines=true for keep-lines');
      expect(line).toMatch(/indents are inches, never twips/u);
    },
  );

  test.openspec('[SDX-MDOC-PARALIAS-02] both spellings of one flag fail closed')(
    'Scenario: both spellings of one flag fail closed',
    async () => {
      for (const [attributes, pattern] of [
        ['keepNext=true keep-with-next=true', /gives keep-with-next twice, as keepNext and as keep-with-next/u],
        ['keep-lines=true keepLines=true', /gives keep-lines twice, as keep-lines and as keepLines/u],
        ['keepNext=false', /paragraph-layout keepNext \(keep-with-next\) must be true \(written keepNext=true\), got false/u],
      ] as const) {
        const error = await failure(layout(attributes));
        expect(error?.code, attributes).toBe('INVALID_PARAGRAPH_LAYOUT');
        expect(error?.message, attributes).toMatch(pattern);
      }

      // Through the CLI: the failure leaves no output directory behind.
      const dir = await mkdtemp(path.join(os.tmpdir(), 'sdx-paralias-'));
      try {
        const source = path.join(dir, 'notices.mdoc');
        await writeFile(source, layout('keepNext=true keep-with-next=true'));
        const out = path.join(dir, 'out');
        const error = await runCreateCommand([source, out, '--no-pdf']).then(() => undefined, (caught: { code?: string }) => caught);
        expect(error?.code).toBe('INVALID_PARAGRAPH_LAYOUT');
        expect(existsSync(out)).toBe(false);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  test.openspec('[SDX-MDOC-PARALIAS-03] an OOXML name or a near miss names the attribute meant')(
    'Scenario: an OOXML name or a near miss names the attribute meant',
    async () => {
      for (const [attributes, meant, hint] of [
        ['left="0.5"', 'indent-left', /indent-left is in inches from the left margin, one of 0\.25 to 6\.5 in steps of 0\.25/u],
        ['firstLine="0.5"', 'indent-first', /indent-first is in inches the first line starts right/u],
        ['hanging="0.5"', 'indent-hanging', /indent-hanging is in inches the first line starts left/u],
        ['jc="left"', 'align', /align is the paragraph's own alignment \(w:jc\), in its own words, not w:jc's values/u],
        ['keepnext=true', 'keep-with-next \\(or keepNext\\)', /keep-with-next \(or keepNext\) is a flag written keep-with-next=true/u],
        ['keep_with_next=true', 'keep-with-next \\(or keepNext\\)', /w:keepNext/u],
        ['KeepLines=true', 'keep-lines \\(or keepLines\\)', /w:keepLines/u],
        ['indent_left="0.5"', 'indent-left', /not twips like w:ind\/@w:left/u],
      ] as const) {
        const error = await failure(layout(attributes));
        expect(error?.code, attributes).toBe('UNSUPPORTED_CREATION_ATTRIBUTE');
        expect(error?.message, attributes).toMatch(new RegExp(`does not admit attribute '[^']+'; did you mean ${meant}\\?`, 'u'));
        expect(error?.message, attributes).toMatch(hint);
      }

      // A short unknown name is not taken for a short OOXML one (`id` is two edits from `jc`).
      const unrelated = await failure(layout('id="x"'));
      expect(unrelated?.code).toBe('UNSUPPORTED_CREATION_ATTRIBUTE');
      expect(unrelated?.message).not.toMatch(/did you mean/u);
      expect(unrelated?.message).toMatch(/it admits align, indent-left, indent-first, indent-hanging, tabs, keep-with-next \(or keepNext\), keep-lines \(or keepLines\) and style/u);
      // An unknown name far from every attribute gets the list too.
      expect((await failure(layout('indent-right="0.5"')))?.message).toMatch(/does not admit attribute 'indent-right'; it admits align/u);
    },
  );

  test.openspec('[SDX-MDOC-PARALIAS-04] a value outside its list says what the attribute means and its unit')(
    'Scenario: a value outside its list says what the attribute means and its unit',
    async () => {
      for (const [attributes, pattern] of [
        ['indent-left="720"', /paragraph-layout indent-left must be one of 0\.25 to 6\.5 in steps of 0\.25, got "720"; indent-left is in inches from the left margin, one of 0\.25 to 6\.5 in steps of 0\.25; not twips like w:ind\/@w:left; 720 twips is indent-left="0\.5"/u],
        ['indent-first=1440', /got 1440; indent-first is in inches .*not twips like w:ind\/@w:firstLine; 1440 twips is indent-first="1"/u],
        ['indent-left="1" indent-hanging="0.3"', /got "0\.3"; indent-hanging is in inches .*not twips like w:ind\/@w:hanging\./u],
        ['align="both"', /paragraph-layout align must be "left", "center", "right" or "justify", got "both"; .*; w:jc="both" is align="justify"/u],
      ] as const) {
        const error = await failure(layout(attributes));
        expect(error?.code, attributes).toBe('INVALID_PARAGRAPH_LAYOUT');
        expect(error?.message, attributes).toMatch(pattern);
      }
    },
  );

  test.openspec('[SDX-MDOC-PARALIAS-05] pull writes the canonical names back')(
    'Scenario: pull writes the canonical names back',
    async () => {
      const source = '{% paragraph-layout keepNext=true keepLines=true %}Alpha.{% /paragraph-layout %}\n\nNext.\n';
      const base = await createDocumentFromMarkdoc(source);
      expect(base.certificate.passed).toBe(true);
      const pulled = await pullCreationEdits({ source, base, edited: await editDocument(base.docx, (xml) => xml.replace('Alpha.', 'Gamma.')) });
      expect(pulled).toMatchObject({
        complete: true,
        diagnostics: [],
        pulledSource: '{% paragraph-layout keep-with-next=true keep-lines=true %}Gamma.{% /paragraph-layout %}\n\nNext.\n',
      });
      expect(pulled.pulledSource).not.toMatch(/keepNext|keepLines/u);
      const again = await createDocumentFromMarkdoc(pulled.pulledSource!);
      expect(again.certificate.passed).toBe(true);
      expect(keeps(await paragraphProperties(again.docx), 'Gamma.')).toEqual(keeps(await paragraphProperties(base.docx), 'Alpha.'));
      expect(keeps(await paragraphProperties(again.docx), 'Gamma.')).toEqual(['keepNext', 'keepLines']);

      // A wording edit keeps the tag as the source wrote it, alias spelling included: pull rewrites only the words.
      const worded = '{% paragraph-layout keepNext=true keepLines=true %}Alpha beta gamma.{% /paragraph-layout %}\n\nNext.\n';
      const wordedBase = await createDocumentFromMarkdoc(worded);
      const edited = await pullCreationEdits({ source: worded, base: wordedBase, edited: await editDocument(wordedBase.docx, (xml) => xml.replace('Alpha beta gamma.', 'Alpha delta gamma.')) });
      expect(edited).toMatchObject({ complete: true, diagnostics: [], pulledSource: worded.replace('beta', 'delta') });
      const rebuilt = await createDocumentFromMarkdoc(edited.pulledSource!);
      expect(rebuilt.certificate.passed).toBe(true);
      expect(keeps(await paragraphProperties(rebuilt.docx), 'Alpha delta gamma.')).toEqual(['keepNext', 'keepLines']);
    },
  );
});

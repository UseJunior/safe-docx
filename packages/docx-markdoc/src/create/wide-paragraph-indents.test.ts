import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { describe, expect } from 'vitest';
import { parseXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { creationGrammarHelp } from '../cli-help.js';
import { defaultPdfRenderTools } from '../pdf/tools.js';
import { runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc } from './create.js';
import { resolveCreationProfile } from './profile.js';
import { pullCreationEdits } from './pull.js';

const TEST_FEATURE = 'add-created-wide-paragraph-indents';
const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Issue 1785 indents up to the text width for signature columns',
    severity: 'critical',
  })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.3.1.12' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const TAB = '\t';

/** Synthetic party names, long enough to wrap in a 3-inch column. */
const BUYER = 'NORTHWIND HOLDINGS AND INDUSTRIAL MANUFACTURING ACQUISITION COMPANY, LLC, a Delaware limited liability company';
const SELLER = 'SOUTHERN CROSS DISTRIBUTION AND LOGISTICS PARTNERS LIMITED PARTNERSHIP, a Texas limited partnership';

/** The style profile's signature column: the label at the margin, the party's lines in a column at 3.5 inches. */
const PROFILE = { paragraphStyles: { 'Signature Column': { align: 'left', indentLeftIn: 3.5, indentHangingIn: 3.5, tabs: '3.5 left' } } };

/**
 * A signature page: the issue's repro (direct indents, no tab stop) for the buyer, and the profile style for the
 * seller, each a label, a TAB and a party name that wraps past the right margin.
 */
const SIGNATURE_PAGE = [
  '---',
  'title: Sample Purchase Agreement',
  '---',
  '',
  'The parties sign below.',
  '',
  `{% paragraph-layout indent-left="3.5" indent-hanging="3.5" %}BUYER:${TAB}${BUYER}{% /paragraph-layout %}`,
  '',
  `{% paragraph-layout style="Signature Column" %}SELLER:${TAB}${SELLER}{% /paragraph-layout %}`,
  '',
].join('\n');

/** The README's signature-column recipe: the `markdoc` block after "A party's lines in a column", with `<TAB>` for a TAB. */
function readmeColumnRecipe(): string {
  const readme = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../README.md'), 'utf8');
  const start = readme.indexOf("  A party's lines in a column");
  expect(start).toBeGreaterThan(-1);
  const [, body] = /^ {2}```markdoc\n([\s\S]*?)^ {2}```$/mu.exec(readme.slice(start))!;
  return body!.split('\n').map((line) => line.replace(/^ {2}/u, '')).join('\n').replaceAll('<TAB>', TAB);
}
const COLUMN_RECIPE = `# Sample Purchase Agreement\n\nThe parties sign below.\n\n${readmeColumnRecipe()}`;

/** Every body paragraph's text and its own w:pStyle and w:ind attributes, read from the DOCX bytes through the DOM. */
async function bodyParagraphs(docx: Buffer): Promise<Array<{ text: string; style?: string; ind?: Record<string, string> }>> {
  const document = parseXml(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'));
  const body = document.getElementsByTagNameNS(W, 'body')[0]!;
  return Array.from(body.childNodes)
    .filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === 'p')
    .map((paragraph) => {
      const pPr = Array.from(paragraph.childNodes).find((node): node is Element => node.nodeType === 1 && (node as Element).localName === 'pPr');
      const own = (name: string) => (pPr ? Array.from(pPr.childNodes).find((node): node is Element => node.nodeType === 1 && (node as Element).localName === name) : undefined);
      const style = own('pStyle')?.getAttributeNS(W, 'val') ?? undefined;
      const ind = own('ind');
      let text = '';
      for (const node of Array.from(paragraph.getElementsByTagNameNS(W, '*'))) {
        if (node.localName === 't') text += node.textContent ?? '';
        else if (node.localName === 'tab' && (node.parentNode as Element | null)?.localName === 'r') text += TAB;
      }
      return {
        text,
        ...(style ? { style } : {}),
        ...(ind ? { ind: Object.fromEntries(Array.from(ind.attributes).map((attribute) => [attribute.localName, attribute.value])) } : {}),
      };
    });
}

/** A paragraph style's own w:ind attributes in styles.xml, by style ID. */
async function styleIndent(docx: Buffer, styleId: string): Promise<Record<string, string> | undefined> {
  const styles = parseXml(await (await JSZip.loadAsync(docx)).file('word/styles.xml')!.async('string'));
  const style = Array.from(styles.getElementsByTagNameNS(W, 'style')).find((element) => element.getAttributeNS(W, 'styleId') === styleId);
  const ind = style?.getElementsByTagNameNS(W, 'ind')[0];
  return ind ? Object.fromEntries(Array.from(ind.attributes).map((attribute) => [attribute.localName, attribute.value])) : undefined;
}

async function failure(run: () => Promise<unknown>): Promise<{ code?: string; message: string } | undefined> {
  return run().then(() => undefined, (error: { code?: string; message: string }) => error);
}

const layout = (attributes: string) => `{% paragraph-layout ${attributes} %}PARTY:${TAB}Sample Name{% /paragraph-layout %}\n`;

async function editDocument(docx: Buffer, change: (xml: string) => string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  zip.file('word/document.xml', change(await zip.file('word/document.xml')!.async('string')));
  return zip.generateAsync({ type: 'nodebuffer' });
}

const tools = defaultPdfRenderTools();
const pdftotext = tools.resolve('pdftotext');
const pdfToolsAvailable = Boolean(tools.resolve('soffice') && pdftotext && existsSync(pdftotext));

/** Every word of a PDF with its page (from 0) and box, from pdftotext -bbox. */
async function pdfWords(pdf: string): Promise<Array<{ page: number; xMin: number; yMin: number; text: string }>> {
  const result = await tools.run(pdftotext!, ['-bbox', pdf, '-']);
  expect(result.code, result.stderr).toBe(0);
  return result.stdout.split('<page ').slice(1).flatMap((page, index) => [...page.matchAll(/<word xMin="([^"]+)" yMin="([^"]+)" xMax="[^"]+" yMax="[^"]+">([^<]+)<\/word>/gu)]
    .map(([, xMin, yMin, text]) => ({ page: index, xMin: Number(xMin), yMin: Number(yMin), text: text! })));
}

describe('Traceability: indents up to the text width on created paragraph layout', () => {
  test.openspec('[SDX-MDOC-WIDEINDENT-01] a 3.5-inch left and hanging indent sets a signature column and is verified')(
    'Scenario: a 3.5-inch left and hanging indent sets a signature column and is verified',
    async () => {
      const created = await createDocumentFromMarkdoc(SIGNATURE_PAGE, { profile: PROFILE });
      expect(created.certificate.passed).toBe(true);

      const paragraphs = await bodyParagraphs(created.docx);
      const buyer = paragraphs.find((paragraph) => paragraph.text.startsWith('BUYER:'));
      const seller = paragraphs.find((paragraph) => paragraph.text.startsWith('SELLER:'));
      // The issue's repro: direct w:ind of 3.5 inches each side, the label and the name one paragraph with a TAB between.
      expect(buyer).toMatchObject({ text: `BUYER:${TAB}${BUYER}`, ind: { left: '5040', hanging: '5040' } });
      // The profile style carries the same indent in styles.xml; its paragraph sets none of its own.
      expect(seller).toMatchObject({ text: `SELLER:${TAB}${SELLER}`, style: 'SignatureColumn' });
      expect(seller!.ind).toBeUndefined();
      expect(await styleIndent(created.docx, 'SignatureColumn')).toEqual({ left: '5040', hanging: '5040' });

      // The read-back reads every word of both blocks back.
      expect(created.readback.paragraphs).toContain(`BUYER:${TAB}${BUYER}`);
      expect(created.readback.paragraphs).toContain(`SELLER:${TAB}${SELLER}`);

      // The README's recipe builds and verifies: the party lines, By line, name and title in one paragraph at 3.5 inches.
      const recipe = await createDocumentFromMarkdoc(COLUMN_RECIPE);
      expect(recipe.certificate.passed).toBe(true);
      expect((await bodyParagraphs(recipe.docx)).find((paragraph) => paragraph.text.startsWith('BUYER:'))).toMatchObject({ ind: { left: '5040', hanging: '5040' } });

      // Every indent value takes the same list on the tag and in the profile, and --help states it.
      expect(resolveCreationProfile({ paragraphStyles: { Wide: { indentLeftIn: 6.25, indentFirstIn: undefined } } }).paragraphStyles?.Wide).toEqual({ indentLeftIn: 6.25 });
      expect(resolveCreationProfile({ headingFormats: { 2: { indentLeftIn: 3.5 } } }).headingFormats?.['2']).toEqual({ indentLeftIn: 3.5 });
      expect(creationGrammarHelp().join('\n')).toContain('indent-left, indent-first and indent-hanging each 0.25 to 6.5 in steps of 0.25');

      // An unchanged build pulls clean: nothing to write back.
      const pulled = await pullCreationEdits({ source: SIGNATURE_PAGE, base: created, edited: created.docx, profile: PROFILE });
      expect(pulled).toMatchObject({ complete: true, diagnostics: [], changes: [] });
    },
  );

  test.openspec('[SDX-MDOC-WIDEINDENT-02] an indent that leaves no text width fails closed, on the tag and in the profile')(
    'Scenario: an indent that leaves no text width fails closed, on the tag and in the profile',
    async () => {
      // On the tag: the text of a Letter page with 1-inch margins is 6.5 inches wide, so every line must start before 6.5.
      for (const [attributes, message] of [
        ['indent-left="6.5"', /paragraph-layout indent-left="6\.5": its lines start 6\.5 in from the left margin, which leaves no text width: the text is 6\.5 in wide/u],
        ['indent-left="4" indent-first="2.5"', /paragraph-layout indent-left="4" and indent-first="2\.5": its first line starts 6\.5 in from the left margin, which leaves no text width/u],
        ['indent-first="6.5"', /indent-first="6\.5": its first line starts 6\.5 in from the left margin/u],
        ['indent-left="6.75"', /paragraph-layout indent-left must be one of 0\.25 to 6\.5 in steps of 0\.25, got "6\.75"/u],
        ['indent-left="3.5" indent-hanging="4"', /indent-hanging="4" needs an indent-left of at least "4", not "3\.5"/u],
      ] as const) {
        const error = await failure(() => createDocumentFromMarkdoc(layout(attributes)));
        expect(error?.code, attributes).toBe('INVALID_PARAGRAPH_LAYOUT');
        expect(error?.message, attributes).toMatch(message);
      }
      // A style's left indent and the tag's own first-line indent are added up as Word reads them.
      const styled = await failure(() => createDocumentFromMarkdoc(layout('style="Column" indent-first="3"'), { profile: { paragraphStyles: { Column: { indentLeftIn: 3.5 } } } }));
      expect(styled).toMatchObject({ code: 'INVALID_PARAGRAPH_LAYOUT', message: expect.stringContaining('indent-left="3.5" (from style "Column") and indent-first="3": its first line starts 6.5 in') });

      // Up to the edge: 6.25 leaves a quarter inch; with 0.75-inch margins the text is 7 inches wide and 6.5 fits.
      for (const [source, profile] of [[layout('indent-left="6.25"'), undefined], [layout('indent-left="6.5" indent-hanging="6.5"'), { marginsIn: 0.75 }]] as const) {
        const created = await createDocumentFromMarkdoc(source, profile ? { profile } : {});
        expect(created.certificate.passed, source).toBe(true);
      }
      // With 1.5-inch margins the text is 5.5 inches wide, so 5.5 no longer fits.
      const narrow = await failure(() => createDocumentFromMarkdoc(layout('indent-left="5.5"'), { profile: { marginsIn: 1.5 } }));
      expect(narrow).toMatchObject({ code: 'INVALID_PARAGRAPH_LAYOUT', message: expect.stringContaining('the text is 5.5 in wide') });

      // In the profile, paragraphStyles and headingFormats take the same list under the same rule.
      for (const [input, message] of [
        [{ paragraphStyles: { Wide: { indentLeftIn: 6.5 } } }, /paragraphStyles\.Wide indentLeftIn 6\.5: its lines start 6\.5 in from the left margin, which leaves no text width/u],
        [{ paragraphStyles: { Wide: { indentLeftIn: 6.75 } } }, /paragraphStyles\.Wide\.indentLeftIn must be one of 0\.25 to 6\.5 in steps of 0\.25 \(inches\), got 6\.75/u],
        [{ paragraphStyles: { Wide: { indentLeftIn: 3.5, indentHangingIn: 3.75 } } }, /indentHangingIn 3\.75 needs an indentLeftIn of at least 3\.75/u],
        [{ marginsIn: 1.5, paragraphStyles: { Wide: { indentLeftIn: 5.5, indentHangingIn: 5.5 } } }, /the text is 5\.5 in wide/u],
        [{ headingFormats: { 2: { indentLeftIn: 6, indentFirstIn: 0.5 } } }, /headingFormats\.2 indentLeftIn 6 and indentFirstIn 0\.5: its first line starts 6\.5 in/u],
      ] as const) {
        expect(() => resolveCreationProfile(input), JSON.stringify(input)).toThrow(expect.objectContaining({ code: 'INVALID_CREATION_PROFILE', message: expect.stringMatching(message) }));
      }
    },
  );

  test.openspec('[SDX-MDOC-WIDEINDENT-03] pull writes a wide indent back')(
    'Scenario: pull writes a wide indent back',
    async () => {
      const source = '{% paragraph-layout indent-left="3.5" indent-hanging="3.5" %}Alpha.{% /paragraph-layout %}\n';
      const one = await createDocumentFromMarkdoc(source);
      const retyped = await pullCreationEdits({ source, base: one, edited: await editDocument(one.docx, (xml) => xml.replace('Alpha.', 'Gamma.')) });
      expect(retyped).toMatchObject({ complete: true, diagnostics: [], pulledSource: source.replace('Alpha.', 'Gamma.') });
    },
  );

  test('rendered: the party name wraps inside the 3.5-inch column, the label stays at the margin, and the PDF words match', async () => {
    if (!pdfToolsAvailable) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sdx-wide-indents-'));
    try {
      await writeFile(path.join(dir, 'page.mdoc'), SIGNATURE_PAGE);
      await writeFile(path.join(dir, 'profile.json'), JSON.stringify(PROFILE));
      const result = await runCreateCommand([path.join(dir, 'page.mdoc'), path.join(dir, 'out'), '--style-profile', path.join(dir, 'profile.json'), '--require-pdf']);
      expect(result.pdf).toMatchObject({ status: 'passed' });
      const words = await pdfWords(result.outputs.pdf!);
      // 1-inch margin: the margin is at 72 pt and the column at 72 + 3.5 x 72 = 324 pt.
      const sellerTop = words.find((word) => word.text === 'SELLER:')!.yMin;
      for (const [label, first, party] of [['BUYER:', 'NORTHWIND', BUYER], ['SELLER:', 'SOUTHERN', SELLER]] as const) {
        const labelWord = words.find((word) => word.text === label)!;
        expect(Math.abs(labelWord.xMin - 72), label).toBeLessThan(2);
        // The block's own words: from its label's line down to the next block's label (the seller's block is the last).
        const bottom = label === 'BUYER:' ? sellerTop - 1 : Infinity;
        const partyWords = words.filter((word) => word.yMin >= labelWord.yMin - 1 && word.yMin < bottom && word.text !== label);
        expect(partyWords.map((word) => word.text).join(' '), label).toBe(party);
        const firstWord = partyWords.find((word) => word.text === first)!;
        expect(Math.abs(firstWord.xMin - 324), label).toBeLessThan(2);
        expect(Math.abs(firstWord.yMin - labelWord.yMin), label).toBeLessThan(1);
        // The name wraps: each later line starts in the column, never back at the margin.
        const lineStarts = new Map<number, number>();
        for (const word of partyWords) lineStarts.set(Math.round(word.yMin), Math.min(lineStarts.get(Math.round(word.yMin)) ?? Infinity, word.xMin));
        expect(lineStarts.size, label).toBeGreaterThan(1);
        for (const start of lineStarts.values()) expect(Math.abs(start - 324), label).toBeLessThan(2);
      }

      // The README recipe: the By line and its rule start in the column, and the rule stays on the By line (Name: follows on the next line).
      await writeFile(path.join(dir, 'recipe.mdoc'), COLUMN_RECIPE);
      const built = await runCreateCommand([path.join(dir, 'recipe.mdoc'), path.join(dir, 'recipe-out'), '--require-pdf']);
      expect(built.pdf).toMatchObject({ status: 'passed' });
      const recipeWords = await pdfWords(built.outputs.pdf!);
      const by = recipeWords.find((word) => word.text === 'By:')!;
      const name = recipeWords.find((word) => word.text === 'Name:')!;
      expect(Math.abs(by.xMin - 324)).toBeLessThan(2);
      expect(Math.abs(name.xMin - 324)).toBeLessThan(2);
      expect(name.yMin - by.yMin).toBeGreaterThan(0);
      expect(name.yMin - by.yMin).toBeLessThan(20);

      // The width rule is geometric: a quarter-inch column at 6.25 splits its words, and the PDF word check refuses the build.
      await writeFile(path.join(dir, 'narrow.mdoc'), layout('indent-left="6.25"').replace(`PARTY:${TAB}Sample Name`, 'Manufacturing Acquisition Company.'));
      const narrow = await failure(() => runCreateCommand([path.join(dir, 'narrow.mdoc'), path.join(dir, 'narrow-out'), '--require-pdf']));
      expect(narrow?.code).toMatch(/^CREATION_PDF_(?:FAILED|WORDS_MISMATCH)$/u);
      expect(existsSync(path.join(dir, 'narrow-out', 'narrow.docx'))).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);
});

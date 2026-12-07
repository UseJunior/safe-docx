import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { describe, expect } from 'vitest';
import { parseXml, serializeXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { defaultPdfRenderTools } from '../pdf/tools.js';
import { runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc } from './create.js';
import { pullCreationEdits } from './pull.js';

const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: 'Signature Page Recipe',
    story: 'Issue 1709 signature pages from primitives',
    severity: 'normal',
  });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const TAB = '\t';

/**
 * The README's signature-page recipes, read from the README itself so the documented source is the one built here.
 * They are the two `markdoc` blocks after "A signature page.", indented two spaces, with `<TAB>` for a TAB.
 */
function readmeRecipes(): { stacked: string; sideBySide: string } {
  const readme = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../README.md'), 'utf8');
  const start = readme.indexOf('  A signature page.');
  expect(start).toBeGreaterThan(-1);
  const blocks = [...readme.slice(start).matchAll(/^ {2}```markdoc\n([\s\S]*?)^ {2}```$/gmu)].slice(0, 2)
    .map(([, body]) => body!.split('\n').map((line) => line.replace(/^ {2}/u, '')).join('\n').replaceAll('<TAB>', TAB));
  expect(blocks).toHaveLength(2);
  return { stacked: blocks[0]!, sideBySide: blocks[1]! };
}

const { stacked: STACKED, sideBySide: SIDE_BY_SIDE } = readmeRecipes();
const STACKED_DOCUMENT = `# Sample Services Agreement\n\nThe parties sign below.\n\n${STACKED}`;
const SIDE_BY_SIDE_DOCUMENT = `# Sample Services Agreement\n\nThe parties sign below.\n\n${SIDE_BY_SIDE}`;

type Paragraph = { lines: string[]; keepLines: boolean; keepNext: boolean; tabs: string[]; pageBreak: boolean; boldText: string[]; underlinedTabs: number };

const childElements = (node: Node | undefined, name: string) => (node ? Array.from(node.childNodes).filter((child): child is Element => child.nodeType === 1 && (child as Element).localName === name) : []);

/** Each body paragraph's lines (a w:tab as a TAB, a w:br as a line end), keep flags, tab stops, page break, bold text and underlined tab runs. */
async function bodyParagraphs(docx: Buffer): Promise<Paragraph[]> {
  const document = parseXml(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'));
  const body = document.getElementsByTagNameNS(W, 'body')[0]!;
  return childElements(body, 'p').map((paragraph) => {
    const pPr = childElements(paragraph, 'pPr')[0];
    let text = '';
    let pageBreak = false;
    let underlinedTabs = 0;
    const boldText: string[] = [];
    for (const run of childElements(paragraph, 'r')) {
      const rPr = childElements(run, 'rPr')[0];
      for (const child of Array.from(run.childNodes).filter((node): node is Element => node.nodeType === 1)) {
        if (child.localName === 't') {
          text += child.textContent ?? '';
          if (childElements(rPr, 'b').length > 0) boldText.push(child.textContent ?? '');
        } else if (child.localName === 'tab') {
          text += TAB;
          if (childElements(rPr, 'u').some((u) => u.getAttributeNS(W, 'val') !== 'none')) underlinedTabs += 1;
        } else if (child.localName === 'br') {
          if (child.getAttributeNS(W, 'type') === 'page') pageBreak = true;
          else text += '\n';
        }
      }
    }
    return {
      lines: text.split('\n'),
      keepLines: childElements(pPr, 'keepLines').length > 0,
      keepNext: childElements(pPr, 'keepNext').length > 0,
      tabs: childElements(childElements(pPr, 'tabs')[0], 'tab').map((tab) => `${tab.getAttributeNS(W, 'val')}@${tab.getAttributeNS(W, 'pos')}`),
      pageBreak: pageBreak || childElements(pPr, 'pageBreakBefore').length > 0,
      boldText,
      underlinedTabs,
    };
  });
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

describe('Signature page recipe (issue 1709)', () => {
  test('stacked signature blocks: one kept paragraph per party, after a page break, with an underlined rule', async () => {
    const created = await createDocumentFromMarkdoc(STACKED_DOCUMENT);
    const paragraphs = await bodyParagraphs(created.docx);
    const provider = paragraphs.findIndex((paragraph) => paragraph.lines[0] === 'SAMPLE PROVIDER LLC');
    const customer = paragraphs.findIndex((paragraph) => paragraph.lines[0] === 'SAMPLE CUSTOMER INC.');
    expect(provider).toBeGreaterThan(-1);
    expect(customer).toBe(provider + 1);

    // Party, By, Name and Title read back in order, with an entity's own By line before the signing line.
    expect(paragraphs[provider]!.lines).toEqual(['SAMPLE PROVIDER LLC', `By: ${TAB}`, 'Name: [Name]', 'Title: [Title]']);
    expect(paragraphs[customer]!.lines).toEqual(['SAMPLE CUSTOMER INC.', 'By: Sample Parent LP, its Manager', `By: ${TAB}`, 'Name: [Name]', 'Title: [Title]']);
    // The party name is bold, and the TAB after By: is underlined, so it draws the rule up to the 3.5-inch stop.
    for (const index of [provider, customer]) {
      expect(paragraphs[index]!.boldText.join('')).toBe(paragraphs[index]!.lines[0]);
      expect(paragraphs[index]!.underlinedTabs).toBe(1);
      expect(paragraphs[index]!.tabs).toEqual(['left@5040']);
      expect(paragraphs[index]!.keepLines).toBe(true);
    }
    // The first block keeps with the second, and the page break comes after the legend and before both blocks.
    expect(paragraphs[provider]!.keepNext).toBe(true);
    const breakAt = paragraphs.findIndex((paragraph) => paragraph.pageBreak);
    expect(breakAt).toBeGreaterThan(paragraphs.findIndex((paragraph) => paragraph.lines[0] === '[Signature page follows.]'));
    expect(breakAt).toBeLessThanOrEqual(provider);
    expect(paragraphs.slice(breakAt + 1, provider).every((paragraph) => paragraph.lines.join('') === '')).toBe(true);
  });

  test('two blocks side by side: one paragraph, three stops, no table', async () => {
    const created = await createDocumentFromMarkdoc(SIDE_BY_SIDE_DOCUMENT);
    const xml = await (await JSZip.loadAsync(created.docx)).file('word/document.xml')!.async('string');
    expect(parseXml(xml).getElementsByTagNameNS(W, 'tbl').length).toBe(0);
    const block = (await bodyParagraphs(created.docx)).find((paragraph) => paragraph.lines[0]!.startsWith('SAMPLE PROVIDER LLC'))!;
    expect(block.tabs).toEqual(['left@4320', 'left@5040', 'left@9360']);
    expect(block.lines).toEqual([
      `SAMPLE PROVIDER LLC${TAB}${TAB}SAMPLE CUSTOMER INC.`,
      `By: ${TAB}${TAB}By: ${TAB}`,
      `Name: [Name]${TAB}${TAB}Name: [Name]`,
      `Title: [Title]${TAB}${TAB}Title: [Title]`,
    ]);
    expect(block.underlinedTabs).toBe(2);
    expect(block.keepLines).toBe(true);
  });

  test('pull writes an edit to a signature block back into the recipe source', async () => {
    for (const source of [STACKED_DOCUMENT, SIDE_BY_SIDE_DOCUMENT]) {
      const base = await createDocumentFromMarkdoc(source);
      const unchanged = await pullCreationEdits({ source, base, edited: base.docx });
      expect(unchanged).toMatchObject({ complete: true, changes: [], diagnostics: [] });
      const zip = await JSZip.loadAsync(base.docx);
      const xml = await zip.file('word/document.xml')!.async('string');
      expect(xml.split('SAMPLE PROVIDER LLC')).toHaveLength(2);
      zip.file('word/document.xml', xml.replace('SAMPLE PROVIDER LLC', 'SAMPLE VENDOR LLC'));
      const edited = await zip.generateAsync({ type: 'nodebuffer' });
      const renamed = await pullCreationEdits({ source, base, edited });
      expect(renamed).toMatchObject({ complete: true, diagnostics: [], pulledSource: source.replace('SAMPLE PROVIDER LLC', 'SAMPLE VENDOR LLC') });
    }
  });

  test('pull writes a filled-in name back as plain text, and reports text typed inside the highlighted fill-in', async () => {
    const base = await createDocumentFromMarkdoc(STACKED_DOCUMENT);
    const xml = await (await JSZip.loadAsync(base.docx)).file('word/document.xml')!.async('string');
    const fillRun = '<w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t xml:space="preserve">[Name]</w:t></w:r>';
    expect(xml.split(fillRun)).toHaveLength(3);
    const editFirst = async (replacement: string) => {
      const zip = await JSZip.loadAsync(base.docx);
      zip.file('word/document.xml', xml.replace(fillRun, replacement));
      return pullCreationEdits({ source: STACKED_DOCUMENT, base, edited: await zip.generateAsync({ type: 'nodebuffer' }) });
    };
    const firstName = 'Name: {% fill %}Name{% /fill %}';
    // A reviewer replaces the provider's fill-in with the signer's name: the fill-in becomes plain text.
    const filled = await editFirst('<w:r><w:t xml:space="preserve">Jane Doe</w:t></w:r>');
    expect(filled).toMatchObject({ complete: true, diagnostics: [], pulledSource: STACKED_DOCUMENT.replace(firstName, 'Name: Jane Doe') });
    // Typed inside the fill-in, the name keeps the highlight: pull writes it as plain text and reports the highlight it drops.
    const typed = await editFirst('<w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t xml:space="preserve">Jane Doe</w:t></w:r>');
    expect(typed.complete).toBe(false);
    expect(typed.pulledSource).toBe(STACKED_DOCUMENT.replace(firstName, 'Name: Jane Doe'));
    expect(typed.diagnostics.map((diagnostic) => diagnostic.code)).toContain('PULL_DIRECT_FORMATTING');
  });

  test('pull writes a party copied in Word only in part and reports the difference', async () => {
    const base = await createDocumentFromMarkdoc(STACKED_DOCUMENT);
    const zip = await JSZip.loadAsync(base.docx);
    const document = parseXml(await zip.file('word/document.xml')!.async('string'));
    const provider = Array.from(document.getElementsByTagNameNS(W, 'p')).find((paragraph) => paragraph.textContent?.startsWith('SAMPLE PROVIDER LLC'))!;
    provider.parentNode!.insertBefore(provider.cloneNode(true), provider.nextSibling);
    zip.file('word/document.xml', serializeXml(document));
    const copied = await pullCreationEdits({ source: STACKED_DOCUMENT, base, edited: await zip.generateAsync({ type: 'nodebuffer' }) });
    expect(copied.complete).toBe(false);
    expect(copied.diagnostics.length).toBeGreaterThan(0);
    // The copy reaches the source, but without its underlined rule: the two {% u %} rules are the original blocks'.
    const written = copied.pulledSource ?? '';
    expect(written.split('SAMPLE PROVIDER LLC').length - 1).toBe(2);
    expect(written.split('{% u %}').length - 1).toBe(2);
    // Its fill-ins arrive as literal bracketed text.
    expect(written).toContain('Name: \\[Name\\]\\\nTitle: \\[Title\\]{% /paragraph-layout %}');
  });

  test('rendered: the blocks pass --require-pdf, the second column starts at 3.5 inches, and keep-lines holds a block on one page', async () => {
    if (!pdfToolsAvailable) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sdx-signature-page-'));
    try {
      const build = async (name: string, source: string) => {
        await writeFile(path.join(dir, `${name}.mdoc`), source);
        const result = await runCreateCommand([path.join(dir, `${name}.mdoc`), path.join(dir, `${name}-out`), '--require-pdf']);
        expect(result.pdf).toMatchObject({ status: 'passed' });
        return pdfWords(result.outputs.pdf!);
      };

      // The stacked blocks start the page after the legend.
      const stacked = await build('stacked', STACKED_DOCUMENT);
      const legendPage = stacked.find((word) => word.text === '[Signature')!.page;
      expect(stacked.filter((word) => ['SAMPLE', 'Title:'].includes(word.text)).every((word) => word.page === legendPage + 1)).toBe(true);

      // Side by side: each second-column word starts at the 3.5-inch stop (1-inch margin, so 324 pt), on its first-column line.
      const columns = await build('columns', SIDE_BY_SIDE_DOCUMENT);
      for (const label of ['SAMPLE', 'By:', 'Name:', 'Title:']) {
        const [left, right] = columns.filter((word) => word.text === label);
        expect(left!.xMin).toBeLessThan(80);
        expect(Math.abs(right!.xMin - 324)).toBeLessThan(2);
        expect(Math.abs(right!.yMin - left!.yMin)).toBeLessThan(1);
      }

      // 27 paragraphs before a block leave room for only its first lines on page 1 (Letter, the default profile).
      // Without keep-lines the block splits across the page break; with it, the block moves whole to page 2.
      const filler = Array.from({ length: 27 }, (_, index) => `Filler line ${index}.\n`).join('\n');
      const provider = STACKED.split('\n\n').find((part) => part.includes('SAMPLE PROVIDER LLC'))!.replace(' keep-with-next=true', '');
      const pagesOf = (words: Array<{ page: number; text: string }>) => ['SAMPLE', 'Title:'].map((text) => words.find((word) => word.text === text)!.page);
      expect(pagesOf(await build('split', `${filler}\n${provider.replace(' keep-lines=true', '')}\n`))).toEqual([0, 1]);
      expect(pagesOf(await build('kept', `${filler}\n${provider}\n`))).toEqual([1, 1]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);
});

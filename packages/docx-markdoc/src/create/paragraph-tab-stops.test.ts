import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { describe, expect } from 'vitest';
import { parseXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { creationGrammarHelp } from '../cli-help.js';
import { defaultPdfRenderTools } from '../pdf/tools.js';
import { requiredPdfText, runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc, type CreateDocumentOptions, type CreationCertificate } from './create.js';
import type { CreationLowering } from './lower.js';
import { comparePdfWords, projectSourceText } from './oracle.js';
import { pullCreationEdits } from './pull.js';
import { paragraphLayoutReadback } from './readback.js';

const TEST_FEATURE = 'add-created-paragraph-tab-stops';
const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Issue 1710 tab stops on created paragraph layout',
    severity: 'critical',
  })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.3.1.38' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const TAB = '\t';

/**
 * A synthetic services agreement built from primitives only: an exhibit index
 * (a left stop at the hanging indent), a contents line (a left stop for the
 * number and a right stop with a dot leader at the right margin), and a
 * signature line (an underscore leader up to a stop).
 */
const AGREEMENT = [
  '---',
  'title: Sample Services Agreement',
  '---',
  '',
  '# Sample Services Agreement',
  '',
  '## Exhibits',
  '',
  '{% paragraph-layout align="left" indent-left="1.5" indent-hanging="1.5" tabs="1.5 left" %}',
  `Exhibit A${TAB}Form of Statement of Work`,
  '',
  `Exhibit B${TAB}Form of **Acceptance** Certificate`,
  '{% /paragraph-layout %}',
  '',
  `{% paragraph-layout align="left" tabs="0.5 left, 6.5 right dot" %}1.${TAB}Definitions${TAB}1{% /paragraph-layout %}`,
  '',
  'The Supplier shall perform the Services described in each Statement of Work.',
  '',
  `{% paragraph-layout align="left" tabs="3.5 left underscore" %}By:${TAB}{% /paragraph-layout %}`,
  '',
].join('\n');

/** A title long enough to wrap at a 1.5-inch title column. */
const LONG_TITLE = 'Fees, Expenses and the Invoicing, Payment and Late-Payment Terms That Apply to Every Statement of Work Issued Under This Agreement';
const WRAPPING = [
  `{% paragraph-layout align="left" indent-left="1.5" indent-hanging="1.5" tabs="1.5 left" %}Schedule 1${TAB}${LONG_TITLE}{% /paragraph-layout %}`,
  '',
  `{% paragraph-layout align="left" tabs="0.5 left, 6.5 right dot" %}1.${TAB}Definitions${TAB}17{% /paragraph-layout %}`,
  '',
  // The README's signature-line recipe, followed by a paragraph it keeps with.
  `{% paragraph-layout align="left" tabs="3.5 left underscore" keep-with-next=true %}By:${TAB}\\`,
  'Name: Jane Doe\\',
  'Title: Chief Executive Officer{% /paragraph-layout %}',
  '',
  'Date: 1 January 2027',
  '',
].join('\n');

// What LibreOffice's text layer does around a leader, rendered for real: a word that runs past the first stop
// reaches the dotted one, a cross-reference copies a tabbed heading, a footnote number sits beside a leader, and an
// ordinary paragraph holds the leader's own character.
const LEADER_EDGES = [
  `## A${TAB}B {% #ab %}`,
  '',
  `{% paragraph-layout tabs="6.5 right dot" %}See {% xref to="ab" show="text" /%}${TAB}17{% /paragraph-layout %}`,
  '',
  `{% paragraph-layout tabs="0.5 left, 6.5 right dot" %}Definitions${TAB}17{% /paragraph-layout %}`,
  '',
  `{% paragraph-layout tabs="3 left dot" %}Alpha${TAB}Beta{% /paragraph-layout %}`,
  '',
  'See Alpha...Beta here.',
  '',
  `{% paragraph-layout tabs="3 left dot" %}Gamma{% fnref id="one" /%}${TAB}Delta{% /paragraph-layout %}`,
  '',
  `{% paragraph-layout tabs="3 left dot" %}Kappa${TAB}{% fnref id="two" /%}Lambda{% /paragraph-layout %}`,
  '',
  '{% footnote id="one" %}First note.{% /footnote %}',
  '',
  '{% footnote id="two" %}Second note.{% /footnote %}',
  '',
].join('\n');

// Leaders on two pages with no unchanged word between them: TABs inside paragraphs, and a TAB that ends the last
// paragraph of a page next to one that starts the first paragraph of the next.
const PAGE_EDGES = [
  `{% paragraph-layout tabs="3 left dot" %}Alpha${TAB}Beta{% /paragraph-layout %}`,
  '',
  '{% page-break /%}',
  '',
  `{% paragraph-layout tabs="3 left dot" %}Gamma${TAB}Delta{% /paragraph-layout %}`,
  '',
  `{% paragraph-layout tabs="3 left dot" %}Eta&#9;{% /paragraph-layout %}`,
  '',
  '{% page-break /%}',
  '',
  `{% paragraph-layout tabs="3 left underscore" %}&#9;Theta{% /paragraph-layout %}`,
  '',
  `{% paragraph-layout tabs="3 left dot" %}Iota&#9;{% /paragraph-layout %}`,
  '',
  '{% page-break /%}',
  '',
  `{% paragraph-layout tabs="3 left underscore" %}&#9; Kappa{% /paragraph-layout %}`,
  '',
].join('\n');

// Many consecutive tabbed paragraphs over several pages: each one's words and leader differ from the source words
// as read, with no unchanged word between them.
const MANY_LEADERS = Array.from({ length: 67 }, (_, index) => `{% paragraph-layout tabs="3 left dot" %}Alpha${index}${TAB}Beta${index}{% /paragraph-layout %}\n`).join('\n');

type BodyParagraph = { text: string; style?: string; jc?: string; ind?: Record<string, string>; tabs: Array<Record<string, string>>; runs: string[] };

const attributesOf = (element: Element) => Object.fromEntries(Array.from(element.attributes).map((attribute) => [attribute.localName, attribute.value]));
const childElements = (node: Node | undefined, name: string) => (node ? Array.from(node.childNodes).filter((child): child is Element => child.nodeType === 1 && (child as Element).localName === name) : []);

/** Every body paragraph's text (a w:tab as a TAB), style, direct w:jc, w:ind and tab stops, and run kinds, read through the DOM. */
async function bodyParagraphs(docx: Buffer): Promise<BodyParagraph[]> {
  const document = parseXml(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'));
  const body = document.getElementsByTagNameNS(W, 'body')[0]!;
  return childElements(body, 'p').map((paragraph) => {
    const pPr = childElements(paragraph, 'pPr')[0];
    const style = childElements(pPr, 'pStyle')[0];
    const jc = childElements(pPr, 'jc')[0];
    const ind = childElements(pPr, 'ind')[0];
    const runs = childElements(paragraph, 'r').flatMap((run) => Array.from(run.childNodes)
      .filter((child): child is Element => child.nodeType === 1 && ['t', 'tab'].includes((child as Element).localName))
      .map((child) => (child.localName === 'tab' ? TAB : child.textContent ?? '')));
    return {
      text: runs.join(''),
      ...(style ? { style: style.getAttributeNS(W, 'val') ?? '' } : {}),
      ...(jc ? { jc: jc.getAttributeNS(W, 'val') ?? '' } : {}),
      ...(ind ? { ind: attributesOf(ind) } : {}),
      tabs: childElements(childElements(pPr, 'tabs')[0], 'tab').map(attributesOf),
      runs: runs.map((run) => (run === TAB ? 'tab' : 'text')),
    };
  });
}

const holding = (paragraphs: BodyParagraph[], start: string) => paragraphs.find((paragraph) => paragraph.text.startsWith(start));

async function failure(source: string, options?: CreateDocumentOptions): Promise<{ code?: string; message: string; details?: unknown } | undefined> {
  return createDocumentFromMarkdoc(source, options).then(() => undefined, (error: { code?: string; message: string; details?: unknown }) => error);
}

async function verificationFailure(source: string, options: CreateDocumentOptions): Promise<CreationCertificate> {
  const error = await failure(source, options);
  expect(error?.code).toBe('CREATION_VERIFICATION_FAILED');
  return error!.details as CreationCertificate;
}

async function editDocument(docx: Buffer, change: (xml: string) => string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  zip.file('word/document.xml', change(await zip.file('word/document.xml')!.async('string')));
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** Replace exactly one occurrence, so an edit that misses its target fails loudly. */
function once(xml: string, before: string, after: string): string {
  const at = xml.indexOf(before);
  if (at === -1 || xml.indexOf(before, at + 1) !== -1) throw new Error(`edit target must occur once: ${before}`);
  return xml.slice(0, at) + after + xml.slice(at + before.length);
}

/** The w:p element whose text holds `text`. */
function paragraphHolding(xml: string, text: string): string {
  const at = xml.indexOf(text);
  if (at === -1) throw new Error(`no paragraph holds ${text}`);
  const start = xml.lastIndexOf('<w:p>', at);
  return xml.slice(start, xml.indexOf('</w:p>', at) + '</w:p>'.length);
}

/** A lowering transform that rewrites the first paragraph spec with tab stops. */
function rewriteFirstTabbed(change: (paragraph: { tabs?: unknown; runs: Array<Record<string, unknown>> }) => void) {
  return (lowering: CreationLowering): CreationLowering => {
    const spec = structuredClone(lowering.spec) as unknown as { sections: Array<{ blocks: Array<{ tabs?: unknown; runs: Array<Record<string, unknown>> }> }> };
    const target = spec.sections.flatMap((section) => section.blocks).find((block) => block.tabs !== undefined);
    expect(target).toBeDefined();
    change(target!);
    return { ...lowering, spec: spec as unknown as CreationLowering['spec'] };
  };
}

const tools = defaultPdfRenderTools();
const pdftotext = tools.resolve('pdftotext');
const pdfToolsAvailable = Boolean(tools.resolve('soffice') && pdftotext && existsSync(pdftotext));

/** Every word of a PDF with its box, from pdftotext -bbox. */
async function pdfWords(pdf: string): Promise<Array<{ xMin: number; yMin: number; xMax: number; text: string }>> {
  const result = await tools.run(pdftotext!, ['-bbox', pdf, '-']);
  expect(result.code, result.stderr).toBe(0);
  return [...result.stdout.matchAll(/<word xMin="([^"]+)" yMin="([^"]+)" xMax="([^"]+)" yMax="[^"]+">([^<]+)<\/word>/gu)]
    .map(([, xMin, yMin, xMax, text]) => ({ xMin: Number(xMin), yMin: Number(yMin), xMax: Number(xMax), text: text! }));
}

const STYLE_PROFILE = { paragraphStyles: { 'Contents Line': { align: 'left', tabs: '0.5 left, 6.5 right dot' } } } as const;

describe('Traceability: tab stops on created paragraph layout', () => {
  test.openspec('[SDX-MDOC-PARATABS-01] paragraph-layout tabs write tab stops and tab runs, verified')(
    'Scenario: paragraph-layout tabs write tab stops and tab runs, verified',
    async () => {
      const created = await createDocumentFromMarkdoc(AGREEMENT);
      expect(created.certificate.passed).toBe(true);

      const paragraphs = await bodyParagraphs(created.docx);
      // An exhibit index: the hanging indent and a left stop at the same 1.5 inches (2160 twips); the label, one w:tab, the title.
      expect(holding(paragraphs, 'Exhibit A')).toEqual({
        text: `Exhibit A${TAB}Form of Statement of Work`,
        style: 'BodyText',
        jc: 'left',
        ind: { left: '2160', hanging: '2160' },
        tabs: [{ val: 'left', pos: '2160' }],
        runs: ['text', 'tab', 'text'],
      });
      // Bold in the title stays a run of its own, after the tab.
      expect(holding(paragraphs, 'Exhibit B')).toMatchObject({ runs: ['text', 'tab', 'text', 'text', 'text'], tabs: [{ val: 'left', pos: '2160' }] });
      // A contents line: a left stop for the title and a right stop with a dot leader at the right margin (6.5 inches).
      expect(holding(paragraphs, '1.')).toMatchObject({
        text: `1.${TAB}Definitions${TAB}1`,
        tabs: [{ val: 'left', pos: '720' }, { val: 'right', pos: '9360', leader: 'dot' }],
        runs: ['text', 'tab', 'text', 'tab', 'text'],
      });
      // A signature line: a TAB that ends the paragraph runs an underscore leader up to the stop.
      expect(holding(paragraphs, 'By:')).toMatchObject({ text: `By:${TAB}`, tabs: [{ val: 'left', pos: '5040', leader: 'underscore' }], runs: ['text', 'tab'] });
      // No other paragraph has tab stops, and a TAB outside a paragraph-layout stays a character, as before.
      expect(paragraphs.filter((paragraph) => paragraph.tabs.length > 0)).toHaveLength(4);
      const plain = await createDocumentFromMarkdoc(`A${TAB}B\n`);
      expect((await bodyParagraphs(plain.docx))[0]).toMatchObject({ runs: ['text'], tabs: [] });

      // The read-back and the round trip compare the stops and the count of tab runs, with their controls.
      expect(created.readback.layouts.filter((layout) => layout !== null)).toEqual([
        'jc=left ind.left=2160 ind.hanging=2160 tab.left=2160 tabRuns=1',
        'jc=left ind.left=2160 ind.hanging=2160 tab.left=2160 tabRuns=1',
        'jc=left tab.left=720 tab.right=9360/dot tabRuns=2',
        'jc=left tab.left=5040/underscore tabRuns=1',
      ]);
      expect(created.certificate.checks.readback).toMatchObject({ passed: true, layouts: { paragraphs: 4, negativeControlDetected: true } });
      expect(created.certificate.checks.roundTrip.paragraphLayout).toEqual({
        passed: true,
        paragraphs: { expected: 4, actual: 4 },
        mismatches: [],
        negativeControls: { changedLayout: true, droppedParagraph: true, movedLayout: true },
      });
      // The source oracle reads each paragraph's stops and TABs straight from the source.
      const oracle = projectSourceText(AGREEMENT).body.filter((paragraph) => paragraph.layout !== undefined);
      expect(oracle.map((paragraph) => [paragraph.layout, paragraph.line])).toEqual([
        ['jc=left ind.left=2160 ind.hanging=2160 tab.left=2160 tabRuns=1', 10],
        ['jc=left ind.left=2160 ind.hanging=2160 tab.left=2160 tabRuns=1', 12],
        ['jc=left tab.left=720 tab.right=9360/dot tabRuns=2', 15],
        ['jc=left tab.left=5040/underscore tabRuns=1', 19],
      ]);

      // Every alignment and leader, a TAB inside bold, a TAB before a line break, and a TAB written as &#9;.
      const every = await createDocumentFromMarkdoc([
        `{% paragraph-layout tabs="1 left, 2 center hyphen, 3.25 right underscore, 5 decimal dot" %}**A${TAB}B**${TAB}C${TAB}D\\`,
        `E&#9;F{% /paragraph-layout %}`,
        '',
      ].join('\n'));
      expect(every.certificate.passed).toBe(true);
      expect((await bodyParagraphs(every.docx))[0]).toMatchObject({
        text: `A${TAB}B${TAB}C${TAB}DE${TAB}F`,
        tabs: [{ val: 'left', pos: '1440' }, { val: 'center', pos: '2880', leader: 'hyphen' }, { val: 'right', pos: '4680', leader: 'underscore' }, { val: 'decimal', pos: '7200', leader: 'dot' }],
      });
      expect(every.readback.layouts[0]).toBe('tab.left=1440 tab.center=2880/hyphen tab.right=4680/underscore tab.decimal=7200/dot tabRuns=4');
      // A tab run keeps the formatting of the text it sits in, as Word writes a TAB typed there: bold inside bold, and
      // underlined inside {% u %}, so the underline runs across the tab's gap.
      const tabRunProperties = async (docx: Buffer) => {
        const xml = parseXml(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'));
        return Array.from(xml.getElementsByTagName('w:tab'))
          .filter((tab) => tab.parentNode?.nodeName === 'w:r')
          .map((tab) => Array.from((tab.parentNode as Element).getElementsByTagName('w:rPr')[0]?.childNodes ?? []).map((node) => node.nodeName).filter((name) => name.startsWith('w:')).join(' '));
      };
      expect(await tabRunProperties(every.docx)).toEqual(['w:b w:bCs', '', '', '']);
      const underlined = await createDocumentFromMarkdoc(`{% paragraph-layout tabs="3.5 left" %}By: {% u %}${TAB}{% /u %}{% /paragraph-layout %}\n`);
      expect(underlined.certificate.passed).toBe(true);
      expect(await tabRunProperties(underlined.docx)).toEqual(['w:u']);

      // A text cross-reference copies a tabbed heading's text into the reference's result: only the paragraph's own
      // TAB is a tab run, and the source oracle counts only that one.
      const xref = await createDocumentFromMarkdoc(`## A${TAB}B {% #ab %}\n\n{% paragraph-layout tabs="3 left dot" %}See${TAB}{% xref to="ab" show="text" /%}.{% /paragraph-layout %}\n`);
      expect(xref.certificate.passed).toBe(true);
      expect(xref.readback.paragraphs[1]).toBe(`See${TAB}A${TAB}B.`);
      expect(xref.readback.layouts[1]).toBe('tab.left=4320/dot tabRuns=1');

      const help = creationGrammarHelp().join('\n');
      expect(help).toContain('tabs="<stops>"');
      expect(help).toContain('alignment left | center | right | decimal');
      expect(help).not.toContain('front-list');
    },
  );

  test.openspec('[SDX-MDOC-PARATABS-02] tab stops place text where they say in a rendered page')(
    'Scenario: tab stops place text where they say in a rendered page',
    async () => {
      const created = await createDocumentFromMarkdoc(WRAPPING);
      expect(created.certificate.passed).toBe(true);
      const [entry] = await bodyParagraphs(created.docx);
      // Every line after the first starts at the left indent, which is the tab stop.
      expect(entry!.ind).toEqual({ left: '2160', hanging: '2160' });
      expect(entry!.tabs).toEqual([{ val: 'left', pos: entry!.ind!.left }]);
      const signature = (await bodyParagraphs(created.docx)).find((paragraph) => paragraph.text.startsWith('By:'))!;
      expect(signature).toMatchObject({ text: `By:${TAB}Name: Jane DoeTitle: Chief Executive Officer`, tabs: [{ val: 'left', pos: '5040', leader: 'underscore' }] });
      expect(created.readback.layouts.find((layout) => layout?.includes('underscore'))).toBe('jc=left tab.left=5040/underscore keepNext tabRuns=1');
      // A TAB renders as space or a leader, never as text: the PDF check requires each side of one on its own.
      expect(requiredPdfText(created)).toEqual(['Schedule 1', LONG_TITLE, 'Date: 1 January 2027']);
      // LibreOffice draws a leader as a run of its character joined to the words around the TAB. The word check reads a
      // PDF word back as the words either side of a TAB only when it is exactly those words joined by a run of one of
      // the paragraph's leader characters; which stop a TAB reaches is left to the layout checks.
      const contents = [`{% paragraph-layout tabs="0.5 left, 6.5 right dot" %}1.${TAB}Definitions${TAB}17{% /paragraph-layout %}`, '', 'See Alpha...Beta here.', ''].join('\n');
      const projected = projectSourceText(contents, { reader: 'libreoffice' });
      expect(projected.tabLeaders).toEqual(['.']);
      expect(projected.body[0]!.leaderTabs).toEqual({ offsets: [2, 14], leaders: '.' });
      const page = (contentsLine: string, other: string) => [`${contentsLine}\n${other}\n`];
      const ordinary = 'See Alpha...Beta here.';
      expect(comparePdfWords(projected, page('1. Definitions..........17', ordinary))).toMatchObject({ passed: true, normalization: expect.stringContaining('tab leader') });
      // Text that runs past the first stop reaches the dotted one; with no leader drawn the words stand apart.
      expect(comparePdfWords(projected, page('1.......Definitions..17', ordinary)).passed).toBe(true);
      expect(comparePdfWords(projected, page('1. Definitions 17', ordinary)).passed).toBe(true);
      // A changed word beside the leader, or a leader of another character, fails.
      expect(comparePdfWords(projected, page('1. Definitions..........18', ordinary))).toMatchObject({ passed: false, unexplainedExtra: [{ words: 'Definitions..........18' }] });
      expect(comparePdfWords(projected, page('1. Definitions__________17', ordinary)).passed).toBe(false);
      // Punctuation in an ordinary paragraph is compared as it is: dropped, added or lengthened, it fails.
      for (const other of ['See Alpha Beta here.', 'See AlphaBeta here.', 'See Alpha.....Beta here.', 'See Alpha...Beta here...']) {
        expect(comparePdfWords(projected, page('1. Definitions..........17', other)).passed, other).toBe(false);
      }
      for (const [written, drawn] of [['Alpha Beta', 'Alpha...Beta'], ['Alpha..Beta', 'Alpha...Beta']] as const) {
        const other = projectSourceText(contents.replace('Alpha...Beta', written), { reader: 'libreoffice' });
        expect(comparePdfWords(other, page('1. Definitions..........17', `See ${drawn} here.`)).passed, written).toBe(false);
      }
      for (const leader of ['hyphen', 'underscore'] as const) {
        const char = leader === 'hyphen' ? '-' : '_';
        const other = projectSourceText(contents.replace(' dot', ` ${leader}`).replace('Alpha...Beta', `Alpha${char.repeat(3)}Beta`), { reader: 'libreoffice' });
        expect(comparePdfWords(other, page(`1. Definitions${char.repeat(9)}17`, `See Alpha${char.repeat(3)}Beta here.`)).passed, leader).toBe(true);
        expect(comparePdfWords(other, page(`1. Definitions${char.repeat(9)}17`, 'See Alpha Beta here.')).passed, leader).toBe(false);
        expect(comparePdfWords(other, page(`1. Definitions${char.repeat(9)}17`, `See Alpha${char.repeat(2)}Beta here.`)).passed, leader).toBe(false);
      }
      // A TAB that ends a paragraph draws its leader after the last word.
      const byLine = projectSourceText(`{% paragraph-layout tabs="3.5 left underscore" %}By:${TAB}{% /paragraph-layout %}\n`, { reader: 'libreoffice' });
      expect(comparePdfWords(byLine, ['By:______________\n']).passed).toBe(true);
      expect(comparePdfWords(byLine, ['By______________\n']).passed).toBe(false);
      // A TAB a text cross-reference copies from its target is no TAB of the paragraph's: it expects no leader.
      const heading = `## A${TAB}B {% #ab %}\n\n`;
      const referenced = projectSourceText(`${heading}{% paragraph-layout tabs="3 left dot" %}See {% xref to="ab" show="text" /%}.{% /paragraph-layout %}\n`, { reader: 'libreoffice' });
      expect(referenced.body[1]!.leaderTabs).toBeUndefined();
      expect(comparePdfWords(referenced, ['A B\nSee A B.\n']).passed).toBe(true);
      expect(comparePdfWords(referenced, ['A B\nSee A...B.\n']).passed).toBe(false);
      const followed = projectSourceText(`${heading}{% paragraph-layout tabs="3 left dot" %}See {% xref to="ab" show="text" /%}${TAB}9{% /paragraph-layout %}\n`, { reader: 'libreoffice' });
      expect(followed.body[1]!.leaderTabs).toEqual({ offsets: [7], leaders: '.' });
      expect(comparePdfWords(followed, ['A B\nSee A B.......9\n']).passed).toBe(true);
      expect(comparePdfWords(followed, ['A B\nSee A.....B 9\n']).passed).toBe(false);
      // pdftotext may break the line on either side of a leader, or print it on its own; a footnote number may sit
      // beside it. Each still reads as the words around the TAB, and a word changed there still fails.
      const broken = projectSourceText(`{% paragraph-layout tabs="3 left dot" %}Alpha${TAB}Beta{% /paragraph-layout %}\n\nSee Alpha Beta here.\n`, { reader: 'libreoffice' });
      for (const drawn of ['Alpha.....Beta', 'Alpha..... Beta', 'Alpha .....Beta', 'Alpha ..... Beta', 'Alpha\n.....Beta', 'Alpha Beta']) {
        expect(comparePdfWords(broken, [`${drawn}\nSee Alpha Beta here.\n`]).passed, drawn).toBe(true);
      }
      for (const drawn of ['Alpha.....Bet', 'Alpha_____Beta', 'Alpha.....Beta.....']) {
        expect(comparePdfWords(broken, [`${drawn}\nSee Alpha Beta here.\n`]).passed, drawn).toBe(false);
      }
      // A leader's character added to an ordinary paragraph that holds the same words still fails.
      expect(comparePdfWords(broken, ['Alpha.....Beta\nSee Alpha...Beta here.\n']).passed).toBe(false);
      expect(comparePdfWords(broken, ['Alpha.....Beta\nSee Alpha ... Beta here.\n']).passed).toBe(false);
      // A TAB that ends or starts a paragraph draws its leader on its own paragraph's side, apart from the next or
      // previous paragraph's words, and on that paragraph's page.
      const trailing = projectSourceText(`{% paragraph-layout tabs="3 left dot" %}Alpha&#9;{% /paragraph-layout %}\n\nBeta\n`, { reader: 'libreoffice' });
      expect(comparePdfWords(trailing, ['Alpha.....\nBeta\n']).passed).toBe(true);
      expect(comparePdfWords(trailing, ['Alpha .....\nBeta\n']).passed).toBe(true);
      for (const drawn of ['Alpha.....Beta', 'Alpha .....Beta']) expect(comparePdfWords(trailing, [`${drawn}\n`]).passed, drawn).toBe(false);
      expect(comparePdfWords(trailing, ['Alpha\n', '..... Beta\n']).passed).toBe(false);
      const leading = projectSourceText(`Alpha\n\n{% paragraph-layout tabs="3 left dot" %}&#9;Beta{% /paragraph-layout %}\n`, { reader: 'libreoffice' });
      expect(comparePdfWords(leading, ['Alpha\n.....Beta\n']).passed).toBe(true);
      for (const drawn of ['Alpha.....Beta', 'Alpha..... Beta']) expect(comparePdfWords(leading, [`${drawn}\n`]).passed, drawn).toBe(false);
      // One TAB draws one leader: a second run beside it, glued or apart, is extra.
      for (const drawn of ['Alpha..... .....Beta', 'Alpha..... ..... Beta', 'Alpha ..... .....Beta']) {
        expect(comparePdfWords(broken, [`${drawn}\nSee Alpha Beta here.\n`]).passed, drawn).toBe(false);
      }
      // A long stretch of tabbed paragraphs with no unchanged word between them is read paragraph by paragraph.
      const manyProjected = projectSourceText(MANY_LEADERS, { reader: 'libreoffice' });
      const manyLines = Array.from({ length: 67 }, (_, index) => `Alpha${index}.....Beta${index}`);
      expect(comparePdfWords(manyProjected, [manyLines.slice(0, 30).join('\n'), manyLines.slice(30).join('\n')]).passed).toBe(true);
      expect(comparePdfWords(manyProjected, [manyLines.slice(0, 30).join('\n'), manyLines.slice(30).join('\n').replace('Beta66', 'Beta67')]).passed).toBe(false);
      // Two paragraph-edge TABs side by side: each leader keeps its own paragraph's character, order and page.
      const adjacent = projectSourceText(`{% paragraph-layout tabs="3 left dot" %}Alpha&#9;{% /paragraph-layout %}\n\n{% paragraph-layout tabs="3 left underscore" %}&#9;Beta{% /paragraph-layout %}\n`, { reader: 'libreoffice' });
      expect(comparePdfWords(adjacent, ['Alpha .....\n_____ Beta\n']).passed).toBe(true);
      expect(comparePdfWords(adjacent, ['Alpha .....\n', '_____ Beta\n']).passed).toBe(true);
      expect(comparePdfWords(adjacent, ['Alpha .....\n', 'Beta\n']).passed).toBe(true);
      expect(comparePdfWords(adjacent, ['Alpha.....\n', '_____ Beta\n']).passed).toBe(true);
      expect(comparePdfWords(adjacent, ['Alpha.....\n', '__ ___ Beta\n']).passed).toBe(true);
      expect(comparePdfWords(adjacent, ['Alpha.....\n', '..... Beta\n']).passed).toBe(false);
      for (const drawn of [['Alpha ....._____ Beta\n'], ['Alpha _____ ..... Beta\n'], ['Alpha\n', '..... Beta\n'], ['Alpha _____\n', 'Beta\n']]) {
        expect(comparePdfWords(adjacent, drawn).passed, drawn.join('|')).toBe(false);
      }
      // Leaders recovered on two pages with no unchanged word between them.
      const twoPages = projectSourceText(`{% paragraph-layout tabs="3 left dot" %}Alpha${TAB}Beta{% /paragraph-layout %}\n\n{% paragraph-layout tabs="3 left dot" %}Gamma${TAB}Delta{% /paragraph-layout %}\n`, { reader: 'libreoffice' });
      expect(comparePdfWords(twoPages, ['Alpha.....Beta\n', 'Gamma.....Delta\n']).passed).toBe(true);
      expect(comparePdfWords(twoPages, ['Alpha.....Beta\n', 'Gamma.....Delt\n']).passed).toBe(false);
      // A footnote number beside a leader is placed on the page of the PDF word that holds it.
      const noted = projectSourceText(`{% paragraph-layout tabs="3 left dot" %}Alpha${TAB}{% fnref id="one" /%}Beta{% /paragraph-layout %}\n\n{% footnote id="one" %}Note body.{% /footnote %}\n`, { reader: 'libreoffice' });
      expect(comparePdfWords(noted, ['Alpha.....1\nBeta\n1 Note body.\n']).passed).toBe(true);
      // With the note on page 2 the mark still counts on page 1, so the note is one set on the page after its
      // reference (#1778), not a note on its reference's page.
      expect(comparePdfWords(noted, ['Alpha.....1\n', 'Beta\n1 Note body.\n'])).toMatchObject({ passed: true, knownGenerated: { deferredNotes: [{ note: 1, referencePage: 1, notePage: 2 }] } });
      expect(comparePdfWords(noted, ['Alpha.....1\n1 Note body.\n', 'Beta\n']).passed).toBe(true);
      // A word with no footnote number is still printed whole beside a leader's run.
      const whole = projectSourceText(`{% paragraph-layout tabs="3 left dot" %}Alpha${TAB}Beta{% /paragraph-layout %}\n\n1Gamma {% fnref id="one" /%}Gamma\n\n{% footnote id="one" %}Note body.{% /footnote %}\n`, { reader: 'libreoffice' });
      expect(comparePdfWords(whole, ['Alpha.....Beta 1Gamma 1Gamma\n1 Note body.\n']).passed).toBe(true);
      expect(comparePdfWords(whole, ['Alpha.....Beta 1 Gamma 1Gamma\n1 Note body.\n']).passed).toBe(false);
      // A source with a leader no TAB of its own reaches, or with no leader, expects no leader.
      const unreached = projectSourceText(`{% paragraph-layout tabs="6.5 right dot" %}No tab here.{% /paragraph-layout %}\n`, { reader: 'libreoffice' });
      expect(unreached.tabLeaders).toBeUndefined();
      const unleadered = projectSourceText(contents.replace(' dot', ''), { reader: 'libreoffice' });
      expect(unleadered.tabLeaders).toBeUndefined();
      expect(comparePdfWords(unleadered, page('1. Definitions..........17', ordinary)).passed).toBe(false);
      // A profile style's leader counts when a paragraph names the style.
      expect(projectSourceText(`{% paragraph-layout style="Contents Line" %}A${TAB}B${TAB}1{% /paragraph-layout %}\n`, { reader: 'libreoffice', profile: STYLE_PROFILE }).body[0]!.leaderTabs).toEqual({ offsets: [1, 3], leaders: '.' });
      if (!pdfToolsAvailable) return;
      const dir = await mkdtemp(path.join(os.tmpdir(), 'sdx-tab-stops-'));
      try {
        const source = path.join(dir, 'wrapping.mdoc');
        await writeFile(source, WRAPPING);
        const result = await runCreateCommand([source, path.join(dir, 'out'), '--require-pdf']);
        expect(result.pdf).toMatchObject({ status: 'passed' });
        const words = await pdfWords(result.outputs.pdf!);
        const label = words.find((word) => word.text === 'Schedule')!;
        const title = words.find((word) => word.text === 'Fees,')!;
        // The title starts at the tab stop, 1.5 inches right of the label, on the label's line.
        expect(Math.abs(title.yMin - label.yMin)).toBeLessThan(1);
        expect(title.xMin - label.xMin).toBeCloseTo(1.5 * 72, 0);
        // The next line of the entry starts under the title, not under the label.
        const lines = [...new Set(words.filter((word) => LONG_TITLE.includes(word.text) && word.yMin > title.yMin + 1).map((word) => Math.round(word.yMin)))].sort((a, b) => a - b);
        expect(lines.length).toBeGreaterThan(0);
        const second = words.filter((word) => Math.round(word.yMin) === lines[0]).sort((a, b) => a.xMin - b.xMin)[0]!;
        expect(Math.abs(second.xMin - title.xMin)).toBeLessThan(1);
        // The contents line: the title at the 0.5-inch stop, and the page number ending at the right stop, 6.5 inches in.
        const number = words.find((word) => word.text === '1.')!;
        // pdftotext reads the title, its dot leader and the page number as one word, which ends at the right stop.
        const line = words.find((word) => word.text.startsWith('Definitions'))!;
        expect(line.text).toMatch(/^Definitions\.{3,}17$/u);
        expect(line.xMin - number.xMin).toBeCloseTo(0.5 * 72, 0);
        expect(Math.abs(line.xMax - (number.xMin + 6.5 * 72))).toBeLessThan(1.5);
        // The signature line: an underscore leader from "By:" to the 3.5-inch stop, then the name and title lines.
        const by = words.find((word) => word.text.startsWith('By:'))!;
        expect(by.text).toMatch(/^By:_{3,}$/u);
        expect(Math.abs(by.xMax - (number.xMin + 3.5 * 72))).toBeLessThan(1.5);
        const name = words.find((word) => word.text === 'Name:')!;
        const role = words.find((word) => word.text === 'Title:')!;
        expect(name.yMin).toBeGreaterThan(by.yMin + 1);
        expect(role.yMin).toBeGreaterThan(name.yMin + 1);
        // The leader edges, rendered: every one passes the PDF check.
        const edges = path.join(dir, 'edges.mdoc');
        await writeFile(edges, LEADER_EDGES);
        const edgeResult = await runCreateCommand([edges, path.join(dir, 'edges-out'), '--require-pdf']);
        expect(edgeResult.pdf).toMatchObject({ status: 'passed' });
        const pages = path.join(dir, 'pages.mdoc');
        await writeFile(pages, PAGE_EDGES);
        const pageResult = await runCreateCommand([pages, path.join(dir, 'pages-out'), '--require-pdf']);
        expect(pageResult.pdf).toMatchObject({ status: 'passed' });
        const many = path.join(dir, 'many.mdoc');
        await writeFile(many, MANY_LEADERS);
        const manyResult = await runCreateCommand([many, path.join(dir, 'many-out'), '--require-pdf']);
        expect(manyResult.pdf).toMatchObject({ status: 'passed' });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );

  test.openspec('[SDX-MDOC-PARATABS-03] verification fails when a tab stop or tab run is lost')(
    'Scenario: verification fails when a tab stop or tab run is lost',
    async () => {
      const lostStop = await verificationFailure(AGREEMENT, { transformLowering: rewriteFirstTabbed((paragraph) => { delete paragraph.tabs; }) });
      expect(lostStop.checks.readback.passed).toBe(false);
      expect(lostStop.checks.readback.detail).toContain('layout: expected "jc=left ind.left=2160 ind.hanging=2160 tab.left=2160 tabRuns=1", read "jc=left ind.left=2160 ind.hanging=2160 tabRuns=1"');
      expect(lostStop.checks.roundTrip.paragraphLayout?.passed).toBe(false);
      expect(lostStop.checks.roundTrip.paragraphLayout?.mismatches[0]).toMatchObject({
        expected: expect.stringMatching(/^jc=left ind\.left=2160 ind\.hanging=2160 tab\.left=2160 tabRuns=1 \| Exhibit A Form of Statement of Work$/u),
        actual: expect.stringMatching(/^jc=left ind\.left=2160 ind\.hanging=2160 tabRuns=1 \| Exhibit A/u),
      });

      // A changed leader is a changed layout.
      const leader = await verificationFailure(AGREEMENT, { transformLowering: rewriteFirstTabbed((paragraph) => { paragraph.tabs = [{ posTwips: 2160, align: 'left', leader: 'dot' }]; }) });
      expect(leader.checks.roundTrip.paragraphLayout?.mismatches[0]?.actual).toMatch(/tab\.left=2160\/dot/u);

      // The tab run becomes a space: the read-back text no longer holds the TAB.
      const lostTab = await verificationFailure(AGREEMENT, {
        transformLowering: rewriteFirstTabbed((paragraph) => {
          const at = paragraph.runs.findIndex((run) => run.kind === 'tab');
          paragraph.runs.splice(at, 1, { kind: 'text', text: ' ' });
        }),
      });
      expect(lostTab.checks.readback.passed).toBe(false);

      // The tab run becomes a TAB character in w:t: the text reads back the same, but the paragraph has no w:tab run.
      // The lowering has no tab run either, so the source oracle, which counts the source's TABs, is what catches it.
      const asText = await verificationFailure(AGREEMENT, {
        transformLowering: rewriteFirstTabbed((paragraph) => {
          const at = paragraph.runs.findIndex((run) => run.kind === 'tab');
          paragraph.runs.splice(at, 1, { kind: 'text', text: TAB });
        }),
      });
      expect(asText.checks.roundTrip.paragraphLayout?.mismatches[0]).toMatchObject({
        expected: expect.stringMatching(/^jc=left ind\.left=2160 ind\.hanging=2160 tab\.left=2160 tabRuns=1 \| Exhibit A/u),
        actual: expect.stringMatching(/^jc=left ind\.left=2160 ind\.hanging=2160 tab\.left=2160 \| Exhibit A/u),
      });

      // Only a w:tab in a WordprocessingML run counts: a stop in w:tabs, or a w:tab under a run of another namespace, does not.
      const readLayout = (runs: string) => paragraphLayoutReadback(parseXml(`<w:p xmlns:w="${W}" xmlns:x="urn:example"><w:pPr><w:tabs><w:tab w:val="left" w:pos="2160"/></w:tabs></w:pPr>${runs}</w:p>`).documentElement as unknown as Element);
      expect(readLayout('<w:r><w:t>A</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>B</w:t></w:r>')).toBe('tab.left=2160 tabRuns=1');
      expect(readLayout(`<w:r><w:t xml:space="preserve">A${TAB}B</w:t></w:r><x:r><w:tab/></x:r>`)).toBe('tab.left=2160');
    },
  );

  test.openspec('[SDX-MDOC-PARATABS-04] a malformed tabs value or a TAB Markdown would drop fails closed')(
    'Scenario: a malformed tabs value or a TAB Markdown would drop fails closed',
    async () => {
      const tagged = (tabs: string) => `{% paragraph-layout tabs="${tabs}" %}A${TAB}B{% /paragraph-layout %}\n`;
      const cases: Array<[string, RegExp]> = [
        [tagged(''), /tabs="" is not a list of tab stops: it lists no tab stop/u],
        [tagged('6.5'), /tab stop 1 "6\.5" must be a position, an alignment and an optional leader/u],
        [tagged('6.5 right dot extra'), /must be a position, an alignment and an optional leader/u],
        [tagged('6.4 right'), /has position "6\.4"; a position is in inches from the left margin, 0\.25 to 7\.5 in steps of 0\.25/u],
        [tagged('8 right'), /has position "8"/u],
        [tagged('9360 right'), /9360 twips is "6\.5"/u],
        [tagged('6.5 end'), /alignment "end"; an alignment is "left", "center", "right", "decimal"; w:tab w:val="end" is "right"/u],
        [tagged('6.5 bar'), /a bar tab \(w:val="bar"\) is not supported/u],
        [tagged('6.5 right dots'), /leader "dots"; a leader is "none", "dot", "hyphen", "underscore"; the leader is "dot"/u],
        [tagged('6.5 right middleDot'), /the middleDot leader is not supported/u],
        [tagged('3 left, 2 left'), /tab stop 2 "2 left" is not to the right of the stop before it at 3/u],
        [tagged('3 left, 3 right'), /is not to the right of the stop before it/u],
        [tagged('3 left,'), /tab stop 2 "" must be a position/u],
        ['{% paragraph-layout tabs=6.5 %}A{% /paragraph-layout %}\n', /tabs=6\.5 is not a list of tab stops: it is not a quoted list/u],
      ];
      for (const [source, message] of cases) {
        const error = await failure(source);
        expect(error?.code, source).toBe('INVALID_PARAGRAPH_LAYOUT');
        expect(error?.message, source).toMatch(message);
        expect(error?.message, source).toContain('not twips like w:tab/@w:pos');
      }
      // The OOXML element name is named as meaning tabs, not accepted.
      for (const name of ['tab', 'tabStops']) {
        const error = await failure(`{% paragraph-layout ${name}="6.5 right" %}A${TAB}B{% /paragraph-layout %}\n`);
        expect(error?.code).toBe('UNSUPPORTED_CREATION_ATTRIBUTE');
        expect(error?.message).toMatch(/did you mean tabs\? tabs is the paragraph's tab stops/u);
      }
      // Markdown strips the whitespace around a line: a TAB there would vanish unseen, so it fails with its line.
      const edges: Array<[string, RegExp]> = [
        [['Intro.', '', '{% paragraph-layout tabs="3.5 left underscore" %}', `By:${TAB}`, '{% /paragraph-layout %}', ''].join('\n'), /a TAB at the end of a line .* \(line 4\)/u],
        [['{% paragraph-layout tabs="1 left" %}', `${TAB}Indented`, '{% /paragraph-layout %}', ''].join('\n'), /a TAB at the start of a line .* \(line 2\)/u],
        [['{% paragraph-layout tabs="1 left" %}', `A${TAB}B`, `C${TAB}  `, 'D', '{% /paragraph-layout %}', ''].join('\n'), /a TAB at the end of a line .* \(line 3\)/u],
      ];
      for (const [source, message] of edges) {
        const error = await failure(source);
        expect(error?.code, source).toBe('INVALID_PARAGRAPH_LAYOUT');
        expect(error?.message, source).toMatch(message);
      }
      // A TAB at a line's end before a lone CR is refused as before LF.
      const cr = await failure(`{% paragraph-layout tabs="1 left" %}\rA${TAB}\rB\r{% /paragraph-layout %}\r`);
      expect(cr?.message).toMatch(/a TAB at the end of a line .* \(line 2\)/u);
      // Beside a tag standing alone on its line a TAB is no text, and a line holding only whitespace is a blank line.
      const delimiters = await createDocumentFromMarkdoc([`{% paragraph-layout tabs="1 left" %}${TAB}`, `A${TAB}B`, TAB, `C${TAB}D`, `{% /paragraph-layout %}${TAB}`, ''].join('\n'));
      expect(delimiters.readback.paragraphs).toEqual([`A${TAB}B`, `C${TAB}D`]);
      // Written as &#9;, a TAB at a line's edge is kept.
      const entities = await createDocumentFromMarkdoc(['{% paragraph-layout tabs="1 left" %}', '&#9;A&#9;', '{% /paragraph-layout %}', ''].join('\n'));
      expect(entities.readback.layouts).toEqual(['tab.left=1440 tabRuns=2']);
      // Before the closing tag on its line, at the start after the opening tag, or before a hard break, a TAB is kept.
      const kept = await createDocumentFromMarkdoc([`{% paragraph-layout tabs="1 left" %}${TAB}A{% /paragraph-layout %}`, '', `{% paragraph-layout tabs="1 left" %}B${TAB}\\`, `C${TAB}{% /paragraph-layout %}`, ''].join('\n'));
      expect((await bodyParagraphs(kept.docx)).map((paragraph) => paragraph.runs)).toEqual([['tab', 'text'], ['text', 'tab', 'text', 'tab']]);
      // A profile style's tabs are checked the same way, before anything is built.
      const profile = await failure('Text.\n', { profile: { paragraphStyles: { Index: { tabs: '1.5 start' } } } });
      expect(profile?.code).toBe('INVALID_CREATION_PROFILE');
      expect(profile?.message).toMatch(/paragraphStyles\.Index\.tabs "1\.5 start" is not a list of tab stops: .*w:tab w:val="start" is "left"/u);
      const notString = await failure('Text.\n', { profile: { paragraphStyles: { Index: { tabs: [{ position: 1.5 }] } } } });
      expect(notString?.message).toMatch(/paragraphStyles\.Index\.tabs .* it is not a string/u);
    },
  );

  test.openspec('[SDX-MDOC-PARATABS-05] a named profile style carries tab stops a paragraph adds to')(
    'Scenario: a named profile style carries tab stops a paragraph adds to',
    async () => {
      const source = [
        `{% paragraph-layout style="Contents Line" %}1.${TAB}Definitions${TAB}1{% /paragraph-layout %}`,
        '',
        `{% paragraph-layout style="Contents Line" tabs="1 left" %}1.01${TAB}Defined Terms${TAB}1{% /paragraph-layout %}`,
        '',
      ].join('\n');
      const created = await createDocumentFromMarkdoc(source, { profile: STYLE_PROFILE });
      expect(created.certificate.passed).toBe(true);
      const styles = parseXml(await (await JSZip.loadAsync(created.docx)).file('word/styles.xml')!.async('string'));
      const style = Array.from(styles.getElementsByTagNameNS(W, 'style')).find((element) => element.getAttributeNS(W, 'styleId') === 'ContentsLine')!;
      expect(childElements(childElements(childElements(style, 'pPr')[0], 'tabs')[0], 'tab').map(attributesOf)).toEqual([{ val: 'left', pos: '720' }, { val: 'right', pos: '9360', leader: 'dot' }]);
      // The first paragraph takes its stops from the style; the second adds one of its own (OOXML merges the two sets).
      const [first, second] = await bodyParagraphs(created.docx);
      expect(first).toMatchObject({ style: 'ContentsLine', tabs: [], runs: ['text', 'tab', 'text', 'tab', 'text'] });
      expect(second).toMatchObject({ style: 'ContentsLine', tabs: [{ val: 'left', pos: '1440' }] });
      expect(created.readback.layouts).toEqual(['pStyle=ContentsLine tabRuns=2', 'pStyle=ContentsLine tab.left=1440 tabRuns=2']);
      expect(created.certificate.checks.styles).toMatchObject({ passed: true, negativeControlDetected: true });

      // The style's definition loses its leader: only the named-style check, which reads the profile, sees it.
      const changed = await verificationFailure(source, {
        profile: STYLE_PROFILE,
        transformLowering: (lowering) => {
          const spec = structuredClone(lowering.spec);
          const definition = spec.styles!.find((candidate) => candidate.styleId === 'ContentsLine')!;
          definition.paragraph = { ...definition.paragraph, tabs: [{ posTwips: 720, align: 'left' }, { posTwips: 9360, align: 'right' }] };
          return { ...lowering, spec };
        },
      });
      expect(changed.checks.styles?.mismatches).toEqual([{
        style: 'ContentsLine',
        expected: 'type=paragraph name="Contents Line" basedOn=BodyText jc=left tab.left=720 tab.right=9360/dot',
        actual: 'type=paragraph name="Contents Line" basedOn=BodyText jc=left tab.left=720 tab.right=9360',
      }]);
    },
  );

  test.openspec('[SDX-MDOC-PARATABS-06] pull writes TABs and tab stops back as paragraph-layout')(
    'Scenario: pull writes TABs and tab stops back as paragraph-layout',
    async () => {
      const base = await createDocumentFromMarkdoc(AGREEMENT);
      const layoutsOf = async (docx: Buffer) => (await bodyParagraphs(docx)).map(({ text, style, jc, ind, tabs, runs }) => ({ text, style, jc, ind, tabs, runs }));

      // A reworded title is rewritten in place, the TAB and the markup kept.
      const reworded = await pullCreationEdits({ source: AGREEMENT, base, edited: await editDocument(base.docx, (xml) => once(xml, 'Form of Statement of Work', 'Form of Work Order')) });
      expect(reworded).toMatchObject({ complete: true, diagnostics: [], pulledSource: AGREEMENT.replace('Form of Statement of Work', 'Form of Work Order') });

      // A TAB moved or added inside a paragraph-layout paragraph is written as a TAB.
      const moved = await pullCreationEdits({ source: AGREEMENT, base, edited: await editDocument(base.docx, (xml) => once(xml, 'Definitions</w:t>', 'Defined</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t xml:space="preserve">Terms</w:t>')) });
      expect(moved).toMatchObject({ complete: true, diagnostics: [], pulledSource: AGREEMENT.replace(`Definitions${TAB}1`, `Defined${TAB}Terms${TAB}1`) });

      // A paragraph added with its own stops (a contents line copied with Enter, a signature line) becomes a paragraph-layout with tabs.
      const appended = (xml: string) => {
        const contents = paragraphHolding(xml, 'Definitions');
        const signature = paragraphHolding(xml, 'By:');
        return once(once(xml, contents, contents + contents.replace('>1.<', '>2.<').replace('Definitions', 'Services').replace('>1<', '>4<')), signature, signature + signature.replace('By:', 'Name:'));
      };
      const added = await pullCreationEdits({ source: AGREEMENT, base, edited: await editDocument(base.docx, appended) });
      expect(added.diagnostics).toEqual([]);
      expect(added.complete).toBe(true);
      expect(added.pulledSource).toContain(`{% paragraph-layout align="left" tabs="0.5 left, 6.5 right dot" %}2\\.${TAB}Services${TAB}4{% /paragraph-layout %}`);
      expect(added.pulledSource).toContain(`{% paragraph-layout align="left" tabs="3.5 left underscore" %}Name:${TAB}{% /paragraph-layout %}`);
      const rebuilt = await createDocumentFromMarkdoc(added.pulledSource!);
      expect(await layoutsOf(rebuilt.docx)).toEqual(await layoutsOf(await editDocument(base.docx, appended)));

      // A stop pull cannot write (a bar tab) leaves the added paragraph to the formatting check, which reports it.
      const bar = await pullCreationEdits({ source: AGREEMENT, base, edited: await editDocument(base.docx, (xml) => { const last = paragraphHolding(xml, 'The Supplier shall perform'); return once(xml, last, last + last.replace('<w:pStyle w:val="BodyText"/>', '<w:pStyle w:val="BodyText"/><w:tabs><w:tab w:val="bar" w:pos="720"/></w:tabs>').replace('The Supplier shall perform the Services described in each Statement of Work.', 'Barred')); }) });
      expect(bar.complete).toBe(false);

      // A changed tab stop is paragraph formatting, which pull reports rather than writes.
      const restopped = await pullCreationEdits({ source: AGREEMENT, base, edited: await editDocument(base.docx, (xml) => once(xml, 'w:pos="9360"', 'w:pos="8640"')) });
      expect(restopped.complete).toBe(false);
      expect(restopped.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_PARAGRAPH_FORMATTING', line: 15, message: expect.stringContaining('(tabs)') })]);

      // A TAB typed at the start or end of a block-form line is written as &#9;, which Markdown keeps; one typed at the
      // end of bold text there stays outside the bold. Each pulls again with nothing changed.
      const block = `{% paragraph-layout tabs="3 left dot" %}\nAlpha${TAB}One\n\n**Beta** two\n{% /paragraph-layout %}\n\nEnd.\n`;
      const blockBase = await createDocumentFromMarkdoc(block);
      const edges: Array<[string, (xml: string) => string, string]> = [
        ['leading', (xml) => once(xml, '<w:t xml:space="preserve">Alpha</w:t>', '<w:tab/><w:t xml:space="preserve">Alpha</w:t>'), block.replace('\nAlpha', '\n&#9;Alpha')],
        ['trailing', (xml) => once(xml, '>One</w:t>', '>One</w:t><w:tab/>'), block.replace(`One\n`, 'One&#9;\n')],
        ['after bold', (xml) => once(xml, '> two</w:t>', '> two</w:t><w:tab/>'), block.replace('two\n', 'two&#9;\n')],
        ['inside bold, at its end', (xml) => once(xml, '>Beta</w:t>', '>Beta</w:t><w:tab/>'), block.replace('**Beta**', '**Beta&#9;**')],
      ];
      for (const [name, change, expected] of edges) {
        const edited = await editDocument(blockBase.docx, change);
        const result = await pullCreationEdits({ source: block, base: blockBase, edited });
        expect(result, name).toMatchObject({ complete: true, diagnostics: [], pulledSource: expected });
        const again = await createDocumentFromMarkdoc(result.pulledSource!);
        expect(await layoutsOf(again.docx), name).toEqual(await layoutsOf(edited));
        expect((await pullCreationEdits({ source: result.pulledSource!, base: again, edited: again.docx })).changes, name).toEqual([]);
      }

      // A start or end stop depends on the paragraph's direction and has no tabs word: the added paragraph is left to
      // the formatting check, as is one with a stop off the vocabulary.
      const logical = await pullCreationEdits({ source: AGREEMENT, base, edited: await editDocument(base.docx, (xml) => { const contents = paragraphHolding(xml, 'Definitions'); return once(xml, contents, contents + contents.replace('w:val="left" w:pos="720"', 'w:val="start" w:pos="720"').replace('Definitions', 'Services')); }) });
      expect(logical.complete).toBe(false);
      expect(logical.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_UNEXPRESSIBLE_TEXT' })]);

      // A tab in a paragraph that is not a paragraph-layout is still refused, added or typed.
      const plainTab = '<w:p><w:pPr><w:pStyle w:val="BodyText"/></w:pPr><w:r><w:t>Alpha</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>Beta</w:t></w:r></w:p>';
      const plain = await pullCreationEdits({ source: AGREEMENT, base, edited: await editDocument(base.docx, (xml) => { const last = paragraphHolding(xml, 'The Supplier shall perform'); return once(xml, last, last + plainTab); }) });
      expect(plain.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_UNEXPRESSIBLE_TEXT', message: expect.stringContaining('writes only in a {% paragraph-layout %} paragraph') })]);
      const typed = await pullCreationEdits({ source: AGREEMENT, base, edited: await editDocument(base.docx, (xml) => once(xml, '>The Supplier shall perform', '>The Supplier</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t xml:space="preserve">shall perform')) });
      expect(typed.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_UNEXPRESSIBLE_TEXT', message: expect.stringContaining('writes only in a {% paragraph-layout %} paragraph') })]);
    },
  );
});

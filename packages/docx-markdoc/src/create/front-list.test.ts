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
import { runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc, type CreationCertificate } from './create.js';
import type { CreationLowering } from './lower.js';
import { projectSourceText } from './oracle.js';
import { pullCreationEdits } from './pull.js';
import { paragraphLayoutReadback } from './readback.js';

const TEST_FEATURE = 'add-created-front-list';
const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Issue 1710 tabbed exhibit and schedule indexes',
    severity: 'critical',
  })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.3.1.38' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const TAB = '\t';

/** A synthetic services agreement: an exhibits index at the default tab, a schedules index at 2 inches, then body text. */
const AGREEMENT = [
  '---',
  'title: Sample Services Agreement',
  '---',
  '',
  '# Sample Services Agreement',
  '',
  '## Exhibits',
  '',
  '{% front-list %}',
  `Exhibit A${TAB}Form of Statement of Work`,
  `Exhibit B${TAB}Form of **Acceptance** Certificate`,
  '{% /front-list %}',
  '',
  '## Schedules',
  '',
  '{% front-list tab=2 %}',
  `Schedule 1.01(a)${TAB}Fees and Expenses`,
  '{% /front-list %}',
  '',
  'The Supplier shall perform the Services described in each Statement of Work.',
  '',
].join('\n');

/** A title long enough to wrap at the default 1.5-inch title column. */
const LONG_TITLE = 'Fees, Expenses and the Invoicing, Payment and Late-Payment Terms That Apply to Every Statement of Work Issued Under This Agreement';
const WRAPPING = ['{% front-list %}', `Schedule 1${TAB}${LONG_TITLE}`, '{% /front-list %}', ''].join('\n');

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

const entry = (paragraphs: BodyParagraph[], label: string) => paragraphs.find((paragraph) => paragraph.text.startsWith(`${label}${TAB}`));

async function failure(source: string): Promise<{ code?: string; message: string; details?: unknown } | undefined> {
  return createDocumentFromMarkdoc(source).then(() => undefined, (error: { code?: string; message: string; details?: unknown }) => error);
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

/** A lowering transform that rewrites the first front-list entry's paragraph spec. */
function rewriteFirstEntry(change: (paragraph: { tabs?: unknown; runs: Array<Record<string, unknown>> }) => void) {
  return (lowering: CreationLowering): CreationLowering => {
    const spec = JSON.parse(JSON.stringify(lowering.spec));
    const target = spec.sections.flatMap((section: { blocks: unknown[] }) => section.blocks).find((block: { tabs?: unknown }) => block.tabs !== undefined);
    expect(target).toBeDefined();
    change(target);
    return { ...lowering, spec };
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

describe('Traceability: tabbed front-matter lists in created documents', () => {
  test.openspec('[SDX-MDOC-FRONTLIST-01] a front-list writes aligned entries and is verified')(
    'Scenario: a front-list writes aligned entries and is verified',
    async () => {
      const created = await createDocumentFromMarkdoc(AGREEMENT);
      expect(created.certificate.passed).toBe(true);

      const paragraphs = await bodyParagraphs(created.docx);
      // 1.5 inches (the default) is 2160 twips; tab=2 is 2880. The label, one w:tab, then the title.
      expect(entry(paragraphs, 'Exhibit A')).toEqual({
        text: `Exhibit A${TAB}Form of Statement of Work`,
        style: 'BodyText',
        jc: 'left',
        ind: { left: '2160', hanging: '2160' },
        tabs: [{ val: 'left', pos: '2160' }],
        runs: ['text', 'tab', 'text'],
      });
      // Bold in the title stays a run of its own, after the tab.
      expect(entry(paragraphs, 'Exhibit B')).toMatchObject({ text: `Exhibit B${TAB}Form of Acceptance Certificate`, ind: { left: '2160', hanging: '2160' }, tabs: [{ val: 'left', pos: '2160' }], runs: ['text', 'tab', 'text', 'text', 'text'] });
      expect(entry(paragraphs, 'Schedule 1.01(a)')).toMatchObject({ jc: 'left', ind: { left: '2880', hanging: '2880' }, tabs: [{ val: 'left', pos: '2880' }] });
      const others = paragraphs.filter((paragraph) => !paragraph.text.includes(TAB));
      expect(others.every((paragraph) => paragraph.tabs.length === 0 && paragraph.ind === undefined)).toBe(true);

      // The read-back keeps every TAB, and both layout comparisons pass with their controls.
      expect(created.readback.paragraphs).toEqual(expect.arrayContaining([`Exhibit A${TAB}Form of Statement of Work`, `Schedule 1.01(a)${TAB}Fees and Expenses`]));
      expect(created.certificate.checks.readback).toMatchObject({ passed: true, layouts: { paragraphs: 3, negativeControlDetected: true } });
      expect(created.certificate.checks.roundTrip.paragraphLayout).toEqual({
        passed: true,
        paragraphs: { expected: 3, actual: 3 },
        mismatches: [],
        negativeControls: { changedLayout: true, droppedParagraph: true, movedLayout: true },
      });
      // The source oracle reads each entry and its layout straight from the tag.
      const oracle = projectSourceText(AGREEMENT).body.filter((paragraph) => paragraph.layout !== undefined);
      expect(oracle.map((paragraph) => [paragraph.text, paragraph.layout, paragraph.line])).toEqual([
        [`Exhibit A${TAB}Form of Statement of Work`, 'jc=left ind.left=2160 ind.hanging=2160 tab.left=2160 tabRuns=1', 10],
        [`Exhibit B${TAB}Form of Acceptance Certificate`, 'jc=left ind.left=2160 ind.hanging=2160 tab.left=2160 tabRuns=1', 11],
        [`Schedule 1.01(a)${TAB}Fees and Expenses`, 'jc=left ind.left=2880 ind.hanging=2880 tab.left=2880 tabRuns=1', 17],
      ]);

      // An escaped tag opener before the TAB, and an escaped character reference, are text: the TAB typed after them separates.
      // A reference the parser leaves as text (too many digits, or in an attribute) does not count either.
      const escaped = await createDocumentFromMarkdoc(['{% front-list %}', `A \\{%${TAB}{% u %}B{% /u %}`, `C \\&#9;${TAB}D`, `E&#00000009;${TAB}F`, '{% /front-list %}', ''].join('\n'));
      expect((await bodyParagraphs(escaped.docx)).map((paragraph) => paragraph.text)).toEqual([`A {%${TAB}B`, `C &#9;${TAB}D`, `E&#00000009;${TAB}F`]);

      // One-line form and a quoted value; a blank line between content paragraphs adds no entry.
      const inline = await createDocumentFromMarkdoc(`{% front-list tab="1.25" %}Annex I${TAB}Security Measures{% /front-list %}\n`);
      expect((await bodyParagraphs(inline.docx))[0]).toMatchObject({ text: `Annex I${TAB}Security Measures`, ind: { left: '1800', hanging: '1800' }, tabs: [{ val: 'left', pos: '1800' }] });
      const spaced = await createDocumentFromMarkdoc(['{% front-list %}', `A${TAB}One`, '', `B${TAB}Two`, '{% /front-list %}', ''].join('\n'));
      expect((await bodyParagraphs(spaced.docx)).map((paragraph) => paragraph.text)).toEqual([`A${TAB}One`, `B${TAB}Two`]);
      expect(spaced.certificate.passed).toBe(true);

      const help = creationGrammarHelp().join('\n');
      expect(help).toContain('front-list (tab): {% front-list tab=... %}');
      expect(help).toContain('tab=0.5 | 0.75 | 1 | 1.25 | 1.5 | 1.75 | 2 | 2.25 | 2.5 | 2.75 | 3 (inches from the margin, default 1.5, never twips)');
    },
  );

  test.openspec('[SDX-MDOC-FRONTLIST-02] a long title wraps under the title column')(
    'Scenario: a long title wraps under the title column',
    async () => {
      const created = await createDocumentFromMarkdoc(WRAPPING);
      expect(created.certificate.passed).toBe(true);
      const [paragraph] = await bodyParagraphs(created.docx);
      // Every line after the first starts at left - hanging + hanging = the left indent, which is the tab stop.
      expect(paragraph!.ind).toEqual({ left: '2160', hanging: '2160' });
      expect(paragraph!.tabs).toEqual([{ val: 'left', pos: paragraph!.ind!.left }]);
      if (!pdfToolsAvailable) return;
      const dir = await mkdtemp(path.join(os.tmpdir(), 'sdx-front-list-'));
      try {
        const source = path.join(dir, 'wrapping.mdoc');
        await writeFile(source, WRAPPING);
        const result = await runCreateCommand([source, path.join(dir, 'out'), '--require-pdf']);
        expect(result.pdf).toMatchObject({ status: 'passed' });
        const words = await pdfWords(result.outputs.pdf!);
        const label = words.find((word) => word.text === 'Schedule')!;
        const title = words.find((word) => word.text === 'Fees,')!;
        // The title starts at the tab stop, right of the label, on the label's line.
        expect(Math.abs(title.yMin - label.yMin)).toBeLessThan(1);
        expect(title.xMin).toBeGreaterThan(label.xMax);
        expect(title.xMin - label.xMin).toBeCloseTo(1.5 * 72, 0);
        // The next line of the entry starts under the title, not under the label.
        const lines = [...new Set(words.filter((word) => LONG_TITLE.includes(word.text) && word.yMin > title.yMin + 1).map((word) => Math.round(word.yMin)))].sort((a, b) => a - b);
        expect(lines.length).toBeGreaterThan(0);
        const second = words.filter((word) => Math.round(word.yMin) === lines[0]).sort((a, b) => a.xMin - b.xMin)[0]!;
        expect(Math.abs(second.xMin - title.xMin)).toBeLessThan(1);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );

  test.openspec('[SDX-MDOC-FRONTLIST-03] verification fails when an entry tab stop or TAB is lost')(
    'Scenario: verification fails when an entry tab stop or TAB is lost',
    async () => {
      const lostStop = await createDocumentFromMarkdoc(AGREEMENT, { transformLowering: rewriteFirstEntry((paragraph) => { delete paragraph.tabs; }) })
        .then(() => undefined, (caught: { code?: string; details?: unknown }) => caught);
      expect(lostStop?.code).toBe('CREATION_VERIFICATION_FAILED');
      const stop = lostStop!.details as CreationCertificate;
      expect(stop.checks.readback.passed).toBe(false);
      expect(stop.checks.readback.detail).toContain('layout: expected "jc=left ind.left=2160 ind.hanging=2160 tab.left=2160 tabRuns=1", read "jc=left ind.left=2160 ind.hanging=2160"');
      expect(stop.checks.roundTrip.paragraphLayout?.passed).toBe(false);
      expect(stop.checks.roundTrip.paragraphLayout?.mismatches[0]).toMatchObject({
        expected: expect.stringMatching(/^jc=left ind\.left=2160 ind\.hanging=2160 tab\.left=2160 tabRuns=1 \| Exhibit A Form of Statement of Work$/u),
        actual: expect.stringMatching(/^jc=left ind\.left=2160 ind\.hanging=2160 \| Exhibit A/u),
      });

      // The tab run becomes a space: the read-back text no longer holds the TAB.
      const lostTab = await createDocumentFromMarkdoc(AGREEMENT, {
        transformLowering: rewriteFirstEntry((paragraph) => {
          const at = paragraph.runs.findIndex((run) => run.kind === 'tab');
          paragraph.runs.splice(at, 1, { kind: 'text', text: ' ' });
        }),
      }).then(() => undefined, (caught: { code?: string; details?: unknown }) => caught);
      expect(lostTab?.code).toBe('CREATION_VERIFICATION_FAILED');
      expect((lostTab!.details as CreationCertificate).checks.readback.passed).toBe(false);

      // The tab run becomes a TAB character in w:t: the text reads back the same, but the entry has no w:tab run.
      const tabAsText = await createDocumentFromMarkdoc(AGREEMENT, {
        transformLowering: rewriteFirstEntry((paragraph) => {
          const at = paragraph.runs.findIndex((run) => run.kind === 'tab');
          paragraph.runs.splice(at, 1, { kind: 'text', text: TAB });
        }),
      }).then(() => undefined, (caught: { code?: string; details?: unknown }) => caught);
      expect(tabAsText?.code).toBe('CREATION_VERIFICATION_FAILED');
      const asText = tabAsText!.details as CreationCertificate;
      // The lowering itself has no tab run now, so the source oracle, which expects one per entry, is what catches it.
      expect(asText.checks.roundTrip.paragraphLayout?.passed).toBe(false);

      // Only a w:tab in a WordprocessingML run counts: one under a run of another namespace, which the text read-back skips, does not.
      const readLayout = (runs: string) => paragraphLayoutReadback(parseXml(`<w:p xmlns:w="${W}" xmlns:x="urn:example"><w:pPr><w:tabs><w:tab w:val="left" w:pos="2160"/></w:tabs></w:pPr>${runs}</w:p>`).documentElement as unknown as Element);
      expect(readLayout(`<w:r><w:t>A</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>B</w:t></w:r>`)).toBe('tab.left=2160 tabRuns=1');
      expect(readLayout(`<w:r><w:t xml:space="preserve">A${TAB}B</w:t></w:r><x:r><w:tab/></x:r>`)).toBe('tab.left=2160 tabRuns=0');
      expect(asText.checks.roundTrip.paragraphLayout?.mismatches[0]).toMatchObject({
        expected: expect.stringMatching(/^jc=left ind\.left=2160 ind\.hanging=2160 tab\.left=2160 tabRuns=1 \| Exhibit A/u),
        actual: expect.stringMatching(/^jc=left ind\.left=2160 ind\.hanging=2160 tab\.left=2160 tabRuns=0 \| Exhibit A/u),
      });
    },
  );

  test.openspec('[SDX-MDOC-FRONTLIST-04] a malformed front-list fails closed')(
    'Scenario: a malformed front-list fails closed',
    async () => {
      const list = (...lines: string[]) => ['# Index', '', '{% front-list %}', ...lines, '{% /front-list %}', ''].join('\n');
      const cases: Array<[string, RegExp]> = [
        [list('Exhibit A    Form of Note'), /front-list entry "Exhibit A {4}Form of Note" has no TAB .* \(line 4\)/u],
        [list(`Exhibit A${TAB}Form${TAB}of Note`), /has 2 TABs; an entry takes exactly one/u],
        [list(`**Exhibit A${TAB}Form** of Note`), /has its TAB inside bold, italics or a tag/u],
        [list(`Exhibit A${TAB}Form of Note`, `{% fill %}Exhibit${TAB}B{% /fill %} Title`), /has its TAB inside bold, italics or a tag; .* \(line 5\)/u],
        // Markdown strips a line's leading whitespace, and a TAB at a line's end survives only before another line.
        [list(`{% literal %} {% /literal %}${TAB}Form of Note`), /has no label before its TAB/u],
        [list(`Exhibit A${TAB}`, `Exhibit B${TAB}Form of Note`), /front-list entry "Exhibit A\\t" has no title after its TAB/u],
        [list(`Exhibit A${TAB}Form of \\`, 'Note'), /holds a line break; an entry is one line/u],
        [list(`1.${TAB}Form of Note`), /may contain only lines of a label, a TAB and a title, not 'list'.*escape it/u],
        // A soft break inside bold, or in the one-line form, would shift the source line of every later entry.
        [list(`Exhibit A${TAB}**Form of`, 'Note**', `Exhibit B${TAB}Form of Certificate`), /front-list entry "Exhibit A\\tForm of Note" runs onto a second source line; .* \(line 4\)/u],
        [`{% front-list %}Exhibit A${TAB}Form\nof Note{% /front-list %}\n`, /runs onto a second source line/u],
        [list('Exhibit A&#9;Form of Note'), /writes its TAB as a character reference such as &#9;; type a TAB character instead\. \(line 4\)/u],
        // A TAB in a tag's braces or in the line's indentation is not the separator.
        [list(`Exhibit A&#9;{%${TAB}u %}Form{% /u %} of Note`), /writes its TAB as a character reference/u],
        [list(`Exhibit A${TAB}Form of Note`, `${TAB}Exhibit B&#9;Form of Certificate`), /writes its TAB as a character reference .* \(line 5\)/u],
        // A trailing TAB, which Markdown drops, does not stand in for the separator either, in either form.
        [list(`Exhibit A&#x9;Form of Note${TAB}`), /writes its TAB as a character reference/u],
        [`{% front-list %}Exhibit A&Tab;Form of Note{% /front-list %}${TAB}\n`, /writes its TAB as a character reference/u],
        // Two backslashes escape each other, not the reference; a CR alone ends a line as LF does.
        [list('Exhibit A\\\\&#9;Form of Note'), /writes its TAB as a character reference/u],
        ['# Index\r\r{% front-list %}\rExhibit A&#9;Form of Note\r{% /front-list %}\r', /writes its TAB as a character reference .* \(line 4\)/u],
        // A line that alone would read as a link definition or a code fence is an entry in context, and checked as one.
        [list(`Exhibit A${TAB}Form of Note`, '[x]: /a&#9;Title'), /writes its TAB as a character reference .* \(line 5\)/u],
        [list(`Exhibit A${TAB}Form of Note`, '    ```B&#9;Title'), /writes its TAB as a character reference .* \(line 5\)/u],
        // A TAB inside the opening tag, or after it on its line, leaves the entries as they are.
        [`{% front-list${TAB}tab=2 %}\nExhibit A&#9;Form of Note\n{% /front-list %}\n`, /writes its TAB as a character reference .* \(line 2\)/u],
        [`{%${TAB}front-list %}${TAB}\nExhibit A&#9;Form of Note\n{% /front-list %}\n`, /writes its TAB as a character reference .* \(line 2\)/u],
        ['{% front-list %}{% /front-list %}\n', /needs entries/u],
        [`{% front-list tab="0.3" %}A${TAB}B{% /front-list %}\n`, /front-list tab must be "0\.5", .* got "0\.3"; tab is where the title column starts, in inches/u],
        [`{% front-list tab=4 %}A${TAB}B{% /front-list %}\n`, /front-list tab must be .* got 4/u],
        [`{% front-list tab="2160" %}A${TAB}B{% /front-list %}\n`, /not twips like w:tab\/@w:pos; 2160 twips is tab="1\.5"/u],
      ];
      for (const [source, message] of cases) {
        const error = await failure(source);
        expect(error?.code, source).toBe('INVALID_FRONT_LIST');
        expect(error?.message, source).toMatch(message);
      }
      const pos = await failure(`{% front-list pos=2160 %}A${TAB}B{% /front-list %}\n`);
      expect(pos?.code).toBe('UNSUPPORTED_CREATION_ATTRIBUTE');
      expect(pos?.message).toMatch(/does not admit attribute 'pos'; did you mean tab\? tab is where the title column starts/u);
    },
  );

  test.openspec('[SDX-MDOC-FRONTLIST-05] pull writes front-list edits back')(
    'Scenario: pull writes front-list edits back',
    async () => {
      const base = await createDocumentFromMarkdoc(AGREEMENT);
      const layoutsOf = async (docx: Buffer) => (await bodyParagraphs(docx)).map(({ text, jc, ind, tabs }) => ({ text, jc, ind, tabs }));

      // A reworded title is rewritten in place, the TAB and the markup kept.
      const reworded = await pullCreationEdits({ source: AGREEMENT, base, edited: await editDocument(base.docx, (xml) => once(xml, 'Form of Statement of Work', 'Form of Work Order')) });
      expect(reworded).toMatchObject({ complete: true, diagnostics: [], pulledSource: AGREEMENT.replace('Form of Statement of Work', 'Form of Work Order') });

      // A deleted entry deletes its line.
      const deletedXml = (xml: string) => once(xml, paragraphHolding(xml, 'Exhibit B'), '');
      const deleted = await pullCreationEdits({ source: AGREEMENT, base, edited: await editDocument(base.docx, deletedXml) });
      expect(deleted).toMatchObject({ complete: true, diagnostics: [], pulledSource: AGREEMENT.replace(`Exhibit B${TAB}Form of **Acceptance** Certificate\n`, '') });

      // Enter at the end of an entry copies its paragraph: the new entry becomes a line of the same front-list.
      const copied = (xml: string) => {
        const first = paragraphHolding(xml, 'Exhibit A');
        return once(xml, first, first + first.replace('Exhibit A', 'Exhibit C').replace('Form of Statement of Work', 'Form of Escrow Agreement'));
      };
      const added = await pullCreationEdits({ source: AGREEMENT, base, edited: await editDocument(base.docx, copied) });
      const withC = AGREEMENT.replace(`Exhibit A${TAB}Form of Statement of Work\n`, `Exhibit A${TAB}Form of Statement of Work\nExhibit C${TAB}Form of Escrow Agreement\n`);
      expect(added).toMatchObject({ complete: true, diagnostics: [], pulledSource: withC });
      const rebuilt = await createDocumentFromMarkdoc(added.pulledSource!);
      expect(rebuilt.certificate.passed).toBe(true);
      expect(entry(await bodyParagraphs(rebuilt.docx), 'Exhibit C')).toMatchObject({ ind: { left: '2160', hanging: '2160' }, tabs: [{ val: 'left', pos: '2160' }] });

      // An entry-shaped paragraph after an ordinary one forms a new front-list with its tab.
      const appended = (xml: string) => {
        const schedule = paragraphHolding(xml, 'Schedule 1.01(a)');
        const last = paragraphHolding(xml, 'The Supplier shall perform');
        return once(xml, last, last + schedule.replace('Schedule 1.01(a)', 'Annex 1').replace('Fees and Expenses', 'Data Processing Terms'));
      };
      const fresh = await pullCreationEdits({ source: AGREEMENT, base, edited: await editDocument(base.docx, appended) });
      expect(fresh).toMatchObject({ complete: true, diagnostics: [] });
      expect(fresh.pulledSource).toBe(`${AGREEMENT}\n{% front-list tab="2" %}\nAnnex 1${TAB}Data Processing Terms\n{% /front-list %}\n`);
      const again = await createDocumentFromMarkdoc(fresh.pulledSource!);
      expect(await layoutsOf(again.docx)).toEqual(await layoutsOf(await editDocument(base.docx, appended)));

      // An entry left without its TAB is reported, and its line stays as it was.
      const untabbed = (xml: string) => {
        const first = paragraphHolding(xml, 'Exhibit A');
        return once(xml, first, first.replace('<w:r><w:tab/></w:r>', '<w:r><w:t xml:space="preserve"> </w:t></w:r>'));
      };
      const edited = await editDocument(base.docx, untabbed);
      expect(edited.equals(base.docx)).toBe(false);
      const refused = await pullCreationEdits({ source: AGREEMENT, base, edited });
      expect(refused.complete).toBe(false);
      expect(refused.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_UNEXPRESSIBLE_TEXT', line: 10, message: expect.stringContaining('removes the TAB between the front-list entry\'s label and title') })]);
      expect(refused.pulledSource ?? AGREEMENT).toBe(AGREEMENT);

      // A second TAB typed into a title is refused the same way.
      const twoTabs = await pullCreationEdits({ source: AGREEMENT, base, edited: await editDocument(base.docx, (xml) => once(xml, '>Form of Statement of Work<', '>Form of</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t xml:space="preserve">Statement of Work<')) });
      expect(twoTabs.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_UNEXPRESSIBLE_TEXT', message: expect.stringContaining('leaves the front-list entry with 2 TABs') })]);

      // An entry copied above the first entry joins the list before it.
      const above = (xml: string) => {
        const first = paragraphHolding(xml, 'Exhibit A');
        return once(xml, first, first.replace('Exhibit A', 'Exhibit 0').replace('Form of Statement of Work', 'Master Terms') + first);
      };
      const before = await pullCreationEdits({ source: AGREEMENT, base, edited: await editDocument(base.docx, above) });
      expect(before).toMatchObject({ complete: true, diagnostics: [], pulledSource: AGREEMENT.replace(`{% front-list %}\nExhibit A`, `{% front-list %}\nExhibit 0${TAB}Master Terms\nExhibit A`) });

      // Deleting every entry deletes the tag.
      const emptied = await pullCreationEdits({ source: AGREEMENT, base, edited: await editDocument(base.docx, (xml) => once(once(xml, paragraphHolding(xml, 'Exhibit A'), ''), paragraphHolding(xml, 'Exhibit B'), '')) });
      expect(emptied).toMatchObject({ complete: true, diagnostics: [] });
      expect(emptied.pulledSource).not.toContain('Exhibit A');
      expect(emptied.pulledSource!.match(/\{% front-list/gu)).toHaveLength(1);

      // Every entry retyped as one new entry: the list is replaced whole, not left as a bare line.
      const short = ['{% front-list %}', `Alpha${TAB}First title`, `Beta${TAB}Second title`, '{% /front-list %}', 'Tail.', ''].join('\n');
      const shortBase = await createDocumentFromMarkdoc(short);
      const retyped = (xml: string) => {
        const alpha = paragraphHolding(xml, 'Alpha');
        return once(once(xml, paragraphHolding(xml, 'Beta'), ''), alpha, alpha.replace('Alpha', 'Gamma').replace('First title', 'Third title, retyped from scratch'));
      };
      const replaced = await pullCreationEdits({ source: short, base: shortBase, edited: await editDocument(shortBase.docx, retyped) });
      expect(replaced).toMatchObject({ complete: true, diagnostics: [] });
      expect(replaced.pulledSource).toContain(`{% front-list %}\nGamma${TAB}Third title, retyped from scratch\n{% /front-list %}`);
      expect(replaced.pulledSource).not.toMatch(/Alpha|Beta/u);
      const replacedAgain = await createDocumentFromMarkdoc(replaced.pulledSource!);
      expect(await layoutsOf(replacedAgain.docx)).toEqual(await layoutsOf(await editDocument(shortBase.docx, retyped)));

      // An entry with another tab copied between two entries splits their list around a front-list of its own.
      const between = (xml: string) => {
        const first = paragraphHolding(xml, 'Exhibit A');
        const schedule = paragraphHolding(xml, 'Schedule 1.01(a)');
        return once(xml, first, first + schedule.replace('Schedule 1.01(a)', 'Annex 1').replace('Fees and Expenses', 'Data Processing Terms'));
      };
      const split = await pullCreationEdits({ source: AGREEMENT, base, edited: await editDocument(base.docx, between) });
      expect(split).toMatchObject({
        complete: true,
        diagnostics: [],
        pulledSource: AGREEMENT.replace(`Form of Statement of Work\n`, `Form of Statement of Work\n{% /front-list %}\n{% front-list tab="2" %}\nAnnex 1${TAB}Data Processing Terms\n{% /front-list %}\n{% front-list %}\n`),
      });
      const splitAgain = await createDocumentFromMarkdoc(split.pulledSource!);
      expect(await layoutsOf(splitAgain.docx)).toEqual(await layoutsOf(await editDocument(base.docx, between)));

      // The first entry retyped with another tab: with no entry left before it, the new list goes before the old one.
      const firstRetyped = (xml: string) => {
        const schedule = paragraphHolding(xml, 'Schedule 1.01(a)');
        return once(xml, paragraphHolding(xml, 'Exhibit A'), schedule.replace('Schedule 1.01(a)', 'Annex 1').replace('Fees and Expenses', 'Data Processing Terms'));
      };
      const leftEmpty = await pullCreationEdits({ source: AGREEMENT, base, edited: await editDocument(base.docx, firstRetyped) });
      expect(leftEmpty).toMatchObject({
        complete: true,
        diagnostics: [],
        pulledSource: AGREEMENT.replace(`{% front-list %}\nExhibit A${TAB}Form of Statement of Work\n`, `{% front-list tab="2" %}\nAnnex 1${TAB}Data Processing Terms\n{% /front-list %}\n{% front-list %}\n`),
      });

      // An indented opening tag is reopened as written.
      const indented = AGREEMENT.replace('{% front-list %}\n', '  {% front-list %}\n');
      const indentedBase = await createDocumentFromMarkdoc(indented);
      const indentedSplit = await pullCreationEdits({ source: indented, base: indentedBase, edited: await editDocument(indentedBase.docx, between) });
      expect(indentedSplit).toMatchObject({
        complete: true,
        diagnostics: [],
        pulledSource: indented.replace(`Form of Statement of Work\n`, `Form of Statement of Work\n{% /front-list %}\n{% front-list tab="2" %}\nAnnex 1${TAB}Data Processing Terms\n{% /front-list %}\n  {% front-list %}\n`),
      });

      // A tab in a paragraph not laid out as an entry is still refused.
      const plainTab = '<w:p><w:pPr><w:pStyle w:val="BodyText"/></w:pPr><w:r><w:t>Alpha</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>Beta</w:t></w:r></w:p>';
      const plain = await pullCreationEdits({ source: AGREEMENT, base, edited: await editDocument(base.docx, (xml) => { const last = paragraphHolding(xml, 'The Supplier shall perform'); return once(xml, last, last + plainTab); }) });
      expect(plain.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_UNEXPRESSIBLE_TEXT', message: expect.stringContaining('outside a front-list entry laid out as one') })]);
    },
  );
});

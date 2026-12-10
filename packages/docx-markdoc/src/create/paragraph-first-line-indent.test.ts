import JSZip from 'jszip';
import { describe, expect } from 'vitest';
import { parseXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { creationGrammarHelp } from '../cli-help.js';
import { createDocumentFromMarkdoc, type CreationCertificate } from './create.js';
import type { CreationLowering } from './lower.js';
import { projectSourceText } from './oracle.js';
import { pullCreationEdits } from './pull.js';

const TEST_FEATURE = 'add-created-paragraph-first-line-indent';
const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Issue 1605 first-line indent on paragraph layout',
    severity: 'critical',
  })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.3.1.12' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** A synthetic agreement clause: a body paragraph, an (a) clause and an (i) clause, each with a first-line indent, then a plain paragraph. */
const AGREEMENT = [
  '---',
  'title: Share Purchase Agreement',
  '---',
  '',
  '{% paragraph-layout indent-first="0.5" %}The Seller shall deliver the Shares to the Buyer at Closing, free and clear of all liens.{% /paragraph-layout %}',
  '',
  '{% paragraph-layout indent-first="1" %}(a) the share certificates for the Shares, duly endorsed for transfer to the Buyer;{% /paragraph-layout %}',
  '',
  '{% paragraph-layout align="left" indent-left="0.5" indent-first="1" %}(i) one certificate for each holder of record named in the Disclosure Schedule.{% /paragraph-layout %}',
  '',
  'The Buyer shall pay the Purchase Price at Closing.',
  '',
].join('\n');

/** Every body paragraph's direct w:jc and w:ind, with its text, read from the DOCX bytes through the DOM. */
async function bodyLayouts(docx: Buffer): Promise<Array<{ text: string; jc?: string; ind?: Record<string, string>; indCount: number }>> {
  const document = parseXml(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'));
  const body = document.getElementsByTagNameNS(W, 'body')[0]!;
  return Array.from(body.childNodes)
    .filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === 'p')
    .map((paragraph) => {
      const pPr = Array.from(paragraph.childNodes).find((node): node is Element => node.nodeType === 1 && (node as Element).localName === 'pPr');
      const own = (name: string) => (pPr ? Array.from(pPr.childNodes).filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === name) : []);
      const jc = own('jc')[0];
      const ind = own('ind');
      return {
        text: Array.from(paragraph.getElementsByTagNameNS(W, 't')).map((t) => t.textContent ?? '').join(''),
        ...(jc ? { jc: jc.getAttributeNS(W, 'val') ?? '' } : {}),
        ...(ind[0] ? { ind: Object.fromEntries(Array.from(ind[0].attributes).map((attribute) => [attribute.localName, attribute.value])) } : {}),
        indCount: ind.length,
      };
    });
}

function layoutOf(layouts: Awaited<ReturnType<typeof bodyLayouts>>, text: string) {
  return layouts.find((paragraph) => paragraph.text.startsWith(text));
}

async function failure(source: string): Promise<{ code?: string; message: string } | undefined> {
  return createDocumentFromMarkdoc(source).then(() => undefined, (error: { code?: string; message: string }) => error);
}

async function editDocument(docx: Buffer, change: (xml: string) => string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  zip.file('word/document.xml', change(await zip.file('word/document.xml')!.async('string')));
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('Traceability: first-line indent on created paragraph layout', () => {
  test.openspec('[SDX-MDOC-PARAFIRST-01] indent-first writes a first-line indent and is verified')(
    'Scenario: indent-first writes a first-line indent and is verified',
    async () => {
      const created = await createDocumentFromMarkdoc(AGREEMENT);
      expect(created.certificate.passed).toBe(true);

      const layouts = await bodyLayouts(created.docx);
      // 0.5 inch is 720 twips; the first line moves right and nothing hangs.
      expect(layoutOf(layouts, 'The Seller shall deliver')).toEqual({ text: expect.any(String), ind: { firstLine: '720' }, indCount: 1 });
      expect(layoutOf(layouts, '(a) the share certificates')).toEqual({ text: expect.any(String), ind: { firstLine: '1440' }, indCount: 1 });
      // With indent-left, both attributes sit on one w:ind.
      expect(layoutOf(layouts, '(i) one certificate')).toEqual({ text: expect.any(String), jc: 'left', ind: { left: '720', firstLine: '1440' }, indCount: 1 });
      expect(layoutOf(layouts, 'The Buyer shall pay')).toEqual({ text: expect.any(String), indCount: 0 });
      expect(layouts.some((paragraph) => paragraph.ind?.hanging !== undefined)).toBe(false);

      expect(created.certificate.checks.readback).toMatchObject({ passed: true, layouts: { paragraphs: 3, negativeControlDetected: true } });
      expect(created.certificate.checks.roundTrip.paragraphLayout).toEqual({
        passed: true,
        paragraphs: { expected: 3, actual: 3 },
        mismatches: [],
        negativeControls: { changedLayout: true, droppedParagraph: true, movedLayout: true },
      });
      // The source oracle reads the first-line indent straight from the tag's attributes.
      expect(projectSourceText(AGREEMENT).body.map((entry) => entry.layout ?? null)).toEqual([
        'ind.firstLine=720', 'ind.firstLine=1440', 'jc=left ind.left=720 ind.firstLine=1440', null,
      ]);

      // An unquoted number is the same value.
      const unquoted = await createDocumentFromMarkdoc('{% paragraph-layout indent-first=0.25 %}Text.{% /paragraph-layout %}\n');
      expect((await bodyLayouts(unquoted.docx))[0]).toEqual({ text: 'Text.', ind: { firstLine: '360' }, indCount: 1 });

      const help = creationGrammarHelp().join('\n');
      expect(help).toContain('paragraph-layout (align, indent-left, indent-first, indent-hanging, tabs, keep-with-next, keep-lines, style)');
      expect(help).toContain('indent-left, indent-first and indent-hanging each 0.25 to 6.5 in steps of 0.25 (inches; indent-first moves the first line only, not with indent-hanging;');
    },
  );

  test.openspec('[SDX-MDOC-PARAFIRST-02] verification fails when a first-line indent is lost')(
    'Scenario: verification fails when a first-line indent is lost',
    async () => {
      const dropIndent = (lowering: CreationLowering): CreationLowering => {
        const spec = JSON.parse(JSON.stringify(lowering.spec));
        let done = false;
        const visit = (value: unknown): void => {
          if (done || !value || typeof value !== 'object') return;
          const record = value as Record<string, unknown>;
          const runs = record.runs as Array<{ text?: string }> | undefined;
          if (record.indent !== undefined && runs?.some((run) => run.text?.startsWith('The Seller shall deliver'))) {
            delete record.indent;
            done = true;
            return;
          }
          for (const child of Object.values(record)) visit(child);
        };
        visit(spec);
        expect(done).toBe(true);
        return { ...lowering, spec };
      };
      const error = await createDocumentFromMarkdoc(AGREEMENT, { transformLowering: dropIndent }).then(() => undefined, (caught: { code?: string; details?: unknown }) => caught);
      expect(error?.code).toBe('CREATION_VERIFICATION_FAILED');
      const certificate = error!.details as CreationCertificate;
      expect(certificate.checks.readback.passed).toBe(false);
      expect(certificate.checks.readback.detail).toContain('paragraph 1 layout: expected "ind.firstLine=720"');
      expect(certificate.checks.roundTrip.paragraphLayout?.passed).toBe(false);
      expect(certificate.checks.roundTrip.paragraphLayout?.mismatches[0]).toMatchObject({
        paragraph: 1,
        expected: expect.stringMatching(/^ind\.firstLine=720 \| The Seller shall deliver/u),
        actual: expect.stringMatching(/^no layout \| The Seller shall deliver/u),
      });
    },
  );

  test.openspec('[SDX-MDOC-PARAFIRST-03] indent-first with indent-hanging, or outside its list, fails closed')(
    'Scenario: indent-first with indent-hanging, or outside its list, fails closed',
    async () => {
      const cases: Array<[string, RegExp]> = [
        ['{% paragraph-layout indent-first="0.5" indent-hanging="0.5" %}Text.{% /paragraph-layout %}\n', /cannot combine indent-first and indent-hanging/u],
        ['{% paragraph-layout indent-left="1" indent-first="0.5" indent-hanging="0.5" %}Text.{% /paragraph-layout %}\n', /cannot combine indent-first and indent-hanging/u],
        ['{% paragraph-layout indent-first="0.3" %}Text.{% /paragraph-layout %}\n', /paragraph-layout indent-first must be one of 0\.25 to 6\.5 in steps of 0\.25, got "0\.3"/u],
        ['{% paragraph-layout indent-first=6.75 %}Text.{% /paragraph-layout %}\n', /paragraph-layout indent-first must be one of 0\.25 to 6\.5 in steps of 0\.25, got 6\.75/u],
      ];
      for (const [source, message] of cases) {
        const error = await failure(source);
        expect(error?.code, source).toBe('INVALID_PARAGRAPH_LAYOUT');
        expect(error?.message, source).toMatch(message);
      }
    },
  );

  test.openspec('[SDX-MDOC-PARAFIRST-04] pull writes the first-line indent back')(
    'Scenario: pull writes the first-line indent back',
    async () => {
      // Retyping all of a paragraph's words: pull writes the paragraph in a tag with the same attributes again.
      for (const [source, expected] of [
        ['{% paragraph-layout indent-first="0.5" %}Alpha.{% /paragraph-layout %}\n', '{% paragraph-layout indent-first="0.5" %}Gamma.{% /paragraph-layout %}\n'],
        ['{% paragraph-layout align="justify" indent-left="0.5" indent-first="1" %}Alpha.{% /paragraph-layout %}\n', '{% paragraph-layout align="justify" indent-left="0.5" indent-first="1" %}Gamma.{% /paragraph-layout %}\n'],
      ] as const) {
        const one = await createDocumentFromMarkdoc(source);
        const retyped = await pullCreationEdits({ source, base: one, edited: await editDocument(one.docx, (xml) => xml.replace('Alpha.', 'Gamma.')) });
        expect(retyped, source).toMatchObject({ complete: true, diagnostics: [], pulledSource: expected });
        const again = await createDocumentFromMarkdoc(retyped.pulledSource!);
        expect(layoutOf(await bodyLayouts(again.docx), 'Gamma.')?.ind).toEqual(layoutOf(await bodyLayouts(one.docx), 'Alpha.')?.ind);
      }

      // A changed word inside a tag keeps the tag, and the rebuilt document carries the same first-line indents.
      const base = await createDocumentFromMarkdoc(AGREEMENT);
      const edited = await editDocument(base.docx, (xml) => xml.replace('The Seller shall deliver', 'The Seller shall transfer'));
      const pulled = await pullCreationEdits({ source: AGREEMENT, base, edited });
      expect(pulled).toMatchObject({ complete: true, diagnostics: [] });
      expect(pulled.pulledSource).toBe(AGREEMENT.replace('The Seller shall deliver', 'The Seller shall transfer'));
      const rebuilt = await createDocumentFromMarkdoc(pulled.pulledSource!);
      expect(rebuilt.certificate.passed).toBe(true);
      expect((await bodyLayouts(rebuilt.docx)).map((paragraph) => paragraph.ind ?? null)).toEqual((await bodyLayouts(base.docx)).map((paragraph) => paragraph.ind ?? null));

      // A retyped paragraph that sets both w:firstLine and w:hanging is not written in a tag the grammar would reject.
      const source = '{% paragraph-layout indent-left="1" indent-first="0.5" %}Alpha.{% /paragraph-layout %}\n';
      const one = await createDocumentFromMarkdoc(source);
      const both = await editDocument(one.docx, (xml) => xml.replace('Alpha.', 'Gamma.').replace('w:firstLine="720"', 'w:firstLine="720" w:hanging="720"'));
      expect(both.equals(one.docx)).toBe(false);
      const conflicted = await pullCreationEdits({ source, base: one, edited: both });
      expect(conflicted.complete).toBe(false);
      expect(conflicted.diagnostics.map((diagnostic) => diagnostic.code)).toContain('PULL_PARAGRAPH_FORMATTING');
      expect(conflicted.pulledSource ?? '').not.toContain('paragraph-layout');
    },
  );
});

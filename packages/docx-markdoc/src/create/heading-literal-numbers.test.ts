import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect } from 'vitest';
import { parseXml, serializeXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { lintCreationSource } from './cli-create.js';
import { createDocumentFromMarkdoc } from './create.js';
import { resolveLiteralHeadingNumbers } from './heading-literals.js';
import { lowerCreationMarkdoc } from './lower.js';
import { comparePdfWords, projectSourceText } from './oracle.js';
import { pullCreationEdits } from './pull.js';

const TEST_FEATURE = 'add-created-literal-heading-numbers';
const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Issue 1798 literal Article and Section numbers in created headings',
    severity: 'critical',
  })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.9.23' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.13.6.2' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const LEGAL = ['---', 'heading-numbers: legal', '---'];

/** The issue's sample: two Articles, their Sections, a cross-reference to an assigned id. */
const SAMPLE = [
  ...LEGAL,
  '# Sample Supply Agreement',
  '',
  '## ARTICLE I — Definitions',
  '',
  '### Section 1.01 Defined Terms.',
  '',
  'Terms defined in {% xref to="s-2-01" /%} apply throughout.',
  '',
  '### Section 1.02 Interpretation.',
  '',
  '## ARTICLE II — Supply',
  '',
  '### Section 2.01 Orders.',
  '',
  'Orders are placed under {% xref to="art-2" /%}.',
  '',
].join('\n');

/** The same source with no literal numbers and the ids written by hand. */
const HAND_WRITTEN = [
  ...LEGAL,
  '# Sample Supply Agreement',
  '',
  '## Definitions {% #art-1 %}',
  '',
  '### Defined Terms. {% #s-1-01 %}',
  '',
  'Terms defined in {% xref to="s-2-01" /%} apply throughout.',
  '',
  '### Interpretation. {% #s-1-02 %}',
  '',
  '## Supply {% #art-2 %}',
  '',
  '### Orders. {% #s-2-01 %}',
  '',
  'Orders are placed under {% xref to="art-2" /%}.',
  '',
].join('\n');

async function documentXml(docx: Buffer): Promise<string> {
  return (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
}

async function failure(source: string): Promise<{ code?: string; message?: string; details?: unknown }> {
  const error = await createDocumentFromMarkdoc(source).then(() => undefined, (caught: { code?: string; message?: string; details?: unknown }) => caught);
  expect(error, source).toBeDefined();
  return { code: error!.code, message: error!.message, details: error!.details };
}

async function withDocument(docx: Buffer, edit: (document: Document) => void): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  const document = parseXml(await zip.file('word/document.xml')!.async('string'));
  edit(document);
  zip.file('word/document.xml', serializeXml(document));
  return zip.generateAsync({ type: 'nodebuffer' });
}

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('literal heading numbers in created documents (#1798)', () => {
  test.openspec('[SDX-MDOC-LITNUM-01] a literal Article or Section number is checked, removed and gives the heading an id')(
    'Scenario: a literal Article or Section number is checked, removed and gives the heading an id',
    async () => {
      const created = await createDocumentFromMarkdoc(SAMPLE);
      const hand = await createDocumentFromMarkdoc(HAND_WRITTEN);
      expect(created.certificate.passed).toBe(true);
      expect(await documentXml(created.docx)).toBe(await documentXml(hand.docx));
      expect(created.docx.equals(hand.docx)).toBe(true);
      expect(created.readback.paragraphs).toEqual([
        'Sample Supply Agreement',
        'Definitions',
        'Defined Terms.',
        'Terms defined in Section 2.01 apply throughout.',
        'Interpretation.',
        'Supply',
        'Orders.',
        'Orders are placed under ARTICLE II.',
      ]);

      // Every separator the issue names, and the word in any case, read the same.
      const articleForms = ['ARTICLE I — Definitions', 'Article I – Definitions', 'article I - Definitions', 'ARTICLE I: Definitions', 'ARTICLE I. Definitions', 'ARTICLE I Definitions', 'ARTICLE I—Definitions', 'ARTICLE I:Definitions', 'ArTiClE I   Definitions'];
      const sectionForms = ['Section 1.01 Defined Terms.', 'SECTION 1.01 Defined Terms.', 'section 1.01\tDefined Terms.'];
      for (const article of articleForms) {
        for (const section of sectionForms) {
          const source = [...LEGAL, `## ${article}`, '', `### ${section}`, ''].join('\n');
          expect(resolveLiteralHeadingNumbers(source), `${article} / ${section}`).toBe([...LEGAL, '## Definitions {% #art-1 %}', '', '### Defined Terms. {% #s-1-01 %}', ''].join('\n'));
        }
      }

      // An explicit id wins; headings with and without literals mix; markup and an ATX closing sequence are kept.
      const mixed = [
        ...LEGAL,
        '## ARTICLE I — Definitions {% #definitions %}',
        '',
        '### Defined **Terms**',
        '',
        '### Section 1.02 **Interpretation** ##',
        '',
        '## Supply',
        '',
        '### Section 2.01 Orders.',
        '',
        'See {% xref to="definitions" /%}, {% xref to="s-1-02" /%} and {% xref to="s-2-01" number="bare" /%}.',
        '',
      ].join('\n');
      expect(resolveLiteralHeadingNumbers(mixed).split('\n').slice(3, 10)).toEqual([
        '## Definitions {% #definitions %}',
        '',
        '### Defined **Terms**',
        '',
        '### **Interpretation** {% #s-1-02 %} ##',
        '',
        '## Supply',
      ]);
      const built = await createDocumentFromMarkdoc(mixed);
      expect(built.readback.paragraphs).toEqual(['Definitions', 'Defined Terms', 'Interpretation', 'Supply', 'Orders.', 'See ARTICLE I, Section 1.02 and 2.01.']);

      // A Section number of three digits, and line endings, are kept as written.
      const crlf = SAMPLE.replace(/\n/gu, '\r\n');
      expect(resolveLiteralHeadingNumbers(crlf)).toBe(resolveLiteralHeadingNumbers(SAMPLE).replace(/\n/gu, '\r\n'));
      expect((await createDocumentFromMarkdoc(crlf)).docx.equals(created.docx)).toBe(true);
    },
  );

  test.openspec('[SDX-MDOC-LITNUM-02] a literal that is not the computed number, or that cannot be read, fails closed')(
    'Scenario: a literal that is not the computed number, or that cannot be read, fails closed',
    async () => {
      const wrong = await failure(SAMPLE.replace('### Section 1.02 Interpretation.', '### Section 1.03 Interpretation.'));
      expect(wrong).toMatchObject({ code: 'HEADING_NUMBER_MISMATCH', details: { line: 12, typed: '1.03', computed: '1.02' } });
      expect(wrong.message).toContain('Section 1.03');
      expect(wrong.message).toContain('Section 1.02');
      expect(wrong.message).toContain('line 12');
      expect(await failure(SAMPLE.replace('## ARTICLE II — Supply', '## ARTICLE III — Supply'))).toMatchObject({ code: 'HEADING_NUMBER_MISMATCH', details: { line: 14, typed: 'III', computed: 'II' } });
      // The number must be in the form the numbering writes: zero-padded Sections, Roman Articles.
      expect(await failure(SAMPLE.replace('### Section 1.02 Interpretation.', '### Section 01.02 Interpretation.'))).toMatchObject({ code: 'HEADING_NUMBER_MISMATCH', details: { typed: '01.02', computed: '1.02' } });

      // A number-like start in a form create cannot read is still refused, and the message names the form it reads.
      const period = await failure([...LEGAL, '## Definitions', '', '### Section 1.01. Terms', ''].join('\n'));
      expect(period).toMatchObject({ code: 'DUPLICATE_HEADING_NUMBER', details: { line: 6 } });
      expect(period.message).toContain('"Section 4.02 Title"');
      expect(await failure([...LEGAL, '## Definitions', '', '### Section 1.01 - Terms', ''].join('\n'))).toMatchObject({ code: 'DUPLICATE_HEADING_NUMBER', details: { line: 6 } });
      expect(await failure([...LEGAL, '## **ARTICLE I** Definitions', ''].join('\n'))).toMatchObject({ code: 'DUPLICATE_HEADING_NUMBER', details: { line: 4 } });
      expect(await failure([...LEGAL, '## ARTICLE I', ''].join('\n'))).toMatchObject({ code: 'DUPLICATE_HEADING_NUMBER', details: { line: 4 } });
      // A hyphen or period with no space after it cites a part of an Article ("Article IV-A"): not read as a number.
      expect(await failure([...LEGAL, '## ARTICLE I.Definitions', ''].join('\n'))).toMatchObject({ code: 'DUPLICATE_HEADING_NUMBER', details: { line: 4 } });
      expect(await failure([...LEGAL, '## ARTICLE I-Definitions', ''].join('\n'))).toMatchObject({ code: 'DUPLICATE_HEADING_NUMBER', details: { line: 4 } });
      expect(await failure([...LEGAL, '## ArTiClE I {% #given %}', ''].join('\n'))).toMatchObject({ code: 'DUPLICATE_HEADING_NUMBER', details: { line: 4 } });

      // An assigned id that another block names explicitly fails, naming both lines.
      const taken = await failure([...LEGAL, '## ARTICLE I — Definitions', '', '### Terms {% #art-1 %}', ''].join('\n'));
      expect(taken).toMatchObject({ code: 'DUPLICATE_ID', details: { line: 4 } });
      expect(taken.message).toContain('line 6');
      const takenByItem = await failure([...LEGAL, '## Definitions', '', '1. A clause. {% #s-2-01 %}', '', '## Supply', '', '### Section 2.01 Orders.', ''].join('\n'));
      expect(takenByItem.code).toBe('DUPLICATE_ID');

      // A Section number without the numbering's zero names its Article's Section: it fails with the computed number.
      expect(await failure([...LEGAL, '## Definitions', '', '### Section 1.1 Terms', ''].join('\n'))).toMatchObject({ code: 'HEADING_NUMBER_MISMATCH', details: { line: 6, typed: '1.1', computed: '1.01' } });

      // A regulation number is heading text: three digits after the point are read as a number only from Section N.100 on.
      const regulation = [...LEGAL, '## Definitions', '', '### Section 1.409 Regulations', ''].join('\n');
      expect(resolveLiteralHeadingNumbers(regulation)).toBe(regulation);
      const hundred = (last: string) => [...LEGAL, '## Definitions', '', ...Array.from({ length: 99 }, (_, k) => [`### Heading ${k + 1}`, '']).flat(), `### ${last}`, ''].join('\n');
      expect(resolveLiteralHeadingNumbers(hundred('Section 1.100 Payment')).split('\n').at(-2)).toBe('### Payment {% #s-1-100 %}');
      expect(() => resolveLiteralHeadingNumbers(hundred('Section 1.101 Payment'))).toThrow(expect.objectContaining({ code: 'HEADING_NUMBER_MISMATCH', details: { line: 204, typed: '1.101', computed: '1.100' } }));

      // In a form create cannot read, the same numbers are refused rather than kept as heading text.
      expect(await failure([...LEGAL, '## Definitions', '', '### **Section 1.1** Terms', ''].join('\n'))).toMatchObject({ code: 'DUPLICATE_HEADING_NUMBER', details: { line: 6 } });
      expect(await failure(hundred('Section 1.101. Payment'))).toMatchObject({ code: 'DUPLICATE_HEADING_NUMBER', details: { line: 204 } });
      expect(await failure(hundred('**Section 1.100** Payment'))).toMatchObject({ code: 'DUPLICATE_HEADING_NUMBER', details: { line: 204 } });
      expect((await createDocumentFromMarkdoc([...LEGAL, '## Definitions', '', '### **Section 1.409** Regulations', ''].join('\n'))).readback.paragraphs).toEqual(['Definitions', 'Section 1.409 Regulations']);

      // A wrong number is reported as one even when the id its heading would take is written elsewhere.
      expect(await failure([...LEGAL, '## Definitions', '', '### Section 1.02 Terms', '', '### Scope {% #s-1-01 %}', ''].join('\n'))).toMatchObject({ code: 'HEADING_NUMBER_MISMATCH', details: { line: 6, typed: '1.02', computed: '1.01' } });

      // A structural error is reported before a number to retype: no Section number can follow clauses under its Article.
      expect(await failure([...LEGAL, '## Definitions', '', '1. A clause.', '', '### Section 1.02 Terms', ''].join('\n'))).toMatchObject({ code: 'SECTION_AFTER_ARTICLE_CLAUSES', details: { line: 8 } });

      // A Section before any Article keeps its own error.
      expect(await failure([...LEGAL, '### Section 1.01 Orphan', ''].join('\n'))).toMatchObject({ code: 'HEADING_NUMBER_SKIPS_LEVEL', details: { line: 4 } });

      // Without heading-numbers: legal, a literal number is heading text and gives no id.
      const plain = ['# Agreement', '', '## ARTICLE IV — Definitions', '', '### Section 9.99 Terms', ''].join('\n');
      expect(resolveLiteralHeadingNumbers(plain)).toBe(plain);
      expect((await createDocumentFromMarkdoc(plain)).readback.paragraphs).toEqual(['Agreement', 'ARTICLE IV — Definitions', 'Section 9.99 Terms']);
    },
  );

  test.openspec('[SDX-MDOC-LITNUM-03] every reader of the source sees the heading text without its literal number')(
    'Scenario: every reader of the source sees the heading text without its literal number',
    async () => {
      const source = [
        ...LEGAL,
        '# Sample Supply Agreement',
        '',
        '{% toc /%}',
        '',
        '## ARTICLE I — Definitions',
        '',
        '### Section 1.01 Defined Terms.',
        '',
        'The heading of {% xref to="s-1-01" show="text" /%} is shown as text; Section 1.01 is typed here.',
        '',
      ].join('\n');
      const created = await createDocumentFromMarkdoc(source, { warnOnBareXref: true });
      expect(created.certificate.passed).toBe(true);
      expect(created.readback.tableOfContents?.entries.map((entry) => entry.text)).toEqual(['ARTICLE I Definitions', 'Section 1.01 Defined Terms.']);
      expect(created.readback.paragraphs).toContain('The heading of Defined Terms. is shown as text; Section 1.01 is typed here.');
      // The bare-reference scan reports the typed reference in the body, not the heading's own literal.
      expect(created.lowering.bareReferences.map((warning) => [warning.line, warning.text])).toEqual([[12, 'Section 1.01']]);

      // The PDF word check expects each label once, before the heading text.
      const expected = projectSourceText(source.replace('{% toc /%}\n\n', ''), { reader: 'libreoffice' });
      const page = 'Sample Supply Agreement\nARTICLE I Definitions\nSection 1.01 Defined Terms.\nThe heading of Defined Terms. is shown as text; Section 1.01 is typed here.\n';
      expect(comparePdfWords(expected, [page]).passed).toBe(true);
      expect(comparePdfWords(expected, [page.replace('ARTICLE I Definitions', 'Definitions')]).passed).toBe(false);

      // The lowering, and the lint validate --create runs, read the same.
      expect(lowerCreationMarkdoc(source).projection.paragraphs).toEqual(lowerCreationMarkdoc(resolveLiteralHeadingNumbers(source)).projection.paragraphs);
      const directory = await mkdtemp(path.join(tmpdir(), 'literal-heading-numbers-'));
      directories.push(directory);
      await writeFile(path.join(directory, 'source.mdoc'), SAMPLE);
      await expect(lintCreationSource(path.join(directory, 'source.mdoc'))).resolves.toBeDefined();
      await writeFile(path.join(directory, 'wrong.mdoc'), SAMPLE.replace('Section 2.01', 'Section 2.02'));
      await expect(lintCreationSource(path.join(directory, 'wrong.mdoc'))).rejects.toMatchObject({ code: 'HEADING_NUMBER_MISMATCH' });
    },
  );

  test.openspec('[SDX-MDOC-LITNUM-04] pull reads a source with literal numbers and writes one that builds the same document')(
    'Scenario: pull reads a source with literal numbers and writes one that builds the same document',
    async () => {
      const base = await createDocumentFromMarkdoc(SAMPLE);
      expect(await pullCreationEdits({ source: SAMPLE, base, edited: base.docx })).toMatchObject({ complete: true, diagnostics: [], changes: [] });

      const edited = await withDocument(base.docx, (document) => {
        const text = Array.from(document.getElementsByTagNameNS(W, 't')).find((node) => node.textContent === 'Interpretation.')!;
        text.textContent = 'Interpretation and Construction.';
      });
      const pulled = await pullCreationEdits({ source: SAMPLE, base, edited });
      expect(pulled.diagnostics).toEqual([]);
      expect(pulled.complete).toBe(true);
      expect(pulled.pulledSource).toBe(resolveLiteralHeadingNumbers(SAMPLE).replace('### Interpretation.', '### Interpretation and Construction.'));
      const rebuilt = await createDocumentFromMarkdoc(pulled.pulledSource!);
      expect(rebuilt.readback.paragraphs[4]).toBe('Interpretation and Construction.');
      expect(rebuilt.docx.equals((await createDocumentFromMarkdoc(SAMPLE.replace('Section 1.02 Interpretation.', 'Section 1.02 Interpretation and Construction.'))).docx)).toBe(true);
    },
  );
});

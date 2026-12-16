import { describe, expect } from 'vitest';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { createDocumentFromMarkdoc as create } from './create.js';
import { markdownFootnotes } from './markdown-footnotes.js';
import { pullCreationEdits } from './pull.js';

const TEST_FEATURE = 'add-markdown-footnotes';
const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Markdown Footnotes',
  severity: 'normal',
});

const sample = '# Sample\n\nThe Seller shall deliver the goods.[^1]\n\n[^1]: Delivery terms are set out in Schedule 2.';
const twin = '# Sample\n\nThe Seller shall deliver the goods.{% fnref id="1" /%}\n\n{% footnote id="1" %}Delivery terms are set out in Schedule 2.{% /footnote %}';

describe('Markdown footnotes', () => {
  test.openspec('[SDX-MDOC-MDFN-01] Markdown and tagged footnotes produce identical documents')(
    'Scenario: Markdown and tagged footnotes produce identical documents',
    async () => {
      const base = await create(sample);
      expect(base.docx.equals((await create(twin)).docx)).toBe(true);
      expect(base.readback.footnotes).toHaveLength(1);
      const markdown = 'First[^z-1_] then second[^a].\n\n[^a]: Second\n[^z-1_]: **First**\n    continued\n\n    Next paragraph.';
      const tags = 'First{% fnref id="z-1_" /%} then second{% fnref id="a" /%}.\n\n{% footnote id="a" %}Second{% /footnote %}\n\n{% footnote id="z-1_" %}\n**First**\ncontinued\n\nNext paragraph.\n{% /footnote %}';
      expect((await create(markdown)).docx.equals((await create(tags)).docx)).toBe(true);
      const literal = '---\ntitle: Sample [^x]\n---\n\nEscaped \\[^1] and {% literal %}[^no]{% /literal %}.\n\n{% signature-block party="A" %}\nName: [^2]\n{% /signature-block %}';
      expect(markdownFootnotes(literal).source).toBe(literal);
      expect((await create('Text[^a].\n\n{% footnote id="a" %}Note{% /footnote %}')).readback.footnotes).toHaveLength(1);
    },
  );

  test.openspec('[SDX-MDOC-MDFN-02] Footnote errors name authored lines')(
    'Scenario: Footnote errors name authored lines',
    async () => {
      await expect(create('A[^a] and B[^b].\n\n[^a]: First.\n\n[^b]: Second.\n[^b]: Again.')).rejects.toThrow(/first at line 5/u);
      for (const [source, code, line] of [
        ['Text[^n].\n\n[^n]: Before\u2028After\u0007.', 'INVALID_CHARACTER', 3],
        ['Text[^n].\r\r[^n]: Before\u0007.', 'INVALID_CHARACTER', 3],
        ['Text.\n\nOther[^2].', 'FOOTNOTE_REFERENCE_WITHOUT_BODY', 3],
        ['Text[^n].\n\n[^n]: First.\n\u000B\n    Second.', 'INVALID_CHARACTER', 4],
        ['Text.\n\n[^a]: Unused', 'FOOTNOTE_BODY_WITHOUT_REFERENCE', 3],
        [sample + '\n[^1]: Again', 'DUPLICATE_FOOTNOTE_ID', 6],
        [sample + '\n\n    Nested[^2].', 'NESTED_FOOTNOTE', 7],
        [sample + '\n\nBad[^2].', 'FOOTNOTE_REFERENCE_WITHOUT_BODY', 7],
      ] as const) {
        await expect(create(source)).rejects.toMatchObject({ issues: expect.arrayContaining([expect.objectContaining({ code, line })]) });
      }
    },
  );

  test.openspec('[SDX-MDOC-MDFN-03] Pull reports conversion to tags')(
    'Scenario: Pull reports conversion to tags',
    async () => {
      const cr = 'Deliver Text now[^n].\r\n\r\n[^n]: Note.\r\rTrailing paragraph.\n';
      const crBase = await create(cr);
      expect(crBase.readback.paragraphs).toContain('Trailing paragraph.');
      const crResult = await pullCreationEdits({ source: cr, base: crBase, edited: (await create(cr.replace('Text', 'Terms'))).docx });
      expect(crResult.pulledSource, JSON.stringify(crResult.diagnostics)).toContain('{% /footnote %}\r\rTrailing paragraph.\n');
      const mixed = sample.replaceAll('\n', '\r\n') + '\n\nUnchanged paragraph.\n';
      const pulled = await pullCreationEdits({ source: mixed, base: await create(mixed), edited: (await create(mixed.replace('goods', 'items'))).docx });
      expect(pulled.pulledSource).toContain('{% /footnote %}\n\nUnchanged paragraph.\n');
      const result = await pullCreationEdits({ source: sample, base: await create(sample), edited: (await create(sample.replace('goods', 'items'))).docx });
      expect(result).toMatchObject({ complete: true, markdownFootnotesConverted: true });
      expect(result.pulledSource).toContain('items.{% fnref id="1" /%}');
      expect(result.pulledSource).toContain('{% footnote id="1" %}');
    },
  );
});

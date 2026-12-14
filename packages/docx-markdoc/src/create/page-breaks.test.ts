import { describe, expect } from 'vitest';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { createDocumentFromMarkdoc } from './create.js';

const TEST_FEATURE = 'update-created-page-breaks';
const test = testAllure.epic('DOCX Markdoc')
  .withLabels({ feature: TEST_FEATURE, story: 'Page Break Placement', severity: 'normal' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.3.1.23' });

const page = '{% page-break /%}';
const build = (...blocks: string[]) => createDocumentFromMarkdoc(['First.', ...blocks].join('\n\n'));

describe('Page break placement', () => {
  test.openspec('[SDX-MDOC-BREAK-01] redundant and trailing breaks are discarded')(
    'Scenario: redundant and trailing breaks are discarded',
    async () => {
      const section = '{% section /%}';
      const created = await build(page, section, 'Next.', page);
      expect(created.certificate.passed).toBe(true);
      expect(created.docx.equals((await build(section, 'Next.')).docx)).toBe(true);
      expect(created.lowering.pageBreakWarnings.map(({ code, line }) => [code, line])).toEqual([
        ['PAGE_BREAK_BEFORE_SECTION', 3], ['DANGLING_PAGE_BREAK', 9],
      ]);
    },
  );

  test.openspec('[SDX-MDOC-BREAK-02] consecutive breaks collapse to one')(
    'Scenario: consecutive breaks collapse to one',
    async () => {
      const created = await build(page, page, 'Next.');
      expect(created.certificate.passed).toBe(true);
      expect(created.docx.equals((await build(page, 'Next.')).docx)).toBe(true);
      expect(created.lowering.pageBreakWarnings).toMatchObject([{ code: 'DUPLICATE_PAGE_BREAK', line: 5 }]);
    },
  );

  test.openspec('[SDX-MDOC-BREAK-03] a table starts on the next page')(
    'Scenario: a table starts on the next page',
    async () => {
      const created = await build(page, '{% table %}\n* Item\n* Cost\n---\n* Tea\n* Five\n{% /table %}');
      expect(created.certificate.passed).toBe(true);
      expect(created.lowering.pageBreakWarnings).toEqual([]);
      const blocks = created.lowering.spec.sections[0]!.blocks;
      expect(blocks).toHaveLength(2);
      const table = blocks[1];
      expect(table?.kind === 'table' && table.rows[0]?.cells[0]?.blocks[0]).toMatchObject({ pageBreakBefore: true });
    },
  );
});

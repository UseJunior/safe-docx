import { describe, expect, test } from 'vitest';
import { createDocumentFromMarkdoc } from './create.js';

const page = '{% page-break /%}';
const build = (...blocks: string[]) => createDocumentFromMarkdoc(['First.', ...blocks].join('\n\n'));

describe('Page break placement', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.1.23
  test(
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

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.1.23
  test(
    'Scenario: consecutive breaks collapse to one',
    async () => {
      const created = await build(page, page, 'Next.');
      expect(created.certificate.passed).toBe(true);
      expect(created.docx.equals((await build(page, 'Next.')).docx)).toBe(true);
      expect(created.lowering.pageBreakWarnings).toMatchObject([{ code: 'DUPLICATE_PAGE_BREAK', line: 5 }]);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.1.23
  test(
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

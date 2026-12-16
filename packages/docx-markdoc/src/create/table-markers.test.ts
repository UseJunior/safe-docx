import { describe, expect } from 'vitest';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { createDocumentFromMarkdoc } from './create.js';
import { removeIgnorableTags } from './ignorable-tags.js';

const TEST_FEATURE = 'update-created-table-markers';
const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Ignorable Table Markers',
  severity: 'normal',
});

const table = ['{% table %}', '* Item', '* Price', '---', '* Widget', '* 10', '---', '* Gadget', '* 20', '{% /table %}'];
const marker = '{% x-source-page n=3 /%}';
function insert(index: number, text: string): string {
  return [...table.slice(0, index), text, ...table.slice(index)].join('\n');
}

describe('Table metadata', () => {
  test.openspec('[SDX-MDOC-TABLEMARK-01] marker lines preserve table bytes')(
    'Scenario: marker lines preserve table bytes',
    async () => {
      const plain = await createDocumentFromMarkdoc(table.join('\n'));
      for (const index of [1, 2, 4, 5, 6, 7, 9]) {
        const marked = await createDocumentFromMarkdoc(insert(index, marker));
        expect(marked.docx.equals(plain.docx), String(index)).toBe(true);
      }
      for (const continuation of ['Beta', '[keep]: /example']) {
        const plainCell = ['{% table %}', '* Alpha', '  ' + continuation, '---', '* Body', '{% /table %}'];
        const expected = await createDocumentFromMarkdoc(plainCell.join('\n'));
        plainCell.splice(2, 0, '  {% x-a /%}');
        expect((await createDocumentFromMarkdoc(plainCell.join('\n'))).docx.equals(expected.docx)).toBe(true);
      }
      const pipe = ['{% table %}', '| Label | Value |', '| --- | --- |', '| Item | One |', '{% /table %}'];
      const grid = await createDocumentFromMarkdoc(pipe.join('\n'));
      for (const index of [1, 2, 3, 4]) {
        const marked = [...pipe.slice(0, index), marker, ...pipe.slice(index)];
        expect((await createDocumentFromMarkdoc(marked.join('\n'))).docx.equals(grid.docx)).toBe(true);
      }
      const numbered = ['{% table %}', '1. Label | Value', '| --- | --- |', '| Item | One |', '| Other | Two |', '{% /table %}'];
      const numberedGrid = await createDocumentFromMarkdoc(numbered.join('\n'));
      numbered.splice(4, 0, marker);
      expect((await createDocumentFromMarkdoc(numbered.join('\n'))).docx.equals(numberedGrid.docx)).toBe(true);
      numbered[5] = '| {% page-break /%} | Two |';
      await expect(createDocumentFromMarkdoc(numbered.join('\n'))).rejects.toThrow(/line 6/u);
      const paired = [...table.slice(0, 4), '{% x-a %}', ...table.slice(4, 9), '{% /x-a %}', table[9]!].join('\r\n');
      expect(removeIgnorableTags(paired).removed).toBe(1);
      expect((await createDocumentFromMarkdoc(paired)).docx.equals(plain.docx)).toBe(true);
      expect((await createDocumentFromMarkdoc(insert(5, marker + ' {% X-b /%}'))).docx.equals(plain.docx)).toBe(true);
    },
  );

  test.openspec('[SDX-MDOC-TABLEMARK-02] table errors and original lines survive removal')(
    'Scenario: table errors and original lines survive removal',
    async () => {
      for (const first of ['{% page-break /%}', '{% page-break n= /%}', 'Unexpected text']) {
        const source = ['{% table %}', marker, first, '---', '* Body', '{% /table %}'].join('\n');
        await expect(createDocumentFromMarkdoc(source)).rejects.toThrow();
      }
      for (const invalid of ['{% page-break /%}', '{% x-a %}', '{% x-a %}\n{% /x-b %}', '{% x-a n= /%}', '{% x-a n=3 n=4 /%}']) {
        await expect(createDocumentFromMarkdoc(insert(6, invalid))).rejects.toThrow();
      }
      const duplicate = '{% table %}\n{% x-a n=3 n=4 /%}\n\n---\n\n* Body\n{% /table %}';
      await expect(createDocumentFromMarkdoc(duplicate)).rejects.toThrow(/line 2/u);
      for (const suffix of ['', '\n\n{% signature-block extra="Buyer" %}\nBy: __________\n{% /signature-block %}']) {
        await expect(createDocumentFromMarkdoc('---\ntitel: Agreement\n---\n\n' + duplicate + suffix)).rejects.toMatchObject({
          issues: expect.arrayContaining([
            expect.objectContaining({ code: 'UNSUPPORTED_CREATION_FRONTMATTER' }),
            expect.objectContaining({ code: 'INVALID_CREATION_MARKDOC', line: 6 }),
          ]),
          notRun: expect.arrayContaining([expect.objectContaining({ code: 'CREATION_CHECKS_NOT_RUN', message: expect.stringContaining('grammar checks did not run') })]),
        });
      }
      await expect(createDocumentFromMarkdoc(insert(6, '{% x-a n=3 n=4 /%}'))).rejects.toMatchObject({
        issues: [{ code: 'INVALID_CREATION_MARKDOC', line: 7 }],
      });
      await expect(createDocumentFromMarkdoc(duplicate.replace('n=3 n=4', 'n='))).rejects.toMatchObject({
        issues: [{ code: 'INVALID_CREATION_MARKDOC', line: 2 }],
      });
      const misplaced = duplicate.replace('/%}', '/%}\n{% page-break /%}');
      await expect(createDocumentFromMarkdoc(misplaced)).rejects.toMatchObject({
        issues: [
          { code: 'INVALID_CREATION_MARKDOC', line: 2 },
          { message: expect.stringContaining('tag page-break where a list was expected'), line: 3 },
        ],
      });
      const broken = '\n\n{% signature-block extra="Buyer" %}\nBy: __________\n{% /signature-block %}\n\n{% /example %}';
      await expect(createDocumentFromMarkdoc(duplicate + broken)).rejects.toMatchObject({
        issues: expect.arrayContaining([
          expect.objectContaining({ code: 'INVALID_CREATION_MARKDOC', line: 2 }),
          expect.objectContaining({ code: 'INVALID_SIGNATURE_BLOCK' }),
          expect.objectContaining({ code: 'INVALID_CREATION_MARKDOC', line: 13 }),
        ]),
      });
      const literal = '\n\n{% signature-block party="Buyer" %}\nReference: {% /example %}\nBy: __________\n{% /signature-block %}';
      await expect(createDocumentFromMarkdoc(duplicate + literal)).rejects.toMatchObject({
        issues: [{ code: 'INVALID_CREATION_MARKDOC', line: 2 }],
      });
      const bare = ['{% table %}', '| Label | Value |', '| --- | --- |', marker, '| Item | Section 9.01 |', '{% /table %}'];
      await expect(createDocumentFromMarkdoc(bare.join('\n'), { failOnBareXref: true })).rejects.toMatchObject({
        details: [{ line: 5 }],
      });
      await expect(createDocumentFromMarkdoc(insert(6, marker) + '\n\nBad <i>.')).rejects.toThrow(/line 13/u);
    },
  );
});

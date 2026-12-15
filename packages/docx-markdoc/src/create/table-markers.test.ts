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
      const paired = [...table.slice(0, 4), '{% x-a %}', ...table.slice(4, 9), '{% /x-a %}', table[9]!].join('\r\n');
      expect(removeIgnorableTags(paired).removed).toBe(1);
      expect((await createDocumentFromMarkdoc(paired)).docx.equals(plain.docx)).toBe(true);
      expect((await createDocumentFromMarkdoc(insert(5, marker + ' {% X-b /%}'))).docx.equals(plain.docx)).toBe(true);
    },
  );

  test.openspec('[SDX-MDOC-TABLEMARK-02] table errors and original lines survive removal')(
    'Scenario: table errors and original lines survive removal',
    async () => {
      for (const invalid of ['{% page-break /%}', '{% x-a %}', '{% x-a %}\n{% /x-b %}', '{% x-a n= /%}']) {
        await expect(createDocumentFromMarkdoc(insert(6, invalid))).rejects.toThrow();
      }
      await expect(createDocumentFromMarkdoc(insert(6, marker) + '\n\nBad <i>.')).rejects.toThrow(/line 13/u);
    },
  );
});

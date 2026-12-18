import { describe, expect, test } from 'vitest';
import { serializeToPlainText } from './serialize_plaintext.js';
import { node, tableCell, footnote } from '../testing/serializer-fixtures.js';
import type { DocumentViewNode } from './document_view.js';
import { LabelType } from './list_labels.js';

describe('OpenSpec traceability: add-text-export (plain text serializer)', () => {
  test(
    'all inline and semantic tags are stripped',
    async () => {
      const out = serializeToPlainText([
        node({
          tagged_text:
            '<b>Bold</b> <i>it</i> <u>under</u> <a href="https://x.com">link</a> <font color="FF0000">red</font> <highlight>hl</highlight>',
        }),
      ]);
      expect(out.trim()).toBe('Bold it under link red hl');
      expect(out).not.toMatch(/<[^>]+>/);
    },
  );

  test(
    'paragraphs are separated by a blank line',
    async () => {
      const out = serializeToPlainText([node({ tagged_text: 'First.' }), node({ tagged_text: 'Second.' })]);
      expect(out).toBe('First.\n\nSecond.\n');
    },
  );

  test(
    'headings render as plain paragraphs',
    async () => {
      const out = serializeToPlainText([
        node({ tagged_text: 'Section Title', heading: { text: 'Section Title', source: 'word_style', level: 2 } }),
      ]);
      expect(out.trim()).toBe('Section Title');
      expect(out).not.toContain('#');
    },
  );

  test(
    'list items render as simple bullets indented by level',
    async () => {
      const out = serializeToPlainText([
        node({
          tagged_text: 'First item',
          list_metadata: { list_level: 0, label_type: LabelType.NUMBER, is_auto_numbered: true },
        }),
        node({ tagged_text: 'Nested bullet', list_metadata: { list_level: 1 } }),
      ]);
      expect(out).toContain('- First item');
      expect(out).toContain('  - Nested bullet');
      expect(out).not.toContain('1.');
    },
  );

  test(
    'literal list labels are preserved',
    async () => {
      const out = serializeToPlainText([
        node({ tagged_text: 'Definitions.', list_metadata: { list_level: 0, label_string: 'Section 2.1' } }),
      ]);
      expect(out).toContain('- Section 2.1 Definitions.');
    },
  );

  test(
    'a table renders as tab-separated rows',
    async () => {
      const out = serializeToPlainText([
        tableCell(0, 0, 'A'),
        tableCell(0, 1, 'B'),
        tableCell(1, 0, 'C'),
        tableCell(1, 1, 'D'),
      ]);
      expect(out).toContain('A\tB');
      expect(out).toContain('C\tD');
    },
  );

  test(
    'merged cell gaps are filled to keep the column count',
    async () => {
      // A row with cols 0 and 2 populated (col 1 skipped by a horizontal merge).
      const out = serializeToPlainText([
        tableCell(0, 0, 'X', { totalCols: 3 }),
        tableCell(0, 2, 'Z', { totalCols: 3 }),
      ]);
      expect(out).toContain('X\t\tZ');
    },
  );

  test(
    'intra-cell newlines collapse to a space',
    async () => {
      const out = serializeToPlainText([tableCell(0, 0, 'line one\nline two'), tableCell(0, 1, 'B')]);
      expect(out).toContain('line one line two\tB');
    },
  );

  test(
    'empty cells at table boundaries are preserved',
    async () => {
      // A document that *starts* with a row whose first cell is empty, and *ends* with a row
      // whose last cell is empty. The boundary tabs must survive document-level trimming so
      // the column count stays consistent (regression: a whole-string `.trim()` ate them).
      const leading = serializeToPlainText([tableCell(0, 0, ''), tableCell(0, 1, 'Z')]);
      const trailing = serializeToPlainText([tableCell(0, 0, 'X'), tableCell(0, 1, '')]);
      expect(leading).toBe('\tZ\n');
      expect(trailing).toBe('X\t\n');
    },
  );

  test(
    'footnote markers are preserved and definitions appended',
    async () => {
      const out = serializeToPlainText(
        [node({ tagged_text: 'See the note.[^1]' })],
        [footnote(1, 'The footnote body.')],
      );
      expect(out).toContain('See the note.[^1]');
      expect(out).toContain('[^1] The footnote body.');
      // The marker precedes its definition.
      expect(out.indexOf('See the note.[^1]')).toBeLessThan(out.indexOf('[^1] The footnote body.'));
    },
  );
  test('boundary newline trimming stays linear on long newline runs', async () => {
    // CodeQL js/polynomial-redos (alert #40): `/\n+$/` restarts at every newline of a run that
    // does not reach the end. The boundary trim is now a scan. The collapse step before it already
    // capped newline runs at two, so the old code also passed this: it is an output and throughput
    // guard for the whole pipeline, not a reproduction of a reachable slowdown.
    let nodes: DocumentViewNode[] = [];
    let out = '';
    let elapsedMs = 0;
    {
      const blanks = Array.from({ length: 50_000 }, () => node({ tagged_text: '' }));
      nodes = [...blanks, node({ tagged_text: 'First.' }), node({ tagged_text: 'Second.' }), ...blanks];
    }
    {
      const started = performance.now();
      out = serializeToPlainText(nodes);
      elapsedMs = performance.now() - started;
    }
    expect(out).toBe('First.\n\nSecond.\n');
    expect(elapsedMs).toBeLessThan(1000);
  });
});

import { describe, expect, test } from 'vitest';
import { inlineTagsToMarkdown, serializeToMarkdown } from './serialize_markdown.js';
import type { DocumentViewNode, TableContext } from './document_view.js';
import { LabelType } from './list_labels.js';
import type { Footnote } from './footnotes.js';

// ── Minimal DocumentViewNode factory ────────────────────────────────────────
// The serializer only reads `tagged_text`, `heading`, `list_metadata`, and `table_context`;
// the rest are filled with inert defaults so tests stay focused on serialization behavior.
type NodeOverrides = Omit<Partial<DocumentViewNode>, 'list_metadata'> & {
  list_metadata?: Partial<DocumentViewNode['list_metadata']>;
};

let nodeSeq = 0;
function node(overrides: NodeOverrides = {}): DocumentViewNode {
  const { list_metadata: lmOverride, ...rest } = overrides;
  return {
    id: `_bk_${nodeSeq++}`,
    list_label: '',
    header: '',
    style: 'body',
    text: overrides.tagged_text ?? '',
    clean_text: overrides.tagged_text ?? '',
    tagged_text: overrides.tagged_text ?? '',
    list_metadata: {
      list_level: -1,
      label_type: null,
      label_string: '',
      header_text: null,
      header_style: null,
      header_formatting: null,
      is_auto_numbered: false,
      ...(lmOverride ?? {}),
    },
    style_fingerprint: {
      list_level: -1,
      left_indent_pt: 0,
      first_line_indent_pt: 0,
      style_name: '',
      alignment: 'LEFT',
    },
    paragraph_style_id: null,
    paragraph_style_name: '',
    paragraph_alignment: 'LEFT',
    paragraph_indents_pt: { left: 0, first_line: 0 },
    numbering: { num_id: null, ilvl: null, is_auto_numbered: false },
    header_formatting: null,
    body_run_formatting: null,
    ...rest,
  };
}

function tableCell(
  rowIndex: number,
  colIndex: number,
  text: string,
  opts: { isHeader?: boolean; totalCols?: number; tableId?: string } = {},
): DocumentViewNode {
  const tc: TableContext = {
    table_id: opts.tableId ?? '_tbl_0',
    table_index: 0,
    row_index: rowIndex,
    col_index: colIndex,
    col_header: '',
    total_rows: 0,
    total_cols: opts.totalCols ?? 2,
    is_header_row: opts.isHeader ?? false,
    para_in_cell: 0,
    cell_para_count: 1,
  };
  return node({ tagged_text: text, table_context: tc });
}

function footnote(displayNumber: number, text: string): Footnote {
  return {
    id: displayNumber,
    displayNumber,
    text,
    anchoredParagraphId: null,
    refParagraphIds: [],
    referencePoints: [],
    paragraphs: [{ text, tagged_text: text, style: 'FootnoteText' }],
  };
}

describe('OpenSpec traceability: add-markdown-export (Markdown serializer)', () => {
  test(
    'word-style headings become ATX headings',
    async () => {
      const md = serializeToMarkdown([
        node({ tagged_text: 'Section Title', heading: { text: 'Section Title', source: 'word_style', level: 2 } }),
      ]);
      expect(md).toContain('## Section Title');
    },
  );

  test(
    'heuristic headings remain paragraphs',
    async () => {
      const md = serializeToMarkdown([
        node({
          tagged_text: '<b>Indemnification.</b> The Company shall indemnify.',
          heading: { text: 'Indemnification', source: 'run_in_header', level: null },
        }),
      ]);
      expect(md).not.toMatch(/^#/m);
      expect(md).toContain('**Indemnification.**');
    },
  );

  test(
    'inline bold italic and link tags map to Markdown',
    async () => {
      const out = inlineTagsToMarkdown('<b>Bold</b> and <i>it</i> and <a href="https://x.com">link</a>');
      expect(out).toBe('**Bold** and *it* and [link](https://x.com)');
      // Run-split phrases must not produce stray `******`: adjacent close→open emphasis
      // toggles are coalesced back into a single span.
      const split = inlineTagsToMarkdown('<b><i>2 years</i></b><b><i> total</i></b>');
      expect(split).toBe('***2 years total***');
      expect(split).not.toContain('******');
      // A run-split where the second run re-opens emphasis in the *opposite* order
      // (`<i><b>` vs `<b><i>`) leaves no adjacent same-kind toggle to cancel pairwise; the
      // state-machine reconciliation must still collapse it rather than emit `******`.
      const reordered = inlineTagsToMarkdown('<b><i>A</i></b><i><b>B</b></i>');
      expect(reordered).toBe('***AB***');
      expect(reordered).not.toContain('******');
    },
  );

  test(
    'underline passes through as raw HTML and font and highlight tags are stripped',
    async () => {
      const out = inlineTagsToMarkdown('<u>under</u> <font color="FF0000">red</font> <highlight>hl</highlight>');
      expect(out).toBe('<u>under</u> red hl');
    },
  );

  test(
    'nested ordered and bullet lists are indented by level',
    async () => {
      const md = serializeToMarkdown([
        node({
          tagged_text: 'First item',
          list_metadata: { list_level: 0, label_type: LabelType.NUMBER, label_string: '1.', is_auto_numbered: true },
        }),
        node({
          tagged_text: 'Nested bullet',
          list_metadata: { list_level: 1 },
        }),
      ]);
      expect(md).toContain('1. First item');
      expect(md).toContain('  - Nested bullet');
    },
  );

  test(
    'legal list labels are preserved',
    async () => {
      const md = serializeToMarkdown([
        node({
          tagged_text: 'The parties agree as follows.',
          list_metadata: { list_level: 0, label_type: LabelType.SECTION, label_string: 'Section 2.1' },
        }),
      ]);
      expect(md).toContain('Section 2.1 The parties agree as follows.');
      expect(md).not.toContain('1. The parties agree');
    },
  );

  test(
    'a table renders as a GFM table',
    async () => {
      const md = serializeToMarkdown([
        tableCell(0, 0, 'Name', { isHeader: true }),
        tableCell(0, 1, 'Age', { isHeader: true }),
        tableCell(1, 0, 'Alice'),
        tableCell(1, 1, '30'),
      ]);
      expect(md).toContain('| Name | Age |');
      expect(md).toContain('| --- | --- |');
      expect(md).toContain('| Alice | 30 |');
      // A line break inside a cell must not split the GFM row.
      const withBreak = serializeToMarkdown([
        tableCell(0, 0, 'H', { isHeader: true, totalCols: 1 }),
        tableCell(1, 0, 'Line1\nLine2', { totalCols: 1 }),
      ]);
      expect(withBreak).toContain('| Line1<br>Line2 |');
      expect(withBreak).not.toContain('Line1\nLine2');
    },
  );

  test(
    'merged cell gaps are filled to preserve the grid',
    async () => {
      // Row 1 skips col_index 1 (a horizontally merged cell), leaving a grid gap.
      const md = serializeToMarkdown([
        tableCell(0, 0, 'A', { isHeader: true, totalCols: 3 }),
        tableCell(0, 1, 'B', { isHeader: true, totalCols: 3 }),
        tableCell(0, 2, 'C', { isHeader: true, totalCols: 3 }),
        tableCell(1, 0, 'X', { totalCols: 3 }),
        tableCell(1, 2, 'Z', { totalCols: 3 }),
      ]);
      expect(md).toContain('| X |  | Z |');
    },
  );

  test(
    'footnote definitions are appended',
    async () => {
      const md = serializeToMarkdown(
        [node({ tagged_text: 'A clause with a note[^1] here.' })],
        [footnote(1, 'The footnote body.')],
      );
      expect(md).toContain('A clause with a note[^1] here.');
      expect(md).toContain('[^1]: The footnote body.');
    },
  );

  test(
    'footnote markers are preserved when escaping text',
    async () => {
      const out = inlineTagsToMarkdown('a*b[^2] tail');
      expect(out).toContain('[^2]');
      expect(out).toContain('a\\*b');
    },
  );

  test(
    'Markdown-significant characters in text are escaped',
    async () => {
      const inline = inlineTagsToMarkdown('use *stars* and _under_');
      const leading = serializeToMarkdown([node({ tagged_text: '# not a heading' })]);
      expect(inline).toBe('use \\*stars\\* and \\_under\\_');
      expect(leading).toContain('\\# not a heading');
    },
  );
});

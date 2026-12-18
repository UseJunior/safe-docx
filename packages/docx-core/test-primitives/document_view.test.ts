import { describe, expect, test } from 'vitest';
import { renderToon, type DocumentViewNode } from '../src/primitives/document_view.js';


function makeNode(overrides: Partial<DocumentViewNode>): DocumentViewNode {
  return {
    id: '_bk_000000000001',
    list_label: '',
    header: '',
    style: 'body',
    text: '',
    clean_text: '',
    tagged_text: '',
    list_metadata: {
      list_level: -1,
      label_type: null,
      label_string: '',
      header_text: null,
      header_style: null,
      header_formatting: null,
      is_auto_numbered: false,
    },
    style_fingerprint: {
      list_level: -1,
      left_indent_pt: 0,
      first_line_indent_pt: 0,
      style_name: 'Body Text',
      alignment: 'LEFT',
    },
    paragraph_style_id: null,
    paragraph_style_name: 'Body Text',
    paragraph_alignment: 'LEFT',
    paragraph_indents_pt: { left: 0, first_line: 0 },
    numbering: { num_id: null, ilvl: null, is_auto_numbered: false },
    header_formatting: null,
    body_run_formatting: null,
    ...overrides,
  };
}

describe('document_view renderToon', () => {
  test('strips header prefix punctuation from tagged text when header column is present', async () => {
    let nodes: DocumentViewNode[];
    let toon: string;

    nodes = [
      makeNode({
        id: '_bk_000000000111',
        header: 'Definitions',
        tagged_text: 'Definitions: the following terms apply.',
      }),
      makeNode({
        id: '_bk_000000000112',
        header: 'Scope',
        tagged_text: 'Scope. applies to all sections',
      }),
    ];

    toon = renderToon(nodes!);

    expect(toon).toContain('_bk_000000000111 |  | Definitions | body | the following terms apply.');
    expect(toon).toContain('_bk_000000000112 |  | Scope | body | applies to all sections');
  });

  test('promotes header to text when stripping leaves an empty body', async () => {
    let nodes: DocumentViewNode[];
    let toon: string;

    nodes = [
      makeNode({
        id: '_bk_000000000113',
        header: 'Title',
        tagged_text: 'Title',
      }),
    ];

    toon = renderToon(nodes!);

    expect(toon).toContain('_bk_000000000113 |  |  | body | Title');
  });

  test('preserves tagged text when no header is present', async () => {
    let nodes: DocumentViewNode[];
    let toon: string;

    nodes = [
      makeNode({
        id: '_bk_000000000114',
        header: '',
        tagged_text: 'plain body paragraph',
      }),
    ];

    toon = renderToon(nodes!);

    expect(toon).toContain('_bk_000000000114 |  |  | body | plain body paragraph');
  });

  test('emits comment and reply lines after the paragraph row', async () => {
    let toon: string;


    toon = renderToon([
      makeNode({
        id: '_bk_000000000115',
        tagged_text: 'commented paragraph',
        comments: [{
          id: 12,
          author: 'Alice',
          date: '2026-04-30',
          initials: 'AL',
          text: 'Root note',
          replies: [{
            id: 13,
            author: 'Bob',
            date: '2026-05-01',
            initials: 'BO',
            text: 'Reply note',
            replies: [],
          }],
        }],
      }),
    ]);

    {
      const lines = toon.split('\n');
      expect(lines).toContain('_bk_000000000115 |  |  | body | commented paragraph');
      expect(lines).toContain('#COMMENT _bk_000000000115 c12 Alice 2026-04-30 | Root note');
      expect(lines).toContain('#REPLY c13 -> c12 Bob 2026-05-01 | Reply note');
    }
  });

  test('escapes literal pipes in rendered comment fields', async () => {
    let toon: string;


    toon = renderToon([
      makeNode({
        id: '_bk_000000000116',
        tagged_text: 'pipe paragraph',
        comments: [{
          id: 21,
          author: 'A|B',
          date: null,
          initials: 'AB',
          text: 'Clause | note',
          replies: [],
        }],
      }),
    ]);

    expect(toon).toContain('#COMMENT _bk_000000000116 c21 A\\|B - | Clause \\| note');
  });
});

import { describe, expect, test } from 'vitest';
import { resolveLocator, type Locator } from '../src/primitives/locator.js';
import { buildCleanToRawOffsetMap, cleanToRawOffset, type DocumentViewNode } from '../src/primitives/document_view.js';
import { computeContentFingerprint } from '../src/primitives/content_fingerprint.js';

let bkCounter = 0;
function makeNode(overrides: Partial<DocumentViewNode> & { clean_text: string }): DocumentViewNode {
  bkCounter += 1;
  const id = overrides.id ?? `_bk_${String(bkCounter).padStart(12, '0')}`;
  const clean = overrides.clean_text;
  return {
    id,
    list_label: '',
    header: '',
    style: 'body',
    text: clean,
    clean_text: clean,
    raw_text: clean,
    tagged_text: clean,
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

function headingNode(text: string, level: number | null, overrides: Partial<DocumentViewNode> = {}): DocumentViewNode {
  return makeNode({
    clean_text: text,
    heading: { text, source: 'word_style', level },
    ...overrides,
  });
}

describe('resolveLocator — primary resolution', () => {
  test(
    'Scenario: primary resolves exactly one span',
    async () => {
      let view: DocumentViewNode[] = [];
      let result: ReturnType<typeof resolveLocator>;
      view = [makeNode({ clean_text: 'The company [Insert Company Name] agrees.' })];
      result = resolveLocator(view, { primary: { kind: 'regex', pattern: '\\[Insert Company Name\\]' } });
      expect(result.unresolved).toBe(false);
      expect(result.match).toEqual({ nodeId: view[0]!.id, start: 12, end: 33 });
    },
  );

  test(
    'Scenario: zero matches is unresolved',
    async () => {
      let view: DocumentViewNode[] = [];
      let result: ReturnType<typeof resolveLocator>;
      view = [makeNode({ clean_text: 'Nothing here.' })];
      result = resolveLocator(view, { primary: { kind: 'regex', pattern: '\\[Insert Company Name\\]' } });
      expect(result.unresolved).toBe(true);
      expect(result.match).toBeNull();
    },
  );

  test(
    'Scenario: multiple matches is unresolved, never a guess',
    async () => {
      let view: DocumentViewNode[] = [];
      let result: ReturnType<typeof resolveLocator>;
      view = [makeNode({ clean_text: 'X [Y] and again [Y].' })];
      result = resolveLocator(view, { primary: { kind: 'regex', pattern: '\\[Y\\]' } });
      expect(result.unresolved).toBe(true);
      expect(result.match).toBeNull();
    },
  );

  test(
    'Scenario: resolution is reproducible',
    async () => {
      let view: DocumentViewNode[] = [];
      view = [makeNode({ clean_text: 'a [Z] b' })];
      {
        const loc: Locator = { primary: { kind: 'regex', pattern: '\\[Z\\]' } };
        expect(resolveLocator(view, loc)).toEqual(resolveLocator(view, loc));
      }
      void when;
    },
  );
});

describe('resolveLocator — scope narrowing', () => {
  test(
    'Scenario: section narrows to its region',
    async () => {
      let view: DocumentViewNode[] = [];
      let result: ReturnType<typeof resolveLocator>;
      view = [
        headingNode('Section A', 1),
        makeNode({ clean_text: 'value [B] here' }),
        headingNode('Section B', 1),
        makeNode({ clean_text: 'value [B] here' }),
      ];
      result = resolveLocator(view, {
        scope: [{ kind: 'section', headingText: 'Section B' }],
        primary: { kind: 'regex', pattern: '\\[B\\]' },
      });
      expect(result.unresolved).toBe(false);
      expect(result.match?.nodeId).toBe(view[3]!.id);
    },
  );

  test(
    'Scenario: repeated heading is unresolved',
    async () => {
      let view: DocumentViewNode[] = [];
      let result: ReturnType<typeof resolveLocator>;
      view = [headingNode('Dup', 1), makeNode({ clean_text: '[B]' }), headingNode('Dup', 1)];
      result = resolveLocator(view, {
        scope: [{ kind: 'section', headingText: 'Dup' }],
        primary: { kind: 'regex', pattern: '\\[B\\]' },
      });
      expect(result.unresolved).toBe(true);
    },
  );
});

describe('resolveLocator — step kinds', () => {
  test(
    'Scenario: section is scope-only',
    async () => {
      {
        const bad = { primary: { kind: 'section', headingText: 'X' } } as unknown as Locator;
        expect(() => resolveLocator([makeNode({ clean_text: 'x' })], bad)).toThrow(/primary/i);
      }
      void when;
    },
  );

  test(
    'Scenario: zero-length regex is unresolved',
    async () => {
      let view: DocumentViewNode[] = [];
      let result: ReturnType<typeof resolveLocator>;
      view = [makeNode({ clean_text: 'abc' })];
      result = resolveLocator(view, { primary: { kind: 'regex', pattern: 'x?' } });
      expect(result.unresolved).toBe(true);
      expect(result.match).toBeNull();
    },
  );

  test(
    'Scenario: contextual requires context before target',
    async () => {
      let view: DocumentViewNode[] = [];
      let result: ReturnType<typeof resolveLocator>;
      view = [
        makeNode({ clean_text: 'Recitals follow below.' }),
        makeNode({ clean_text: 'by and among NewCo, Inc., a Delaware corporation and the Investors' }),
      ];
      result = resolveLocator(view, {
        primary: {
          kind: 'contextual',
          contextPattern: 'by and among',
          targetPattern: '[A-Z][\\w, .]+, a Delaware corporation',
        },
      });
      {
        expect(result.unresolved).toBe(false);
        expect(result.match?.nodeId).toBe(view[1]!.id);
        const node = view[1]!;
        const raw = node.raw_text!;
        expect(raw.slice(result.match!.start, result.match!.end)).toBe('NewCo, Inc., a Delaware corporation');
      }
    },
  );

  test(
    'Scenario: fingerprint selects a whole node',
    async () => {
      let view: DocumentViewNode[] = [];
      let result: ReturnType<typeof resolveLocator>;
      const target = 'The exact preamble sentence.';
      view = [makeNode({ clean_text: 'other' }), makeNode({ clean_text: target })];
      result = resolveLocator(view, {
        primary: { kind: 'fingerprint', contentFingerprint: computeContentFingerprint(target) },
      });
      expect(result.unresolved).toBe(false);
      expect(result.match).toEqual({ nodeId: view[1]!.id, start: 0, end: target.length });
    },
  );
});

describe('resolveLocator — assertions', () => {
  test(
    'Scenario: span assertion must equal primary span',
    async () => {
      let view: DocumentViewNode[] = [];
      let result: ReturnType<typeof resolveLocator>;
      view = [makeNode({ clean_text: 'a [Q] b [R] c' })];
      result = resolveLocator(view, {
        primary: { kind: 'regex', pattern: '\\[Q\\]' },
        assertions: [{ kind: 'regex', pattern: '\\[R\\]' }],
      });
      expect(result.assertionResults[0]!.ok).toBe(false);
    },
  );

  test(
    'Scenario: fingerprint assertion matches node identity only',
    async () => {
      let view: DocumentViewNode[] = [];
      let result: ReturnType<typeof resolveLocator>;
      const target = 'a [Q] b';
      view = [makeNode({ clean_text: target })];
      result = resolveLocator(view, {
        primary: { kind: 'regex', pattern: '\\[Q\\]' },
        assertions: [{ kind: 'fingerprint', contentFingerprint: computeContentFingerprint(target) }],
      });
      expect(result.assertionResults[0]!).toMatchObject({ ok: true, kind: 'fingerprint' });
    },
  );

  test(
    'Scenario: failed assertion does not change the match',
    async () => {
      let view: DocumentViewNode[] = [];
      let result: ReturnType<typeof resolveLocator>;
      view = [makeNode({ clean_text: 'a [Q] b [R] c' })];
      result = resolveLocator(view, {
        primary: { kind: 'regex', pattern: '\\[Q\\]' },
        assertions: [{ kind: 'regex', pattern: '\\[R\\]' }],
      });
      expect(result.match).toEqual({ nodeId: view[0]!.id, start: 2, end: 5 });
      expect(result.assertionResults[0]!.ok).toBe(false);
    },
  );
});

describe('clean_text → raw offset map', () => {
  test(
    'Scenario: leading trim is mapped',
    async () => {
      {
        const node = makeNode({ clean_text: '[X] rest', raw_text: '   [X] rest' });
        const map = buildCleanToRawOffsetMap(node);
        expect(map[0]).toBe(3);
        expect(cleanToRawOffset(node, 3)).toBe(6);
      }
    },
  );

  test(
    'Scenario: stripped list label is mapped',
    async () => {
      {
        const node = makeNode({ clean_text: 'Body text', raw_text: '1. Body text' });
        expect(buildCleanToRawOffsetMap(node)[0]).toBe(3);
      }
    },
  );

  test(
    'Scenario: identity when clean equals raw',
    async () => {
      {
        const node = makeNode({ clean_text: 'hello', raw_text: 'hello' });
        expect(buildCleanToRawOffsetMap(node)).toEqual([0, 1, 2, 3, 4, 5]);
      }
    },
  );

  // Bonus coverage beyond the spec scenarios: interior CR/LF and the
  // identity fallback when raw_text is absent.
  test('interior CR/LF offsets shift; missing raw_text falls back to identity', async () => {
    {
      const crlf = makeNode({ clean_text: 'Foo[X] bar', raw_text: 'Foo\n[X] bar' });
      const map = buildCleanToRawOffsetMap(crlf);
      expect(map[3]).toBe(4);
      expect(map[6]).toBe(7);

      const noRaw = makeNode({ clean_text: 'abcd' });
      delete (noRaw as { raw_text?: string }).raw_text;
      expect(buildCleanToRawOffsetMap(noRaw)).toEqual([0, 1, 2, 3, 4]);
    }
  });
});

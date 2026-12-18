import { describe, expect, test } from 'vitest';
import {
  findReferencesInOrder,
  isReservedId,
  FootnoteNumberingTracker,
  findFootnoteById,
  findEndnoteById,
  extractNoteText,
} from './footnotes.js';
import { RESERVED_FOOTNOTE_IDS } from './core-types.js';
import { el } from './testing/dom-test-helpers.js';
import { assertDefined } from './testing/test-utils.js';


// Helper to create a document tree with footnote references
function createDocumentWithFootnotes(footnotesIds: string[]): Element {
  return el(
    'w:body',
    {},
    footnotesIds.map((id) =>
      el('w:p', {}, [
        el('w:r', {}, [el('w:footnoteReference', { 'w:id': id })]),
      ])
    )
  );
}

describe('isReservedId', () => {
  test('returns true for separator ID', async () => {
    expect(isReservedId(RESERVED_FOOTNOTE_IDS.SEPARATOR)).toBe(true);
    expect(isReservedId('0')).toBe(true);
  });

  test('returns true for continuation separator ID', async () => {
    expect(isReservedId(RESERVED_FOOTNOTE_IDS.CONTINUATION_SEPARATOR)).toBe(true);
    expect(isReservedId('1')).toBe(true);
  });

  test('returns false for regular IDs', async () => {
    expect(isReservedId('2')).toBe(false);
    expect(isReservedId('42')).toBe(false);
    expect(isReservedId('100')).toBe(false);
  });
});

describe('findReferencesInOrder', () => {
  test('finds footnote references in document order', async () => {
    let document: Element;
    let refs: Element[];

    document = createDocumentWithFootnotes(['5', '3', '8']);

    refs = findReferencesInOrder(document, 'w:footnoteReference');

    {
      expect(refs).toHaveLength(3);
      const ref0 = refs[0];
      const ref1 = refs[1];
      const ref2 = refs[2];
      assertDefined(ref0, 'refs[0]');
      assertDefined(ref1, 'refs[1]');
      assertDefined(ref2, 'refs[2]');
      expect(ref0.getAttribute('w:id')).toBe('5');
      expect(ref1.getAttribute('w:id')).toBe('3');
      expect(ref2.getAttribute('w:id')).toBe('8');
    }
  });

  test('finds endnote references', async () => {
    let document: Element;
    let refs: Element[];

    document = el('w:body', {}, [
      el('w:p', {}, [
        el('w:r', {}, [el('w:endnoteReference', { 'w:id': '2' })]),
      ]),
    ]);

    refs = findReferencesInOrder(document, 'w:endnoteReference');

    {
      expect(refs).toHaveLength(1);
      const endRef0 = refs[0];
      assertDefined(endRef0, 'refs[0]');
      expect(endRef0.getAttribute('w:id')).toBe('2');
    }
  });

  test('returns empty array when no references', async () => {
    let document: Element;
    let refs: Element[];

    document = el('w:body');

    refs = findReferencesInOrder(document, 'w:footnoteReference');

    expect(refs).toHaveLength(0);
  });
});

describe('FootnoteNumberingTracker', () => {
  describe('basic numbering', () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.11.14
    test(
      'assigns sequential display numbers', async () => {
      let document: Element;
      let tracker: FootnoteNumberingTracker;

      document = createDocumentWithFootnotes(['5', '3', '8']);

      tracker = new FootnoteNumberingTracker(document);

      expect(tracker.getFootnoteDisplayNumber('5')).toBe(1);
      expect(tracker.getFootnoteDisplayNumber('3')).toBe(2);
      expect(tracker.getFootnoteDisplayNumber('8')).toBe(3);
      },
    );

    test('returns undefined for unknown ID', async () => {
      let tracker: FootnoteNumberingTracker;

      {
        const document = createDocumentWithFootnotes(['5']);
        tracker = new FootnoteNumberingTracker(document);
      }


      expect(tracker.getFootnoteDisplayNumber('999')).toBeUndefined();
    });

    test('skips reserved IDs', async () => {
      let tracker: FootnoteNumberingTracker;

      {
        const document = createDocumentWithFootnotes(['0', '1', '2', '3']);
        tracker = new FootnoteNumberingTracker(document);
      }


      expect(tracker.getFootnoteDisplayNumber('0')).toBeUndefined();
      expect(tracker.getFootnoteDisplayNumber('1')).toBeUndefined();
      expect(tracker.getFootnoteDisplayNumber('2')).toBe(1);
      expect(tracker.getFootnoteDisplayNumber('3')).toBe(2);
    });

    test('handles 91 footnotes correctly', async () => {
      let tracker: FootnoteNumberingTracker;

      {
        // Create IDs 2-92 (91 footnotes, skipping reserved 0 and 1)
        const ids = Array.from({ length: 91 }, (_, i) => (i + 2).toString());
        const document = createDocumentWithFootnotes(ids);
        tracker = new FootnoteNumberingTracker(document);
      }


      expect(tracker.getFootnoteDisplayNumber('2')).toBe(1);
      // Last footnote (ID 92) should display as 91
      expect(tracker.getFootnoteDisplayNumber('92')).toBe(91);
      // Total count
      expect(tracker.getFootnoteCount()).toBe(91);
    });
  });

  describe('duplicate references', () => {
    test('handles duplicate references (same footnote referenced twice)', async () => {
      let tracker: FootnoteNumberingTracker;

      {
        const document = createDocumentWithFootnotes(['5', '3', '5', '8']);
        tracker = new FootnoteNumberingTracker(document);
      }


      expect(tracker.getFootnoteDisplayNumber('5')).toBe(1);
      expect(tracker.getFootnoteDisplayNumber('3')).toBe(2);
      expect(tracker.getFootnoteDisplayNumber('8')).toBe(3);

      // Count should not include duplicates
      expect(tracker.getFootnoteCount()).toBe(3);
    });
  });

  describe('custom marks', () => {
    test('tracks footnotes with customMarkFollows', async () => {
      let tracker: FootnoteNumberingTracker;

      {
        const document = el('w:body', {}, [
          el('w:p', {}, [
            el('w:r', {}, [
              el('w:footnoteReference', {
                'w:id': '2',
                'w:customMarkFollows': '1',
              }),
            ]),
          ]),
          el('w:p', {}, [
            el('w:r', {}, [el('w:footnoteReference', { 'w:id': '3' })]),
          ]),
        ]);
        tracker = new FootnoteNumberingTracker(document);
      }


      expect(tracker.getFootnoteDisplayNumber('2')).toBeUndefined();
      expect(tracker.hasFootnoteCustomMark('2')).toBe(true);

      // ID 3 gets display number 1
      expect(tracker.getFootnoteDisplayNumber('3')).toBe(1);
      expect(tracker.hasFootnoteCustomMark('3')).toBe(false);
    });
  });

  describe('endnotes', () => {
    test('tracks endnotes separately from footnotes', async () => {
      let tracker: FootnoteNumberingTracker;

      {
        const document = el('w:body', {}, [
          el('w:p', {}, [
            el('w:r', {}, [
              el('w:footnoteReference', { 'w:id': '2' }),
              el('w:endnoteReference', { 'w:id': '2' }),
            ]),
          ]),
        ]);
        tracker = new FootnoteNumberingTracker(document);
      }


      expect(tracker.getFootnoteDisplayNumber('2')).toBe(1);
      expect(tracker.getEndnoteDisplayNumber('2')).toBe(1);
      expect(tracker.getFootnoteCount()).toBe(1);
      expect(tracker.getEndnoteCount()).toBe(1);
    });
  });

  describe('getDisplayNumber (combined)', () => {
    test('checks both footnotes and endnotes', async () => {
      let tracker: FootnoteNumberingTracker;

      {
        const document = el('w:body', {}, [
          el('w:p', {}, [
            el('w:r', {}, [
              el('w:footnoteReference', { 'w:id': '5' }),
              el('w:endnoteReference', { 'w:id': '10' }),
            ]),
          ]),
        ]);
        tracker = new FootnoteNumberingTracker(document);
      }


      expect(tracker.getDisplayNumber('5')).toBe(1);
      expect(tracker.getDisplayNumber('10')).toBe(1);
      expect(tracker.getDisplayNumber('999')).toBeUndefined();
    });
  });

  describe('getFootnoteReferences', () => {
    test('returns all footnote references', async () => {
      let tracker: FootnoteNumberingTracker;
      let refs: ReturnType<FootnoteNumberingTracker['getFootnoteReferences']>;

      {
        const document = createDocumentWithFootnotes(['5', '3']);
        tracker = new FootnoteNumberingTracker(document);
      }

      refs = tracker.getFootnoteReferences();

      {
        expect(refs).toHaveLength(2);
        const fnRef0 = refs[0];
        const fnRef1 = refs[1];
        assertDefined(fnRef0, 'refs[0]');
        assertDefined(fnRef1, 'refs[1]');
        expect(fnRef0.xmlId).toBe('5');
        expect(fnRef0.displayNumber).toBe(1);
        expect(fnRef1.xmlId).toBe('3');
        expect(fnRef1.displayNumber).toBe(2);
      }
    });
  });
});

describe('findFootnoteById', () => {
  test('finds footnote by ID', async () => {
    let footnotes: Element;
    let found: Element | undefined;

    footnotes = el('w:footnotes', {}, [
      el('w:footnote', { 'w:id': '0' }),
      el('w:footnote', { 'w:id': '1' }),
      el('w:footnote', { 'w:id': '2' }, [
        el('w:p', {}, [
          el('w:r', {}, [el('w:t', {}, undefined, 'Test')]),
        ]),
      ]),
    ]);

    found = findFootnoteById(footnotes, '2');

    expect(found).toBeDefined();
    expect(found!.getAttribute('w:id')).toBe('2');
  });

  test('returns undefined for unknown ID', async () => {
    let footnotes: Element;

    footnotes = el('w:footnotes', {}, [el('w:footnote', { 'w:id': '2' })]);


    expect(findFootnoteById(footnotes, '999')).toBeUndefined();
  });

  test('returns undefined for wrong root element', async () => {
    let wrong: Element;

    wrong = el('w:document');


    expect(findFootnoteById(wrong, '2')).toBeUndefined();
  });
});

describe('findEndnoteById', () => {
  test('finds endnote by ID', async () => {
    let endnotes: Element;
    let found: Element | undefined;

    endnotes = el('w:endnotes', {}, [
      el('w:endnote', { 'w:id': '0' }),
      el('w:endnote', { 'w:id': '2' }),
    ]);

    found = findEndnoteById(endnotes, '2');

    expect(found).toBeDefined();
    expect(found!.getAttribute('w:id')).toBe('2');
  });

  test('returns undefined for wrong root element', async () => {
    let wrong: Element;

    wrong = el('w:footnotes');


    expect(findEndnoteById(wrong, '2')).toBeUndefined();
  });
});

describe('extractNoteText', () => {
  test('extracts text from footnote', async () => {
    let footnote: Element;

    footnote = el('w:footnote', { 'w:id': '2' }, [
      el('w:p', {}, [
        el('w:r', {}, [el('w:t', {}, undefined, 'This is ')]),
        el('w:r', {}, [el('w:t', {}, undefined, 'footnote text.')]),
      ]),
    ]);


    expect(extractNoteText(footnote)).toBe('This is footnote text.');
  });

  test('handles empty footnote', async () => {
    let footnote: Element;

    footnote = el('w:footnote', { 'w:id': '2' });


    expect(extractNoteText(footnote)).toBe('');
  });

  test('handles multiple paragraphs', async () => {
    let footnote: Element;

    footnote = el('w:footnote', { 'w:id': '2' }, [
      el('w:p', {}, [el('w:r', {}, [el('w:t', {}, undefined, 'Para 1.')])]),
      el('w:p', {}, [el('w:r', {}, [el('w:t', {}, undefined, 'Para 2.')])]),
    ]);


    expect(extractNoteText(footnote)).toBe('Para 1.Para 2.');
  });
});

import { describe, expect, test } from 'vitest';
import {
  CorrelationStatus,
  WmlElement,
  OpcPart,
  DEFAULT_MOVE_DETECTION_SETTINGS,
  DEFAULT_FORMAT_DETECTION_SETTINGS,
  DEFAULT_COMPARER_SETTINGS,
  RUN_PROPERTY_FRIENDLY_NAMES,
  RESERVED_FOOTNOTE_IDS,
  WmlComparerRevisionType,
} from './core-types.js';
import { assertDefined } from './testing/test-utils.js';
import { el } from './testing/dom-test-helpers.js';
import { childElements } from './primitives/index.js';


describe('CorrelationStatus', () => {
  test('has all expected values', async () => {
    expect(CorrelationStatus.Unknown).toBe('Unknown');
    expect(CorrelationStatus.Equal).toBe('Equal');
    expect(CorrelationStatus.Deleted).toBe('Deleted');
    expect(CorrelationStatus.Inserted).toBe('Inserted');
    expect(CorrelationStatus.MovedSource).toBe('MovedSource');
    expect(CorrelationStatus.MovedDestination).toBe('MovedDestination');
    expect(CorrelationStatus.FormatChanged).toBe('FormatChanged');
  });

  test('can be used as object keys', async () => {
    let counts: Record<CorrelationStatus, number>;

    counts = {
      [CorrelationStatus.Unknown]: 0,
      [CorrelationStatus.Equal]: 10,
      [CorrelationStatus.Deleted]: 5,
      [CorrelationStatus.Inserted]: 3,
      [CorrelationStatus.MovedSource]: 1,
      [CorrelationStatus.MovedDestination]: 1,
      [CorrelationStatus.FormatChanged]: 2,
    };


    expect(counts[CorrelationStatus.Equal]).toBe(10);
  });
});

describe('WmlElement', () => {
  test('can represent a text element', async () => {
    let element: WmlElement;

    element = el('w:t', {}, undefined, 'Hello World');


    expect(element.tagName).toBe('w:t');
    expect(element.textContent).toBe('Hello World');
  });

  test('can represent an element with attributes', async () => {
    let element: WmlElement;

    element = el('w:ins', {
      'w:id': '1',
      'w:author': 'John Doe',
      'w:date': '2025-01-15T10:00:00Z',
    });


    expect(element.getAttribute('w:id')).toBe('1');
    expect(element.getAttribute('w:author')).toBe('John Doe');
  });

  test('can represent nested elements', async () => {
    let paragraph: WmlElement;

    {
      const textEl = el('w:t', {}, undefined, 'Hello');
      const run = el('w:r', {}, [textEl]);
      paragraph = el('w:p', {}, [run]);
    }


    {
      expect(childElements(paragraph)).toHaveLength(1);
      const firstChild = childElements(paragraph)[0];
      assertDefined(firstChild, 'paragraph child[0]');
      expect(firstChild.tagName).toBe('w:r');
      const runChild = childElements(firstChild)[0];
      assertDefined(runChild, 'run child[0]');
      expect(runChild.textContent).toBe('Hello');
    }
  });

  test('can have parent reference', async () => {
    let child: WmlElement;
    let parent: WmlElement;

    child = el('w:t', {}, undefined, 'Test');
    parent = el('w:r', {}, [child]);


    expect(child.parentNode).toBe(parent);
  });
});

describe('OpcPart', () => {
  test('represents a document.xml part', async () => {
    let part: OpcPart;

    part = {
      uri: 'word/document.xml',
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
    };


    expect(part.uri).toBe('word/document.xml');
    expect(part.contentType).toContain('wordprocessingml');
  });
});

describe('Default Settings', () => {
  describe('DEFAULT_MOVE_DETECTION_SETTINGS', () => {
    test('has expected default values', async () => {
      expect(DEFAULT_MOVE_DETECTION_SETTINGS.detectMoves).toBe(true);
      expect(DEFAULT_MOVE_DETECTION_SETTINGS.moveSimilarityThreshold).toBe(0.8);
      expect(DEFAULT_MOVE_DETECTION_SETTINGS.moveMinimumWordCount).toBe(5);
      expect(DEFAULT_MOVE_DETECTION_SETTINGS.caseInsensitiveMove).toBe(true);
    });
  });

  describe('DEFAULT_FORMAT_DETECTION_SETTINGS', () => {
    test('has expected default values', async () => {
      expect(DEFAULT_FORMAT_DETECTION_SETTINGS.detectFormatChanges).toBe(true);
    });
  });

  describe('DEFAULT_COMPARER_SETTINGS', () => {
    test('includes move and format detection settings', async () => {
      expect(DEFAULT_COMPARER_SETTINGS.detectMoves).toBe(true);
      expect(DEFAULT_COMPARER_SETTINGS.detectFormatChanges).toBe(true);
    });

    test('has author and dateTime', async () => {
      expect(DEFAULT_COMPARER_SETTINGS.author).toBe('Comparison');
      expect(DEFAULT_COMPARER_SETTINGS.dateTime).toBeInstanceOf(Date);
    });
  });
});

describe('RUN_PROPERTY_FRIENDLY_NAMES', () => {
  test('maps common properties to friendly names', async () => {
    expect(RUN_PROPERTY_FRIENDLY_NAMES['w:b']).toBe('bold');
    expect(RUN_PROPERTY_FRIENDLY_NAMES['w:i']).toBe('italic');
    expect(RUN_PROPERTY_FRIENDLY_NAMES['w:u']).toBe('underline');
    expect(RUN_PROPERTY_FRIENDLY_NAMES['w:sz']).toBe('fontSize');
    expect(RUN_PROPERTY_FRIENDLY_NAMES['w:color']).toBe('color');
  });

  test('has all expected mappings', async () => {
    {
      const expectedMappings = [
        'w:b', 'w:i', 'w:u', 'w:strike', 'w:sz', 'w:rFonts', 'w:color', 'w:highlight',
      ];

      for (const tag of expectedMappings) {
        expect(RUN_PROPERTY_FRIENDLY_NAMES[tag]).toBeDefined();
      }
    }
  });
});

describe('RESERVED_FOOTNOTE_IDS', () => {
  test('has separator and continuation separator', async () => {
    expect(RESERVED_FOOTNOTE_IDS.SEPARATOR).toBe('0');
    expect(RESERVED_FOOTNOTE_IDS.CONTINUATION_SEPARATOR).toBe('1');
  });
});

describe('WmlComparerRevisionType', () => {
  test('has all revision types', async () => {
    expect(WmlComparerRevisionType.Insertion).toBe('Insertion');
    expect(WmlComparerRevisionType.Deletion).toBe('Deletion');
    expect(WmlComparerRevisionType.MoveFrom).toBe('MoveFrom');
    expect(WmlComparerRevisionType.MoveTo).toBe('MoveTo');
    expect(WmlComparerRevisionType.FormatChanged).toBe('FormatChanged');
  });
});

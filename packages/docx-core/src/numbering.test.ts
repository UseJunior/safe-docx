import { describe, expect, test } from 'vitest';
import {
  detectContinuationPattern,
  getEffectiveLevel,
  createNumberingState,
  getCounters,
  processNumberedParagraph,
  formatNumber,
  expandLevelText,
  expandLevelTextWithLegal,
  isLegalNumberingActive,
  parseLevelElement,
  parseAbstractNumElement,
} from './numbering.js';
import { ListLevelInfo } from './core-types.js';
import { el } from './testing/dom-test-helpers.js';
import { assertDefined } from './testing/test-utils.js';


describe('detectContinuationPattern', () => {
  test('returns no continuation for ilvl 0', async () => {
    let result: ReturnType<typeof detectContinuationPattern>;


    result = detectContinuationPattern(0, 1, [0, 0, 0]);

    expect(result.isContinuation).toBe(false);
    expect(result.effectiveLevel).toBe(0);
  });

  test('detects continuation pattern', async () => {
    let result: ReturnType<typeof detectContinuationPattern>;


    result = detectContinuationPattern(1, 4, [3, 0, 0]);

    expect(result.isContinuation).toBe(true);
    expect(result.effectiveLevel).toBe(0);
  });

  test('returns no continuation when start does not match', async () => {
    let result: ReturnType<typeof detectContinuationPattern>;


    result = detectContinuationPattern(1, 1, [3, 0, 0]);

    expect(result.isContinuation).toBe(false);
    expect(result.effectiveLevel).toBe(1);
  });

  test('handles deeper levels', async () => {
    let result: ReturnType<typeof detectContinuationPattern>;


    result = detectContinuationPattern(2, 4, [5, 3, 0]);

    expect(result.isContinuation).toBe(true);
    expect(result.effectiveLevel).toBe(0);
  });

  test('treats missing parent counters as zero for sparse level arrays', async () => {
    let result: ReturnType<typeof detectContinuationPattern>;


    result = detectContinuationPattern(2, 1, []);

    expect(result.isContinuation).toBe(true);
    expect(result.effectiveLevel).toBe(0);
  });
});

describe('getEffectiveLevel', () => {
  test('returns original level for non-continuation', async () => {
    expect(getEffectiveLevel(0, 1, [0, 0])).toBe(0);
    expect(getEffectiveLevel(1, 1, [3, 0])).toBe(1);
  });

  test('returns 0 for continuation patterns', async () => {
    expect(getEffectiveLevel(1, 4, [3, 0])).toBe(0);
  });
});

describe('NumberingState', () => {
  test('creates empty state', async () => {
    let state: ReturnType<typeof createNumberingState>;


    state = createNumberingState();

    expect(state.counters.size).toBe(0);
    expect(state.levelUsed.size).toBe(0);
  });

  test('initializes counters on first access', async () => {
    let state: ReturnType<typeof createNumberingState>;
    let counters: number[];

    state = createNumberingState();

    counters = getCounters(state, 1);

    expect(counters).toHaveLength(9);
    expect(counters.every((c) => c === 0)).toBe(true);
  });

  test('returns same counters on subsequent access', async () => {
    let state: ReturnType<typeof createNumberingState>;

    {
      state = createNumberingState();
      const counters1 = getCounters(state, 1);
      counters1[0] = 5;
    }


    {
      const counters2 = getCounters(state, 1);
      expect(counters2[0]).toBe(5);
    }
  });

  test('separates counters by numId', async () => {
    let state: ReturnType<typeof createNumberingState>;

    {
      state = createNumberingState();
      const counters1 = getCounters(state, 1);
      counters1[0] = 10;
    }


    {
      const counters2 = getCounters(state, 2);
      expect(counters2[0]).toBe(0);
    }
  });
});

describe('processNumberedParagraph', () => {
  test('interleaved documents reset their own nested counters', async () => {
    const first = createNumberingState();
    const second = createNumberingState();
    const level = { start: 1 } as ListLevelInfo;
    processNumberedParagraph(first, 1, 0, level);
    processNumberedParagraph(first, 1, 1, level);
    expect(processNumberedParagraph(first, 1, 1, level)).toBe(2);
    processNumberedParagraph(second, 1, 0, level);
    processNumberedParagraph(first, 1, 0, level);
    expect(processNumberedParagraph(first, 1, 1, level)).toBe(1);
    expect(processNumberedParagraph(second, 1, 0, level)).toBe(2);
  });

  test('initializes prior-level state for legacy structural callers', async () => {
    const state = { counters: new Map<string, number[]>(), levelUsed: new Map<string, boolean[]>() };
    const level = { start: 1 } as ListLevelInfo;
    processNumberedParagraph(state, 2, 0, level);
    processNumberedParagraph(state, 2, 1, level);
    processNumberedParagraph(state, 2, 0, level);
    expect(processNumberedParagraph(state, 2, 1, level)).toBe(1);
  });

  test('starts at start value on first use', async () => {
    let state: ReturnType<typeof createNumberingState>;
    let result: number;

    state = createNumberingState();

    {
      const levelInfo: ListLevelInfo = { ilvl: 0, start: 1, numFmt: 'decimal', lvlText: '%1.' };
      result = processNumberedParagraph(state, 1, 0, levelInfo);
    }

    expect(result).toBe(1);
  });

  test('increments on subsequent use', async () => {
    let state: ReturnType<typeof createNumberingState>;
    let result: number;

    {
      state = createNumberingState();
      const levelInfo: ListLevelInfo = { ilvl: 0, start: 1, numFmt: 'decimal', lvlText: '%1.' };
      processNumberedParagraph(state, 1, 0, levelInfo);
    }

    {
      const levelInfo: ListLevelInfo = { ilvl: 0, start: 1, numFmt: 'decimal', lvlText: '%1.' };
      result = processNumberedParagraph(state, 1, 0, levelInfo);
    }

    expect(result).toBe(2);
  });

  test('handles continuation pattern', async () => {
    let state: ReturnType<typeof createNumberingState>;
    let result: number;

    {
      state = createNumberingState();
      const level0: ListLevelInfo = { ilvl: 0, start: 1, numFmt: 'decimal', lvlText: '%1.' };
      processNumberedParagraph(state, 1, 0, level0); // 1
      processNumberedParagraph(state, 1, 0, level0); // 2
      processNumberedParagraph(state, 1, 0, level0); // 3
    }

    {
      const level1: ListLevelInfo = { ilvl: 1, start: 4, numFmt: 'decimal', lvlText: '%1.%2' };
      result = processNumberedParagraph(state, 1, 1, level1);
    }

    expect(result).toBe(4);
  });

  test('resets deeper levels when moving to shallower level', async () => {
    let state: ReturnType<typeof createNumberingState>;
    let result: number;

    {
      state = createNumberingState();
      const level0: ListLevelInfo = { ilvl: 0, start: 1, numFmt: 'decimal', lvlText: '%1.' };
      const level1: ListLevelInfo = { ilvl: 1, start: 1, numFmt: 'decimal', lvlText: '%1.%2' };
      // 1.
      processNumberedParagraph(state, 1, 0, level0);
      // 1.1
      processNumberedParagraph(state, 1, 1, level1);
      // 1.2
      processNumberedParagraph(state, 1, 1, level1);
      // 2. - should reset level 1
      processNumberedParagraph(state, 1, 0, level0);
    }

    {
      const level1: ListLevelInfo = { ilvl: 1, start: 1, numFmt: 'decimal', lvlText: '%1.%2' };
      result = processNumberedParagraph(state, 1, 1, level1);
    }

    expect(result).toBe(1);
  });
});

describe('formatNumber', () => {
  describe('decimal', () => {
    test('formats as decimal', async () => {
      expect(formatNumber(1, 'decimal')).toBe('1');
      expect(formatNumber(42, 'decimal')).toBe('42');
    });
  });

  describe('lowerLetter', () => {
    test('formats single letters', async () => {
      expect(formatNumber(1, 'lowerLetter')).toBe('a');
      expect(formatNumber(26, 'lowerLetter')).toBe('z');
    });

    test('formats double letters', async () => {
      expect(formatNumber(27, 'lowerLetter')).toBe('aa');
      expect(formatNumber(28, 'lowerLetter')).toBe('bb');
      expect(formatNumber(52, 'lowerLetter')).toBe('zz');
      expect(formatNumber(53, 'lowerLetter')).toBe('aaa');
      expect(formatNumber(28, 'upperLetter')).toBe('BB');
    });
  });

  describe('upperLetter', () => {
    test('formats as uppercase', async () => {
      expect(formatNumber(1, 'upperLetter')).toBe('A');
      expect(formatNumber(26, 'upperLetter')).toBe('Z');
    });
  });

  describe('lowerRoman', () => {
    test('formats common numerals', async () => {
      expect(formatNumber(1, 'lowerRoman')).toBe('i');
      expect(formatNumber(4, 'lowerRoman')).toBe('iv');
      expect(formatNumber(5, 'lowerRoman')).toBe('v');
      expect(formatNumber(9, 'lowerRoman')).toBe('ix');
      expect(formatNumber(10, 'lowerRoman')).toBe('x');
    });
  });

  describe('upperRoman', () => {
    test('formats as uppercase', async () => {
      expect(formatNumber(1, 'upperRoman')).toBe('I');
      expect(formatNumber(50, 'upperRoman')).toBe('L');
      expect(formatNumber(100, 'upperRoman')).toBe('C');
    });
  });

  describe('ordinal', () => {
    test('formats with correct suffix', async () => {
      expect(formatNumber(1, 'ordinal')).toBe('1st');
      expect(formatNumber(2, 'ordinal')).toBe('2nd');
      expect(formatNumber(3, 'ordinal')).toBe('3rd');
      expect(formatNumber(4, 'ordinal')).toBe('4th');
      expect(formatNumber(11, 'ordinal')).toBe('11th');
      expect(formatNumber(21, 'ordinal')).toBe('21st');
    });
  });

  describe('bullet', () => {
    test('returns bullet character', async () => {
      expect(formatNumber(1, 'bullet')).toBe('\u2022');
    });
  });

  describe('none', () => {
    test('returns empty string', async () => {
      expect(formatNumber(1, 'none')).toBe('');
    });
  });
});

describe('expandLevelText', () => {
  test('expands single placeholder', async () => {
    {
      const levels: ListLevelInfo[] = [{ ilvl: 0, start: 1, numFmt: 'decimal', lvlText: '%1.' }];
      expect(expandLevelText('%1.', [5], levels)).toBe('5.');
    }
  });

  test('expands multiple placeholders', async () => {
    {
      const levels: ListLevelInfo[] = [
        { ilvl: 0, start: 1, numFmt: 'decimal', lvlText: '%1.' },
        { ilvl: 1, start: 1, numFmt: 'decimal', lvlText: '%1.%2' },
      ];
      expect(expandLevelText('%1.%2', [3, 2], levels)).toBe('3.2');
    }
  });

  test('uses format from level definition', async () => {
    {
      const levels: ListLevelInfo[] = [{ ilvl: 0, start: 1, numFmt: 'lowerLetter', lvlText: '%1)' }];
      expect(expandLevelText('%1)', [1], levels)).toBe('a)');
    }
  });

  test('handles missing levels gracefully', async () => {
    expect(expandLevelText('%1.', [5], [])).toBe('5.');
  });
});

describe('isLegalNumberingActive', () => {
  test('returns false when no levels have isLgl', async () => {
    {
      const levels: ListLevelInfo[] = [
        { ilvl: 0, start: 1, numFmt: 'decimal', lvlText: '%1.' },
        { ilvl: 1, start: 1, numFmt: 'lowerLetter', lvlText: '%1.%2' },
      ];
      expect(isLegalNumberingActive(levels, 0)).toBe(false);
      expect(isLegalNumberingActive(levels, 1)).toBe(false);
    }
  });

  test('returns true when any ancestor level has isLgl', async () => {
    {
      const levels: ListLevelInfo[] = [
        { ilvl: 0, start: 1, numFmt: 'decimal', lvlText: '%1.', isLgl: true },
        { ilvl: 1, start: 1, numFmt: 'lowerLetter', lvlText: '%1.%2' },
      ];
      expect(isLegalNumberingActive(levels, 0)).toBe(true);
      expect(isLegalNumberingActive(levels, 1)).toBe(true);
    }
  });
});

describe('expandLevelTextWithLegal', () => {
  test('uses decimal for all levels when legal is active', async () => {
    {
      const levels: ListLevelInfo[] = [
        { ilvl: 0, start: 1, numFmt: 'upperRoman', lvlText: '%1.', isLgl: true },
        { ilvl: 1, start: 1, numFmt: 'lowerLetter', lvlText: '%1.%2' },
      ];
      // Without legal, would be "I.a", but with legal becomes "1.1"
      expect(expandLevelTextWithLegal('%1.%2', [1, 1], levels, 1)).toBe('1.1');
    }
  });

  test('uses defined format when legal is not active', async () => {
    {
      const levels: ListLevelInfo[] = [
        { ilvl: 0, start: 1, numFmt: 'upperRoman', lvlText: '%1.' },
        { ilvl: 1, start: 1, numFmt: 'lowerLetter', lvlText: '%1.%2' },
      ];
      expect(expandLevelTextWithLegal('%1.%2', [1, 1], levels, 1)).toBe('I.a');
    }
  });
});

describe('parseLevelElement', () => {
  test('parses level with all properties', async () => {
    let lvlElement: Element;
    let result: ReturnType<typeof parseLevelElement>;

    lvlElement = el('w:lvl', { 'w:ilvl': '1' }, [
      el('w:start', { 'w:val': '5' }),
      el('w:numFmt', { 'w:val': 'lowerRoman' }),
      el('w:lvlText', { 'w:val': '%2)' }),
      el('w:isLgl'),
    ]);

    result = parseLevelElement(lvlElement);

    expect(result.ilvl).toBe(1);
    expect(result.start).toBe(5);
    expect(result.numFmt).toBe('lowerRoman');
    expect(result.lvlText).toBe('%2)');
    expect(result.isLgl).toBe(true);
  });

  test('uses defaults for missing properties', async () => {
    let lvlElement: Element;
    let result: ReturnType<typeof parseLevelElement>;

    lvlElement = el('w:lvl');

    result = parseLevelElement(lvlElement);

    expect(result.ilvl).toBe(0);
    expect(result.start).toBe(1);
    expect(result.numFmt).toBe('decimal');
    expect(result.lvlText).toBe('');
    expect(result.isLgl).toBeFalsy();
  });

  test('parses isLgl=false correctly', async () => {
    let lvlElement: Element;
    let result: ReturnType<typeof parseLevelElement>;

    lvlElement = el('w:lvl', { 'w:ilvl': '0' }, [
      el('w:isLgl', { 'w:val': 'false' }),
    ]);

    result = parseLevelElement(lvlElement);

    expect(result.isLgl).toBe(false);
  });
});

describe('parseAbstractNumElement', () => {
  test('parses multiple levels', async () => {
    let abstractNum: Element;
    let levels: ReturnType<typeof parseAbstractNumElement>;

    abstractNum = el('w:abstractNum', { 'w:abstractNumId': '0' }, [
      el('w:lvl', { 'w:ilvl': '0' }, [
        el('w:start', { 'w:val': '1' }),
        el('w:numFmt', { 'w:val': 'decimal' }),
        el('w:lvlText', { 'w:val': '%1.' }),
      ]),
      el('w:lvl', { 'w:ilvl': '1' }, [
        el('w:start', { 'w:val': '1' }),
        el('w:numFmt', { 'w:val': 'lowerLetter' }),
        el('w:lvlText', { 'w:val': '%2)' }),
      ]),
    ]);

    levels = parseAbstractNumElement(abstractNum);

    {
      const level0 = levels[0];
      const level1 = levels[1];
      assertDefined(level0, 'levels[0]');
      assertDefined(level1, 'levels[1]');
      expect(level0.numFmt).toBe('decimal');
      expect(level0.lvlText).toBe('%1.');
      expect(level1.numFmt).toBe('lowerLetter');
      expect(level1.lvlText).toBe('%2)');
    }
  });
});

describe('additional numbering branches', () => {
  test('covers cardinal/ordinal text formats and unknown fallback', async () => {
    expect(formatNumber(21, 'cardinalText')).toBe('twenty-one');
    expect(formatNumber(105, 'cardinalText')).toBe('105');
    expect(formatNumber(12, 'ordinalText')).toBe('twelfth');
    expect(formatNumber(32, 'ordinalText')).toBe('32nd');
    expect(formatNumber(7, 'unknown-format')).toBe('7');
    expect(formatNumber(9, 'decimalZero')).toBe('09');
    expect(formatNumber(10, 'decimalZero')).toBe('10');
    expect(formatNumber(0, 'decimalZero')).toBe('0');
  });

  test('treats isLgl="0" as false and drops unresolved placeholders safely', async () => {
    let parsed: ReturnType<typeof parseLevelElement>;


    {
      const lvlElement = el('w:lvl', { 'w:ilvl': '2' }, [
        el('w:isLgl', { 'w:val': '0' }),
        el('w:lvlText', { 'w:val': '%1.%3' }),
      ]);
      parsed = parseLevelElement(lvlElement);
    }

    {
      expect(parsed.isLgl).toBe(false);

      const levels: ListLevelInfo[] = [
        { ilvl: 0, start: 1, numFmt: 'decimal', lvlText: '%1' },
        { ilvl: 1, start: 1, numFmt: 'upperRoman', lvlText: '%2' },
        { ilvl: 2, start: 1, numFmt: 'lowerLetter', lvlText: '%3' },
      ];
      expect(expandLevelText('%1.%3', [5], levels)).toBe('5.');
    }
  });

  test('processes independent numbering states per numId', async () => {
    let state: ReturnType<typeof createNumberingState>;
    let n1a: number;
    let n1b: number;
    let n2a: number;

    state = createNumberingState();

    {
      const levelInfo: ListLevelInfo = { ilvl: 0, start: 1, numFmt: 'decimal', lvlText: '%1.' };
      n1a = processNumberedParagraph(state, 100, 0, levelInfo);
      n1b = processNumberedParagraph(state, 100, 0, levelInfo);
      n2a = processNumberedParagraph(state, 200, 0, levelInfo);
    }

    expect(n1a).toBe(1);
    expect(n1b).toBe(2);
    expect(n2a).toBe(1);
  });
});

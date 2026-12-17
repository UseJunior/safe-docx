import { describe, expect, test } from 'vitest';

import { extractListLabel, stripListLabel, LabelType } from '../src/primitives/list_labels.js';



describe('extractListLabel', () => {
  // ── Letter labels ────────────────────────────────────────────────────
  describe('letter labels', () => {
    test('extracts lowercase letter label (a)', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('(a) First item');
      expect(result.label).toBe('(a)');
      expect(result.label_type).toBe(LabelType.LETTER);
      expect(result.match_end).toBeGreaterThan(0);
    });

    test('extracts uppercase letter label (A)', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('(A) First item');
      expect(result.label).toBe('(A)');
      expect(result.label_type).toBe(LabelType.LETTER);
    });

    test('treats single-char roman-like letters as letter labels', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('(i) item text');
      expect(result.label).toBe('(i)');
      expect(result.label_type).toBe(LabelType.LETTER);
    });

    test('treats single-char "v" as letter label', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('(v) item text');
      expect(result.label).toBe('(v)');
      expect(result.label_type).toBe(LabelType.LETTER);
    });
  });

  // ── Roman labels ─────────────────────────────────────────────────────
  describe('roman labels', () => {
    test('extracts lowercase roman label (ii)', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('(ii) Second item');
      expect(result.label).toBe('(ii)');
      expect(result.label_type).toBe(LabelType.ROMAN);
    });

    test('extracts lowercase roman label (iv)', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('(iv) Fourth item');
      expect(result.label).toBe('(iv)');
      expect(result.label_type).toBe(LabelType.ROMAN);
    });

    test('extracts longer roman numeral (xiii)', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('(xiii) Thirteenth item');
      expect(result.label).toBe('(xiii)');
      expect(result.label_type).toBe(LabelType.ROMAN);
    });
  });

  // ── Number labels ────────────────────────────────────────────────────
  describe('number labels', () => {
    test('extracts parenthesized number (1)', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('(1) First item');
      expect(result.label).toBe('(1)');
      expect(result.label_type).toBe(LabelType.NUMBER);
    });

    test('extracts multi-digit number (10)', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('(10) Tenth item');
      expect(result.label).toBe('(10)');
      expect(result.label_type).toBe(LabelType.NUMBER);
    });
  });

  // ── Section labels ───────────────────────────────────────────────────
  describe('section labels', () => {
    test('extracts Section 1', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('Section 1 Content here');
      expect(result.label).toBe('Section 1');
      expect(result.label_type).toBe(LabelType.SECTION);
    });

    test('extracts Section 1.2', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('Section 1.2 Content here');
      expect(result.label).toBe('Section 1.2');
      expect(result.label_type).toBe(LabelType.SECTION);
    });

    test('extracts Section with sub-paragraph', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('Section 3.1(a) Some text');
      expect(result.label).toBe('Section 3.1(a)');
      expect(result.label_type).toBe(LabelType.SECTION);
    });

    test('is case insensitive for Section', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('SECTION 5 Content');
      expect(result.label_type).toBe(LabelType.SECTION);
    });
  });

  // ── Article labels ───────────────────────────────────────────────────
  describe('article labels', () => {
    test('extracts Article 1', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('Article 1 Content here');
      expect(result.label).toBe('Article 1');
      expect(result.label_type).toBe(LabelType.ARTICLE);
    });

    test('extracts Article IV', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('Article IV Content here');
      expect(result.label).toBe('Article IV');
      expect(result.label_type).toBe(LabelType.ARTICLE);
    });

    test('is case insensitive for Article', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('ARTICLE 3 Content');
      expect(result.label_type).toBe(LabelType.ARTICLE);
    });
  });

  // ── Numbered heading labels ──────────────────────────────────────────
  describe('numbered heading labels', () => {
    test('extracts 1. heading', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('1. Introduction');
      expect(result.label_type).toBe(LabelType.NUMBERED_HEADING);
      expect(result.label).toBe('1.');
    });

    test('extracts 1.1 sub-heading', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('1.1 Background');
      expect(result.label_type).toBe(LabelType.NUMBERED_HEADING);
    });

    test('extracts 2.3.1 nested heading', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('2.3.1 Detailed section');
      expect(result.label_type).toBe(LabelType.NUMBERED_HEADING);
    });
  });

  // ── Edge cases ───────────────────────────────────────────────────────
  describe('edge cases', () => {
    test('returns null label for empty string', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('');
      expect(result.label).toBeNull();
      expect(result.label_type).toBeNull();
      expect(result.match_end).toBe(0);
    });

    test('returns null label for plain text', async () => {
      let result!: ReturnType<typeof extractListLabel>;
      result = extractListLabel('Just some regular text');
      expect(result.label).toBeNull();
      expect(result.label_type).toBeNull();
    });
  });
});

describe('stripListLabel', () => {
  test('strips letter label and leading whitespace', async () => {
    let stripped_text!: string;
    let result!: ReturnType<typeof extractListLabel>;
    ({ stripped_text, result } = stripListLabel('(a) First item'));
    expect(stripped_text).toBe('First item');
    expect(result.label).toBe('(a)');
    expect(result.label_type).toBe(LabelType.LETTER);
  });

  test('strips section label', async () => {
    let stripped_text!: string;
    ({ stripped_text } = stripListLabel('Section 1 Content here'));
    expect(stripped_text).toBe('Content here');
  });

  test('strips numbered heading label', async () => {
    let stripped_text!: string;
    ({ stripped_text } = stripListLabel('1. Background info'));
    expect(stripped_text).toBe('Background info');
  });

  test('returns original text when no label', async () => {
    let stripped_text!: string;
    let result!: ReturnType<typeof extractListLabel>;
    ({ stripped_text, result } = stripListLabel('No label here'));
    expect(stripped_text).toBe('No label here');
    expect(result.label).toBeNull();
  });

  test('handles empty string', async () => {
    let stripped_text!: string;
    let result!: ReturnType<typeof extractListLabel>;
    ({ stripped_text, result } = stripListLabel(''));
    expect(stripped_text).toBe('');
    expect(result.label).toBeNull();
  });

  test('strips roman label', async () => {
    let stripped_text!: string;
    ({ stripped_text } = stripListLabel('(ii) Second sub-item'));
    expect(stripped_text).toBe('Second sub-item');
  });
});

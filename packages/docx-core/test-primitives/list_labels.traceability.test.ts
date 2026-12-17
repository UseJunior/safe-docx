import { describe, expect, test } from 'vitest';
import { extractListLabel, stripListLabel, LabelType } from '../src/primitives/list_labels.js';


describe('Traceability: docx-primitives — List Label Extraction', () => {
  test('Scenario: extract parenthesized letter labels', async () => {
    const text = '(a) First item of the agreement';

    let result!: ReturnType<typeof extractListLabel>;
    result = extractListLabel(text);

    expect(result.label_type).toBe(LabelType.LETTER);
    expect(result.label).toBe('(a)');
  });

  test('Scenario: single-char roman-like letters classified as LETTER not ROMAN', async () => {
    const text = '(i) First roman-like item';

    let result!: ReturnType<typeof extractListLabel>;
    result = extractListLabel(text);

    expect(result.label_type).toBe(LabelType.LETTER);
  });

  test('Scenario: extract multi-char roman numeral labels', async () => {
    const text = '(ii) Second item';

    let result!: ReturnType<typeof extractListLabel>;
    result = extractListLabel(text);

    expect(result.label_type).toBe(LabelType.ROMAN);
  });

  test('Scenario: extract section labels with sub-paragraph support', async () => {
    const text = 'Section 3.1(a) of the agreement';

    let result!: ReturnType<typeof extractListLabel>;
    result = extractListLabel(text);

    expect(result.label_type).toBe(LabelType.SECTION);
  });

  test('Scenario: extract article labels with roman numeral support', async () => {
    const text = 'Article IV';

    let result!: ReturnType<typeof extractListLabel>;
    result = extractListLabel(text);

    expect(result.label_type).toBe(LabelType.ARTICLE);
  });

  test('Scenario: extract numbered heading labels', async () => {
    const text = '2.3.1 Subsection heading';

    let result!: ReturnType<typeof extractListLabel>;
    result = extractListLabel(text);

    expect(result.label_type).toBe(LabelType.NUMBERED_HEADING);
  });

  test('Scenario: null label for plain text without list patterns', async () => {
    const text = 'This is just a normal paragraph with no list label.';

    let result!: ReturnType<typeof extractListLabel>;
    result = extractListLabel(text);

    expect(result.label).toBeNull();
    expect(result.label_type).toBeNull();
  });

  test('Scenario: stripListLabel removes label and leading whitespace', async () => {
    const text = '(a) First item of the agreement';

    let result!: ReturnType<typeof stripListLabel>;
    result = stripListLabel(text);

    expect(result.stripped_text).toBe('First item of the agreement');
    expect(result.result.label).toBe('(a)');
  });
});

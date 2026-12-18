import { describe, expect, test } from 'vitest';

import {
  stripHighlightTags,
  hasHighlightTags,
  HIGHLIGHT_TAG,
} from '../src/primitives/semantic_tags.js';



describe('stripHighlightTags', () => {
  test('removes highlight tags leaving content intact', async () => {
    let input: string;
    let result: string;
    {
      input = `some <${HIGHLIGHT_TAG}>highlighted</${HIGHLIGHT_TAG}> text`;
    }
    result = stripHighlightTags(input);
    expect(result).toBe('some highlighted text');
  });

  test('removes legacy highlighting tags', async () => {
    let input: string;
    let result: string;
    input = 'some <highlighting>highlighted</highlighting> text';
    result = stripHighlightTags(input);
    expect(result).toBe('some highlighted text');
  });

  test('handles multiple highlight regions mixed', async () => {
    let input: string;
    let result: string;
    {
      input = `<${HIGHLIGHT_TAG}>first</${HIGHLIGHT_TAG}> and <highlight>second</highlight>`;
    }
    result = stripHighlightTags(input);
    expect(result).toBe('first and second');
  });

  test('returns unchanged string when no highlight tags', async () => {
    let input: string;
    let result: string;
    input = 'no highlights';
    result = stripHighlightTags(input);
    expect(result).toBe(input);
  });
});

describe('hasHighlightTags', () => {
  test('returns true when new highlight tags are present', async () => {
    let input: string;
    let result: boolean;
    {
      input = `<${HIGHLIGHT_TAG}>text</${HIGHLIGHT_TAG}>`;
    }
    result = hasHighlightTags(input);
    expect(result).toBe(true);
  });

  test('returns true when legacy highlight tags are present', async () => {
    let input: string;
    let result: boolean;
    input = '<highlight>text</highlight>';
    result = hasHighlightTags(input);
    expect(result).toBe(true);
  });

  test('returns false when no highlight tags present', async () => {
    let input: string;
    let result: boolean;
    input = 'plain text';
    result = hasHighlightTags(input);
    expect(result).toBe(false);
  });

  test('returns false for empty string', async () => {
    let input: string;
    let result: boolean;
    input = '';
    result = hasHighlightTags(input);
    expect(result).toBe(false);
  });
});

describe('attributed highlight form (full-mode TOON)', () => {
  test('hasHighlightTags and stripHighlightTags accept <highlight color="...">', async () => {
    let input: string;
    let stripped: string;
    {
      input = `some <${HIGHLIGHT_TAG} color="green">highlighted</${HIGHLIGHT_TAG}> text`;
    }
    stripped = stripHighlightTags(input);
    expect(hasHighlightTags(input!)).toBe(true);
    expect(stripped!).toBe('some highlighted text');
    expect(stripHighlightTags('keep <highlighting>x</highlighting> y')).toBe('keep x y');
  });
});

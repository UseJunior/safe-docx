import { describe, expect, test } from 'vitest';
import {
  stripHighlightTags,
} from '../src/primitives/semantic_tags.js';


describe('Traceability: docx-primitives — Semantic Tags', () => {
  test('Scenario: strip highlight tags leaves content intact', async () => {
    let result!: string;

    {
      const text = 'Some <highlight>important</highlight> text';
      result = stripHighlightTags(text);
    }

    expect(result).toBe('Some important text');
    expect(result).not.toContain('<highlight>');
  });

  test('Scenario: strip legacy highlighting tags leaves content intact', async () => {
    let result!: string;

    {
      const text = 'Some <highlighting>important</highlighting> text';
      result = stripHighlightTags(text);
    }

    expect(result).toBe('Some important text');
    expect(result).not.toContain('<highlighting>');
  });
});

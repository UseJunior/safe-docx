import { describe, expect, test } from 'vitest';
import * as primitives from '../src/primitives/index.js';


describe('index exports', () => {
  test('re-exports key public surface symbols', async () => {
    expect(typeof primitives.DocxDocument).toBe('function');
    expect(typeof primitives.parseXml).toBe('function');
    expect(typeof primitives.serializeXml).toBe('function');
    expect(typeof primitives.getParagraphRuns).toBe('function');
    expect(typeof primitives.parseNumberingXml).toBe('function');
    expect(typeof primitives.validateDocument).toBe('function');
  });
});

import { describe, expect, test } from 'vitest';
import { estimateTokens, buildPaginationMeta } from './pagination.js';


describe('pagination utilities', () => {

  describe('estimateTokens', () => {
    test('empty string returns 0', async () => {
      expect(estimateTokens('')).toBe(0);
    });

    test('4 characters returns 1 token', async () => {
      expect(estimateTokens('abcd')).toBe(1);
    });

    test('5 characters returns 2 tokens (ceiling)', async () => {
      expect(estimateTokens('abcde')).toBe(2);
    });

    test('8 characters returns 2 tokens', async () => {
      expect(estimateTokens('abcdefgh')).toBe(2);
    });

    test('1 character returns 1 token (ceiling)', async () => {
      expect(estimateTokens('a')).toBe(1);
    });
  });

  describe('buildPaginationMeta', () => {
    test('returns has_more: false when all items returned', async () => {
      let meta: ReturnType<typeof buildPaginationMeta>;
      meta = buildPaginationMeta(10, 10, 0);
      expect(meta).toEqual({ has_more: false });
      expect(meta.next_offset).toBeUndefined();
      expect(meta.pagination_hint).toBeUndefined();
    });

    test('returns has_more: true with correct next_offset', async () => {
      let meta: ReturnType<typeof buildPaginationMeta>;
      meta = buildPaginationMeta(100, 50, 0);
      expect(meta.has_more).toBe(true);
      expect(meta.next_offset).toBe(51); // 0 + 50 + 1 = 51 (1-based)
      expect(meta.pagination_hint).toContain('50 of 100');
      expect(meta.pagination_hint).toContain('offset=51');
    });

    test('handles non-zero startOffset correctly', async () => {
      let meta: ReturnType<typeof buildPaginationMeta>;
      meta = buildPaginationMeta(100, 30, 50);
      expect(meta.has_more).toBe(true);
      expect(meta.next_offset).toBe(81);
    });

    test('returns has_more: false when last page', async () => {
      let meta: ReturnType<typeof buildPaginationMeta>;
      meta = buildPaginationMeta(100, 20, 80);
      expect(meta).toEqual({ has_more: false });
    });
  });
});

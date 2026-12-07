import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { appendAll, maxOf } from './bounded_spread.js';

const test = testAllure.epic('Document Comparison').withLabels({ feature: 'Bounded array spread' });

// Past V8's argument limit (between 100,000 and 200,000), where push(...items) throws.
const LARGE = 300_000;

describe('bounded spread helpers', () => {
  test('appendAll appends more items than a call can take as arguments', () => {
    const items = Array.from({ length: LARGE }, (_, index) => index);
    expect(() => [].push(...(items as never[]))).toThrow(RangeError);
    const target = [-1];
    expect(appendAll(target, items)).toBe(target);
    expect(target).toHaveLength(LARGE + 1);
    expect(target[LARGE]).toBe(LARGE - 1);
  });

  test('maxOf matches Math.max, including the floor, NaN and huge inputs', () => {
    expect(maxOf(-1, [])).toBe(-1);
    expect(maxOf(0, new Set([3, 9, 4]))).toBe(9);
    expect(maxOf(0, [1, Number.NaN])).toBeNaN();
    expect(maxOf(-1, Array.from({ length: LARGE }, (_, index) => index))).toBe(LARGE - 1);
  });

  test('core source spreads no array into push or Math.max/min', () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const walk = (directory: string): string[] => readdirSync(directory).flatMap((name) => {
      const path = join(directory, name);
      return statSync(path).isDirectory() ? walk(path) : path.endsWith('.ts') ? [path] : [];
    });
    const spread = new RegExp(String.raw`\.push\(\.\.\.|Math\.(max|min)\([^)]*\.\.\.`, 'u');
    const offenders = walk(root)
      .map((path) => relative(root, path))
      .filter((path) => !/(^|\/)(testing|debug|benchmark)\/|\.test\.ts$/u.test(path))
      .filter((path) => readFileSync(join(root, path), 'utf8').split('\n').some((line) => spread.test(line) && !line.trimStart().startsWith('*')));
    expect(offenders).toEqual([]);
  });
});

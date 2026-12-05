/**
 * Comparison processing order and canonical signatures must not depend on
 * ICU collation tables, which differ between Node builds (production-
 * hardening plan Step 3.5). Sorts in the engine use compareCodeUnits; this
 * guard fails if a locale-dependent comparison comes back.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect } from 'vitest';
import { testAllure } from './testing/allure-test.js';

const test = testAllure.epic('Document Comparison').withLabels({ feature: 'docx-comparison', story: 'Deterministic Output' });

const SOURCE = fileURLToPath(new URL('.', import.meta.url));
// Built at run time so this file does not match itself.
const LOCALE_COMPARE = ['locale', 'Compare('].join('');
const EXEMPT = /(^|\/)(testing|benchmark|cli|integration)\/|\.test\.ts$/u;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : path.endsWith('.ts') ? [path] : [];
  });
}

describe('engine string ordering', () => {
  test('no engine source sorts with locale collation', () => {
    const offenders = sourceFiles(SOURCE)
      .map((path) => relative(SOURCE, path))
      .filter((path) => !EXEMPT.test(path))
      .filter((path) => readFileSync(join(SOURCE, path), 'utf8').includes(LOCALE_COMPARE));
    expect(offenders).toEqual([]);
  });
});

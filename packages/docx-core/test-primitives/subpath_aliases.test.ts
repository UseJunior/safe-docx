import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';

/**
 * Configurations that alias the bare `@usejunior/docx-core` to source must
 * also alias each of its exports-map subpaths. Vite/vitest and esbuild aliases
 * match by prefix, so a missing subpath alias rewrites
 * `@usejunior/docx-core/<sub>` to `.../src/index.ts/<sub>` and fails to resolve.
 */
const repoRoot = resolve(import.meta.dirname, '../../..');
const BARE_ALIAS = "'@usejunior/docx-core':";

/**
 * Every tracked file that aliases the bare package to source. Keep in sync;
 * the completeness test below fails if a new one appears.
 * (packages/docx-compare/vitest.corpus.config.ts inherits vitest.config.ts.)
 */
const ALIASING_CONFIGS = [
  'packages/docx-compare/vitest.config.ts',
  'packages/docx-core/vitest.config.ts',
  'site/prototype/build.mjs',
];

/** Subpaths that need no source alias: the root itself, Node-only and metadata. */
const NOT_ALIASED = new Set(['.', './node', './package.json']);

function candidateConfigFiles(): string[] {
  const tracked = execFileSync('git', ['ls-files'], { cwd: repoRoot, encoding: 'utf8' }).split('\n');
  return tracked.filter((file) => {
    const base = file.split('/').at(-1) ?? '';
    return base.startsWith('vitest') && base.includes('.config.')
      || base.startsWith('vite.config.')
      || base === 'build.mjs' || base === 'build.js' || base === 'build.ts';
  });
}

describe('docx-core subpath aliases', () => {
  test('the list of aliasing configurations is complete', () => {
    const found = candidateConfigFiles()
      .filter((file) => readFileSync(resolve(repoRoot, file), 'utf8').includes(BARE_ALIAS))
      .sort();
    expect(found).toEqual([...ALIASING_CONFIGS].sort());
  });

  test('each aliasing configuration aliases every exports-map subpath', () => {
    const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, '../package.json'), 'utf8'));
    const subpaths = Object.keys(manifest.exports).filter((key) => !key.includes('*') && !NOT_ALIASED.has(key));
    expect(subpaths.length).toBeGreaterThan(0);
    for (const file of ALIASING_CONFIGS) {
      const text = readFileSync(resolve(repoRoot, file), 'utf8');
      for (const subpath of subpaths) {
        const key = `'@usejunior/docx-core/${subpath.slice(2)}':`;
        expect(text.includes(key), `${file} lacks an alias for ${key}`).toBe(true);
      }
    }
  });
});

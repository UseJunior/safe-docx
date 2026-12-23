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

/** True when `text` has an alias key for `specifier`, quoted either way. */
function hasAliasKey(text: string, specifier: string): boolean {
  return text.includes(`'${specifier}':`) || text.includes(`"${specifier}":`);
}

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

/**
 * Subpaths that need no source alias: the root itself, the package metadata,
 * and `./node`, which no source-aliased module graph imports today (an import
 * of it under these configurations would fail to resolve, not pass silently).
 */
const NOT_ALIASED = new Set(['.', './node', './package.json']);

/**
 * `./testing` is test support: only test configurations alias it. A site build
 * may not import it (`npm run check:package-subpath-imports`).
 */
const TEST_ONLY = new Set(['./testing']);

function candidateConfigFiles(): string[] {
  const tracked = execFileSync('git', ['ls-files'], { cwd: repoRoot, encoding: 'utf8' }).split('\n');
  // Any tool configuration (vitest, vite, esbuild, tsup, rollup, ...) and the
  // site-style build scripts. Not every tracked file: scripts that list
  // package names as object keys are not aliases.
  return tracked.filter((file) => {
    const base = file.split('/').at(-1) ?? '';
    return base.includes('.config.')
      || base === 'build.mjs' || base === 'build.js' || base === 'build.ts';
  });
}

describe('docx-core subpath aliases', () => {
  test('the list of aliasing configurations is complete', () => {
    const found = candidateConfigFiles()
      .filter((file) => hasAliasKey(readFileSync(resolve(repoRoot, file), 'utf8'), '@usejunior/docx-core'))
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
        if (TEST_ONLY.has(subpath) && !file.includes('vitest')) continue;
        const specifier = `@usejunior/docx-core/${subpath.slice(2)}`;
        expect(hasAliasKey(text, specifier), `${file} lacks an alias for '${specifier}'`).toBe(true);
      }
    }
  });
});

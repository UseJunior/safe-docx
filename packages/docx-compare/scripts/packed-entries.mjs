/** The parts of check-packed-consumers.mjs that packed-entries.test.mjs tests on their own. */

import { normaliseExports } from '../../../scripts/check_package_subpath_imports.mjs';

/**
 * The specifiers a caller can write for a package, one per key of `exports`
 * (the root alone without the map). A wildcard key names no single module, so
 * it is returned apart.
 */
export function entrySpecifiers(manifest) {
  const keys = Object.keys(normaliseExports(manifest.exports, manifest.name) ?? { '.': null });
  const specifiers = keys.map((key) => manifest.name + key.slice(1));
  return {
    entries: specifiers.filter((specifier) => !specifier.includes('*')),
    wildcards: specifiers.filter((specifier) => specifier.includes('*')),
  };
}

/**
 * A program, valid as TypeScript and as JavaScript, that imports every
 * specifier and then throws an error naming each one that failed or that
 * exports nothing.
 */
export function importEveryEntrySource(specifiers) {
  return [
    'const failed = [];',
    ...specifiers.map((specifier) => {
      const options = specifier.endsWith('.json') ? ", { with: { type: 'json' } }" : '';
      return [
        'try {',
        `  if (!Object.keys(await import('${specifier}'${options})).length) throw new Error('exports nothing');`,
        `} catch (error) { failed.push('${specifier}: ' + String(error)); }`,
      ].join('\n');
    }),
    "if (failed.length) throw new Error('entries that cannot be imported:\\n' + failed.join('\\n'));",
    '',
  ].join('\n');
}

const pause = (seconds) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000);

/**
 * Run `action`; while it throws, wait for the next of `delays` (seconds) and
 * run it again, and throw its last error when none is left. Delays are used
 * up, so calls that share one array share its retries.
 */
export function retry(action, delays, wait = pause) {
  for (;;) {
    try {
      return action();
    } catch (error) {
      if (!delays.length) throw error;
      wait(delays.shift());
    }
  }
}

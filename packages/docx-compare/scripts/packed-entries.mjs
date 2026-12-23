/** The parts of check-packed-consumers.mjs that packed-entries.test.mjs tests on their own. */

import { normaliseExports } from '../../../scripts/check_package_subpath_imports.mjs';
import { isUnpublishedEntry } from '../../../scripts/lib/unpublished-entries.mjs';

/**
 * The specifiers a caller can write for a package, one per key of `exports`
 * (the root alone without the map). Two kinds are returned apart: a wildcard
 * key, which names no single module, and an entry listed in
 * scripts/lib/unpublished-entries.mjs, which must not be importable.
 */
export function entrySpecifiers(manifest) {
  const keys = Object.keys(normaliseExports(manifest.exports, manifest.name) ?? { '.': null });
  const specifiers = (accept) => keys.filter(accept).map((key) => manifest.name + key.slice(1));
  const isUnpublished = (key) => isUnpublishedEntry(manifest.name, key);
  return {
    entries: specifiers((key) => !key.includes('*') && !isUnpublished(key)),
    wildcards: specifiers((key) => key.includes('*')),
    unpublished: specifiers(isUnpublished),
  };
}

/**
 * Files of a tarball that are test support: test files, and anything under a
 * testing/, integration/, fixtures/, benchmark/, benchmarks/ or __tests__/
 * directory.
 */
export function testSupportFiles(files) {
  return files.filter((file) => /(?:^|\/)(?:testing|integration|fixtures|benchmarks?|__tests__)\/|\.(?:test|spec)\.[^/]+$/.test(file));
}

/**
 * Files of a tarball that only the build uses: TypeScript build caches, any
 * `.map` file, and files that end with a sourceMappingURL comment, which names
 * a map that is not shipped. The same text inside a string, or before the end
 * of the file, is content. `read` returns a file's text.
 */
export function buildLeftovers(files, read) {
  return files.filter((file) => /\.(?:tsbuildinfo|map)$/.test(file)
    || /\/[/*][#@]\s*sourceMappingURL=[^\s'"`]+(?:\s*\*\/)?$/.test(read(file).trimEnd()));
}

/**
 * A program that imports an unpublished entry and prints the error an outside
 * caller sees. It throws when the import succeeds, or fails for another reason
 * than the entry's own file being absent from the installed package.
 */
export function importUnpublishedEntrySource(specifier, target) {
  return [
    'let error;',
    `try { await import('${specifier}'); } catch (caught) { error = caught; }`,
    `if (!error) throw new Error('${specifier} can be imported from the published package');`,
    `if (error.code !== 'ERR_MODULE_NOT_FOUND' || !error.message.includes("${target.slice(1)}' imported from")) throw error;`,
    "console.log(error.code + ': ' + error.message);",
    '',
  ].join('\n');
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
 * The npm command line for every install, before the tarballs. `--color=false`
 * overrides a caller's `npm_config_color=always`, which would put colour codes
 * inside the `npm error code` line that isNetworkFailure reads.
 */
export const INSTALL_ARGS = ['install', '--no-audit', '--no-fund', '--loglevel=error', '--color=false', '--prefer-offline'];

/** npm error codes for a network or registry failure, which a later attempt may not hit. */
const NETWORK_CODES = new Set([
  'E408', 'E429', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETDOWN', 'ENETUNREACH',
  'ENOTFOUND', 'EPIPE', 'ERR_SOCKET_TIMEOUT', 'ETIMEDOUT', 'FETCH_ERROR',
]);

/**
 * Whether a failed npm command failed on the network or the registry, by the
 * `npm error code` line in its stderr. A missing package or version, an
 * unreadable tarball or a dependency conflict fails the same way every time.
 */
export function isNetworkFailure(error) {
  const code = /^npm (?:error|ERR!) code (\S+)/m.exec(String(error?.stderr ?? ''))?.[1];
  return code !== undefined && (NETWORK_CODES.has(code) || /^E5\d\d$/.test(code));
}

/**
 * Run `action`; while it throws an error that `retryable` accepts, wait for
 * the next of `delays` (seconds) and run it again. Throw any other error at
 * once, and the last one when no delay is left. Delays are used up, so calls
 * that share one array share its retries.
 */
export function retry(action, delays, retryable, wait = pause) {
  for (;;) {
    try {
      return action();
    } catch (error) {
      if (!delays.length || !retryable(error)) throw error;
      wait(delays.shift());
    }
  }
}

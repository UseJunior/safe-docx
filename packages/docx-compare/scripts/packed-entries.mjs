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

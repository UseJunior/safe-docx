/** Accept-all check: product accept-all vs. the harness's accepted reading. */
import type { CheckOutcome } from './types.js';
import { runResolveAllCheck } from './resolve-all-check.js';

export function runAcceptAllCheck(input: Uint8Array): Promise<CheckOutcome> {
  return runResolveAllCheck(input, 'accept');
}

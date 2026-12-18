/** Reject-all check: product reject-all vs. the harness's rejected reading. */
import type { CheckOutcome } from './types.js';
import { runResolveAllCheck } from './resolve-all-check.js';

export function runRejectAllCheck(input: Uint8Array): Promise<CheckOutcome> {
  return runResolveAllCheck(input, 'reject');
}

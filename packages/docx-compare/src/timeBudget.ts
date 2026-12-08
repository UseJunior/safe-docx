/**
 * The comparison time budget (`timeBudgetMs`, openspec change
 * add-docx-compare-v1-contract, "Comparison Honors A Time Budget").
 *
 * The deadline is checked by clock at every stage boundary and inside the
 * alignment loops, once per row, so a comparison stops within one row of
 * work after its budget runs out and raises a ComparisonTimeoutError. It
 * cannot stop a single synchronous step that never reaches a check, and it
 * bounds time, not memory: a caller that must bound both, or hard hangs,
 * runs the comparison in a worker thread with `resourceLimits` and
 * terminates it on its own deadline (see the README).
 *
 * The budget lives in an async-context scope, like degradation recording,
 * so concurrent comparisons each keep their own. Where there is no async
 * context (a browser) the budget is not enforced.
 */

import { ComparisonTimeoutError, comparisonOptionError } from './errors.js';

interface AsyncScope<S> {
  run<T>(store: S, fn: () => T): T;
  getStore(): S | undefined;
}

/** One comparison's deadline. */
export interface TimeBudget {
  /** Throw a ComparisonTimeoutError once the deadline has passed. */
  check(stage: string): void;
}

interface BudgetState extends TimeBudget {
  readonly budgetMs: number;
}

const scope: AsyncScope<BudgetState> | undefined = (() => {
  const getBuiltinModule = (globalThis as {
    process?: { getBuiltinModule?: (id: string) => unknown };
  }).process?.getBuiltinModule;
  if (typeof getBuiltinModule !== 'function') return undefined;
  const hooks = getBuiltinModule('node:async_hooks') as {
    AsyncLocalStorage?: new () => AsyncScope<BudgetState>;
  } | undefined;
  return hooks?.AsyncLocalStorage ? new hooks.AsyncLocalStorage() : undefined;
})();

const now = (): number => globalThis.performance?.now() ?? Date.now();

/** Throws TypeError unless `budgetMs` is undefined or a positive finite number. */
export function validateTimeBudget(budgetMs: unknown): void {
  if (budgetMs === undefined) return;
  if (typeof budgetMs !== 'number' || !Number.isFinite(budgetMs) || !(budgetMs > 0)) {
    throw comparisonOptionError(`Unsupported timeBudgetMs: ${String(budgetMs)}. Expected a positive finite number of milliseconds.`);
  }
}

/**
 * Run `fn` under a budget of `budgetMs` milliseconds from now. `isExpired`
 * replaces the clock check, for fault injection in tests. @internal
 */
export function withTimeBudget<T>(
  budgetMs: number | undefined,
  fn: () => Promise<T>,
  isExpired?: (elapsedMs: number) => boolean,
): Promise<T> {
  if (budgetMs === undefined || !scope) return fn();
  const started = now();
  const state: BudgetState = {
    budgetMs,
    check(stage) {
      const elapsed = now() - started;
      if (isExpired ? isExpired(elapsed) : elapsed > budgetMs) {
        throw new ComparisonTimeoutError(
          `Comparison exceeded its time budget of ${budgetMs} ms (stopped at ${stage} after ${Math.round(elapsed)} ms).`,
          { detail: { budgetMs, elapsedMs: Math.round(elapsed), stage } },
        );
      }
    },
  };
  return scope.run(state, fn);
}

const NO_BUDGET: TimeBudget = { check() {} };

/**
 * The current comparison's budget, or a no-op. A loop reads it once and
 * calls `check` per row, so the scope lookup stays out of the loop.
 */
export function currentTimeBudget(): TimeBudget {
  return scope?.getStore() ?? NO_BUDGET;
}

/** Check the current comparison's budget at a stage boundary. */
export function checkTimeBudget(stage: string): void {
  scope?.getStore()?.check(stage);
}

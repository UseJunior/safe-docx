/**
 * Deliberate fallbacks a comparison took (openspec change
 * add-docx-compare-v1-contract, "Comparison Reports Degradations").
 *
 * Each one still yields a correct redline (Accept gives the revised
 * document, Reject the original), but a coarser one than the engine would
 * otherwise produce, or one with a part left uncompared. Before this list a
 * caller could not tell a full comparison from a degraded one.
 *
 * Recording uses an async-context scope (AsyncLocalStorage, looked up at run
 * time so no Node module is imported statically). Where none exists the
 * comparison reports no `diagnostics` at all: absence means "not recorded",
 * never "no fallback taken".
 */

import type {
  ComparisonDegradation,
  ComparisonDegradationKind,
  ComparisonDiagnostics,
} from './compare-types.js';

export type { ComparisonDegradation, ComparisonDegradationKind, ComparisonDiagnostics };

interface DegradationScope {
  readonly log: Map<string, ComparisonDegradation>;
  readonly story: string;
}

interface AsyncScope<S> {
  run<T>(store: S, fn: () => T): T;
  getStore(): S | undefined;
}

const scopeStorage: AsyncScope<DegradationScope> | undefined = (() => {
  const getBuiltinModule = (globalThis as {
    process?: { getBuiltinModule?: (id: string) => unknown };
  }).process?.getBuiltinModule;
  if (typeof getBuiltinModule !== 'function') return undefined;
  const hooks = getBuiltinModule('node:async_hooks') as {
    AsyncLocalStorage?: new () => AsyncScope<DegradationScope>;
  } | undefined;
  return hooks?.AsyncLocalStorage ? new hooks.AsyncLocalStorage() : undefined;
})();

/**
 * Run a whole comparison recording its degradations, starting in `story`.
 * Returns the result and the diagnostics, or no diagnostics where recording
 * is unavailable. A scope already open (a nested public call) is reused, so
 * its records reach the outermost result.
 */
export async function recordDegradations<T>(
  story: string,
  run: () => Promise<T>,
): Promise<{ result: T; diagnostics?: ComparisonDiagnostics }> {
  if (!scopeStorage) return { result: await run() };
  const open = scopeStorage.getStore();
  const scope: DegradationScope = { log: open?.log ?? new Map(), story };
  const result = await scopeStorage.run(scope, run);
  const degradations = [...scope.log.values()]
    .sort((a, b) => (a.story < b.story ? -1 : a.story > b.story ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0))
    .map((entry) => ({ ...entry }));
  return { result, diagnostics: { degradations } };
}

/** Run `fn` (sync or async) with fallbacks attributed to `story`. */
export function inDegradationStory<T>(story: string, fn: () => T): T {
  const open = scopeStorage?.getStore();
  if (!scopeStorage || !open) return fn();
  return scopeStorage.run({ log: open.log, story }, fn);
}

/** Record one fallback in the current story, or in `story` when given. */
export function recordDegradation(kind: ComparisonDegradationKind, story?: string): void {
  const open = scopeStorage?.getStore();
  if (!open) return;
  const target = story ?? open.story;
  const key = `${target}\u0000${kind}`;
  const entry = open.log.get(key);
  if (entry) entry.count += 1;
  else open.log.set(key, { kind, story: target, count: 1 });
}

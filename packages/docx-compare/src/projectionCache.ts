/**
 * Accept/Reject projections memoized within one comparison
 * (production-hardening plan Step 4.1: "projection memoization only over
 * immutable input snapshots, keyed by content and projection policy").
 *
 * A comparison projects the same document text several times (the output
 * document was accepted three times and rejected three times by separate
 * checks). A projection is a pure function of its input string, and strings
 * are immutable, so the result is cached under the projection kind and the
 * exact input text. Nothing mutable is cached or shared: every caller still
 * parses the string it gets back.
 *
 * The cache lives in an async-context scope opened at the comparison
 * boundary, so it is dropped when the comparison ends and concurrent
 * comparisons never share it. Without a scope (direct use of the
 * projections, or no async context) nothing is cached.
 */

import { countOperation } from '@usejunior/docx-core';

type ProjectionKind = 'accept' | 'reject';
type Cache = Map<string, string>;

interface AsyncScope<S> {
  run<T>(store: S, fn: () => T): T;
  getStore(): S | undefined;
}

const scope: AsyncScope<Record<ProjectionKind, Cache>> | undefined = (() => {
  const getBuiltinModule = (globalThis as {
    process?: { getBuiltinModule?: (id: string) => unknown };
  }).process?.getBuiltinModule;
  if (typeof getBuiltinModule !== 'function') return undefined;
  const hooks = getBuiltinModule('node:async_hooks') as {
    AsyncLocalStorage?: new () => AsyncScope<Record<ProjectionKind, Cache>>;
  } | undefined;
  return hooks?.AsyncLocalStorage ? new hooks.AsyncLocalStorage() : undefined;
})();

/** Run `fn` with a fresh projection cache, or reuse the enclosing one. */
export function withProjectionCache<T>(fn: () => Promise<T>): Promise<T> {
  if (!scope || scope.getStore()) return fn();
  return scope.run({ accept: new Map(), reject: new Map() }, fn);
}

/** The projection of `xml`, from the current comparison's cache when present. */
export function cachedProjection(kind: ProjectionKind, xml: string, project: (xml: string) => string): string {
  const cache = scope?.getStore()?.[kind];
  if (!cache) return project(xml);
  const hit = cache.get(xml);
  if (hit !== undefined) {
    countOperation(`projection.${kind}.cached`);
    return hit;
  }
  const projected = project(xml);
  cache.set(xml, projected);
  return projected;
}

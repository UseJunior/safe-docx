/**
 * Deterministic operation counters for scaling measurements.
 *
 * Wall time varies with the host; the number of DP cells an aligner
 * allocates, projections computed and archives loaded does not. The scaling
 * harness (packages/docx-compare/scripts/scaling-harness.mjs) turns counting
 * on around one comparison and records the snapshot, so a complexity
 * regression shows as a changed count on any machine, and a cap that fires is
 * recorded by name.
 *
 * Counting is off by default and costs one boolean check per call site when
 * off. The registry is module-global: one counting window at a time per
 * process (the harness runs one case per child process).
 */

let active: Map<string, number> | undefined;

/** Add `amount` to counter `name` while a counting window is open. */
export function countOperation(name: string, amount = 1): void {
  if (!active) return;
  active.set(name, (active.get(name) ?? 0) + amount);
}

/** Open a counting window, discarding any counts from an earlier one. */
export function startOperationCounting(): void {
  active = new Map();
}

/** Close the counting window and return its counts, sorted by name. */
export function stopOperationCounting(): Record<string, number> {
  const counts = active ?? new Map<string, number>();
  active = undefined;
  return Object.fromEntries([...counts.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** True while a counting window is open. */
export function isCountingOperations(): boolean {
  return active !== undefined;
}

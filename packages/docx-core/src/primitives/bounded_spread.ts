/**
 * Array helpers that never pass an array as call arguments.
 *
 * Spreading an array into a call (`target.push(...items)`,
 * `Math.max(...items)`) puts every element on the call stack; V8 throws
 * `RangeError: Maximum call stack size exceeded` somewhere between 100,000
 * and 200,000 of them. Arrays the comparison engine builds from a document
 * (paragraphs, runs, bookmark ids, issues) can be that large, so it uses
 * these loops instead.
 */

/** Append every item to `target`, in order. Returns `target`. */
export function appendAll<T>(target: T[], items: Iterable<T>): T[] {
  for (const item of items) target.push(item);
  return target;
}

/** The largest of `floor` and every value: `Math.max` over an iterable. */
export function maxOf(floor: number, values: Iterable<number>): number {
  let max = floor;
  for (const value of values) {
    if (Number.isNaN(value)) return Number.NaN;
    if (value > max) max = value;
  }
  return max;
}

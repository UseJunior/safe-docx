/**
 * Order two strings by UTF-16 code unit, the order `Array.prototype.sort`
 * uses by default.
 *
 * `localeCompare` follows ICU collation: it is not code-unit order (`'a'`
 * sorts before `'B'`), it reports canonically equivalent strings (NFC and NFD
 * `é`) as equal, and its tables can change between Node builds. A sort that
 * decides processing order or a canonical signature must give the same order
 * everywhere, so it uses this instead.
 */
export function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

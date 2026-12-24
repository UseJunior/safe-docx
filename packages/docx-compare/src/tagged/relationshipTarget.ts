/**
 * Whether a relationship leads to another part of the package. An external
 * address does not, and neither does `Target="#name"`: that is a bookmark in
 * the same document, not a path, so there is no part to resolve, compare or
 * copy (#2079). Callers take such a target as it is written.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 */
export function leadsToPackagePart(target: string, targetMode: string | null): boolean {
  return targetMode !== 'External' && !target.startsWith('#');
}

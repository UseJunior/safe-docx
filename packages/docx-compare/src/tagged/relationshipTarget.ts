/**
 * Whether a relationship leads to another part of the package. An external
 * address does not, and neither does `Target="#name"`: that is a bookmark in
 * the same document, not a path, so there is no part to resolve, compare or
 * copy (#2079). Callers take such a target as it is written.
 *
 * Programs write such targets although the standard asks an internal target to
 * refer to a part.
 *
 * @conformance-gap ECMA-376 edition 5, Part 2 § 6.5.3.4 — an internal target that starts with "#" is read as a bookmark name instead of being refused
 */
export function leadsToPackagePart(target: string, targetMode: string | null): boolean {
  return targetMode !== 'External' && !target.startsWith('#');
}

/**
 * Choose, for one serialization or measurement, a private attribute name for
 * each base in `bases`: the base itself, or the base with the first numeric
 * suffix (`base-1`, `base-2`, ...) that no element of `roots` carries. One
 * walk of the trees serves every base. Precondition: every element later read
 * for these names is an element of `roots`, a descendant of one, a clone of
 * one, or an element the caller creates. Under that precondition an attribute
 * an input already carries is never read as one of the comparator's own
 * marks; it stays an unknown attribute like any other (#1953). A tree built by
 * `composeTaggedStories` (in `taggedTreeSerializer.ts`) breaks it for a
 * serialization. For inputs that carry none of these names, each chosen name
 * is its base.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1953
 */
export function unusedPrivateAttributeNames<const Base extends string>(
  roots: readonly Element[],
  bases: readonly Base[],
): Record<Base, string> {
  const taken = new Set<string>();
  for (const root of roots) {
    for (const element of [root, ...Array.from(root.getElementsByTagName('*'))]) {
      for (const attribute of Array.from(element.attributes)) {
        if (bases.some((base) => attribute.name.startsWith(base))) taken.add(attribute.name);
      }
    }
  }
  const chosen = {} as Record<Base, string>;
  for (const base of bases) {
    for (let suffix = 0; ; suffix += 1) {
      const name = suffix === 0 ? base : `${base}-${suffix}`;
      if (taken.has(name)) continue;
      taken.add(name);
      chosen[base] = name;
      break;
    }
  }
  return chosen;
}

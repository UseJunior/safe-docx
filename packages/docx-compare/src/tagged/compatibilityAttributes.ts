/**
 * How two parts' markup-compatibility attributes are compared: by the
 * namespaces their prefixes name, and `mc:Ignorable` by those in use only.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1977
 * @see https://github.com/UseJunior/safe-docx/issues/1984
 */

import { compareCodeUnits } from '@usejunior/docx-core';
import { MC_NAMESPACE } from '../markupCompatibility.js';
import { isParagraphSessionId } from './wordSaveMarkers.js';

const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/';


/** The tokens of a whitespace-separated prefix list such as `mc:Ignorable` or `Requires`. */
export const prefixListTokens = (value: string): string[] => value.trim().split(/\s+/u).filter(Boolean);

/** `root` and every element in it. */
export const elementsOf = (root: Element): Element[] => [root, ...Array.from(root.getElementsByTagName('*'))];

/**
 * A markup-compatibility attribute (Requires, Ignorable, ProcessContent,
 * MustUnderstand, ...) names namespaces by prefix, so its value is compared
 * with each prefix resolved: rebinding a prefix changes which mc:Choice Word
 * selects even when no other character differs (Codex round 15).
 */
export function isPrefixListAttribute(element: Element, attribute: Attr): boolean {
  if (attribute.namespaceURI === MC_NAMESPACE) return true;
  // mc:Choice carries Requires unqualified.
  return !attribute.namespaceURI && element.namespaceURI === MC_NAMESPACE && element.localName === 'Choice' &&
    (attribute.localName ?? attribute.name) === 'Requires';
}

/**
 * What a prefix names: the namespace it is bound to in `element`'s scope, or,
 * for a prefix bound to nothing, a marker no namespace name can equal (XML
 * cannot hold U+0000).
 */
function boundNamespace(element: Element, prefix: string): string {
  return element.lookupNamespaceURI(prefix) || `\u0000unbound\u0000${prefix}`;
}

/**
 * A prefix list (`Requires`, `mc:Ignorable`, `mc:ProcessContent`,
 * `mc:MustUnderstand`, ...) as the set of namespaces, or namespace-qualified
 * names, it names in `element`'s scope. A prefix is only a local name for a
 * namespace, and every one of these lists is read as a set (Part 3 §7.2 to
 * §7.4, §7.6 and §9.3), so the prefix chosen, order and repetition do not
 * count; a prefix bound to another namespace, or to none, does.
 */
export function resolvedPrefixList(element: Element, value: string): string {
  const names = new Set(prefixListTokens(value).map((token) => {
    const [prefix = '', ...rest] = token.split(':');
    return `{${boundNamespace(element, prefix)}}${rest.join(':')}`;
  }));
  return [...names].sort(compareCodeUnits).join(' ');
}

/**
 * The namespaces that `elements` use in an element or attribute name.
 * `w14:paraId` and `w14:textId` are left out, as they are from story
 * identity: Word rewrites them on every save. A caller that carries them into
 * a part, where they need their namespace covered, counts them with
 * `paragraphSessionIds`.
 */
export function namespacesInUse(
  elements: Iterable<Element>,
  { paragraphSessionIds = false }: { paragraphSessionIds?: boolean } = {},
): Set<string> {
  const namespaces = new Set<string>();
  for (const element of elements) {
    if (element.namespaceURI) namespaces.add(element.namespaceURI);
    for (const attribute of Array.from(element.attributes)) {
      if (attribute.namespaceURI && (paragraphSessionIds || !isParagraphSessionId(attribute))) {
        namespaces.add(attribute.namespaceURI);
      }
    }
  }
  return namespaces;
}

/**
 * A markup-compatibility attribute's value in the form two parts are compared
 * by, or undefined when the attribute says nothing about the compared markup.
 *
 * `mc:Ignorable` only declares namespaces, and declaring one affects only the
 * elements and attributes in it (Part 3 §7.2 and §9.2). Each release of Word
 * lists every extension namespace it knows, used or not, so the attribute is
 * compared as the set of namespaces it declares among those `inUse`: order,
 * repetition and the prefix chosen do not count. A prefix bound to nothing
 * is non-conformant (Part 3 §7.2) and always counts. Every other attribute
 * keeps its whole value.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1977
 */
export function comparableCompatibilityValue(
  element: Element,
  attribute: Attr,
  inUse: ReadonlySet<string>,
): string | undefined {
  if (attribute.namespaceURI !== MC_NAMESPACE || attribute.localName !== 'Ignorable') {
    return resolvedPrefixList(element, attribute.value);
  }
  const declared = prefixListTokens(attribute.value)
    .filter((prefix) => { const uri = element.lookupNamespaceURI(prefix); return !uri || inUse.has(uri); });
  return declared.length > 0 ? resolvedPrefixList(element, declared.join(' ')) : undefined;
}

/**
 * Declares on each element of `original` that carries a prefix list every
 * prefix the list names whose binding `revisedRoot` does not share.
 *
 * Comparison writes the original's deleted content into the revised part, so
 * a prefix there is read by the revised part's declarations. Element and
 * attribute names keep their namespace when written, but a prefix inside an
 * attribute value does not: an `mc:Choice` whose `Requires="feat"` relied on
 * the original root binding `feat` to w14 would, under the revised root,
 * require another namespace, and Reject All would show the Fallback. The
 * declaration added here travels with the element and changes nothing it
 * reads as.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1980
 */
export function declarePrefixListBindings(original: Element, revisedRoot: Element): void {
  for (const element of elementsOf(original)) {
    for (const attribute of Array.from(element.attributes)) {
      if (!isPrefixListAttribute(element, attribute)) continue;
      for (const token of prefixListTokens(attribute.value)) {
        const prefix = token.split(':')[0]!;
        const namespace = prefix ? element.lookupNamespaceURI(prefix) : null;
        if (namespace && namespace !== revisedRoot.lookupNamespaceURI(prefix)) {
          element.setAttributeNS(XMLNS_NAMESPACE, `xmlns:${prefix}`, namespace);
        }
      }
    }
  }
}

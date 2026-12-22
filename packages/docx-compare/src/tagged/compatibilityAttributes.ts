/**
 * How two parts' markup-compatibility attributes are compared: by the
 * namespaces their prefixes name, and `mc:Ignorable` by those in use only.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1977
 * @see https://github.com/UseJunior/safe-docx/issues/1984
 */

import { MC_NAMESPACE } from '../markupCompatibility.js';
import { isParagraphSessionId } from './wordSaveMarkers.js';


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

const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';

/**
 * A copy of `root` in which every markup-compatibility list (an `mc:Choice`'s
 * `Requires`, `mc:Ignorable`, `mc:ProcessContent`, `mc:MustUnderstand`)
 * names the namespaces its prefixes are bound to in `root`'s scope, as a
 * sorted set, or null when one names a prefix bound to nothing.
 *
 * A reader shows an `mc:Choice` only when it understands the namespaces its
 * prefixes are bound to, and reads each list as a set (Part 3 §7.2 to §7.4,
 * §7.6, §9.3). Two notes whose lists are written alike can therefore show
 * different content, and two that spell a namespace with other prefixes show
 * the same. A note signature, which leaves declarations out, reads this copy
 * instead (#1980). The prefixes are looked up on `root` itself, so it must sit
 * in its part; on a detached copy a prefix its part root binds reads as bound
 * to nothing, and the caller then compares in full. The `xml` prefix is
 * always bound (Namespaces in XML §3), though a DOM lookup finds it only when
 * a document declares it.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1980
 */
export function withPrefixListsResolved(root: Element): Element | null {
  const copy = root.cloneNode(true) as Element;
  const originals = elementsOf(root);
  const copies = elementsOf(copy);
  for (let index = 0; index < originals.length; index++) {
    const element = originals[index]!;
    for (const attribute of Array.from(element.attributes)) {
      if (!isPrefixListAttribute(element, attribute)) continue;
      const names = new Set<string>();
      for (const token of prefixListTokens(attribute.value)) {
        const [prefix = '', ...rest] = token.split(':');
        const namespace = prefix === 'xml' ? XML_NAMESPACE : element.lookupNamespaceURI(prefix);
        if (!namespace) return null;
        names.add(`{${namespace}}${rest.join(':')}`);
      }
      copies[index]!.setAttributeNS(attribute.namespaceURI, attribute.name, [...names].sort().join(' '));
    }
  }
  return copy;
}

function resolvedMarkupCompatibilityValue(element: Element, value: string): string {
  return prefixListTokens(value).map((token) => {
    const [prefix = '', ...rest] = token.split(':');
    const uri = element.lookupNamespaceURI(prefix) ?? `unbound:${prefix}`;
    return rest.length > 0 ? `{${uri}}${rest.join(':')}` : `{${uri}}`;
  }).join(' ');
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
    return resolvedMarkupCompatibilityValue(element, attribute.value);
  }
  const declared = new Set<string>();
  for (const prefix of prefixListTokens(attribute.value)) {
    const uri = element.lookupNamespaceURI(prefix);
    if (!uri) declared.add(`{unbound:${prefix}}`);
    else if (inUse.has(uri)) declared.add(`{${uri}}`);
  }
  return declared.size > 0 ? [...declared].sort().join(' ') : undefined;
}

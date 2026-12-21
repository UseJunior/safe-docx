/**
 * How two parts' markup-compatibility attributes are compared: by the
 * namespaces their prefixes name, and `mc:Ignorable` by those in use only.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1977
 * @see https://github.com/UseJunior/safe-docx/issues/1984
 */

import { MC_NAMESPACE } from '../markupCompatibility.js';

const WORD_2010_NS = 'http://schemas.microsoft.com/office/word/2010/wordml';

/** The tokens of a whitespace-separated prefix list such as `mc:Ignorable` or `Requires`. */
export const prefixListTokens = (value: string): string[] => value.trim().split(/\s+/u).filter(Boolean);

/** `root` and every element in it. */
export const elementsOf = (root: Element): Element[] => [root, ...Array.from(root.getElementsByTagName('*'))];

/** `w14:paraId` and `w14:textId`: ids Word assigns to a paragraph per save, not content. */
export function isParagraphSessionId(attribute: Attr): boolean {
  const name = attribute.localName ?? attribute.name;
  return attribute.namespaceURI === WORD_2010_NS && (name === 'paraId' || name === 'textId');
}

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

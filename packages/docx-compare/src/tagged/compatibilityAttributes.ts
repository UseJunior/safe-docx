/**
 * How two parts' markup-compatibility attributes are compared: by the
 * namespaces their prefixes name, and `mc:Ignorable` by those in use only.
 * Also how content copied under another root keeps the namespaces that its
 * markup-compatibility attributes name.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1977
 * @see https://github.com/UseJunior/safe-docx/issues/1984
 * @see https://github.com/UseJunior/safe-docx/issues/1994
 */

import { OOXML } from '@usejunior/docx-core';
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
const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/';

/** The prefixes that the markup-compatibility lists of `element` name. */
function namedPrefixes(element: Element): string[] {
  return Array.from(element.attributes)
    .filter((attribute) => isPrefixListAttribute(element, attribute))
    .flatMap((attribute) => prefixListTokens(attribute.value).map((token) => token.split(':')[0]!));
}

function holdsPrefixList(element: Element): boolean {
  for (let index = 0; index < element.attributes.length; index++) {
    if (isPrefixListAttribute(element, element.attributes.item(index)!)) return true;
  }
  return false;
}

/**
 * The elements holding a markup-compatibility list among `root` and those in
 * it, in document order. It runs for every copy taken from a part that holds
 * a list, so it walks the tree without building a list of every element.
 */
function listHolders(root: Element): Element[] {
  const holders: Element[] = [];
  const visit = (element: Element): void => {
    if (holdsPrefixList(element)) holders.push(element);
    for (let child = element.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1) visit(child as Element);
    }
  };
  visit(root);
  return holders;
}

/** Per parsed part: whether an element below its root holds a markup-compatibility list. */
const holdsListBelowRoot = new WeakMap<Node, boolean>();

/**
 * Whether `element` or an element in it may hold a markup-compatibility list.
 * For a part that holds none below its root, one look answers every copy
 * taken from it. The answer is kept only for a parsed part, whose lists do
 * not change while a story is written from it: a copy under construction
 * gains content, so it is always searched.
 */
function mayHoldPrefixList(element: Element): boolean {
  let top: Node = element;
  while (top.parentNode) top = top.parentNode;
  if (top.nodeType !== 9) return true;
  let holds = holdsListBelowRoot.get(top);
  if (holds === undefined) {
    const root = (top as Document).documentElement;
    holds = root !== null && listHolders(root).some((holder) => holder !== root);
    holdsListBelowRoot.set(top, holds);
  }
  return holds;
}

/**
 * For an element copied out of its part: the namespace of each prefix its
 * markup-compatibility lists name, as bound where its source stood.
 */
const sourceBindings = new WeakMap<Element, Map<string, string>>();

/**
 * Remember, for `copy` (a copy of `source` and its content), the namespaces
 * that its markup-compatibility lists name where `source` stands. A copy
 * leaves the declarations above `source` behind. A serializer declares the
 * prefixes of element and attribute names where a copy lands, but a list
 * holds its prefixes in an attribute value, where no serializer looks.
 * `declareNamedPrefixes` writes the declarations once the copy is in place.
 * A prefix `source` binds to nothing is not remembered: there is no binding
 * to carry. The `xml` prefix is always bound (Namespaces in XML §3).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1994
 */
export function rememberNamedPrefixes(source: Element, copy: Element): void {
  if (!mayHoldPrefixList(source)) return;
  const sources = listHolders(source);
  if (sources.length === 0) return;
  const copies = listHolders(copy);
  // A copy that left a list holder out no longer pairs with its source.
  if (copies.length !== sources.length) return;
  sources.forEach((from, index) => {
    // `source` may itself be a copy: its remembered bindings come along.
    const remembered = sourceBindings.get(from);
    const bindings = new Map<string, string>();
    for (const prefix of namedPrefixes(from)) {
      if (prefix === 'xml') continue;
      const namespace = remembered?.get(prefix) ?? from.lookupNamespaceURI(prefix);
      if (namespace) bindings.set(prefix, namespace);
    }
    if (bindings.size > 0) sourceBindings.set(copies[index]!, bindings);
  });
}

/**
 * Declare, on each copy in `root` that `rememberNamedPrefixes` recorded, the
 * prefixes its markup-compatibility lists name, wherever `root` binds one
 * to nothing or to another namespace than the copy's source did. A prefix
 * `root` already binds alike gets no declaration, so content copied between
 * parts that agree is written as it was.
 *
 * Every prefix in such a list must be bound to an in-scope namespace:
 * `mc:Ignorable` (Part 3 §7.2), `mc:ProcessContent` (§7.3) and
 * `mc:MustUnderstand` (§7.4). The `Requires` of an `mc:Choice` follows the
 * rules of `mc:MustUnderstand` (§7.6, note). Word reports a part whose
 * `Requires` names an unbound prefix as unreadable.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1994
 */
export function declareNamedPrefixes(root: Element): void {
  for (const element of elementsOf(root)) {
    for (const [prefix, namespace] of sourceBindings.get(element) ?? []) {
      if (element.lookupNamespaceURI(prefix) !== namespace) {
        element.setAttributeNS(XMLNS_NAMESPACE, `xmlns:${prefix}`, namespace);
      }
    }
  }
}

/** The elements whose own `xml:space` a note signature reads (`readingSignature`). */
const TEXT_ELEMENTS = new Set(['t', 'delText', 'instrText', 'delInstrText']);

const setsWhiteSpaceBeyondText = (element: Element): boolean =>
  element.hasAttributeNS(XML_NAMESPACE, 'space') &&
  !(element.namespaceURI === OOXML.W_NS && TEXT_ELEMENTS.has(element.localName));

/**
 * A copy of a note `root` whose signature reads as the note does where it
 * sits, or null when a signature cannot tell that, so the caller compares the
 * notes as written. A signature leaves declarations out and reads
 * `xml:space` only on a text element, so two things in scope would escape it:
 *
 * - Markup-compatibility lists (an `mc:Choice`'s `Requires`, `mc:Ignorable`,
 *   `mc:ProcessContent`, `mc:MustUnderstand`). A reader shows an `mc:Choice`
 *   only when it understands the namespaces its prefixes are bound to, and
 *   reads each list as a set (Part 3 §7.2 to §7.4, §7.6, §9.3), so two notes
 *   whose lists are written alike can show different content, and two that
 *   spell a namespace with other prefixes show the same. In the copy each list
 *   names those namespaces as a sorted set; null when one names a prefix bound
 *   to nothing. The prefixes are looked up on `root` itself, so it must sit in
 *   its part; on a detached copy a prefix its part root binds reads as bound
 *   to nothing. The `xml` prefix is always bound (Namespaces in XML §3),
 *   though a DOM lookup finds it only when a document declares it.
 * - White-space handling set above a text element. `xml:space` applies to an
 *   element's content and is inherited (XML 1.0 §2.10), so a `preserve` on a
 *   paragraph, an `mc:Fallback` or the notes part root decides whether a
 *   space in a run shows. Null when an element in the note other than a text
 *   element, or an ancestor of the note in its part, carries it; a detached
 *   copy has no ancestors to check.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1980
 */
export function scopeIndependentNoteCopy(root: Element): Element | null {
  for (let node = root.parentNode; node && node.nodeType === 1; node = node.parentNode) {
    if ((node as Element).hasAttributeNS(XML_NAMESPACE, 'space')) return null;
  }
  const copy = root.cloneNode(true) as Element;
  const originals = elementsOf(root);
  const copies = elementsOf(copy);
  for (let index = 0; index < originals.length; index++) {
    const element = originals[index]!;
    if (setsWhiteSpaceBeyondText(element)) return null;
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

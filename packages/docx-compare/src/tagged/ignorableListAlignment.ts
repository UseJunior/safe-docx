/**
 * Give an original header or footer the `mc:Ignorable` list of the revised
 * part shown in the same place, when the two lists differ only by namespaces
 * neither part uses.
 *
 * Each release of Word writes every extension namespace it knows into a
 * part's root `mc:Ignorable`, so a document saved by a newer Word differs
 * from its original in every header and footer. The redline is built on the
 * revised part, and the checks that decide whether two stories can be
 * compared, and whether Reject All gives the original back, read the part
 * root as written. Without this step they refuse a story over a list that
 * changes nothing a reader sees: the edit is left untracked, or, where the
 * part holds a text box, the whole comparison is refused.
 *
 * Only the original's list is rewritten, so the published part keeps the
 * revised document's own root. The lists are left as they are when they
 * differ for a namespace either part uses (`comparableCompatibilityValue`),
 * and when the original's content names a prefix (`mc:Choice Requires="wps"`)
 * that the revised root does not bind alike: carried into the redline as a
 * deletion, that content would name an unbound prefix, which Word refuses.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1984
 */

import { parseXml, type DocxArchive } from '@usejunior/docx-core';
import { XMLSerializer } from '@xmldom/xmldom';
import { MC_NAMESPACE } from '../markupCompatibility.js';
import {
  comparableCompatibilityValue,
  elementsOf,
  isPrefixListAttribute,
  namespacesInUse,
  prefixListTokens,
} from './compatibilityAttributes.js';

const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';

/** Whether `element` or an ancestor below `root` declares `prefix`, so the declaration travels with the content. */
function declaresBelowRoot(element: Element, root: Element, prefix: string): boolean {
  for (let current = element; current !== root; current = current.parentNode as Element) {
    if (current.hasAttributeNS(XMLNS_NS, prefix)) return true;
  }
  return false;
}

const ignorableOf = (root: Element): Attr | null => root.getAttributeNodeNS(MC_NAMESPACE, 'Ignorable');

/** Whether every prefix the original's content names means the same under the revised root. */
function namedPrefixesHold(original: Element, revised: Element): boolean {
  return elementsOf(original).every((element) => Array.from(element.attributes).every((attribute) =>
    attribute === ignorableOf(original) || !isPrefixListAttribute(element, attribute) ||
    prefixListTokens(attribute.value).every((token) => {
      const prefix = token.split(':')[0]!;
      return revised.lookupNamespaceURI(prefix) === element.lookupNamespaceURI(prefix) ||
        declaresBelowRoot(element, original, prefix);
    })));
}

/** Whether the original part reads the same under the revised part's `mc:Ignorable` as under its own. */
function readsTheSame(original: Element, revised: Element): boolean {
  // The redline carries both parts' content, paragraph ids included, under
  // the revised root, so a namespace either part uses anywhere counts.
  const inUse = namespacesInUse([...elementsOf(original), ...elementsOf(revised)], { paragraphSessionIds: true });
  const declared = (root: Element): string | undefined => {
    const attribute = ignorableOf(root);
    return attribute ? comparableCompatibilityValue(root, attribute, inUse) : undefined;
  };
  return declared(original) === declared(revised) && namedPrefixesHold(original, revised);
}

/** Write `revised`'s `mc:Ignorable` on `original`; false when a prefix it needs is bound to something else there. */
function takeList(original: Element, revised: Element): boolean {
  const list = ignorableOf(revised);
  const missing = new Map<string, string>();
  for (const prefix of list ? [list.prefix!, ...prefixListTokens(list.value)] : []) {
    const uri = revised.lookupNamespaceURI(prefix);
    const held = original.lookupNamespaceURI(prefix);
    if (!uri || uri === held) continue;
    if (held) return false;
    missing.set(prefix, uri);
  }
  original.removeAttributeNS(MC_NAMESPACE, 'Ignorable');
  for (const [prefix, uri] of missing) original.setAttributeNS(XMLNS_NS, `xmlns:${prefix}`, uri);
  if (list) original.setAttributeNS(MC_NAMESPACE, list.name, list.value);
  return true;
}

/**
 * Align the list of each original part in `shown` with the revised parts it
 * is shown opposite, in the original's archive. Returns the parts rewritten.
 * Where one part is shown opposite several, it must read the same as each. If
 * their lists differ from each other it takes the first one's, so that at least
 * that story compares; a story opposite another list is reported, as it would
 * be with no list taken. A part that already has the list of one of them keeps
 * it.
 */
export async function alignIgnorableLists(
  original: DocxArchive,
  revised: DocxArchive,
  shown: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<Set<string>> {
  const respelled = new Set<string>();
  for (const [originalPath, revisedPaths] of shown) {
    const originalXml = await original.getFile(originalPath);
    const revisedXmls = (await Promise.all([...revisedPaths].map((path) => revised.getFile(path))))
      .filter((xml): xml is string => xml !== null);
    if (originalXml === null || revisedXmls.every((xml) => xml === originalXml)) continue;
    const document = parseXml(originalXml);
    const root = document.documentElement!;
    const opposite = revisedXmls.map((xml) => parseXml(xml).documentElement!);
    const lists = new Set(opposite.map((each) => ignorableOf(each)?.value));
    if (lists.has(ignorableOf(root)?.value)) continue;
    if (!opposite.every((each) => readsTheSame(root, each)) || !takeList(root, opposite[0]!)) continue;
    original.setFile(originalPath, new XMLSerializer().serializeToString(document));
    respelled.add(originalPath);
  }
  return respelled;
}

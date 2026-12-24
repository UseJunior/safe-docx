import { SafeDocxError } from './errors.js';
import { OOXML } from './namespaces.js';

/** Word 2013 writes the binding of a rich-text control in this namespace. */
const W15_NS = 'http://schemas.microsoft.com/office/word/2012/wordml';

function childElement(parent: Element, namespaces: readonly string[], localName: string): Element | null {
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    if (node.nodeType !== 1) continue;
    const element = node as Element;
    if (element.localName === localName && namespaces.includes(element.namespaceURI ?? '')) return element;
  }
  return null;
}

function wordValue(element: Element | null, name: string): string | null {
  return element?.getAttributeNS(OOXML.W_NS, name) || element?.getAttribute(`w:${name}`) || null;
}

/** The binding that fills the control's text, or null. A repeating section binds its number of items instead. */
export function dataBindingOf(properties: Element): Element | null {
  if (childElement(properties, [W15_NS], 'repeatingSection')) return null;
  return childElement(properties, [OOXML.W_NS, W15_NS], 'dataBinding');
}

/**
 * The properties and binding of the nearest enclosing control whose text Word
 * takes from custom XML, or null.
 *
 * Word takes the text of such a control from the bound custom XML each time
 * it opens the document. Text written only to the control, tracked or not, is
 * not shown and is overwritten on the next save. Every enclosing control
 * counts, because an outer binding replaces the inner content too.
 *
 * Checked in Word for Mac (2026-12-23):
 * - A binding on a rich-text control replaces its text as well, although the
 *   standard says to ignore it there.
 * - A repeating section binds its number of items. Word keeps text that sits
 *   directly in an item, so that binding does not count.
 * - Word keeps a formatting change, also when it is tracked as a deletion and
 *   an insertion of the same text.
 * - Word keeps the control's text when the binding finds no value. Such a
 *   control is still returned, because this check does not evaluate the XPath.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.6
 * @see #1810
 */
function findDataBoundControl(container: Node | null): { properties: Element; binding: Element } | null {
  for (let node = container; node; node = node.parentNode) {
    if (node.nodeType !== 1) continue;
    const control = node as Element;
    if (control.namespaceURI !== OOXML.W_NS || control.localName !== 'sdt') continue;
    const properties = childElement(control, [OOXML.W_NS], 'sdtPr');
    const binding = properties && dataBindingOf(properties);
    if (properties && binding) return { properties, binding };
  }
  return null;
}

/**
 * Whether `next` is the run right after the data-bound control that holds
 * `run`, in the same container. Only empty markers, such as bookmarks, may
 * stand between them. A field marker, a note reference or an image there has
 * content, and a run in a hyperlink is in another container: text meant to
 * follow the control would land in the wrong place.
 */
export function isRunDirectlyAfterDataBoundControl(run: Element, next: Element): boolean {
  if (!findDataBoundControl(run.parentNode) || findDataBoundControl(next.parentNode)) return false;
  let control: Node | null = run;
  while (control && control.parentNode !== next.parentNode) control = control.parentNode;
  let between = control?.nextSibling ?? null;
  while (between && between !== next && !between.firstChild) between = between.nextSibling;
  return between === next;
}

/** Refuse an edit whose text would land in `container`, inside a data-bound content control. */
export function assertOutsideDataBoundControl(container: Node | null): void {
  const bound = findDataBoundControl(container);
  if (!bound) return;
  const { properties, binding } = bound;
  const alias = wordValue(childElement(properties, [OOXML.W_NS], 'alias'), 'val');
  const tag = wordValue(childElement(properties, [OOXML.W_NS], 'tag'), 'val');
  const names = [alias && `alias "${alias}"`, tag && `tag "${tag}"`].filter(Boolean).join(', ');
  throw new SafeDocxError(
    'DATA_BOUND_CONTENT_CONTROL',
    `The edit would change text inside a data-bound content control (${names || 'no alias or tag'}), `
      + `bound to ${wordValue(binding, 'xpath') ?? 'custom XML'}. `
      + 'Word replaces this text with the bound value when it opens the document.',
    'Edit text outside the control, or change the value in the source the control is bound to.',
  );
}

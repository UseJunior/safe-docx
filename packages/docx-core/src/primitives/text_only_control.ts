import { dataBindingOf } from './bound_content_control.js';
import { SafeDocxError } from './errors.js';
import { OOXML, W } from './namespaces.js';
import { getAttributeSafe, getFirstChild } from './xml-helpers.js';

const TEXT_ONLY_TYPES = ['text', 'date', 'comboBox', 'dropDownList'] as const;

/**
 * Whether Word accepts only plain text in this content control.
 *
 * Checked in Word for Mac (2026-12-23): a comment or footnote reference inside
 * a plain-text, date, combo box, drop-down list or data-bound control makes
 * Word report the file as unreadable. If only the end of a comment's range is
 * inside, the file opens, but Word moves the reference inside when it saves,
 * and the saved file is unreadable. Rich-text, group, citation, check box and
 * building block controls, and items of a repeating section, accept both.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.44
 * @see https://github.com/UseJunior/safe-docx/issues/2044
 */
function isTextOnlyControl(node: Node): node is Element {
  if (node.nodeType !== 1) return false;
  const control = node as Element;
  if (control.namespaceURI !== OOXML.W_NS || control.localName !== 'sdt') return false;
  const properties = getFirstChild(control, OOXML.W_NS, 'sdtPr');
  if (!properties) return false;
  return TEXT_ONLY_TYPES.some((type) => getFirstChild(properties, OOXML.W_NS, type) !== null)
    || dataBindingOf(properties) !== null;
}

/**
 * The outermost text-only control around `node` within its paragraph, or null.
 * A reference beside this control is outside every text-only control that the
 * paragraph holds.
 */
export function findTextOnlyControlInParagraph(node: Node): Element | null {
  let outermost: Element | null = null;
  for (let parent = node.parentNode; parent; parent = parent.parentNode) {
    if (parent.nodeType === 1 && (parent as Element).namespaceURI === OOXML.W_NS && (parent as Element).localName === W.p) break;
    if (isTextOnlyControl(parent)) outermost = parent;
  }
  return outermost;
}

/** Refuse a reference in a paragraph, table cell or row that a text-only control wraps. */
export function assertParagraphAcceptsReference(paragraph: Element): void {
  for (let parent = paragraph.parentNode; parent; parent = parent.parentNode) {
    if (isTextOnlyControl(parent)) refuseReference(parent, 'The whole paragraph is inside this control.');
  }
}

export function refuseReference(control: Element, reason: string): never {
  const properties = getFirstChild(control, OOXML.W_NS, 'sdtPr')!;
  const names = ['alias', 'tag'].flatMap((name) => {
    const element = getFirstChild(properties, OOXML.W_NS, name);
    const value = element && getAttributeSafe(element, OOXML.W_NS, 'val', 'w');
    return value ? [`${name} "${value}"`] : [];
  });
  throw new SafeDocxError(
    'UNSUPPORTED_EDIT',
    `A comment or footnote cannot be placed inside a content control that holds only text (${names.join(', ') || 'no alias or tag'}). `
      + `${reason} Word would report the file as unreadable.`,
    'Place the comment or footnote on text outside the control.',
  );
}

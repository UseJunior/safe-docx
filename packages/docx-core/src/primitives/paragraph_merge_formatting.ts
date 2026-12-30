import { OOXML } from './namespaces.js';

const W = OOXML.W_NS;
const children = (node: Element): Element[] => Array.from(node.childNodes)
  .filter((child): child is Element => child.nodeType === 1);
const properties = (paragraph: Element): Element | undefined => children(paragraph)
  .find(child => child.namespaceURI === W && child.localName === 'pPr');

/** Remove vacated mark-property containers after selected revision resolution.
 * This is an implementation cleanup policy, not a normative requirement.
 * @internal
 * @see https://github.com/UseJunior/safe-docx/issues/982
 */
export function removeEmptyParagraphMarkProperties(paragraph: Element): void {
  const pPr = properties(paragraph);
  if (!pPr) return;
  const rPr = children(pPr).find(child => child.namespaceURI === W && child.localName === 'rPr');
  const vacated = (element: Element): boolean => element.attributes.length === 0 &&
    Array.from(element.childNodes).every(node => node.nodeType === 3 && !node.nodeValue?.trim());
  if (rPr && vacated(rPr)) pPr.removeChild(rPr);
  if (vacated(pPr)) paragraph.removeChild(pPr);
}

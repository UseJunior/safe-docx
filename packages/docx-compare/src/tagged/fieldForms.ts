/**
 * One spelling for fields that display the same.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/2124
 */

import { OOXML, parseXml } from '@usejunior/docx-core';
import { XMLSerializer } from '@xmldom/xmldom';

const serializer = new XMLSerializer();

function directChildElements(element: Element): Element[] {
  return Array.from(element.childNodes).filter((child): child is Element => child.nodeType === 1);
}

function isWordElement(element: Element, localName: string): boolean {
  return element.namespaceURI === OOXML.W_NS && element.localName === localName;
}

/**
 * Replace a simple field (`w:fldSimple`) with the equivalent complex field in
 * place: begin, instruction, separate, the cached result and end, the
 * field-character runs taking the result's run properties. This is the form
 * the comparison gives a simple field it inserts or deletes, since a run
 * revision admits only run content (see `expandRevisionWrappedSimpleFields`
 * in `taggedTreeSerializer.ts`). Callers expand innermost first.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 */
export function replaceSimpleFieldWithComplexForm(field: Element): void {
  const document = field.ownerDocument!;
  const isW = (element: Element, localName: string): boolean =>
    element.namespaceURI === OOXML.W_NS && element.localName === localName;
  const content = directChildElements(field);
  const fieldData = content.find((child) => isW(child, 'fldData'));
  const result = content.filter((child) => child !== fieldData);
  const firstResultRun = result.flatMap((child) =>
    isW(child, 'r') ? [child] : Array.from(child.getElementsByTagNameNS(OOXML.W_NS, 'r')))[0];
  const resultProperties = firstResultRun
    ? directChildElements(firstResultRun).find((child) => isW(child, 'rPr'))
    : undefined;
  const controlRun = (control: Element): Element => {
    const run = document.createElementNS(OOXML.W_NS, 'w:r');
    if (resultProperties) {
      const properties = resultProperties.cloneNode(true) as Element;
      for (const change of directChildElements(properties).filter((child) => isW(child, 'rPrChange'))) {
        properties.removeChild(change);
      }
      run.appendChild(properties);
    }
    run.appendChild(control);
    return run;
  };
  const fieldCharacter = (type: 'begin' | 'separate' | 'end'): Element => {
    const control = document.createElementNS(OOXML.W_NS, 'w:fldChar');
    control.setAttributeNS(OOXML.W_NS, 'w:fldCharType', type);
    if (type === 'begin') {
      for (const flag of ['fldLock', 'dirty']) {
        const value = field.getAttributeNS(OOXML.W_NS, flag);
        if (value !== null && value !== '') control.setAttributeNS(OOXML.W_NS, `w:${flag}`, value);
      }
      if (fieldData) control.appendChild(fieldData.cloneNode(true));
    }
    return controlRun(control);
  };
  const instruction = document.createElementNS(OOXML.W_NS, 'w:instrText');
  instruction.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
  instruction.appendChild(document.createTextNode(field.getAttributeNS(OOXML.W_NS, 'instr') ?? ''));
  const parent = field.parentNode!;
  for (const item of [fieldCharacter('begin'), controlRun(instruction), fieldCharacter('separate'), ...result, fieldCharacter('end')]) {
    parent.insertBefore(item, field);
  }
  parent.removeChild(field);
}

/**
 * Write each field in the form it has when nothing but its storage differs: a
 * simple field as a complex one, and a complex field without a result without
 * its separator (#2124).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 */
export function writeFieldsInOneForm(document: Document): void {
  // Innermost first, so an outer field's result already holds complex fields.
  for (const field of Array.from(document.getElementsByTagNameNS(OOXML.W_NS, 'fldSimple')).reverse()) {
    replaceSimpleFieldWithComplexForm(field);
  }
  const typeOf = (control: Element): string => control.getAttributeNS(OOXML.W_NS, 'fldCharType') ?? '';
  for (const separator of Array.from(document.getElementsByTagNameNS(OOXML.W_NS, 'fldChar'))) {
    const run = separator.parentNode as Element | null;
    if (typeOf(separator) !== 'separate' || !run || !isWordElement(run, 'r')) continue;
    // Only the plain shape: the separator alone in its run, and the end first
    // in the next one.
    const alone = directChildElements(run).every((child) => child === separator || isWordElement(child, 'rPr'));
    const siblings = directChildElements(run.parentNode as Element);
    const next = siblings[siblings.indexOf(run) + 1];
    const first = next && isWordElement(next, 'r')
      ? directChildElements(next).find((child) => !isWordElement(child, 'rPr'))
      : undefined;
    if (alone && first && isWordElement(first, 'fldChar') && typeOf(first) === 'end') run.parentNode!.removeChild(run);
  }
}

/** `writeFieldsInOneForm` for a part's XML. */
export function withFieldsInOneForm(xml: string): string {
  if (!/fldSimple|fldChar/u.test(xml)) return xml;
  const document = parseXml(xml);
  writeFieldsInOneForm(document);
  return serializer.serializeToString(document);
}

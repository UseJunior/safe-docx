import { OOXML, getParagraphRuns } from '@usejunior/docx-core';

/**
 * An inline content control: a `w:sdt` element that is a direct child of a
 * paragraph, with the span its visible text occupies in the paragraph text.
 * Compile treats it as one opaque atom: the text around it may change, the
 * control itself (`w:sdtPr`, data binding, placeholder, content) may not.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.31
 * @see https://github.com/UseJunior/safe-docx/issues/1748
 */
export type InlineContentControl = {
  element: Element;
  start: number;
  end: number;
  text: string;
  alias?: string;
  tag?: string;
};

/**
 * The inline content controls of a paragraph, or the reason compile cannot
 * edit around them: a control nested in another inline container (a tracked
 * change, hyperlink, smart tag or custom XML element) has no edge compile can
 * place text beside without entering that container.
 */
export type ContentControlScan = {
  controls: InlineContentControl[];
  unsupported?: 'nested-content-control';
};

function isWordElement(node: Node | null | undefined, localName: string): boolean {
  return node?.nodeType === 1 && (node as Element).namespaceURI === OOXML.W_NS && (node as Element).localName === localName;
}

function elementChildren(parent: Element): Element[] {
  return Array.from(parent.childNodes).filter((child): child is Element => child.nodeType === 1);
}

function propertyValue(sdt: Element, localName: string): string | undefined {
  const properties = elementChildren(sdt).find((child) => isWordElement(child, 'sdtPr'));
  const property = properties ? elementChildren(properties).find((child) => isWordElement(child, localName)) : undefined;
  const value = property?.getAttributeNS(OOXML.W_NS, 'val') || property?.getAttribute('w:val') || '';
  return value.length > 0 ? value : undefined;
}

/** Whether a paragraph holds any `w:sdt` descendant. */
export function hasContentControl(paragraph: Element): boolean {
  return paragraph.getElementsByTagNameNS(OOXML.W_NS, 'sdt').length > 0;
}

/**
 * Locate a paragraph's inline content controls in its visible text. Offsets
 * count the same runs as `getParagraphRuns`, so they line up with the
 * paragraph text import projects and compile diffs.
 */
export function paragraphContentControls(paragraph: Element): ContentControlScan {
  if (!hasContentControl(paragraph)) return { controls: [] };
  const lengths = new Map(getParagraphRuns(paragraph).map((run) => [run.r, run.text.length]));
  const textOf = (element: Element): number => {
    let length = lengths.get(element) ?? 0;
    for (const run of Array.from(element.getElementsByTagNameNS(OOXML.W_NS, 'r'))) length += lengths.get(run as Element) ?? 0;
    return length;
  };
  const paragraphText = getParagraphRuns(paragraph).map((run) => run.text).join('');
  const controls: InlineContentControl[] = [];
  let offset = 0;
  for (const child of elementChildren(paragraph)) {
    const length = textOf(child);
    if (isWordElement(child, 'sdt')) {
      const alias = propertyValue(child, 'alias');
      const tag = propertyValue(child, 'tag');
      controls.push({
        element: child,
        start: offset,
        end: offset + length,
        text: paragraphText.slice(offset, offset + length),
        ...(alias === undefined ? {} : { alias }),
        ...(tag === undefined ? {} : { tag }),
      });
    } else if (child.getElementsByTagNameNS(OOXML.W_NS, 'sdt').length > 0) {
      return { controls, unsupported: 'nested-content-control' };
    }
    offset += length;
  }
  // Fail closed if the walk and the run index disagree on the paragraph text.
  if (offset !== paragraphText.length) return { controls, unsupported: 'nested-content-control' };
  return { controls };
}

/** The inline content control a run belongs to, if any. */
export function controlForRun(run: Element, paragraph: Element, controls: readonly InlineContentControl[]): InlineContentControl | undefined {
  if (controls.length === 0) return undefined;
  let current: Node | null = run;
  while (current && current.parentNode !== paragraph) current = current.parentNode;
  return current ? controls.find((control) => control.element === current) : undefined;
}

/** How a diagnostic names a control: its alias and tag where present. */
export function contentControlLabel(control: Pick<InlineContentControl, 'alias' | 'tag' | 'text'>): string {
  if (control.alias && control.tag) return `"${control.alias}" (tag "${control.tag}")`;
  if (control.alias) return `"${control.alias}"`;
  if (control.tag) return `with tag "${control.tag}"`;
  return `holding "${control.text}"`;
}

/** The fields a diagnostic or report carries for a control. */
export function contentControlDetail(control: InlineContentControl): { alias?: string; tag?: string; text: string; start: number; end: number } {
  return {
    ...(control.alias === undefined ? {} : { alias: control.alias }),
    ...(control.tag === undefined ? {} : { tag: control.tag }),
    text: control.text,
    start: control.start,
    end: control.end,
  };
}

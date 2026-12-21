/**
 * What a redline must read as when its inputs hold Word's save markers
 * (`w:proofErr`, `w:lastRenderedPageBreak`): the redline of the same inputs
 * without them, once the markers are taken out of both redlines.
 *
 * It names the two markers itself rather than sharing the comparison's list,
 * so a wrong entry there cannot also hide the difference here.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1976
 * @see https://github.com/UseJunior/safe-docx/issues/1977
 */

import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { XMLSerializer } from '@xmldom/xmldom';
import type { CompareResult } from '../index.js';

const MARKERS = ['proofErr', 'lastRenderedPageBreak'];
const STORY_PART = /^word\/(?:document|footnotes|endnotes|comments|header\d*|footer\d*)\.xml$/u;
const isElement = (node: Node): node is Element => node.nodeType === 1;
const children = (element: Element): Element[] => Array.from(element.childNodes).filter(isElement);

/** The same package with every marker removed from its stories. Runs are not joined. */
export async function withoutWordSaveMarkers(docx: Buffer): Promise<Buffer> {
  const archive = await DocxArchive.load(docx);
  for (const path of archive.listFiles().filter((name) => STORY_PART.test(name))) {
    const document = parseXml((await archive.getFile(path))!);
    const markers = MARKERS.flatMap((name) => Array.from(document.getElementsByTagNameNS(OOXML.W_NS, name)));
    if (markers.length === 0) continue;
    for (const marker of markers) marker.parentNode!.removeChild(marker);
    archive.setFile(path, new XMLSerializer().serializeToString(document));
  }
  return archive.save();
}

/**
 * A story as a list of what it holds in order: each element outside a run
 * with its attributes, and each stretch of run content with its formatting.
 * Neighbouring runs that differ only in where they are divided read the same.
 * Identifiers are numbered by first appearance.
 */
export function storyReading(xml: string): string[] {
  const ids = new Map<string, number>();
  const attributes = (element: Element): string => Array.from(element.attributes)
    .filter((attribute) => attribute.prefix !== 'xmlns' && attribute.name !== 'xmlns')
    .map((attribute) => {
      if (attribute.namespaceURI !== OOXML.W_NS || attribute.localName !== 'id') return `${attribute.name}=${attribute.value}`;
      const key = `${/^bookmark/u.test(element.localName) ? 'bookmark' : /^comment/u.test(element.localName) ? 'comment' : 'revision'}:${attribute.value}`;
      if (!ids.has(key)) ids.set(key, ids.size);
      return `${attribute.name}=#${ids.get(key)}`;
    }).sort().join(' ');
  const reading: string[] = [];
  let open: { key: string; text: string } | undefined;
  const close = (): void => {
    if (open) reading.push(`${open.key} "${open.text}"`);
    open = undefined;
  };
  const visit = (element: Element): void => {
    const isW = element.namespaceURI === OOXML.W_NS;
    if (isW && MARKERS.includes(element.localName)) return;
    if (isW && element.localName === 'r') {
      const properties = children(element).find((child) => child.localName === 'rPr');
      const key = `run ${attributes(element)} ${properties ? subtree(properties) : ''}`;
      for (const child of children(element)) {
        if (child === properties || (child.namespaceURI === OOXML.W_NS && MARKERS.includes(child.localName))) continue;
        if (child.localName === 't' || child.localName === 'delText') {
          if (open && open.key !== `${key} ${child.localName}`) close();
          open ??= { key: `${key} ${child.localName}`, text: '' };
          open.text += child.textContent ?? '';
        } else {
          close();
          reading.push(key);
          visit(child);
        }
      }
      return;
    }
    close();
    reading.push(`<${element.tagName} ${attributes(element)}>${children(element).length === 0 ? element.textContent ?? '' : ''}`);
    children(element).forEach(visit);
    close();
    reading.push(`</${element.tagName}>`);
  };
  const subtree = (element: Element): string =>
    `<${element.tagName} ${attributes(element)}>${children(element).map(subtree).join('')}</>`;
  visit(parseXml(xml).documentElement!);
  return reading;
}

export interface RedlineReading {
  stories: Record<string, string[]>;
  stats: unknown;
  unrepresentedChanges: unknown;
}

export async function redlineReading(
  result: Pick<CompareResult, 'document' | 'stats' | 'unrepresentedChanges'>,
): Promise<RedlineReading> {
  const archive = await DocxArchive.load(result.document);
  const stories: Record<string, string[]> = {};
  for (const path of archive.listFiles().filter((name) => STORY_PART.test(name)).sort()) {
    stories[path] = storyReading((await archive.getFile(path))!);
  }
  return { stories, stats: result.stats, unrepresentedChanges: result.unrepresentedChanges ?? [] };
}

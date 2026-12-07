/**
 * Paragraph ids (`w14:paraId`) unique across the published package.
 *
 * A footnote or endnote whose citation is replaced keeps the original
 * definition as a deleted note and adds the revised definition as an
 * inserted one. When a paragraph is the same in both, the two copies carry
 * the same `w14:paraId`, and Microsoft Word refuses the package as corrupt
 * ("Word found unreadable content", then "Word experienced an error trying to
 * open the file"): nvca-coi-2024-to-2025 hit this with three duplicate ids in
 * word/footnotes.xml. The attribute is optional (an [MS-DOCX] extension) and Word
 * assigns a fresh one on save, so a later duplicate is dropped (with its
 * `w14:textId`) rather than restamped.
 *
 * Comment parts are never changed: commentsExtended.xml and commentsIds.xml
 * key comments by the `w14:paraId` of their paragraphs. Their ids are
 * claimed first, then the main story, then the other story parts in order.
 */

import { DocxArchive, parseXml, serializeXml } from '@usejunior/docx-core';
import { revisionStoryPartPaths } from './revisionMarkup.js';

const W14_NS = 'http://schemas.microsoft.com/office/word/2010/wordml';
const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const COMMENT_PART = /^word\/comments[^/]*\.xml$/u;

const MC_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006';

/**
 * Elements carrying a w14:paraId, outside mc:Fallback. Word writes a text box
 * twice (mc:Choice and mc:Fallback) with the same paragraph ids and reads
 * only one branch, so a repeat inside a fallback is legitimate.
 */
function elementsWithParagraphId(root: Element): Element[] {
  const found: Element[] = [];
  const visit = (element: Element): void => {
    if (element.namespaceURI === MC_NS && element.localName === 'Fallback') return;
    if (element.hasAttributeNS(W14_NS, 'paraId')) found.push(element);
    for (let child = element.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1) visit(child as Element);
    }
  };
  visit(root);
  return found;
}

const normalized = (value: string): string => value.toUpperCase();

/** Drop each `w14:paraId` already held earlier in the package. Returns the input when nothing changes. */
export async function removeDuplicateParagraphIds(document: Buffer): Promise<Buffer> {
  const archive = await DocxArchive.load(document);
  const storyParts = await revisionStoryPartPaths(archive);
  const commentParts = archive.listFiles().filter((path) => COMMENT_PART.test(path)).sort();
  const held = new Set<string>();
  for (const path of commentParts) {
    const xml = await archive.getFile(path);
    if (xml === null) continue;
    for (const element of elementsWithParagraphId(parseXml(xml).documentElement)) {
      held.add(normalized(element.getAttributeNS(W14_NS, 'paraId') ?? ''));
    }
  }
  let changed = false;
  for (const path of storyParts) {
    if (COMMENT_PART.test(path)) continue;
    const xml = await archive.getFile(path);
    if (xml === null || !xml.includes('paraId')) continue;
    const root = parseXml(xml).documentElement;
    let partChanged = false;
    for (const element of elementsWithParagraphId(root)) {
      const id = normalized(element.getAttributeNS(W14_NS, 'paraId') ?? '');
      if (!held.has(id)) {
        held.add(id);
        continue;
      }
      element.removeAttributeNS(W14_NS, 'paraId');
      element.removeAttributeNS(W14_NS, 'textId');
      partChanged = true;
    }
    if (!partChanged) continue;
    const serialized = serializeXml(root.ownerDocument!);
    archive.setFile(path, serialized.startsWith('<?xml') ? serialized : XML_DECLARATION + serialized);
    changed = true;
  }
  return changed ? archive.save() : document;
}

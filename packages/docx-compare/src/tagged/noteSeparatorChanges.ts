import { type DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import type { UnrepresentedChange, UnrepresentedNoteSeparatorChange } from '../compare-types.js';
import { rethrowIfAborting } from '../errors.js';
import { readPartRelationships, resolvedRelationshipTargets, sameNoteReading } from './auxiliaryIdCollision.js';
import { isReservedNoteEntry } from './reservedNoteEntry.js';

type EntryType = UnrepresentedNoteSeparatorChange['type'];

/** Paragraph properties that can show on a paragraph with no text. */
const VISIBLE_WITHOUT_TEXT = ['numPr', 'pBdr', 'shd'];

/**
 * Whether an entry holds one paragraph with nothing in it, as Word writes a
 * continuation notice nobody has edited. A border, shading or list number set
 * on the paragraph itself is something; what its style may add is not read.
 */
function isBlank(entry: Element): boolean {
  const children = Array.from(entry.childNodes).filter((node): node is Element => node.nodeType === 1);
  return children.length === 1 && children[0]!.namespaceURI === OOXML.W_NS && children[0]!.localName === 'p' &&
    Array.from(children[0]!.childNodes).every((node) => node.nodeType !== 1 || (node as Element).localName === 'pPr') &&
    VISIBLE_WITHOUT_TEXT.every((name) => entry.getElementsByTagNameNS(OOXML.W_NS, name).length === 0);
}

/**
 * The reserved entries of a notes part, by type, in document order. A part
 * should hold one of each type; every entry is kept, so that no text in a
 * second one is passed over. A blank continuation notice is left out: it
 * shows a reader nothing, as if the part had none.
 */
function reservedEntries(xml: string, kind: 'footnote' | 'endnote', withFormatting: boolean): Map<EntryType, Element[]> {
  const entries = new Map<EntryType, Element[]>();
  for (const entry of Array.from(parseXml(xml).getElementsByTagNameNS(OOXML.W_NS, kind))) {
    const type = entry.getAttributeNS(OOXML.W_NS, 'type') as EntryType;
    if (!isReservedNoteEntry(entry) || (type === 'continuationNotice' && isBlank(entry))) continue;
    // The id is only a name: settings.xml and the entry's own document agree on it.
    entry.setAttributeNS(OOXML.W_NS, 'w:id', '0');
    if (!withFormatting) {
      for (const name of ['pPr', 'rPr']) {
        for (const properties of Array.from(entry.getElementsByTagNameNS(OOXML.W_NS, name))) properties.parentNode?.removeChild(properties);
      }
    }
    entries.set(type, [...(entries.get(type) ?? []), entry]);
  }
  return entries;
}

/**
 * List the separators and continuation notices that Reject All does not
 * restore. The redline carries the revised document's entries without a
 * revision, so the original's are compared with those of the finished
 * redline. A kind of note the original never cites is left out: Reject All
 * then shows no note of that kind, and so no separator.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.18.33
 * @see https://github.com/UseJunior/safe-docx/issues/2011
 */
export async function noteSeparatorChanges(
  original: DocxArchive,
  redline: DocxArchive,
  options: { detectFormatChanges: boolean },
): Promise<UnrepresentedChange[]> {
  const changes: UnrepresentedChange[] = [];
  const documentXml = await original.getDocumentXml();
  for (const kind of ['footnote', 'endnote'] as const) {
    if (!documentXml.includes(`${kind}Reference`)) continue;
    const partPath = `word/${kind}s.xml` as const;
    const [originalXml, redlineXml] = await Promise.all([original.getFile(partPath), redline.getFile(partPath)]);
    if (!originalXml || !redlineXml) continue;
    let before: Map<EntryType, Element[]>;
    let after: Map<EntryType, Element[]>;
    try {
      before = reservedEntries(originalXml, kind, options.detectFormatChanges);
      after = reservedEntries(redlineXml, kind, options.detectFormatChanges);
    } catch (error) {
      rethrowIfAborting(error);
      continue; // Such a pair compares without this list; an unreadable part must not start refusing it here.
    }
    const [originalTargets, redlineTargets] = await Promise.all([
      readPartRelationships(original, partPath), readPartRelationships(redline, partPath),
    ]);
    for (const type of ['separator', 'continuationSeparator', 'continuationNotice'] as const) {
      const [was, is] = [before.get(type) ?? [], after.get(type) ?? []];
      if (was.length === is.length && was.every((entry, index) => sameNoteReading(entry, is[index]!) &&
        resolvedRelationshipTargets(entry, originalTargets) === resolvedRelationshipTargets(is[index]!, redlineTargets))) continue;
      changes.push({
        scope: 'noteSeparator',
        kind: was.length === 0 ? 'added' : is.length === 0 ? 'removed' : 'changed',
        sectionIndex: 0,
        noteSeparator: { partPath, type },
      });
    }
  }
  return changes;
}

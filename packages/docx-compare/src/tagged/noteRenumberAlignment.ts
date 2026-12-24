import { XMLSerializer } from '@xmldom/xmldom';
import { countOperation, type DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { canonicalNoteId } from './ancillaryFieldSafety.js';
import { currentTimeBudget } from '../timeBudget.js';
import { isReservedNoteEntry } from './reservedNoteEntry.js';
import { rethrowIfAborting } from '../errors.js';
import { removeWordSaveMarkers, WORD_SAVE_MARKER_NAMES } from './wordSaveMarkers.js';
import { leadsToPackagePart } from './relationshipTarget.js';

const W = OOXML.W_NS;
const serializer = new XMLSerializer();

type NoteKind = 'footnote' | 'endnote';

interface NoteSide {
  document: Document;
  notes: Document;
  references: Element[];
  /** Reference IDs in document order. */
  sequence: string[];
  /** Every non-reserved definition, by ID. */
  entries: Map<string, Element>;
  /** IDs of the reserved entries (separators, continuation notice). */
  reservedIds: Set<string>;
}

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships';

/**
 * The definition content whose meaning is fully carried by the note itself:
 * paragraphs and runs with their properties, text and simple run atoms, and
 * hyperlinks to an external target or a bookmark. Anything else (comment anchors, fields,
 * bookmarks or internal hyperlink anchors, nested notes, drawings, content
 * controls, extension markup) can depend on another part or on names that
 * later collision handling rewrites, so a definition holding it is never
 * aligned and keeps the collision-safe path.
 */
const SELF_CONTAINED_ELEMENTS = new Set([
  'p', 'r', 't', 'tab', 'br', 'cr', 'sym', 'noBreakHyphen', 'softHyphen',
  'footnoteRef', 'endnoteRef', ...WORD_SAVE_MARKER_NAMES, 'hyperlink',
]);
const PROPERTY_ELEMENTS = new Set(['pPr', 'rPr']);

let neverMatchingSerial = 0;

/**
 * A definition's identity apart from its own `w:id`, or a key that matches
 * nothing when identity cannot be shown from the note alone. An external
 * hyperlink's `r:id` resolves through each package's own note relationships,
 * so the key carries the URL: the same raw XML pointing at a different URL is
 * a changed note.
 */
function definitionKey(entry: Element, relationships: Map<string, { key: string; leadsToPart: boolean }>): string {
  const copy = entry.cloneNode(true) as Element;
  copy.removeAttributeNS(W, 'id');
  const resolved: string[] = [];
  let comparable = true;
  const visit = (element: Element): void => {
    for (let child = element.firstChild; child && comparable; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const node = child as Element;
      if (node.namespaceURI === W && PROPERTY_ELEMENTS.has(node.localName)) continue;
      if (node.namespaceURI !== W || !SELF_CONTAINED_ELEMENTS.has(node.localName)) {
        comparable = false;
        return;
      }
      for (const attribute of Array.from(node.attributes)) {
        if (attribute.namespaceURI === W && ['anchor', 'docLocation'].includes(attribute.localName)) comparable = false;
        if (attribute.namespaceURI !== R) continue;
        const target = relationships.get(attribute.value);
        if (!target || target.leadsToPart) comparable = false;
        else resolved.push(target.key);
      }
      visit(node);
    }
  };
  visit(copy);
  if (!comparable) return `<never matching ${neverMatchingSerial++}>`;
  removeWordSaveMarkers(copy);
  return JSON.stringify([serializer.serializeToString(copy), resolved]);
}

async function readRelationships(archive: DocxArchive, kind: NoteKind): Promise<Map<string, { key: string; leadsToPart: boolean }> | undefined> {
  const xml = await archive.getFile(`word/_rels/${kind}s.xml.rels`);
  const relationships = new Map<string, { key: string; leadsToPart: boolean }>();
  if (!xml) return relationships;
  let document: Document;
  try { document = parseXml(xml); } catch (error) { rethrowIfAborting(error); return; }
  for (const relationship of Array.from(document.getElementsByTagNameNS(PACKAGE_RELATIONSHIPS, 'Relationship'))) {
    relationships.set(relationship.getAttribute('Id') ?? '', {
      key: JSON.stringify([relationship.getAttribute('Type'), relationship.getAttribute('Target')]),
      leadsToPart: leadsToPackagePart(relationship.getAttribute('Target') ?? '', relationship.getAttribute('TargetMode')),
    });
  }
  return relationships;
}


async function readSide(archive: DocxArchive, kind: NoteKind): Promise<NoteSide | undefined> {
  const part = `word/${kind}s.xml`;
  const notesXml = await archive.getFile(part);
  if (!notesXml) return;
  // References outside the main story (or nested in notes) are not aligned.
  for (const path of archive.listFiles()) {
    if (path === part || !/^word\/[^/]+\.xml$/u.test(path) || path === 'word/document.xml') continue;
    if ((await archive.getFile(path))?.includes(`${kind}Reference`)) return;
  }
  let document: Document;
  let notes: Document;
  try {
    document = parseXml(await archive.getDocumentXml());
    notes = parseXml(notesXml);
  } catch (error) {
    rethrowIfAborting(error);
    return; // Publication diagnoses malformed parts.
  }
  const references = Array.from(document.getElementsByTagNameNS(W, `${kind}Reference`));
  const sequence: string[] = [];
  for (const reference of references) {
    const id = canonicalNoteId(reference.getAttributeNS(W, 'id') ?? '');
    if (id === undefined || sequence.includes(id)) return;
    sequence.push(id);
  }
  const entries = new Map<string, Element>();
  // Reserved entries (separators, continuation notice) are never renumbered,
  // but their ids stay taken: a fresh id must not collide with them.
  const reservedIds = new Set<string>();
  for (const entry of Array.from(notes.getElementsByTagNameNS(W, kind))) {
    const id = canonicalNoteId(entry.getAttributeNS(W, 'id') ?? '');
    if (id === undefined || entries.has(id) || reservedIds.has(id)) return;
    if (isReservedNoteEntry(entry)) reservedIds.add(id);
    else entries.set(id, entry);
  }
  if (sequence.some((id) => !entries.has(id))) return;
  return { document, notes, references, sequence, entries, reservedIds };
}

/** Longest common subsequence of two key lists, as index pairs. */
function alignByKey(left: string[], right: string[]): Array<[number, number]> {
  countOperation('dp.noteAlignByKey.cells', (left.length + 1) * (right.length + 1));
  const budget = currentTimeBudget();
  const table = Array.from({ length: left.length + 1 }, () => new Array<number>(right.length + 1).fill(0));
  for (let i = left.length - 1; i >= 0; i--) {
    budget.check('dp.noteAlignByKey');
    for (let j = right.length - 1; j >= 0; j--) {
      table[i]![j] = left[i] === right[j]
        ? table[i + 1]![j + 1]! + 1
        : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      pairs.push([i++, j++]);
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      i++;
    } else {
      j++;
    }
  }
  return pairs;
}

/**
 * Move an original note off an identifier the revised document reserves.
 *
 * Word gives the continuation notice an ordinary identifier, often 1, which
 * the other document may use for a cited note. The redline has one notes part.
 * The reserved entry has to keep its identifier there, because settings.xml
 * names it, so a deleted citation of the original note would lead to the
 * notice, and the text of the note would be in the redline nowhere. The
 * original note and its citations take an identifier neither document uses.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.7
 * @conformance ECMA-376 edition 5, Part 1 § 17.18.33
 * @see https://github.com/UseJunior/safe-docx/issues/1666
 */
export async function moveNotesOffReservedIds(
  originalArchive: DocxArchive,
  revisedArchive: DocxArchive,
): Promise<void> {
  const idOf = (element: Element) => canonicalNoteId(element.getAttributeNS(W, 'id') ?? '');
  for (const kind of ['footnote', 'endnote'] as const) {
    const part = `word/${kind}s.xml`;
    const [originalXml, revisedXml] = await Promise.all([originalArchive.getFile(part), revisedArchive.getFile(part)]);
    if (!originalXml || !revisedXml) continue;
    const entriesOf = (notes: Document) => Array.from(notes.getElementsByTagNameNS(W, kind));
    const stories = new Map<string, Document>();
    try {
      const original = parseXml(originalXml);
      const revisedEntries = entriesOf(parseXml(revisedXml));
      const reserved = new Set(revisedEntries.filter(isReservedNoteEntry).map(idOf));
      const colliding = entriesOf(original).filter((entry) => {
        const id = idOf(entry);
        return id !== undefined && !isReservedNoteEntry(entry) && reserved.has(id);
      });
      if (colliding.length === 0) continue;
      stories.set(part, original);
      for (const path of originalArchive.listFiles()) {
        if (path === part || !/^word\/[^/]+\.xml$/u.test(path)) continue;
        const xml = await originalArchive.getFile(path);
        if (xml?.includes(`${kind}Reference`)) stories.set(path, parseXml(xml));
      }
      const citations = [...stories.values()].flatMap((story) =>
        Array.from(story.getElementsByTagNameNS(W, `${kind}Reference`)));
      let next = 1n;
      for (const element of [...entriesOf(original), ...revisedEntries, ...citations]) {
        const id = idOf(element);
        if (id !== undefined && BigInt(id) >= next) next = BigInt(id) + 1n;
      }
      const moved = new Map<string, string>();
      for (const entry of colliding) {
        const id = idOf(entry)!;
        if (!moved.has(id)) moved.set(id, (next++).toString());
        entry.setAttributeNS(W, 'w:id', moved.get(id)!);
      }
      for (const citation of citations) {
        const target = moved.get(idOf(citation) ?? '');
        if (target !== undefined) citation.setAttributeNS(W, 'w:id', target);
      }
    } catch (error) {
      rethrowIfAborting(error);
      continue; // The publication check refuses a citation this leaves on a reserved entry.
    }
    for (const [path, story] of stories) originalArchive.setFile(path, serializer.serializeToString(story));
  }
}

/**
 * Give each unchanged original footnote or endnote the identifier of its
 * revised counterpart before comparison, so a note that only moved to another
 * number (because a note was inserted or deleted ahead of it) compares as the
 * same live reference instead of a deleted and reinserted one.
 *
 * Notes correspond when their definitions are identical apart from `w:id` and
 * they keep their relative order: the longest common subsequence of the two
 * reference sequences, keyed by definition content. Note identifiers carry no
 * display meaning (the reference mark is numbered by document order), so
 * renaming the original's identifiers changes neither its rendering nor its
 * Reject projection. Unmatched original definitions that would collide with a
 * renamed identifier move to fresh identifiers; changed definitions keep the
 * existing collision-safe path. Packages whose references repeat, lack a
 * definition, or sit outside the main story are left unchanged.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.7
 * @see https://github.com/UseJunior/safe-docx/issues/1387
 */
export async function alignRenumberedNoteIds(
  originalArchive: DocxArchive,
  revisedArchive: DocxArchive,
): Promise<void> {
  for (const kind of ['footnote', 'endnote'] as const) {
    const original = await readSide(originalArchive, kind);
    const revised = await readSide(revisedArchive, kind);
    const originalRelationships = await readRelationships(originalArchive, kind);
    const revisedRelationships = await readRelationships(revisedArchive, kind);
    if (!original || !revised || !originalRelationships || !revisedRelationships) continue;
    const pairs = alignByKey(
      original.sequence.map((id) => definitionKey(original.entries.get(id)!, originalRelationships)),
      revised.sequence.map((id) => definitionKey(revised.entries.get(id)!, revisedRelationships)),
    );
    const mapping = new Map<string, string>();
    for (const [i, j] of pairs) mapping.set(original.sequence[i]!, revised.sequence[j]!);
    if ([...mapping].every(([from, to]) => from === to)) continue;
    const targets = new Set(mapping.values());
    // A target that is one of the original's reserved ids would duplicate it.
    if ([...targets].some((id) => original.reservedIds.has(id))) continue;
    let next = 1n;
    for (const id of [
      ...original.entries.keys(), ...revised.entries.keys(), ...original.reservedIds, ...revised.reservedIds,
    ]) {
      if (BigInt(id) >= next) next = BigInt(id) + 1n;
    }
    for (const id of original.entries.keys()) {
      if (!mapping.has(id) && targets.has(id)) mapping.set(id, (next++).toString());
    }
    for (const reference of original.references) {
      const id = canonicalNoteId(reference.getAttributeNS(W, 'id') ?? '')!;
      const target = mapping.get(id);
      if (target !== undefined && target !== id) reference.setAttributeNS(W, 'w:id', target);
    }
    for (const [id, entry] of original.entries) {
      const target = mapping.get(id);
      if (target !== undefined && target !== id) entry.setAttributeNS(W, 'w:id', target);
    }
    originalArchive.setDocumentXml(serializer.serializeToString(original.document));
    originalArchive.setFile(`word/${kind}s.xml`, serializer.serializeToString(original.notes));
  }
}

/**
 * Property-change revisions recorded in the numbering-definitions part.
 *
 * A numbering level (`w:lvl`, CT_Lvl) holds its paragraph properties in a
 * CT_PPrGeneral (`w:pPr`, which admits a trailing `w:pPrChange`) and the run
 * properties of its number text in a CT_RPr (`w:rPr`, which admits a trailing
 * `w:rPrChange`). Those two records are the only revisions the schema allows
 * in a numbering part. A level occurs under an abstract numbering definition
 * (`w:abstractNum`) and, as a full level replacement, under a numbering
 * instance's level override (`w:num/w:lvlOverride`); both are resolved here.
 *
 * The numbering part holds no paragraphs or runs, so the body sweeps in
 * `accept_changes.ts` / `reject_changes.ts` do not apply to it, and it stays
 * out of the story path lists other revision consumers walk. Everything else
 * a level defines (start value, number format, level text, restart,
 * justification, suffix) has no revision record in WordprocessingML.
 */

import { OOXML } from './namespaces.js';

const W_NS = OOXML.W_NS;

/** Predicate selecting which change records a sweep processes. */
export type NumberingRevisionFilter = (el: Element) => boolean;

const ALL: NumberingRevisionFilter = () => true;

/** Each change record and the level property container that owns it and its snapshot. */
const LEVEL_PROPERTY_CHANGES: ReadonlyArray<{ change: 'pPrChange' | 'rPrChange'; container: 'pPr' | 'rPr' }> = [
  { change: 'pPrChange', container: 'pPr' },
  { change: 'rPrChange', container: 'rPr' },
];

function isW(node: Node | null, localName: string): node is Element {
  return node !== null && node.nodeType === 1
    && (node as Element).namespaceURI === W_NS
    && (node as Element).localName === localName;
}

function elementChildren(element: Element): Element[] {
  const result: Element[] = [];
  for (let child = element.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) result.push(child as Element);
  }
  return result;
}

/** A level property-change record found in a numbering part. */
export interface NumberingPropertyChange {
  /** The `w:pPrChange` or `w:rPrChange` element. */
  record: Element;
  /** The level's `w:pPr` or `w:rPr` holding the record. */
  container: Element;
  /** The `w:lvl` holding the container. */
  level: Element;
  /** Which property container the record revises. */
  containerName: 'pPr' | 'rPr';
  /** `w:abstractNumId` of the abstract definition, when the level is one of its levels. */
  abstractNumId?: string;
  /** `w:numId` of the numbering instance, when the level is a level override. */
  numId?: string;
  /** `w:ilvl` of the level. */
  ilvl: string;
}

/**
 * The level host a `w:lvl` belongs to: an abstract numbering definition, or a
 * level override of a numbering instance. Levels anywhere else are not hosts.
 */
function levelOwner(level: Element, root: Element): { abstractNumId?: string; numId?: string } | undefined {
  const parent = level.parentNode;
  if (isW(parent, 'abstractNum') && parent.parentNode === root) {
    return { abstractNumId: parent.getAttributeNS(W_NS, 'abstractNumId') ?? '' };
  }
  if (isW(parent, 'lvlOverride')) {
    const num = parent.parentNode;
    if (isW(num, 'num') && num.parentNode === root) return { numId: num.getAttributeNS(W_NS, 'numId') ?? '' };
  }
  return undefined;
}

/**
 * The level property-change records of a numbering part, in document order
 * per record name. Records anywhere else (a stray record outside a level's
 * own `w:pPr` / `w:rPr`, or a part whose root is not `w:numbering`) are left
 * alone and not listed.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.9.6
 * @conformance ECMA-376 edition 5, Part 1 § 17.9.22
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @see https://github.com/UseJunior/safe-docx/issues/1644
 */
export function listNumberingPropertyChanges(
  numberingDoc: Document,
  opts?: { filter?: NumberingRevisionFilter },
): NumberingPropertyChange[] {
  const root = numberingDoc.documentElement;
  if (!root || !isW(root, 'numbering')) return [];
  const filter = opts?.filter ?? ALL;
  const changes: NumberingPropertyChange[] = [];
  for (const { change, container: containerName } of LEVEL_PROPERTY_CHANGES) {
    for (const record of Array.from(root.getElementsByTagNameNS(W_NS, change))) {
      const container = record.parentNode;
      if (!isW(container, containerName)) continue;
      const level = container.parentNode;
      if (!isW(level, 'lvl')) continue;
      const owner = levelOwner(level, root);
      if (!owner) continue;
      if (!filter(record)) continue;
      changes.push({
        record,
        container,
        level,
        containerName,
        ...owner,
        ilvl: level.getAttributeNS(W_NS, 'ilvl') ?? '',
      });
    }
  }
  return changes;
}

/**
 * Accept the level property-change records of a numbering part: drop each
 * record and keep the current properties. Returns the number of records
 * resolved.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.9.6
 * @conformance ECMA-376 edition 5, Part 1 § 17.9.22
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @see https://github.com/UseJunior/safe-docx/issues/1644
 */
export function acceptNumberingPropertyChanges(
  numberingDoc: Document,
  opts?: { filter?: NumberingRevisionFilter },
): number {
  const changes = listNumberingPropertyChanges(numberingDoc, opts);
  for (const { record, container } of changes) container.removeChild(record);
  return changes.length;
}

/**
 * Reject the level property-change records of a numbering part: replace each
 * record's container with the snapshot the record holds (the complete set of
 * properties before the revision). A restored container with nothing in it is
 * removed, the form a level without those properties takes; `w:rPr` is the
 * last child of CT_Lvl and `w:pPr` precedes it, so replacing in place keeps
 * the schema order. Returns the number of records resolved.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.9.6
 * @conformance ECMA-376 edition 5, Part 1 § 17.9.22
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @see https://github.com/UseJunior/safe-docx/issues/1644
 */
export function rejectNumberingPropertyChanges(
  numberingDoc: Document,
  opts?: { filter?: NumberingRevisionFilter },
): number {
  const changes = listNumberingPropertyChanges(numberingDoc, opts);
  for (const { record, container, level, containerName } of changes) {
    const snapshot = elementChildren(record).find((child) => isW(child, containerName));
    const restored = snapshot
      ? snapshot.cloneNode(true) as Element
      : numberingDoc.createElementNS(W_NS, container.prefix ? `${container.prefix}:${containerName}` : containerName);
    if (elementChildren(restored).length === 0 && restored.attributes.length === 0) {
      level.removeChild(container);
    } else {
      level.replaceChild(restored, container);
    }
  }
  return changes.length;
}

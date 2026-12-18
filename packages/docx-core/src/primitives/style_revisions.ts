/**
 * Property-change revisions recorded in the style-definitions part.
 *
 * A styles part holds no paragraphs, runs or rows, so the body sweeps in
 * `accept_changes.ts` / `reject_changes.ts` do not apply to it: their row,
 * paragraph-mark and range passes would treat a table style's `w:trPr`
 * markers as table rows. Only the property-change records the schema allows
 * under a style definition, a table-style conditional override and the
 * document defaults are resolved here:
 *
 * - `w:style` and `w:tblStylePr` → `w:pPr/w:pPrChange`, `w:rPr/w:rPrChange`,
 *   `w:trPr/w:trPrChange`, `w:tcPr/w:tcPrChange`;
 * - `w:pPrDefault` → `w:pPr/w:pPrChange`; `w:rPrDefault` → `w:rPr/w:rPrChange`.
 *
 * A style's `w:tblPr` is CT_TblPrBase, which has no `w:tblPrChange`, so no
 * table-property record can occur in a valid styles part.
 */

import { OOXML } from './namespaces.js';

const W_NS = OOXML.W_NS;

/** Predicate selecting which change records a sweep processes. */
export type StyleRevisionFilter = (el: Element) => boolean;

const ALL: StyleRevisionFilter = () => true;

/** Elements of a styles part whose property containers may carry a change record. */
const STYLE_PROPERTY_HOSTS = new Set(['style', 'tblStylePr', 'pPrDefault', 'rPrDefault']);

/** Each change record and the property container that owns it and its snapshot. */
const STYLE_PROPERTY_CHANGES: ReadonlyArray<{ change: string; container: string }> = [
  { change: 'pPrChange', container: 'pPr' },
  { change: 'rPrChange', container: 'rPr' },
  { change: 'trPrChange', container: 'trPr' },
  { change: 'tcPrChange', container: 'tcPr' },
];

/**
 * Live children of a container that record a revision of their own, not a
 * property the change record snapshots: a row's insertion/deletion markers
 * (CT_TrPr) and a cell's merge/insertion/deletion markers (CT_TcPrInner).
 */
const SURVIVING_MARKERS: Readonly<Record<string, readonly string[]>> = {
  trPr: ['ins', 'del'],
  tcPr: ['cellIns', 'cellDel', 'cellMerge'],
};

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

/** Which definition of the styles part a property-change record revises. */
export type StylePropertyChangeHost = 'style' | 'tblStylePr' | 'pPrDefault' | 'rPrDefault';

/** A property-change record found in a styles part. */
export interface StylePropertyChange {
  /** The `w:pPrChange`, `w:rPrChange`, `w:trPrChange` or `w:tcPrChange` element. */
  record: Element;
  /** The property container holding the record. */
  container: Element;
  /** The style, table-style override or document-defaults element holding the container. */
  host: Element;
  /** Which property container the record revises. */
  containerName: 'pPr' | 'rPr' | 'trPr' | 'tcPr';
  /** Local name of `host`. */
  hostKind: StylePropertyChangeHost;
  /** `w:styleId` of the style, for a style or one of its table-style overrides. */
  styleId?: string;
  /** `w:type` of the table-style conditional override, when the host is one. */
  tableStyleCondition?: string;
}

/** The style a host belongs to: the host itself, or the style owning a table-style override. */
function owningStyle(host: Element): Element | null {
  if (host.localName === 'style') return host;
  const parent = host.parentNode;
  if (host.localName === 'tblStylePr' && isW(parent, 'style')) return parent;
  return null;
}

/**
 * The property-change records of a styles part, in document order per record
 * name, that sit in a property container of a style, a table-style
 * conditional override or the document defaults. Records anywhere else (or a
 * part whose root is not `w:styles`) are left alone and not listed. These are
 * exactly the records {@link acceptStylePropertyChanges} and
 * {@link rejectStylePropertyChanges} resolve.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.5.1
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.36
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
 * @see https://github.com/UseJunior/safe-docx/issues/1643
 */
export function listStylePropertyChanges(
  stylesDoc: Document,
  opts?: { filter?: StyleRevisionFilter },
): StylePropertyChange[] {
  const root = stylesDoc.documentElement;
  if (!root || !isW(root, 'styles')) return [];
  const filter = opts?.filter ?? ALL;
  const changes: StylePropertyChange[] = [];
  for (const { change, container: containerName } of STYLE_PROPERTY_CHANGES) {
    for (const record of Array.from(root.getElementsByTagNameNS(W_NS, change))) {
      const container = record.parentNode;
      if (!isW(container, containerName)) continue;
      const host = container.parentNode;
      if (host === null || host.nodeType !== 1) continue;
      if ((host as Element).namespaceURI !== W_NS || !STYLE_PROPERTY_HOSTS.has((host as Element).localName)) continue;
      if (!filter(record)) continue;
      const hostEl = host as Element;
      const style = owningStyle(hostEl);
      const entry: StylePropertyChange = {
        record,
        container,
        host: hostEl,
        containerName: containerName as StylePropertyChange['containerName'],
        hostKind: hostEl.localName as StylePropertyChangeHost,
      };
      const styleId = style?.getAttributeNS(W_NS, 'styleId');
      if (styleId) entry.styleId = styleId;
      if (isW(hostEl, 'tblStylePr')) {
        const condition = hostEl.getAttributeNS(W_NS, 'type');
        if (condition) entry.tableStyleCondition = condition;
      }
      changes.push(entry);
    }
  }
  return changes;
}

/**
 * Accept the property-change records of a styles part: drop each record and
 * keep the current properties. Returns the number of records resolved.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.5.1
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.36
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
 * @see https://github.com/UseJunior/safe-docx/issues/1586
 */
export function acceptStylePropertyChanges(
  stylesDoc: Document,
  opts?: { filter?: StyleRevisionFilter },
): number {
  const changes = listStylePropertyChanges(stylesDoc, opts);
  for (const { record, container } of changes) container.removeChild(record);
  return changes.length;
}

/**
 * Reject the property-change records of a styles part: replace each record's
 * container with the snapshot the record holds. A container's own revision
 * markers (a table style's row or cell markers) are not part of the snapshot
 * and are kept. A restored container with nothing in it is removed, the form
 * a definition without those properties takes. Returns the number of records
 * resolved.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.5.1
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.36
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
 * @see https://github.com/UseJunior/safe-docx/issues/1586
 */
export function rejectStylePropertyChanges(
  stylesDoc: Document,
  opts?: { filter?: StyleRevisionFilter },
): number {
  const changes = listStylePropertyChanges(stylesDoc, opts);
  for (const { record, container, host, containerName } of changes) {
    const snapshot = elementChildren(record).find((child) => isW(child, containerName));
    const restored = snapshot
      ? snapshot.cloneNode(true) as Element
      : stylesDoc.createElementNS(W_NS, container.prefix ? `${container.prefix}:${containerName}` : containerName);
    const markers = SURVIVING_MARKERS[containerName] ?? [];
    if (markers.length > 0) {
      // The live container's markers are the current record; any copy in the
      // snapshot gives way to them. Schema order puts them after the base
      // properties (CT_TrPr, CT_TcPrInner), in the listed order.
      for (const child of elementChildren(restored)) {
        if (markers.some((name) => isW(child, name))) restored.removeChild(child);
      }
      for (const name of markers) {
        for (const marker of elementChildren(container)) {
          if (isW(marker, name)) restored.appendChild(marker.cloneNode(true));
        }
      }
    }
    if (elementChildren(restored).length === 0 && restored.attributes.length === 0) {
      host.removeChild(container);
    } else {
      host.replaceChild(restored, container);
    }
  }
  return changes.length;
}

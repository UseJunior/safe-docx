import type { WmlElement } from '@usejunior/docx-core';
import {
  buildRPrChangeElement,
  buildTrPrChangeElement,
  createCustomXmlRangeStart,
  createMoveRangeStart,
  createPropertyChangeRecord,
  createRevisionContainer,
  createRevisionContext,
  createRevisionIdState,
  createTableGridChangeRecord,
  formatDate,
} from '@usejunior/docx-core/revisions';

/**
 * The `w:date` string the comparison writes for `date`, or `null` for a
 * dateless comparison (`CompareOptions.date: null`). Every helper below takes
 * the result: a string is written unchanged, and `null` builds the revision
 * through a dateless docx-core revision context, which leaves `w:date` out
 * (move-range start markers excepted: docx-core gives them the epoch date
 * their schema type requires).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 */
export function formatRevisionDate(date: Date | null): string | null {
  return date === null ? null : formatDate(date);
}

/**
 * A fresh, empty `w:ins`, `w:del`, `w:moveFrom` or `w:moveTo` element in
 * `document`, built by docx-core's emitter with the namespaced `w:id`,
 * `w:author` and `w:date` attributes in that order.
 *
 * The identifier is the one the caller already holds (a comparison revision
 * or the comparison's own gap-filling allocator); the emitter's id state is
 * seeded with it and used for this one allocation. `date` is an already
 * formatted string and is written unchanged, or `null`, which leaves
 * `w:date` out (see {@link formatRevisionDate}); the emitter would format a
 * `Date` or substitute the current time for a missing one, which is why this
 * helper accepts no `Date`. The caller places the element and adds any
 * private marker attributes after it.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
export function createTrackChangeWrapper(
  document: Document,
  kind: 'ins' | 'del' | 'moveFrom' | 'moveTo',
  id: number,
  author: string,
  date: string | null,
): WmlElement {
  return createRevisionContainer(
    document,
    kind,
    createRevisionContext({ author, date, idState: createRevisionIdState(id) }),
  ) as WmlElement;
}

/**
 * A paragraph-mark `w:rPrChange` record (every caller places it in the
 * `w:rPr` of a `w:pPr`) whose snapshot holds copies of `snapshot`'s child
 * elements, built by docx-core's emitter in `snapshot`'s owner document with
 * the namespaced `w:id`, `w:author` and `w:date` attributes in that order.
 *
 * The caller passes a `w:rPr` snapshot it has already built and filtered;
 * the emitter copies its children into a fresh `w:rPr`, leaving out only a
 * WordprocessingML `rPrChange`, which every caller has already excluded.
 * `snapshot` itself is not placed. The identifier and the date string are
 * handled as in {@link createTrackChangeWrapper}. The caller places the
 * record and adds any private marker attributes after it.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
export function createRunPropertyChangeRecord(
  snapshot: Element,
  id: number,
  author: string,
  date: string | null,
): WmlElement {
  return buildRPrChangeElement(
    snapshot,
    createRevisionContext({ author, date, idState: createRevisionIdState(id) }),
  ) as WmlElement;
}

/**
 * A `w:trPrChange` record for `rowProperties`, built by docx-core's emitter
 * in `rowProperties`' owner document with the namespaced `w:id`, `w:author`
 * and `w:date` attributes in that order. Its snapshot is docx-core's
 * `buildTrPrBaseSnapshot` of `rowProperties`: copies of every child element
 * except WordprocessingML `ins`, `del` and `trPrChange`.
 *
 * `rowProperties` itself is not changed. The identifier and the date string
 * are handled as in {@link createTrackChangeWrapper}. The caller places the
 * record and adds any private marker attributes after it.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
export function createRowPropertyChangeRecord(
  rowProperties: Element,
  id: number,
  author: string,
  date: string | null,
): WmlElement {
  return buildTrPrChangeElement(
    rowProperties,
    createRevisionContext({ author, date, idState: createRevisionIdState(id) }),
  ) as WmlElement;
}

/**
 * An empty property-change record (`w:rPrChange`, `w:pPrChange`,
 * `w:sectPrChange`, `w:tblPrChange`, `w:tblPrExChange`, `w:trPrChange` or
 * `w:tcPrChange`, by `kind`) in `document`, built by docx-core's
 * `createPropertyChangeRecord` with the namespaced `w:id`, `w:author` and
 * `w:date` attributes in that order and no children.
 *
 * Unlike the `build*ChangeElement` helpers, the record copies nothing: the
 * caller builds its own snapshot with its own filter and appends that same
 * element to the record, so every child the caller keeps reaches the output,
 * including children that schema-invalid input places in the properties (a
 * `w:rPrChange` directly in `w:pPr`, a misplaced `w:rPr`, or an element named
 * `w:rPr` whose `w` is bound to another namespace), and a snapshot keeps the
 * qualified name the caller gives it. Later steps read those children: the
 * relocation check for a whole-paragraph revision's mark and the main-story
 * `w:id` reservation. The identifier and the date string are handled as in
 * {@link createTrackChangeWrapper}. The caller places the record and adds any
 * private marker attributes after it.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.34
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.35
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.36
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
export function createPropertyChangeRecordWith(
  document: Document,
  kind: Parameters<typeof createPropertyChangeRecord>[1],
  id: number,
  author: string,
  date: string | null,
): WmlElement {
  return createPropertyChangeRecord(
    document,
    kind,
    createRevisionContext({ author, date, idState: createRevisionIdState(id) }),
  ) as WmlElement;
}

/**
 * A move range start marker (`w:moveFromRangeStart` or `w:moveToRangeStart`,
 * by `kind`) in `document`, built by docx-core's `createMoveRangeStart` with
 * the namespaced `w:id`, `w:name`, `w:author` and `w:date` attributes in that
 * order and no children. The optional `w:colFirst`, `w:colLast` and
 * `w:displacedByCustomXml` attributes are not written.
 *
 * `name` pairs the source and destination ranges of one move and is written
 * unchanged. The identifier is the range id the move relation already holds;
 * the emitter's id state is seeded with it and used for this one allocation,
 * so it is written as `String(id)`. The date string is handled as in
 * {@link createTrackChangeWrapper}. The caller places the marker and closes
 * the range with docx-core's `createRevisionRangeEnd`, passing the same id.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
export function createMoveRangeStartWith(
  document: Document,
  kind: Parameters<typeof createMoveRangeStart>[1],
  id: number,
  name: string,
  author: string,
  date: string | null,
): WmlElement {
  return createMoveRangeStart(
    document,
    kind,
    name,
    createRevisionContext({ author, date, idState: createRevisionIdState(id) }),
  ) as WmlElement;
}

/**
 * A custom XML revision range start marker (`w:customXmlInsRangeStart`,
 * `w:customXmlDelRangeStart`, `w:customXmlMoveFromRangeStart` or
 * `w:customXmlMoveToRangeStart`, by `kind`) in `document`, built by
 * docx-core's `createCustomXmlRangeStart` with the namespaced `w:id`,
 * `w:author` and `w:date` attributes in that order and no children.
 *
 * The identifier is the one the caller already allocated for the range; it
 * is handled, with the date string, as in {@link createTrackChangeWrapper}
 * and written as `String(id)`. The caller places the marker and closes the
 * range with docx-core's `createRevisionRangeEnd`, passing the same id.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.7
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.9
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.11
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
export function createCustomXmlRangeStartWith(
  document: Document,
  kind: Parameters<typeof createCustomXmlRangeStart>[1],
  id: number,
  author: string,
  date: string | null,
): WmlElement {
  return createCustomXmlRangeStart(
    document,
    kind,
    createRevisionContext({ author, date, idState: createRevisionIdState(id) }),
  ) as WmlElement;
}

/**
 * An empty `w:tblGridChange` record in `document`, built by docx-core's
 * `createTableGridChangeRecord` with one namespaced attribute, `w:id`,
 * written as `String(id)`. `CT_TblGridChange` is based on `CT_Markup`, so the
 * record carries no author and no date, and this helper takes none.
 *
 * The identifier is the one the caller already allocated; the emitter's id
 * state is seeded with it and used for this one allocation. The caller
 * appends the previous `w:tblGrid` (the schema requires exactly that one
 * child) and places the record.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.33
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
export function createTableGridChangeRecordWith(document: Document, id: number): WmlElement {
  // The builder reads only the id state; the author is a placeholder and the
  // context is dateless, so that no current time is formatted.
  return createTableGridChangeRecord(
    document,
    createRevisionContext({ author: '', date: null, idState: createRevisionIdState(id) }),
  ) as WmlElement;
}

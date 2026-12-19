import type { WmlElement } from '@usejunior/docx-core';
import {
  buildRPrChangeElement,
  buildTrPrChangeElement,
  createPropertyChangeRecord,
  createRevisionContainer,
  createRevisionContext,
  createRevisionIdState,
} from '@usejunior/docx-core/revisions';

/**
 * A fresh, empty `w:ins`, `w:del`, `w:moveFrom` or `w:moveTo` element in
 * `document`, built by docx-core's emitter with the namespaced `w:id`,
 * `w:author` and `w:date` attributes in that order.
 *
 * The identifier is the one the caller already holds (a comparison revision
 * or the comparison's own gap-filling allocator); the emitter's id state is
 * seeded with it and used for this one allocation. `date` is an already
 * formatted string and is written unchanged; the emitter would format a
 * `Date` or substitute the current time for a missing one, which is why this
 * helper accepts a string only. The caller places the element and adds any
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
  date: string,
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
  date: string,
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
  date: string,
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
  date: string,
): WmlElement {
  return createPropertyChangeRecord(
    document,
    kind,
    createRevisionContext({ author, date, idState: createRevisionIdState(id) }),
  ) as WmlElement;
}

import {
  buildRPrChangeElement,
  buildTrPrChangeElement,
  createRevisionContainer,
  createRevisionContext,
  createRevisionIdState,
  type WmlElement,
} from '@usejunior/docx-core';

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

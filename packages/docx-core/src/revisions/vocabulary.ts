export const TRACKED_CHANGE_ELEMENT_NAMES = [
  'ins',
  'del',
  'moveFrom',
  'moveTo',
  'pPrChange',
  'rPrChange',
  'sectPrChange',
  'tblPrChange',
  'tblPrExChange',
  'trPrChange',
  'tcPrChange',
  'tblGridChange',
  'numberingChange',
  'cellIns',
  'cellDel',
  'cellMerge',
] as const;

export type TrackedChangeElementName = typeof TRACKED_CHANGE_ELEMENT_NAMES[number];

export const TRACKED_CHANGE_ELEMENT_NAME_SET = new Set<string>(TRACKED_CHANGE_ELEMENT_NAMES);

export const REVISION_RANGE_ELEMENT_NAMES = [
  'moveFromRangeStart',
  'moveFromRangeEnd',
  'moveToRangeStart',
  'moveToRangeEnd',
  'customXmlInsRangeStart',
  'customXmlInsRangeEnd',
  'customXmlDelRangeStart',
  'customXmlDelRangeEnd',
  'customXmlMoveFromRangeStart',
  'customXmlMoveFromRangeEnd',
  'customXmlMoveToRangeStart',
  'customXmlMoveToRangeEnd',
] as const;

export const REVISION_ID_ELEMENT_NAMES = [
  ...TRACKED_CHANGE_ELEMENT_NAMES,
  ...REVISION_RANGE_ELEMENT_NAMES,
] as const;

export const REVISION_ID_ELEMENT_NAME_SET = new Set<string>(REVISION_ID_ELEMENT_NAMES);

/**
 * The four tracked-change elements that wrap content: insertion, deletion and
 * the two halves of a move. They are also the markers a paragraph mark
 * (`CT_ParaRPr`) may carry; a table row (`CT_TrPr`) takes only `ins` and
 * `del`. A proper subset of
 * `TRACKED_CHANGE_ELEMENT_NAMES`: the property-change (`*PrChange`,
 * `tblGridChange`, `numberingChange`) and table-cell (`cellIns`, `cellDel`,
 * `cellMerge`) elements are left out. The order is the `CT_ParaRPr` sequence.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5
 */
export const REVISION_WRAPPER_ELEMENT_NAMES = ['ins', 'del', 'moveFrom', 'moveTo'] as const;

export const REVISION_WRAPPER_ELEMENT_NAME_SET: ReadonlySet<string> = new Set<string>(REVISION_WRAPPER_ELEMENT_NAMES);

/**
 * Elements that each carry one revision identifier. A cross-structure range
 * is one revision written as two markers, so only its `*RangeStart` is listed;
 * the matching `*RangeEnd` repeats that identifier. This differs from
 * `REVISION_ID_ELEMENT_NAMES`, which lists every element with a revision
 * `w:id` and so includes the six `*RangeEnd` markers.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
 */
export const REVISION_ANNOTATION_ELEMENT_NAMES: readonly string[] = [
  'ins', 'del', 'moveFrom', 'moveTo',
  'moveFromRangeStart', 'moveToRangeStart',
  'customXmlInsRangeStart', 'customXmlDelRangeStart',
  'customXmlMoveFromRangeStart', 'customXmlMoveToRangeStart',
  'cellIns', 'cellDel', 'cellMerge',
  'rPrChange', 'pPrChange', 'sectPrChange', 'tblPrChange', 'tblPrExChange',
  'tblGridChange', 'trPrChange', 'tcPrChange', 'numberingChange',
];

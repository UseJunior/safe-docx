import { describe, expect, test } from 'vitest';
import {
  REVISION_ANNOTATION_ELEMENT_NAMES,
  REVISION_ID_ELEMENT_NAMES,
  REVISION_RANGE_ELEMENT_NAMES,
  REVISION_WRAPPER_ELEMENT_NAMES,
  REVISION_WRAPPER_ELEMENT_NAME_SET,
  TRACKED_CHANGE_ELEMENT_NAMES,
} from './vocabulary.js';

describe('revision vocabulary subsets', () => {
  test('wrapper names are ins, del, moveFrom, moveTo in CT_ParaRPr order', () => {
    expect([...REVISION_WRAPPER_ELEMENT_NAMES]).toEqual(['ins', 'del', 'moveFrom', 'moveTo']);
    expect([...REVISION_WRAPPER_ELEMENT_NAME_SET]).toEqual([...REVISION_WRAPPER_ELEMENT_NAMES]);
  });

  test('wrapper names are the tracked-change names minus property and cell changes', () => {
    const excluded = TRACKED_CHANGE_ELEMENT_NAMES.filter(
      (name) => !(REVISION_WRAPPER_ELEMENT_NAMES as readonly string[]).includes(name),
    );
    expect(excluded).toEqual([
      'pPrChange', 'rPrChange', 'sectPrChange', 'tblPrChange', 'tblPrExChange', 'trPrChange',
      'tcPrChange', 'tblGridChange', 'numberingChange', 'cellIns', 'cellDel', 'cellMerge',
    ]);
    expect(excluded.length + REVISION_WRAPPER_ELEMENT_NAMES.length).toBe(TRACKED_CHANGE_ELEMENT_NAMES.length);
  });

  test('annotation names keep their member order', () => {
    expect([...REVISION_ANNOTATION_ELEMENT_NAMES]).toEqual([
      'ins', 'del', 'moveFrom', 'moveTo',
      'moveFromRangeStart', 'moveToRangeStart',
      'customXmlInsRangeStart', 'customXmlDelRangeStart',
      'customXmlMoveFromRangeStart', 'customXmlMoveToRangeStart',
      'cellIns', 'cellDel', 'cellMerge',
      'rPrChange', 'pPrChange', 'sectPrChange', 'tblPrChange', 'tblPrExChange',
      'tblGridChange', 'trPrChange', 'tcPrChange', 'numberingChange',
    ]);
  });

  test('annotation names are the revision id names without the RangeEnd markers', () => {
    const annotation = new Set<string>(REVISION_ANNOTATION_ELEMENT_NAMES);
    expect(annotation.size).toBe(REVISION_ANNOTATION_ELEMENT_NAMES.length);
    for (const name of TRACKED_CHANGE_ELEMENT_NAMES) expect(annotation.has(name)).toBe(true);
    const excluded = REVISION_ID_ELEMENT_NAMES.filter((name) => !annotation.has(name));
    expect(excluded).toEqual(REVISION_RANGE_ELEMENT_NAMES.filter((name) => name.endsWith('RangeEnd')));
    expect(excluded).toHaveLength(6);
    expect(annotation.size + excluded.length).toBe(REVISION_ID_ELEMENT_NAMES.length);
  });
});

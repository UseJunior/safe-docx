/**
 * A whole-paragraph move of an empty paragraph must keep `w:pPr` as the
 * paragraph's first child when the move range start is placed inside it.
 *
 * The structural fuzzer (seed 7) found a table move whose separator paragraph
 * (`<w:p/>`) became the move source: its paragraph-mark revision `w:pPr` was
 * the last child, a null `nextSibling` fell back to `firstChild`, and
 * `w:moveFromRangeStart` landed before `w:pPr`. The schema rejects that
 * (CT_P: `w:pPr` comes first).
 */

import { DOMParser, type Element as XmlElement } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { describe, expect } from 'vitest';
import { stripXmlLeadingNoise } from '@usejunior/docx-core';
import { compareDocuments } from '../index.js';
import { testAllure } from '../testing/allure-test.js';
import { finalPackageSchemaFailure } from '../testing/finalPackageProof.js';
import { applyEdits, FUZZ_AUTHOR, FUZZ_DATE, type FuzzDocument, renderFuzzDocx } from '../testing/structuralFuzz.js';

const TEST_FEATURE = 'docx-comparison';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: TEST_FEATURE, story: 'Move Range Placement', severity: 'critical' });

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const table = (text: string) => ({
  kind: 'table' as const,
  columns: 1,
  rows: [[{ text, span: 1 as const }]],
  verticalMergeFirstColumn: false,
});

describe('move range start placement', () => {
  test('moving a table past its empty separator paragraph keeps w:pPr first and the package schema-valid', async () => {
    const model: FuzzDocument = {
      blocks: [table('the'), table('the'), { kind: 'p', runs: [{ text: 'the', bold: false, italic: false }] }],
    };
    const original = await renderFuzzDocx(model);
    const revised = await renderFuzzDocx(applyEdits(model, [{ op: 'move', block: 0, to: 2 }]));
    const result = await compareDocuments(original, revised, { author: FUZZ_AUTHOR, date: FUZZ_DATE });

    const xml = await (await JSZip.loadAsync(result.document)).file('word/document.xml')!.async('string');
    const document = new DOMParser().parseFromString(stripXmlLeadingNoise(xml), 'text/xml');
    const paragraphs = Array.from(document.getElementsByTagNameNS(W_NS, 'p')) as XmlElement[];
    const misplaced = paragraphs.filter((paragraph) => {
      const children = Array.from(paragraph.childNodes).filter((node) => node.nodeType === 1) as XmlElement[];
      const index = children.findIndex((child) => child.localName === 'pPr');
      return index > 0;
    });
    expect(xml).toContain('moveFromRangeStart');
    expect(misplaced).toHaveLength(0);
    expect(await finalPackageSchemaFailure(result.document)).toBeUndefined();
  }, 60_000);
});

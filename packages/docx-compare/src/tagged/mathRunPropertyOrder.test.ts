/**
 * An Office Math run (`m:r`) has the local name `r`, like a WordprocessingML
 * run, and carries its own `m:rPr` before the `w:rPr` it may also hold
 * (the shared-math.xsd schema, CT_R: `m:rPr`, then the WordprocessingML run
 * properties `w:EG_RPr`, then content). The comparison used to look the container up by
 * local name alone, so it treated `m:r` as a `w:r` and emitted its `w:rPr`
 * first. Every redline of a document with an equation then failed schema
 * validation, even where the equation was unchanged (GOV.UK Model Services
 * Contract schedules v2.2 to v2.2A).
 */

import { describe, expect } from 'vitest';
import { DOMParser, type Element as XmlElement } from '@xmldom/xmldom';
import { DocxArchive, buildSyntheticDocx } from '@usejunior/docx-core';
import { testAllure } from '../testing/allure-test.js';
import { compareDocuments } from '../index.js';

const TEST_FEATURE = 'Office Math Run Properties';
const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: TEST_FEATURE })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '22.1.2.87' });
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const NS = `xmlns:w="${W}" xmlns:m="${M}"`;

const FONT = '<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/></w:rPr>';
const mathRun = (text: string, plain: boolean) =>
  `<m:r>${plain ? '<m:rPr><m:sty m:val="p"/></m:rPr>' : ''}${FONT}<m:t>${text}</m:t></m:r>`;

async function withEquation(sentence: string, operator: string): Promise<Buffer> {
  const archive = await DocxArchive.load(await buildSyntheticDocx({ paragraphs: ['x'] }));
  archive.setDocumentXml(`<w:document ${NS}><w:body>`
    + `<w:p><w:r><w:t xml:space="preserve">${sentence}</w:t></w:r></w:p>`
    + '<w:p><m:oMathPara><m:oMath>'
    + mathRun('NTP', false) + mathRun(operator, true) + mathRun('TP', false)
    + '</m:oMath></m:oMathPara></w:p>'
    + '<w:sectPr/></w:body></w:document>');
  return archive.save();
}

/** The local names of each math run's element children, in document order. */
async function mathRunChildren(document: Uint8Array): Promise<string[][]> {
  const xml = await (await DocxArchive.load(Buffer.from(document))).getDocumentXml();
  const runs = new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagNameNS(M, 'r');
  return Array.from({ length: runs.length }, (_, index) => {
    const children: string[] = [];
    for (let child = runs.item(index)!.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1) children.push(`${(child as XmlElement).prefix}:${(child as XmlElement).localName}`);
    }
    return children;
  });
}

describe('Office Math runs in a redline', () => {
  test('an unchanged equation beside an edit keeps m:rPr before w:rPr', async () => {
    const { document } = await compareDocuments(
      await withEquation('The target price is increased as follows.', '='),
      await withEquation('The target price is adjusted as follows.', '='),
      { author: 'Comparator', date: null },
    );
    const runs = await mathRunChildren(document);
    expect(runs).toContainEqual(['m:rPr', 'w:rPr', 'm:t']);
    for (const children of runs) {
      if (children.includes('m:rPr')) expect(children.indexOf('m:rPr')).toBeLessThan(children.indexOf('w:rPr'));
    }
  });

  test('an equation whose operator changed keeps m:rPr first in every math run', async () => {
    const { document } = await compareDocuments(
      await withEquation('The target price is increased as follows.', '='),
      await withEquation('The target price is increased as follows.', '+'),
      { author: 'Comparator', date: null },
    );
    for (const children of await mathRunChildren(document)) {
      if (children.includes('m:rPr')) expect(children[0]).toBe('m:rPr');
    }
  });
});

import { expect, test, vi } from 'vitest';
import { startOperationCounting, stopOperationCounting } from '@usejunior/docx-core/testing';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { compareDocumentsAtomizer } from './pipeline.js';

// No known pair of documents gives this warning since #2058, so the reading of
// the original is changed here: its last paragraph is a list item. The option
// that replaces the evaluator would turn elision off.
vi.mock('./formattingFidelity.js', async (importActual) => {
  const actual = await importActual<typeof import('./formattingFidelity.js')>();
  const listItem = '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>$1</w:p>';
  return {
    ...actual,
    compareSourceProjectedFormattingFidelity: (original: string, revised: string, candidate: string) =>
      actual.compareSourceProjectedFormattingFidelity(
        original.replace(/<w:p>((?:(?!<w:p>).)*Closing paragraph.*?)<\/w:p>/su, listItem), revised, candidate),
  };
});

// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
// @see https://github.com/UseJunior/safe-docx/issues/1740
test('a warning after an elided run names the paragraph by its number in the whole original', async () => {
  const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const clauses = Array.from({ length: 65 }, (_, i) => paragraph(`Clause ${i} covers obligation ${i}.`)).join('');
  const original = await buildDocxFromBodyXml(clauses + paragraph('Rent is due monthly.') + paragraph('Closing paragraph'));
  const revised = await buildDocxFromBodyXml(clauses + paragraph('Rent is due weekly.') + paragraph('Closing paragraph'));
  startOperationCounting();
  const elided = await compareDocumentsAtomizer(original, revised, {});
  const operations = stopOperationCounting();
  const full = await compareDocumentsAtomizer(original, revised, { elideUnchangedRuns: false });
  expect(operations['elision.elidedBlocks']).toBeGreaterThan(20);
  expect(operations['elision.restoreFallback']).toBeUndefined();
  expect(elided.unrepresentedChanges).toEqual(full.unrepresentedChanges);
  expect(elided.unrepresentedChanges).toMatchObject([{ formatting: { paragraphIndex: 66, properties: ['numbering'] } }]);
});

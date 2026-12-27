/**
 * Fields with the same code have the same alignment keys. Where a paragraph
 * refers to one clause twice and one reference is edited, a revised field was
 * assembled from parts of both original fields: Accept All left one reference
 * without a result and the next without a code. The text was the same, so
 * every check passed.
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml, fldChar, instrText } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const field = (codes: readonly string[], result: string) =>
  fldChar('begin') + codes.map((code) => instrText(code)).join('') + fldChar('separate') + text(result) + fldChar('end');
const WHOLE = [' REF _Ref1 \\r \\h '];
const SPLIT = [' REF ', '_Ref1 \\r \\h '];
const MERGE_FORMAT = [' REF _Ref1 \\r \\h ', ' \\* MERGEFORMAT '];

/** Each field as `code=result`, in order of its end. */
function fields(xml: string): string[] {
  const open: Array<{ code: string; result: string }> = [];
  const found: string[] = [];
  for (const node of Array.from(parseXml(xml).getElementsByTagName('*'))) {
    const current = open[open.length - 1];
    if (node.tagName === 'w:instrText' && current) current.code += node.textContent;
    if (node.tagName === 'w:t' && current) current.result += node.textContent;
    if (node.tagName !== 'w:fldChar') continue;
    const type = node.getAttribute('w:fldCharType');
    if (type === 'begin') open.push({ code: '', result: '' });
    if (type === 'end') {
      const closed = open.pop();
      found.push(closed ? `${closed.code.trim()}=${closed.result}` : 'stray end');
    }
  }
  return [...found, ...open.map(() => 'left open')];
}

/** @conformance ECMA-376 edition 5, Part 1 § 17.16.18 */
describe('two references to one clause in a paragraph', () => {
  const paragraph = (first: string, between: string, second: string) =>
    `<w:p>${text('Clause ') + first + text(between) + second + text(' applies.')}</w:p>`;
  test.each([
    ['the second code gains a switch',
      paragraph(field(WHOLE, '1'), ' and ', field(SPLIT, '1')), paragraph(field(WHOLE, '2'), ' or ', field(MERGE_FORMAT, '2'))],
    ['the first code gains a switch',
      paragraph(field(SPLIT, '1'), ' and ', field(WHOLE, '1')), paragraph(field(MERGE_FORMAT, '2'), ' or ', field(WHOLE, '2'))],
    ['one reference is removed',
      paragraph(field(WHOLE, '1'), ' and ', field(SPLIT, '1')), `<w:p>${text('Clause ') + field(WHOLE, '2') + text(' applies.')}</w:p>`],
    ['one reference is added',
      `<w:p>${text('Clause ') + field(SPLIT, '1') + text(' applies.')}</w:p>`, paragraph(field(WHOLE, '2'), ' or ', field(SPLIT, '2'))],
  ])('stay two whole fields when %s', async (_name, before, after) => {
    const [original, revised] = [await buildDocxFromBodyXml(before), await buildDocxFromBodyXml(after)];
    const documentXml = async (document: Buffer) => (await DocxArchive.load(document)).getDocumentXml();
    const xml = await documentXml((await compareDocuments(original, revised, { author: 'Comparator' })).document);
    expect(fields(acceptAllChanges(xml))).toEqual(fields(await documentXml(revised)));
    expect(fields(rejectAllChanges(xml))).toEqual(fields(await documentXml(original)));
  });
});

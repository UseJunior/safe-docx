/**
 * Regenerating a contents table renames every entry's `_Toc` bookmark, so the
 * paragraph that opens the `TOC` field differs between the documents while the
 * one that closes it can be unchanged. With an entry added or removed too, the
 * entries do not pair by position. Tracked apart, the redline held a
 * deleted and an inserted `begin` for one unrevised `end`. Each projection
 * nested, so every check passed, but Word pairs field characters across the
 * whole redline and its Reject All left the contents table as text with the
 * field code showing (seriesseedfi-sha-no-investors-2020-to-2021, #1666).
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml, completeField, fldChar, instrText } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const VML = { namespaces: { v: 'urn:schemas-microsoft-com:vml' } };
const TOC = 'TOC \\o "1-1" \\h';
const p = (content: string, style?: string) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${content}</w:p>`;
const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
const entry = (title: string, bookmark: string, page: string) =>
  `<w:hyperlink w:anchor="${bookmark}">${text(title)}<w:r><w:tab/></w:r>${completeField(`PAGEREF ${bookmark} \\h`, page)}</w:hyperlink>`;

/** The assembled redline is held to its sources a second time when a text box changed. */
const textBox = (value: string) =>
  p(`<w:r><w:pict><v:shape style="width:200pt;height:60pt"><v:textbox><w:txbxContent>${p(text(value))}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`);

/** A contents table whose field opens in its first entry and closes in the heading after it. */
function contents(options: {
  prefix: string; titles?: readonly string[]; code?: string; style?: string; closing?: string;
}): string {
  const { prefix, titles = ['Parties', 'Definitions', 'Notices'], code = TOC, style = 'TOC1', closing = 'Schedules' } = options;
  const open = fldChar('begin') + instrText(` ${code} `) + fldChar('separate');
  return p(text('Contents')) +
    titles.map((title, index) => p((index === 0 ? open : '') + entry(title, `_Toc${prefix}${index}`, String(index + 3)), style)).join('') +
    p(fldChar('end') + text(closing)) + p(text('The parties agree as follows.'));
}

const documentXml = async (document: Buffer) => (await DocxArchive.load(document)).getDocumentXml();

/** Each field as Word pairs its characters across the whole redline: how its begin and its end are tracked. */
function fields(xml: string): string[] {
  const open: string[] = [];
  const found: string[] = [];
  for (const character of Array.from(parseXml(xml).getElementsByTagName('w:fldChar'))) {
    let tracked = 'kept';
    for (let node = character.parentNode as Element | null; node && node.tagName !== 'w:p'; node = node.parentNode as Element | null) {
      if (node.tagName === 'w:ins' || node.tagName === 'w:del') tracked = node.tagName.slice(2);
    }
    const type = character.getAttribute('w:fldCharType');
    if (type === 'begin') open.push(tracked);
    if (type === 'end') found.push(`${open.pop() ?? 'none'}-${tracked}`);
  }
  return [...found, ...open.map((tracked) => `${tracked}-none`)];
}

/** Field characters, field codes and text in document order, by paragraph, however the text is split into runs. */
function reading(xml: string): string[] {
  return Array.from(parseXml(xml).getElementsByTagName('w:p')).map((paragraph) =>
    Array.from(paragraph.getElementsByTagName('*'))
      .filter((node) => ['w:fldChar', 'w:instrText', 'w:t', 'w:tab'].includes(node.tagName))
      .map((node) => node.tagName === 'w:t' ? node.textContent : `<${node.getAttribute('w:fldCharType') ?? node.textContent}>`)
      .join(''));
}

const FEWER = ['Parties', 'Notices'];
const MATCHED = new Set(['kept-kept', 'ins-ins', 'del-del']);

/** @conformance ECMA-376 edition 5, Part 1 § 17.16.18 */
describe('a field that begins or ends in a changed paragraph', () => {
  const table = contents({ prefix: '100' });
  test.each([
    ['the entries are regenerated and one is removed', table, contents({ prefix: '200', titles: FEWER })],
    ['the entries are regenerated and one is added', contents({ prefix: '100', titles: FEWER }), contents({ prefix: '200' })],
    ['the field code changes too', table, contents({ prefix: '200', titles: FEWER, code: 'TOC \\o "1-2" \\h' })],
    ['only the closing paragraph and the entries before it change', table,
      contents({ prefix: '100', titles: ['Parties', 'Interpretation'], closing: 'Annexes' })],
    ['the style is the same one under another language\'s style ID', contents({ prefix: '100', style: 'Sisluet1' }), contents({ prefix: '200', titles: FEWER })],
    ['the style ID differs and a text box changed too',
      contents({ prefix: '100', style: 'Sisluet1' }) + textBox('Draft of July'), contents({ prefix: '200', titles: FEWER }) + textBox('Draft of August')],
  ])('stays one field when %s', async (_name, before, after) => {
    const [original, revised] = [await buildDocxFromBodyXml(before, [], VML), await buildDocxFromBodyXml(after, [], VML)];
    const xml = await documentXml((await compareDocuments(original, revised, { author: 'Comparator' })).document);
    expect(fields(xml).filter((field) => !MATCHED.has(field))).toEqual([]);
    expect(reading(rejectAllChanges(xml))).toEqual(reading(await documentXml(original)));
    expect(reading(acceptAllChanges(xml))).toEqual(reading(await documentXml(revised)));
  });
});

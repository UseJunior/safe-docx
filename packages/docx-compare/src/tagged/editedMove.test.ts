/**
 * A paragraph that moved and changed is not a tracked move (#2019).
 *
 * Word undoes a move by putting the destination's content back at the source,
 * whatever the source range holds. A move whose two ends differ therefore
 * keeps the revised wording or formatting after Reject All in Word, although
 * SafeDocx's own Reject All restores the original. Such a paragraph is a
 * deletion and an insertion; only identical content is a move.
 */

import { describe, expect, test } from 'vitest';
import { parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '@usejunior/docx-core/testing';
import JSZip from 'jszip';
import { compareDocuments } from '../index.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const paragraph = (text: string, runProperties = '', paragraphProperties = '') =>
  `<w:p>${paragraphProperties}<w:r>${runProperties}<w:t>${text}</w:t></w:r></w:p>`;
const clause = (days: string) =>
  `The Supplier shall pay all undisputed invoices within ${days} days after receiving a valid invoice.`;
const OTHERS = ['Second clause stays here.', 'Third clause stays here.'].map((text) => paragraph(text)).join('');
const original = (moved: string) => `${paragraph('First clause stays here.')}${moved}${OTHERS}${paragraph('Last clause.')}`;
const revised = (moved: string) => `${paragraph('First clause stays here.')}${OTHERS}${moved}${paragraph('Last clause.')}`;

async function redline(before: string, after: string) {
  const { document, stats } = await compareDocuments(
    await buildDocxFromBodyXml(original(before)), await buildDocxFromBodyXml(revised(after)), { author: 'Test' });
  const xml = await (await JSZip.loadAsync(document)).file('word/document.xml')!.async('string');
  const root = parseXml(xml);
  const text = (element: string, wrapper: string) => Array.from(root.getElementsByTagNameNS(W_NS, wrapper))
    .flatMap((node) => Array.from(node.getElementsByTagNameNS(W_NS, element))).map((node) => node.textContent).join('');
  return {
    xml,
    stats,
    moved: { from: text('t', 'moveFrom'), to: text('t', 'moveTo') },
    deleted: text('delText', 'del'),
    inserted: text('t', 'ins'),
  };
}

const paragraphs = (xml: string) => Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, 'p')).map((node) => node.textContent);

describe('a paragraph that moved and changed', () => {
  test('is a move when it did not change', async () => {
    const result = await redline(paragraph(clause('sixty')), paragraph(clause('sixty')));
    expect(result.moved).toEqual({ from: clause('sixty'), to: clause('sixty') });
    expect([result.deleted, result.inserted]).toEqual(['', '']);
  });

  // The comparison renames a source-side bookmark that would appear twice, and
  // Word renumbers bookmark identifiers on save. Neither is a change.
  test.each([
    ['the same bookmark', 'Payment', '7', 'moveFrom'],
    ['the same bookmark under another identifier', 'Payment', '12', 'moveFrom'],
    ['a bookmark with another name', 'Invoices', '7', 'del'],
  ])('with %s', async (_name, bookmarkName, id, expected) => {
    const bookmarked = (name: string, bookmarkId: string) =>
      `<w:p><w:bookmarkStart w:id="${bookmarkId}" w:name="${name}"/><w:r><w:t>${clause('sixty')}</w:t></w:r><w:bookmarkEnd w:id="${bookmarkId}"/></w:p>`;
    const result = await redline(bookmarked('Payment', '7'), bookmarked(bookmarkName, id));
    expect(result.moved.from).toBe(expected === 'moveFrom' ? clause('sixty') : '');
    expect(result.deleted).toBe(expected === 'del' ? clause('sixty') : '');
    expect(paragraphs(rejectAllChanges(result.xml))[1]).toBe(clause('sixty'));
  });

  test.each([
    ['the ids Word writes on save', 'w:rsidR="00A1B2C3" w:rsidRDefault="00A1B2C3"', 'w:rsidR="00D4E5F6" w:rsidRDefault="00D4E5F6"'],
    ['nothing', '', ''],
  ])('is a move when it changed only in %s', async (_name, before, after) => {
    const saved = (ids: string) => `<w:p ${ids}><w:r><w:t>${clause('sixty')}</w:t></w:r></w:p>`;
    expect((await redline(saved(before), saved(after))).moved.from).toBe(clause('sixty'));
  });

  // Signatures nested in one another once doubled every quote at each level,
  // and one inserted drawing or equation exhausted memory.
  test('is compared in little memory when it holds deeply nested content', async () => {
    const nested = `<w:p>${'<w:smartTag w:element="part">'.repeat(40)}<w:r><w:t>${clause('sixty')}</w:t></w:r>${'</w:smartTag>'.repeat(40)}</w:p>`;
    expect((await redline(nested, nested)).moved.from).toBe(clause('sixty'));
  });

  // Word puts the destination's link back at the source, and the original's
  // bookmark is renamed in the redline: a move would leave the link pointing
  // at a bookmark Reject All removes, or at the revised target.
  test.each([
    ['an unchanged link', 'Payment'],
    ['a link to another bookmark', 'Invoices'],
  ])('is no move for %s to a bookmark that moves as well', async (_name, anchor) => {
    const target = `<w:p><w:bookmarkStart w:id="7" w:name="Payment"/><w:r><w:t>${clause('thirty')}</w:t></w:r><w:bookmarkEnd w:id="7"/></w:p>`;
    const link = (to: string) => `<w:p><w:hyperlink w:anchor="${to}"><w:r><w:t>See the payment clause above.</w:t></w:r></w:hyperlink></w:p>`;
    const result = await redline(target + link('Payment'), target + link(anchor));
    expect(result.moved.from).toBe(clause('thirty'));
    expect([result.deleted, result.inserted]).toEqual(['See the payment clause above.', 'See the payment clause above.']);
  });

  test.each([
    ['one word', paragraph(clause('sixty')), paragraph(clause('ninety')), clause('sixty'), clause('ninety')],
    ['only letter case', paragraph(clause('sixty')), paragraph(clause('SIXTY')), clause('sixty'), clause('SIXTY')],
    ['only a space', paragraph(clause('sixty')), paragraph(`${clause('sixty')} `.replace('days ', 'days  ')),
      clause('sixty'), `${clause('sixty')} `.replace('days ', 'days  ')],
    ['only run formatting', paragraph(clause('sixty'), '<w:rPr><w:b/></w:rPr>'), paragraph(clause('sixty'), '<w:rPr><w:i/></w:rPr>'),
      clause('sixty'), clause('sixty')],
    ['only paragraph formatting', paragraph(clause('sixty'), '', '<w:pPr><w:ind w:left="1440"/></w:pPr>'),
      paragraph(clause('sixty'), '', '<w:pPr><w:ind w:left="720"/></w:pPr>'), clause('sixty'), clause('sixty')],
  ])('is a deletion and an insertion when %s changed', async (_name, before, after, deleted, inserted) => {
    const result = await redline(before, after);
    expect(result.moved).toEqual({ from: '', to: '' });
    expect(result.stats.moves).toBe(0);
    expect(result.deleted).toBe(deleted);
    expect(result.inserted).toBe(inserted);
    expect(paragraphs(rejectAllChanges(result.xml))[1]).toBe(deleted);
    expect(paragraphs(acceptAllChanges(result.xml))[3]).toBe(inserted);
  });
});

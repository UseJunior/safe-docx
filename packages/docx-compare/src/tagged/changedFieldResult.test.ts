/**
 * A field whose shown result changed. LibreOffice joins a deleted and an
 * inserted number inside one field into one untracked text, so "Clause 9.1.3"
 * changed to "Clause 7.1.3" read as "Clause 9.1.37.1.3". Every reader measured
 * gets the whole old field deleted and the whole new one inserted right.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/2116
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, DocxDocument, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml, completeField, fldChar, instrText, resultText } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';
import { textBox } from '../testing/commentedDocuments.js';
import { constructTaggedTree } from './taggedTreeConstruction.js';
import { createPreservePlan, serializeTaggedTree } from './taggedTreeSerializer.js';
import { buildTaggedTreePublication } from './taggedTreeShadow.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const REF = ' REF _Ref1 \\r \\h ';
const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const bold = (value: string) => text(value).replace('<w:r>', '<w:r><w:rPr><w:b/></w:rPr>');
const p = (content: string, style?: string) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${content}</w:p>`;
const clause = (field: string) => p(text('Clause ') + field + text(' applies.'));
const fieldOver = (code: string, result: string) =>
  fldChar('begin') + instrText(code, { preserve: true }) + fldChar('separate') + result + fldChar('end');

/**
 * What a paragraph holds in document order: a field as `{code|result}`, a
 * deletion as `[-…-]` and an insertion as `[+…+]`.
 */
function shape(xml: string): string {
  const read = (node: Node): string => {
    if (node.nodeType !== 1) return '';
    const element = node as Element;
    const inside = Array.from(element.childNodes).map(read).join('');
    switch (element.localName) {
      case 'fldChar': return { begin: '{', separate: '|', end: '}' }[element.getAttribute('w:fldCharType')!]!;
      case 'instrText': case 'delInstrText': return element.textContent!;
      case 't': case 'delText': return element.textContent!;
      case 'ins': return element.parentNode?.nodeName === 'w:rPr' ? '' : `[+${inside}+]`;
      case 'del': return element.parentNode?.nodeName === 'w:rPr' ? '' : `[-${inside}-]`;
      case 'bookmarkStart': return '<';
      case 'bookmarkEnd': return '>';
      case 'fldSimple': return `{{${element.getAttribute('w:instr')!.trim()}|${inside}}}`;
      default: return inside;
    }
  };
  return Array.from(parseXml(xml).getElementsByTagName('w:p')).map(read).join('\n')
    .replace(/\{ /gu, '{').replace(/ \|/gu, '|');
}

const documentXml = async (document: Buffer) => (await DocxArchive.load(document)).getDocumentXml();

async function resolved(document: Buffer, operation: 'acceptChanges' | 'rejectChanges'): Promise<string> {
  const loaded = await DocxDocument.load(document);
  await loaded[operation]();
  return documentXml((await loaded.toBuffer()).buffer);
}

/** A contents table of one entry, over three paragraphs. */
const contents = (title: string, page: string) =>
  p(fldChar('begin') + instrText(' TOC \\h ') + fldChar('separate'))
  + p(`<w:hyperlink w:anchor="_Toc1">${text(title) + completeField(' PAGEREF _Toc1 \\h ', page)}</w:hyperlink>`, 'TOC1')
  + p(fldChar('end'));

async function redline(before: string, after: string, options: { ignoreFormatting?: boolean } = {}) {
  const [original, revised] = [await buildDocxFromBodyXml(before), await buildDocxFromBodyXml(after)];
  const { document, stats } = await compareDocuments(original, revised, { author: 'Comparator', ...options });
  return { original, revised, document, stats, xml: await documentXml(document) };
}

/** The redline of two bodies, after checking that both resolvers restore the documents. */
async function compare(before: string, after: string) {
  const { original, revised, document, stats, xml } = await redline(before, after);
  expect(shape(acceptAllChanges(xml))).toBe(shape(acceptAllChanges(await documentXml(revised))));
  expect(shape(rejectAllChanges(xml))).toBe(shape(rejectAllChanges(await documentXml(original))));
  expect(shape(await resolved(document, 'acceptChanges'))).toBe(shape(await resolved(revised, 'acceptChanges')));
  expect(shape(await resolved(document, 'rejectChanges'))).toBe(shape(await resolved(original, 'rejectChanges')));
  return { xml, stats };
}

type NamedEdit = readonly [operationId: string, side: 'original' | 'revised', start: number, end: number];

/** The redline of "Clause " and a field, with the operation each deletion and insertion names. */
function named([before, after]: readonly string[], edits: readonly NamedEdit[]) {
  const story = (field: string) => `<w:document xmlns:w="${OOXML.W_NS}"><w:body><w:p>`
    + `<w:bookmarkStart w:id="0" w:name="_safe_docx_p_1"/>${text('Clause ') + field}<w:bookmarkEnd w:id="0"/></w:p></w:body></w:document>`;
  const { xml, operationProvenanceAttribute } = buildTaggedTreePublication({
    originalXml: story(before!), revisedXml: story(after!), author: 'Comparator', date: new Date('2026-01-01T00:00:00Z'), detectMoves: false,
    revisionAttributionRanges: edits.map(([operationId, side, start, end]) =>
      ({ operationId, side, start, end, startParagraphId: '_safe_docx_p_1', endParagraphId: '_safe_docx_p_1' })),
  });
  return {
    shape: shape(xml).replace(/[<>]/gu, ''),
    names: Array.from(parseXml(xml).getElementsByTagName('*')).filter(({ tagName }) => ['w:del', 'w:ins'].includes(tagName))
      .map((revision) => revision.getAttribute(operationProvenanceAttribute)),
  };
}

/**
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 */
describe('a field whose result keeps no word is replaced whole', () => {
  test.each([
    ['a clause number', REF, '9.1.3', '7.1.3'],
    ['a clause number that ends in the same bracket', REF, '4(a)', '5(a)'],
    ['a sequence number', ' SEQ Table \\* ARABIC ', '2', '3'],
    ['a property', ' DOCPROPERTY Client ', 'Acme', 'Bolt'],
    ['a merge field', ' MERGEFIELD Name ', 'Old Name', 'New Person'],
    ['a sum', ' =SUM(ABOVE) ', '100', '250'],
  ])('%s', async (_name, code, old, next) => {
    const { xml, stats } = await compare(clause(completeField(code, old)), clause(completeField(code, next)));
    expect(shape(xml)).toBe(`Clause [-{${code.trim()}|${old}}-][+{${code.trim()}|${next}}+] applies.`);
    expect(stats).toMatchObject({ insertions: 1, deletions: 1, modifiedParagraphs: 1 });
  });

  test('a result divided into other runs', async () => {
    const { xml } = await compare(
      clause(fieldOver(REF, text('9.') + '<w:r><w:rPr><w:b/></w:rPr><w:t>1</w:t></w:r>')), clause(completeField(REF, '7')));
    expect(shape(xml)).toBe(`Clause [-{${REF.trim()}|9.1}-][+{${REF.trim()}|7}+] applies.`);
  });

  test('a code divided into other runs', async () => {
    const divided = fldChar('begin') + instrText(' RE', { preserve: true }) + instrText('F _Ref1 \\r \\h ', { preserve: true })
      + fldChar('separate') + text('9.5') + fldChar('end');
    for (const [before, after] of [[divided, completeField(REF, '7.5')], [completeField(REF, '9.5'), divided.replace('9.5', '7.5')]]) {
      const { xml } = await compare(clause(before!), clause(after!));
      expect(shape(xml)).toBe(`Clause [-{${REF.trim()}|9.5}-][+{${REF.trim()}|7.5}+] applies.`);
    }
  });

  test('a result only one document has', async () => {
    const { xml } = await compare(clause(fieldOver(REF, '')), clause(completeField(REF, '7')));
    expect(shape(xml)).toBe(`Clause [-{${REF.trim()}|}-][+{${REF.trim()}|7}+] applies.`);
  });

  test('a field inside a link, and inside the long result of another field', async () => {
    const link = (number: string) => p(`<w:hyperlink w:anchor="_Ref1">${text('See clause ') + completeField(REF, number)}</w:hyperlink>`);
    expect(shape((await compare(link('9'), link('7'))).xml))
      .toBe(`See clause [-{${REF.trim()}|9}-][+{${REF.trim()}|7}+]`);
    const outer = (number: string) =>
      p(fieldOver(' HYPERLINK \\l "_Ref1" ', text('See clause ') + completeField(REF, number) + text(' of the deed')));
    expect(shape((await compare(outer('9'), outer('7'))).xml))
      .toBe(`{HYPERLINK \\l "_Ref1"|See clause [-{${REF.trim()}|9}-][+{${REF.trim()}|7}+] of the deed}`);
  });

  test('a field inside the code of another field', async () => {
    const choice = (number: string) => clause(fldChar('begin') + instrText(' IF ', { preserve: true }) + completeField(' DOCPROPERTY Tier ', number)
      + instrText(' > 1 "many" "one" ', { preserve: true }) + fldChar('separate') + text('many') + fldChar('end'));
    const { xml } = await compare(choice('2'), choice('3'));
    expect(shape(xml)).toBe('Clause {IF [-{DOCPROPERTY Tier|2}-][+{DOCPROPERTY Tier|3}+] > 1 "many" "one"|many} applies.');
  });

  test('an edit made by a named operation, which both revisions keep the name of', () => {
    expect(named([completeField(REF, '9'), completeField(REF, '7')], [['A', 'original', 7, 8], ['A', 'revised', 7, 8]]))
      .toEqual({ shape: `Clause [-{${REF.trim()}|9}-][+{${REF.trim()}|7}+]`, names: ['A', 'A'] });
  });

  test.each<[string, NamedEdit[]]>([
    ['no operation', []],
    ['one operation', [['A', 'original', 7, 8], ['A', 'revised', 7, 8]]],
    ['two operations', [['A', 'revised', 7, 8], ['B', 'revised', 12, 16]]],
  ])('a changed field character, without a name, when %s edited the result', (_name, edits) => {
    const colored = (number: string, color: string) => fieldOver(REF, text(number) + bold(' of ') + text(color));
    const locked = colored('7', 'blue').replace('w:fldCharType="begin"', 'w:fldCharType="begin" w:fldLock="true"');
    expect(named([colored('9', 'red'), locked], edits))
      .toEqual({ shape: `Clause [-{${REF.trim()}|9 of red}-][+{${REF.trim()}|7 of blue}+]`, names: [null, null] });
  });

  test('a locked field stays locked in both', async () => {
    const locked = (number: string) =>
      clause(completeField(REF, number).replace('w:fldCharType="begin"', 'w:fldCharType="begin" w:fldLock="true"'));
    const { xml } = await compare(locked('9'), locked('7'));
    expect(shape(xml)).toBe(`Clause [-{${REF.trim()}|9}-][+{${REF.trim()}|7}+] applies.`);
    expect(xml.match(/w:fldLock="true"/gu)).toHaveLength(2);
  });
});

/**
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 */
describe('a field is not replaced whole', () => {
  test.each([
    ['a word of its result stays', REF, 'Section 4.2', 'Section 4.3', 'Section [-4.2-][+4.3+]'],
    ['its long result changes in one word', ' HYPERLINK "https://example.com" ',
      'the public filing of the company', 'the official filing of the company', 'the [-public-][+official+] filing of the company'],
  ])('when %s', async (_name, code, old, next, result) => {
    const { xml } = await compare(clause(completeField(code, old)), clause(completeField(code, next)));
    expect(shape(xml)).toBe(`Clause {${code.trim()}|${result}} applies.`);
  });

  test.each<[string, NamedEdit[]]>([
    ['only a part of its change has a named operation', [['A', 'original', 7, 8], ['A', 'revised', 7, 8]]],
    ['parts of its change have other operations', [['A', 'original', 7, 12], ['A', 'revised', 7, 8], ['B', 'revised', 8, 13]]],
    ['its deletion has no named operation', [['A', 'revised', 7, 13]]],
  ])('when %s', (_name, edits) => {
    const result = (number: string, color: string) => fieldOver(REF, text(number) + bold(color));
    const { shape: redlined, names } = named([result('9', ' red'), result('7', ' blue')], edits);
    expect(redlined).toMatch(/^Clause \{REF _Ref1 [^|]*\|[^{}]*\}$/u);
    expect(new Set(names)).toEqual(new Set(edits.length === 3 ? ['A', 'B'] : ['A', null]));
  });

  test.each([
    ['text before it', 'Clause ', ''],
    ['text after it', '', ' applies.'],
    ['a bracket after it', '', ')'],
  ])('when one run holds its field character and %s', async (_name, before, after) => {
    const shared = (number: string) => p(completeField(REF, number)
      .replace('<w:r>', `<w:r><w:t xml:space="preserve">${before}</w:t>`)
      .replace(/<\/w:r>$/u, `<w:t xml:space="preserve">${after}</w:t></w:r>`));
    const { xml } = await compare(shared('9'), shared('7'));
    expect(shape(xml)).toBe(`${before}{${REF.trim()}|[-9-][+7+]}${after}`);
  });

  test('when only the format of its result changes', async () => {
    const { xml } = await compare(
      clause(completeField(REF, '9')), clause(fieldOver(REF, '<w:r><w:rPr><w:b/></w:rPr><w:t>9</w:t></w:r>')));
    expect(shape(xml)).toBe(`Clause {${REF.trim()}|9} applies.`);
    expect(parseXml(xml).getElementsByTagName('w:rPrChange')).toHaveLength(1);
  });

  test('when its result holds no word and stays', async () => {
    const { xml } = await compare(
      clause(completeField(REF, '—')), clause(completeField(REF, '—')).replace('applies', 'binds'));
    expect(shape(xml)).toBe(`Clause {${REF.trim()}|—} [-applies-][+binds+].`);
  });

  // Word divides the code of some entries: a contents table of a real pair has " PAGEREF _T" and "oc2094306 \\h ".
  test.each<[string, (entry: string) => string, { ignoreFormatting?: boolean }]>([
    ['', (entry) => entry, {}],
    [', and its code is divided into other runs', (entry) =>
      entry.replace('_Toc1 \\h ', '_T</w:instrText></w:r><w:r><w:instrText xml:space="preserve">oc1 \\h '), {}],
    [', and the format of its code, which is not compared', (entry) =>
      entry.replace('<w:r><w:instrText', '<w:r><w:rPr><w:b/></w:rPr><w:instrText'), { ignoreFormatting: true }],
  ])('when only the page number of a contents entry changes, which is not compared%s', async (_name, rewrite, options) => {
    const revised = contents('Terms ', '10').split('</w:p>').map((entry) => entry.includes('PAGEREF') ? rewrite(entry) : entry).join('</w:p>');
    const { xml } = await redline(contents('Terms ', '3'), revised, options);
    expect(shape(xml)).toBe('{TOC \\h|\nTerms {PAGEREF _Toc1 \\h|3}\n}');
  });

  test('when it is the page number of a contents entry whose title changed too', async () => {
    const { xml } = await compare(contents('Terms ', '3'), contents('Notices ', '10'));
    expect(shape(xml)).toBe('{TOC \\h|\n[-Terms-][+Notices+] {PAGEREF _Toc1 \\h|[-3-][+10+]}\n}');
  });

  // Word was measured keeping a changed page number inside the field (#854). It changes without an edit.
  test.each([' PAGEREF _Ref1 \\h ', ' NUMPAGES ', ' PAGE '])('when it is a page number:%s', async (code) => {
    const { xml } = await compare(clause(completeField(code, '9')), clause(completeField(code, '10')));
    expect(shape(xml)).toBe(`Clause {${code.trim()}|[-9-][+10+]} applies.`);
  });

  test.each([' PAGE ', 'PAGE'])('when the result of a cross-reference holds a page number, and only that changes: "%s"', async (code) => {
    const outer = (number: string) => clause(fieldOver(REF, completeField(code, number)));
    const { xml } = await compare(outer('9'), outer('10'));
    expect(shape(xml)).toBe(`Clause {${REF.trim()}|{PAGE|[-9-][+10+]}} applies.`);
  });

  test('but the page number in an ordinary paragraph is compared, also beside a text box with a contents entry', async () => {
    const outer = (number: string) => p(`<w:hyperlink w:anchor="_Ref1">${text('See page ') + completeField(' PAGEREF _Ref1 \\h ', number)}</w:hyperlink>`
      + textBox(p(text('Terms'), 'TOC1')).replace(/^<w:p>|<\/w:p>$/gu, ''));
    const { xml } = await compare(outer('9'), outer('10'));
    expect(shape(xml)).toContain('See page {PAGEREF _Ref1 \\h|[-9-][+10+]}');
  });

  test('when a bookmark stands in its result', async () => {
    const marked = (number: string) => clause(fieldOver(REF,
      `<w:bookmarkStart w:id="5" w:name="Number"/>${text(number)}<w:bookmarkEnd w:id="5"/>`));
    const { xml } = await compare(marked('9'), marked('7'));
    expect(shape(xml)).toBe(`Clause {${REF.trim()}|<[-9-][+7+]>} applies.`);
  });

  test('when a comment is cited in its result', async () => {
    const body = async (number: string) => parseXml(await documentXml(await buildDocxFromBodyXml(
      clause(fieldOver(REF, text(number) + '<w:r><w:commentReference w:id="1"/></w:r>'))))).documentElement;
    const [original, revised] = [await body('9'), await body('7')];
    const { tree } = constructTaggedTree(original, revised);
    const xml = serializeTaggedTree(tree, createPreservePlan(original, revised, tree, { author: 'Comparator', date: '2026-01-01T00:00:00Z' }));
    expect(shape(xml)).toBe(`Clause {${REF.trim()}|[-9-][+7+]} applies.`);
    expect(parseXml(xml).getElementsByTagName('w:commentReference')).toHaveLength(1);
  });

  test('when an input already tracks a change in it', async () => {
    const tracked = `<w:ins w:id="5" w:author="Earlier" w:date="2026-01-01T00:00:00Z">${text('9')}</w:ins>`;
    const { xml } = await compare(clause(fieldOver(REF, tracked)), clause(fieldOver(REF, text('7'))));
    const earlier = Array.from(parseXml(xml).getElementsByTagName('w:ins')).filter((ins) => ins.getAttribute('w:author') === 'Earlier');
    expect(earlier.map((ins) => ins.textContent)).toEqual(['9']);
    expect(shape(xml)).toBe(`Clause {${REF.trim()}|[-[+9+]-][+7+]} applies.`);
  });

  test('when it is a simple field, which a tracked change cannot hold', async () => {
    const simple = (number: string) => clause(`<w:fldSimple w:instr="${REF}">${resultText(number)}</w:fldSimple>`);
    const { xml } = await compare(simple('9'), simple('7'));
    expect(shape(xml)).toBe(`Clause {{${REF.trim()}|[-9-][+7+]}} applies.`);
  });
});

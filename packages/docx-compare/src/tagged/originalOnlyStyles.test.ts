/**
 * A redline has the styles part of the revised document, but its deleted text
 * and the formatting that Reject All restores can name a style that only the
 * original defines. The redline then defines this style too (#2156).
 */

import { describe, expect, test } from 'vitest';
import { computeParagraphListLabels, DocxArchive, parseNumberingXml, parseStylesXml, parseXml } from '@usejunior/docx-core';
import { compareDocuments } from '../index.js';
import { elements, p, run, textBox, value } from '../testing/commentedDocuments.js';
import { compareForProof, finalPackageProofFailures } from '../testing/finalPackageProof.js';
import { buildStyled as build, compareStyled as compare, runIn, style, styled, styledTable as table } from '../testing/styledDocuments.js';
import { formatUnrepresentedChangeWarnings } from '../unrepresented-change-warnings.js';
import { rejectAllChanges, acceptAllChanges } from './trackChangesAcceptorAst.js';

const KEPT = 'The parties agree on the terms below.';
const NORMAL = '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>';
const BOLD = '<w:rPr><w:b/></w:rPr>';
const kept = p(run(KEPT));
const end = p(run('End.'));

const stylesOf = async (document: Uint8Array) => elements((await (await DocxArchive.load(document)).getStylesXml())!, 'style');
const definition = async (document: Uint8Array, id: string) =>
  (await stylesOf(document)).filter((element) => value(element, 'styleId') === id).map((element) => element.toString());
const valueIn = (xml: string, name: string) => elements(xml, name).map((element) => value(element, 'val'));

/** The list number and the text of each body paragraph. */
async function numbered(document: Uint8Array, resolve: (xml: string) => string): Promise<string[]> {
  const archive = await DocxArchive.load(document);
  const paragraphs = elements(resolve(await archive.getDocumentXml()), 'p');
  const numberingXml = await archive.getNumberingXml();
  const labels = computeParagraphListLabels(
    paragraphs, parseNumberingXml(numberingXml ? parseXml(numberingXml) : null), parseStylesXml(parseXml((await archive.getStylesXml())!)));
  return paragraphs.map((paragraph) => `${labels.get(paragraph)?.label ?? ''} ${paragraph.textContent}`.trim());
}

/** Compare, and hold every list number and every package check against the two documents. */
async function compareLists(original: Buffer, revised: Buffer) {
  const found = await compare(original, revised);
  expect(found.undefinedIds).toEqual([]);
  expect(await numbered(found.result.document, rejectAllChanges)).toEqual(await numbered(original, rejectAllChanges));
  expect(await numbered(found.result.document, acceptAllChanges)).toEqual(await numbered(revised, acceptAllChanges));
  const { result, bookmarkRenames } = await compareForProof(original, revised);
  expect(await finalPackageProofFailures(original, revised, result.document, { bookmarkRenames, unrepresentedChanges: result.unrepresentedChanges })).toEqual([]);
  return { ...found, numberingXml: (await found.redline.archive.getNumberingXml())! };
}

describe('a style that only the original defines', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.1.27
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.29
  test('is defined in the redline for deleted text, as the original has it', async () => {
    const old = style('paragraph', 'Old', 'Old Clause', BOLD) + style('character', 'Term', 'Old Term', '<w:rPr><w:i/></w:rPr>')
      + style('table', 'Grid', 'Old Grid', '<w:tblPr><w:tblInd w:w="5" w:type="dxa"/></w:tblPr>');
    const original = await build(kept + styled('Old', run('A deleted ') + runIn('Term', 'term')) + table('Grid', 'Deleted cell') + end, NORMAL + old);
    const found = await compare(original, await build(kept + end, NORMAL));
    expect(found.undefinedIds).toEqual([]);
    expect(found.rejected).toEqual(found.original);
    expect(found.accepted).toEqual(found.revised);
    for (const id of ['Old', 'Term', 'Grid']) expect(await definition(found.result.document, id)).toEqual(await definition(original, id));
  });

  test('is defined for the formatting that Reject All restores', async () => {
    const styles = (prefix: string) => NORMAL + style('paragraph', `${prefix}P`, `${prefix} P`) + style('character', `${prefix}R`, `${prefix} R`)
      + style('table', `${prefix}T`, `${prefix} T`);
    const body = (prefix: string) => styled(`${prefix}P`, runIn(`${prefix}R`, KEPT)) + table(`${prefix}T`, 'A kept cell') + end;
    const found = await compare(await build(body('Old'), styles('Old')), await build(body('New'), styles('New')));
    expect(found.changes).toEqual(expect.arrayContaining(['pPrChange', 'rPrChange', 'tblPrChange'].map((name) => `word/document.xml ${name}`)));
    expect(found.undefinedIds).toEqual([]);
    expect(found.rejected).toEqual(found.original);
    expect(found.accepted).toEqual(found.revised);
  });

  test.each(['header', 'footer', 'footnotes', 'endnotes', 'comments', 'text box'] as const)('is defined when only the %s uses it', async (place) => {
    const reference = place === 'footnotes' ? '<w:r><w:footnoteReference w:id="1"/></w:r>'
      : place === 'endnotes' ? '<w:r><w:endnoteReference w:id="1"/></w:r>'
        : place === 'comments' ? '<w:commentRangeStart w:id="1"/><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r>' : '';
    const document = (isOld: boolean) => {
      const story = p(run('Kept words.')) + (isOld ? styled('Old', run('Deleted words.')) : '');
      const [tag] = [{ footnotes: 'footnote', endnotes: 'endnote', comments: 'comment' }[place as string]];
      const attributes = place === 'comments' ? ' w:author="Ed" w:date="2026-01-01T00:00:00Z"' : '';
      return build(
        p(run(KEPT) + (place === 'comments' && !isOld ? '' : reference)) + (place === 'text box' ? textBox(story) : '') + end,
        NORMAL + (isOld ? style('paragraph', 'Old', 'Old') : ''),
        place === 'text box' || (place === 'comments' && !isOld) ? {} : { [place]: tag ? `<w:${tag} w:id="1"${attributes}>${story}</w:${tag}>` : story });
    };
    const found = await compare(await document(true), await document(false));
    expect([...found.redline.stories.values()].join('')).toContain('"Old"');
    expect(found.undefinedIds).toEqual([]);
    expect(found.rejected).toEqual(found.original);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  test('brings the styles that it is based on and linked to, and no others', async () => {
    const old = style('paragraph', 'Old', 'Old', '<w:basedOn w:val="Base"/><w:next w:val="Unused"/><w:link w:val="OldChar"/>')
      + style('paragraph', 'Base', 'Base', `<w:basedOn w:val="Normal"/><w:next w:val="Old"/>${BOLD}`)
      + style('character', 'OldChar', 'Old Char', '<w:link w:val="Old"/>') + style('paragraph', 'Unused', 'Unused');
    const revisedStyles = NORMAL + style('paragraph', 'New', 'New', '<w:rPr><w:i/></w:rPr>');
    const found = await compare(await build(kept + styled('Old', run('Deleted.')) + end, NORMAL + old), await build(kept + end, revisedStyles));
    expect([...found.redline.names.keys()]).toEqual(['Normal', 'New', 'Old', 'Base', 'OldChar']);
    const [copy] = await definition(found.result.document, 'Old');
    expect([valueIn(copy!, 'basedOn'), valueIn(copy!, 'link'), valueIn(copy!, 'next')]).toEqual([['Base'], ['OldChar'], []]);
    expect(valueIn((await definition(found.result.document, 'Base'))[0]!, 'next')).toEqual(['Old']);
    const revised = await build(kept, revisedStyles);
    for (const id of ['Normal', 'New']) expect(await definition(found.result.document, id)).toEqual(await definition(revised, id));
  });

  test('is not linked to a style that the revised document defines', async () => {
    const link = style('character', 'OldChar', 'Old Char', '<w:link w:val="Old"/>');
    const found = await compare(
      await build(kept + styled('Old', run('Deleted.')) + end, style('paragraph', 'Old', 'Old', '<w:link w:val="OldChar"/>') + link),
      await build(kept + end, style('character', 'OldChar', 'Old Char')));
    expect(valueIn((await definition(found.result.document, 'Old'))[0]!, 'link')).toEqual([]);
  });

  test('does not become the default style', async () => {
    const document = (id: string, isOld: boolean) => build(kept + (isOld ? styled(id, run('Deleted.')) : '') + end,
      `<w:style w:type="paragraph" w:default="1" w:styleId="${id}"><w:name w:val="${id}"/>${BOLD}</w:style>`);
    const found = await compare(await document('Standaard', true), await document('Body', false));
    const defaults = (await stylesOf(found.result.document)).filter((element) => value(element, 'default') !== undefined);
    expect(defaults.map((element) => value(element, 'styleId'))).toEqual(['Body']);
    expect(found.undefinedIds).toEqual([]);
  });

  test('gets another name, and no aliases, when the redline has a style of that name', async () => {
    const found = await compare(
      await build(kept + styled('a1', run('Deleted.')) + end, style('paragraph', 'a1', 'Clause', '<w:aliases w:val="cl"/>')),
      await build(kept + end, style('character', 'a2', 'clause')));
    expect(found.redline.names.get('a1')).toBe('Clause_original');
    expect(valueIn((await definition(found.result.document, 'a1'))[0]!, 'aliases')).toEqual([]);
  });

  test('does not change the look of text of the revised document that names it without a definition', async () => {
    const found = await compare(
      await build(styled('Old', run(KEPT)) + styled('Old', run('Deleted.')) + end, NORMAL + style('paragraph', 'Old', 'Old', BOLD)),
      await build(styled('Old', run(KEPT)) + end, NORMAL));
    expect(found.redline.names.get('Old_original')).toBe('Old');
    expect(found.redline.names.has('Old')).toBe(false);
    const [first] = elements(found.redline.stories.get('word/document.xml')!, 'p');
    const [change] = elements(first!.toString(), 'pPrChange');
    expect(valueIn(change!.toString(), 'pStyle')).toEqual(['Old_original']);
    expect(valueIn(first!.toString(), 'pStyle')).toEqual(['Old', 'Old_original']);
    expect(found.accepted).toEqual(found.revised);
    expect(found.rejected).toEqual(found.original);
  });

  test('gets no id that the revised document names without a definition', async () => {
    const found = await compare(
      await build(kept + styled('X', run('Deleted.')) + end, NORMAL + style('paragraph', 'X', 'Old', BOLD)),
      await build(kept + styled('X', run('One.')) + styled('X_original', run('Two.')) + end, NORMAL));
    expect([...found.redline.names.keys()]).toEqual(['Normal', 'X_original_']);
    expect(found.accepted).toEqual(found.revised);
  });

  test('is kept apart from a style of another type with its id', async () => {
    const found = await compare(
      await build(kept + styled('X', run('Deleted.')) + end, style('paragraph', 'X', 'Clause')),
      await build(p(runIn('X', KEPT)) + end, style('character', 'X', 'Term')));
    expect(found.redline.names.get('X')).toBe('Term');
    expect(found.redline.names.get('X_original')).toBe('Clause');
    expect(found.rejected).toEqual(found.original);
  });

  test('keeps its own tracked change under an id that nothing else has', async () => {
    const change = '<w:rPr><w:b/><w:rPrChange w:id="1" w:author="Ed"><w:rPr><w:i/></w:rPr></w:rPrChange></w:rPr>';
    const tracked = p(`<w:ins w:id="1" w:author="Ed">${run('Added.')}</w:ins>${run(KEPT)}`);
    const found = await compare(
      await build(tracked + styled('Old', run('Deleted.')) + end, style('paragraph', 'Old', 'Old', change)), await build(tracked + end, NORMAL));
    const [record] = elements((await definition(found.result.document, 'Old'))[0]!, 'rPrChange');
    const ids = elements(found.redline.stories.get('word/document.xml')!, 'ins', 'del', 'rPrChange', 'pPrChange').map((element) => value(element, 'id'));
    expect(value(record!, 'author')).toBe('Ed');
    expect(ids).not.toContain(value(record!, 'id'));
  });

  test('is defined when formatting is not compared', async () => {
    const { document } = await compareDocuments(
      await build(kept + styled('Old', run('Deleted.')) + end, NORMAL + style('paragraph', 'Old', 'Old')), await build(kept + end, NORMAL),
      { ignoreFormatting: true });
    expect(await definition(document, 'Old')).toHaveLength(1);
  });

  test('is still listed, in words that are true for Accept All and Reject All', async () => {
    const found = await compare(
      await build(kept + styled('Old', run('Deleted.')) + end, NORMAL + style('paragraph', 'Old', 'Old')), await build(kept + end, NORMAL));
    expect(found.styleChanges).toEqual(['removed Old w:style']);
    expect(formatUnrepresentedChangeWarnings(found.result.unrepresentedChanges)).toEqual([
      'Unrepresented change: removed paragraph style Old in word/styles.xml has no tracked-change markup in the redline; '
      + 'the redline defines it only if deleted text, earlier formatting or another such style needs it, and then Accept All keeps the definition. '
      + 'Review that part manually.',
    ]);
  });

  test('leaves the styles and lists of the revised document alone when the redline does not use it', async () => {
    const revised = await build(kept + end, NORMAL, { numbering: '' });
    const found = await compare(await build(kept + p(run('Deleted.')) + end, NORMAL + style('paragraph', 'Old', 'Old')), revised);
    const [redline, source] = [found.redline.archive, await DocxArchive.load(revised)];
    expect(await redline.getStylesXml()).toBe(await source.getStylesXml());
    expect(await redline.getNumberingXml()).toBe(await source.getNumberingXml());
  });
});

const level = (ilvl: number, text: string, pStyle?: string) => `<w:lvl w:ilvl="${ilvl}"><w:start w:val="1"/><w:numFmt w:val="decimal"/>`
  + `${pStyle ? `<w:pStyle w:val="${pStyle}"/>` : ''}<w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/></w:lvl>`;
const abstractNum = (id: number, nsid: string, inner: string) =>
  `<w:abstractNum w:abstractNumId="${id}"><w:nsid w:val="${nsid}"/><w:multiLevelType w:val="multilevel"/>${inner}</w:abstractNum>`;
const num = (id: number, abstractId: number, inner = '') => `<w:num w:numId="${id}"><w:abstractNumId w:val="${abstractId}"/>${inner}</w:num>`;
const listed = (id: string, numId: number, ilvl?: number, inner = '') => style('paragraph', id, id,
  `${inner}<w:pPr><w:numPr>${ilvl === undefined ? '' : `<w:ilvl w:val="${ilvl}"/>`}<w:numId w:val="${numId}"/></w:numPr></w:pPr>`);

// @conformance ECMA-376 edition 5, Part 1 § 17.9.15
// @conformance ECMA-376 edition 5, Part 1 § 17.9.23
describe('a numbered style that only the original defines', () => {
  const clause = listed('Clause', 1);
  const clauses = abstractNum(0, '0000AAAA', level(0, '%1.', 'Clause')) + num(1, 0);
  const oldBody = styled('Clause', run('Kept clause')) + styled('Recital', run('First recital')) + styled('Recital', run('Second recital')) + end;
  const newBody = styled('Clause', run('Kept clause')) + end;

  test('brings its list under ids of its own', async () => {
    const original = await build(oldBody, clause + listed('Recital', 1).replace('numId w:val="1"', 'numId w:val="2"'), {
      numbering: abstractNum(0, '0000AAAA', level(0, '%1.', 'Clause')) + abstractNum(1, '0000BBBB', level(0, '(%1)', 'Recital')) + num(1, 0) + num(2, 1),
    });
    // In the revised document, 1 and 2 are other lists.
    const numbering = abstractNum(0, '0000AAAA', level(0, '%1.', 'Clause')) + abstractNum(1, '0000CCCC', level(0, 'Other %1')) + num(1, 0) + num(2, 1);
    const { numberingXml, result } = await compareLists(original, await build(newBody, clause, { numbering }));
    expect(elements(numberingXml, 'num').map((element) => value(element, 'numId'))).toEqual(['1', '2', '3']);
    expect(elements(numberingXml, 'abstractNum').map((element) => value(element, 'abstractNumId'))).toEqual(['0', '1', '2']);
    expect(valueIn((await definition(result.document, 'Recital'))[0]!, 'numId')).toEqual(['3']);
  });

  test('brings its list when the revised document has no lists at all', async () => {
    await compareLists(
      await build(kept + styled('Recital', run('First recital')) + end, listed('Recital', 1),
        { numbering: abstractNum(0, '0000BBBB', level(0, '(%1)', 'Recital')) + num(1, 0) }),
      await build(kept + end, NORMAL));
  });

  test('counts with the paragraphs that stay when both documents have its list', async () => {
    const list = (id: number, isOld: boolean) =>
      abstractNum(id, '0000AAAA', level(0, '%1.', 'Clause') + level(1, '%1.%2', isOld ? 'Sub' : undefined)) + num(id + 1, id);
    const sub = styled('Sub', run('Deleted subclause'));
    const { numberingXml } = await compareLists(
      await build(styled('Clause', run('One')) + styled('Clause', run('Two')) + sub + sub + end, clause + listed('Sub', 1, 1), { numbering: list(0, true) }),
      await build(styled('Clause', run('One')) + styled('Clause', run('Two')) + end, listed('Clause', 8), { numbering: list(7, false) }));
    expect(elements(numberingXml, 'abstractNum')).toHaveLength(1);
  });

  test('has a copy of the list when the revised list links its level to another style', async () => {
    const { numberingXml } = await compareLists(
      await build(oldBody, clause + listed('Recital', 2), {
        numbering: abstractNum(0, '0000AAAA', level(0, '%1.', 'Clause')) + abstractNum(1, '0000BBBB', level(0, '(%1)', 'Recital')) + num(1, 0) + num(2, 1),
      }),
      await build(newBody + styled('Other', run('Added')), clause + listed('Other', 2), {
        numbering: abstractNum(0, '0000AAAA', level(0, '%1.', 'Clause')) + abstractNum(1, '0000BBBB', level(0, '(%1)', 'Other')) + num(1, 0) + num(2, 1),
      }));
    // One list has one identity.
    expect(valueIn(numberingXml, 'nsid')).toEqual(['0000AAAA', '0000BBBB']);
  });

  test('takes over no style of the revised document into its list', async () => {
    const plain = style('paragraph', 'Plain', 'Plain');
    const mixed = abstractNum(3, '0000BBBB', level(0, '(%1)', 'Recital') + level(1, '%2)', 'Plain')) + num(5, 3);
    const { numberingXml } = await compareLists(
      await build(oldBody, clause + plain + listed('Recital', 5), { numbering: abstractNum(0, '0000AAAA', level(0, '%1.', 'Clause')) + mixed + num(1, 0) }),
      await build(newBody, clause + plain, { numbering: clauses }));
    expect(valueIn(numberingXml, 'pStyle')).toEqual(['Clause', 'Recital']);
  });

  test('has no number when the original names a list that it does not define', async () => {
    const { result } = await compareLists(
      await build(kept + styled('Recital', run('No number')) + end, listed('Recital', 1), { numbering: '' }),
      await build(kept + styled('Clause', run('Added')) + end, clause, { numbering: clauses }));
    expect(valueIn((await definition(result.document, 'Recital'))[0]!, 'numId')).toEqual(['0']);
  });

  /** `Recital` reaches its levels through the numbering style `Lists`. */
  const numberingStyle = style('numbering', 'Lists', 'Lists', '<w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>');
  const indirect = abstractNum(0, '0000AAAA', `<w:styleLink w:val="Lists"/>${level(0, '(%1)', 'Recital')}`)
    + abstractNum(1, '0000BBBB', '<w:numStyleLink w:val="Lists"/>') + num(1, 0) + num(2, 1);

  /** The definition that the list of `Recital` in the redline has. */
  const listOf = async (document: Uint8Array) => {
    const numberingXml = (await (await DocxArchive.load(document)).getNumberingXml())!;
    const [numId] = valueIn((await definition(document, 'Recital'))[0]!, 'numId');
    const instance = elements(numberingXml, 'num').find((element) => value(element, 'numId') === numId)!.toString();
    const bound = elements(numberingXml, 'abstractNum').find((element) => value(element, 'abstractNumId') === valueIn(instance, 'abstractNumId')[0])!;
    return { instance, bound: bound.toString() };
  };

  test.each([
    ['', numberingStyle],
    [' that is based on another one', style('numbering', 'Lists', 'Lists', '<w:basedOn w:val="BaseLists"/>') + numberingStyle.replaceAll('"Lists"', '"BaseLists"')],
  ])('brings the levels that its list takes from a numbering style%s, linked to it', async (_label, listStyles) => {
    const { result } = await compare(
      await build(kept + styled('Recital', run('First recital')) + end, listed('Recital', 2) + listStyles, { numbering: indirect }),
      await build(kept + end, NORMAL, { numbering: abstractNum(0, '0000CCCC', level(0, 'Other %1')) + num(1, 0) }));
    const { bound } = await listOf(result.document);
    expect([valueIn(bound, 'lvlText'), valueIn(bound, 'pStyle')]).toEqual([['(%1)'], ['Recital']]);
    expect(await numbered(result.document, rejectAllChanges)).toEqual([KEPT, '(1) First recital', 'End.']);
  });

  test('gives its paragraph style no id that a list of the revised document names without a definition', async () => {
    const found = await compare(
      await build(kept + styled('Recital', run('Deleted.')) + end, NORMAL + style('paragraph', 'Recital', 'Recital')),
      await build(kept + end, NORMAL, { numbering: abstractNum(0, '0000CCCC', level(0, '%1.', 'Recital')) + num(1, 0) }));
    expect([...found.redline.names.keys()]).toEqual(['Normal', 'Recital_original']);
  });

  test('gives its list no id that the revised document names without a definition', async () => {
    const inText = p(`<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr></w:pPr>${run(KEPT)}`);
    const revisedStyles = NORMAL + listed('Other', 4);
    // Instance 2 names definition 1, which does not exist.
    const { numberingXml } = await compareLists(
      await build(inText + styled('Recital', run('First recital')) + end, listed('Recital', 1) + revisedStyles,
        { numbering: abstractNum(0, '0000BBBB', level(0, '(%1)', 'Recital')) + num(1, 0) }),
      await build(inText + end, revisedStyles, { numbering: abstractNum(0, '0000CCCC', level(0, 'Other %1')) + num(1, 0) + num(2, 1) }));
    expect(elements(numberingXml, 'num').map((element) => value(element, 'numId'))).toEqual(['1', '2', '5']);
    expect(elements(numberingXml, 'abstractNum').map((element) => value(element, 'abstractNumId'))).toEqual(['0', '2']);
  });

  const lists = (inner: string, override = '') => ({ numbering: abstractNum(0, '0000AAAA', inner) + num(1, 0, override) });
  const restart = (at: number) => `<w:lvlOverride w:ilvl="0"><w:startOverride w:val="${at}"/></w:lvlOverride>`;
  test.each([
    ['the level text', lists(level(0, '(%1)')), lists(level(0, '%1.'))],
    ['the number format', lists(level(0, '%1.').replace('decimal', 'lowerLetter')), lists(level(0, '%1.'))],
    ['the start', lists(level(0, '%1.').replace('<w:start w:val="1"/>', '<w:start w:val="3"/>')), lists(level(0, '%1.'))],
    ['the start of the instance', lists(level(0, '%1.'), restart(5)), lists(level(0, '%1.'), restart(1))],
  ])('shows its own numbers when both documents have its list and %s differs', async (_label, before, after) => {
    await compareLists(
      await build(kept + styled('Recital', run('First recital')) + end, NORMAL + listed('Recital', 1), before),
      await build(kept + end, NORMAL, after));
  });

  test.each([
    ['is counted with the paragraphs that stay when the lists differ only in a level that it does not use', '', 1],
    ['has a copy of the list when the lists differ in the level that a paragraph sets itself', '<w:numPr><w:ilvl w:val="1"/></w:numPr>', 2],
  ])('%s', async (_label, ownLevel, definitions) => {
    const recital = p(`<w:pPr><w:pStyle w:val="Recital"/>${ownLevel}</w:pPr>${run('Deleted recital')}`);
    const { numberingXml } = await compareLists(
      await build(styled('Clause', run('Kept clause')) + recital + end, clause + listed('Recital', 1), lists(level(0, '%1.') + level(1, '%2)'))),
      await build(newBody, clause, lists(level(0, '%1.') + level(1, 'Other %2'))));
    expect(elements(numberingXml, 'abstractNum')).toHaveLength(definitions);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.9.23
  test('has a level that is linked to it when only the instance of the list links the level', async () => {
    const linked = (id: string) => lists(level(0, '%1.'), `<w:lvlOverride w:ilvl="0">${level(0, '%1.', id)}</w:lvlOverride>`);
    const { result } = await compareLists(
      await build(kept + styled('Recital', run('First recital')) + end, NORMAL + listed('Recital', 1), linked('Recital')),
      await build(kept + styled('Other', run('Added')) + end, NORMAL + listed('Other', 1), linked('Other')));
    expect(valueIn((await listOf(result.document)).instance, 'pStyle')).toEqual(['Recital']);
  });

  test('has a copy of the list when the revised list links the level of a style based on it to another style', async () => {
    const base = listed('Base', 1);
    const sub = style('paragraph', 'Sub', 'Sub', '<w:basedOn w:val="Base"/><w:pPr><w:numPr><w:ilvl w:val="1"/></w:numPr></w:pPr>');
    const { result, numberingXml } = await compareLists(
      await build(kept + styled('Sub', run('Deleted')) + end, NORMAL + base + sub, lists(level(0, '%1.', 'Base') + level(1, '%1.%2', 'Sub'))),
      await build(kept + end, NORMAL + style('paragraph', 'Other', 'Other'), lists(level(0, '%1.') + level(1, '%1.%2', 'Other'))));
    expect(valueIn((await definition(result.document, 'Base'))[0]!, 'numId')).toEqual(['2']);
    expect(valueIn(numberingXml, 'pStyle')).toEqual(['Other', 'Base', 'Sub']);
  });

  test('is counted with the paragraphs that stay when another paragraph of the style has a list of its own', async () => {
    const other = abstractNum(1, '0000BBBB', level(0, '%1)') + level(1, '%2)'));
    const document = (text: string, body: string, styles: string) => build(styled('Clause', run('Kept clause')) + body + end, styles,
      { numbering: abstractNum(0, '0000AAAA', level(0, '%1.') + level(1, text)) + other + num(1, 0) + num(2, 1) });
    const own = p(`<w:pPr><w:pStyle w:val="Recital"/><w:numPr><w:ilvl w:val="1"/><w:numId w:val="2"/></w:numPr></w:pPr>${run('Own list')}`);
    await compareLists(
      await document('%2)', styled('Recital', run('Deleted recital')) + own, clause + listed('Recital', 1)), await document('Other %2', '', clause));
  });

  test('is counted with the paragraphs around it when the documents write the same start in two ways', async () => {
    const around = (inner: string) => styled('Clause', run('Before')) + inner + styled('Clause', run('After')) + end;
    const original = await build(around(styled('Recital', run('Deleted recital'))), clause + listed('Recital', 1), lists(level(0, '%1.'), restart(5)));
    const revised = await build(around(''), clause, lists(level(0, '%1.').replace('<w:start w:val="1"/>', '<w:start w:val="5"/>')));
    const { result } = await compareLists(original, revised);
    expect(await numbered(result.document, rejectAllChanges)).toEqual(['5. Before', '6. Deleted recital', '7. After', 'End.']);
  });

  test.each([
    ['only the revised document', '', restart(5), ['5. Before', '6. Deleted recital', '7. After', 'End.']],
    ['only the original', restart(5), '', ['5. Before', '5. Deleted recital', '6. After', 'End.']],
  ])('keeps the numbers of the original when %s starts one of two instances of the list again', async (_label, before, after, expected) => {
    const definition = abstractNum(0, '0000AAAA', level(0, '%1.').replace('<w:start w:val="1"/>', '<w:start w:val="5"/>'));
    const around = (inner: string) => styled('Clause', run('Before')) + inner + styled('Clause', run('After')) + end;
    const numbering = (override: string) => ({ numbering: definition + num(1, 0) + num(2, 0, override) });
    const { result } = await compareLists(
      await build(around(styled('Recital', run('Deleted recital'))), clause + listed('Recital', 2), numbering(before)),
      await build(around(''), clause, numbering(after)));
    expect(await numbered(result.document, rejectAllChanges)).toEqual(expected);
  });

  // `computeParagraphListLabels` does not apply a replaced level, so this reads the instance.
  test('has an instance of its own when only the revised instance replaces the level text', async () => {
    const { result } = await compareLists(
      await build(kept + styled('Recital', run('First recital')) + end, NORMAL + listed('Recital', 1), lists(level(0, '%1.'))),
      await build(kept + end, NORMAL, lists(level(0, '%1.'), `<w:lvlOverride w:ilvl="0">${level(0, '(%1)')}</w:lvlOverride>`)));
    const { instance, bound } = await listOf(result.document);
    expect([valueIn(instance, 'lvlText'), valueIn(bound, 'lvlText')]).toEqual([[], ['%1.']]);
  });
});

/**
 * Word and other editors can write another id for the same style, for example
 * after a save in another interface language: `Sisluet1` in one file and `TOC1`
 * in the other, both named "toc 1". A redline then uses one id for the style,
 * the one that it defines (#2156).
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts, completeField } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';
import { elements, p, run, textBox, value } from '../testing/commentedDocuments.js';
import { withRevisedStyleIds } from './sharedStyleIds.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const { W_NS, R_NS } = OOXML;

type StyleType = 'paragraph' | 'character' | 'table' | 'numbering';
const style = (type: StyleType, id: string, name: string, inner = '') =>
  `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${name}"/>${inner}</w:style>`;
const styled = (id: string, content: string) => p(`<w:pPr><w:pStyle w:val="${id}"/></w:pPr>${content}`);
const runIn = (id: string, text: string) => `<w:r><w:rPr><w:rStyle w:val="${id}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const table = (id: string, text: string) =>
  `<w:tbl><w:tblPr><w:tblStyle w:val="${id}"/><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>`
  + `<w:tr><w:tc><w:tcPr><w:tcW w:w="5000" w:type="dxa"/></w:tcPr>${p(run(text))}</w:tc></w:tr></w:tbl>`;

/** The ids with which the two documents name the same styles. */
const FINNISH = { toc: 'Sisluet1', caption: 'Kuvaotsikko', link: 'Hyperlinkki', grid: 'TaulukkoRuudukko', list: 'Luettelo' };
const ENGLISH = { toc: 'TOC1', caption: 'Caption', link: 'Hyperlink', grid: 'TableGrid', list: 'ListStyle' };
type Ids = typeof FINNISH;
const stylesOf = (ids: Ids) => style('paragraph', 'Normal', 'Normal')
  + style('paragraph', ids.caption, 'caption', `<w:basedOn w:val="Normal"/><w:next w:val="${ids.toc}"/>`)
  + style('paragraph', ids.toc, 'toc 1', `<w:basedOn w:val="${ids.caption}"/>`)
  + style('character', ids.link, 'Hyperlink', '<w:rPr><w:u w:val="single"/></w:rPr>')
  + style('table', ids.grid, 'Table Grid')
  + style('numbering', ids.list, 'My List', '<w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>');

interface Stories { header?: string; footer?: string; footnotes?: string; endnotes?: string; comments?: string; numbering?: string }
const ROOTS: Record<keyof Stories, string> = {
  header: 'hdr', footer: 'ftr', footnotes: 'footnotes', endnotes: 'endnotes', comments: 'comments', numbering: 'numbering',
};

function build(bodyXml: string, stylesXml: string, stories: Stories = {}): Promise<Buffer> {
  const parts = [
    { name: 'styles', xml: `<w:styles xmlns:w="${W_NS}">${stylesXml}</w:styles>` },
    ...(Object.entries(stories) as Array<[keyof Stories, string]>).map(([name, xml]) =>
      ({ name, xml: `<w:${ROOTS[name]} xmlns:w="${W_NS}">${xml}</w:${ROOTS[name]}>` })),
  ];
  const references = (['header', 'footer'] as const).filter((name) => stories[name] !== undefined)
    .map((name) => `<w:${name}Reference w:type="default" r:id="rId_${name}"/>`).join('');
  return buildDocxWithAncillaryParts({
    bodyXml, sectPrXml: `<w:sectPr>${references}</w:sectPr>`,
    relationships: parts.map(({ name }) => ({ id: `rId_${name}`, type: `${R_NS}/${name}`, target: `${name}.xml` })),
    parts: parts.map(({ name, xml }) => ({
      path: `word/${name}.xml`, xml,
      contentType: `application/vnd.openxmlformats-officedocument.wordprocessingml.${name}+xml`,
    })),
  });
}

const REFERENCES = ['pStyle', 'rStyle', 'tblStyle'];
const STORIES = ['document', 'header', 'footer', 'footnotes', 'endnotes', 'comments'].map((name) => `word/${name}.xml`);
const CHANGES = ['ins', 'del', 'moveFrom', 'moveTo', 'pPrChange', 'rPrChange', 'tblPrChange'];

async function storiesOf(document: Uint8Array): Promise<{ archive: DocxArchive; stories: Map<string, string>; names: Map<string, string> }> {
  const archive = await DocxArchive.load(document);
  const stories = new Map<string, string>();
  for (const path of STORIES) {
    const xml = await archive.getFile(path);
    if (xml) stories.set(path, xml);
  }
  const names = new Map(elements((await archive.getStylesXml())!, 'style').map((element) =>
    [value(element, 'styleId')!, value(elements(element.toString(), 'name')[0]!, 'val')!]));
  return { archive, stories, names };
}

/** The text of each story with the names of its styles before the words they apply to. */
function reading(xml: string, names: ReadonlyMap<string, string>): string {
  let last = '';
  return elements(xml, 'p', 'r', 't', ...REFERENCES).map((element) => {
    if (element.localName === 'p') { last = ''; return '\n'; }
    if (element.localName === 't') return element.textContent;
    if (element.localName !== 'r') {
      const name = `<${names.get(value(element, 'val')!) ?? `undefined ${value(element, 'val')}`}>`;
      if (element.localName !== 'rStyle') return name;
      const repeated = name === last;
      last = name;
      return repeated ? '' : name;
    }
    if (!elements(element.toString(), 'rStyle').length) last = '';
    return '';
  }).join('');
}

/**
 * Compare. The redline refers to no style that it does not define, and each
 * projection has the text of its input with the same styles, by name.
 */
async function compare(original: Buffer, revised: Buffer) {
  const result = await compareDocuments(original, revised, { author: 'Comparison', date: new Date('2026-01-01T00:00:00Z'), revisionFidelity: true });
  const redline = await storiesOf(result.document);
  const [before, after] = [await storiesOf(original), await storiesOf(revised)];
  const undefinedIds = [...redline.stories.values()].flatMap((xml) => elements(xml, ...REFERENCES))
    .map((element) => value(element, 'val')!).filter((id) => !redline.names.has(id));
  const project = ({ stories, names }: typeof redline, resolve: (xml: string) => string) =>
    Object.fromEntries([...stories].filter(([path]) => path !== 'word/comments.xml').map(([path, xml]) => [path, reading(resolve(xml), names)]));
  return {
    result,
    undefinedIds,
    changes: [...redline.stories].flatMap(([path, xml]) => elements(xml, ...CHANGES).map(({ localName }) => `${path} ${localName}`)),
    styleChanges: (result.unrepresentedChanges ?? []).filter(({ scope }) => scope === 'style')
      .map(({ kind, style: found }) => `${kind} ${found!.styleId} ${found!.elements.join(' ')}`),
    redline,
    rejected: project(redline, rejectAllChanges), original: project(before, rejectAllChanges),
    accepted: project(redline, acceptAllChanges), revised: project(after, acceptAllChanges),
  };
}

const KEPT = 'The parties agree on the terms below.';
const contents = (ids: Ids, { isOld }: { isOld: boolean }) => (isOld ? styled(ids.toc, run('Old contents entry')) : '')
  + styled(ids.caption, run(KEPT)) + p(run('See ') + runIn(ids.link, isOld ? 'the old address' : 'the new address') + run('.'))
  + table(ids.grid, isOld ? 'Old cell' : 'New cell') + p(run('End.'));

describe('one style with different ids in the two documents', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.1.27
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.29
  test('the redline refers to no style that it does not define', async () => {
    const { undefinedIds } = await compare(
      await build(contents(FINNISH, { isOld: true }), stylesOf(FINNISH)), await build(contents(ENGLISH, { isOld: false }), stylesOf(ENGLISH)));
    expect(undefinedIds).toEqual([]);
  });

  test('Reject All and Accept All give each text the style, by name, that it had', async () => {
    const found = await compare(
      await build(contents(FINNISH, { isOld: true }), stylesOf(FINNISH)), await build(contents(ENGLISH, { isOld: false }), stylesOf(ENGLISH)));
    expect(found.rejected).toEqual(found.original);
    expect(found.accepted).toEqual(found.revised);
    expect(found.original['word/document.xml']).toContain('<toc 1>Old contents entry');
  });

  test('another id alone is no change', async () => {
    const found = await compare(
      await build(contents(FINNISH, { isOld: true }), stylesOf(FINNISH)), await build(contents(ENGLISH, { isOld: true }), stylesOf(ENGLISH)));
    expect(found.changes).toEqual([]);
    expect(found.result.unrepresentedChanges).toBeUndefined();
    expect(found.result.stats.styleDefinitionChanges).toBe(0);
  });

  test('a real change of style is tracked, with an id that the redline defines', async () => {
    const found = await compare(
      await build(styled(FINNISH.toc, run(KEPT)) + p(run('End.')), stylesOf(FINNISH)),
      await build(styled(ENGLISH.caption, run(KEPT)) + p(run('End.')), stylesOf(ENGLISH)));
    expect(found.changes).toEqual(['word/document.xml pPrChange']);
    expect(found.undefinedIds).toEqual([]);
    expect(found.rejected).toEqual(found.original);
    expect(found.accepted).toEqual(found.revised);
  });

  test('two styles that exchanged their ids stay apart', async () => {
    const both = (one: string, two: string) => style('paragraph', one, 'Clause') + style('paragraph', two, 'Remark');
    const found = await compare(
      await build(styled('a1', run(KEPT)) + styled('a2', run('An old remark.')) + p(run('End.')), both('a1', 'a2')),
      await build(styled('a2', run(KEPT)) + p(run('End.')), both('a2', 'a1')));
    expect(found.changes.filter((change) => change.endsWith('PrChange'))).toEqual([]);
    expect(found.rejected).toEqual(found.original);
    expect(found.accepted).toEqual(found.revised);
  });

  test('a style that only the original has gives up an id that now names another of its styles', async () => {
    const found = await compare(
      await build(styled('a1', run(KEPT)) + styled('a2', run('An old remark.')) + p(run('End.')),
        style('paragraph', 'a1', 'Clause') + style('paragraph', 'a2', 'Remark')),
      await build(styled('a2', run(KEPT)) + p(run('End.')), style('paragraph', 'a2', 'Clause')));
    // As for any style that the revised document does not have, the redline does not define it.
    expect(found.undefinedIds).toEqual(['a2_original']);
    expect(found.styleChanges).toEqual(['removed a2_original w:style']);
    expect(found.changes.filter((change) => change.endsWith('PrChange'))).toEqual([]);
    expect(found.rejected['word/document.xml']).toContain(`<Clause>${KEPT}`);
    expect(found.rejected['word/document.xml']).not.toContain('<Clause>An old remark.');
  });

  test('text that already names an undefined id is not given the style that gets this id', async () => {
    const document = (id: string) => build(styled('Clause', run(KEPT)), style('paragraph', id, 'Clause', '<w:rPr><w:b/></w:rPr>'));
    const found = await compare(await document('OldClause'), await document('Clause'));
    expect(found.rejected['word/document.xml']).not.toContain('<Clause>');
    expect(found.accepted['word/document.xml']).toContain(`<Clause>${KEPT}`);
    expect(found.changes).toContain('word/document.xml pPrChange');
  });

  test('a document that writes the namespace with another prefix follows the same rule', async () => {
    const archive = await DocxArchive.load(await build(styled('Sisluet1', run(KEPT)) + styled('Sisluet1', run('Gone.')), style('paragraph', 'Sisluet1', 'toc 1')));
    for (const path of ['word/document.xml', 'word/styles.xml']) {
      archive.setFile(path, (await archive.getFile(path))!.replace(/<(\/?)w:/gu, '<$1x:').replaceAll(' w:', ' x:').replace('xmlns:w=', 'xmlns:x='));
    }
    const found = await compare(await archive.save(), await build(styled('TOC1', run(KEPT)), style('paragraph', 'TOC1', 'toc 1')));
    expect(found.undefinedIds).toEqual([]);
    expect(found.rejected['word/document.xml']).toContain('<toc 1>Gone.');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.9.23
  test('headers, footers, notes, comments and numbering levels follow the same rule', async () => {
    const story = (ids: Ids, words: string) => styled(ids.caption, run(`${words} `) + runIn(ids.link, 'kept link'));
    const document = (ids: Ids, words: string) => build(
      styled(ids.caption, run(KEPT) + '<w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:endnoteReference w:id="1"/></w:r>'
        + '<w:commentRangeStart w:id="1"/>' + run('noted') + '<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r>')
        + p('<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' + run('End.')),
      stylesOf(ids),
      {
        header: story(ids, `${words} header`), footer: story(ids, `${words} footer`),
        footnotes: `<w:footnote w:id="1">${story(ids, `${words} footnote`)}</w:footnote>`,
        endnotes: `<w:endnote w:id="1">${story(ids, `${words} endnote`)}</w:endnote>`,
        comments: `<w:comment w:id="1" w:author="Ed" w:date="2026-01-01T00:00:00Z">${story(ids, 'Check this')}</w:comment>`,
        numbering: `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/><w:styleLink w:val="${ids.list}"/>`
          + `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:pStyle w:val="${ids.toc}"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>`
          + '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>',
      },
    );
    const found = await compare(await document(FINNISH, 'Old'), await document(ENGLISH, 'New'));
    expect(found.undefinedIds).toEqual([]);
    expect(found.rejected).toEqual(found.original);
    expect(found.accepted).toEqual(found.revised);
    expect(found.changes.filter((change) => change.endsWith('PrChange') || change.startsWith('word/document'))).toEqual([]);
    expect(new Set(found.changes.map((change) => change.split(' ')[0]))).toEqual(
      new Set(['header', 'footer', 'footnotes', 'endnotes'].map((name) => `word/${name}.xml`)));
    expect(elements(found.redline.stories.get('word/comments.xml')!, 'comment')).toHaveLength(1);
    expect(found.result.unrepresentedChanges).toBeUndefined();
  });

  test('text boxes and changes that the original already tracks follow the same rule', async () => {
    const body = (ids: Ids, word: string) => textBox(styled(ids.caption, run(`${word} words in a box`)))
      + p(`<w:pPr><w:pStyle w:val="${ids.caption}"/><w:pPrChange w:id="70" w:author="Ed"><w:pPr><w:pStyle w:val="${ids.toc}"/></w:pPr></w:pPrChange></w:pPr>${run(KEPT)}`)
      + p(run('End.'));
    const found = await compare(await build(body(FINNISH, 'Old'), stylesOf(FINNISH)), await build(body(ENGLISH, 'New'), stylesOf(ENGLISH)));
    expect(found.undefinedIds).toEqual([]);
    expect(found.changes.filter((change) => change.endsWith('PrChange'))).toEqual(['word/document.xml pPrChange']);
    expect(found.rejected).toEqual(found.original);
  });

  test('a changed definition is recorded as for a style that kept its id', async () => {
    const recorded = async (id: string) => {
      const found = await compare(
        await build(styled(id, run(KEPT)), style('paragraph', id, 'caption', '<w:rPr><w:b/></w:rPr>')),
        await build(styled('Caption', run(KEPT)), style('paragraph', 'Caption', 'caption', '<w:rPr><w:i/></w:rPr>')));
      expect(found.changes).toEqual([]);
      expect(found.styleChanges).toEqual([]);
      const [record] = elements((await found.redline.archive.getStylesXml())!, 'rPrChange');
      return elements(record!.toString(), 'b', 'i').map(({ localName }) => localName);
    };
    expect(await recorded('Kuvaotsikko')).toEqual(['b']);
    expect(await recorded('Caption')).toEqual(['b']);
  });

  test('the page numbers in a table of contents are still no change', async () => {
    const entry = (id: string, page: string) => styled(id,
      `<w:hyperlink w:anchor="_Toc1">${run('Terms ')}${completeField(' PAGEREF _Toc1 \\h ', page)}</w:hyperlink>`);
    const document = (ids: Ids, page: string, word: string) => build(entry(ids.toc, page) + p(run(`A ${word} line.`)), stylesOf(ids));
    const revised = await document(ENGLISH, '4', 'second');
    const found = await compare(await document(FINNISH, '3', 'first'), revised);
    const sameIds = await compare(await document(ENGLISH, '3', 'first'), revised);
    expect(found.redline.stories).toEqual(sameIds.redline.stories);
    const [contentsEntry] = elements(found.redline.stories.get('word/document.xml')!, 'p');
    expect(elements(contentsEntry!.toString(), ...CHANGES).map(String)).toEqual([]);
  });
});

describe('withRevisedStyleIds', () => {
  const idsAfter = async (originalStyles: string, revisedStyles: string) => {
    const original = await build(p(run(KEPT)), originalStyles);
    const aligned = await withRevisedStyleIds(original, await build(p(run(KEPT)), revisedStyles));
    return aligned === original ? 'as it was' : [...(await storiesOf(aligned)).names.keys()];
  };

  test('leaves the original as it is when the two documents use the same ids', async () => {
    expect(await idsAfter(stylesOf(ENGLISH), stylesOf(ENGLISH))).toBe('as it was');
    expect(await idsAfter(stylesOf(ENGLISH), stylesOf(ENGLISH) + style('paragraph', 'New', 'New'))).toBe('as it was');
    expect(await idsAfter(style('paragraph', 'a1', 'Clause'), style('paragraph', 'a1', 'Remark'))).toBe('as it was');
  });

  test.each([
    ['another type', style('paragraph', 'a1', 'Clause'), style('character', 'a2', 'Clause')],
    ['a name that the original has twice', style('paragraph', 'a1', 'Clause') + style('paragraph', 'a3', 'Clause'), style('paragraph', 'a2', 'Clause')],
    ['a name that the revised document has twice', style('paragraph', 'a1', 'Clause'), style('paragraph', 'a2', 'Clause') + style('paragraph', 'a3', 'Clause')],
    ['an id that the original has twice', style('paragraph', 'a1', 'Clause') + style('character', 'a1', 'Remark'), style('paragraph', 'a2', 'Clause')],
    ['a new id that the original has twice', style('paragraph', 'a1', 'Clause') + style('character', 'a2', 'One') + style('table', 'a2', 'Two'), style('paragraph', 'a2', 'Clause')],
    ['another case in the name', style('paragraph', 'a1', 'Clause'), style('paragraph', 'a2', 'clause')],
    ['an original that cannot be read', '<w:style>', style('paragraph', 'a2', 'Clause')],
  ])('does not match %s', async (_label, originalStyles, revisedStyles) => {
    const original = await build(p(run(KEPT)), originalStyles);
    expect(await withRevisedStyleIds(original, await build(p(run(KEPT)), revisedStyles))).toBe(original);
  });

  test('reads no part that names no style, as it can be broken and unused', async () => {
    const archive = await DocxArchive.load(await build(styled('Sisluet1', run(KEPT)), style('paragraph', 'Sisluet1', 'toc 1')));
    archive.setFile('word/header99.xml', `<w:hdr xmlns:w="${W_NS}"><w:p><w:r><w:t>House style</w:t>`);
    const aligned = await withRevisedStyleIds(await archive.save(), await build(styled('TOC1', run(KEPT)), style('paragraph', 'TOC1', 'toc 1')));
    expect(await (await DocxArchive.load(aligned)).getDocumentXml()).toContain('w:val="TOC1"');
  });

  test('matches ids that differ only in case', async () => {
    expect(await idsAfter(style('paragraph', 'toc1', 'toc 1'), style('paragraph', 'TOC1', 'toc 1'))).toEqual(['TOC1']);
  });
});

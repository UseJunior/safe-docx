/**
 * The fidelity check gives a redline whose every difference
 * `unrepresentedChanges` names, and refuses one with a difference it does not.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/2160
 */
import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { compareDocuments } from '../index.js';
import { differsOnlyInWords, hidingStyles, storyContent } from './listedDifferences.js';
import { describeUntrackedStoryWording } from './untrackedStoryWording.js';
import { formatUnrepresentedChangeWarnings } from '../unrepresented-change-warnings.js';

const W_NS = OOXML.W_NS;
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';

const run = (text: string): string => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (contents: string): string => `<w:p>${contents}</w:p>`;
const PICTURE = '<w:r><w:pict><v:rect xmlns:v="urn:schemas-microsoft-com:vml" style="width:9pt;height:9pt"/></w:pict></w:r>';

type Footers = Partial<Record<'default' | 'even' | 'first', string>> & { body?: string; history?: boolean };

/** A recorded section change: the comparison then leaves the section's footers alone, so an added one is not tracked. */
const HISTORY = '<w:sectPrChange w:id="90" w:author="Earlier" w:date="2026-01-01T00:00:00Z"><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:sectPrChange>';

/** A document with one paragraph and the given footers for each section. */
async function sections(...footers: Footers[]): Promise<Buffer> {
  const parts: string[] = [];
  const breaks = footers.map((roles) => `<w:sectPr>${Object.entries({ default: roles.default, even: roles.even, first: roles.first }).map(([role, story]) => {
    if (story === undefined) return '';
    parts.push(story);
    return `<w:footerReference w:type="${role}" r:id="rIdF${parts.length}"/>`;
  }).join('')}<w:pgSz w:w="12240" w:h="15840"/>${roles.history ? HISTORY : ''}</w:sectPr>`);
  const body = footers.map((section, index) => index < footers.length - 1
    ? `<w:p><w:pPr>${breaks[index]}</w:pPr>${run(section.body ?? 'Body.')}</w:p>`
    : paragraph(run(section.body ?? 'Body.'))).join('');
  const archive = await DocxArchive.load(await buildDocxFromBodyXml(body, [], { namespaces: { r: R_NS } }));
  archive.setDocumentXml((await archive.getDocumentXml()).replace('<w:sectPr/>', breaks.at(-1)!));
  archive.setFile('word/_rels/document.xml.rels', `<Relationships xmlns="${PKG_NS}">${parts.map((_, index) =>
    `<Relationship Id="rIdF${index + 1}" Type="${R_NS}/footer" Target="footer${index + 1}.xml"/>`).join('')}</Relationships>`);
  parts.forEach((story, index) => archive.setFile(`word/footer${index + 1}.xml`,
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="${W_NS}" xmlns:r="${R_NS}">${story}</w:ftr>`));
  archive.setFile('[Content_Types].xml', (await archive.getFile('[Content_Types].xml'))!.replace('</Types>',
    parts.map((_, index) => `<Override PartName="/word/footer${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>`).join('') + '</Types>'));
  return archive.save();
}

const checked = (original: Buffer, revised: Buffer) =>
  compareDocuments(original, revised, { author: 'Test', revisionFidelity: true, errorDetail: 'full' });
const REFUSED = { code: 'REVISION_FIDELITY_VIOLATION' };

describe('a header or footer whose words are listed (#2160)', () => {
  const plain = paragraph(run('Page footer'));
  const stamp = paragraph(run('STAMP/1'));
  const history = true;

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('an added even-page footer is given with its words', async () => {
    const result = await checked(
      await sections({ default: plain, history }), await sections({ default: plain, even: stamp, history }));
    expect(result.unrepresentedChanges).toEqual([
      expect.objectContaining({ scope: 'footer', role: 'even', sectionIndex: 0, wording: { original: '', revised: 'STAMP/1' } }),
    ]);
  });

  // A section break is added between two sections that show one footer, so the footer cannot be tracked for either.
  const before = (): Footers[] => [{ body: 'Terms' }, { body: 'Signatures' }];
  const after = (first: string, last?: string): Footers[] =>
    [{ body: 'Terms', default: first }, { body: 'Schedule' }, { body: 'Signatures', ...(last ? { default: last } : {}) }];

  test('one entry stands for the later sections that inherit the footer', async () => {
    const result = await checked(await sections(...before()), await sections(...after(stamp)));
    expect(result.unrepresentedChanges?.filter(({ scope }) => scope === 'footer').map(({ sectionIndex, wording }) => [sectionIndex, wording]))
      .toEqual([[0, { original: '', revised: 'STAMP/1' }]]);
  });

  test('a later section with an untracked footer of its own gets its own entry, although it reads the same', async () => {
    const [original, redline] = await Promise.all([sections({}, {}), sections({ default: stamp }, { default: stamp })]);
    const [before, after] = await Promise.all([DocxArchive.load(original), DocxArchive.load(redline)]);
    const { changes, namedStorySlots } = await describeUntrackedStoryWording(before, after, after, []);
    expect(changes.map(({ sectionIndex, wording }) => [sectionIndex, wording?.revised])).toEqual([[0, 'STAMP/1'], [1, 'STAMP/1']]);
    expect(namedStorySlots).toEqual(['section[0]/footer/default', 'section[1]/footer/default']);
  });

  test('an added footer that also holds a picture is refused, because the words do not name it', async () => {
    await expect(checked(
      await sections({ default: plain, history }),
      await sections({ default: plain, even: paragraph(run('STAMP/1') + PICTURE), history }))).rejects.toMatchObject(REFUSED);
  });

  test('words that a style hides are more than their text says', () => {
    const styles = hidingStyles(`<w:styles xmlns:w="${W_NS}"><w:style w:styleId="Child"><w:basedOn w:val="Hidden"/></w:style>` +
      '<w:style w:styleId="Hidden"><w:rPr><w:vanish/></w:rPr></w:style><w:style w:styleId="Shown"/></w:styles>');
    const styled = (style: string): string =>
      `<w:ftr xmlns:w="${W_NS}"><w:p><w:r><w:rPr><w:rStyle w:val="${style}"/></w:rPr><w:t>Internal</w:t></w:r></w:p></w:ftr>`;
    expect(['Hidden', 'Child', 'Shown'].map((style) => storyContent(styled(style), styles))).toEqual(['more', 'more', 'words']);
  });

  test.each([
    ['the default style', '<w:style w:styleId="Normal" w:default="1"><w:rPr><w:vanish/></w:rPr></w:style>'],
    ['the document defaults', '<w:docDefaults><w:rPrDefault><w:rPr><w:vanish/></w:rPr></w:rPrDefault></w:docDefaults>'],
  ])('words without a style of their own are hidden by %s', (_, definitions) => {
    const styles = hidingStyles(`<w:styles xmlns:w="${W_NS}">${definitions}</w:styles>`);
    expect(storyContent(`<w:ftr xmlns:w="${W_NS}">${plain}</w:ftr>`, styles)).toBe('more');
  });

  test('a footer whose words a style now hides is not named, wherever the package keeps its styles', async () => {
    const hidden = `<w:p>${run('Final ')}<w:r><w:rPr><w:rStyle w:val="Hidden"/></w:rPr><w:t>Internal</w:t></w:r></w:p>`;
    const [original, redline] = await Promise.all([
      DocxArchive.load(await sections({ default: paragraph(run('Draft Internal')) })), DocxArchive.load(await sections({ default: hidden }))]);
    expect((await describeUntrackedStoryWording(original, redline, redline, [])).namedStorySlots).toHaveLength(1);
    redline.setFile('word/custom/styles-alt.xml', `<w:styles xmlns:w="${W_NS}"><w:style w:type="character" w:styleId="Hidden"><w:rPr><w:vanish/></w:rPr></w:style></w:styles>`);
    redline.setFile('word/_rels/document.xml.rels', (await redline.getFile('word/_rels/document.xml.rels'))!.replace('</Relationships>',
      `<Relationship Id="rIdStyles" Type="${R_NS}/styles" Target="custom/styles-alt.xml"/></Relationships>`));
    expect((await describeUntrackedStoryWording(original, redline, redline, [])).namedStorySlots).toEqual([]);
  });

  describe('what two texts name', () => {
    const field = (instruction: string): string => `<w:fldSimple w:instr=" ${instruction} ">${run('1')}</w:fldSimple>`;
    const story = (text: string, contents: string) =>
      ({ text, content: storyContent(`<w:ftr xmlns:w="${W_NS}" xmlns:r="${R_NS}">${contents}</w:ftr>`) });
    const page = story('Old 1', paragraph(run('Old ') + field('PAGE')));

    test.each([
      ['other words, both plain', story('Old', paragraph(run('Old'))), story('New', paragraph(run('New'))), true],
      ['other words beside the same field', page, story('New 1', paragraph(run('New ') + field('PAGE'))), false],
      ['another field beside the words', page, story('New 1', paragraph(run('New ') + field('NUMPAGES'))), false],
      ['a whole story where the original has none', story('', '<w:p/>'), page, true],
      ['a lost story that held a field', page, story('', '<w:p/>'), false],
      ['another place that a link leads to', story('Old', paragraph(`${run('Old ')}<w:hyperlink w:docLocation="A">${run('Terms')}</w:hyperlink>`)),
        story('New', paragraph(`${run('New ')}<w:hyperlink w:docLocation="B">${run('Terms')}</w:hyperlink>`)), false],
      ['an element these rules do not know', story('Old', paragraph(run('Old'))), story('New', paragraph(`${run('New')}<w:r><w:ptab w:alignment="right"/></w:r>`)), false],
      ['only the formatting beside the words', story('Old', paragraph(run('Old'))), story('New', `<w:p w:rsidR="00AA"><w:pPr><w:jc w:val="right"/></w:pPr>${run('New')}</w:p>`), true],
      ['a bookmark that an added link leads to', story('', '<w:p/>'),
        story('New', paragraph(`<w:hyperlink w:anchor="Terms">${run('New')}</w:hyperlink>`)), false],
      ['an added positional tab, which the quoted words do not show', story('', '<w:p/>'),
        story('Page1', paragraph(`${run('Page')}<w:r><w:ptab w:alignment="right"/></w:r>${run('1')}`)), false],
      ['words that are now hidden', story('Draft Internal', paragraph(run('Draft Internal'))),
        story('Final Internal', paragraph(`${run('Final ')}<w:r><w:rPr><w:vanish/></w:rPr><w:t>Internal</w:t></w:r>`)), false],
      ['a line break among the words', story('Old', paragraph(run('Old'))), story('New\nline', paragraph(`${run('New')}<w:r><w:br/></w:r>${run('line')}`)), true],
      ['an added table with its words', story('', '<w:p/>'),
        story('New', `<w:tbl><w:tr><w:tc>${paragraph(run('New'))}</w:tc></w:tr></w:tbl>`), true],
      ['a picture', story('', '<w:p/>'), story('New', paragraph(run('New') + PICTURE)), false],
      ['the address of an added link', story('', '<w:p/>'), story('New', paragraph(`<w:hyperlink r:id="rId1">${run('New')}</w:hyperlink>`)), false],
      ['words that moved out of a table', story('Old', `<w:tbl><w:tr><w:tc>${paragraph(run('Old'))}</w:tc></w:tr></w:tbl>`), story('Old', paragraph(run('Old'))), false],
    ] as const)('%s', (_, expected, actual, named) => {
      expect(differsOnlyInWords(expected, actual)).toBe(named);
    });
  });
});

describe('a content control whose changed properties are listed (#2160)', () => {
  const control = (properties: string, text = 'Official'): string => paragraph(run('Class: ') +
    `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${run(text)}</w:sdtContent></w:sdt>`);
  const pair = (original: string, revised: string) =>
    Promise.all([buildDocxFromBodyXml(original), buildDocxFromBodyXml(revised)]) as Promise<[Buffer, Buffer]>;

  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.38
  test('the entry and the warning name the property', async () => {
    const [original, revised] = await pair(
      control('<w:alias w:val="Marking"/><w:id w:val="7"/>'),
      control('<w:rPr><w:b/></w:rPr><w:alias w:val="Label"/><w:id w:val="7"/>'));
    const result = await checked(original, revised);
    expect(result.unrepresentedChanges).toEqual([expect.objectContaining({
      scope: 'contentControl', contentControl: expect.objectContaining({ id: '7', properties: ['w:alias', 'w:rPr'] }),
    })]);
    expect(formatUnrepresentedChangeWarnings(result.unrepresentedChanges!).join()).toContain('w:sdtPr: w:alias, w:rPr');
  });

  test('two controls with one id are refused, because the entry does not say which', async () => {
    const twice = (alias: string): string => control(`<w:alias w:val="${alias}"/><w:id w:val="7"/>`) +
      control('<w:alias w:val="Other"/><w:id w:val="7"/>');
    const [original, revised] = await pair(twice('Marking'), twice('Label'));
    await expect(checked(original, revised)).rejects.toMatchObject(
      { ...REFUSED, failures: [expect.objectContaining({ side: 'reject', part: 'word/document.xml' })] });
  });

  test('a changed data binding is refused, because it decides which words Word shows', async () => {
    const bound = (path: string): string => control(
      `<w:id w:val="7"/><w:dataBinding w:xpath="${path}" w:storeItemID="{00000000-0000-0000-0000-000000000001}"/>`);
    const [original, revised] = await pair(bound('/a'), bound('/b'));
    await expect(checked(original, revised)).rejects.toMatchObject(
      { ...REFUSED, failures: [expect.objectContaining({ side: 'reject', part: 'word/document.xml' })] });
  });
});

describe('footnote separators (#2160)', () => {
  const mark = (name: string): string => `<w:p><w:r><w:${name}/></w:r></w:p>`;
  async function withNotes(reserved: string, name = 'footnotes'): Promise<Buffer> {
    const archive = await DocxArchive.load(await buildDocxFromBodyXml(
      paragraph(`${run('Term')}<w:r><w:footnoteReference w:id="2"/></w:r>`), [], { namespaces: { r: R_NS } }));
    archive.setFile('word/_rels/document.xml.rels',
      `<Relationships xmlns="${PKG_NS}"><Relationship Id="rIdN" Type="${R_NS}/footnotes" Target="${name}.xml"/></Relationships>`);
    archive.setFile(`word/${name}.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:footnotes xmlns:w="${W_NS}">` +
      `${reserved}<w:footnote w:id="2">${paragraph(run('Note.'))}</w:footnote></w:footnotes>`);
    archive.setFile('[Content_Types].xml', (await archive.getFile('[Content_Types].xml'))!.replace('</Types>',
      `<Override PartName="/word/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/></Types>`));
    return archive.save();
  }
  const separator = (extra = ''): string => `<w:footnote w:type="separator" w:id="-1">${mark('separator')}${extra}</w:footnote>`;
  const notice = (contents: string): string => `<w:footnote w:type="continuationNotice" w:id="1">${paragraph(contents)}</w:footnote>`;

  // @conformance ECMA-376 edition 5, Part 1 § 17.18.33
  test('a blank line after a separator is listed, and a blank notice shows nothing', async () => {
    const result = await checked(await withNotes(separator('<w:p/>')), await withNotes(separator() + notice('')));
    expect(result.unrepresentedChanges).toEqual([expect.objectContaining({ scope: 'noteSeparator', kind: 'changed' })]);
  });

  test('a blank notice alone does not refuse the redline', async () => {
    const result = await checked(await withNotes(separator()), await withNotes(separator() + notice('')));
    expect(result.unrepresentedChanges).toBeUndefined();
  });

  test('a notice with words is refused, because the entry does not quote them', async () => {
    await expect(checked(await withNotes(separator()), await withNotes(separator() + notice(run('Continued')))))
      .rejects.toMatchObject(REFUSED);
  });

  test('a lost notice that holds only a hyphen is refused', async () => {
    await expect(checked(
      await withNotes(separator() + notice('<w:r><w:noBreakHyphen/></w:r>')), await withNotes(separator() + notice(''))))
      .rejects.toMatchObject(REFUSED);
  });

  test('a lost notice that holds only a line is listed as removed, also from another path', async () => {
    const result = await checked(
      await withNotes(separator() + notice('<w:r><w:separator/></w:r>'), 'notes-original'), await withNotes(separator() + notice('')));
    expect(result.unrepresentedChanges).toEqual([expect.objectContaining({
      scope: 'noteSeparator', kind: 'removed', noteSeparator: { partPath: 'word/footnotes.xml', type: 'continuationNotice' } })]);
  });

  test('a lost notice with words is refused also when the original keeps its notes at another path', async () => {
    await expect(checked(
      await withNotes(separator() + notice(run('Continued')), 'notes-original'), await withNotes(separator() + notice(''))))
      .rejects.toMatchObject({ ...REFUSED, failures: [expect.objectContaining({ side: 'reject', part: 'word/footnotes.xml#continuationNotice' })] });
  });
});

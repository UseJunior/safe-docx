/**
 * Word and LibreOffice cannot remove the last paragraph mark of the document,
 * of a table cell or of another story. When the paragraph there was inserted,
 * the redline must leave that mark untracked and mark the break before the
 * inserted paragraphs as inserted instead. With the last mark tracked, Reject
 * All left an empty paragraph in both. Before a table only LibreOffice did.
 *
 * SafeDocx's own Reject All does remove an inserted last mark, so it hides the
 * fault. These tests therefore read each redline through `asWord`, which first
 * takes an insertion, deletion or move off every last mark: the paragraph then
 * stays, as it does in Word. They also check the marks themselves.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/2116
 */

import { describe, expect, test, vi } from 'vitest';
import { DocxArchive, extractRevisions, parseXml } from '@usejunior/docx-core';
import { acceptChanges, buildDocxFromBodyXml, rejectChanges } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';
import { compareWithRevisionAttribution, type RevisionAttributionRange } from '../markdoc.js';
import { finalPackageProofFailures } from '../testing/finalPackageProof.js';
import { buildDocxWithDefaultStoryXml, buildDocxWithNoteXml } from '../testing/ooxml-fixtures.js';
import { acceptAllChanges, followingBlockKind, rejectAllChanges } from './trackChangesAcceptorAst.js';

vi.mock('./trackChangesAcceptorAst.js', async (load) => {
  const actual = await load<typeof import('./trackChangesAcceptorAst.js')>();
  return { ...actual, followingBlockKind: vi.fn(actual.followingBlockKind) };
});

const REVISION = 'w:author="Earlier" w:date="2026-01-01T00:00:00Z"';
const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const p = (value: string, properties = '') =>
  `<w:p>${properties && `<w:pPr>${properties}</w:pPr>`}${value && text(value)}</w:p>`;
const jc = (value: string) => `<w:jc w:val="${value}"/>`;
const item = (list: number) => `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${list}"/></w:numPr>`;
const table = (...cells: string[]) =>
  `<w:tbl><w:tblPr/><w:tblGrid>${cells.map(() => '<w:gridCol w:w="2500"/>').join('')}</w:tblGrid><w:tr>${
    cells.map((content) => `<w:tc><w:tcPr><w:tcW w:w="2500" w:type="dxa"/></w:tcPr>${content}</w:tc>`).join('')}</w:tr></w:tbl>`;
const control = (content: string) =>
  `<w:sdt><w:sdtPr><w:id w:val="9"/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;

const children = (element: Element, name?: string) => Array.from(element.childNodes)
  .filter((node): node is Element => node.nodeType === 1 && (!name || (node as Element).tagName === name));
const markRevisions = (paragraph: Element) => children(paragraph, 'w:pPr').flatMap((node) => children(node, 'w:rPr'))
  .flatMap((node) => children(node)).filter((node) => /^w:(ins|del|moveFrom|moveTo)$/u.test(node.tagName));

/**
 * The redline without the inserted, deleted and moved marks of each story's
 * last paragraph. A `w:rPrChange` on such a mark stays, for the resolver.
 */
function asWord(xml: string): string {
  const document = parseXml(xml);
  for (const paragraph of Array.from(document.getElementsByTagName('w:p'))) {
    if (followingBlockKind(paragraph) !== 'end') continue;
    for (const revision of markRevisions(paragraph)) revision.parentNode!.removeChild(revision);
  }
  return document.toString();
}

/** Each paragraph's text and its properties, without the mark's own formatting. */
function read(xml: string): string[] {
  return Array.from(parseXml(xml).getElementsByTagName('w:p')).map((paragraph) => {
    const properties = children(paragraph, 'w:pPr').flatMap((node) => children(node))
      .filter((node) => node.tagName !== 'w:rPr').map((node) => node.toString().replace(/ xmlns:\w+="[^"]*"/gu, ''));
    return [paragraph.textContent, ...properties].join('|');
  });
}
const core = (resolve: typeof acceptChanges | typeof rejectChanges) => (xml: string): string => {
  const document = parseXml(xml);
  resolve(document);
  return document.toString();
};

const part = async (docx: Buffer, path = 'word/document.xml'): Promise<string> =>
  (await (await DocxArchive.load(docx)).getFile(path))!;
const compare = async (before: Buffer, after: Buffer) =>
  compareDocuments(before, after, { author: 'Comparator', revisionFidelity: true });

/** The text and the mark's revision of each paragraph in the first `container`. */
const marksIn = (xml: string, container: string): string[] =>
  children(parseXml(xml).getElementsByTagName(container)[0]!, 'w:p')
    .map((paragraph) => `${paragraph.textContent}:${markRevisions(paragraph).map((node) => node.localName).join('+')}`);

/** Both documents come back, in Word's reading and in that of both resolvers. */
function expectBothSides(xml: string, before: string, after: string): void {
  for (const read_ of [asWord(xml), xml]) {
    for (const accept of [acceptAllChanges, core(acceptChanges)]) expect(read(accept(read_))).toEqual(read(after));
    for (const reject of [rejectAllChanges, core(rejectChanges)]) expect(read(reject(read_))).toEqual(read(before));
    for (const [resolved, source] of [[acceptAllChanges(read_), after], [rejectAllChanges(read_), before]] as const) {
      for (const name of ['w:bookmarkStart', 'w:bookmarkEnd']) {
        expect(parseXml(resolved).getElementsByTagName(name)).toHaveLength(parseXml(source).getElementsByTagName(name).length);
      }
    }
  }
}

const compared = async (before: string, after: string): Promise<string> =>
  part((await compare(await buildDocxFromBodyXml(before), await buildDocxFromBodyXml(after))).document);

async function redline(before: string, after: string): Promise<string> {
  const [original, revised] = await Promise.all([before, after].map((body) => buildDocxFromBodyXml(body)));
  const xml = await part((await compare(original!, revised!)).document);
  expectBothSides(xml, await part(original!), await part(revised!));
  return xml;
}

const kept = p('Alpha stays here.');
const cases: Array<[string, string, string, string[]]> = [
  ['one', kept, kept + p('New.'), ['Alpha stays here.:ins', 'New.:']],
  ['two', kept, kept + p('New.') + p('Second.'), ['Alpha stays here.:ins', 'New.:ins', 'Second.:']],
  ['one after an empty paragraph', kept + p(''), kept + p('') + p('New.'), ['Alpha stays here.:', ':ins', 'New.:']],
  ['one after changed text', p('Alpha old words here.'), p('Alpha new words here.') + p('Zulu.'),
    ['Alpha oldnew words here.:ins', 'Zulu.:']],
  ['one with other alignment and spacing', p('Alpha stays here.', `<w:spacing w:after="240"/>${jc('both')}`),
    p('Alpha stays here.', `<w:spacing w:after="240"/>${jc('both')}`) + p('New.', jc('right')),
    ['Alpha stays here.:ins', 'New.:']],
  ['one with another style', p('Alpha stays here.', '<w:pStyle w:val="Heading1"/>'),
    p('Alpha stays here.', '<w:pStyle w:val="Heading1"/>') + p('New.', '<w:pStyle w:val="Body"/>'), ['Alpha stays here.:ins', 'New.:']],
  ['a list item after plain text', kept, kept + p('New.', item(1)), ['Alpha stays here.:ins', 'New.:']],
  ['plain text after a list item', p('Alpha stays here.', item(1)), p('Alpha stays here.', item(1)) + p('New.'),
    ['Alpha stays here.:ins', 'New.:']],
  ['one after a paragraph whose alignment changed', p('Alpha stays here.', jc('left')),
    p('Alpha stays here.', jc('both')) + p('New.', jc('right')), ['Alpha stays here.:ins', 'New.:']],
  ['one with a bookmark', kept,
    `${kept}<w:p><w:bookmarkStart w:id="7" w:name="q"/>${text('New.')}<w:bookmarkEnd w:id="7"/></w:p>`,
    ['Alpha stays here.:ins', 'New.:']],
  ['an empty one', kept, kept + p(''), ['Alpha stays here.:ins', ':']],
  ['one that replaces the last', kept + p('Gone entirely.'), kept + p('Quite other.', jc('right')),
    ['Alpha stays here.:', 'Gone entirely.Quite other.:']],
  ['two that replace the last', kept + p('Gone entirely.', jc('center')), kept + p('Quite other.') + p('Second.'),
    ['Alpha stays here.:', 'Gone entirely.Quite other.:ins', 'Second.:']],
  ['two that replace one with a bookmark of the same name',
    `<w:p><w:bookmarkStart w:id="7" w:name="q"/>${text('Gone entirely.')}<w:bookmarkEnd w:id="7"/></w:p>`,
    `<w:p><w:bookmarkStart w:id="8" w:name="q"/>${text('Quite other.')}<w:bookmarkEnd w:id="8"/></w:p>${p('Second.')}`,
    ['Gone entirely.Quite other.:ins', 'Second.:']],
  ['one that replaces all of it', p('Gone entirely.'), p('Quite other.') + p('Second.'),
    ['Gone entirely.Quite other.:ins', 'Second.:']],
];

// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
describe('inserted paragraphs at the end of their story', () => {
  const properties = (content: string) => /<w:pPr>.*?<\/w:pPr>/u.exec(content.slice(content.lastIndexOf('<w:p>')))?.[0];
  test.each(cases.filter(([, before, after]) => properties(before) === properties(after)))(
    'leave the last mark of the document untracked: %s', async (_name, before, after, marks) => {
      expect(marksIn(await redline(before, after), 'w:body')).toEqual(marks);
    });

  // Word for Mac 16.118.1 leaves the w:pPrChange of the document's last
  // paragraph behind in some documents, and Reject All then shows the
  // original's last paragraph in the new one's style.
  test('keep the usual form where the last paragraph of the document would need its properties back', async () => {
    const heading = '<w:pStyle w:val="Heading1"/>';
    const [before, after] = [p('Alpha stays here.', heading), p('Alpha stays here.', heading) + p('New.')];
    const usual = ['Alpha stays here.:', 'New.:ins'];
    expect(marksIn(await compared(before, after), 'w:body')).toEqual(usual);
    expect(marksIn(await compared(control(before), control(after)), 'w:sdtContent')).toEqual(usual);
    // The document does not end with this content control.
    expect(marksIn(await redline(control(before) + p('After.'), control(after) + p('After.')), 'w:sdtContent'))
      .toEqual(['Alpha stays here.:ins', 'New.:']);
  });
  test('keep the usual form there for text with a footnote too', async () => {
    const heading = '<w:pStyle w:val="Heading1"/>';
    const before = p('Alpha stays here.', heading);
    const { document } = await compare(await buildDocxFromBodyXml(before),
      await buildDocxWithNoteXml(before + p('New.'), 'footnote', p('Note text here.')));
    const xml = await part(document);
    expect(marksIn(xml, 'w:body')).toEqual(['Alpha stays here.:', 'New.:ins']);
    expect(xml).not.toContain('pPrChange');
  });
  test.each(cases)('leave the last mark of a table cell untracked: %s', async (_name, before, after, marks) => {
    const around = (cell: string) => table(cell, p('Beta.')) + p('After.');
    expect(marksIn(await redline(around(before), around(after)), 'w:tc')).toEqual(marks);
  });
  test.each(cases)('leave the last mark of a content control untracked: %s', async (_name, before, after, marks) => {
    const around = (content: string) => control(content) + p('After.');
    expect(marksIn(await redline(around(before), around(after)), 'w:sdtContent')).toEqual(marks);
  });

  // Text typed at the end of a paragraph takes the formatting of its mark.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
  test('give the mark of the original paragraph its own formatting back', async () => {
    const bold = '<w:rPr><w:b/></w:rPr>';
    const italic = '<w:rPr><w:i/></w:rPr>';
    const lastMark = (xml: string) => read(xml.replaceAll('w:rPr>', 'w:markPr>')).at(-2);
    for (const [content, revisedContent] of [
      [kept, kept + p('New.', bold)],
      [p('Alpha stays here.', italic), p('Alpha stays here.', italic) + p('New.') + p('Second.', bold)],
      [kept, kept + p('', bold)],
      [p('Gone entirely.'), p('Quite other.', bold)],
    ] as const) {
      // Word never resolves such a record at the end of the document, so an added paragraph has none there.
      if (revisedContent.startsWith(content)) expect(await redline(content, revisedContent)).not.toContain('rPrChange');
      const [before, after] = [table(p('One.'), content), table(p('One.'), revisedContent)].map((cells) => cells + p('After.'));
      const xml = await redline(before!, after!);
      expect(parseXml(xml).getElementsByTagName('w:rPrChange')).toHaveLength(1);
      const original = lastMark(await part(await buildDocxFromBodyXml(before!)));
      for (const reject of [rejectAllChanges, core(rejectChanges)]) expect(lastMark(reject(asWord(xml)))).toBe(original);
      for (const accept of [acceptAllChanges, core(acceptChanges)]) expect(lastMark(accept(asWord(xml)))).toContain('<w:b/>');
    }
    expect(await redline(p('Alpha stays here.', bold), p('Alpha stays here.', bold) + p('New.', bold))).not.toContain('rPrChange');
  });

  test.each([
    ['a footer', 'footer'],
    ['a header', 'header'],
  ] as const)('leave the last mark of %s untracked', async (_name, kind) => {
    const build = (content: string) => buildDocxWithDefaultStoryXml(kept, kind, content);
    const [before, after] = [p('Story text here.'), p('Story text here.') + p('New.')];
    const { document } = await compare(await build(before), await build(after));
    const path = (await DocxArchive.load(document)).listFiles().find((name) => name.includes(`${kind}`) && name.endsWith('.xml'))!;
    const xml = await part(document, path);
    expect(marksIn(xml, kind === 'footer' ? 'w:ftr' : 'w:hdr')).toEqual(['Story text here.:ins', 'New.:']);
    expect(read(rejectAllChanges(asWord(xml)))).toEqual(['Story text here.']);
  });

  test('leave the last mark of a note untracked', async () => {
    const build = (note: string) => buildDocxWithNoteXml(kept, 'footnote', note);
    const { document } = await compare(await build(p('Note text here.')), await build(p('Note text here.') + p('New.')));
    const xml = await part(document, 'word/footnotes.xml');
    expect(read(rejectAllChanges(asWord(xml))).filter((line) => line !== '')).toEqual(['Note text here.']);
    expect(xml).toMatch(/Note text here\.[\s\S]*New\./u);
    const last = Array.from(parseXml(xml).getElementsByTagName('w:p')).at(-1)!;
    expect([last.textContent, markRevisions(last).length]).toEqual(['New.', 0]);
  });

  test('leave the last mark of a text box untracked', async () => {
    const box = (content: string) => `<w:p>${text('Host.')}<w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" id="s1"><v:textbox><w:txbxContent>${content}</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>`;
    const [original, revised] = await Promise.all([p('Box text here.'), p('Box text here.') + p('New.')]
      .map((content) => buildDocxFromBodyXml(box(content) + kept)));
    const xml = await part((await compare(original!, revised!)).document);
    expect(marksIn(xml, 'w:txbxContent')).toEqual(['Box text here.:ins', 'New.:']);
  });
});

describe('inserted paragraphs before a table that stays', () => {
  const around = (content: string) => content + table(p('One.'), p('Two.')) + p('After.');
  test.each(cases.filter(([, before, after]) => !(before + after).includes('numPr')))(
    'leave the mark before the table untracked: %s', async (_name, before, after, marks) => {
      expect(marksIn(await redline(around(before), around(after)), 'w:body')).toEqual([...marks, 'After.:']);
    });

  // Word reads the usual form right, and LibreOffice loses a list number that a
  // w:pPrChange records (#1493).
  test('keep the usual form where a list item meets another kind of paragraph', async () => {
    expect(marksIn(await redline(around(kept), around(kept + p('New.', item(1)))), 'w:body'))
      .toEqual(['Alpha stays here.:', 'New.:ins', 'After.:']);
  });
});

describe('the usual form stays', () => {
  test.each<[string, string, string, string, string[]]>([
    ['with a paragraph after the inserted one', kept + p('After.'), kept + p('New.') + p('After.'), 'w:body',
      ['Alpha stays here.:', 'New.:ins', 'After.:']],
    ['with a content control after it', kept + control(p('Held.')) + p('After.'), kept + p('New.') + control(p('Held.')) + p('After.'),
      'w:body', ['Alpha stays here.:', 'New.:ins', 'After.:']],
    ['with only a table before it', kept + table(p('One.')) + p('Omega.'), kept + table(p('One.')) + p('New.') + p('Omega.'),
      'w:body', ['Alpha stays here.:', 'New.:ins', 'Omega.:']],
  ])('%s', async (_name, before, after, container, marks) => {
    expect(marksIn(await redline(before, after), container)).toEqual(marks);
  });

  test('in an inserted table, whose cells have no earlier paragraph', async () => {
    const xml = await compared(kept + p('After.'), kept + table(p('New.') + p('Second.')) + p('After.'));
    expect(marksIn(xml, 'w:tc')).toEqual(['New.:ins', 'Second.:ins']);
  });

  // With the mark moved across the end of a section, LibreOffice's Reject All was wrong (#896).
  test('where a section ends with the paragraph before it', async () => {
    const before = p('First part.') + p('Alpha stays here.', '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>');
    const xml = await compared(before, before + p('New.'));
    expect(marksIn(xml, 'w:body')).toEqual(['First part.:', 'Alpha stays here.:', 'New.:ins']);
  });

  test('where another author already tracked the break before it', async () => {
    const joined = `<w:p><w:pPr><w:rPr><w:ins w:id="90" ${REVISION}/></w:rPr></w:pPr>${text('Alpha stays here.')}</w:p>`;
    const xml = await compared(joined + p('Omega.'), joined + p('Omega.') + p('New.'));
    expect(marksIn(xml, 'w:body')).toEqual(['Alpha stays here.:ins', 'Omega.:ins', 'New.:']);
    const last = `<w:p><w:pPr><w:rPr><w:ins w:id="90" ${REVISION}/></w:rPr></w:pPr>${text('Omega.')}</w:p>`;
    const untouched = await compared(kept + last, kept + last + p('New.'));
    expect(marksIn(untouched, 'w:body').slice(0, 2)).toEqual(['Alpha stays here.:', 'Omega.:ins']);
    expect(untouched).toContain('w:author="Earlier"');
  });
});

describe('what else reads the redline', () => {
  const documents = (before: string, after: string) => Promise.all([before, after].map((body) => buildDocxFromBodyXml(body)));

  test('counts the same changes', async () => {
    for (const [before, after, insertions, deletions] of [
      [kept, kept + p('New.'), 2, 0],
      [kept + p('Gone entirely.'), kept + p('Quite other.') + p('Second.'), 3, 1],
    ] as const) {
      const [original, revised] = await documents(before, after);
      const { stats } = await compare(original!, revised!);
      expect([stats.modifiedParagraphs, stats.insertedRanges, stats.deletedRanges]).toEqual([0, insertions, deletions]);
    }
  });

  test('lists the inserted words and not the paragraph that stays', async () => {
    const changes = extractRevisions(parseXml(await redline(kept, kept + p('New.') + p('Second.'))), []).changes;
    expect(changes.map((change) => [change.before_text, change.after_text])).toEqual([['', 'New.'], ['', 'Second.']]);
    const replaced = extractRevisions(
      parseXml(await redline(kept + p('Gone entirely.'), kept + p('Quite other.') + p('Second.'))), []).changes;
    expect(replaced.map((change) => [change.before_text, change.after_text]))
      .toEqual([['Gone entirely.', 'Quite other.'], ['', 'Second.']]);
  });

  // Whatever holds the text of a new last paragraph, it is new, and an empty one changes no words.
  test('lists a new last paragraph as inserted', async () => {
    const run = text('New link');
    const field = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> DATE </w:instrText></w:r>' +
      `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${run}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
    for (const content of [
      `<w:hyperlink w:anchor="a">${run}</w:hyperlink>`,
      `<w:sdt><w:sdtPr><w:id w:val="9"/></w:sdtPr><w:sdtContent>${run}</w:sdtContent></w:sdt>`,
      `<w:smartTag w:uri="u" w:element="e">${run}</w:smartTag>`,
      `<w:fldSimple w:instr=" DATE ">${run}</w:fldSimple>`,
      field,
    ]) {
      const [original, revised] = await documents(kept, `${kept}<w:p>${content}</w:p>`);
      const xml = await part((await compare(original!, revised!)).document);
      expect(marksIn(xml, 'w:body')[0]).toBe('Alpha stays here.:ins');
      expect(read(rejectAllChanges(asWord(xml))), content).toEqual(read(await part(original!)));
      expect(extractRevisions(parseXml(xml), []).changes.map((change) => [change.before_text, change.after_text]), content)
        .toEqual([['', 'New link']]);
    }
    // An empty one is listed by the break that opens it, on the paragraph that carries the break.
    for (const [properties, own] of [['', []], [jc('right'), [['', '', 'FORMAT_CHANGE']]]] as const) {
      const xml = await redline(control(kept) + p('After.'), control(kept + p('', properties)) + p('After.'));
      const changes = extractRevisions(parseXml(xml), []).changes;
      expect(changes.map(({ before_text, after_text, revisions }) => [before_text, after_text, ...revisions.map(({ type }) => type)]))
        .toEqual([['Alpha stays here.', 'Alpha stays here.', 'INSERTION'], ...own]);
    }
  });

  test('looks for the end of a story once, not at every paragraph', async () => {
    const calls = async (count: number) => {
      const body = Array.from({ length: count }, (_, index) => p(`Clause ${index} stays here.`)).join('');
      const [original, revised] = await documents(body, body.replaceAll('stays', 'now stays'));
      vi.mocked(followingBlockKind).mockClear();
      await compare(original!, revised!);
      return vi.mocked(followingBlockKind).mock.calls.length;
    };
    expect(await calls(60)).toBe(await calls(20));
  });

  // An operation is found by one range of revisions, and two ranges may not overlap.
  test('names the operation of each change', async () => {
    const named = (id: number, value: string) =>
      `<w:p><w:bookmarkStart w:id="${id}" w:name="_op${id}"/>${text(value)}<w:bookmarkEnd w:id="${id}"/></w:p>`;
    const range = (operationId: string, id: number, start: number, end: number): RevisionAttributionRange =>
      ({ operationId, side: 'revised', startParagraphId: `_op${id}`, start, endParagraphId: `_op${id}`, end });
    const [original, revised] = await documents(named(1, 'Alpha old words here.'), named(1, 'Alpha new words here.') + named(2, 'Zulu.'));
    for (const ranges of [[range('edit', 1, 6, 9), range('add', 2, 0, 5)], [range('add', 2, 0, 5)]]) {
      const result = await compareWithRevisionAttribution(original!, revised!, { revisionAttributionRanges: ranges, errorDetail: 'full' });
      const xml = parseXml(await part(result.document));
      expect(result.revisionAttributions.map(({ operationId }) => operationId)).toEqual(ranges.map(({ operationId }) => operationId));
      const { endRevision } = result.revisionAttributions.at(-1)!;
      const last = Array.from(xml.getElementsByTagName(`w:${endRevision.type}`)).find((node) => node.getAttribute('w:id') === endRevision.id)!;
      expect(last.textContent).toBe('Zulu.');
      expect(marksIn(xml.toString(), 'w:body')).toEqual(['Alpha oldnew words here.:ins', 'Zulu.:']);
    }
  });
});

describe('a replaced last paragraph with a note, and new paragraphs after it', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.14
  // @see https://github.com/UseJunior/safe-docx/issues/2183
  for (const kind of ['footnote', 'endnote'] as const) {
    for (const [name, noteBefore, noteAfter] of [
      ['the same', 'See the schedule.', 'See the schedule.'],
      ['an edited', 'See the schedule.', 'See the annex.'],
    ] as const) {
      test(`cites ${name} ${kind} once in the deleted and once in the inserted text`, async () => {
        const note = (value: string) => p(value);
        const before = await buildDocxWithNoteXml(p('The old last words.'), kind, note(noteBefore));
        const withNote = await buildDocxWithNoteXml(p('Payment is due.'), kind, note(noteAfter));
        const archive = await DocxArchive.load(withNote);
        archive.setDocumentXml((await archive.getDocumentXml()).replace('</w:p>', `</w:p>${p('New.')}${p('Second.')}`));
        const after = await archive.save();

        const result = await compare(before, after);
        const xml = await part(result.document);
        const cited = Array.from(parseXml(xml).getElementsByTagName(`w:${kind}Reference`)).map((reference) => ({
          id: reference.getAttribute('w:id'),
          change: (reference.parentNode!.parentNode as Element).tagName,
        }));
        expect(cited.map(({ change }) => change)).toEqual(['w:del', 'w:ins']);
        expect(new Set(cited.map(({ id }) => id)).size).toBe(2);
        expect(await finalPackageProofFailures(before, after, result.document, {
          unrepresentedChanges: result.unrepresentedChanges,
        })).toEqual([]);
      });
    }
  }
});

import { describe, expect, test } from 'vitest';
import { addTrackedRangeComments, DocxArchive, DocxDocument, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';
import { compareWithRevisionAttribution } from '../markdoc.js';
import { finalPackageProofFailures } from '../testing/finalPackageProof.js';
import { formatUnrepresentedChangeWarnings } from '../unrepresented-change-warnings.js';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const reference = (id: number) => `<w:r><w:commentReference w:id="${id}"/></w:r>`;
/** The marks that Word writes: a range and a reference for each comment of a thread. */
const thread = (text: string, ...ids: number[]) => ids.map((id) => `<w:commentRangeStart w:id="${id}"/>`).join('') + run(text)
  + ids.map((id) => `<w:commentRangeEnd w:id="${id}"/>${reference(id)}`).join('');
const paragraph = (content: string, properties = '') => `<w:p>${properties}${content}</w:p>`;
const LAST = paragraph(run('Last'));

/** id, text and, for a reply, the comment it answers; then whether it is resolved, or null for a comment without a row */
type Comment = [id: number, text: string, parent?: number, isResolved?: boolean | null];

async function build(body: string, comments: Comment[]): Promise<Buffer> {
  const paraId = (id: number) => `1000000${id}`;
  const part = (name: string, type: string, relationship: string, xml: string) => ({
    part: { path: `word/${name}.xml`, contentType: `application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml`, xml },
    relationship: { id: `rId${name}`, type: relationship, target: `${name}.xml` },
  });
  const parts = [
    part('comments', 'comments', `${OOXML.R_NS}/comments`, `<w:comments xmlns:w="${OOXML.W_NS}" xmlns:w14="${OOXML.W14_NS}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w14">${comments.map(([id, text]) =>
      `<w:comment w:id="${id}" w:author="Bob"><w:p w14:paraId="${paraId(id)}">${run(text)}</w:p></w:comment>`).join('')}</w:comments>`),
    part('commentsExtended', 'commentsExtended', 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended',
      `<w15:commentsEx xmlns:w15="${OOXML.W15_NS}">${comments.filter(([, , , state]) => state !== null).map(([id, , parent, isResolved]) =>
        `<w15:commentEx w15:paraId="${paraId(id)}"${parent === undefined ? '' : ` w15:paraIdParent="${paraId(parent)}"`} w15:done="${isResolved ? 1 : 0}"/>`).join('')}</w15:commentsEx>`),
  ];
  return buildDocxWithAncillaryParts({
    bodyXml: body, sectPrXml: '<w:sectPr/>',
    relationships: parts.map(({ relationship }) => relationship), parts: parts.map((entry) => entry.part),
  });
}

type Replies = Array<string | Replies>;
/** The comments after Accept All or Reject All: each text, followed by the list of its replies. */
async function threads(document: Buffer, resolve: 'acceptChanges' | 'rejectChanges'): Promise<{ text: string; comments: Replies }> {
  const copy = await DocxDocument.load(document);
  await copy[resolve]();
  const body = await (await DocxArchive.load((await copy.toBuffer({ cleanBookmarks: true })).buffer)).getDocumentXml();
  type Node = Awaited<ReturnType<DocxDocument['getComments']>>[number];
  const list = (nodes: Node[]): Replies => nodes.flatMap(({ text, replies }) => replies.length ? [text, list(replies)] : [text]);
  return {
    text: Array.from(parseXml(body).getElementsByTagName('w:p')).map((node) => node.textContent).join('|'),
    comments: list(await copy.getComments()),
  };
}

/** The ids of the comments whose reference, start or end is in a tracked deletion of `author`. */
async function deletedMarks(document: Buffer, author = 'Ann'): Promise<string[]> {
  const xml = parseXml(await (await DocxArchive.load(document)).getDocumentXml());
  return [...new Set(Array.from(xml.getElementsByTagName('w:del')).filter((node) => node.getAttribute('w:author') === author)
    .flatMap((node) => ['w:commentReference', 'w:commentRangeStart', 'w:commentRangeEnd'].flatMap((name) =>
      Array.from(node.getElementsByTagName(name)).map((mark) => mark.getAttribute('w:id')!))))];
}

const DATE = new Date('2026-12-01T00:00:00Z');
const compare = (original: Buffer, revised: Buffer) => compareDocuments(original, revised, { author: 'Ann', date: DATE, revisionFidelity: true });
/** The runs and marks of the body in order, with their parents. */
async function marks(document: Buffer): Promise<string[]> {
  const xml = parseXml(await (await DocxArchive.load(document)).getDocumentXml());
  return Array.from(xml.getElementsByTagName('*')).filter(({ localName }) => localName?.startsWith('comment'))
    .map((mark) => `${(mark.parentNode as Element).localName}/${mark.localName} ${mark.getAttribute('w:id')}`);
}
const row = (content: string) => `<w:tr><w:tc><w:tcPr><w:tcW w:w="5000" w:type="dxa"/></w:tcPr>${content}</w:tc></w:tr>`;
const table = (...rows: string[]) => `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>${rows.join('')}</w:tbl>`;
const textBox = (content: string) => `<w:p><w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" Requires="wps"><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="Box"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr/><wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" style="width:72pt;height:72pt"><v:textbox><w:txbxContent>${content}</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>`;
const root: Comment = [1, 'Root'];
const old: Comment = [2, 'Old', 1];

/** @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5 */
describe('deleted and changed replies to a comment that stays (#2109)', () => {
  test('a deleted reply stays without a tracked deletion, and the result names it', async () => {
    const { document, unrepresentedChanges } = await compare(
      await build(paragraph(thread('Body', 1, 2)) + LAST, [root, old]), await build(paragraph(thread('Body', 1)) + LAST, [root]));
    expect(await deletedMarks(document)).toEqual([]);
    expect(unrepresentedChanges).toEqual([
      { scope: 'comment', kind: 'removed', sectionIndex: 0, comment: { partPath: 'word/document.xml', id: '2', author: 'Bob', text: 'Old' } },
    ]);
    expect(formatUnrepresentedChangeWarnings(unrepresentedChanges)).toEqual([expect.stringContaining('no longer has the reply "Old" by Bob')]);
    for (const resolve of ['acceptChanges', 'rejectChanges'] as const) {
      expect(await threads(document, resolve)).toEqual({ text: 'Body|Last', comments: ['Root', ['Old']] });
    }
  }, 30_000);

  test('a changed reply: Accept All has the old and the new one, Reject All only the old', async () => {
    const { document, unrepresentedChanges } = await compare(
      await build(paragraph(thread('Body', 1, 2)) + LAST, [root, old]), await build(paragraph(thread('Body', 1, 2)) + LAST, [root, [2, 'New', 1]]));
    expect(await deletedMarks(document)).toEqual([]);
    expect(unrepresentedChanges?.map(({ comment }) => comment?.text)).toEqual(['Old']);
    const accepted = await threads(document, 'acceptChanges');
    expect([accepted.comments[0], [...accepted.comments[1] as Replies].sort()]).toEqual(['Root', ['New', 'Old']]);
    expect((await threads(document, 'rejectChanges')).comments).toEqual(['Root', ['Old']]);
  }, 30_000);

  test('only the reply leaves a run that holds deleted text too', async () => {
    const shared = `<w:r><w:t> gone</w:t><w:commentReference w:id="2"/></w:r>`;
    const { document, unrepresentedChanges } = await compare(
      await build(paragraph(thread('Body', 1) + shared) + LAST, [root, old]), await build(paragraph(thread('Body', 1)) + LAST, [root]));
    expect(unrepresentedChanges).toHaveLength(1);
    expect(await threads(document, 'acceptChanges')).toEqual({ text: 'Body|Last', comments: ['Root', ['Old']] });
    expect(await threads(document, 'rejectChanges')).toEqual({ text: 'Body gone|Last', comments: ['Root', ['Old']] });
  }, 30_000);

  test.each<[string, string, Comment[], string, Comment[], Replies]>([
    ['the whole thread', paragraph(thread('Body', 1, 2)), [root, old], paragraph(run('Body')), [], []],
    ['a changed first comment', paragraph(thread('Body', 1, 2)), [root, old], paragraph(thread('Body', 1, 2)), [[1, 'New root'], old], ['New root', ['Old']]],
    ['the paragraph of the thread', paragraph(run('First')) + paragraph(thread('Body', 1, 2)), [root, old], paragraph(run('First')), [], []],
    ['one of two threads', paragraph(thread('Body', 1, 2) + thread(' more', 3)), [root, old, [3, 'Other']],
      paragraph(run('Body') + thread(' more', 3)), [[3, 'Other']], ['Other']],
  ])('%s is still a tracked deletion', async (_name, before, commentsBefore, after, commentsAfter, accepted) => {
    const { document, unrepresentedChanges } = await compare(await build(before + LAST, commentsBefore), await build(after + LAST, commentsAfter));
    expect(unrepresentedChanges ?? []).toEqual([]);
    expect((await deletedMarks(document)).length).toBeGreaterThan(0);
    expect((await threads(document, 'acceptChanges')).comments).toEqual(accepted);
    const { comments } = await threads(document, 'rejectChanges');
    expect(comments).toHaveLength(commentsBefore.length);
    expect(comments).toEqual(expect.arrayContaining(['Root', ['Old']]));
  }, 30_000);

  /** The reply is not beside the first comment: its reference moves there, so nothing that Accept All removes has it. */
  test.each<[string, string, string, string]>([
    ['deleted first paragraph', paragraph(reference(2) + run('Gone')) + paragraph(thread('Body', 1)), paragraph(thread('Body', 1)), 'Body|Last'],
    ['deleted middle paragraph', paragraph(thread('Body', 1)) + paragraph(run('Gone') + reference(2)), paragraph(thread('Body', 1)), 'Body|Last'],
    ['deleted table row', paragraph(thread('Body', 1)) + table(row(paragraph(run('Stays'))), row(paragraph(run('Gone') + reference(2)))) + paragraph(run('Next')),
      paragraph(thread('Body', 1)) + table(row(paragraph(run('Stays')))) + paragraph(run('Next')), 'Body|Stays|Next|Last'],
  ])('a reply in a %s stays with its thread', async (_name, before, after, accepted) => {
    const { document, unrepresentedChanges } = await compare(await build(before + LAST, [root, old]), await build(after + LAST, [root]));
    expect(unrepresentedChanges?.map(({ scope, comment }) => [scope, comment?.text])).toEqual([['comment', 'Old']]);
    expect((await marks(document)).filter((mark) => mark.startsWith('r/'))).toEqual(['r/commentReference 1', 'r/commentReference 2']);
    expect(await threads(document, 'acceptChanges')).toEqual({ text: accepted, comments: ['Root', ['Old']] });
    expect((await threads(document, 'rejectChanges')).comments).toEqual(['Root', ['Old']]);
  }, 30_000);

  test('replies of one deleted run keep their order', async () => {
    const { document, unrepresentedChanges } = await compare(
      await build(paragraph(thread('Body', 1) + '<w:r><w:t> gone</w:t><w:commentReference w:id="2"/><w:commentReference w:id="3"/></w:r>') + LAST, [root, old, [3, 'Third', 1]]),
      await build(paragraph(thread('Body', 1)) + LAST, [root]));
    expect(unrepresentedChanges?.map(({ comment }) => comment?.text)).toEqual(['Old', 'Third']);
    expect((await marks(document)).filter((mark) => mark.startsWith('r/'))).toEqual([1, 2, 3].map((id) => `r/commentReference ${id}`));
  }, 30_000);

  test('in a text box, both copies of the text keep the reply, and only references are in runs', async () => {
    const { document, unrepresentedChanges } = await compare(
      await build(textBox(paragraph(thread('Boxed', 1, 2))) + LAST, [root, old]), await build(textBox(paragraph(thread('Boxed', 1))) + LAST, [root]));
    expect(unrepresentedChanges?.map(({ comment }) => comment?.text)).toEqual(['Old']);
    const copy = ['p/commentRangeStart 1', 'p/commentRangeEnd 1', 'r/commentReference 1', 'r/commentReference 2'];
    expect(await marks(document)).toEqual([...copy, ...copy]);
  }, 30_000);

  test('a reply that only stands at another place is not called deleted', async () => {
    const { document, unrepresentedChanges } = await compare(
      await build(paragraph(thread('Body', 1) + reference(2) + run(' and a tail of words here')) + LAST, [root, old]),
      await build(paragraph(thread('Body', 1) + run(' and a tail of words here') + reference(2)) + LAST, [root, old]));
    expect(unrepresentedChanges).toEqual([expect.objectContaining({ scope: 'comment', kind: 'changed' })]);
    expect(formatUnrepresentedChangeWarnings(unrepresentedChanges)).toEqual([expect.stringContaining('stands at another place')]);
    expect((await threads(document, 'rejectChanges')).comments).toEqual(['Root', ['Old']]);
  }, 30_000);

  test('a reply that moves to the next paragraph leaves no half of a tracked move', async () => {
    const { document, unrepresentedChanges } = await compare(
      await build(paragraph(thread('Body', 1) + reference(2)) + paragraph(run('Second paragraph')) + LAST, [root, old]),
      await build(paragraph(thread('Body', 1)) + paragraph(run('Second paragraph') + reference(2)) + LAST, [root, old]));
    expect(unrepresentedChanges?.map(({ kind }) => kind)).toEqual(['changed']);
    const xml = parseXml(await (await DocxArchive.load(document)).getDocumentXml());
    expect(Array.from(xml.getElementsByTagName('*')).map(({ localName }) => localName).filter((name) => name?.startsWith('move'))).toEqual([]);
    expect(xml.getElementsByTagName('w:ins')).toHaveLength(1);
    expect(await threads(document, 'rejectChanges')).toEqual({ text: 'Body|Second paragraph|Last', comments: ['Root', ['Old']] });
  }, 30_000);

  test('a move that was already empty in both documents stays', async () => {
    const by = 'w:author="Cat" w:date="2026-01-01T00:00:00Z"';
    const moved = paragraph(`${run('From')}<w:moveFromRangeStart w:id="70" w:name="m1" ${by}/><w:moveFromRangeEnd w:id="70"/>`)
      + paragraph(`<w:moveToRangeStart w:id="71" w:name="m1" ${by}/><w:moveTo w:id="72" ${by}>${run('moved')}</w:moveTo><w:moveToRangeEnd w:id="71"/>`);
    const { document } = await compare(await build(paragraph(thread('Body', 1, 2)) + moved + LAST, [root, old]), await build(paragraph(thread('Body', 1)) + moved + LAST, [root]));
    const xml = parseXml(await (await DocxArchive.load(document)).getDocumentXml());
    expect(Array.from(xml.getElementsByTagName('*')).map(({ localName }) => localName).filter((name) => name?.startsWith('move')))
      .toEqual(['moveFromRangeStart', 'moveFromRangeEnd', 'moveToRangeStart', 'moveTo', 'moveToRangeEnd']);
  }, 30_000);

  test('a thread in a pending insertion stays in it, with the deleted reply', async () => {
    const pending = (...ids: number[]) => paragraph(run('Body') + ids.map((id) =>
      `<w:ins w:id="${90 + id}" w:author="Cat" w:date="2026-01-01T00:00:00Z">${reference(id)}</w:ins>`).join(''));
    const { document } = await compare(await build(pending(1, 2) + LAST, [root, old]), await build(pending(1) + LAST, [root]));
    const xml = parseXml(await (await DocxArchive.load(document)).getDocumentXml());
    const revisions = Array.from(xml.getElementsByTagName('*')).filter(({ localName }) => localName === 'ins' || localName === 'del');
    expect(revisions.map((node) => [node.getAttribute('w:author'), node.getElementsByTagName('w:commentReference').length])).toEqual([['Cat', 2]]);
    expect((await threads(document, 'acceptChanges')).comments).toEqual(['Root', ['Old']]);
    expect((await threads(document, 'rejectChanges')).comments).toEqual([]);
  }, 30_000);

  test('a deletion that only the revised document tracks does not double the reply', async () => {
    const { document } = await compare(await build(paragraph(thread('Body', 1) + reference(2)) + LAST, [root, old]),
      await build(paragraph(thread('Body', 1) + `<w:del w:id="90" w:author="Ann" w:date="2026-12-01T00:00:00Z">${reference(2)}</w:del>`) + LAST, [root, old]));
    expect((await threads(document, 'rejectChanges')).comments).toEqual(['Root', ['Old']]);
  }, 30_000);

  test('the warning shortens a long reply', async () => {
    const { unrepresentedChanges } = await compare(
      await build(paragraph(thread('Body', 1, 2)) + LAST, [root, [2, 'x'.repeat(500), 1]]), await build(paragraph(thread('Body', 1)) + LAST, [root]));
    expect(formatUnrepresentedChangeWarnings(unrepresentedChanges)[0]).toContain(`"${'x'.repeat(79)}…"`);
  }, 30_000);

  /** Also when the earlier deletion has the author and the date of this comparison. */
  test.each(['Cat', 'Ann'])('a deletion by %s that both documents already track is left alone', async (author) => {
    const pending = paragraph(thread('Body', 1) + `<w:del w:id="90" w:author="${author}" w:date="2026-12-01T00:00:00Z">${reference(2)}</w:del>`);
    const { document, unrepresentedChanges } = await compare(
      await build(pending + LAST, [root, old]), await build(pending + paragraph(run('Added')) + LAST, [root, old]));
    expect(unrepresentedChanges ?? []).toEqual([]);
    expect(await deletedMarks(document, author)).toEqual(['2']);
  }, 30_000);
});

const style = '<w:rPr><w:rStyle w:val="CommentReference"/></w:rPr>';
/** The reference of the first comment in a run with a format and text of its own. */
const rootReference = (format = '', before = '', after = '') => {
  const text = (content: string) => (content ? `<w:t xml:space="preserve">${content}</w:t>` : '');
  return `<w:r>${format}${text(before)}<w:commentReference w:id="1"/>${text(after)}</w:r>`;
};
const marked = (first: string, withReply: boolean, tail = '') => paragraph(
  `<w:commentRangeStart w:id="1"/>${withReply ? '<w:commentRangeStart w:id="2"/>' : ''}${run('Body')}<w:commentRangeEnd w:id="1"/>${first}`
  + (withReply ? `<w:commentRangeEnd w:id="2"/>${reference(2)}` : '') + tail);

/**
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 */
describe('a first comment whose reference was only rewritten in place (#2112)', () => {
  test.each<[string, string, string, string, string]>([
    ['has another format', rootReference(style), rootReference(), 'Body', 'Body'],
    ['shared a run with deleted text', rootReference('', ' gone'), rootReference(), 'Body gone', 'Body'],
    ['now shares a run with new text', rootReference(), rootReference('', ' new'), 'Body', 'Body new'],
    ['stands between texts that changed', rootReference('', ' gone', ' lost'), rootReference(style, ' new', ' here'), 'Body gone lost', 'Body new here'],
  ])('%s: the thread is not copied, and both results have its reply', async (_name, before, after, rejected, accepted) => {
    for (const replyStays of [true, false]) {
      const { document, unrepresentedChanges } = await compare(
        await build(marked(before, true) + LAST, [root, old]), await build(marked(after, replyStays) + LAST, replyStays ? [root, old] : [root]));
      expect(unrepresentedChanges?.map(({ comment }) => comment?.text) ?? []).toEqual(replyStays ? [] : ['Old']);
      expect(await deletedMarks(document)).toEqual([]);
      expect((await marks(document)).filter((mark) => mark.startsWith('r/'))).toEqual(['r/commentReference 1', 'r/commentReference 2']);
      expect(await threads(document, 'rejectChanges')).toEqual({ text: `${rejected}|Last`, comments: ['Root', ['Old']] });
      expect(await threads(document, 'acceptChanges')).toEqual({ text: `${accepted}|Last`, comments: ['Root', ['Old']] });
      const xml = parseXml(await (await DocxArchive.load(document)).getDocumentXml());
      const revisionIds = ['w:ins', 'w:del', 'w:rPrChange'].flatMap((name) => Array.from(xml.getElementsByTagName(name)).map((node) => node.getAttribute('w:id')));
      expect(new Set(revisionIds).size).toBe(revisionIds.length);
    }
  }, 30_000);

  test('Reject All gives the reference its old format back', async () => {
    const { document } = await compare(await build(marked(rootReference(style, ' gone'), true) + LAST, [root, old]), await build(marked(rootReference(), true) + LAST, [root, old]));
    const styles = async (resolve: 'acceptChanges' | 'rejectChanges') => {
      const copy = await DocxDocument.load(document);
      await copy[resolve]();
      const xml = parseXml(await (await DocxArchive.load((await copy.toBuffer({ cleanBookmarks: true })).buffer)).getDocumentXml());
      const [mark] = Array.from(xml.getElementsByTagName('w:commentReference'));
      return Array.from((mark!.parentNode as Element).getElementsByTagName('w:rStyle')).map((node) => node.getAttribute('w:val'));
    };
    expect(await styles('rejectChanges')).toEqual(['CommentReference']);
    expect(await styles('acceptChanges')).toEqual([]);
  }, 30_000);

  test('a deleted and an inserted field around the reference each stay whole', async () => {
    const char = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
    const field = (target: string, first: string) =>
      `${char('begin')}<w:r><w:instrText xml:space="preserve"> HYPERLINK "https://example.com/${target}" </w:instrText></w:r>${char('separate')}${first}${char('end')}`;
    const { document } = await compare(
      await build(marked(field('a', rootReference(style, 'old link', ' rest old')), true) + LAST, [root, old]),
      await build(marked(field('b', rootReference('', 'new link', ' rest new')), true) + LAST, [root, old]));
    const xml = parseXml(await (await DocxArchive.load(document)).getDocumentXml());
    const chars = Array.from(xml.getElementsByTagName('w:fldChar')).map((node) => node.getAttribute('w:fldCharType'));
    expect(chars).toEqual(Array(chars.length / 3).fill(['begin', 'separate', 'end']).flat());
    expect((await threads(document, 'rejectChanges')).text).toBe('Body HYPERLINK "https://example.com/a" old link rest old|Last');
    expect((await threads(document, 'acceptChanges')).text).toBe('Body HYPERLINK "https://example.com/b" new link rest new|Last');
  }, 30_000);

  /** The result names the first and the last revision of an edit, and the reason for the edit is a comment on them. */
  test.each([['in the middle of', ' gone', ' new'], ['before', '', '']])('an attributed edit is named whole with the reference %s it', async (_name, gone, added) => {
    const [before, after] = [rootReference(style, gone, ' lost'), rootReference('', added, ' here')];
    const anchored = await DocxDocument.load(await build(marked(before, false) + LAST, [root]));
    anchored.insertParagraphBookmarks('attribution');
    const [paragraphId] = anchored.buildDocumentView().nodes.map(({ id }) => id);
    const original = (await anchored.toBuffer({ cleanBookmarks: false })).buffer;
    const archive = await DocxArchive.load(original);
    const source = await archive.getDocumentXml();
    expect(source).toContain(before);
    archive.setFile('word/document.xml', source.replace(before, after));
    const { document, revisionAttributions } = await compareWithRevisionAttribution(original, await archive.save(), {
      author: 'Ann', date: DATE, revisionAttributionRanges: [{
        operationId: 'edit', side: 'revised', startParagraphId: paragraphId!, start: 'Body'.length, endParagraphId: paragraphId!, end: `Body${added} here`.length,
      }],
    });
    const commented = await addTrackedRangeComments(document, revisionAttributions.map((attribution) => (
      { ...attribution, text: 'Reason', author: 'Ann', initials: 'A', date: DATE.toISOString() })));
    const xml = parseXml(await (await DocxArchive.load(commented)).getDocumentXml());
    const reason = Array.from(xml.getElementsByTagName('w:commentRangeStart')).map((mark) => mark.getAttribute('w:id')).find((id) => id !== '1');
    let covered = '';
    let isInside = false;
    for (const element of Array.from(xml.getElementsByTagName('*'))) {
      if (element.localName === 'commentRangeStart' && element.getAttribute('w:id') === reason) isInside = true;
      if (element.localName === 'commentRangeEnd' && element.getAttribute('w:id') === reason) isInside = false;
      if (isInside && element.localName === 't') covered += element.textContent;
    }
    expect(covered).toBe(`${added} here`);
  }, 30_000);
});

/**
 * The reply answers a first comment that the redline holds twice, so the reply
 * is there twice too, although its own reference did not change.
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
 */
describe('a reply whose first comment is deleted and inserted again (#2133)', () => {
  const link = (anchor: string, content: string) => `<w:hyperlink w:anchor="${anchor}">${content}</w:hyperlink>`;
  const start = (id: number) => `<w:commentRangeStart w:id="${id}"/>`;
  const end = (id: number) => `<w:commentRangeEnd w:id="${id}"/>`;
  const nested: Comment = [3, 'Nested', 2];
  test.each<[string, string, string, Comment[], string, string, Replies]>([
    ['in a replaced link', paragraph(run('See ') + link('a', run('old link') + reference(1)) + run(' and more') + reference(2)),
      paragraph(run('See ') + link('b', run('new target') + reference(1)) + run(' and more') + reference(2)), [root, old], 'See old link and more', 'See new target and more', ['Root', ['Old']]],
    ['moved in its paragraph', paragraph(run('One two') + reference(1) + run(' three four five six') + reference(2)),
      paragraph(run('One two') + run(' three four five six') + reference(1) + reference(2)), [root, old], 'One two three four five six', 'One two three four five six', ['Root', ['Old']]],
    ['moved, each comment with a range', paragraph(start(1) + start(2) + run('One two') + end(1) + reference(1) + run(' three four five six') + end(2) + reference(2)),
      paragraph(start(1) + start(2) + run('One two three four five six') + end(1) + reference(1) + end(2) + reference(2)), [root, old], 'One two three four five six', 'One two three four five six', ['Root', ['Old']]],
    ['moved, the reply in a run with text', paragraph(run('One two') + reference(1) + '<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve"> three four</w:t><w:commentReference w:id="2"/><w:t xml:space="preserve"> five six</w:t></w:r>'),
      paragraph(run('One two') + '<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve"> three four</w:t><w:commentReference w:id="2"/><w:t xml:space="preserve"> five six</w:t></w:r>' + reference(1)), [root, old], 'One two three four five six', 'One two three four five six', ['Root', ['Old']]],
    ['moved, with a reply to the reply', paragraph(run('One two') + reference(1) + run(' three four five six') + reference(2) + reference(3)),
      paragraph(run('One two') + run(' three four five six') + reference(1) + reference(2) + reference(3)), [root, old, nested], 'One two three four five six', 'One two three four five six', ['Root', ['Old', ['Nested']]]],
  ])('%s: both results have the whole thread once', async (_name, before, after, comments, rejected, accepted, thread) => {
    const [original, revised] = [await build(before + LAST, comments), await build(after + LAST, comments)];
    const { document, unrepresentedChanges } = await compare(original, revised);
    expect(await threads(document, 'rejectChanges')).toEqual({ text: `${rejected}|Last`, comments: thread });
    expect(await threads(document, 'acceptChanges')).toEqual({ text: `${accepted}|Last`, comments: thread });
    expect(unrepresentedChanges ?? []).toEqual([]);
    const xml = parseXml(await (await DocxArchive.load(document)).getDocumentXml());
    const revisionIds = ['w:ins', 'w:del', 'w:rPrChange'].flatMap((name) => Array.from(xml.getElementsByTagName(name)).map((node) => node.getAttribute('w:id')));
    expect(new Set(revisionIds).size).toBe(revisionIds.length);
    expect(await finalPackageProofFailures(original, revised, document, { unrepresentedChanges })).toEqual([]);
  }, 30_000);

  const words = ' three four five six';
  const before = paragraph(run('One two') + reference(1) + run(words) + reference(2));
  const after = paragraph(run('One two') + run(words) + reference(1) + reference(2));

  test.each([[true], [false]])('a first comment that moved to or from the paragraph of its reply (to: %s)', async (isTowards) => {
    const apart = await build(paragraph(run('One two' + words) + reference(2)) + paragraph(run('Second paragraph') + reference(1)) + LAST, [root, old]);
    const together = await build(paragraph(run('One two') + reference(1) + run(words) + reference(2)) + paragraph(run('Second paragraph')) + LAST, [root, old]);
    const { document, unrepresentedChanges } = await (isTowards ? compare(apart, together) : compare(together, apart));
    expect(unrepresentedChanges ?? []).toEqual([]);
    for (const resolve of ['acceptChanges', 'rejectChanges'] as const) {
      expect(await threads(document, resolve)).toEqual({ text: `One two${words}|Second paragraph|Last`, comments: ['Root', ['Old']] });
    }
  }, 30_000);

  test('an earlier format change on the run of the reply keeps an id of its own', async () => {
    const content = `<w:r><w:rPr><w:b/><w:rPrChange w:id="90" w:author="Zoe"><w:rPr/></w:rPrChange></w:rPr><w:t xml:space="preserve"> three four</w:t><w:commentReference w:id="2"/><w:t xml:space="preserve"> five six</w:t></w:r>`;
    const { document } = await compare(await build(paragraph(run('One two') + reference(1) + content) + LAST, [root, old]),
      await build(paragraph(run('One two') + content + reference(1)) + LAST, [root, old]));
    const xml = parseXml(await (await DocxArchive.load(document)).getDocumentXml());
    const ids = ['w:ins', 'w:del', 'w:rPrChange'].flatMap((name) => Array.from(xml.getElementsByTagName(name)).map((node) => node.getAttribute('w:id')));
    expect(new Set(ids).size).toBe(ids.length);
    expect((await threads(document, 'rejectChanges')).comments).toEqual(['Root', ['Old']]);
  }, 30_000);

  test('a resolved comment and reply are open again after Reject All when they were open', async () => {
    const { document, unrepresentedChanges } = await compare(await build(before + LAST, [root, old]),
      await build(after + LAST, [[1, 'Root', undefined, true], [2, 'Old', 1, true]]));
    expect(unrepresentedChanges ?? []).toEqual([]);
    for (const [resolve, states] of [['acceptChanges', ['1', '1']], ['rejectChanges', ['0', '0']]] as const) {
      const copy = await DocxDocument.load(document);
      await copy[resolve]();
      const archive = await DocxArchive.load((await copy.toBuffer({ cleanBookmarks: true })).buffer);
      const present = new Set(Array.from(parseXml((await archive.getFile('word/comments.xml'))!).getElementsByTagName('w:p')).map((node) => node.getAttribute('w14:paraId')));
      const rows = Array.from(parseXml((await archive.getFile('word/commentsExtended.xml'))!).getElementsByTagName('w15:commentEx'));
      expect(rows.filter((entry) => present.has(entry.getAttribute('w15:paraId'))).map((entry) => entry.getAttribute('w15:done'))).toEqual(states);
    }
  }, 30_000);

  test.each([
    ['resolved it', null, true, ['1', '0']],
    ['opened it again', true, null, ['0', '1']],
  ] as const)('a first comment has its earlier state after Reject All when one document has no row for it and the revised one %s', async (_, earlier, later, states) => {
    const { document } = await compare(await build(before + LAST, [[1, 'Root', undefined, earlier], [2, 'Old', 1]]),
      await build(after + LAST, [[1, 'Root', undefined, later], [2, 'Old', 1]]));
    const found = await Promise.all((['acceptChanges', 'rejectChanges'] as const).map(async (resolve) => {
      const copy = await DocxDocument.load(document);
      await copy[resolve]();
      const archive = await DocxArchive.load((await copy.toBuffer({ cleanBookmarks: true })).buffer);
      const comment = Array.from(parseXml((await archive.getFile('word/comments.xml'))!).getElementsByTagName('w:comment')).find((node) => node.textContent === 'Root')!;
      const paraId = comment.getElementsByTagName('w:p')[0]!.getAttribute('w14:paraId');
      const row = Array.from(parseXml((await archive.getFile('word/commentsExtended.xml'))!).getElementsByTagName('w15:commentEx')).find((node) => node.getAttribute('w15:paraId') === paraId);
      return row?.getAttribute('w15:done') ?? '0';
    }));
    expect(found).toEqual(states);
  }, 30_000);

  test('a reply in a text box is right in both forms of the drawing', async () => {
    const box = textBox(paragraph('<w:commentRangeStart w:id="2"/>' + run('Boxed') + '<w:commentRangeEnd w:id="2"/>' + reference(2)));
    const moved = (place: 0 | 1) => paragraph(run('One two') + (place ? '' : reference(1)) + run(words) + (place ? reference(1) : ''));
    const { document } = await compare(await build(moved(0) + box + LAST, [root, old]), await build(moved(1) + box + LAST, [root, old]));
    for (const resolve of ['acceptChanges', 'rejectChanges'] as const) {
      expect((await threads(document, resolve)).comments).toEqual(['Root', ['Old']]);
      const copy = await DocxDocument.load(document);
      await copy[resolve]();
      const archive = await DocxArchive.load((await copy.toBuffer({ cleanBookmarks: true })).buffer);
      const comments = new Set(Array.from(parseXml((await archive.getFile('word/comments.xml'))!).getElementsByTagName('w:comment')).map((node) => node.getAttribute('w:id')));
      const body = parseXml(await archive.getDocumentXml());
      const [newer, older] = ['mc:Choice', 'mc:Fallback'].map((name) => Array.from(body.getElementsByTagName(name)[0]!.getElementsByTagName('*'))
        .filter((node) => node.localName?.startsWith('comment')).map((node) => `${node.localName} ${node.getAttribute('w:id')}`));
      expect(older).toEqual(newer);
      expect(newer).toHaveLength(3);
      for (const mark of newer!) expect(comments).toContain(mark.split(' ')[1]);
    }
  }, 30_000);
});

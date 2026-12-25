import { describe, expect, test } from 'vitest';
import { DocxArchive, DocxDocument, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';
import { formatUnrepresentedChangeWarnings } from '../unrepresented-change-warnings.js';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const reference = (id: number) => `<w:r><w:commentReference w:id="${id}"/></w:r>`;
/** The marks that Word writes: a range and a reference for each comment of a thread. */
const thread = (text: string, ...ids: number[]) => ids.map((id) => `<w:commentRangeStart w:id="${id}"/>`).join('') + run(text)
  + ids.map((id) => `<w:commentRangeEnd w:id="${id}"/>${reference(id)}`).join('');
const paragraph = (content: string, properties = '') => `<w:p>${properties}${content}</w:p>`;
const LAST = paragraph(run('Last'));

/** id, text and, for a reply, the comment it answers */
type Comment = [id: number, text: string, parent?: number];

async function build(body: string, comments: Comment[]): Promise<Buffer> {
  const paraId = (id: number) => `1000000${id}`;
  const part = (name: string, type: string, relationship: string, xml: string) => ({
    part: { path: `word/${name}.xml`, contentType: `application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml`, xml },
    relationship: { id: `rId${name}`, type: relationship, target: `${name}.xml` },
  });
  const parts = [
    part('comments', 'comments', `${OOXML.R_NS}/comments`, `<w:comments xmlns:w="${OOXML.W_NS}" xmlns:w14="${OOXML.W14_NS}">${comments.map(([id, text]) =>
      `<w:comment w:id="${id}" w:author="Bob"><w:p w14:paraId="${paraId(id)}">${run(text)}</w:p></w:comment>`).join('')}</w:comments>`),
    part('commentsExtended', 'commentsExtended', 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended',
      `<w15:commentsEx xmlns:w15="${OOXML.W15_NS}">${comments.map(([id, , parent]) =>
        `<w15:commentEx w15:paraId="${paraId(id)}"${parent === undefined ? '' : ` w15:paraIdParent="${paraId(parent)}"`} w15:done="0"/>`).join('')}</w15:commentsEx>`),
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

const compare = (original: Buffer, revised: Buffer) => compareDocuments(original, revised, { author: 'Ann', revisionFidelity: true });
const root: Comment = [1, 'Root'];
const old: Comment = [2, 'Old', 1];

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

  test('a deletion that both documents already track is left alone', async () => {
    const pending = paragraph(thread('Body', 1) + `<w:del w:id="90" w:author="Cat" w:date="2026-01-01T00:00:00Z">${reference(2)}</w:del>`);
    const { document, unrepresentedChanges } = await compare(
      await build(pending + LAST, [root, old]), await build(pending + paragraph(run('Added')) + LAST, [root, old]));
    expect(unrepresentedChanges ?? []).toEqual([]);
    expect(await deletedMarks(document, 'Cat')).toEqual(['2']);
  }, 30_000);
});

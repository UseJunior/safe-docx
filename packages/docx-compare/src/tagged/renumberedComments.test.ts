import { describe, expect, test } from 'vitest';
import { DocxArchive, DocxDocument } from '@usejunior/docx-core';
import {
  build, commented, compareCommented, type CommentFixture, distinct, elements, p, run, textBox, value,
} from '../testing/commentedDocuments.js';
import { compareDocumentsAtomizer } from './pipeline.js';

const [HEADING, TERM, NOTICE, CLOSING] = [
  'Heading line one.', 'The term of this agreement is two years.', 'Notice is given in writing.', 'Closing line.'];
const plain = (text: string) => p(run(text));
const comment = (id: number, text: string, more: Partial<CommentFixture> = {}): CommentFixture => ({ id, text, isPlain: true, ...more });

/**
 * Compare, and return the text of every comment that a tracked change holds.
 * In the redline, and after Accept All and Reject All, each comment has its
 * reference and its rows, and the threads are those of the inputs.
 */
async function trackedComments(original: Buffer, revised: Buffer, story?: string) {
  const { archive, references, comments } = await compareCommented(original, revised, story);
  await threads(archive);
  await expectNoRowAlone(archive);
  const redline = await archive.save();
  for (const [resolve, input] of [['acceptChanges', revised], ['rejectChanges', original]] as const) {
    const copy = await DocxDocument.load(redline);
    await copy[resolve]();
    const resolved = await DocxArchive.load((await copy.toBuffer({ cleanBookmarks: true })).buffer);
    expect(await threads(resolved), resolve).toEqual(await threads(await DocxArchive.load(input)));
  }
  const texts = new Map(comments.map((element) => [value(element, 'id'), element.textContent]));
  const tracked: Record<'del' | 'ins', Array<string | null | undefined>> = { del: [], ins: [] };
  for (const path of ['word/document.xml', 'word/footnotes.xml']) {
    const xml = await archive.getFile(path);
    for (const kind of ['del', 'ins'] as const) {
      for (const change of xml ? elements(xml, kind) : []) {
        tracked[kind].push(...elements(change.toString(), 'commentReference').map((reference) => texts.get(value(reference, 'id'))));
      }
    }
  }
  return { archive, references, tracked };
}

/** Each comment as `text < text of the comment it answers`, once every part is found to name the same comments. */
async function threads(archive: DocxArchive): Promise<string[]> {
  const read = async (part: string, name: string) => {
    const xml = await archive.getFile(`word/${part}.xml`);
    return xml ? elements(xml, name) : [];
  };
  const comments = (await read('comments', 'comment')).map((element) => (
    { id: value(element, 'id'), text: element.textContent, paragraph: value(elements(element.toString(), 'p')[0]!, 'paraId') }));
  const references = [...await read('document', 'commentReference'), ...await read('footnotes', 'commentReference')];
  expect(comments.map(({ id }) => id).sort()).toEqual(references.map((element) => value(element, 'id')).sort());
  const paragraphs = comments.flatMap(({ paragraph }) => paragraph ?? []);
  expect(distinct(paragraphs)).toBe(true);
  const [rows, ids, extensible] = [
    await read('commentsExtended', 'commentEx'), await read('commentsIds', 'commentId'), await read('commentsExtensible', 'commentExtensible')];
  for (const part of [rows, ids]) expect(part.map((row) => value(row, 'paraId'))).toEqual(expect.arrayContaining(paragraphs));
  const durable = ids.map((row) => value(row, 'durableId'));
  expect(durable).toEqual(expect.arrayContaining(extensible.map((row) => value(row, 'durableId'))));
  return comments.map(({ text, paragraph }) => {
    const parent = value(rows.find((row) => value(row, 'paraId') === paragraph) ?? rows[0]!, 'paraIdParent');
    return `${text} < ${comments.find((other) => parent !== undefined && other.paragraph === parent)?.text ?? ''}`;
  }).sort();
}

/** No row of the redline is without its comment. */
async function expectNoRowAlone(archive: DocxArchive) {
  const paragraphs = elements((await archive.getFile('word/comments.xml'))!, 'p').flatMap((node) => value(node, 'paraId') ?? []);
  for (const part of ['commentsExtended', 'commentsIds']) {
    const rows = elements((await archive.getFile(`word/${part}.xml`))!, 'commentEx', 'commentId');
    expect(rows.map((row) => value(row, 'paraId')).sort(), part).toEqual([...paragraphs].sort());
  }
}

/** For a redline that keeps a deleted reply without tracking it (#2109), so that Accept All does not give the revised document. */
const compareForThreads = async (original: Buffer, revised: Buffer) =>
  DocxArchive.load((await compareDocumentsAtomizer(original, revised, { author: 'Comparison' })).document);

const TWO = [comment(0, 'About the term'), comment(1, 'About notice')];
const twoComments = (first = 0, second = 1) => commented(TERM, first) + commented(NOTICE, second);

// @conformance ECMA-376 edition 5, Part 1 § 17.13.4.2
// @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
describe('an unchanged comment that has another number in the revised document (#2150)', () => {
  test('nothing changed', async () => {
    const document = await build(plain(HEADING) + twoComments(), TWO);
    const { references, tracked } = await trackedComments(document, document);
    expect(references).toEqual(['0', '1']);
    expect(tracked).toEqual({ del: [], ins: [] });
  });

  test('a new comment before the others', async () => {
    const { references, tracked } = await trackedComments(
      await build(plain(HEADING) + twoComments(), TWO),
      await build(commented(HEADING, 0) + twoComments(1, 2), [comment(0, 'New'), comment(1, 'About the term'), comment(2, 'About notice')]));
    expect(references).toHaveLength(3);
    expect(tracked).toEqual({ del: [], ins: ['New'] });
  });

  test('the first of three comments removed', async () => {
    const { references, tracked } = await trackedComments(
      await build(commented(HEADING, 0) + twoComments(1, 2), [comment(0, 'Old'), comment(1, 'About the term'), comment(2, 'About notice')]),
      await build(plain(HEADING) + twoComments(), TWO));
    expect(references).toHaveLength(3);
    expect(tracked).toEqual({ del: ['Old'], ins: [] });
  });

  test.each<[string, string | null, string | null]>([
    ['other paragraph ids', '1000000A', '1000000B'],
    ['the paragraph ids of the two comments exchanged', '00000001', '00000000'],
    ['no paragraph ids', null, null],
    ['a paragraph id that the other comment had', '0000000A', '00000000'],
  ])('only %s', async (_name, first, second) => {
    const before = await build(plain(HEADING) + twoComments(), TWO.map((entry, index) => ({ ...entry, paragraphId: `0000000${index}` })));
    const after = await build(plain(HEADING) + twoComments(),
      [comment(0, 'About the term', { paragraphId: first }), comment(1, 'About notice', { paragraphId: second })]);
    for (const [original, revised] of [[before, after], [after, before]] as const) {
      // Where one document has no rows, the redline has those of the other, so it is not compared with both.
      const { archive, references, comments } = await compareCommented(original, revised);
      expect(references).toEqual(['0', '1']);
      expect(comments).toHaveLength(2);
      expect(await threads(archive)).toEqual(['About notice < ', 'About the term < ']);
      await expectNoRowAlone(archive);
      if (first !== null) expect((await trackedComments(original, revised)).tracked).toEqual({ del: [], ins: [] });
    }
  });

  test('one comment removed and another added, so that the numbers of the others are exchanged', async () => {
    const { references, tracked } = await trackedComments(
      await build(commented(HEADING, 0) + twoComments(1, 2) + plain(CLOSING), [comment(0, 'Old'), comment(1, 'About the term'), comment(2, 'About notice')]),
      await build(plain(HEADING) + twoComments(2, 1) + commented(CLOSING, 0), [comment(0, 'New'), comment(1, 'About notice'), comment(2, 'About the term')]));
    expect(references).toHaveLength(4);
    expect(tracked).toEqual({ del: ['Old'], ins: ['New'] });
  });

  test.each<[string, CommentFixture]>([
    ['text', comment(1, 'About the new term')],
    ['author', comment(1, 'About the term', { author: 'Flo' })],
    ['date', comment(1, 'About the term', { date: '2026-02-02T00:00:00Z' })],
  ])('a changed %s is still a deleted and an added comment', async (_name, changed) => {
    const { references, tracked } = await trackedComments(
      await build(plain(HEADING) + twoComments(), TWO),
      await build(commented(HEADING, 0) + twoComments(1, 2), [comment(0, 'New'), changed, comment(2, 'About notice')]));
    expect(references).toHaveLength(4);
    expect(tracked).toEqual({ del: ['About the term'], ins: ['New', changed.text] });
  });

  test('comments with the same content are paired in the order of the text', async () => {
    const same = (...ids: number[]) => ids.map((id) => comment(id, 'Agreed'));
    const { archive, tracked } = await trackedComments(
      await build(plain(HEADING) + commented(TERM, 5) + commented(NOTICE, 4), same(4, 5)),
      await build(commented(HEADING, 0) + commented(TERM, 1) + commented(NOTICE, 2), [comment(0, 'New'), ...same(2, 1)]));
    expect(tracked).toEqual({ del: [], ins: ['New'] });
    const [, ...others] = elements(await archive.getDocumentXml(), 'commentReference').map((reference) => value(reference, 'id'));
    expect(others).toEqual(['5', '4']);
  });

  test('replies stay with their own thread', async () => {
    const thread = (first: number) => [
      comment(first, 'About the term'), comment(first + 1, 'Agreed', { answers: first }), comment(first + 2, 'About notice'),
      comment(first + 3, 'Agreed', { answers: first + 2 }), comment(first + 4, 'Done', { answers: first + 2 })];
    const body = (first: number) => commented(TERM, first, first + 1) + commented(NOTICE, first + 2, first + 3, first + 4);
    const { archive, references, tracked } = await trackedComments(
      await build(plain(HEADING) + body(0), thread(0)), await build(commented(HEADING, 0) + body(1), [comment(0, 'New'), ...thread(1)]));
    expect(tracked).toEqual({ del: [], ins: ['New'] });
    expect(references.slice(1)).toEqual(['0', '1', '2', '3', '4']);
    const rows = elements((await archive.getFile('word/commentsExtended.xml'))!, 'commentEx')
      .map((row) => [value(row, 'paraId'), value(row, 'paraIdParent')]);
    expect(rows).toEqual(expect.arrayContaining([['00000001', '00000000'], ['00000003', '00000002'], ['00000004', '00000002']]));
  });

  test('a reply that kept its number, in a document that lost its thread rows', async () => {
    const body = commented(TERM, 0, 1) + plain(CLOSING);
    const thread = (paragraphId?: null) => [comment(0, 'About the term', { paragraphId }), comment(1, 'Agreed', { answers: 0, paragraphId })];
    for (const [before, after] of [[thread(), thread(null)], [thread(null), thread()]] as const) {
      const { archive, references } = await compareCommented(await build(body, before), await build(body, after));
      expect(references).toEqual(['0', '1']);
      expect(await threads(archive)).toEqual(['About the term < ', 'Agreed < About the term']);
      await expectNoRowAlone(archive);
    }
  });

  test('a reply under another comment is not the same reply', async () => {
    const archive = await compareForThreads(
      await build(commented(TERM, 0, 1) + plain(NOTICE), [comment(0, 'About the term'), comment(1, 'Agreed', { answers: 0 })]),
      await build(commented(TERM, 2) + commented(NOTICE, 0, 1), [comment(0, 'About notice'), comment(1, 'Agreed', { answers: 0 }), comment(2, 'About the term')]));
    expect(await threads(archive)).toEqual(['About notice < ', 'About the term < ', 'Agreed < About notice', 'Agreed < About the term']);
    await expectNoRowAlone(archive);
  });

  test('style ids that name the same style', async () => {
    const styles = (id: string, name = 'annotation text') => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/></w:style>`;
    const styled = (style: string) => TWO.map((entry) => ({ ...entry, style }));
    const body = plain(HEADING) + twoComments();
    const original = await build(body, styled('Kommentinteksti'), undefined, styles('Kommentinteksti'));
    expect((await trackedComments(original, await build(body, styled('CommentText'), undefined, styles('CommentText')))).tracked)
      .toEqual({ del: [], ins: [] });
    const quote = styles('Kommentinteksti') + styles('CommentText', 'Quote');
    expect((await trackedComments(original, await build(body, styled('CommentText'), undefined, quote))).tracked)
      .toEqual({ del: ['About the term', 'About notice'], ins: ['About the term', 'About notice'] });
  });

  test('text that Word divided into other runs on save', async () => {
    const whole = await build(plain(HEADING) + twoComments(), TWO);
    const divided = await DocxArchive.load(await build(commented(HEADING, 0) + twoComments(1, 2),
      [comment(0, 'New'), comment(1, 'About the term'), comment(2, 'About notice')]));
    divided.setFile('word/comments.xml', (await divided.getFile('word/comments.xml'))!
      .replace('About the term', 'About th</w:t></w:r><w:r w:rsidR="00AB12CD"><w:t>e term'));
    expect((await trackedComments(whole, await divided.save())).tracked).toEqual({ del: [], ins: ['New'] });
  });

  test('a UTC date that a newer Word added on save', async () => {
    const before = await build(plain(HEADING) + twoComments(), TWO);
    const after = await DocxArchive.load(before);
    after.setFile('word/comments.xml', (await after.getFile('word/comments.xml'))!.replaceAll('<w:comment w:id',
      '<w:comment xmlns:w16du="http://schemas.microsoft.com/office/word/2023/wordml/word16du" w16du:dateUtc="2026-01-01T05:00:00Z" w:id'));
    const saved = await after.save();
    for (const [original, revised] of [[before, saved], [saved, before]] as const) {
      expect((await trackedComments(original, revised)).tracked).toEqual({ del: [], ins: [] });
    }
  });

  test('in a footnote', async () => {
    const body = (heading: string) => heading + p(run('See the note.') + '<w:r><w:footnoteReference w:id="1"/></w:r>') + plain(CLOSING);
    const { archive, references, tracked } = await trackedComments(
      await build(body(plain(HEADING)), [comment(0, 'In the note')], commented(TERM, 0)),
      await build(body(commented(HEADING, 0)), [comment(0, 'New'), comment(1, 'In the note')], commented(TERM, 1)), 'word/footnotes.xml');
    expect(references).toHaveLength(2);
    expect(tracked).toEqual({ del: [], ins: ['New'] });
    expect(elements(await archive.getDocumentXml(), 'footnoteReference')).toHaveLength(1);
  });

  test('in a text box whose text changed', async () => {
    const box = (id: number, more = '') => textBox(commented(TERM, id) + more + plain(CLOSING));
    const { references, tracked } = await trackedComments(
      await build(plain(HEADING) + box(0) + commented(NOTICE, 1), [comment(0, 'In the box'), comment(1, 'About notice')]),
      await build(commented(HEADING, 0) + box(1, plain('More.')) + commented(NOTICE, 2), [comment(0, 'New'), comment(1, 'In the box'), comment(2, 'About notice')]));
    expect(references).toHaveLength(3);
    expect(tracked).toEqual({ del: [], ins: ['New'] });
  });
});

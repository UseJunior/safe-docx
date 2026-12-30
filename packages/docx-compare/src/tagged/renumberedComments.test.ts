import { describe, expect, test } from 'vitest';
import { DocxArchive, DocxDocument, OOXML } from '@usejunior/docx-core';
import {
  build, commented, compareCommented, type CommentFixture, distinct, elements, p, run, textBox, value,
} from '../testing/commentedDocuments.js';
import { formatUnrepresentedChangeWarnings } from '../unrepresented-change-warnings.js';
import { compareDocumentsAtomizer } from './pipeline.js';

const [HEADING, TERM, NOTICE, CLOSING] = [
  'Heading line one.', 'The term of this agreement is two years.', 'Notice is given in writing.', 'Closing line.'];
const plain = (text: string) => p(run(text));
const comment = (id: number, text: string, more: Partial<CommentFixture> = {}): CommentFixture => ({ id, text, isPlain: true, ...more });

/** A document with a header in `word/headers/cover.xml`. */
async function withHeader(body: string, header: string, comments: CommentFixture[]): Promise<Buffer> {
  const archive = await DocxArchive.load(await build(body, comments));
  archive.setFile('word/headers/cover.xml', `<w:hdr xmlns:w="${OOXML.W_NS}">${header}</w:hdr>`);
  archive.setFile('word/_rels/document.xml.rels', (await archive.getFile('word/_rels/document.xml.rels'))!
    .replace('</Relationships>', `<Relationship Id="rIdH" Type="${OOXML.R_NS}/header" Target="headers/cover.xml"/></Relationships>`));
  archive.setFile('[Content_Types].xml', (await archive.getFile('[Content_Types].xml'))!.replace('</Types>',
    '<Override PartName="/word/headers/cover.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>'));
  archive.setFile('word/document.xml', (await archive.getDocumentXml()).replace('<w:sectPr/>',
    `<w:sectPr><w:headerReference w:type="default" xmlns:r="${OOXML.R_NS}" r:id="rIdH"/></w:sectPr>`));
  return archive.save();
}

/**
 * Compare, and return the text of every comment that a tracked change holds.
 * In the redline, and after Accept All and Reject All, each comment has its
 * reference and its rows, and the threads are those of the inputs. The result
 * names no change of a comment that the redline does not show.
 */
async function trackedComments(original: Buffer, revised: Buffer, story?: string) {
  const { archive, references, comments, changes } = await compareCommented(original, revised, story);
  expect(changes.filter(({ scope }) => scope === 'comment')).toEqual([]);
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

/** The paragraph id that names a comment in the other parts: the last one. */
const keyOf = (comment: Element) => elements(comment.toString(), 'p').flatMap((node) => value(node, 'paraId') ?? []).at(-1);

/** Each comment as `text < text of the comment it answers (state)`, once every part is found to name the same comments. */
async function threads(archive: DocxArchive): Promise<string[]> {
  const read = async (part: string, name: string) => {
    const xml = await archive.getFile(`word/${part}.xml`);
    return xml ? elements(xml, name) : [];
  };
  const comments = (await read('comments', 'comment')).map((element) => (
    { id: value(element, 'id'), text: element.textContent, paragraph: keyOf(element) }));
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
    const row = rows.find((other) => value(other, 'paraId') === paragraph);
    const answered = row && comments.find((other) => other.paragraph === value(row, 'paraIdParent'));
    return `${text} <${answered ? ` ${answered.text}` : ''}${row ? value(row, 'done') === '1' ? ' (resolved)' : '' : ' (no row)'}`;
  }).sort();
}

/** No row of the redline is without its comment. */
async function expectNoRowAlone(archive: DocxArchive) {
  const paragraphs = elements((await archive.getFile('word/comments.xml'))!, 'comment').flatMap((comment) => keyOf(comment) ?? []);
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
    ['the paragraph ids of the two comments exchanged', '00000002', '00000001'],
    ['no paragraph ids', null, null],
    ['a paragraph id that the other comment had', '0000000A', '00000001'],
  ])('only %s', async (_name, first, second) => {
    const before = await build(plain(HEADING) + twoComments(), TWO.map((entry, index) => ({ ...entry, paragraphId: `0000000${index + 1}` })));
    const after = await build(plain(HEADING) + twoComments(),
      [comment(0, 'About the term', { paragraphId: first }), comment(1, 'About notice', { paragraphId: second })]);
    for (const [original, revised] of [[before, after], [after, before]] as const) {
      // Where one document has no rows, the redline has those of the other, so it is not compared with both.
      const { archive, references, comments } = await compareCommented(original, revised);
      expect(references).toEqual(['0', '1']);
      expect(comments).toHaveLength(2);
      expect(await threads(archive)).toEqual(['About notice < (resolved)', 'About the term < (resolved)']);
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
    expect(rows).toEqual(expect.arrayContaining([['00000002', '00000001'], ['00000004', '00000003'], ['00000005', '00000003']]));
  });

  test('a reply that kept its number, in a document that lost its thread rows', async () => {
    const body = commented(TERM, 0, 1) + plain(CLOSING);
    const thread = (paragraphId?: null) => [comment(0, 'About the term', { paragraphId }), comment(1, 'Agreed', { answers: 0, paragraphId })];
    for (const [before, after] of [[thread(), thread(null)], [thread(null), thread()]] as const) {
      const { archive, references } = await compareCommented(await build(body, before), await build(body, after));
      expect(references).toEqual(['0', '1']);
      expect(await threads(archive)).toEqual(['About the term < (resolved)', 'Agreed < About the term (resolved)']);
      await expectNoRowAlone(archive);
    }
  });

  test('a reply under another comment is not the same reply', async () => {
    const archive = await compareForThreads(
      await build(commented(TERM, 0, 1) + plain(NOTICE), [comment(0, 'About the term'), comment(1, 'Agreed', { answers: 0 })]),
      await build(commented(TERM, 2) + commented(NOTICE, 0, 1), [comment(0, 'About notice'), comment(1, 'Agreed', { answers: 0 }), comment(2, 'About the term')]));
    expect(await threads(archive)).toEqual(['About notice < (resolved)', 'About the term < (resolved)', 'Agreed < About notice (resolved)', 'Agreed < About the term (resolved)']);
    await expectNoRowAlone(archive);
  });

  test('a reply that became a comment of its own is not the same reply', async () => {
    const side = (answers?: number) => build(commented(TERM, 0, 1), [comment(0, 'About the term'), comment(1, 'Agreed', { answers })]);
    const archive = await compareForThreads(await side(0), await side());
    expect(await threads(archive)).toEqual(['About the term < (resolved)', 'Agreed < (resolved)', 'Agreed < About the term (resolved)']);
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

  test('a changed UTC date is a changed comment when there is no other date', async () => {
    const dated = async (utc: string) => {
      const archive = await DocxArchive.load(await build(plain(HEADING) + twoComments(), TWO));
      archive.setFile('word/comments.xml', (await archive.getFile('word/comments.xml'))!.replace(/ w:date="[^"]*"/u,
        ` xmlns:w16du="http://schemas.microsoft.com/office/word/2023/wordml/word16du" w16du:dateUtc="${utc}"`));
      return archive.save();
    };
    expect((await trackedComments(await dated('2026-01-01T05:00:00Z'), await dated('2026-01-02T05:00:00Z'))).tracked)
      .toEqual({ del: ['About the term'], ins: ['About the term'] });
  });

  // The rows name a comment by its last paragraph that has an id.
  test.each<[string, Array<string | null>, Array<string | null>]>([
    ['the first', ['0000000A', '0000000B'], ['0000000C', null]],
    ['the second', ['0000000C', null], ['0000000A', '0000000B']],
    ['the second, with the id of the first', ['0000000A', '0000000B'], ['0000000B', '0000000C']],
    ['none', ['0000000A', '0000000B'], [null, null]],
  ])('rows bound to another paragraph of the comment: %s', async (_name, before, after) => {
    const side = async (id: number, paragraphIds: Array<string | null>) => {
      const key = paragraphIds.filter((paragraphId) => paragraphId !== null).at(-1) ?? null;
      const archive = await DocxArchive.load(await build(commented(TERM, id), [comment(id, 'Two paragraphs', { paragraphId: key })]));
      const paragraphs = paragraphIds.map((paragraphId, index) =>
        `<w:p${paragraphId ? ` w14:paraId="${paragraphId}"` : ''}>${run(['Two ', 'paragraphs'][index]!)}</w:p>`);
      archive.setFile('word/comments.xml', (await archive.getFile('word/comments.xml'))!.replace(/<w:p[ >].*<\/w:p>/u, paragraphs.join('')));
      return archive.save();
    };
    const { archive, references } = await compareCommented(await side(0, before), await side(1, after));
    expect(references).toEqual(['0']);
    expect(await threads(archive)).toEqual(['Two paragraphs < (resolved)']);
    await expectNoRowAlone(archive);
  });

  test('in a header whose part has another name', async () => {
    const side = (inBox: number, inHeader: number) => withHeader(textBox(commented(TERM, inBox)) + plain(CLOSING), commented(NOTICE, inHeader),
      [comment(inBox, 'In the box'), comment(inHeader, 'In the header')]);
    const archive = await compareForThreads(await side(0, 1), await side(1, 0));
    const texts = new Map(elements((await archive.getFile('word/comments.xml'))!, 'comment').map((entry) => [value(entry, 'id'), entry.textContent]));
    const named = async (path: string) => elements((await archive.getFile(path))!, 'commentReference').map((mark) => texts.get(value(mark, 'id')));
    expect(await named('word/document.xml')).toEqual(['In the box']);
    expect(await named('word/headers/cover.xml')).toEqual(['In the header']);
  });

  test('beside a footnotes part of the original that is broken and unused', async () => {
    const broken = await DocxArchive.load(await build(plain(HEADING) + twoComments(), TWO));
    broken.setFile('word/footnotes.xml', `<w:footnotes xmlns:w="${OOXML.W_NS}"><w:footnote w:id="9">`);
    const revised = await build(commented(HEADING, 0) + twoComments(1, 2),
      [comment(0, 'New'), comment(1, 'About the term'), comment(2, 'About notice')]);
    const { document } = await compareDocumentsAtomizer(await broken.save(), revised, { author: 'Comparison' });
    expect(elements(await (await DocxArchive.load(document)).getDocumentXml(), 'commentReference')).toHaveLength(3);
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

/** Word has no tracked form for resolving a comment. */
describe('a comment that was resolved or reopened (#2150)', () => {
  const found = (text: string, resolved: boolean) => ({
    scope: 'comment', kind: 'changed', sectionIndex: 0, comment: { partPath: 'word/document.xml', id: '0', author: 'Ed', text, resolved } });
  const side = (id: number, isResolved: boolean, more: Partial<CommentFixture> = {}) => build(
    (id ? commented(HEADING, 0) : plain(HEADING)) + commented(TERM, id, id + 1) + plain(CLOSING),
    [...(id ? [comment(0, 'New')] : []), comment(id, 'About the term', { isResolved, ...more }), comment(id + 1, 'Agreed', { answers: id, isResolved })]);

  test.each([['that kept its number', 0], ['that has another number', 1]])('%s is named once for its thread', async (_name, id) => {
    for (const isResolved of [true, false]) {
      const { references, changes } = await compareCommented(await side(0, !isResolved), await side(id, isResolved));
      expect(references).toHaveLength(id ? 3 : 2);
      expect(changes).toEqual([found('About the term', isResolved)]);
      expect(formatUnrepresentedChangeWarnings(changes)).toEqual([
        expect.stringContaining(`"About the term" by Ed is ${isResolved ? 'resolved' : 'open'} in the revised document`)]);
    }
  });

  test('a row without a state, or no row, is an open comment', async () => {
    const without = async (pattern: RegExp) => {
      const archive = await DocxArchive.load(await side(0, false));
      archive.setFile('word/commentsExtended.xml', (await archive.getFile('word/commentsExtended.xml'))!.replace(pattern, ''));
      return archive.save();
    };
    for (const pattern of [/ w15:done="0"/gu, /<w15:commentEx .*\/>/u]) {
      expect((await compareCommented(await side(0, false), await without(pattern))).changes).toEqual([]);
      expect((await compareCommented(await side(0, true), await without(pattern))).changes).toEqual([found('About the term', false)]);
    }
  });

  test('is named in a header too', async () => {
    const side = (isResolved: boolean) => withHeader(plain(TERM), commented(NOTICE, 0), [comment(0, 'In the header', { isResolved })]);
    const { unrepresentedChanges } = await compareDocumentsAtomizer(await side(false), await side(true), { author: 'Comparison' });
    const { comment: place, ...change } = found('In the header', true);
    expect(unrepresentedChanges).toEqual([{ ...change, comment: { ...place, partPath: 'word/headers/cover.xml' } }]);
  });

  test('is not named when the redline already shows it as deleted or added', async () => {
    expect((await compareCommented(await side(0, false), await side(0, true, { text: 'About the new term' }))).changes
      .filter(({ comment: entry }) => entry?.resolved !== undefined)).toEqual([]);
    const moved = (body: string, isResolved: boolean) => build(plain(HEADING) + body + plain(CLOSING), [comment(0, 'About the term', { isResolved })]);
    const { references, changes } = await compareCommented(
      await moved(commented(TERM, 0) + plain(NOTICE), false), await moved(plain(NOTICE) + commented(TERM, 0), true));
    expect(references).toHaveLength(2);
    expect(changes).toEqual([]);
  });

  test('a reply whose only date changed is not named as moved', async () => {
    const dated = async (utc: string) => {
      const archive = await DocxArchive.load(await side(0, false));
      archive.setFile('word/comments.xml', (await archive.getFile('word/comments.xml'))!.replace(/(<w:comment w:id="1"[^>]*) w:date="[^"]*"/u,
        `$1 xmlns:w16du="http://schemas.microsoft.com/office/word/2023/wordml/word16du" w16du:dateUtc="${utc}"`));
      return archive.save();
    };
    // The last one has the same value in `w:date`.
    for (const original of [await dated('2026-01-01T05:00:00Z'), await side(0, false)]) {
      const { unrepresentedChanges } = await compareDocumentsAtomizer(original, await dated('2026-01-01T00:00:00Z'), { author: 'Comparison' });
      expect(unrepresentedChanges).toEqual([expect.objectContaining({ scope: 'comment', kind: 'removed' })]);
    }
  });
});

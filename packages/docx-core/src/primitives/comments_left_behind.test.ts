import { describe, expect, test } from 'vitest';
import { createRevisionContext, createRevisionIdState } from '../revisions/emit.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import type { Comment } from './comments.js';
import { DocxDocument } from './document.js';
import { OOXML } from './namespaces.js';
import { parseXml } from './xml.js';
import { DocxZip } from './zip.js';

type Note = { id: number; parent?: number };

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const start = (id: number) => `<w:commentRangeStart w:id="${id}"/>`;
const end = (id: number) => `<w:commentRangeEnd w:id="${id}"/>`;
const reference = (id: number) => `<w:r><w:commentReference w:id="${id}"/></w:r>`;
let nextRevision = 900;
const tracked = (name: 'ins' | 'del', author: string, content: string) =>
  `<w:${name} w:id="${nextRevision++}" w:author="${author}" w:date="2026-01-01T00:00:00Z">${content}</w:${name}>`;
const paragraph = (content: string) => `<w:p>${content}</w:p>`;

/** A document with Word-style comment parts; every note's text is `Note <id>`. */
async function open(bodyXml: string, notes: Note[]): Promise<DocxDocument> {
  const source = await buildDocxFromBodyXml(bodyXml);
  const document = await DocxDocument.load(source);
  // Let the product register the comment parts, then replace what it wrote.
  document.insertParagraphBookmarks('test');
  const anchor = document.readParagraphs().paragraphs[0]!.id;
  const seed = await document.addComment({ paragraphId: anchor, author: 'Seed', text: 'Seed' });
  await document.deleteComment({ commentId: seed.commentId });
  const zip = await DocxZip.load((await document.toBuffer({ cleanBookmarks: true })).buffer);
  zip.writeText('word/document.xml', await (await DocxZip.load(source)).readText('word/document.xml'));
  const paraId = (id: number) => `1000000${id}`;
  zip.writeText('word/comments.xml', `<w:comments xmlns:w="${OOXML.W_NS}" xmlns:w14="${OOXML.W14_NS}">${notes.map(({ id }) =>
    `<w:comment w:id="${id}" w:author="Ann"><w:p w14:paraId="${paraId(id)}">${run(`Note ${id}`)}</w:p></w:comment>`).join('')}</w:comments>`);
  zip.writeText('word/commentsExtended.xml', `<w15:commentsEx xmlns:w15="${OOXML.W15_NS}">${notes.map(({ id, parent }) =>
    `<w15:commentEx w15:paraId="${paraId(id)}"${parent === undefined ? '' : ` w15:paraIdParent="${paraId(parent)}"`} w15:done="0"/>`).join('')}</w15:commentsEx>`);
  return DocxDocument.load(await zip.toBuffer());
}

function tree(comments: Comment[]): string {
  return comments.map(({ id, replies }) => (replies.length > 0 ? `${id}(${tree(replies)})` : `${id}`)).join(' ');
}

/** The comments as a tree, then the comment marks and the text of the main document. */
async function state(document: DocxDocument): Promise<{ comments: string; body: string }> {
  const body: string[] = [];
  const visit = (node: Node) => {
    const element = node as Element;
    const id = element.getAttribute?.('w:id');
    if (element.localName === 't') body.push(element.textContent ?? '');
    else if (element.localName === 'commentRangeStart') body.push(`[${id}`);
    else if (element.localName === 'commentRangeEnd') body.push(`${id}]`);
    else if (element.localName === 'commentReference') body.push(`{${id}}`);
    else Array.from(element.childNodes).forEach(visit);
  };
  visit(document.getDocumentXmlClone().documentElement);
  return { comments: tree(await document.getComments()), body: body.join(' ') };
}

/**
 * Word 16.118 gives the same comments, marks and text for these inputs, except
 * where a test says otherwise.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
 */
describe('comments whose reference goes away with an accepted or rejected change (#2050)', () => {
  test('a comment goes with its deleted text on Accept All, and stays on Reject All', async () => {
    const body = paragraph(run('First.')) + paragraph(run('Keep ') + start(0)
      + tracked('del', 'Ann', '<w:r><w:delText>gone</w:delText></w:r>') + end(0) + tracked('del', 'Ann', reference(0)));

    const accepted = await open(body, [{ id: 0 }]);
    await accepted.acceptChanges();
    expect(await state(accepted)).toEqual({ comments: '', body: 'First. Keep ' });

    const rejected = await open(body, [{ id: 0 }]);
    await rejected.rejectChanges();
    expect(await state(rejected)).toEqual({ comments: '0', body: 'First. Keep  [0 gone 0] {0}' });
  });

  test('a comment goes with its inserted text on Reject All', async () => {
    const document = await open(paragraph(run('First.') + start(0) + tracked('ins', 'Ann', run('new')) + end(0)
      + tracked('ins', 'Ann', reference(0))), [{ id: 0 }]);
    await document.rejectChanges();
    expect(await state(document)).toEqual({ comments: '', body: 'First.' });
  });

  test('marks in paragraphs that stay go too', async () => {
    const document = await open(paragraph(run('First.') + start(0)) + paragraph(run('Stays.'))
      + paragraph(run('Last.') + end(0) + tracked('del', 'Ann', reference(0))), [{ id: 0 }]);
    await document.acceptChanges();
    expect(await state(document)).toEqual({ comments: '', body: 'First. Stays. Last.' });
  });

  test('replies go with the first comment of their thread', async () => {
    const document = await open(paragraph(run('Keep ') + start(0) + start(1) + run('this') + end(0)
      + tracked('del', 'Ann', reference(0)) + end(1) + reference(1)), [{ id: 0 }, { id: 1, parent: 0 }, { id: 2, parent: 1 }]);
    await document.acceptChanges();
    expect(await state(document)).toEqual({ comments: '', body: 'Keep  this' });
  });

  // Word removes the whole thread here. The other comments were not deleted, so they stay.
  test('a deleted reply goes alone', async () => {
    const document = await open(paragraph(run('Keep') + reference(0) + tracked('del', 'Ann', reference(1)) + reference(2)),
      [{ id: 0 }, { id: 1, parent: 0 }, { id: 2, parent: 0 }]);
    await document.acceptChanges();
    expect(await state(document)).toEqual({ comments: '0(2)', body: 'Keep {0} {2}' });
  });

  test('one of two copies of a moved comment goes', async () => {
    const mark = 'w:author="Ann" w:date="2026-01-01T00:00:00Z"';
    const move = (name: string, id: number, revision: number) =>
      `<w:${name}RangeStart w:id="${revision}" w:name="m" ${mark}/><w:${name} w:id="${revision + 1}" ${mark}>${run('Moved')}`
      + `${reference(id)}</w:${name}><w:${name}RangeEnd w:id="${revision}"/>`;
    const body = paragraph(run('First.') + move('moveFrom', 0, 10)) + paragraph(run('Mid.') + move('moveTo', 1, 20));

    const accepted = await open(body, [{ id: 0 }, { id: 1 }]);
    await accepted.acceptChanges();
    expect(await state(accepted)).toEqual({ comments: '1', body: 'First. Mid. Moved {1}' });

    const rejected = await open(body, [{ id: 0 }, { id: 1 }]);
    await rejected.rejectChanges();
    expect(await state(rejected)).toEqual({ comments: '0', body: 'First. Moved {0} Mid.' });
  });

  // Word drops these when it opens the file. SafeDocx wrote replies like that until 0.30, so they are not removed.
  test('comments that had no reference before stay', async () => {
    const document = await open(paragraph(run('Keep') + reference(0) + tracked('del', 'Ann', '<w:r><w:delText>x</w:delText></w:r>')),
      [{ id: 0 }, { id: 1, parent: 0 }, { id: 2 }]);
    await document.acceptChanges();
    expect(await state(document)).toEqual({ comments: '0(1) 2', body: 'Keep {0}' });
  });

  describe('in a footnote', () => {
    const withNote = async (content: string) => {
      const source = await open(paragraph(run('Text') + tracked('ins', 'Ann', run('new'))), [{ id: 0 }]);
      source.insertParagraphBookmarks('test');
      await source.addFootnote({ paragraphId: source.readParagraphs().paragraphs[0]!.id, text: 'NOTE' });
      const zip = await DocxZip.load((await source.toBuffer({ cleanBookmarks: true })).buffer);
      const notes = await zip.readText('word/footnotes.xml');
      const marked = notes.replace(/(NOTE<\/w:t><\/w:r>)/u, `$1${start(0)}${content}${end(0)}`);
      expect(marked).not.toBe(notes);
      zip.writeText('word/footnotes.xml', marked);
      return DocxDocument.load(await zip.toBuffer());
    };
    const resolutions = [
      ['acceptChanges', 'del', (document: DocxDocument) => document.acceptChanges()],
      ['rejectChanges', 'ins', (document: DocxDocument) => document.rejectChanges()],
      ['acceptAIEdits', 'del', (document: DocxDocument) => document.acceptAIEdits({ author: 'Ann' })],
      ['rejectAIEdits', 'ins', (document: DocxDocument) => document.rejectAIEdits({ author: 'Ann' })],
    ] as const;

    test.each(resolutions)('%s keeps a comment that only the note refers to', async (_name, _change, resolve) => {
      const document = await withNote(reference(0));
      await resolve(document);
      expect(tree(await document.getComments())).toBe('0');
    });

    test.each(resolutions)('%s removes it with its reference there', async (_name, change, resolve) => {
      const document = await withNote(tracked(change, 'Ann', reference(0)));
      await resolve(document);
      expect(tree(await document.getComments())).toBe('');
      const zip = await DocxZip.load((await document.toBuffer({ cleanBookmarks: true })).buffer);
      const notes = parseXml(await zip.readText('word/footnotes.xml'));
      expect(notes.getElementsByTagNameNS(OOXML.W_NS, 'commentRangeStart')).toHaveLength(0);
      expect(notes.documentElement!.textContent).toContain('NOTE');
    });
  });

  test('the glossary document has comment ids of its own', async () => {
    const source = await open(paragraph(run('Keep') + tracked('del', 'Ann', reference(0)) + reference(1)),
      [{ id: 0 }, { id: 1, parent: 0 }, { id: 7 }]);
    const zip = await DocxZip.load((await source.toBuffer({ cleanBookmarks: true })).buffer);
    const glossary = `<w:glossaryDocument xmlns:w="${OOXML.W_NS}"><w:docParts><w:docPart><w:docPartBody>`
      + paragraph(start(1) + run('Entry') + end(1) + reference(1) + tracked('del', 'Ann', reference(7)))
      + '</w:docPartBody></w:docPart></w:docParts></w:glossaryDocument>';
    zip.writeText('word/glossary/document.xml', glossary);
    const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.glossary+xml';
    zip.writeText('[Content_Types].xml', (await zip.readText('[Content_Types].xml'))
      .replace('</Types>', `<Override PartName="/word/glossary/document.xml" ContentType="${type}"/></Types>`));
    zip.writeText('word/_rels/document.xml.rels', (await zip.readText('word/_rels/document.xml.rels'))
      .replace('</Relationships>', `<Relationship Id="rIdG" Type="${OOXML.R_NS}/glossaryDocument" Target="glossary/document.xml"/></Relationships>`));
    const document = await DocxDocument.load(await zip.toBuffer());

    await document.acceptChanges();

    expect(tree(await document.getComments())).toBe('7');
    const saved = await DocxZip.load((await document.toBuffer({ cleanBookmarks: true })).buffer);
    const entry = await saved.readText('word/glossary/document.xml');
    expect(entry).toContain('commentRangeStart w:id="1"');
    expect(entry).toContain('commentReference w:id="1"');
    expect(entry).not.toContain('w:id="7"');
  });

  test('deleteComment removes a comment with a negative id', async () => {
    const document = await open(paragraph(run('Keep') + start(-1) + end(-1) + reference(-1)), [{ id: -1 }]);
    await document.deleteComment({ commentId: -1 });
    const zip = await DocxZip.load((await document.toBuffer({ cleanBookmarks: true })).buffer);
    expect(parseXml(await zip.readText('word/comments.xml')).getElementsByTagNameNS(OOXML.W_NS, 'comment')).toHaveLength(0);
    expect(await zip.readText('word/document.xml')).not.toMatch(/comment(Range|Reference)/u);
  });

  test('accepting one author removes the comment that this author deleted, and keeps the reply of another', async () => {
    const document = await open(paragraph(run('Keep') + start(0) + end(0) + tracked('del', 'AI', reference(0)) + reference(1)),
      [{ id: 0 }, { id: 1, parent: 0 }, { id: 2, parent: 0 }]);
    await document.acceptAIEdits({ author: 'AI' });
    expect(await state(document)).toEqual({ comments: '1', body: 'Keep {1}' });
  });

  test('rejecting one author keeps an untracked reply that another person added to the comment', async () => {
    const document = await open(paragraph(run('Keep')), []);
    document.insertParagraphBookmarks('test');
    const ctx = createRevisionContext({ author: 'AI', date: '2026-12-24T00:00:00Z', idState: createRevisionIdState() });
    const root = await document.addComment({ paragraphId: document.readParagraphs().paragraphs[0]!.id, author: 'AI', text: 'Root' }, ctx);
    await document.addCommentReply({ parentCommentId: root.commentId, author: 'Human', text: 'Reply' });
    await document.rejectAIEdits({ author: 'AI' });
    expect((await document.getComments()).map(({ author, text }) => [author, text])).toEqual([['Human', 'Reply']]);
  });

  test('rejecting one author keeps the reply of another as a comment of its own', async () => {
    const document = await open(paragraph(run('Keep') + tracked('ins', 'AI', reference(0)) + tracked('ins', 'Human', reference(1))),
      [{ id: 0 }, { id: 1, parent: 0 }, { id: 2, parent: 0 }]);
    await document.rejectAIEdits({ author: 'AI' });
    expect(await state(document)).toEqual({ comments: '1', body: 'Keep {1}' });
    expect((await document.getComments())[0]!.unresolvedThreadParent).toBeUndefined();
  });

  test('rejecting a comment and a reply that SafeDocx added restores the document', async () => {
    const document = await open(paragraph(run('Keep')), []);
    document.insertParagraphBookmarks('test');
    const ctx = createRevisionContext({ author: 'AI', date: '2026-12-24T00:00:00Z', idState: createRevisionIdState() });
    const root = await document.addComment({ paragraphId: document.readParagraphs().paragraphs[0]!.id, author: 'AI', text: 'Root' }, ctx);
    await document.addCommentReply({ parentCommentId: root.commentId, author: 'AI', text: 'Reply' }, ctx);
    await document.rejectChanges();
    expect(await state(document)).toEqual({ comments: '', body: 'Keep' });
  });
});

import { describe, expect, test } from 'vitest';
import { buildDocxWithAncillaryParts } from '../testing/ooxml-fixtures.js';
import { createRevisionContext, createRevisionIdState } from '../revisions/emit.js';
import { DocxDocument } from './document.js';
import { OOXML } from './namespaces.js';
import { parseXml } from './xml.js';
import { DocxZip } from './zip.js';

const CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const reference = (id: number) => `<w:r><w:commentReference w:id="${id}"/></w:r>`;
const commented = (id: number) => `<w:commentRangeStart w:id="${id}"/>${run('Text')}<w:commentRangeEnd w:id="${id}"/>${reference(id)}`;
let nextRevision = 900;
const deletion = (author: string, content: string) =>
  `<w:del w:id="${nextRevision++}" w:author="${author}" w:date="2026-01-01T00:00:00Z">${content}</w:del>`;

type Stories = { body?: string; footnote?: string; endnote?: string; header?: string };

/** A document with a footnote, a header, a glossary document and, if `endnote` is given, an endnote; comment 1 is a reply to comment 0. */
async function open({ body = '', footnote = '', endnote, header = '' }: Stories, comments: number[]): Promise<DocxDocument> {
  const part = (name: string, element: string, content: string, type = name) => ({
    path: `word/${name}.xml`,
    contentType: `${CONTENT_TYPE}.${type}+xml`,
    xml: `<w:${element} xmlns:w="${OOXML.W_NS}" xmlns:w14="${OOXML.W14_NS}">${content}</w:${element}>`,
  });
  const paraId = (id: number) => `1000000${id}`;
  return DocxDocument.load(await buildDocxWithAncillaryParts({
    bodyXml: `<w:p>${run('Body')}<w:r><w:footnoteReference w:id="2"/></w:r>${endnote === undefined ? '' : '<w:r><w:endnoteReference w:id="2"/></w:r>'}</w:p><w:p>${run('Last')}${body}</w:p>`,
    sectPrXml: '<w:sectPr><w:headerReference w:type="default" r:id="rIdheader1"/></w:sectPr>',
    relationships: [
      ...[['footnotes', 'footnotes'], ['header1', 'header'], ['comments', 'comments'], ['glossary', 'glossaryDocument'],
        ...(endnote === undefined ? [] : [['endnotes', 'endnotes']])]
        .map(([target, type]) => ({ id: `rId${target}`, type: `${OOXML.R_NS}/${type}`, target: `${target}.xml` })),
      { id: 'rIdE', type: 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended', target: 'commentsExtended.xml' },
    ],
    parts: [
      part('footnotes', 'footnotes', `<w:footnote w:id="2"><w:p><w:r><w:footnoteRef/></w:r>${run('Note')}${footnote}</w:p></w:footnote>`),
      ...(endnote === undefined ? [] : [part('endnotes', 'endnotes', `<w:endnote w:id="2"><w:p><w:r><w:endnoteRef/></w:r>${run('Note')}${endnote}</w:p></w:endnote>`)]),
      part('header1', 'hdr', `<w:p>${run('Header')}${header}</w:p>`, 'header'),
      part('glossary', 'glossaryDocument', `<w:docParts><w:docPart><w:docPartBody><w:p>${commented(0)}</w:p></w:docPartBody></w:docPart></w:docParts>`, 'document.glossary'),
      part('comments', 'comments', comments.map((id) =>
        `<w:comment w:id="${id}" w:author="Ann"><w:p w14:paraId="${paraId(id)}">${run(`Note ${id}`)}</w:p></w:comment>`).join('')),
      {
        path: 'word/commentsExtended.xml',
        contentType: `${CONTENT_TYPE}.commentsExtended+xml`,
        xml: `<w15:commentsEx xmlns:w15="${OOXML.W15_NS}">${comments.map((id) =>
          `<w15:commentEx w15:paraId="${paraId(id)}"${id === 1 ? ` w15:paraIdParent="${paraId(0)}"` : ''} w15:done="0"/>`).join('')}</w15:commentsEx>`,
      },
    ],
  }));
}

/** The comment marks of each part in the saved file, as `R0` for a reference and `[0`, `0]` for a range. */
async function marks(document: DocxDocument): Promise<Record<string, string>> {
  const zip = await DocxZip.load((await document.toBuffer({ cleanBookmarks: true })).buffer);
  const found: Record<string, string> = {};
  for (const name of ['document', 'footnotes', 'endnotes', 'header1', 'glossary']) {
    if (!zip.hasFile(`word/${name}.xml`)) continue;
    const elements = Array.from(parseXml(await zip.readText(`word/${name}.xml`)).getElementsByTagNameNS(OOXML.W_NS, '*'));
    found[name] = elements.flatMap((element) => {
      const id = element.getAttribute('w:id');
      const shapes: Record<string, string> = { commentRangeStart: `[${id}`, commentRangeEnd: `${id}]`, commentReference: `R${id}` };
      return shapes[element.localName!] ?? [];
    }).join(' ');
  }
  return found;
}
const GLOSSARY = '[0 0] R0';

/** @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5 */
describe('deleting a comment removes its marks from every part (#2087)', () => {
  test('from a footnote and a header, with the reply', async () => {
    for (const [story, part] of [['footnote', 'footnotes'], ['header', 'header1']] as const) {
      const document = await open({ [story]: commented(0) + reference(1) }, [0, 1]);
      expect(await document.deleteComment({ commentId: 0 })).toEqual({ partsWithMarks: [`word/${part}.xml`] });
      expect(await marks(document)).toEqual({ document: '', footnotes: '', header1: '', glossary: GLOSSARY });
      expect(await document.getComments()).toEqual([]);
    }
  });

  test('only the reply: the marks of its comment stay', async () => {
    const document = await open({ footnote: commented(0) + reference(1) }, [0, 1]);
    await document.deleteComment({ commentId: 1 });
    expect((await marks(document)).footnotes).toBe('[0 0] R0');
  });

  test('a later edit of the footnote does not bring the marks back', async () => {
    const document = await open({ footnote: commented(0) }, [0]);
    await document.deleteComment({ commentId: 0 });
    await document.updateFootnoteText({ noteId: 2, newText: 'New' });
    expect((await marks(document)).footnotes).toBe('');
    expect((await document.getFootnotes()).map((note) => note.text.trim())).toEqual(['New']);
  });

  test('the footnotes held in memory lose the marks too', async () => {
    const document = await open({ footnote: commented(0) }, [0]);
    await document.deleteComment({ commentId: 0 });
    expect((await document.getRevisionFidelityParts())['word/footnotes.xml']).not.toContain('comment');
  });

  test('a comment in the body: only the main document is named', async () => {
    const document = await open({ body: commented(0), header: commented(2) }, [0, 2]);
    expect(await document.deleteComment({ commentId: 0 })).toEqual({ partsWithMarks: ['word/document.xml'] });
    expect(await marks(document)).toEqual({ document: '', footnotes: '', header1: '[2 2] R2', glossary: GLOSSARY });
  });
});

describe('a tracked deletion of a reference whose comment is gone, as SafeDocx 0.30 wrote it (#2087)', () => {
  for (const [story, part] of [['body', 'document'], ['footnote', 'footnotes'], ['header', 'header1']] as const) {
    test(`rejecting it leaves no reference: ${story}`, async () => {
      const all = await open({ [story]: deletion('AI', reference(5)) }, [0]);
      await all.rejectChanges();
      expect((await marks(all))[part]).toBe('');

      const one = await open({ [story]: deletion('AI', reference(5)) }, [0]);
      await one.rejectAIEdits({ author: 'AI' });
      expect((await marks(one))[part]).toBe('');
    });
  }

  test('other marks with its id go too, on accept as on reject', async () => {
    for (const resolve of ['acceptChanges', 'rejectChanges'] as const) {
      const document = await open({ body: commented(5) + deletion('AI', reference(5)) }, [0]);
      await document[resolve]();
      expect((await marks(document)).document).toBe('');
    }
  });

  test("another author's pending deletion is left alone", async () => {
    const document = await open({ body: deletion('AI', `<w:r><w:delText>x</w:delText></w:r>`) + deletion('Ann', reference(5)) }, [0]);
    await document.rejectAIEdits({ author: 'AI' });
    expect((await marks(document)).document).toBe('R5');
  });

  test('rejecting the deletion of a reference whose comment exists restores it', async () => {
    const document = await open({ body: deletion('AI', reference(0)) }, [0]);
    await document.rejectChanges();
    expect((await marks(document)).document).toBe('R0');
  });

  test('a reference without a comment is not touched when no deletion holds its id', async () => {
    const document = await open({ body: reference(5) + deletion('AI', `<w:r><w:delText>x</w:delText></w:r>`) }, [0]);
    await document.rejectChanges();
    expect((await marks(document)).document).toBe('R5');
  });
});

describe('a new comment never gets the id of a mark that is still in the file (#2087)', () => {
  for (const story of ['body', 'footnote', 'header'] as const) {
    test(`a leftover mark in the ${story}`, async () => {
      const document = await open({ [story]: reference(1) + reference(2) }, [0]);
      document.insertParagraphBookmarks('test');
      const paragraphId = document.readParagraphs().paragraphs[0]!.id;
      const added = await document.addComment({ paragraphId, author: 'Ann', text: 'New' });
      const reply = await document.addCommentReply({ parentCommentId: added.commentId, author: 'Ann', text: 'Reply' });
      expect([added.commentId, reply.commentId]).toEqual([3, 4]);
    });
  }

  test('a mark with a high id does not push the next id up', async () => {
    const document = await open({ body: reference(2147483647) }, [0]);
    document.insertParagraphBookmarks('test');
    const paragraphId = document.readParagraphs().paragraphs[0]!.id;
    expect((await document.addComment({ paragraphId, author: 'Ann', text: 'New' })).commentId).toBe(1);
  });
});

/**
 * Word drops a comment that no part refers to, so a reply needs a reference
 * where its thread has one.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
 * @see https://github.com/UseJunior/safe-docx/issues/2070
 */
describe('the reference of a reply to a comment in a note', () => {
  const tracked = () => createRevisionContext({ author: 'AI', date: '2026-01-01T00:00:00Z', idState: createRevisionIdState() });
  const reply = (document: DocxDocument, ctx?: ReturnType<typeof tracked>) =>
    document.addCommentReply({ parentCommentId: 0, author: 'Bob', text: 'Reply' }, ctx);

  for (const [story, part] of [['footnote', 'footnotes'], ['endnote', 'endnotes']] as const) {
    test(`stands after the last one of its thread: ${story}`, async () => {
      const document = await open({ [story]: commented(0) }, [0]);
      expect((await reply(document)).referencePart).toBe(`word/${part}.xml`);
      await reply(document);
      expect(await marks(document)).toMatchObject({ document: '', [part]: '[0 0] R0 R1 R2', header1: '', glossary: GLOSSARY });
    });

    test(`goes with the reply when it was tracked and is rejected, and stays when it is accepted: ${story}`, async () => {
      for (const [resolve, expected] of [['rejectChanges', '[0 0] R0'], ['acceptChanges', '[0 0] R0 R1']] as const) {
        const document = await open({ [story]: commented(0) }, [0]);
        await reply(document, tracked());
        await document[resolve]();
        expect((await marks(document))[part]).toBe(expected);
        expect((await document.getComments())[0]!.replies).toHaveLength(resolve === 'acceptChanges' ? 1 : 0);
      }
    });
  }

  test('comes with one for the older reply it answers', async () => {
    const document = await open({ footnote: commented(0) }, [0, 1]);
    await document.addCommentReply({ parentCommentId: 1, author: 'Bob', text: 'Reply' });
    expect((await marks(document)).footnotes).toBe('[0 0] R0 R1 R2');
  });

  test('is also in the footnotes that the document holds in memory', async () => {
    const document = await open({ footnote: commented(0) }, [0]);
    await reply(document);
    expect((await document.getRevisionFidelityParts())['word/footnotes.xml']).toContain('<w:commentReference w:id="1"/>');
  });

  test('stays out of the notes when the main text refers to the thread', async () => {
    const document = await open({ body: commented(0), footnote: commented(2) + reference(1) }, [0, 1, 2]);
    expect((await reply(document)).referencePart).toBe('word/document.xml');
    expect(await marks(document)).toMatchObject({ document: '[0 0] R0 R3', footnotes: '[2 2] R2 R1' });
  });

  test('comes without a second one for a comment that another part refers to', async () => {
    const inBody = await open({ body: commented(0), footnote: reference(1) }, [0, 1]);
    await inBody.addCommentReply({ parentCommentId: 1, author: 'Bob', text: 'Reply' });
    expect(await marks(inBody)).toMatchObject({ document: '[0 0] R0 R2', footnotes: 'R1' });

    const inNotes = await open({ footnote: commented(0), endnote: reference(1) }, [0, 1]);
    await inNotes.addCommentReply({ parentCommentId: 1, author: 'Bob', text: 'Reply' });
    expect(await marks(inNotes)).toMatchObject({ endnotes: 'R1 R2', footnotes: '[0 0] R0' });
  });

  test('goes into a header that has its thread', async () => {
    const document = await open({ header: commented(0) }, [0]);
    expect((await reply(document)).referencePart).toBe('word/header1.xml');
    expect((await marks(document)).header1).toBe('[0 0] R0 R1');
  });

  test('is left out when only the glossary document has a mark with that id', async () => {
    const document = await open({}, [0]);
    expect((await reply(document)).referencePart).toBeNull();
    expect(await marks(document)).toEqual({ document: '', footnotes: '', header1: '', glossary: GLOSSARY });
  });
});

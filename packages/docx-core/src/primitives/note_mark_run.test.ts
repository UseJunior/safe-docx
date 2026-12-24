import JSZip from 'jszip';
import { describe, expect, test } from 'vitest';
import { createRevisionContext } from '../revisions/emit.js';
import { buildDocxWithAncillaryParts } from '../testing/ooxml-fixtures.js';
import { DocxDocument } from './document.js';
import { OOXML } from './namespaces.js';
import { parseXml } from './xml.js';

const tracked = () => createRevisionContext({ author: 'Reviewer', date: '2026-01-01T00:00:00Z' });
const PARTS = {
  footnotes: { mark: '<w:footnoteRef/>', reference: '<w:footnoteReference w:id="2"/>' },
  comments: { mark: '<w:annotationRef/>', reference: '<w:commentReference w:id="2"/>' },
} as const;
type Part = keyof typeof PARTS;

/** The shapes a program can give a note's first paragraph, all with the text " Old text.". */
const shapes: Record<string, (mark: string) => string> = {
  'mark in a run of its own': (mark) => `<w:r>${mark}</w:r><w:r><w:t xml:space="preserve"> Old text.</w:t></w:r>`,
  'mark and text in one run': (mark) => `<w:r>${mark}<w:t xml:space="preserve"> Old text.</w:t></w:r>`,
  'text continues in another run': (mark) => `<w:r>${mark}<w:t xml:space="preserve"> Old</w:t></w:r><w:r><w:t xml:space="preserve"> text.</w:t></w:r>`,
  'text on both sides of the mark': (mark) => `<w:r><w:t xml:space="preserve"> Old</w:t>${mark}<w:t xml:space="preserve"> text.</w:t></w:r>`,
};

async function noted(part: Part, content: string): Promise<DocxDocument> {
  const item = part.slice(0, -1);
  return DocxDocument.load(await buildDocxWithAncillaryParts({
    bodyXml: `<w:p><w:r><w:t>Body</w:t></w:r><w:r>${PARTS[part].reference}</w:r></w:p>`,
    sectPrXml: '<w:sectPr/>',
    relationships: [{ id: 'rIdN', type: `${OOXML.R_NS}/${part}`, target: `${part}.xml` }],
    parts: [{
      path: `word/${part}.xml`,
      contentType: `application/vnd.openxmlformats-officedocument.wordprocessingml.${part}+xml`,
      xml: `<w:${part} xmlns:w="${OOXML.W_NS}"><w:${item} w:id="2" w:author="Other"><w:p>${content}</w:p></w:${item}></w:${part}>`,
    }],
  }));
}

/** The note's visible text, its text marked as deleted, and how many marks are outside a deletion. */
async function read(document: DocxDocument, part: Part): Promise<{ text: string; deleted: string; marks: number }> {
  const zip = await JSZip.loadAsync((await document.toBuffer({ cleanBookmarks: true })).buffer);
  const xml = parseXml(await zip.file(`word/${part}.xml`)!.async('string'));
  const all = (name: string) => Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, name));
  const text = (name: string) => all(name).map((element) => element.textContent).join('');
  const marks = all(part === 'footnotes' ? 'footnoteRef' : 'annotationRef')
    .filter((mark) => (mark.parentNode!.parentNode as Element).localName !== 'del');
  return { text: text('t'), deleted: text('delText'), marks: marks.length };
}

/**
 * The code took the whole run with the number mark for the mark, so text in
 * that run was neither read, replaced nor marked as deleted (#2080).
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.13
 */
describe('a footnote whose number mark shares a run with its text', () => {
  for (const [shape, content] of Object.entries(shapes)) {
    const open = () => noted('footnotes', content(PARTS.footnotes.mark));

    test(`is read in full: ${shape}`, async () => {
      expect((await (await open()).getFootnotes()).map((note) => note.text)).toEqual([' Old text.']);
    });

    test(`gets new text in place of the old: ${shape}`, async () => {
      const untracked = await open();
      await untracked.updateFootnoteText({ noteId: 2, newText: 'New text.' });
      expect(await read(untracked, 'footnotes')).toEqual({ text: ' New text.', deleted: '', marks: 1 });

      const pending = await open();
      await pending.updateFootnoteText({ noteId: 2, newText: 'New text.' }, tracked());
      expect(await read(pending, 'footnotes')).toEqual({ text: ' New text.', deleted: ' Old text.', marks: 1 });
    });

    test(`has all its text marked when the note is deleted: ${shape}`, async () => {
      const pending = await open();
      await pending.deleteFootnote({ noteId: 2 }, tracked());
      expect(await read(pending, 'footnotes')).toEqual({ text: '', deleted: ' Old text.', marks: 1 });
    });
  }

  test('Reject All leaves the mark where it was, with text before it', async () => {
    const content = (await noted('footnotes', shapes['text on both sides of the mark']!(PARTS.footnotes.mark)));
    await content.updateFootnoteText({ noteId: 2, newText: 'New text.' }, tracked());
    await content.rejectChanges();
    const zip = await JSZip.loadAsync((await content.toBuffer({ cleanBookmarks: true })).buffer);
    const xml = parseXml(await zip.file('word/footnotes.xml')!.async('string'));
    const inOrder = Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, '*'))
      .flatMap((element) => (element.localName === 'footnoteRef' ? ['#'] : element.localName === 't' ? [element.textContent] : []));
    expect(inOrder).toEqual([' Old', '#', ' text.']);
  });

  test('a symbol or the start of a field beside the mark is replaced too', async () => {
    const field = '<w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/>';
    for (const beside of ['<w:sym w:font="Symbol" w:char="F0A7"/>', '<w:noBreakHyphen/>', field]) {
      const document = await noted('footnotes', `<w:r>${PARTS.footnotes.mark}${beside}</w:r><w:r><w:t xml:space="preserve"> Old text.</w:t></w:r>`);
      await document.updateFootnoteText({ noteId: 2, newText: 'New text.' }, tracked());
      await document.acceptChanges();
      const zip = await JSZip.loadAsync((await document.toBuffer({ cleanBookmarks: true })).buffer);
      expect(await zip.file('word/footnotes.xml')!.async('string')).not.toMatch(/w:(sym|noBreakHyphen|fldChar|instrText)/);
      expect(await read(document, 'footnotes')).toEqual({ text: ' New text.', deleted: '', marks: 1 });
    }
  });

  test('a blank beside the mark still belongs to the mark', async () => {
    const document = await noted('footnotes', `<w:r>${PARTS.footnotes.mark}<w:t xml:space="preserve"> </w:t></w:r><w:r><w:t>Old text.</w:t></w:r>`);
    expect((await document.getFootnotes()).map((note) => note.text)).toEqual(['Old text.']);
    await document.updateFootnoteText({ noteId: 2, newText: 'New text.' }, tracked());
    expect((await read(document, 'footnotes')).deleted).toBe('Old text.');
  });
});

/** @conformance ECMA-376 edition 5, Part 1 § 17.13.4.2 */
describe('a comment whose mark shares a run with its text', () => {
  for (const [shape, content] of Object.entries(shapes)) {
    test(`is read in full and replaced: ${shape}`, async () => {
      const document = await noted('comments', content(PARTS.comments.mark));
      expect((await document.getComments()).map((comment) => comment.text)).toEqual([' Old text.']);
      await document.updateCommentBody({ commentId: 2, text: 'New text.' });
      expect(await read(document, 'comments')).toEqual({ text: 'New text.', deleted: '', marks: 1 });
    });
  }
});

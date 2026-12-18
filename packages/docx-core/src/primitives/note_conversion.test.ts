import JSZip from 'jszip';
import { describe, expect, test } from 'vitest';
import { buildSyntheticDocx } from '../integration/synthetic-docx-fixture.js';
import { DocxDocument } from './document.js';
import { convertCommentsToFootnotes } from './note_conversion.js';

const TEST_FEATURE = 'add-configurable-note-presentation';

describe(`OpenSpec traceability: ${TEST_FEATURE}`, () => {
  test('Selected comments become footnotes', async () => {
    const source = await buildSyntheticDocx({
      paragraphs: ['The Guard shall remain properly licensed throughout the Term.'],
      commentOnParagraph: 0,
      commentText: 'Confirm the licensing standard with the counterparty.',
      commentAuthor: 'Drafting Counsel',
      commentAncillaryParts: true,
    });
    const before = await DocxDocument.load(source);
    const beforeText = before.buildDocumentView().nodes.map((node) => node.text).join('\n');

    const result = await convertCommentsToFootnotes(source, {
      presentation: {
        prefix: 'Note to Draft',
        prefixSeparator: ': ',
        prefixStyle: { bold: true, underline: true, highlight: 'yellow' },
      },
    });

    expect(result.report).toMatchObject({
      selected: 1,
      before: { comments: 1, footnotes: 0 },
      after: { comments: 0, footnotes: 1 },
      lossy: false,
    });
    const converted = await DocxDocument.load(result.buffer);
    expect(await converted.getComments()).toEqual([]);
    expect((await converted.getFootnotes())[0]?.text).toBe(
      ' Note to Draft: Confirm the licensing standard with the counterparty.',
    );
    expect(converted.buildDocumentView().nodes.map((node) => node.text).join('\n')).toBe(beforeText);

    const zip = await JSZip.loadAsync(result.buffer);
    const footnotesXml = await zip.file('word/footnotes.xml')!.async('string');
    expect(footnotesXml).toContain('<w:b/>');
    expect(footnotesXml).toContain('<w:u w:val="single"/>');
    expect(footnotesXml).toContain('<w:highlight w:val="yellow"/>');
    expect(footnotesXml).toContain('<w:t>Note to Draft</w:t>');
    expect(footnotesXml).toContain('<w:t xml:space="preserve">: </w:t>');

    const documentXml = await zip.file('word/document.xml')!.async('string');
    expect(documentXml).toContain('<w:vertAlign w:val="superscript"/>');
  });

  test('Footnote markers render as superscript', async () => {
    const source = await buildSyntheticDocx({
      paragraphs: ['Guard staffing requirement.'],
      commentOnParagraph: 0,
      commentText: 'Drafting note.',
    });
    const { buffer } = await convertCommentsToFootnotes(source);
    const zip = await JSZip.loadAsync(buffer);
    expect(await zip.file('word/footnotes.xml')!.async('string')).toContain('<w:vertAlign w:val="superscript"/>');
    expect(await zip.file('word/document.xml')!.async('string')).toContain('<w:vertAlign w:val="superscript"/>');
  });

  test('preserves a pre-existing substantive footnote', async () => {
    const source = await buildSyntheticDocx({
      paragraphs: ['Existing disclosure.', 'Guard staffing requirement.'],
      footnoteOnParagraph: 0,
      footnoteText: 'This substantive footnote must survive.',
      commentOnParagraph: 1,
      commentText: 'Drafting note.',
    });
    const { buffer, report } = await convertCommentsToFootnotes(source);
    const converted = await DocxDocument.load(buffer);

    expect(report.before.footnotes).toBe(1);
    expect(report.after.footnotes).toBe(2);
    expect((await converted.getFootnotes()).map((note) => note.text)).toEqual([
      'This substantive footnote must survive.',
      ' Drafting note.',
    ]);
  });

  test('Thread is rejected by default', async () => {
    const source = await buildSyntheticDocx({
      paragraphs: ['Guard staffing requirement.'],
      commentOnParagraph: 0,
      commentText: 'Root note.',
      commentAncillaryParts: true,
      replyText: 'Reply note.',
      replyAuthor: 'Reviewer',
    });

    await expect(convertCommentsToFootnotes(source)).rejects.toThrow(/has replies/);
  });

  test('Explicit flattening is auditable', async () => {
    const source = await buildSyntheticDocx({
      paragraphs: ['Guard staffing requirement.'],
      commentOnParagraph: 0,
      commentText: 'Root note.',
      commentAncillaryParts: true,
      replyText: 'Reply note.',
      replyAuthor: 'Reviewer',
    });
    const flattened = await convertCommentsToFootnotes(source, { flattenThreads: true });
    expect(flattened.report.lossy).toBe(true);
    expect((await (await DocxDocument.load(flattened.buffer)).getFootnotes())[0]?.text)
      .toContain('Reviewer: Reply note.');
  });

  test('Unsupported selection is atomic', async () => {
    const source = await buildSyntheticDocx({
      paragraphs: ['Guard staffing requirement.'],
      commentOnParagraph: 0,
      commentText: 'Drafting note.',
    });
    await expect(convertCommentsToFootnotes(source, {
      presentation: { bodyStyle: { color: 'red' } },
    })).rejects.toThrow(/six hexadecimal digits/);
    await expect(convertCommentsToFootnotes(source, {
      presentation: { prefixStyle: { highlight: 'fuchsia' as 'yellow' } },
    })).rejects.toThrow(/Invalid Word highlight/);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.14
  test(
      'round-trips structured comment and footnote bodies at exact visible points',
      async () => {
        const source = await buildSyntheticDocx({ paragraphs: ['Alpha beta gamma.'] });
        const document = await DocxDocument.load(source);
        document.insertParagraphBookmarks('structured-notes');
        const paragraphId = document.buildDocumentView().nodes[0]!.id;
        const root = await document.addComment({
          paragraphId, start: 6, end: 10, author: 'Author', initials: 'AU', text: 'Styled note',
          body: [
            { runs: [{ text: 'Styled ', style: { bold: true, color: '884400' } }, { text: 'note', style: { italic: true, highlight: 'yellow' } }] },
            { runs: [{ text: 'Second paragraph', style: { underline: true } }] },
          ],
        });
        await document.addCommentReply({
          parentCommentId: root.commentId, author: 'Reviewer', text: 'Reply',
          body: [{ runs: [{ text: 'Reply', style: { bold: true } }] }],
        });
        await document.addFootnote({
          paragraphId, visibleOffset: 5, text: 'Body',
          presentation: {
            prefixRuns: [{ text: 'NOTE', style: { bold: true } }],
            separatorRuns: [{ text: ': ', style: { underline: true } }],
            body: [
              { runs: [{ text: 'Body', style: { color: '654321', highlight: 'cyan' } }] },
              { runs: [{ text: 'More', style: { italic: true } }] },
            ],
          },
        });

        const saved = (await document.toBuffer({ cleanBookmarks: false })).buffer;
        const reopened = await DocxDocument.load(saved);
        const comments = await reopened.getComments();
        expect(comments[0]).toMatchObject({ startTextOffset: 6, endTextOffset: 10 });
        expect(comments[0]?.paragraphs.map((paragraph) => paragraph.tagged_text)).toEqual([
          '<font color="884400"><b>Styled </b></font><i><highlight color="yellow">note</highlight></i>',
          '<u>Second paragraph</u>',
        ]);
        expect(comments[0]?.replies[0]?.paragraphs[0]?.tagged_text).toBe('<b>Reply</b>');
        const footnote = (await reopened.getFootnotes())[0]!;
        expect(footnote.referencePoints).toEqual([{ paragraphId, textOffset: 5 }]);
        expect(footnote.paragraphs.map((paragraph) => paragraph.text)).toEqual([' NOTE: Body', 'More']);
        const zip = await JSZip.loadAsync(saved);
        const footnotesXml = await zip.file('word/footnotes.xml')!.async('string');
        expect(footnotesXml).toContain('<w:color w:val="654321"/>');
        expect(footnotesXml).toContain('<w:highlight w:val="cyan"/>');
      },
    );
});

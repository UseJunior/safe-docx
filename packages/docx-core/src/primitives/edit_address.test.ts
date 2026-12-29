import { beforeEach, describe, expect, test } from 'vitest';
import { buildDocxWithAncillaryParts, paragraphWithText } from '../testing/ooxml-fixtures.js';
import { createRevisionContext, inferStartingRevisionIdState, type RevisionContext } from '../revisions/emit.js';
import { getParagraphBookmarkId } from './bookmarks.js';
import { applyCheckedEdit } from './checked_edit.js';
import { DocxDocument, type DocumentPart, type StoredPart } from './document.js';
import { OOXML, W } from './namespaces.js';
import { getParagraphText } from './text.js';
import { parseXml } from './xml.js';
import { readZipText } from './zip.js';

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const mark = '<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteRef/></w:r>';
const nested = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc><w:tcPr/><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1200"/></w:tblGrid><w:tr><w:tc><w:tcPr/>${paragraphWithText('Inner cell')}</w:tc></w:tr></w:tbl><w:p/></w:tc></w:tr></w:tbl>`;
const content = `${paragraphWithText('First clause.')}${paragraphWithText('Pay in 30 days.')}${paragraphWithText('Last clause.')}${nested}${paragraphWithText('End.')}`;

const note: StoredPart = { kind: 'footnote', noteId: 1 };
const notesOnly = (noteXml: string): Promise<Buffer> => buildDocxWithAncillaryParts({
  bodyXml: '<w:p><w:r><w:t>Body</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>',
  sectPrXml: '<w:sectPr/>',
  relationships: [{ id: 'rIdNotes', type: `${REL}/footnotes`, target: 'footnotes.xml' }],
  parts: [{ path: 'word/footnotes.xml', contentType: `${TYPE}.footnotes+xml`, xml: `<w:footnotes xmlns:w="${OOXML.W_NS}"><w:footnote w:id="1">${noteXml}</w:footnote></w:footnotes>` }],
});

async function load(): Promise<DocxDocument> {
  return DocxDocument.load(await buildDocxWithAncillaryParts({
    bodyXml: `${content}<w:p><w:r><w:t>Notes</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:footnoteReference w:id="2"/></w:r></w:p>`,
    sectPrXml: '<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/></w:sectPr>',
    relationships: [
      { id: 'rIdHeader', type: `${REL}/header`, target: 'header1.xml' },
      { id: 'rIdNotes', type: `${REL}/footnotes`, target: 'footnotes.xml' },
    ],
    parts: [
      { path: 'word/header1.xml', contentType: `${TYPE}.header+xml`, xml: `<w:hdr xmlns:w="${OOXML.W_NS}">${content}</w:hdr>` },
      { path: 'word/footnotes.xml', contentType: `${TYPE}.footnotes+xml`, xml: `<w:footnotes xmlns:w="${OOXML.W_NS}">`
        + '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>'
        + `<w:footnote w:id="1"><w:p>${mark}<w:r><w:t xml:space="preserve"> The note.</w:t></w:r></w:p>${content}</w:footnote>`
        + `<w:footnote w:id="2"><w:p>${mark}</w:p></w:footnote></w:footnotes>` },
    ],
  }));
}

const PARTS: Array<{ name: string; part: DocumentPart; path: string }> = [
  { name: 'the body', part: { kind: 'body' }, path: 'word/document.xml' },
  { name: 'a header', part: { kind: 'headerFooter', partPath: 'word/header1.xml' }, path: 'word/header1.xml' },
  { name: 'a footnote', part: { kind: 'footnote', noteId: 1 }, path: 'word/footnotes.xml' },
];

const paragraphsOf = async (doc: DocxDocument, part: DocumentPart) => part.kind === 'body'
  ? doc.getParagraphs().map((p) => ({ id: getParagraphBookmarkId(p), text: getParagraphText(p) }))
  : doc.getPartParagraphs(part);
/** The texts that the shared content holds, without the note's own first line or the body's last one. */
const texts = async (doc: DocxDocument, part: DocumentPart) =>
  (await paragraphsOf(doc, part)).map(({ text }) => text).filter((text) => text !== ' The note.' && text !== 'Notes');
const idOf = async (doc: DocxDocument, part: DocumentPart, text: string): Promise<string> => {
  const id = (await paragraphsOf(doc, part)).find((item) => item.text === text)?.id;
  if (!id) throw new Error(`no paragraph reads ${text}`);
  return id;
};

type Edit = (doc: DocxDocument, part: DocumentPart, ctx?: RevisionContext) => Promise<unknown>;
const SOURCE = ['First clause.', 'Pay in 30 days.', 'Last clause.', 'Inner cell', '', 'End.'];
const sourceWith = (index: number, remove: number, ...added: string[]): string[] => [...SOURCE.slice(0, index), ...added, ...SOURCE.slice(index + remove)];
const EDITS: Array<{ name: string; edit: Edit; accepted: string[] }> = [
  { name: 'replaces found text', accepted: sourceWith(1, 1, 'Pay in 45 days.'),
    edit: async (doc, part, ctx) => doc.replaceText({ part, targetParagraphId: await idOf(doc, part, SOURCE[1]!), findText: '30', replaceText: '45' }, ctx) },
  { name: 'replaces a range', accepted: sourceWith(1, 1, 'Paid in 30 days.'),
    edit: async (doc, part, ctx) => doc.replaceTextAtRange({ part, targetParagraphId: await idOf(doc, part, SOURCE[1]!), start: 0, end: 3, replaceText: 'Paid' }, ctx) },
  { name: 'formats a range', accepted: SOURCE,
    edit: async (doc, part, ctx) => doc.formatTextAtRange({ part, targetParagraphId: await idOf(doc, part, SOURCE[1]!), start: 0, end: 3, format: { underline: 'single' } }, ctx) },
  { name: 'inserts paragraphs', accepted: sourceWith(2, 0, 'One.', 'Two.'),
    edit: async (doc, part, ctx) => doc.insertParagraph({ part, positionalAnchorNodeId: await idOf(doc, part, SOURCE[1]!), relativePosition: 'AFTER', newText: 'One.\n\nTwo.' }, ctx) },
  { name: 'deletes a paragraph', accepted: sourceWith(1, 1),
    edit: async (doc, part, ctx) => doc.deleteParagraph({ part, targetParagraphId: await idOf(doc, part, SOURCE[1]!) }, ctx) },
  { name: 'replaces text in a nested table', accepted: sourceWith(3, 1, 'Changed cell'),
    edit: async (doc, part, ctx) => doc.replaceText({ part, targetParagraphId: await idOf(doc, part, 'Inner cell'), findText: 'Inner', replaceText: 'Changed' }, ctx) },
  { name: 'empties the only paragraph of a table cell', accepted: sourceWith(3, 1, ''),
    edit: async (doc, part, ctx) => doc.deleteParagraph({ part, targetParagraphId: await idOf(doc, part, 'Inner cell') }, ctx) },
];
const REFUSALS: Array<{ name: string; edit: Edit; message: RegExp }> = [
  { name: 'text that is not there', message: /^Text not found in paragraph /,
    edit: async (doc, part) => doc.replaceText({ part, targetParagraphId: await idOf(doc, part, SOURCE[1]!), findText: '90', replaceText: '45' }) },
  { name: 'a paragraph that is not there', message: /^Paragraph not found.*: _bk_absent$/,
    edit: async (doc, part) => doc.deleteParagraph({ part, targetParagraphId: '_bk_absent' }) },
];

describe('one address for edits in the body, a header and a footnote', () => {
  let doc: DocxDocument;
  beforeEach(async () => {
    doc = await load();
    doc.insertParagraphBookmarks('test');
    for (const { part } of PARTS) if (part.kind !== 'body') await doc.insertParagraphBookmarks('test', part);
  });

  for (const { name: partName, part, path } of PARTS) {
    for (const { name, edit, accepted } of EDITS) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
      test(`${name} in ${partName}, untracked and tracked`, async () => {
        const plain = doc.fork();
        await edit(plain, part);
        expect(await texts(plain, part)).toEqual(accepted);

        const ctx = createRevisionContext({ author: 'Reviewer', date: null, idState: inferStartingRevisionIdState(...await doc.getRevisionSeedDocuments()) });
        const { doc: tracked } = await applyCheckedEdit(doc, ctx, (copy, revisions) => edit(copy, part, revisions));
        const saved = (await tracked.toBuffer({ cleanBookmarks: true })).buffer;
        const xml = await readZipText(saved, path);
        expect(xml).toMatch(/<w:(?:ins|del|rPrChange) /);
        expect(xml).not.toContain('_bk_');
        for (const other of PARTS) if (other.path !== path) expect(await readZipText(saved, other.path)).not.toContain('w:author="Reviewer"');

        const rejected = tracked.fork();
        await rejected.rejectChanges();
        expect(await texts(rejected, part)).toEqual(SOURCE);
        await tracked.acceptChanges();
        expect(await texts(tracked, part)).toEqual(accepted);
      });
    }
    for (const { name, edit, message } of REFUSALS) {
      test(`refuses ${name} in ${partName} and changes nothing`, async () => {
        const before = await doc.getMutationSnapshot();
        await expect(edit(doc, part)).rejects.toThrow(message);
        expect(await doc.getMutationSnapshot()).toEqual(before);
      });
    }
  }

  test('keeps an edit inside the footnote that its address names', async () => {
    const first: StoredPart = { kind: 'footnote', noteId: 1 };
    const id = await idOf(doc, first, SOURCE[1]!);
    await expect(doc.replaceText({ part: { kind: 'footnote', noteId: 2 }, targetParagraphId: id, findText: '30', replaceText: '45' }))
      .rejects.toThrow(`Paragraph not found in footnote 2: ${id}`);
    await expect(doc.getPartParagraphs({ kind: 'footnote', noteId: 9 })).rejects.toThrow('Footnote ID 9 not found');
    await expect(doc.getPartParagraphs({ kind: 'footnote', noteId: -1 })).rejects.toThrow('Cannot edit reserved footnote ID -1');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.11.13
  test('keeps the number of a footnote, and gives text after it no raised formatting', async () => {
    const [line] = await doc.getPartParagraphs({ kind: 'footnote', noteId: 1 });
    await expect(doc.deleteParagraph({ part: { kind: 'footnote', noteId: 1 }, targetParagraphId: line!.id! }))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_EDIT' });
    await doc.replaceText({ part: { kind: 'footnote', noteId: 1 }, targetParagraphId: line!.id!, findText: ' The note.', replaceText: '' });
    const [empty] = await doc.getPartParagraphs({ kind: 'footnote', noteId: 2 });
    const { newParagraphId } = await doc.insertParagraph({ part: { kind: 'footnote', noteId: 2 }, positionalAnchorNodeId: empty!.id!, relativePosition: 'AFTER', newText: 'Added.' });
    expect(await doc.getPartParagraphs({ kind: 'footnote', noteId: 2 })).toEqual([{ id: empty!.id, text: '' }, { id: newParagraphId, text: 'Added.' }]);
    const xml = parseXml((await readZipText((await doc.toBuffer({ cleanBookmarks: true })).buffer, 'word/footnotes.xml'))!);
    expect(xml.getElementsByTagNameNS(OOXML.W_NS, 'footnoteRef')).toHaveLength(2);
    const added = Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, W.r)).find((run) => run.textContent === 'Added.')!;
    expect(added.getElementsByTagNameNS(OOXML.W_NS, 'vertAlign')).toHaveLength(0);
    expect((await doc.getFootnote(2))!.text).toContain('Added.');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.11.13
  test('refuses a replacement across the number of a footnote, tracked or not, and an insertion above it', async () => {
    const mid = await DocxDocument.load(await notesOnly(`<w:p><w:r><w:t>See </w:t></w:r>${mark}<w:r><w:t> the note.</w:t></w:r></w:p>`));
    await mid.insertParagraphBookmarks('test', note);
    const [line] = await mid.getPartParagraphs(note);
    const before = await mid.getMutationSnapshot();
    for (const ctx of [undefined, createRevisionContext({ author: 'Reviewer' })]) {
      await expect(mid.replaceTextAtRange({ part: note, targetParagraphId: line!.id!, start: 0, end: line!.text.length, replaceText: 'X' }, ctx))
        .rejects.toMatchObject({ code: 'UNSUPPORTED_EDIT', message: expect.stringContaining('number of footnote 1') });
      await expect(mid.insertParagraph({ part: note, positionalAnchorNodeId: line!.id!, relativePosition: 'BEFORE', newText: 'Above' }, ctx))
        .rejects.toMatchObject({ code: 'UNSUPPORTED_EDIT' });
    }
    expect(await mid.getMutationSnapshot()).toEqual(before);
    // The number shares a run with the text, so a tracked replacement would delete it with the run.
    const shared = await DocxDocument.load(await notesOnly('<w:p><w:r><w:t>Abc</w:t><w:footnoteRef/><w:t> def</w:t></w:r></w:p>'));
    await shared.insertParagraphBookmarks('test', note);
    const [sharedLine] = await shared.getPartParagraphs(note);
    await expect(shared.replaceTextAtRange({ part: note, targetParagraphId: sharedLine!.id!, start: 0, end: 5, replaceText: 'Z' }, createRevisionContext({ author: 'Reviewer' })))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_EDIT' });
    // Another author deleted the number: Reject All has to be able to restore it, on the first line.
    const deleted = await DocxDocument.load(await notesOnly(`<w:p><w:del w:id="9" w:author="Other">${mark}</w:del><w:r><w:t>Live.</w:t></w:r></w:p>${paragraphWithText('Two.')}`));
    await deleted.insertParagraphBookmarks('test', note);
    const deletedLine = (await deleted.getPartParagraphs(note))[0]!.id!;
    await expect(deleted.deleteParagraph({ part: note, targetParagraphId: deletedLine })).rejects.toMatchObject({ code: 'UNSUPPORTED_EDIT' });
    await expect(deleted.insertParagraph({ part: note, positionalAnchorNodeId: deletedLine, relativePosition: 'BEFORE', newText: 'Above' })).rejects.toMatchObject({ code: 'UNSUPPORTED_EDIT' });
    await deleted.replaceText({ part: note, targetParagraphId: deletedLine, findText: 'Live', replaceText: 'Changed' });
    await mid.replaceText({ part: note, targetParagraphId: line!.id!, findText: 'the note', replaceText: 'this' });
    expect((await mid.getPartParagraphs(note))[0]!.text).toBe('See  this.');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.4.84
  test('refuses an edit in a cell that continues a vertical merge, which Word does not show', async () => {
    const row = (merge: string, cell: string) => `<w:tr><w:tc><w:tcPr>${merge}</w:tcPr>${cell}</w:tc></w:tr>`;
    const merged = await DocxDocument.load(await notesOnly(`<w:p>${mark}</w:p><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>`
      + `${row('<w:vMerge w:val="restart"/>', paragraphWithText('Shown'))}${row('<w:vMerge/>', paragraphWithText('Hidden'))}</w:tbl><w:p/>`));
    await merged.insertParagraphBookmarks('test', note);
    const target = { part: note, targetParagraphId: await idOf(merged, note, 'Hidden') };
    await expect(merged.replaceText({ ...target, findText: 'Hidden', replaceText: 'x' })).rejects.toMatchObject({ code: 'UNSUPPORTED_EDIT' });
    await expect(merged.deleteParagraph(target)).rejects.toThrow(/vertical merge/);
    await merged.replaceText({ part: note, targetParagraphId: await idOf(merged, note, 'Shown'), findText: 'Shown', replaceText: 'Changed' });
  });

  test('keeps every edit of one part when they are started together, also after one fails', async () => {
    const id = await idOf(doc, note, 'First clause.');
    const other = await idOf(doc, note, 'Last clause.');
    const results = await Promise.allSettled([
      doc.replaceText({ part: note, targetParagraphId: id, findText: 'First', replaceText: 'Opening' }),
      doc.replaceText({ part: note, targetParagraphId: id, findText: 'absent', replaceText: 'x' }),
      doc.replaceText({ part: note, targetParagraphId: other, findText: 'Last', replaceText: 'Closing' }),
    ]);
    expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(await texts(doc, note)).toEqual(expect.arrayContaining(['Opening clause.', 'Closing clause.']));
  });

  test('refuses a part of a kind it does not know', async () => {
    await expect(doc.getPartParagraphs({ kind: 'endnote', noteId: 1 } as unknown as StoredPart)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });

  test('gives a part whose only change is paragraph ids its original bytes back', async () => {
    const source = await load();
    const saved = (await doc.toBuffer({ cleanBookmarks: true })).buffer;
    const original = (await source.toBuffer()).buffer;
    for (const path of ['word/header1.xml', 'word/footnotes.xml']) expect(await readZipText(saved, path)).toBe(await readZipText(original, path));
  });
});

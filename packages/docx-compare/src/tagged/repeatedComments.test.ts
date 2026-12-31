import { describe, expect, test } from 'vitest';
import { DocxArchive } from '@usejunior/docx-core';
import {
  build, commented, compareCommented, distinct, elements, ends, FIRST, p, paraId, run, starts, textBox, value,
} from '../testing/commentedDocuments.js';
import { separateRepeatedComments } from './repeatedComments.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const DELIVERY = 'The Supplier shall deliver the goods to the premises of the Buyer within thirty days.';
const PAYMENT = 'Payment falls due on receipt of an invoice that meets the requirements of Schedule 2.';

const cell = (content: string) => `<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
const table = (...rows: string[][]) => '<w:tbl><w:tblPr><w:tblW w:w="8000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>'
  + `${rows.map((row) => `<w:tr>${row.map(cell).join('')}</w:tr>`).join('')}</w:tbl>`;
const [HEADING, CLOSING, MORE] = ['Heading line one.', 'Closing line.', 'More.'].map((text) => p(run(text)));

// @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
// @conformance ECMA-376 edition 5, Part 1 § 17.13.4.2
describe('a comment in a paragraph that is both deleted and inserted', () => {
  const cases: Array<[string, string, string]> = [
    ['rewritten beside a new paragraph', commented(DELIVERY, 3), commented(PAYMENT, 3) + MORE],
    ['moved', commented(DELIVERY, 3) + MORE + p(run(PAYMENT)), MORE + p(run(PAYMENT)) + commented(DELIVERY, 3)],
    ['rewritten without a range', p(run(DELIVERY) + '<w:r><w:commentReference w:id="3"/></w:r>'), p(run(PAYMENT) + '<w:r><w:commentReference w:id="3"/></w:r>') + MORE],
    ['whose range one version lost', commented(DELIVERY, 3), p(run(PAYMENT) + '<w:r><w:commentReference w:id="3"/></w:r>') + MORE],
    ['whose range one version gained', p(run(DELIVERY) + '<w:r><w:commentReference w:id="3"/></w:r>'), commented(PAYMENT, 3) + MORE],
    ['at the end of a range that starts in unchanged text', p(run('Keep this. ') + starts(3) + run('As agreed.')) + p(run(DELIVERY) + ends(3)), p(run('Keep this. ') + starts(3) + run('As agreed.')) + p(run(PAYMENT) + ends(3)) + MORE],
    ['with another in one range', p(starts(3) + run(DELIVERY)) + p(run('As agreed.') + ends(3)), p(starts(3) + run(PAYMENT)) + MORE + p(run('Subject to contract.') + ends(3))],
    ['in a table row', table([commented(DELIVERY, 3), p(run('Alpha'))], [p(run('B')), p(run('C'))]), table([p(run('B')), p(run('C'))], [commented(PAYMENT, 3), p(run('Omega'))])],
    ['turned into a table', commented(DELIVERY, 3), table([commented(DELIVERY, 3), p(run('A'))])],
  ];
  test.each(cases)('is copied, so that no two references name one comment: %s', async (_name, before, after) => {
    const { archive, references } = await compareCommented(await build(HEADING + before + CLOSING), await build(HEADING + after + CLOSING));
    expect(references).toHaveLength(2);
    // No range mark is written for a side that has none.
    const marks = (xml: string) => xml.split('<w:commentRange').length - 1;
    expect(marks(await archive.getDocumentXml())).toBe(marks(before) + marks(after));
    // The reference that Accept All keeps still names the comment of the inputs.
    expect(elements(acceptAllChanges(await archive.getDocumentXml()), 'commentReference').map((element) => value(element, 'id'))).toEqual(['3']);
  });

  test('is left alone when the paragraph is edited in place', async () => {
    const { references } = await compareCommented(
      await build(HEADING + commented(DELIVERY, 3) + CLOSING), await build(HEADING + commented(DELIVERY.replace('thirty', 'sixty'), 3) + CLOSING));
    expect(references).toEqual(['3']);
  });

  test.each([['with a place in the text', [3, 4, 5]], ['without one', [3]]])('is copied with its replies %s', async (_name, ids) => {
    const comments = [FIRST, { id: 4, text: 'Agreed', answers: 3 }, { id: 5, text: 'Done', answers: 3 }];
    const { archive, comments: written } = await compareCommented(
      await build(HEADING + commented(DELIVERY, ...ids) + CLOSING, comments), await build(HEADING + commented(PAYMENT, ...ids) + MORE + CLOSING, comments));
    expect(written.map((comment) => comment.textContent).sort()).toEqual(['Agreed', 'Agreed', 'Check this', 'Check this', 'Done', 'Done']);
    const paragraphs = new Map(written.map((comment) => [value(elements(comment.toString(), 'p')[0]!, 'paraId'), comment.textContent]));
    expect(paragraphs.size).toBe(6);
    const rows = elements((await archive.getFile('word/commentsExtended.xml'))!, 'commentEx');
    expect(rows.map((row) => value(row, 'done'))).toEqual(Array(6).fill('1'));
    const answers = rows.filter((row) => value(row, 'paraIdParent'));
    expect(answers.map((row) => paragraphs.get(value(row, 'paraIdParent')))).toEqual(Array(4).fill('Check this'));
    // Two replies to the comment, and two to its copy.
    expect(new Set(answers.map((row) => value(row, 'paraIdParent'))).size).toBe(2);
    const durable = elements((await archive.getFile('word/commentsIds.xml'))!, 'commentId').map((row) => value(row, 'durableId'));
    expect(new Set(durable).size).toBe(6);
    const extensible = elements((await archive.getFile('word/commentsExtensible.xml'))!, 'commentExtensible').map((row) => value(row, 'durableId'));
    expect(extensible.sort()).toEqual(durable.sort());
    // A bookmark name may stand in a document once.
    expect(distinct(elements((await archive.getFile('word/comments.xml'))!, 'bookmarkStart').map((mark) => value(mark, 'name')))).toBe(true);
  });

  test('keeps a reply that only the original has with the copy in the deleted paragraph', async () => {
    const comments = [FIRST, { id: 4, text: 'Agreed', answers: 3 }];
    const { archive } = await compareCommented(
      await build(HEADING + commented(DELIVERY, 3, 4) + CLOSING, comments), await build(HEADING + commented(PAYMENT, 3) + MORE + CLOSING));
    const parentOf = async (xml: string) => {
      const ids = elements(xml, 'commentReference').map((element) => value(element, 'id'));
      const comment = elements((await archive.getFile('word/comments.xml'))!, 'comment')
        .find((element) => ids.includes(value(element, 'id')) && element.textContent === 'Check this')!;
      return value(elements(comment.toString(), 'p')[0]!, 'paraId');
    };
    const [reply] = elements((await archive.getFile('word/commentsExtended.xml'))!, 'commentEx').filter((row) => value(row, 'paraIdParent'));
    expect(value(reply!, 'paraIdParent')).toBe(await parentOf(rejectAllChanges(await archive.getDocumentXml())));
    expect(value(reply!, 'paraIdParent')).not.toBe(await parentOf(acceptAllChanges(await archive.getDocumentXml())));
  });

  test('is not copied for the older form of a drawing, which repeats its text', async () => {
    const both = `<w:p><w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="wps"><w:drawing><w:txbxContent>${commented(DELIVERY, 3)}</w:txbxContent></w:drawing></mc:Choice>`
      + `<mc:Fallback><w:pict><w:txbxContent>${commented(DELIVERY, 3)}</w:txbxContent></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>`;
    const document = await build(HEADING + both + CLOSING);
    expect(await separateRepeatedComments(document, document, () => true)).toBe(document);
  });

  test('is copied beside a thread row whose comment is gone', async () => {
    const comments = [{ id: 9, text: 'Gone' }, FIRST];
    const stale = async (body: string) => {
      const archive = await DocxArchive.load(await build(body, comments));
      archive.setFile('word/comments.xml', (await archive.getFile('word/comments.xml'))!.replace(` w14:paraId="${paraId(9)}"`, ''));
      return archive.save();
    };
    const { archive, references } = await compareCommented(await stale(HEADING + commented(DELIVERY, 3) + CLOSING), await stale(HEADING + commented(PAYMENT, 3) + MORE + CLOSING));
    expect(references).toHaveLength(2);
    // The leftover row, the comment and its copy.
    expect(elements((await archive.getFile('word/commentsExtended.xml'))!, 'commentEx')).toHaveLength(3);
  });

  test('gets a number no other comment has, however the numbers are written', async () => {
    const quoted = async (body: string) => {
      const archive = await DocxArchive.load(await build(body, [FIRST, { id: 0, text: 'Not in the text' }]));
      archive.setFile('word/comments.xml', (await archive.getFile('word/comments.xml'))!.replace(/w:id="(\d)"/gu, "w:id='$1'"));
      return archive.save();
    };
    const { comments } = await compareCommented(await quoted(HEADING + commented(DELIVERY, 3) + CLOSING), await quoted(HEADING + commented(PAYMENT, 3) + MORE + CLOSING));
    expect(comments).toHaveLength(3);
  });

  test('gets a number of its own in the body and in a text box', async () => {
    const comments = [FIRST, { id: 4, text: 'In the box' }];
    const { references } = await compareCommented(
      await build(HEADING + commented(DELIVERY, 3) + textBox(commented(DELIVERY, 4) + CLOSING) + CLOSING, comments),
      await build(HEADING + commented(PAYMENT, 3) + MORE + textBox(commented(PAYMENT, 4) + MORE + CLOSING) + CLOSING, comments));
    expect(references).toHaveLength(4);
  });

  test('is copied in a footnote', async () => {
    const body = HEADING + p(run('See the note.') + '<w:r><w:footnoteReference w:id="1"/></w:r>') + CLOSING;
    const { references } = await compareCommented(
      await build(body, [FIRST], commented(DELIVERY, 3) + CLOSING), await build(body, [FIRST], commented(PAYMENT, 3) + MORE + CLOSING), 'word/footnotes.xml');
    expect(references).toHaveLength(2);
  });

  test('is copied in a long document whose unchanged comments are set aside', async () => {
    const comments = [FIRST, { id: 7, text: 'Far away' }];
    const far = Array.from({ length: 60 }, (_, index) => p(run(`Unchanged paragraph number ${index}.`))).join('') + commented('Commented far away.', 7);
    const { references } = await compareCommented(
      await build(HEADING + commented(DELIVERY, 3) + far + CLOSING, comments), await build(HEADING + commented(PAYMENT, 3) + MORE + far + CLOSING, comments));
    expect(references).toHaveLength(3);
    expect(references).toEqual(expect.arrayContaining(['3', '7']));
  });
});

import { describe, expect, test } from 'vitest';
import { DocxArchive, DocxDocument, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';

const CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paraId = (id: number) => `1000000${id}`;

/** Comment 0 is the root, the others are replies to it. `mark: false` leaves the reference out, as SafeDocx did until 0.30. */
type Comment = { id: number; text: string; mark?: boolean };
type Story = 'body' | 'footnote' | 'text box';

async function build(comments: Comment[], story: Story = 'body', body = 'Text'): Promise<Buffer> {
  const marked = `<w:commentRangeStart w:id="0"/>${run('Marked')}<w:commentRangeEnd w:id="0"/>`
    + comments.filter(({ mark }) => mark !== false).map(({ id }) => `<w:r><w:commentReference w:id="${id}"/></w:r>`).join('');
  const box = `<w:txbxContent><w:p>${marked}</w:p></w:txbxContent>`;
  return buildDocxWithAncillaryParts({
    bodyXml: `<w:p>${run(body)}${story === 'body' ? marked : story === 'footnote' ? '<w:r><w:footnoteReference w:id="2"/></w:r>'
      : `<w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox>${box}</v:textbox></v:shape></w:pict></w:r>`}</w:p><w:p>${run('Last')}</w:p>`,
    sectPrXml: '<w:sectPr/>',
    relationships: [
      { id: 'rIdC', type: `${OOXML.R_NS}/comments`, target: 'comments.xml' },
      { id: 'rIdE', type: 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended', target: 'commentsExtended.xml' },
      ...(story === 'footnote' ? [{ id: 'rIdF', type: `${OOXML.R_NS}/footnotes`, target: 'footnotes.xml' }] : []),
    ],
    parts: [{
      path: 'word/comments.xml',
      contentType: `${CONTENT_TYPE}.comments+xml`,
      xml: `<w:comments xmlns:w="${OOXML.W_NS}" xmlns:w14="${OOXML.W14_NS}">${comments.map(({ id, text }) =>
        `<w:comment w:id="${id}" w:author="Ann"><w:p w14:paraId="${paraId(id)}">${run(text)}</w:p></w:comment>`).join('')}</w:comments>`,
    }, {
      path: 'word/commentsExtended.xml',
      contentType: `${CONTENT_TYPE}.commentsExtended+xml`,
      xml: `<w15:commentsEx xmlns:w15="${OOXML.W15_NS}">${comments.map(({ id }) =>
        `<w15:commentEx w15:paraId="${paraId(id)}"${id === 0 ? '' : ` w15:paraIdParent="${paraId(0)}"`} w15:done="0"/>`).join('')}</w15:commentsEx>`,
    }, ...(story === 'footnote' ? [{
      path: 'word/footnotes.xml',
      contentType: `${CONTENT_TYPE}.footnotes+xml`,
      xml: `<w:footnotes xmlns:w="${OOXML.W_NS}"><w:footnote w:id="2"><w:p><w:r><w:footnoteRef/></w:r>${marked}</w:p></w:footnote></w:footnotes>`,
    }] : [])],
  });
}

/** Each comment with its replies, as `Root > Old, Other`, after resolving the redline. */
async function threads(document: Buffer, resolve: 'acceptChanges' | 'rejectChanges'): Promise<string[]> {
  const copy = await DocxDocument.load(document);
  await copy[resolve]();
  return (await copy.getComments()).map(({ text, replies }) => `${text} > ${replies.map((reply) => reply.text).sort().join(', ')}`);
}

async function redline(original: Comment[], revised: Comment[], story?: Story, revisedBody?: string): Promise<Buffer> {
  return (await compareDocuments(await build(original, story), await build(revised, story, revisedBody), { author: 'Ann' })).document;
}

async function referenceCount(document: Buffer): Promise<number> {
  return parseXml(await (await DocxArchive.load(document)).getDocumentXml()).getElementsByTagNameNS(OOXML.W_NS, 'commentReference').length;
}

const ROOT: Comment = { id: 0, text: 'Root' };
const reply = (id: number, text: string): Comment => ({ id, text, mark: false });

/**
 * Without a reference nothing marks a reply as deleted or added.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
 */
describe('a reply that has no reference of its own (#2106)', () => {
  for (const story of ['body', 'footnote', 'text box'] as const) {
    for (const [name, original, revised, rejected, accepted] of [
      ['a changed one is there once', [ROOT, reply(1, 'Old')], [ROOT, reply(1, 'New')], 'Root > Old', 'Root > New'],
      ['a deleted one goes', [ROOT, reply(1, 'Old'), reply(2, 'Kept')], [ROOT, reply(2, 'Kept')], 'Root > Kept, Old', 'Root > Kept'],
      ['an added one comes', [ROOT], [ROOT, reply(1, 'New')], 'Root > ', 'Root > New'],
      ['one that has a reference in one document only stays', [ROOT, reply(1, 'Same')], [ROOT, { id: 1, text: 'Same' }], 'Root > Same', 'Root > Same'],
    ] as const) {
      test(`${story}: ${name}`, async () => {
        const document = await redline([...original], [...revised], story);
        expect(await threads(document, 'rejectChanges')).toEqual([rejected]);
        expect(await threads(document, 'acceptChanges')).toEqual([accepted]);
      }, 30_000);
    }
  }

  test('an unchanged one stays without a reference', async () => {
    const thread = [ROOT, reply(1, 'Same')];
    expect(await referenceCount(await redline(thread, thread, 'body', 'Other text'))).toBe(1);
  }, 30_000);

  test('one in a thread that changed as a whole goes with its thread', async () => {
    const document = await redline([ROOT, reply(1, 'Old')], [{ id: 0, text: 'Other root' }, reply(1, 'New')]);
    expect(await threads(document, 'rejectChanges')).toEqual(['Root > Old']);
    expect(await threads(document, 'acceptChanges')).toEqual(['Other root > New']);
    expect(await referenceCount(document)).toBe(2);
  }, 30_000);
});

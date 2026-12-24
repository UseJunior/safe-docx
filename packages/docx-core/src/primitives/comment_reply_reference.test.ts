import { afterEach, describe, expect, test, vi } from 'vitest';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { addComment, addCommentReply, bootstrapCommentParts, deleteComment, getComments } from './comments.js';
import { OOXML } from './namespaces.js';
import { createRevisionContext, createRevisionIdState } from '../revisions/emit.js';
import { parseXml } from './xml.js';
import { DocxZip } from './zip.js';

const WRAPPERS = ['ins', 'del', 'moveFrom', 'moveTo'];

async function open(bodyXml: string) {
  const zip = await DocxZip.load(await buildDocxFromBodyXml(bodyXml));
  await bootstrapCommentParts(zip);
  return { zip, doc: parseXml(await zip.readText('word/document.xml')) };
}

function trackedAs(author: string) {
  return createRevisionContext({ author, date: '2026-12-24T00:00:00Z', idState: createRevisionIdState() });
}

/** The reference ids in document order, each with the tracked changes around it: `0`, `1 in ins:AI`. */
function references(doc: Document): string[] {
  return Array.from(doc.getElementsByTagNameNS(OOXML.W_NS, 'commentReference')).map((reference) => {
    let label = reference.getAttribute('w:id')!;
    for (let node = reference.parentNode; node; node = node.parentNode) {
      const element = node as Element;
      if (WRAPPERS.includes(element.localName)) label += ` in ${element.localName}:${element.getAttribute('w:author')}`;
    }
    return label;
  });
}

async function paragraphIds(zip: DocxZip): Promise<string[]> {
  return Array.from(parseXml(await zip.readText('word/comments.xml')).getElementsByTagNameNS(OOXML.W_NS, 'p'))
    .map((paragraph) => (paragraph as Element).getAttributeNS(OOXML.W14_NS, 'paraId')!);
}

const BODY = '<w:p><w:r><w:t>Alpha</w:t></w:r></w:p><w:p><w:r><w:t>Beta</w:t></w:r></w:p>';

async function rootOn(target: Awaited<ReturnType<typeof open>>, paragraph: number, ctx?: ReturnType<typeof trackedAs>) {
  const paragraphEl = target.doc.getElementsByTagNameNS(OOXML.W_NS, 'p').item(paragraph) as Element;
  return (await addComment(target.doc, target.zip, { paragraphEl, author: 'Ann', text: 'Root' }, ctx)).commentId;
}

async function replyTo(target: Awaited<ReturnType<typeof open>>, parentCommentId: number, ctx?: ReturnType<typeof trackedAs>) {
  return (await addCommentReply(target.doc, target.zip, { parentCommentId, author: 'Bob', text: 'Reply' }, ctx)).commentId;
}

/**
 * Word drops a comment that the document does not refer to, so a reply needs
 * a reference of its own (measured in Word 16.118, #2068).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
 */
describe('the reference of a comment reply', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  test('stands after the last reference of its own thread', async () => {
    const target = await open(BODY);
    const first = await rootOn(target, 0);
    const second = await rootOn(target, 1);
    const reply = await replyTo(target, first);
    const nested = await replyTo(target, reply);
    const sibling = await replyTo(target, first);

    expect(references(target.doc)).toEqual([first, reply, nested, sibling, second].map(String));
  });

  test('is a tracked insertion of its own beside a tracked thread', async () => {
    const target = await open(BODY);
    const root = await rootOn(target, 0, trackedAs('Ann'));
    const reply = await replyTo(target, root, trackedAs('Bob'));

    expect(references(target.doc)).toEqual([`${root} in ins:Ann`, `${reply} in ins:Bob`]);
  });

  test('shares the tracked change of its thread when it is not tracked itself', async () => {
    const target = await open(BODY);
    const root = await rootOn(target, 0, trackedAs('Ann'));
    const reply = await replyTo(target, root);

    expect(references(target.doc)).toEqual([`${root} in ins:Ann`, `${reply} in ins:Ann`]);
  });

  test('goes away with the reply and with the thread', async () => {
    const target = await open(BODY);
    const root = await rootOn(target, 0);
    const reply = await replyTo(target, root);
    await replyTo(target, root);

    await deleteComment(target.doc, target.zip, { commentId: reply });
    expect(references(target.doc)).toHaveLength(2);
    await deleteComment(target.doc, target.zip, { commentId: root });
    expect(references(target.doc)).toEqual([]);
  });

  test('is left out when no comment of the thread has one', async () => {
    const target = await open(BODY);
    const root = await rootOn(target, 0);
    const reference = target.doc.getElementsByTagNameNS(OOXML.W_NS, 'commentReference').item(0)!;
    reference.parentNode!.parentNode!.removeChild(reference.parentNode!);

    await replyTo(target, root);

    expect(references(target.doc)).toEqual([]);
    expect((await getComments(target.zip, target.doc))[0]!.replies).toHaveLength(1);
  });
});

/**
 * [MS-DOCX] allows a paraId above 0 and below 0x80000000. Word replaces any
 * other value, and the reply then loses its parent.
 *
 * @see https://learn.microsoft.com/en-us/openspecs/office_standards/ms-docx/a0e7d2e2-2246-44c6-96e8-1cf009823615
 */
describe('the paragraph id of a new comment', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  for (const random of [0, 0.4999, 0.5, 0.9999999999]) {
    test(`is in the allowed range for the random value ${random}`, async () => {
      const target = await open(BODY);
      vi.spyOn(Math, 'random').mockReturnValue(random);
      await rootOn(target, 0);

      const [id] = await paragraphIds(target.zip);
      expect(id).toMatch(/^[0-9A-F]{8}$/u);
      expect(Number.parseInt(id!, 16)).toBeGreaterThan(0);
      expect(Number.parseInt(id!, 16)).toBeLessThan(0x80000000);
    });
  }
});

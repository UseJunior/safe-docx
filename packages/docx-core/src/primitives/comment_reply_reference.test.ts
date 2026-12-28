import { afterEach, describe, expect, test, vi } from 'vitest';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import {
  addComment, addCommentReply, addTrackedRangeComments, bootstrapCommentParts, deleteComment, getComments,
} from './comments.js';
import { DocxDocument } from './document.js';
import { OOXML } from './namespaces.js';
import { createRevisionContext, createRevisionIdState } from '../revisions/emit.js';
import { parseXml, serializeXml } from './xml.js';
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

function expectAllowed(paraId: string) {
  expect(Number.parseInt(paraId, 16)).toBeGreaterThan(0);
  expect(Number.parseInt(paraId, 16)).toBeLessThan(0x80000000);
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

/** A comment that only the references in a text box refer to. */
async function rootOnBox(target: Awaited<ReturnType<typeof open>>): Promise<number> {
  const root = await rootOn(target, 0);
  const paragraph = target.doc.getElementsByTagNameNS(OOXML.W_NS, 'p').item(0)!;
  paragraph.removeChild(paragraph.lastChild!);
  for (const reference of Array.from(target.doc.getElementsByTagNameNS(OOXML.W_NS, 'commentReference'))) {
    reference.setAttributeNS(OOXML.W_NS, 'w:id', String(root));
  }
  return root;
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

  test('stands outside the tracked change of its thread when it is not tracked itself', async () => {
    const target = await open(BODY);
    const root = await rootOn(target, 0, trackedAs('Ann'));
    const reply = await replyTo(target, root);

    expect(references(target.doc)).toEqual([`${root} in ins:Ann`, `${reply}`]);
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

    const result = await addCommentReply(target.doc, target.zip, { parentCommentId: root, author: 'Bob', text: 'Reply' });

    expect(result.withoutReference).toBe(true);
    expect(references(target.doc)).toEqual([]);
    expect((await getComments(target.zip, target.doc))[0]!.replies).toHaveLength(1);
  });

  for (const name of ['del', 'moveFrom', 'moveTo']) {
    test(`tracked, stands outside a w:${name} that holds its thread`, async () => {
      const target = await open(BODY);
      const root = await rootOn(target, 0);
      const run = target.doc.getElementsByTagNameNS(OOXML.W_NS, 'commentReference').item(0)!.parentNode as Element;
      const wrapper = target.doc.createElementNS(OOXML.W_NS, `w:${name}`);
      wrapper.setAttribute('w:id', '90');
      wrapper.setAttribute('w:author', 'Human');
      run.parentNode!.replaceChild(wrapper, run);
      wrapper.appendChild(run);

      const reply = await replyTo(target, root, trackedAs('AI'));

      expect(references(target.doc)).toEqual([`${root} in ${name}:Human`, `${reply} in ins:AI`]);
    });
  }

  test('tracked, stays apart from an insertion around a content control, so each author can be accepted alone', async () => {
    const target = await open('<w:p><w:ins w:id="90" w:author="Human" w:date="2026-01-01T00:00:00Z"><w:sdt><w:sdtContent>'
      + '<w:r><w:t>Alpha</w:t></w:r></w:sdtContent></w:sdt></w:ins></w:p>');
    const root = await rootOn(target, 0);
    const reply = await replyTo(target, root, trackedAs('AI'));
    expect(references(target.doc)).toEqual([`${root} in ins:Human`, `${reply} in ins:AI`]);

    target.zip.writeText('word/document.xml', serializeXml(target.doc));
    const document = await DocxDocument.load(await target.zip.toBuffer());
    await document.rejectAIEdits({ author: 'AI' });
    expect(references(parseXml(serializeXml(document.getDocumentXmlClone())))).toEqual([`${root} in ins:Human`]);
  });

  test('goes into the copy of a text box that Word reads', async () => {
    const box = '<w:txbxContent><w:p><w:r><w:t>Box</w:t></w:r><w:r><w:commentReference w:id="0"/></w:r></w:p></w:txbxContent>';
    const target = await open('<w:p><w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">'
      + `<mc:Choice Requires="wps">${box}</mc:Choice><mc:Fallback>${box}</mc:Fallback></mc:AlternateContent></w:r></w:p>`);
    const root = await rootOnBox(target);

    const reply = await replyTo(target, root);

    const [choice, fallback] = Array.from(target.doc.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent')).map((copy) =>
      Array.from(copy.getElementsByTagNameNS(OOXML.W_NS, 'commentReference')).map((reference) => reference.getAttribute('w:id')));
    expect(choice).toEqual([root, reply].map(String));
    expect(fallback).toEqual([String(root)]);
  });

  test('is left out beside a reference that is not in a run', async () => {
    const target = await open('<w:p><w:r><w:t>Alpha</w:t></w:r></w:p>');
    const root = await rootOn(target, 0);
    const run = target.doc.getElementsByTagNameNS(OOXML.W_NS, 'commentReference').item(0)!.parentNode as Element;
    run.parentNode!.replaceChild(run.lastChild!, run);
    const before = serializeXml(target.doc);

    await replyTo(target, root);

    expect(serializeXml(target.doc)).toBe(before);
  });

  test('comes with one for the older reply it answers, and not for other replies without one', async () => {
    const target = await open(BODY);
    const root = await rootOn(target, 0);
    const answered = await replyTo(target, root);
    const other = await replyTo(target, root);
    for (const reference of Array.from(target.doc.getElementsByTagNameNS(OOXML.W_NS, 'commentReference'))) {
      if ([answered, other].includes(Number(reference.getAttribute('w:id')))) {
        reference.parentNode!.parentNode!.removeChild(reference.parentNode!);
      }
    }

    const reply = await replyTo(target, answered);

    expect(references(target.doc)).toEqual([root, answered, reply].map(String));
  });

  test('is tracked together with the one an older reply gets', async () => {
    const target = await open(BODY);
    const root = await rootOn(target, 0);
    const answered = await replyTo(target, root);
    const run = target.doc.getElementsByTagNameNS(OOXML.W_NS, 'commentReference').item(1)!.parentNode!;
    run.parentNode!.removeChild(run);

    const reply = await replyTo(target, answered, trackedAs('AI'));

    expect(references(target.doc)).toEqual([`${root}`, `${answered} in ins:AI`, `${reply} in ins:AI`]);
  });

  test('stays in the paragraph of a text box when the box itself is a tracked insertion', async () => {
    const target = await open('<w:p><w:ins w:id="90" w:author="Human"><w:r><w:pict><w:txbxContent>'
      + '<w:p><w:r><w:t>Box</w:t></w:r><w:r><w:commentReference w:id="0"/></w:r></w:p>'
      + '</w:txbxContent></w:pict></w:r></w:ins></w:p>');
    const root = await rootOnBox(target);

    const reply = await replyTo(target, root, trackedAs('AI'));

    const box = target.doc.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent').item(0)!;
    expect(Array.from(box.getElementsByTagNameNS(OOXML.W_NS, 'commentReference')).map((el) => el.getAttribute('w:id')))
      .toEqual([root, reply].map(String));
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
      expectAllowed(id!);
    });
  }

  test('is in the allowed range for comments on tracked ranges', async () => {
    const revision = '<w:p><w:ins w:id="7" w:author="Ann"><w:r><w:t>Alpha</w:t></w:r></w:ins></w:p>';
    const locator = { type: 'ins', id: '7' } as const;
    // The ids come from a hash of the content. About half of these would be out of range without the limit.
    const comments = Array.from({ length: 12 }, (_, index) => ({
      startRevision: locator, endRevision: locator, author: 'Ann', initials: 'A', date: '2026-01-01T00:00:00Z', text: `Note ${index}`,
    }));
    const zip = await DocxZip.load(await addTrackedRangeComments(await buildDocxFromBodyXml(revision), comments));

    const ids = await paragraphIds(zip);
    expect(ids).toHaveLength(12);
    ids.forEach(expectAllowed);
  });

  test('replaces one outside the range that the answered thread has from an earlier version', async () => {
    const target = await open(BODY);
    const root = await rootOn(target, 0);
    const reply = await replyTo(target, root);
    const unrelated = await rootOn(target, 1);
    const ids = await paragraphIds(target.zip);
    for (const part of ['word/comments.xml', 'word/commentsExtended.xml']) {
      const xml = await target.zip.readText(part);
      target.zip.writeText(part, xml.replaceAll(ids[0]!, '9ABCDEF0').replaceAll(ids[1]!, 'FFFFFFFF').replaceAll(ids[2]!, 'ABCDEF01'));
    }

    const added = await replyTo(target, reply);

    const repaired = await paragraphIds(target.zip);
    for (const index of [0, 1, 3]) expectAllowed(repaired[index]!);
    expect(repaired[2]).toBe('ABCDEF01');
    const comments = await getComments(target.zip, target.doc);
    expect(comments.map(({ id }) => id)).toEqual([root, unrelated]);
    expect(comments[0]!.replies.map(({ id }) => id)).toEqual([reply]);
    expect(comments[0]!.replies[0]!.replies.map(({ id }) => id)).toEqual([added]);
  });

  test('replaces a zero, and keeps one that two comments share', async () => {
    const target = await open(BODY);
    const root = await rootOn(target, 0);
    await rootOn(target, 1);
    const ids = await paragraphIds(target.zip);
    const original = await target.zip.readText('word/comments.xml');

    target.zip.writeText('word/comments.xml', original.replace(ids[0]!, '00000000'));
    await replyTo(target, root);
    expectAllowed((await paragraphIds(target.zip))[0]!);

    target.zip.writeText('word/comments.xml', original.replace(ids[0]!, '9ABCDEF0').replace(ids[1]!, '9ABCDEF0'));
    await replyTo(target, root);
    expect((await paragraphIds(target.zip)).slice(0, 2)).toEqual(['9ABCDEF0', '9ABCDEF0']);
  });
});

import { describe, expect, test } from 'vitest';
import { DocxArchive, DocxDocument, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';

const CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

/** A comment or footnote whose text is one link. `reply` makes a comment a reply; without `mark` the body does not refer to it. */
type Entry = { id: number; to: string; rid: string; mode?: string; reply?: number; mark?: boolean };
type Kind = 'comment' | 'footnote' | 'endnote';

async function build(kind: Kind, entries: Entry[]): Promise<Buffer> {
  const paraId = (id: number) => `1000000${id}`;
  const references = entries.filter(({ mark }) => mark !== false).map(({ id }) => `<w:r><w:${kind}Reference w:id="${id}"/></w:r>`).join('');
  const content = entries.map(({ id, rid }) => `<w:${kind} w:id="${id}" w:author="Ann"><w:p w14:paraId="${paraId(id)}">${run('See ')}`
    + `<w:hyperlink r:id="${rid}">${run(`link ${id}`)}</w:hyperlink></w:p></w:${kind}>`).join('');
  const archive = await DocxArchive.load(await buildDocxWithAncillaryParts({
    bodyXml: `<w:p>${run('Text')}${references}</w:p><w:p>${run('Last')}</w:p>`,
    sectPrXml: '<w:sectPr/>',
    relationships: entries.length === 0 ? [] : [
      { id: 'rIdN', type: `${OOXML.R_NS}/${kind}s`, target: `${kind}s.xml` },
      { id: 'rIdE', type: 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended', target: 'commentsExtended.xml' },
    ],
    parts: entries.length === 0 ? [] : [{
      path: `word/${kind}s.xml`,
      contentType: `${CONTENT_TYPE}.${kind}s+xml`,
      xml: `<w:${kind}s xmlns:w="${OOXML.W_NS}" xmlns:r="${OOXML.R_NS}" xmlns:w14="${OOXML.W14_NS}">${content}</w:${kind}s>`,
    }, {
      path: 'word/commentsExtended.xml',
      contentType: `${CONTENT_TYPE}.commentsExtended+xml`,
      xml: `<w15:commentsEx xmlns:w15="${OOXML.W15_NS}">${kind !== 'comment' ? '' : entries.map(({ id, reply }) =>
        `<w15:commentEx w15:paraId="${paraId(id)}"${reply === undefined ? '' : ` w15:paraIdParent="${paraId(reply)}"`} w15:done="0"/>`).join('')}</w15:commentsEx>`,
    }],
  }));
  if (entries.length > 0) {
    archive.setFile(`word/_rels/${kind}s.xml.rels`, `<Relationships xmlns="${RELATIONSHIPS}">${entries.map(({ rid, to, mode = 'External' }) =>
      `<Relationship Id="${rid}" Type="${OOXML.R_NS}/hyperlink" Target="${to}"${mode ? ` TargetMode="${mode}"` : ''}/>`).join('')}</Relationships>`);
  }
  return archive.save();
}

/** `docx` with the link of comment or note `rid` replaced by a picture, `word/media/image1.png`, filled with `fill`. */
async function withPicture(docx: Buffer, kind: Kind, rid: string, fill: number, linkedTo?: string): Promise<Buffer> {
  const archive = await DocxArchive.load(docx);
  const part = `word/${kind}s.xml`;
  const xml = (await archive.getFile(part))!;
  const picture = '<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">'
    + `<wp:extent cx="100" cy="100"/><wp:docPr id="1" name="P">${linkedTo ? `<a:hlinkClick xmlns:a="${A_NS}" r:id="rIdL"/>` : ''}</wp:docPr>`
    + `<a:graphic xmlns:a="${A_NS}"><a:graphicData uri="${A_NS}/picture"><a:blip r:embed="${rid}"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  archive.setFile(part, xml.replace(new RegExp(`<w:hyperlink r:id="${rid}">.*?</w:hyperlink>`, 'u'), picture));
  const relationships = (await archive.getFile(`word/_rels/${kind}s.xml.rels`))!;
  archive.setFile(`word/_rels/${kind}s.xml.rels`, relationships
    .replace(new RegExp(`<Relationship Id="${rid}"[^>]*>`, 'u'), `<Relationship Id="${rid}" Type="${OOXML.R_NS}/image" Target="media/image1.png"/>`)
    .replace('</Relationships>', `${linkedTo ? `<Relationship Id="rIdL" Type="${OOXML.R_NS}/hyperlink" Target="${linkedTo}" TargetMode="External"/>` : ''}</Relationships>`));
  archive.setFile('word/media/image1.png', Buffer.alloc(8, fill));
  archive.setFile('[Content_Types].xml', (await archive.getFile('[Content_Types].xml'))!
    .replace('<Default ', '<Default Extension="png" ContentType="image/png"/><Default '));
  return archive.save();
}

/** What the pictures of each comment or note are filled with, by its id. */
async function pictures(kind: Kind, docx: Buffer): Promise<Record<string, number>> {
  const archive = await DocxArchive.load(docx);
  const relationships = parseXml((await archive.getFile(`word/_rels/${kind}s.xml.rels`))!);
  const targets = new Map(Array.from(relationships.getElementsByTagNameNS(RELATIONSHIPS, 'Relationship'))
    .map((relationship) => [relationship.getAttribute('Id'), relationship.getAttribute('Target')]));
  const found: Record<string, number> = {};
  for (const entry of Array.from(parseXml((await archive.getFile(`word/${kind}s.xml`))!).getElementsByTagNameNS(OOXML.W_NS, kind))) {
    const [blip] = Array.from(entry.getElementsByTagNameNS(A_NS, 'blip'));
    if (blip) found[entry.getAttribute('w:id')!] = (await archive.getFileBuffer(`word/${targets.get(blip.getAttribute('r:embed'))}`))![0]!;
  }
  return found;
}

/** Where the link of each comment or note leads that the body refers to, or that is a reply without a mark. */
async function links(kind: Kind, docx: Buffer, all = false): Promise<string[]> {
  const archive = await DocxArchive.load(docx);
  const part = parseXml(await archive.getFile(`word/${kind}s.xml`) ?? '<none/>');
  const relationships = parseXml(await archive.getFile(`word/_rels/${kind}s.xml.rels`) ?? '<none/>');
  const targets = new Map(Array.from(relationships.getElementsByTagNameNS(RELATIONSHIPS, 'Relationship'))
    .map((relationship) => [relationship.getAttribute('Id'), relationship.getAttribute('Target')]));
  const cited = new Set(Array.from(parseXml(await archive.getDocumentXml()).getElementsByTagNameNS(OOXML.W_NS, `${kind}Reference`))
    .map((reference) => reference.getAttribute('w:id')));
  return Array.from(part.getElementsByTagNameNS(OOXML.W_NS, kind))
    .filter((entry) => all || cited.has(entry.getAttribute('w:id')))
    .flatMap((entry) => Array.from(entry.getElementsByTagNameNS(OOXML.W_NS, 'hyperlink')))
    .map((link) => targets.get(link.getAttribute('r:id')) ?? 'nowhere')
    .sort();
}

async function compared(kind: Kind, original: Entry[], revised: Entry[]) {
  const { document } = await compareDocuments(await build(kind, original), await build(kind, revised), { author: 'Ann' });
  const resolved = async (resolve: 'acceptChanges' | 'rejectChanges') => {
    const copy = await DocxDocument.load(document);
    await copy[resolve]();
    return links(kind, (await copy.toBuffer({ cleanBookmarks: true })).buffer);
  };
  return {
    every: await links(kind, document, true),
    accepted: await resolved('acceptChanges'),
    rejected: await resolved('rejectChanges'),
  };
}

/** @conformance ECMA-376 edition 5, Part 1 § 17.16.22 */
describe('a link in a comment or note that only the original has (#2104)', () => {
  for (const kind of ['comment', 'footnote', 'endnote'] as const) {
    test(`${kind}: all of them were deleted`, async () => {
      expect(await compared(kind, [{ id: 1, to: 'a', rid: 'rId1' }, { id: 2, to: 'b', rid: 'rId2' }], []))
        .toEqual({ every: ['a', 'b'], accepted: [], rejected: ['a', 'b'] });
    }, 30_000);

    test(`${kind}: one was deleted and the other link got its id`, async () => {
      const result = await compared(kind,
        [{ id: 1, to: 'a', rid: 'rId1' }, { id: 2, to: 'b', rid: 'rId2' }], [{ id: 1, to: 'a', rid: 'rId2' }]);
      expect(result).toMatchObject({ accepted: ['a'], rejected: ['a', 'b'] });
      expect(result.every).not.toContain('nowhere');
    }, 30_000);
  }

  test('comment: a reply without a mark was deleted', async () => {
    const thread: Entry[] = [{ id: 1, to: 'a', rid: 'rId1' }, { id: 2, to: 'b', rid: 'rId2', reply: 1, mark: false }];
    expect((await compared('comment', thread, thread.slice(0, 1))).every).toEqual(['a', 'b']);
  }, 30_000);
});

describe('a picture in a comment or note that only the original has', () => {
  for (const kind of ['comment', 'footnote'] as const) {
    test(`${kind}: keeps its content when the revised document has another picture under its name`, async () => {
      const original = await withPicture(await build(kind, [{ id: 1, to: 'a', rid: 'rId1' }, { id: 2, to: 'b', rid: 'rId2' }]), kind, 'rId2', 65);
      const revised = await withPicture(await build(kind, [{ id: 1, to: 'a', rid: 'rId7' }]), kind, 'rId7', 66);
      const { document } = await compareDocuments(original, revised, { author: 'Ann' });
      expect(Object.values(await pictures(kind, document)).sort()).toEqual([65, 66]);
    }, 30_000);
  }

  test('comment: is one picture when only its relationship id differs, and two when only its content does (#2150)', async () => {
    const side = async (id: number, rid: string, fill: number) =>
      withPicture(await build('comment', [{ id, to: 'a', rid }]), 'comment', rid, fill);
    for (const id of [1, 3]) {
      const redline = async (rid: string, fill: number) => pictures('comment',
        (await compareDocuments(await side(1, 'rId1', 65), await side(id, rid, fill), { author: 'Ann' })).document);
      expect(Object.values(await redline('rId7', 65))).toEqual([65]);
      expect(Object.values(await redline('rId1', 66)).sort()).toEqual([65, 66]);
    }
  }, 30_000);

  test('is stored once for two comments that show it', async () => {
    const original = await withPicture(await withPicture(await build('comment',
      [{ id: 1, to: 'a', rid: 'rId1' }, { id: 2, to: 'b', rid: 'rId2' }]), 'comment', 'rId1', 65), 'comment', 'rId2', 65);
    const archive = await DocxArchive.load(original);
    archive.setFile('word/comments.xml', (await archive.getFile('word/comments.xml'))!.replace('r:embed="rId2"', 'r:embed="rId1"'));
    const revised = await withPicture(await build('comment', [{ id: 3, to: 'a', rid: 'rId1' }]), 'comment', 'rId1', 66);
    const { document } = await compareDocuments(await archive.save(), revised, { author: 'Ann' });
    expect(Object.values(await pictures('comment', document)).sort()).toEqual([65, 65, 66]);
    expect((await DocxArchive.load(document)).listFiles().filter((path) => path.startsWith('word/media/'))).toHaveLength(2);
  }, 30_000);
});

test('an empty relationships part that the revised document has left over is no obstacle (#2104)', async () => {
  const revised = await DocxArchive.load(await build('comment', []));
  revised.setFile('word/_rels/comments.xml.rels', '');
  const { document } = await compareDocuments(await build('comment', [{ id: 1, to: 'a', rid: 'rId1' }]), await revised.save(), { author: 'Ann' });
  expect(await links('comment', document)).toEqual(['a']);
}, 30_000);

/** @conformance ECMA-376 edition 5, Part 1 § 17.16.22 */
describe('a comment whose link leads elsewhere in the revised document (#2088)', () => {
  test('is shown as changed, and each side keeps its address', async () => {
    expect(await compared('comment', [{ id: 1, to: 'a', rid: 'rId1' }], [{ id: 1, to: 'b', rid: 'rId1' }]))
      .toEqual({ every: ['a', 'b'], accepted: ['b'], rejected: ['a'] });
  }, 30_000);

  // Word has no tracked form for deleting one reply, so Accept All keeps the old one (#2109).
  test('a reply too', async () => {
    const thread = (to: string): Entry[] => [{ id: 1, to: 'a', rid: 'rId1' }, { id: 2, to, rid: 'rId2', reply: 1 }];
    expect(await compared('comment', thread('b'), thread('c'))).toEqual({ every: ['a', 'b', 'c'], accepted: ['a', 'b', 'c'], rejected: ['a', 'b'] });
  }, 30_000);

  for (const mark of [true, false]) {
    test(`keeps its unchanged reply on both sides, ${mark ? 'with' : 'without'} a mark of its own`, async () => {
      const thread = (to: string): Entry[] => [{ id: 1, to, rid: 'rId1' }, { id: 2, to: 'r', rid: 'rId2', reply: 1, mark },
        { id: 3, to: 's', rid: 'rId3', reply: 2, mark }];
      const { document } = await compareDocuments(await build('comment', thread('a')), await build('comment', thread('b')), { author: 'Ann' });
      for (const [resolve, expected] of [['acceptChanges', ['b', 'r', 's']], ['rejectChanges', ['a', 'r', 's']]] as const) {
        const copy = await DocxDocument.load(document);
        await copy[resolve]();
        expect(await links('comment', (await copy.toBuffer({ cleanBookmarks: true })).buffer, true)).toEqual(expected);
        const [root, ...others] = await copy.getComments();
        expect([others.length, root!.replies.length, root!.replies[0]!.replies.length]).toEqual([0, 1, 1]);
      }
    }, 30_000);
  }

  test('a new relationship id alone is no change', async () => {
    expect(await compared('comment', [{ id: 1, to: 'a', rid: 'rId1' }], [{ id: 1, to: 'a', rid: 'rId9' }]))
      .toEqual({ every: ['a'], accepted: ['a'], rejected: ['a'] });
  }, 30_000);

  test('a new id alone also leaves the thread rows as they are', async () => {
    const thread = (rid: string): Entry[] => [{ id: 1, to: 'a', rid }, { id: 2, to: 'b', rid: 'rId2', reply: 1 }];
    const { document } = await compareDocuments(await build('comment', thread('rId1')), await build('comment', thread('rId9')), { author: 'Ann' });
    const rows = parseXml((await (await DocxArchive.load(document)).getFile('word/commentsExtended.xml'))!).getElementsByTagNameNS(OOXML.W15_NS, 'commentEx');
    expect(Array.from(rows).map((row) => [row.getAttribute('w15:paraId'), row.getAttribute('w15:paraIdParent')]))
      .toEqual([['10000001', null], ['10000002', '10000001']]);
  }, 30_000);

  test('the link of a picture counts too', async () => {
    const side = async (to: string) => withPicture(await build('comment', [{ id: 1, to: 'a', rid: 'rId1' }]), 'comment', 'rId1', 65, to);
    const { document } = await compareDocuments(await side('old'), await side('new'), { author: 'Ann' });
    const archive = await DocxArchive.load(document);
    const relationships = parseXml((await archive.getFile('word/_rels/comments.xml.rels'))!);
    expect(Array.from(relationships.getElementsByTagNameNS(RELATIONSHIPS, 'Relationship'))
      .map((relationship) => relationship.getAttribute('Target')).sort()).toEqual(['media/image1.png', 'new', 'old']);
  }, 30_000);

  test('nor is a target mode that only one document writes out', async () => {
    expect((await compared('comment', [{ id: 1, to: '#here', rid: 'rId1', mode: 'Internal' }], [{ id: 1, to: '#here', rid: 'rId1', mode: '' }])).every)
      .toEqual(['#here']);
  }, 30_000);
});

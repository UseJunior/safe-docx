import { describe, expect, test } from 'vitest';
import { DocxArchive, DocxDocument, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';

const CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships';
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

/** @conformance ECMA-376 edition 5, Part 1 § 17.16.22 */
describe('a comment whose link leads elsewhere in the revised document (#2088)', () => {
  test('is shown as changed, and each side keeps its address', async () => {
    expect(await compared('comment', [{ id: 1, to: 'a', rid: 'rId1' }], [{ id: 1, to: 'b', rid: 'rId1' }]))
      .toEqual({ every: ['a', 'b'], accepted: ['b'], rejected: ['a'] });
  }, 30_000);

  test('a reply too', async () => {
    const thread = (to: string): Entry[] => [{ id: 1, to: 'a', rid: 'rId1' }, { id: 2, to, rid: 'rId2', reply: 1 }];
    expect(await compared('comment', thread('b'), thread('c'))).toEqual({ every: ['a', 'b', 'c'], accepted: ['a', 'c'], rejected: ['a', 'b'] });
  }, 30_000);

  test('a new relationship id alone is no change', async () => {
    expect(await compared('comment', [{ id: 1, to: 'a', rid: 'rId1' }], [{ id: 1, to: 'a', rid: 'rId9' }]))
      .toEqual({ every: ['a'], accepted: ['a'], rejected: ['a'] });
  }, 30_000);

  test('nor is a target mode that only one document writes out', async () => {
    expect((await compared('comment', [{ id: 1, to: '#here', rid: 'rId1', mode: 'Internal' }], [{ id: 1, to: '#here', rid: 'rId1', mode: '' }])).every)
      .toEqual(['#here']);
  }, 30_000);
});

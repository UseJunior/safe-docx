import { posix } from 'node:path';
import JSZip from 'jszip';
import { parseXml } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts } from '@usejunior/docx-core/testing';
import { describe, expect, test } from 'vitest';
import { compareDocuments } from '../index.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

/**
 * A package names its footnotes, endnotes and comments parts by relationship,
 * and they can have any path. Word writes `word/footnotes.xml` and so on.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 11.3.7
 * @conformance ECMA-376 edition 5, Part 1 § 11.3.4
 * @conformance ECMA-376 edition 5, Part 1 § 11.3.2
 * @see #2013
 */
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
const LINK = '<Relationship Id="rId1" Type="' + R + '/hyperlink" Target="https://example.com/" TargetMode="External"/>';

type Kind = 'footnotes' | 'endnotes' | 'comments';
const ENTRY: Record<Kind, string> = { footnotes: 'footnote', endnotes: 'endnote', comments: 'comment' };
const run = (content: string) => `<w:r>${content}</w:r>`;
const text = (value: string) => run(`<w:t xml:space="preserve">${value}</w:t>`);

interface Input {
  /** Text and path of each part. */
  parts: Partial<Record<Kind, [value: string, path: string]>>;
  body?: string;
  /** Extra parts that no relationship of the document names. */
  strays?: Record<string, string>;
}

function partXml(kind: Kind, value: string, root = kind): string {
  const entry = ENTRY[kind];
  return `<w:${root} xmlns:w="${W}" xmlns:r="${R}"><w:${entry} w:id="9"${kind === 'comments' ? ' w:author="A"' : ''}><w:p>${text(value)}</w:p></w:${entry}></w:${root}>`;
}

async function documentWith({ parts, body = 'Body text.', strays = {} }: Input): Promise<Buffer> {
  const kinds = Object.keys(parts) as Kind[];
  return buildDocxWithAncillaryParts({
    bodyXml: `<w:p>${text(body)}${kinds.map((kind) => run(`<w:${ENTRY[kind]}Reference w:id="9"/>`)).join('')}</w:p>`,
    sectPrXml: '<w:sectPr/>',
    relationships: kinds.map((kind, index) => ({
      id: `rIdN${index}`, type: `${R}/${kind}`, target: posix.relative('word', parts[kind]![1]),
    })),
    parts: [
      ...kinds.map((kind) => ({ path: parts[kind]![1], xml: partXml(kind, parts[kind]![0]), contentType: `${WML}${kind}+xml` })),
      ...Object.entries(strays).map(([path, xml]) => ({ path, xml, contentType: 'application/xml' })),
    ],
  });
}

/** The text of the part that the document's relationship of this kind names. */
async function read(docx: Uint8Array, kind: Kind, project: (xml: string) => string = (xml) => xml): Promise<string> {
  const zip = await JSZip.loadAsync(docx);
  const rels = parseXml(await zip.file('word/_rels/document.xml.rels')!.async('string'));
  const targets = Array.from(rels.getElementsByTagNameNS(PACKAGE_RELS, 'Relationship'))
    .filter((relationship) => relationship.getAttribute('Type') === `${R}/${kind}`)
    .map((relationship) => posix.join('word', relationship.getAttribute('Target')!));
  expect(targets).toHaveLength(1);
  const types = await zip.file('[Content_Types].xml')!.async('string');
  expect(types.split(`PartName="/${targets[0]}"`)).toHaveLength(2);
  return parseXml(project(await zip.file(targets[0]!)!.async('string'))).documentElement!.textContent!;
}

async function expectTracked(original: Input, revised: Input): Promise<Uint8Array> {
  const result = await compareDocuments(await documentWith(original), await documentWith(revised), { revisionFidelity: true });
  expect(result.unrepresentedChanges ?? []).toEqual([]);
  for (const kind of Object.keys(revised.parts) as Kind[]) {
    expect(await read(result.document, kind, acceptAllChanges)).toBe(revised.parts[kind]![0]);
    expect(await read(result.document, kind, rejectAllChanges)).toBe(original.parts[kind]![0]);
  }
  return result.document;
}

describe('Notes parts at a path that Word does not use', () => {
  const usual = (kind: Kind) => `word/${kind}.xml`;

  test.each(['footnotes', 'endnotes'] as const)('an edited note is tracked: %s', async (kind) => {
    for (const [before, after] of [
      ['word/notes/n.xml', 'word/notes/n.xml'], ['word/a.xml', 'word/b.xml'],
      [usual(kind), 'parts/n.xml'], ['parts/n.xml', usual(kind)],
      [`word/${kind.toUpperCase()}.XML`, usual(kind)],
    ] as const) {
      await expectTracked({ parts: { [kind]: ['Old note text', before] } }, { parts: { [kind]: ['New note text', after] } });
    }
  });

  test('the two notes parts can have each other\'s usual name', async () => {
    await expectTracked(
      { parts: { footnotes: ['Old foot', usual('endnotes')], endnotes: ['Old end', usual('footnotes')] } },
      { parts: { footnotes: ['New foot', usual('footnotes')], endnotes: ['New end', usual('endnotes')] } },
    );
  });

  test('an unrelated part under the usual name is kept under another one', async () => {
    const stray = partXml('footnotes', 'Not cited');
    const docx = await expectTracked(
      { parts: { footnotes: ['Old note text', 'word/notes/n.xml'] }, strays: { [usual('footnotes')]: stray } },
      { parts: { footnotes: ['New note text', 'word/notes/n.xml'] }, strays: { [usual('footnotes')]: stray } },
    );
    const zip = await JSZip.loadAsync(docx);
    const contents = await Promise.all(Object.values(zip.files).map((file) => file.async('string')));
    expect(contents.filter((content) => content === stray)).toHaveLength(1);
  });

  test('a relationship to a part that is missing or of another kind is passed over', async () => {
    const add = async (docx: Buffer): Promise<Buffer> => {
      const zip = await JSZip.loadAsync(docx);
      const path = 'word/_rels/document.xml.rels';
      const wrong = ['gone.xml', 'document.xml'].map((target, index) =>
        `<Relationship Id="rIdX${index}" Type="${R}/footnotes" Target="${target}"/>`).join('');
      zip.file(path, (await zip.file(path)!.async('string')).replace(/(<Relationships[^>]*>)/u, `$1${wrong}`));
      return await zip.generateAsync({ type: 'nodebuffer' });
    };
    const input = (value: string) => documentWith({ parts: { footnotes: [value, 'word/notes/n.xml'] } }).then(add);
    const result = await compareDocuments(await input('Old note text'), await input('New note text'));
    const notes = await (await JSZip.loadAsync(result.document)).file('word/footnotes.xml')!.async('string');
    expect(parseXml(acceptAllChanges(notes)).documentElement!.textContent).toBe('New note text');
    expect(parseXml(rejectAllChanges(notes)).documentElement!.textContent).toBe('Old note text');
  });

  test('a link in a moved note keeps its address, and a picture its part', async () => {
    const add = async (docx: Buffer): Promise<Buffer> => {
      const zip = await JSZip.loadAsync(docx);
      zip.file('word/notes/n.xml', (await zip.file('word/notes/n.xml')!.async('string'))
        .replace('</w:p>', `<w:hyperlink r:id="rId1">${text(' link')}</w:hyperlink></w:p>`));
      zip.file('word/notes/_rels/n.xml.rels', `<Relationships xmlns="${PACKAGE_RELS}">${LINK}`
        + `<Relationship Id="rId2" Type="${R}/image" Target="../media/p%201.png"/>`
        + `<Relationship Id="rId3" Type="${R}/image" Target="/word/media/p%201.png"/></Relationships>`);
      zip.file('word/media/p 1.png', 'PNG');
      return await zip.generateAsync({ type: 'nodebuffer' });
    };
    const input = (value: string) => documentWith({ parts: { footnotes: [value, 'word/notes/n.xml'] } }).then(add);
    const result = await compareDocuments(await input('Old note text'), await input('New note text'));
    expect(await read(result.document, 'footnotes', acceptAllChanges)).toBe('New note text link');
    const zip = await JSZip.loadAsync(result.document);
    const rels = parseXml(await zip.file('word/_rels/footnotes.xml.rels')!.async('string'));
    expect(Array.from(rels.getElementsByTagNameNS(PACKAGE_RELS, 'Relationship')).map((r) => r.getAttribute('Target')))
      .toEqual(['https://example.com/', 'media/p%201.png', '/word/media/p%201.png']);
    expect(zip.file('word/notes/n.xml')).toBeNull();
    expect(zip.file('word/notes/_rels/n.xml.rels')).toBeNull();
  });

  test('a comment stays in the redline when only one document has it at another path', async () => {
    for (const [before, after] of [[usual('comments'), 'word/notes/c.xml'], ['word/notes/c.xml', usual('comments')]] as const) {
      const result = await compareDocuments(
        await documentWith({ parts: { comments: ['A comment', before] }, body: 'Old body.' }),
        await documentWith({ parts: { comments: ['A comment', after] }, body: 'New body.' }),
      );
      expect(await read(result.document, 'comments')).toBe('A comment');
    }
  });

  test('an edited comment is listed or tracked as at the usual path', async () => {
    const compare = async (path: string) => {
      const input = (value: string) => documentWith({ parts: { comments: [value, path] } });
      const { stats, unrepresentedChanges } = await compareDocuments(await input('Old comment'), await input('New comment'));
      return { stats, unrepresentedChanges };
    };
    const usually = await compare(usual('comments'));
    expect(usually.stats.insertions + usually.stats.deletions + (usually.unrepresentedChanges?.length ?? 0)).toBeGreaterThan(0);
    expect(await compare('word/notes/c.xml')).toEqual(usually);
  });

  test('a document with the notes at the usual path is compared there, whatever else is linked', async () => {
    const add = async (docx: Buffer): Promise<Buffer> => {
      const zip = await JSZip.loadAsync(docx);
      const path = 'word/_rels/document.xml.rels';
      zip.file('word/notes/other.xml', partXml('footnotes', 'Other notes'));
      zip.file(path, (await zip.file(path)!.async('string'))
        .replace(/(<Relationships[^>]*>)/u, `$1<Relationship Id="rIdX" Type="${R}/footnotes" Target="notes/other.xml"/>`));
      return await zip.generateAsync({ type: 'nodebuffer' });
    };
    const input = (value: string) => documentWith({ parts: { footnotes: [value, usual('footnotes')] } }).then(add);
    const result = await compareDocuments(await input('Old note text'), await input('New note text'));
    const notes = await (await JSZip.loadAsync(result.document)).file(usual('footnotes'))!.async('string');
    expect(parseXml(rejectAllChanges(notes)).documentElement!.textContent).toBe('Old note text');
    expect(parseXml(acceptAllChanges(notes)).documentElement!.textContent).toBe('New note text');
  });

  test.each([['word/_rels/document.xml.rels', '<Relationships'], ['[Content_Types].xml', '<Types']])(
    'a %s that is not XML is an error, not a redline without the edit', async (path, content) => {
    const damaged = async (value: string): Promise<Buffer> => {
      const zip = await JSZip.loadAsync(await documentWith({ parts: { footnotes: [value, 'word/notes/n.xml'] } }));
      zip.file(path, content);
      return await zip.generateAsync({ type: 'nodebuffer' });
    };
    await expect(compareDocuments(await damaged('Old note text'), await damaged('New note text')))
      .rejects.toMatchObject({ code: 'XML_PART_UNPARSEABLE' });
  });

  test('a note that only the original has comes with its text', async () => {
    const result = await compareDocuments(
      await documentWith({ parts: { footnotes: ['Removed note', 'word/notes/n.xml'] } }),
      await documentWith({ parts: {} }),
    );
    expect(await read(result.document, 'footnotes', rejectAllChanges)).toBe('Removed note');
  });
});

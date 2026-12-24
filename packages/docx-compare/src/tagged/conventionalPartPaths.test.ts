import JSZip from 'jszip';
import { parseXml } from '@usejunior/docx-core';
import { describe, expect, test } from 'vitest';
import { withConventionalPartPaths } from './conventionalPartPaths.js';

/**
 * What the step does to a package: only names change, and every reference to
 * a name follows it.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 11.3.7
 * @see #2013
 */
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const MS = 'http://schemas.microsoft.com/office/2011/relationships';
const MS_IDS = 'http://schemas.microsoft.com/office/2016/09/relationships';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
const MAIN_RELS = 'word/_rels/document.xml.rels';
const TYPES = '[Content_Types].xml';
const FOOTNOTES = `${WML}footnotes+xml`;

const rels = (...targets: Array<[type: string, target: string]>) =>
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + targets.map(([type, target], index) => `<Relationship Id="r${index}" Type="${type}" Target="${target}"/>`).join('')
  + '</Relationships>';
const types = (overrides: Record<string, string>, defaults = '') =>
  `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${defaults}`
  + Object.entries(overrides).map(([name, type]) => `<Override PartName="${name}" ContentType="${type}"/>`).join('') + '</Types>';
const notes = (text: string) => `<w:footnotes xmlns:w="w">${text}</w:footnotes>`;

async function pack(files: Record<string, string>): Promise<Buffer> {
  const zip = new JSZip();
  for (const [path, content] of Object.entries({ 'word/document.xml': '<w:document xmlns:w="w"/>', ...files })) {
    zip.file(path, content, { createFolders: false });
  }
  return await zip.generateAsync({ type: 'nodebuffer' });
}

interface Unpacked {
  files: Record<string, string>;
  targets(path: string): Array<string | null>;
  types: Record<string, string | null>;
}

async function unpack(docx: Buffer): Promise<Unpacked> {
  const files: Record<string, string> = {};
  for (const file of Object.values((await JSZip.loadAsync(docx)).files)) files[file.name] = await file.async('string');
  const elements = (path: string, name: string) => Array.from(parseXml(files[path]!).getElementsByTagName(name));
  const names = elements(TYPES, 'Override').map((entry) => entry.getAttribute('PartName')!.toLowerCase());
  expect(new Set(names).size).toBe(names.length);
  return {
    files,
    targets: (path) => elements(path, 'Relationship').map((entry) => entry.getAttribute('Target')),
    types: Object.fromEntries(elements(TYPES, 'Override').map((entry) => [entry.getAttribute('PartName'), entry.getAttribute('ContentType')])),
  };
}

const step = async (files: Record<string, string>) => unpack(await withConventionalPartPaths(await pack(files)));

describe('Bringing notes and comments parts to their usual paths', () => {
  test.each([
    ['the usual path', rels([`${R}/footnotes`, 'footnotes.xml'])],
    ['no such relationship', rels()],
    ['a missing part', rels([`${R}/footnotes`, 'gone.xml'])],
    ['relationships that are not XML', '<Relationships'],
    ['no relationships part', undefined],
    ['a part that is not XML', rels([`${R}/footnotes`, 'notes/broken.xml'])],
  ])('returns the same buffer for %s', async (_name, main) => {
    const input = await pack({
      [TYPES]: types({}), 'word/footnotes.xml': notes('a'), 'word/notes/other.xml': notes('b'), 'word/notes/broken.xml': '<w:footnotes', ...(main === undefined ? {} : { [MAIN_RELS]: main }),
    });
    expect(await withConventionalPartPaths(input)).toBe(input);
  });

  test('moves every kind of part', async () => {
    const kinds: Array<[type: string, usual: string, root: string]> = [
      [`${R}/footnotes`, 'footnotes', 'footnotes'], [`${R}/endnotes`, 'endnotes', 'endnotes'], [`${R}/comments`, 'comments', 'comments'],
      [`${MS}/commentsExtended`, 'commentsExtended', 'commentsEx'], [`${MS_IDS}/commentsIds`, 'commentsIds', 'commentsIds'],
      [`${MS}/people`, 'people', 'people'],
    ];
    const result = await step({
      [TYPES]: types(Object.fromEntries(kinds.map(([, usual], n) => [`/x/${n}.xml`, usual]))),
      [MAIN_RELS]: rels(...kinds.map(([type], n): [string, string] => [type, `../x/${n}.xml`])),
      ...Object.fromEntries(kinds.map(([, usual, root], n) => [`x/${n}.xml`, `<w:${root} xmlns:w="w">${usual}</w:${root}>`])),
    });
    expect(result.targets(MAIN_RELS)).toEqual(kinds.map(([, usual]) => `${usual}.xml`));
    for (const [, usual, root] of kinds) {
      expect(result.files[`word/${usual}.xml`]).toBe(`<w:${root} xmlns:w="w">${usual}</w:${root}>`);
      expect(result.types[`/word/${usual}.xml`]).toBe(usual);
    }
    expect(Object.keys(result.files).filter((name) => name.startsWith('x/'))).toEqual([]);
  });

  test('updates every relationship that names the part, and skips relationships that are not XML', async () => {
    const result = await step({
      [TYPES]: types({ '/word/notes/n.xml': FOOTNOTES }),
      '_rels/.rels': rels([`${R}/officeDocument`, 'word/document.xml'], ['x', 'word/notes/n.xml']),
      [MAIN_RELS]: rels([`${R}/footnotes`, 'notes/n.xml']),
      'word/notes/n.xml': notes('a'),
      'word/notes/_rels/n.xml.rels': rels(['x', 'n.xml'], ['x', '../media/a.png'], ['x', '/word/media/b.png']),
      'custom/_rels/item.xml.rels': rels(['x', '../word/notes/n.xml'], ['x', 'other.xml']),
      'custom/_rels/broken.xml.rels': '<Relationships',
    });
    expect(result.targets('_rels/.rels')).toEqual(['word/document.xml', 'word/footnotes.xml']);
    expect(result.targets(MAIN_RELS)).toEqual(['footnotes.xml']);
    expect(result.targets('custom/_rels/item.xml.rels')).toEqual(['../word/footnotes.xml', 'other.xml']);
    expect(result.targets('word/_rels/footnotes.xml.rels')).toEqual(['footnotes.xml', 'media/a.png', '/word/media/b.png']);
    expect(result.files['custom/_rels/broken.xml.rels']).toBe('<Relationships');
    expect(result.files['word/notes/_rels/n.xml.rels']).toBeUndefined();
  });

  test('keeps the content type, however it is declared', async () => {
    const main = { [MAIN_RELS]: rels([`${R}/footnotes`, 'notes/n.not']), 'word/notes/n.not': notes('a') };
    const byDefault = await step({ ...main, [TYPES]: types({}, `<Default Extension="NOT" ContentType="${FOOTNOTES}"/>`) });
    expect(byDefault.types).toEqual({ '/word/footnotes.xml': FOOTNOTES });
    const besideStale = await step({
      ...main, [TYPES]: types({ '/word/footnotes.xml': 'stale', '/word/notes/N.not': FOOTNOTES }),
      'word/_rels/footnotes.xml.rels': rels(['x', 'stale.xml']),
    });
    expect(besideStale.types).toEqual({ '/word/footnotes.xml': FOOTNOTES });
    expect(besideStale.files['word/_rels/footnotes.xml.rels']).toBeUndefined();
  });

  test.each([['word/my notes/n 1.xml', 'decoded'], ['word/my%20notes/n%201.xml', 'percent-encoded']])(
    'finds a part whose stored name is %s (%s)', async (stored) => {
      const result = await step({
        [TYPES]: types({ '/word/my%20notes/n%201.xml': FOOTNOTES }),
        [MAIN_RELS]: rels([`${R}/footnotes`, 'my%20notes/n%201.xml']),
        [stored]: notes('a'),
      });
      expect(result.files['word/footnotes.xml']).toBe(notes('a'));
      expect(result.types).toEqual({ '/word/footnotes.xml': FOOTNOTES });
    });

  test('tells two names apart that differ only in case', async () => {
    for (const overrides of [
      { '/word/Footnotes.xml': FOOTNOTES, '/word/footnotes.xml': 'stray' }, { '/word/Footnotes.xml': FOOTNOTES },
    ] as Array<Record<string, string>>) {
      const result = await step({
        [TYPES]: types(overrides),
        [MAIN_RELS]: rels([`${R}/footnotes`, 'Footnotes.xml'], ['x', 'footnotes.xml']),
        'word/Footnotes.xml': notes('cited'),
        'word/footnotes.xml': notes('stray'),
        'word/_rels/footnotes.xml.rels': rels(['x', 'media/a.png']),
      });
      expect(result.targets(MAIN_RELS)).toEqual(['footnotes.xml', 'footnotes-1.xml']);
      expect(result.files['word/footnotes.xml']).toBe(notes('cited'));
      expect(result.files['word/footnotes-1.xml']).toBe(notes('stray'));
      expect(result.targets('word/_rels/footnotes-1.xml.rels')).toEqual(['media/a.png']);
      expect(result.files['word/_rels/footnotes.xml.rels']).toBeUndefined();
      expect(result.types).toEqual({
        '/word/footnotes.xml': FOOTNOTES, '/word/footnotes-1.xml': overrides['/word/footnotes.xml'] ?? 'application/xml',
      });
    }
  });

  test('keeps the relationships of a part whose name differs only in case', async () => {
    for (const leftOver of [{}, { 'word/_rels/footnotes.xml.rels': rels(['x', 'left-over.xml']) }] as Array<Record<string, string>>) {
      const result = await step({
        [TYPES]: types({ '/word/Footnotes.xml': FOOTNOTES }), [MAIN_RELS]: rels([`${R}/footnotes`, 'Footnotes.xml']),
        'word/Footnotes.xml': notes('a'), 'word/_rels/Footnotes.xml.rels': rels(['x', 'media/a.png']), ...leftOver,
      });
      expect(result.targets('word/_rels/footnotes.xml.rels')).toEqual(['media/a.png']);
      expect(Object.keys(result.files).filter((name) => /_rels.foot/iu.test(name))).toHaveLength(1);
    }
  });

  test('gives a part in the way a name whose relationships are free too', async () => {
    const result = await step({
      [TYPES]: types({}), [MAIN_RELS]: rels([`${R}/footnotes`, 'n.xml']), 'word/n.xml': notes('cited'), 'word/footnotes.xml': notes('stray'),
      'word/_rels/footnotes-1.xml.rels': rels(['x', 'left-over.xml']),
    });
    expect(result.files['word/footnotes-2.xml']).toBe(notes('stray'));
  });
});

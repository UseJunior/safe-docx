/**
 * Each release of Word lists the extension namespaces it knows in every
 * part's root `mc:Ignorable`, whether or not the part uses them, so a newer
 * Word rewrites that list in every header and footer it saves. Declaring a
 * namespace ignorable affects only the elements and attributes in it (Part 3
 * §7.2 and §9.2). An entry the markup does not use therefore changes nothing,
 * while one it does use decides what a reader without that extension sees.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @see https://github.com/UseJunior/safe-docx/issues/1977
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { compareDocuments, type UnrepresentedChange } from '../index.js';
import { buildDocxFromBodyXml, buildDocxWithDefaultStoryXml } from '../testing/ooxml-fixtures.js';

const MC_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const W14_NS = 'http://schemas.microsoft.com/office/word/2010/wordml';
const W15_NS = 'http://schemas.microsoft.com/office/word/2012/wordml';
const W16DU_NS = 'http://schemas.microsoft.com/office/word/2023/wordml/word16du';
const EXTENSION = 'urn:example:extension';
const OTHER_EXTENSION = 'urn:example:other-extension';

const BODY = '<w:p><w:r><w:t>Body text.</w:t></w:r></w:p>';
const PLAIN = '<w:p><w:r><w:t>Confidential draft</w:t></w:r></w:p>';
const MARKED = '<w:p><w:r x:mark="1"><w:t>Confidential draft</w:t></w:r></w:p>';
const MARKED_TWICE = '<w:p><w:r x:mark="1" y:mark="1"><w:t>Confidential draft</w:t></w:r></w:p>';

/** A part's root attributes: the prefixes it declares and its `mc:Ignorable` value, if any. */
interface Root { declared: Readonly<Record<string, string>>; ignorable?: string }
const rootAttributes = ({ declared, ignorable }: Root): string =>
  Object.entries({ mc: MC_NS, ...declared }).map(([prefix, uri]) => ` xmlns:${prefix}="${uri}"`).join('') +
  (ignorable === undefined ? '' : ` mc:Ignorable="${ignorable}"`);

interface Story extends Root { content: string }
interface Case { name: string; original: Story; revised: Story }

const WORD = { w14: W14_NS, w15: W15_NS, w16du: W16DU_NS };

const SAME_TO_A_READER: readonly Case[] = [
  {
    name: 'a newer Word lists a namespace the part does not use',
    original: { content: PLAIN, declared: WORD, ignorable: 'w14 w15' },
    revised: { content: PLAIN, declared: WORD, ignorable: 'w14 w15 w16du' },
  },
  {
    name: 'an older Word drops a namespace the part does not use',
    original: { content: PLAIN, declared: WORD, ignorable: 'w14 w15 w16du' },
    revised: { content: PLAIN, declared: WORD, ignorable: 'w14 w15' },
  },
  {
    name: 'the whole attribute lists only unused namespaces and is dropped',
    original: { content: PLAIN, declared: WORD, ignorable: 'w14 w15' },
    revised: { content: PLAIN, declared: WORD },
  },
  {
    name: 'the namespaces it uses are listed in another order',
    original: { content: MARKED_TWICE, declared: { x: EXTENSION, y: OTHER_EXTENSION }, ignorable: 'x y' },
    revised: { content: MARKED_TWICE, declared: { x: EXTENSION, y: OTHER_EXTENSION }, ignorable: 'y x' },
  },
  {
    name: 'a namespace it uses is listed by another prefix',
    original: { content: MARKED, declared: { x: EXTENSION, alias: EXTENSION }, ignorable: 'x' },
    revised: { content: MARKED, declared: { x: EXTENSION, alias: EXTENSION }, ignorable: 'alias' },
  },
  {
    name: 'only one document has paragraph ids in a namespace both list',
    original: { content: PLAIN.replace('<w:p>', '<w:p w14:paraId="1A2B3C4D" w14:textId="77777777">'), declared: WORD, ignorable: 'w14' },
    revised: { content: PLAIN, declared: WORD, ignorable: 'w14' },
  },
];

const READ_DIFFERENTLY: readonly Case[] = [
  {
    name: 'a namespace it uses is no longer ignorable',
    original: { content: MARKED, declared: { x: EXTENSION }, ignorable: 'x' },
    revised: { content: MARKED, declared: { x: EXTENSION } },
  },
  {
    name: 'a namespace it uses becomes ignorable beside one it does not',
    original: { content: MARKED, declared: { ...WORD, x: EXTENSION }, ignorable: 'w14' },
    revised: { content: MARKED, declared: { ...WORD, x: EXTENSION }, ignorable: 'w14 x' },
  },
  {
    name: 'a listed prefix has no binding',
    original: { content: PLAIN, declared: WORD, ignorable: 'w14' },
    revised: { content: PLAIN, declared: WORD, ignorable: 'w14 nowhere' },
  },
  {
    name: 'a listed prefix is bound to another namespace the part uses',
    original: { content: MARKED_TWICE, declared: { x: EXTENSION, y: OTHER_EXTENSION, z: EXTENSION }, ignorable: 'z' },
    revised: { content: MARKED_TWICE, declared: { x: EXTENSION, y: OTHER_EXTENSION, z: OTHER_EXTENSION }, ignorable: 'z' },
  },
];

const COMPARE_OPTIONS = { author: 'Comparison', date: new Date('2026-12-20T00:00:00Z') };
const listedChanges = async (original: Buffer, revised: Buffer): Promise<UnrepresentedChange[]> =>
  (await compareDocuments(original, revised, COMPARE_OPTIONS)).unrepresentedChanges ?? [];

describe('mc:Ignorable of a header or footer (#1977)', () => {
  for (const kind of ['header', 'footer'] as const) {
    const build = (story: Story): Promise<Buffer> =>
      buildDocxWithDefaultStoryXml(BODY, kind, story.content, rootAttributes(story));

    for (const { name, original, revised } of SAME_TO_A_READER) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
      test(`${kind}: not a changed ${kind} when ${name}`, async () => {
        expect(await listedChanges(await build(original), await build(revised))).toEqual([]);
      });
    }

    for (const { name, original, revised } of READ_DIFFERENTLY) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
      test(`${kind}: still a changed ${kind} when ${name}`, async () => {
        expect(await listedChanges(await build(original), await build(revised)))
          .toEqual([{ scope: kind, kind: 'changed', sectionIndex: 0, role: 'default' }]);
      });
    }
  }
});

describe('mc:Ignorable of headers whose relationship ids a save renumbered (#1977)', () => {
  /** Two sections, each with its own header, bound by `ids` and listing `ignorable`. */
  const build = async (ids: readonly [string, string], ignorable: string, secondHeader = 'Second header'): Promise<Buffer> => {
    const reference = (id: string): string => `<w:headerReference w:type="default" r:id="${id}"/>`;
    const archive = await DocxArchive.load(await buildDocxFromBodyXml(
      `<w:p><w:pPr><w:sectPr>${reference(ids[0])}</w:sectPr></w:pPr></w:p>${BODY}`, [], { namespaces: { r: R_NS } }));
    archive.setDocumentXml((await archive.getDocumentXml()).replace('<w:sectPr/>', `<w:sectPr>${reference(ids[1])}</w:sectPr>`));
    archive.setFile('word/_rels/document.xml.rels',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      ids.map((id, index) => `<Relationship Id="${id}" Type="${R_NS}/header" Target="header${index + 1}.xml"/>`).join('') +
      '</Relationships>');
    ['First header', secondHeader].forEach((text, index) => archive.setFile(`word/header${index + 1}.xml`,
      `<?xml version="1.0"?><w:hdr xmlns:w="${OOXML.W_NS}"${rootAttributes({ declared: WORD, ignorable })}>` +
      `<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:hdr>`));
    const contentTypes = (await archive.getFile('[Content_Types].xml'))!;
    archive.setFile('[Content_Types].xml', contentTypes.replace('</Types>', [1, 2].map((number) =>
      `<Override PartName="/word/header${number}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>`,
    ).join('') + '</Types>'));
    return archive.save();
  };

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  test('the comparison is published and lists nothing when the headers read the same', async () => {
    expect(await listedChanges(
      await build(['rId11', 'rId12'], 'w14'),
      await build(['rId21', 'rId22'], 'w14 w15'),
    )).toEqual([]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  test('a header edited in the same save is redlined or listed, never dropped', async () => {
    const result = await compareDocuments(
      await build(['rId11', 'rId12'], 'w14'),
      await build(['rId21', 'rId22'], 'w14 w15', 'Second header, edited'),
      COMPARE_OPTIONS,
    );
    const header = parseXml((await (await DocxArchive.load(result.document)).getFile('word/header2.xml'))!);
    const redlined = ['ins', 'del'].some((name) => header.getElementsByTagNameNS(OOXML.W_NS, name).length > 0);
    const listed = (result.unrepresentedChanges ?? []).some((change) => change.scope === 'header' && change.sectionIndex === 1);
    expect(redlined || listed).toBe(true);
  });
});

describe('mc:Ignorable of the settings part a header is shown with (#1977)', () => {
  /** A header beside a settings part whose root carries `root` and which holds `settings`. */
  const build = async (paragraphId: string, root: Root, settings = ''): Promise<Buffer> => {
    const archive = await DocxArchive.load(await buildDocxWithDefaultStoryXml(BODY, 'header',
      PLAIN.replace('<w:p>', `<w:p w14:paraId="${paragraphId}">`), rootAttributes({ declared: WORD, ignorable: 'w14' })));
    archive.setFile('word/settings.xml',
      `<?xml version="1.0"?><w:settings xmlns:w="${OOXML.W_NS}"${rootAttributes(root)}>${settings}</w:settings>`);
    for (const [path, end, entry] of [
      ['word/_rels/document.xml.rels', '</Relationships>',
        `<Relationship Id="rIdSettings" Type="${R_NS}/settings" Target="settings.xml"/>`],
      ['[Content_Types].xml', '</Types>',
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>'],
    ] as const) archive.setFile(path, (await archive.getFile(path))!.replace(end, entry + end));
    return archive.save();
  };

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  test('a header that differs only by its paragraph id is not listed when the settings part lists another unused namespace', async () => {
    expect(await listedChanges(
      await build('1A2B3C4D', { declared: WORD, ignorable: 'w14 w15' }),
      await build('2A2B3C4D', { declared: WORD, ignorable: 'w14 w15 w16du' }),
    )).toEqual([]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  test('the header is listed when a namespace the settings part uses is no longer ignorable', async () => {
    const setting = '<x:setting/>';
    expect(await listedChanges(
      await build('1A2B3C4D', { declared: { x: EXTENSION }, ignorable: 'x' }, setting),
      await build('2A2B3C4D', { declared: { x: EXTENSION } }, setting),
    )).toEqual([{ scope: 'header', kind: 'changed', sectionIndex: 0, role: 'default' }]);
  });
});

describe('mc:Ignorable of the document a section sits in (#1977)', () => {
  /** Two sections, the first `width` twips wide and holding `properties`. */
  const build = (width: number, ignorablePrefixes: string[], properties = '', lastParagraph = ''): Promise<Buffer> =>
    buildDocxFromBodyXml(
      `<w:p><w:pPr><w:sectPr><w:pgSz w:w="${width}" w:h="15840"/>${properties}</w:sectPr></w:pPr></w:p>${BODY}${lastParagraph}`,
      [], { namespaces: { x: EXTENSION, y: OTHER_EXTENSION }, ignorablePrefixes });
  const FIRST_SECTION: UnrepresentedChange = { scope: 'section', kind: 'changed', sectionIndex: 0 };

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test('a tracked page-size change is not listed when the document lists another unused namespace', async () => {
    expect(await listedChanges(await build(12240, ['x']), await build(11906, ['x', 'y']))).toEqual([]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test('nor when only a paragraph outside the section uses that namespace', async () => {
    const marked = '<w:p><w:r y:mark="1"><w:t>Marked.</w:t></w:r></w:p>';
    expect(await listedChanges(await build(12240, ['x'], '', marked), await build(11906, ['x', 'y'], '', marked))).toEqual([]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test('the section is listed when the document stops ignoring a namespace its properties use', async () => {
    const extension = '<y:margins/>';
    expect(await listedChanges(await build(12240, ['x', 'y'], extension), await build(11906, ['x'], extension)))
      .toEqual([FIRST_SECTION]);
  });

  // The section's own markup uses neither extension: only an element it sits in does.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test('the section is listed when the document stops ignoring a namespace only w:body uses', async () => {
    const markBody = async (document: Buffer): Promise<Buffer> => {
      const archive = await DocxArchive.load(document);
      const xml = await archive.getDocumentXml();
      expect(xml).toContain('<w:body>');
      archive.setDocumentXml(xml.replace('<w:body>', '<w:body y:mark="1">'));
      return archive.save();
    };
    expect(await listedChanges(await markBody(await build(12240, ['x', 'y'])), await markBody(await build(11906, ['x']))))
      .toEqual([FIRST_SECTION]);
  });
});

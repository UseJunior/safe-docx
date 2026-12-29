/**
 * Each release of Word lists the extension namespaces it knows in every
 * part's root `mc:Ignorable`, whether or not the part uses them, so a newer
 * Word rewrites that list in every header and footer it saves. Declaring a
 * namespace ignorable affects only the elements and attributes in it (Part 3
 * §7.2 and §9.2). An entry the markup does not use therefore changes nothing,
 * while one it does use decides what a reader without that extension sees.
 *
 * The same holds for an edited header or footer: such an entry decides nothing
 * about the edit, so it is tracked as it is when the two lists agree.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @see https://github.com/UseJunior/safe-docx/issues/1977
 * @see https://github.com/UseJunior/safe-docx/issues/1984
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { compareDocuments, type UnrepresentedChange } from '../index.js';
import { MC_NAMESPACE } from '../markupCompatibility.js';
import { elementsOf, isPrefixListAttribute, prefixListTokens } from './compatibilityAttributes.js';
import { UnsupportedTextBoxRevisionError } from './textBoxRevisionSafety.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import {
  buildDocxFromBodyXml,
  buildDocxWithDefaultStoryXml,
  COMPLETE_PAGE_FIELD,
  paragraphWithField,
  paragraphWithText,
} from '../testing/ooxml-fixtures.js';

const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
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
  Object.entries({ mc: MC_NAMESPACE, ...declared }).map(([prefix, uri]) => ` xmlns:${prefix}="${uri}"`).join('') +
  (ignorable === undefined ? '' : ` mc:Ignorable="${ignorable}"`);

interface Story extends Root { content: string }
interface Case { name: string; original: Story; revised: Story }

const WORD = { w14: OOXML.W14_NS, w15: W15_NS, w16du: W16DU_NS };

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

describe('an edited header or footer whose mc:Ignorable differs (#1984)', () => {
  type Kind = 'header' | 'footer';
  const DRAWING = {
    v: 'urn:schemas-microsoft-com:vml',
    o: 'urn:schemas-microsoft-com:office:office',
    wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
    a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
    wps: 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape',
  };
  /** The roots two releases of Word write: the newer declares and lists more. */
  const OLDER: Root = {
    declared: { ...DRAWING, wpc: 'http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas', w14: OOXML.W14_NS,
      wp14: 'http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing' },
    ignorable: 'w14 wp14',
  };
  const NEWER: Root = {
    declared: {
      cx: 'http://schemas.microsoft.com/office/drawing/2014/chartex',
      aink: 'http://schemas.microsoft.com/office/drawing/2016/ink',
      oel: 'http://schemas.microsoft.com/office/2019/extlst',
      ...OLDER.declared,
      w15: W15_NS,
      w16cex: 'http://schemas.microsoft.com/office/word/2018/wordml/cex',
      w16cid: 'http://schemas.microsoft.com/office/word/2016/wordml/cid',
      w16: 'http://schemas.microsoft.com/office/word/2018/wordml',
      w16du: W16DU_NS,
      w16sdtdh: 'http://schemas.microsoft.com/office/word/2020/wordml/sdtdatahash',
      w16se: 'http://schemas.microsoft.com/office/word/2015/wordml/symex',
    },
    ignorable: 'w14 w15 w16se w16cid w16 w16cex w16sdtdh w16du wp14',
  };

  const cell = (text: string): string => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${paragraphWithText(text)}</w:tc>`;
  const table = (...rows: string[][]): string =>
    '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
    `${rows.map((cells) => `<w:tr>${cells.map(cell).join('')}</w:tr>`).join('')}</w:tbl>`;
  /** Word's text box: DrawingML in `mc:Choice`, the same box in VML in `mc:Fallback`. `choice` adds attributes to `mc:Choice`. */
  const textBox = (text: string, choice = ''): string => {
    const story = `<w:txbxContent>${paragraphWithText(text)}</w:txbxContent>`;
    return `<w:p><w:r><mc:AlternateContent><mc:Choice${choice} Requires="wps"><w:drawing><wp:inline>` +
      '<wp:extent cx="1905000" cy="635000"/><wp:docPr id="1" name="Text Box 1"/>' +
      `<a:graphic><a:graphicData uri="${DRAWING.wps}"><wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr/>` +
      `<wps:txbx>${story}</wps:txbx><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice>` +
      `<mc:Fallback><w:pict><v:shape id="box1" o:spid="_x0000_s1026" type="#_x0000_t202" style="width:150pt;height:50pt">` +
      `<v:textbox>${story}</v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>`;
  };
  const ONE = paragraphWithText('Draft one');
  const TWO = paragraphWithText('Draft two');
  const EDITS: ReadonlyArray<{ name: string; before: string; after: string }> = [
    { name: 'a paragraph', before: ONE, after: TWO },
    {
      name: 'text beside a page number',
      before: paragraphWithField('Draft one, page ', COMPLETE_PAGE_FIELD, ''),
      after: paragraphWithField('Draft two, page ', COMPLETE_PAGE_FIELD, ''),
    },
    { name: 'a table cell', before: table(['Company', 'Acme one']), after: table(['Company', 'Acme two']) },
    { name: 'a table by one row', before: table(['Company', 'Acme']), after: table(['Company', 'Acme'], ['Phone', '555 0100']) },
    { name: 'text beside a text box', before: ONE + textBox('Box'), after: TWO + textBox('Box') },
    { name: 'text in a text box', before: ONE + textBox('Box one'), after: ONE + textBox('Box two') },
    { name: 'text by adding a text box', before: ONE, after: TWO + textBox('Box') },
    { name: 'text by removing a text box', before: ONE + textBox('Box'), after: TWO },
  ];

  const build = (kind: Kind, content: string, root: Root, documentRoot = root): Promise<Buffer> =>
    buildDocxWithDefaultStoryXml(BODY, kind, content, rootAttributes(root), {
      namespaces: documentRoot.declared,
      ignorablePrefixes: (documentRoot.ignorable ?? '').split(' ').filter(Boolean),
    });
  const paragraphsOf = (xml: string): string[] =>
    Array.from(parseXml(xml).getElementsByTagNameNS(OOXML.W_NS, 'p')).map((paragraph) => paragraph.textContent ?? '');
  const partOf = async (document: Buffer, kind: Kind): Promise<string> =>
    (await (await DocxArchive.load(document)).getFile(`word/${kind}1.xml`))!;

  interface Outcome { stats: unknown; listed: UnrepresentedChange[]; xml: string }
  /** Compare, holding the emitted part to both inputs and to its own namespace declarations. */
  const compared = async (kind: Kind, original: Buffer, revised: Buffer): Promise<Outcome> => {
    const result = await compareDocuments(original, revised, COMPARE_OPTIONS);
    const xml = await partOf(result.document, kind);
    expect(paragraphsOf(acceptAllChanges(xml))).toEqual(paragraphsOf(await partOf(revised, kind)));
    expect(paragraphsOf(rejectAllChanges(xml))).toEqual(paragraphsOf(await partOf(original, kind)));
    expect(unboundPrefixes(xml)).toEqual([]);
    return { stats: result.stats, listed: result.unrepresentedChanges ?? [], xml };
  };
  /** Prefixes the part names in a markup-compatibility attribute without declaring them: Word calls the file corrupt. */
  const unboundPrefixes = (xml: string): string[] => elementsOf(parseXml(xml).documentElement!).flatMap((element) =>
    Array.from(element.attributes).filter((attribute) => isPrefixListAttribute(element, attribute))
      .flatMap((attribute) => prefixListTokens(attribute.value))
      .filter((token) => !element.lookupNamespaceURI(token.split(':')[0]!)));
  const ignorableOf = (xml: string): string | null => parseXml(xml).documentElement!.getAttributeNS(MC_NAMESPACE, 'Ignorable');

  for (const kind of ['header', 'footer'] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    test(`${kind}: an edit is tracked when a newer Word lists one namespace the part does not use`, async () => {
      const agreeing = await compared(kind,
        await build(kind, ONE, { declared: WORD, ignorable: 'w14' }), await build(kind, TWO, { declared: WORD, ignorable: 'w14' }));
      const differing = await compared(kind,
        await build(kind, ONE, { declared: WORD, ignorable: 'w14' }), await build(kind, TWO, { declared: WORD, ignorable: 'w14 w15' }));
      expect(differing.stats).toEqual(agreeing.stats);
      expect(differing.stats).toMatchObject({ insertions: 1, deletions: 1 });
      expect(differing.listed).toEqual([]);
    });

    for (const { name, before, after } of EDITS) {
      for (const [direction, originalRoot, revisedRoot] of [
        ['a newer Word saved the revision', OLDER, NEWER],
        ['an older Word saved the revision', NEWER, OLDER],
      ] as const) {
        // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
        // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
        test(`${kind}: changing ${name} is tracked as with agreeing roots when ${direction}`, async () => {
          const agreeing = await compared(kind, await build(kind, before, revisedRoot), await build(kind, after, revisedRoot));
          const differing = await compared(kind, await build(kind, before, originalRoot), await build(kind, after, revisedRoot));
          expect(agreeing.stats).not.toMatchObject({ insertions: 0, deletions: 0 });
          expect(differing.stats).toEqual(agreeing.stats);
          expect(differing.listed).toEqual([]);
          expect(ignorableOf(differing.xml)).toBe(revisedRoot.ignorable);
        });
      }
    }
  }

  // The main document's list says nothing about the header, which has its own.
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  test('an edit is tracked when only the main documents\' lists differ', async () => {
    const { stats, listed } = await compared('header', await build('header', ONE, OLDER), await build('header', TWO, OLDER, NEWER));
    expect(stats).toMatchObject({ insertions: 1, deletions: 1 });
    expect(listed).toEqual([]);
  });

  // The deleted run keeps its extension mark under the revised part's root.
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  test('extension markup a deletion carries stays declared and ignorable when the prefix changed', async () => {
    const marked = (text: string, prefix: string): string => `<w:p><w:r ${prefix}:mark="1"><w:t>${text}</w:t></w:r></w:p>`;
    const { xml, listed } = await compared('header',
      await build('header', marked('First', 'x') + ONE, { declared: { x: EXTENSION }, ignorable: 'x' }),
      await build('header', TWO, { declared: { ...WORD, ext: EXTENSION }, ignorable: 'w14 ext' }));
    expect(listed).toEqual([]);
    const root = parseXml(xml).documentElement!;
    const ignorable = new Set(prefixListTokens(ignorableOf(xml)!).map((prefix) => root.lookupNamespaceURI(prefix)));
    expect(ignorable.has(EXTENSION)).toBe(true);
    expect(elementsOf(root).filter((element) => element.hasAttributeNS(EXTENSION, 'mark')).length).toBeGreaterThan(0);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  test('an edit is tracked when the revised part lists no namespace at all', async () => {
    const { stats, listed, xml } = await compared('header',
      await build('header', ONE, { declared: WORD, ignorable: 'w14 w15' }), await build('header', TWO, { declared: WORD }));
    expect(stats).toMatchObject({ insertions: 1, deletions: 1 });
    expect(listed).toEqual([]);
    expect(ignorableOf(xml)).toBeNull();
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  test('an edit is tracked when Word also gave the paragraph a new text id', async () => {
    const identified = (paragraph: string, textId: string): string =>
      paragraph.replace('<w:p>', `<w:p w14:paraId="1A2B3C4D" w14:textId="${textId}">`);
    const { stats, listed } = await compared('header',
      await build('header', identified(ONE, '77777777'), OLDER), await build('header', identified(TWO, '5E6F7A8B'), NEWER));
    expect(stats).toMatchObject({ insertions: 1, deletions: 1 });
    expect(listed).toEqual([]);
  });

  /** `buffer` with another relationship id on its one header or footer reference. */
  async function renumbered(buffer: Buffer): Promise<Buffer> {
    const archive = await DocxArchive.load(buffer);
    for (const path of ['word/document.xml', 'word/_rels/document.xml.rels']) {
      archive.setFile(path, (await archive.getFile(path))!.replace(/rId(?:Header|Footer)/u, 'rIdRenumbered'));
    }
    return archive.save();
  }

  // The save gave the header's relationship a new id: the unchanged header is
  // then accepted as the same one only while its slot is known to differ.
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  test('an unchanged header whose relationship was renumbered is neither refused nor listed', async () => {
    const { stats, listed } = await compared('header', await build('header', ONE, OLDER),
      await renumbered(await build('header', ONE.replace('<w:r>', '<w:r w:rsidR="00A1B2C3">'), NEWER)));
    expect(stats).toMatchObject({ insertions: 0, deletions: 0 });
    expect(listed).toEqual([]);
  });

  /** `buffer` with the package file `path` holding `content`. */
  async function withFile(buffer: Buffer, path: string, content: string): Promise<Buffer> {
    const archive = await DocxArchive.load(buffer);
    archive.setFile(path, content);
    return archive.save();
  }

  // Real documents saved years apart: the text of a header is the same, while
  // its list and parts elsewhere in the package are not.
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  test('an unchanged header is not listed because another part of the package changed', async () => {
    const [original, revised] = await Promise.all([[OLDER, 'one'], [NEWER, 'two']].map(async ([root, data]) =>
      withFile(await build('header', ONE, root as Root), 'customXml/item1.xml', `<data>${data as string}</data>`)));
    const { stats, listed } = await compared('header', original!, revised!);
    expect(stats).toMatchObject({ insertions: 0, deletions: 0 });
    expect(listed).toEqual([]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.22
  test('a header whose link leads elsewhere is still listed', async () => {
    const link = `<w:p><w:hyperlink xmlns:r="${R_NS}" r:id="rIdLink"><w:r><w:t>Terms</w:t></w:r></w:hyperlink></w:p>`;
    const [original, revised] = await Promise.all([[OLDER, 'one'], [NEWER, 'two']].map(async ([root, page]) =>
      withFile(await build('header', link, root as Root), 'word/_rels/header1.xml.rels',
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        `<Relationship Id="rIdLink" Type="${R_NS}/hyperlink" Target="https://example.com/${page as string}" TargetMode="External"/></Relationships>`)));
    const { listed } = await compared('header', original!, revised!);
    expect(listed).toEqual([{ scope: 'header', kind: 'changed', sectionIndex: 0, role: 'default',
      linkAddresses: [{ text: 'Terms', original: 'https://example.com/one', revised: 'https://example.com/two' }] }]);
  });

  describe('ids Word writes on save', () => {
    const SESSIONS = ['00A10001', '00B20002'] as const;
    const STAMPS: ReadonlyArray<{ on: string; stamp: (content: string, session: string) => string }> = [
      {
        on: 'a paragraph',
        stamp: (content, session) => content.replaceAll('<w:p>', `<w:p w:rsidR="${session}" w:rsidRDefault="${session}" w:rsidP="${session}">`),
      },
      { on: 'a run', stamp: (content, session) => content.replaceAll('<w:r>', `<w:r w:rsidR="${session}" w:rsidRPr="${session}">`) },
      { on: 'a table row', stamp: (content, session) => content.replaceAll('<w:tr>', `<w:tr w:rsidR="${session}" w:rsidTr="${session}">`) },
    ];
    const STORY = ONE + table(['Company', 'Acme one']) + textBox('Box');
    const EDITED = TWO + table(['Company', 'Acme two']) + textBox('Box');
    for (const kind of ['header', 'footer'] as const) {
      for (const { on, stamp } of STAMPS) {
        for (const [direction, before, after] of [['later', ...SESSIONS], ['earlier', SESSIONS[1], SESSIONS[0]]] as const) {
          // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
          // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
          test(`${kind}: an edit is tracked when ${on} has the rsids of ${direction === 'later' ? 'a later' : 'an earlier'} session`, async () => {
            const original = await build(kind, stamp(STORY, before), OLDER);
            const { stats, listed } = await compared(kind, original, await build(kind, stamp(EDITED, after), OLDER));
            expect(stats).toMatchObject({ insertions: 2, deletions: 2 });
            expect(listed).toEqual([]);

            const resaved = await compared(kind, original, await build(kind, stamp(STORY, after), OLDER));
            expect(resaved.stats).toMatchObject({ insertions: 0, deletions: 0 });
            expect(resaved.listed).toEqual([]);
          });
        }
      }

      // One save writes all of these at once.
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
      test(`${kind}: an edit is tracked when the save also rewrote the list, the ids and the reference`, async () => {
        const saved = (content: string, session: string, textId: string): string => {
          let paragraphs = 0;
          return STAMPS.reduce((stamped, { stamp }) => stamp(stamped, session), content)
            .replaceAll('<w:p ', () => `<w:p w14:paraId="1A2B3C${String(paragraphs += 1).padStart(2, '0')}" w14:textId="${textId}" `);
        };
        const original = await build(kind, saved(STORY, SESSIONS[0], '77777777'), OLDER);
        const save = async (content: string): Promise<Buffer> =>
          renumbered(await build(kind, saved(content, SESSIONS[1], '5E6F7A8B'), NEWER));
        const { stats, listed, xml } = await compared(kind, original, await save(EDITED));
        expect(stats).toMatchObject({ insertions: 2, deletions: 2 });
        expect(listed).toEqual([]);
        expect(ignorableOf(xml)).toBe(NEWER.ignorable);

        const resaved = await compared(kind, original, await save(STORY));
        expect(resaved.stats).toMatchObject({ insertions: 0, deletions: 0 });
        expect(resaved.listed).toEqual([]);
      });
    }

    // Only WordprocessingML's own rsids are save ids.
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    test('an attribute of another namespace whose name starts with rsid still counts', async () => {
      const marked = (value: string): Promise<Buffer> =>
        build('header', ONE.replace('<w:r>', `<w:r x:rsidR="${value}">`), { declared: { x: EXTENSION }, ignorable: 'x' });
      const { listed } = await compared('header', await marked('1'), await marked('2'));
      expect(listed).toEqual([{ scope: 'header', kind: 'changed', sectionIndex: 0, role: 'default' }]);
    });
  });

  const USED: ReadonlyArray<{ name: string; before: string; after: string; original: Root; revised: Root }> = [
    {
      name: 'a run property of the edited text uses',
      before: '<w:p><w:r><w:rPr><w14:glow w14:rad="63500"/></w:rPr><w:t>Draft one</w:t></w:r></w:p>',
      after: TWO,
      original: { declared: WORD, ignorable: 'w14 w15' },
      revised: { declared: WORD, ignorable: 'w15' },
    },
    {
      name: 'only a paragraph id uses',
      before: ONE.replace('<w:p>', '<w:p w14:paraId="1A2B3C4D">'),
      after: TWO.replace('<w:p>', '<w:p w14:paraId="1A2B3C4D">'),
      original: { declared: WORD, ignorable: 'w14 w15' },
      revised: { declared: WORD, ignorable: 'w15' },
    },
    {
      name: 'only the revised part uses',
      before: ONE,
      after: TWO.replace('<w:r>', '<w:r x:mark="1">'),
      original: { declared: { x: EXTENSION }, ignorable: 'x' },
      revised: { declared: { x: EXTENSION } },
    },
    {
      name: 'the part uses, listed under a prefix bound elsewhere in the original',
      before: ONE.replace('<w:r>', '<w:r y:mark="1">'),
      after: TWO.replace('<w:r>', '<w:r y:mark="1">'),
      original: { declared: { x: OTHER_EXTENSION, y: EXTENSION }, ignorable: 'y' },
      revised: { declared: { x: EXTENSION, y: EXTENSION }, ignorable: 'x' },
    },
  ];
  for (const { name, before, after, original, revised } of USED) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    test(`the part is still listed when the lists differ for a namespace ${name}`, async () => {
      for (const kind of ['header', 'footer'] as const) {
        const revisedPackage = await build(kind, after, revised);
        const result = await compareDocuments(await build(kind, before, original), revisedPackage, COMPARE_OPTIONS);
        expect(result.unrepresentedChanges).toEqual([{ scope: kind, kind: 'changed', sectionIndex: 0, role: 'default',
          wording: { original: 'Draft one', revised: 'Draft two' } }]);
        expect(paragraphsOf(await partOf(result.document, kind))).toEqual(paragraphsOf(await partOf(revisedPackage, kind)));
      }
    });
  }

  describe('a prefix the original names that the revised root does not declare', () => {
    const { wps: _wps, ...withoutShapes } = NEWER.declared;
    const revised = (): Promise<Buffer> => build('header', TWO, { ...NEWER, declared: withoutShapes });

    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    test('the comparison is refused rather than published with an undeclared prefix', async () => {
      await expect(compareDocuments(await build('header', ONE + textBox('Box'), OLDER), await revised(), COMPARE_OPTIONS))
        .rejects.toThrow(UnsupportedTextBoxRevisionError);
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    test('the box is tracked when its own markup declares the prefix', async () => {
      const box = textBox('Box', ` xmlns:wps="${DRAWING.wps}"`);
      const { listed, stats } = await compared('header', await build('header', ONE + box, OLDER), await revised());
      expect(listed).toEqual([]);
      expect(stats).not.toMatchObject({ deletions: 0 });
    });
  });

  describe('across sections', () => {
    /**
     * Two sections. The second shows its own header part under its own root,
     * names the first one's, or with `inherits` names none and shows the first's.
     */
    const twoSections = async (stories: ReadonlyArray<readonly [content: string, root: Root]>, inherits = false): Promise<Buffer> => {
      const archive = await DocxArchive.load(await build('header', ...stories[0]!));
      const reference = '<w:headerReference w:type="default" r:id="rIdHeader"/>';
      const second = stories[1];
      archive.setDocumentXml((await archive.getDocumentXml())
        .replace('<w:body>', `<w:body><w:p><w:pPr><w:sectPr>${reference}</w:sectPr></w:pPr></w:p>`)
        .replace(`<w:sectPr>${reference}</w:sectPr></w:body>`, `<w:sectPr>${inherits ? '' : second ? reference.replace('rIdHeader', 'rIdSecond') : reference}</w:sectPr></w:body>`));
      if (second) {
        archive.setFile('word/header2.xml', await partOf(await build('header', ...second), 'header'));
        archive.setFile('word/_rels/document.xml.rels', (await archive.getFile('word/_rels/document.xml.rels'))!
          .replace('</Relationships>', `<Relationship Id="rIdSecond" Type="${R_NS}/header" Target="header2.xml"/></Relationships>`));
      }
      return archive.save();
    };

    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    test('an unchanged header is not reported as deleted and inserted across an added break', async () => {
      const agreeing = await compared('header', await build('header', ONE, NEWER), await twoSections([[ONE, NEWER]]));
      const { stats, listed, xml } = await compared('header', await build('header', ONE, OLDER), await twoSections([[ONE, NEWER]]));
      expect(listed).toEqual([]);
      expect(stats).toEqual(agreeing.stats);
      expect(parseXml(xml).getElementsByTagNameNS(OOXML.W_NS, 'ins').length).toBe(0);
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    test('an edited header with a new text id is tracked across an added break', async () => {
      const { listed, xml } = await compared('header',
        await build('header', ONE.replace('<w:p>', '<w:p w14:textId="77777777">'), OLDER),
        await twoSections([[TWO.replace('<w:p>', '<w:p w14:textId="5E6F7A8B">'), NEWER]]));
      expect(parseXml(xml).getElementsByTagNameNS(OOXML.W_NS, 'delText').item(0)?.textContent).toBe('one');
      expect(listed).toEqual([]);
    });

    /** The changes reported, and what each header part reads as after Reject All and Accept All. */
    const outcome = async (original: Buffer, revised: Buffer): Promise<{ stats: unknown; listed: UnrepresentedChange[]; read: string[][][] }> => {
      const { document, stats, unrepresentedChanges } = await compareDocuments(original, revised, COMPARE_OPTIONS);
      const archive = await DocxArchive.load(document);
      const parts = await Promise.all(['word/header1.xml', 'word/header2.xml'].map(async (path) => (await archive.getFile(path))!));
      return {
        stats,
        listed: unrepresentedChanges ?? [],
        read: parts.map((xml) => [paragraphsOf(rejectAllChanges(xml)), paragraphsOf(acceptAllChanges(xml))]),
      };
    };
    const [DRAFT_ONE, DRAFT_TWO] = [['Draft one'], ['Draft two']];

    // The comparison gives the original's second section a copy of the header
    // it inherits. The copy has the aligned list too, and is known to for the
    // same reason as the part it was copied from.
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    test('an inherited header the revision repeats in a part of its own is neither refused nor listed', async () => {
      const original = await twoSections([[ONE, OLDER]], true);
      const { stats, listed, read } = await outcome(original, await twoSections([[ONE, NEWER], [ONE, NEWER]]));
      expect(stats).toMatchObject({ insertions: 0, deletions: 0 });
      expect(listed).toEqual([]);
      expect(read).toEqual([[DRAFT_ONE, DRAFT_ONE], [DRAFT_ONE, DRAFT_ONE]]);
    });

    // The revision ends the second section with a break of its own and gives
    // the new last section a footer but no header. Reject All removes that
    // break, and with it the reference to the second header, so the section
    // shows the first one's. The inputs show the same header there, but the
    // loss has to be reported.
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
    test('an unchanged header that Reject All does not bring back is listed', async () => {
      const footer = (id: string): string => `<w:footerReference w:type="default" r:id="${id}"/>`;
      const withFooters = async (root: Root, body: (xml: string) => string): Promise<Buffer> => {
        const archive = await DocxArchive.load(await twoSections([[ONE, root], [paragraphWithText('Schedule'), root]]));
        for (const [number, content] of [['1', paragraphWithText('Foot')], ['2', '<w:p/>']] as const) {
          archive.setFile(`word/footer${number}.xml`, await partOf(await build('footer', content, root), 'footer'));
          archive.setFile('word/_rels/document.xml.rels', (await archive.getFile('word/_rels/document.xml.rels'))!
            .replace('</Relationships>', `<Relationship Id="rIdFoot${number}" Type="${R_NS}/footer" Target="footer${number}.xml"/></Relationships>`));
        }
        archive.setDocumentXml(body((await archive.getDocumentXml()).replace('</w:sectPr>', `${footer('rIdFoot1')}</w:sectPr>`)));
        return archive.save();
      };
      const original = await withFooters(OLDER, (xml) => xml);
      const revised = await withFooters(NEWER, (xml) => xml.replace(/(<w:sectPr>(?:(?!<w:sectPr>).)*rIdSecond.*?<\/w:sectPr>)<\/w:body>/u,
        `<w:p><w:pPr>$1</w:pPr></w:p>${paragraphWithText('Annex')}<w:sectPr>${footer('rIdFoot2')}</w:sectPr></w:body>`));
      expect((await (await DocxArchive.load(revised)).getDocumentXml()).match(/<w:sectPr>/gu)).toHaveLength(3);
      const { listed } = await outcome(original, revised);
      expect(listed).toContainEqual({ scope: 'header', kind: 'changed', sectionIndex: 1, role: 'default',
        wording: { original: 'Schedule', revised: 'Draft one' } });
    });

    // The default header differs in a way the redline cannot show, so it is
    // listed. The first-page header of the same section only has another list.
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.6
    test('an unchanged header is not listed because another one of its section is', async () => {
      const oneSection = async (mark: string, root: Root): Promise<Buffer> => {
        const marked = { ...root, declared: { ...root.declared, x: EXTENSION } };
        const archive = await DocxArchive.load(await twoSections([
          [ONE.replace('<w:r>', `<w:r x:mark="${mark}">`), marked], [paragraphWithText('Cover'), root]]));
        archive.setDocumentXml((await archive.getDocumentXml())
          .replace(/<w:p><w:pPr><w:sectPr>.*?<\/w:sectPr><\/w:pPr><\/w:p>/u, '')
          .replace(/<w:sectPr>.*?<\/w:sectPr>/u, '<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/>' +
            '<w:headerReference w:type="first" r:id="rIdSecond"/><w:titlePg/></w:sectPr>'));
        return archive.save();
      };
      const { listed } = await outcome(await oneSection('1', OLDER), await oneSection('2', NEWER));
      expect(listed).toEqual([{ scope: 'header', kind: 'changed', sectionIndex: 0, role: 'default' }]);
    });

    // One original part can hold only one list, so it takes the first one's.
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    test('of two parts with different lists that replace one header, the first is tracked and the second listed', async () => {
      const original = await twoSections([[ONE, OLDER]], true);
      const { stats, listed, read } = await outcome(original,
        await twoSections([[TWO, NEWER], [TWO, { ...NEWER, ignorable: 'w14 wp14 w15' }]]));
      expect(stats).toMatchObject({ insertions: 1, deletions: 1 });
      // Added: the original's second section names no header of its own.
      expect(listed).toEqual([{ scope: 'header', kind: 'added', sectionIndex: 1, role: 'default',
        wording: { original: 'Draft one', revised: 'Draft two' } }]);
      expect(read).toEqual([[DRAFT_ONE, DRAFT_TWO], [DRAFT_TWO, DRAFT_TWO]]);
    });
  });
});

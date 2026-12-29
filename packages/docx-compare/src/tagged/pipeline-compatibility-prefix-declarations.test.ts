/**
 * A markup-compatibility attribute names namespaces by prefix: an
 * `mc:Choice`'s `Requires`, and `mc:Ignorable`, `mc:ProcessContent` and
 * `mc:MustUnderstand`. Each prefix must be bound where the attribute stands
 * (Part 3 §7.2 to §7.4; §7.6 holds `Requires` to the same rules). The redline is written under the revised
 * part's root, so content carried from the original, such as a deleted text
 * box, must bring the bindings its lists name: Word reports a redline whose
 * `Requires` names an unbound prefix as unreadable.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5
 * @see https://github.com/UseJunior/safe-docx/issues/1994
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { compareDocuments } from '../index.js';
import { MC_NAMESPACE } from '../markupCompatibility.js';
import {
  declareNamedPrefixes,
  elementsOf,
  isPrefixListAttribute,
  prefixListTokens,
  rememberNamedPrefixes,
} from './compatibilityAttributes.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import {
  buildDocxFromBodyXml,
  buildDocxWithDefaultStoryXml,
  buildDocxWithNoteXml,
} from '../testing/ooxml-fixtures.js';

const W_NS = OOXML.W_NS;
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
const WPS_NS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const DRAWING = {
  v: 'urn:schemas-microsoft-com:vml',
  o: 'urn:schemas-microsoft-com:office:office',
  wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
} as const;
const EXTENSION = 'urn:example:extension';
const OTHER_EXTENSION = 'urn:example:other-extension';
const COMPARE_OPTIONS = { author: 'Comparison', date: new Date('2026-12-28T00:00:00Z') };

const paragraph = (content: string): string => `<w:p>${content}</w:p>`;
const run = (text: string): string => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const story = (text: string): string => `<w:txbxContent>${paragraph(run(text))}</w:txbxContent>`;

/**
 * Word's own inline text box, as a run: DrawingML in an `mc:Choice` that
 * requires `wps`, the same box in VML in the `mc:Fallback`. `choice` is raw
 * XML for further attributes of the `mc:Choice`.
 */
function textBox(text: string, choice = ''): string {
  return (
    `<w:r><mc:AlternateContent><mc:Choice Requires="wps"${choice}>` +
    `<w:drawing><wp:inline><wp:extent cx="2540000" cy="635000"/><wp:docPr id="1" name="Text Box 1"/>` +
    `<wp:cNvGraphicFramePr/><a:graphic><a:graphicData uri="${WPS_NS}">` +
    `<wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2540000" cy="635000"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr><wps:txbx>${story(text)}</wps:txbx><wps:bodyPr/></wps:wsp>` +
    `</a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice>` +
    `<mc:Fallback><w:pict><v:shape id="box1" o:spid="_x0000_s1026" type="#_x0000_t202" style="width:200pt;height:50pt">` +
    `<v:textbox>${story(text)}</v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`
  );
}

const HEADING = paragraph(run('The parties agree as follows.'));
const WITH_BOX = HEADING + paragraph(textBox('Boxed notice') + run('Notice block'));
const WITHOUT_BOX = HEADING + paragraph(run('Notice block'));
const CLOSING = paragraph(run('Signed by both parties on the date above.'));

/** A run offering two readings of its text, the first to a reader that understands the namespace `x` names. */
const alternate = (text: string): string =>
  `<w:r><mc:AlternateContent><mc:Choice Requires="x"><w:t>${text} choice</w:t></mc:Choice>` +
  `<mc:Fallback><w:t>${text} fallback</w:t></mc:Fallback></mc:AlternateContent></w:r>`;

const declarations = (bindings: Readonly<Record<string, string>>): string =>
  Object.entries(bindings).map(([prefix, uri]) => ` xmlns:${prefix}="${uri}"`).join('');

/** A document whose root declares `w`, `w14`, `mc` and `bindings`. */
const documentOf = (body: string, bindings: Readonly<Record<string, string>> = {}): Promise<Buffer> =>
  buildDocxFromBodyXml(body, [], { namespaces: bindings });

/** A document whose root declares exactly `bindings` beside `w`, with no `mc:Ignorable`. */
async function documentWithRoot(body: string, bindings: Readonly<Record<string, string>>): Promise<Buffer> {
  const archive = await DocxArchive.load(await buildDocxFromBodyXml(body));
  archive.setDocumentXml(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:document xmlns:w="${W_NS}"${declarations(bindings)}><w:body>${body}<w:sectPr/></w:body></w:document>`,
  );
  return archive.save();
}

interface NamedPrefix {
  /** The element holding the list, and the attribute: `mc:Choice@Requires`. */
  list: string;
  prefix: string;
  /** The namespace the prefix is bound to where the list stands; null when unbound. */
  namespace: string | null;
  /** Whether the list stands in content the redline tracks as deleted. */
  deleted: boolean;
}

const isDeleted = (element: Element): boolean => {
  for (let node = element.parentNode; node?.nodeType === 1; node = node.parentNode) {
    const ancestor = node as Element;
    if (ancestor.namespaceURI === W_NS && ['del', 'moveFrom'].includes(ancestor.localName)) return true;
  }
  return false;
};

/** Every prefix a markup-compatibility list below the part's root names, as bound in the part. */
function namedPrefixes(xml: string): NamedPrefix[] {
  const root = parseXml(xml).documentElement!;
  return elementsOf(root).filter((element) => element !== root).flatMap((element) =>
    Array.from(element.attributes)
      .filter((attribute) => isPrefixListAttribute(element, attribute))
      .flatMap((attribute) => prefixListTokens(attribute.value).map((token) => {
        const prefix = token.split(':')[0]!;
        return {
          list: `${element.tagName}@${attribute.name}`,
          prefix,
          namespace: element.lookupNamespaceURI(prefix),
          deleted: isDeleted(element),
        };
      })));
}

/** The elements below the root that declare `prefix`. */
function declaring(xml: string, prefix: string): string[] {
  const root = parseXml(xml).documentElement!;
  return elementsOf(root)
    .filter((element) => element !== root && element.hasAttributeNS(XMLNS_NS, prefix))
    .map((element) => element.tagName);
}

async function partOf(buffer: Buffer, path = 'word/document.xml'): Promise<string> {
  return (await (await DocxArchive.load(buffer)).getFile(path))!;
}

async function redline(original: Buffer, revised: Buffer, path = 'word/document.xml'): Promise<string> {
  return partOf((await compareDocuments(original, revised, COMPARE_OPTIONS)).document, path);
}

/** The text a part shows, text boxes included. */
const shownText = (xml: string): string =>
  Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, 't')).map((text) => text.textContent ?? '').join('|');

describe('prefixes named by markup-compatibility lists in a redline (#1994)', () => {
  describe('a text box deleted from the body', () => {
    const cases: ReadonlyArray<{ name: string; revised: () => Promise<Buffer> }> = [
      { name: 'the revised root declares only w', revised: () => documentWithRoot(WITHOUT_BOX, {}) },
      { name: 'the revised root does not declare wps', revised: () => documentOf(WITHOUT_BOX) },
      {
        name: 'the revised root binds wps to another namespace',
        revised: () => documentOf(WITHOUT_BOX, { wps: OTHER_EXTENSION }),
      },
    ];
    for (const { name, revised } of cases) {
      test(`${name}: Requires names wps as the original bound it`, async () => {
        const original = await documentOf(WITH_BOX, { ...DRAWING, wps: WPS_NS });
        const revisedBuffer = await revised();
        const xml = await redline(original, revisedBuffer);

        expect(namedPrefixes(xml)).toEqual([
          { list: 'mc:Choice@Requires', prefix: 'wps', namespace: WPS_NS, deleted: true },
        ]);
        expect(shownText(rejectAllChanges(xml))).toBe(shownText(await partOf(original)));
        expect(shownText(acceptAllChanges(xml))).toBe(shownText(await partOf(revisedBuffer)));
      });
    }

    test('the revised root declares wps alike: no declaration is added', async () => {
      const original = await documentOf(WITH_BOX, { ...DRAWING, wps: WPS_NS });
      const xml = await redline(original, await documentOf(WITHOUT_BOX, { wps: WPS_NS }));

      expect(namedPrefixes(xml)).toEqual([
        { list: 'mc:Choice@Requires', prefix: 'wps', namespace: WPS_NS, deleted: true },
      ]);
      expect(declaring(xml, 'wps')).toEqual([]);
    });

    test('the original declares wps on the text box itself: the declaration is not repeated', async () => {
      const local = WITH_BOX.replace('<mc:AlternateContent>', `<mc:AlternateContent xmlns:wps="${WPS_NS}">`);
      const xml = await redline(await documentOf(local, DRAWING), await documentOf(WITHOUT_BOX));

      expect(namedPrefixes(xml)).toEqual([
        { list: 'mc:Choice@Requires', prefix: 'wps', namespace: WPS_NS, deleted: true },
      ]);
      expect(declaring(xml, 'wps')).toEqual(['mc:AlternateContent']);
    });

    test('the original declares wps on the body, above the deleted content', async () => {
      const original = await DocxArchive.load(await documentOf(WITH_BOX, DRAWING));
      original.setDocumentXml((await original.getDocumentXml()).replace('<w:body>', `<w:body xmlns:wps="${WPS_NS}">`));
      const xml = await redline(await original.save(), await documentOf(WITHOUT_BOX));

      expect(namedPrefixes(xml)).toEqual([
        { list: 'mc:Choice@Requires', prefix: 'wps', namespace: WPS_NS, deleted: true },
      ]);
    });
  });

  test('every list of a deleted element keeps its bindings: Ignorable, ProcessContent, MustUnderstand', async () => {
    const lists = ' mc:Ignorable="x y" mc:ProcessContent="x:keep y:*" mc:MustUnderstand="wps"';
    const original = await documentOf(
      HEADING + paragraph(textBox('Boxed notice', lists) + run('Notice block')),
      { ...DRAWING, wps: WPS_NS, x: EXTENSION, y: OTHER_EXTENSION },
    );
    const xml = await redline(original, await documentOf(WITHOUT_BOX, { y: EXTENSION }));

    expect(namedPrefixes(xml)).toEqual([
      { list: 'mc:Choice@Requires', prefix: 'wps', namespace: WPS_NS, deleted: true },
      { list: 'mc:Choice@mc:Ignorable', prefix: 'x', namespace: EXTENSION, deleted: true },
      { list: 'mc:Choice@mc:Ignorable', prefix: 'y', namespace: OTHER_EXTENSION, deleted: true },
      { list: 'mc:Choice@mc:ProcessContent', prefix: 'x', namespace: EXTENSION, deleted: true },
      { list: 'mc:Choice@mc:ProcessContent', prefix: 'y', namespace: OTHER_EXTENSION, deleted: true },
      { list: 'mc:Choice@mc:MustUnderstand', prefix: 'wps', namespace: WPS_NS, deleted: true },
    ]);
  });

  test('each document binds the prefix to another namespace: each copy keeps its own', async () => {
    // The deleted paragraph names `x` as the original bound it, and the
    // inserted paragraph as the revised document does.
    const original = await documentOf(HEADING + paragraph(alternate('Old') + run('Notice block')) + CLOSING, { x: EXTENSION });
    const revised = await documentOf(
      HEADING + CLOSING + paragraph(run('Schedule of fees follows.') + alternate('New')),
      { x: OTHER_EXTENSION },
    );

    expect(namedPrefixes(await redline(original, revised))).toEqual([
      { list: 'mc:Choice@Requires', prefix: 'x', namespace: EXTENSION, deleted: true },
      { list: 'mc:Choice@Requires', prefix: 'x', namespace: OTHER_EXTENSION, deleted: false },
    ]);
  });

  describe('other ways original content reaches the redline', () => {
    const cell = (content: string): string => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
    const table = (rows: readonly string[]): string =>
      `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>` +
      rows.map((row) => `<w:tr>${cell(row)}</w:tr>`).join('') + `</w:tbl>`;
    /** The text box with `inner` after the text of its story, in both stored copies. */
    const boxHolding = (inner: string): string =>
      textBox('Boxed notice').replaceAll(run('Boxed notice'), run('Boxed notice') + inner);
    const DELETED = { list: 'mc:Choice@Requires', prefix: 'x', namespace: EXTENSION, deleted: true };

    const cases: ReadonlyArray<{
      name: string;
      original: string;
      revised: string;
      /** The lists the redline holds below its root, beside those of a kept text box. */
      expected: readonly NamedPrefix[];
    }> = [
      {
        name: 'a run deleted from a paragraph that stays',
        original: HEADING + paragraph(run('Fees are due ') + alternate('Old') + run(' within thirty days.')),
        revised: HEADING + paragraph(run('Fees are due within sixty days.')),
        expected: [DELETED],
      },
      {
        name: 'a deleted table row',
        original: HEADING + table([paragraph(run('Row one')), paragraph(alternate('Old') + run('Row two'))]) + CLOSING,
        revised: HEADING + table([paragraph(run('Row one'))]) + CLOSING,
        expected: [DELETED],
      },
      {
        name: 'a run deleted from the story of a text box that stays, in both stored copies',
        original: HEADING + paragraph(boxHolding(alternate('Old')) + run('Notice block')),
        revised: HEADING + paragraph(boxHolding('') + run('Notice block')),
        expected: [DELETED, DELETED],
      },
    ];
    for (const { name, original, revised, expected } of cases) {
      for (const [binding, revisedRoot] of [
        ['does not declare the prefix', {}],
        ['binds the prefix to another namespace', { x: OTHER_EXTENSION }],
      ] as const) {
        test(`${name}: the revised root ${binding}`, async () => {
          const xml = await redline(
            await documentOf(original, { ...DRAWING, wps: WPS_NS, x: EXTENSION }),
            await documentOf(revised, { ...DRAWING, wps: WPS_NS, ...revisedRoot }),
          );

          expect(namedPrefixes(xml).filter(({ prefix }) => prefix === 'x')).toEqual(expected);
        });
      }
    }
  });

  test('a moved paragraph names the prefix as each document bound it, where it left and where it arrived', async () => {
    const LONG = 'This entire paragraph of the agreement moves to another place in the document without any change';
    const moved = paragraph(run(LONG) + alternate('Old'));
    const xml = await redline(
      await documentOf(HEADING + moved + CLOSING + paragraph(run('Closing words.')), { x: EXTENSION }),
      await documentOf(HEADING + CLOSING + paragraph(run('Closing words.')) + moved, { x: OTHER_EXTENSION }),
    );

    expect(parseXml(xml).getElementsByTagNameNS(W_NS, 'moveFrom').length).toBeGreaterThan(0);
    expect(namedPrefixes(xml)).toEqual([
      { list: 'mc:Choice@Requires', prefix: 'x', namespace: EXTENSION, deleted: true },
      { list: 'mc:Choice@Requires', prefix: 'x', namespace: OTHER_EXTENSION, deleted: false },
    ]);
  });

  test('a prefix that neither document binds gets no declaration: there is no binding to carry', async () => {
    const original = await documentOf(HEADING + paragraph(alternate('Old') + run('Notice block')) + CLOSING);
    const xml = await redline(original, await documentOf(HEADING + CLOSING));

    expect(namedPrefixes(xml)).toEqual([
      { list: 'mc:Choice@Requires', prefix: 'x', namespace: null, deleted: true },
    ]);
  });

  test('an inserted text box needs no declaration: the revised root binds its prefixes', async () => {
    const revised = await documentOf(WITH_BOX, { ...DRAWING, wps: WPS_NS });
    const xml = await redline(await documentOf(WITHOUT_BOX), revised);

    expect(namedPrefixes(xml)).toEqual([
      { list: 'mc:Choice@Requires', prefix: 'wps', namespace: WPS_NS, deleted: false },
    ]);
    expect(declaring(xml, 'wps')).toEqual([]);
  });

  for (const kind of ['header', 'footer'] as const) {
    // The revised main document does not declare wps either: see the pull request for the case where it does.
    test(`a text box deleted from a ${kind}: neither the revised ${kind} nor the revised document declares wps`, async () => {
      const original = await buildDocxWithDefaultStoryXml(
        HEADING, kind, paragraph(textBox('Boxed notice') + run('Notice block')),
        declarations({ mc: MC_NAMESPACE, ...DRAWING, wps: WPS_NS }),
      );
      const revised = await buildDocxWithDefaultStoryXml(HEADING, kind, paragraph(run('Notice block')));
      const xml = await redline(original, revised, `word/${kind}1.xml`);

      expect(namedPrefixes(xml)).toEqual([
        { list: 'mc:Choice@Requires', prefix: 'wps', namespace: WPS_NS, deleted: true },
      ]);
    });
  }

  for (const kind of ['footnote', 'endnote'] as const) {
    test(`a text box deleted from a ${kind} that stays: the revised notes root does not declare wps`, async () => {
      const original = await buildDocxWithNoteXml(
        HEADING, kind, paragraph(textBox('Boxed notice') + run('Notice block')), [],
        { mc: MC_NAMESPACE, ...DRAWING, wps: WPS_NS },
      );
      const revised = await buildDocxWithNoteXml(HEADING, kind, paragraph(run('Notice block')));
      const xml = await redline(original, revised, `word/${kind}s.xml`);

      expect(namedPrefixes(xml)).toEqual([
        { list: 'mc:Choice@Requires', prefix: 'wps', namespace: WPS_NS, deleted: true },
      ]);
    });
  }
});

describe('remembering and declaring the prefixes of a copy (#1994)', () => {
  const SOURCE =
    `<w:document xmlns:w="${W_NS}" xmlns:mc="${MC_NAMESPACE}" xmlns:x="${EXTENSION}">` +
    `<w:body><w:p><w:r><mc:AlternateContent><mc:Choice Requires="x"><w:t>Choice</w:t></mc:Choice>` +
    `<mc:Fallback><w:t>Fallback</w:t></mc:Fallback></mc:AlternateContent></w:r></w:p></w:body></w:document>`;
  const paragraphOf = (xml: string): Element =>
    parseXml(xml).getElementsByTagNameNS(W_NS, 'p').item(0) as Element;
  /** A root binding `x` as given, to place a copy under. */
  const rootBinding = (namespace?: string): Element =>
    parseXml(`<w:body xmlns:w="${W_NS}"${namespace ? ` xmlns:x="${namespace}"` : ''}/>`).documentElement!;
  const choiceIn = (root: Element): Element => root.getElementsByTagNameNS(MC_NAMESPACE, 'Choice').item(0) as Element;

  /** Copy `source`, remember its prefixes, place the copy under `root` and declare them. */
  function placed(source: Element, root: Element, copy = source.cloneNode(true) as Element): Element {
    rememberNamedPrefixes(source, copy);
    root.appendChild(copy);
    declareNamedPrefixes(root);
    return choiceIn(root);
  }

  test('a copy placed under a root that does not bind the prefix declares it where the list stands', () => {
    const choice = placed(paragraphOf(SOURCE), rootBinding());

    expect(choice.getAttributeNS(XMLNS_NS, 'x')).toBe(EXTENSION);
  });

  test('a copy placed under a root that binds the prefix alike gets no declaration', () => {
    const choice = placed(paragraphOf(SOURCE), rootBinding(EXTENSION));

    expect(choice.lookupNamespaceURI('x')).toBe(EXTENSION);
    expect(choice.hasAttributeNS(XMLNS_NS, 'x')).toBe(false);
  });

  test('a copy of a copy keeps the bindings of the first source', () => {
    const source = paragraphOf(SOURCE);
    const first = source.cloneNode(true) as Element;
    rememberNamedPrefixes(source, first);
    // The first copy stands nowhere, so it resolves no prefix by itself.
    const choice = placed(first, rootBinding(OTHER_EXTENSION));

    expect(choice.getAttributeNS(XMLNS_NS, 'x')).toBe(EXTENSION);
  });

  test('a copy that left a list holder out is not paired with its source', () => {
    const source = paragraphOf(SOURCE.replace('</w:r></w:p>', `</w:r>${alternate('Second')}</w:p>`));
    const copy = source.cloneNode(true) as Element;
    const dropped = copy.getElementsByTagNameNS(MC_NAMESPACE, 'AlternateContent').item(0)!;
    dropped.parentNode!.removeChild(dropped);
    const choice = placed(source, rootBinding(), copy);

    expect(choice.hasAttributeNS(XMLNS_NS, 'x')).toBe(false);
  });

  test('the xml prefix is never declared, even when the source declares it', () => {
    // A DOM lookup finds the xml prefix only when a document declares it,
    // so the source declares it: the copy must still not repeat it.
    const source = SOURCE
      .replace('Requires="x"', 'Requires="x xml"')
      .replace(' xmlns:x=', ' xmlns:xml="http://www.w3.org/XML/1998/namespace" xmlns:x=');
    expect(paragraphOf(source).lookupNamespaceURI('xml')).toBe('http://www.w3.org/XML/1998/namespace');
    const choice = placed(paragraphOf(source), rootBinding());

    expect(choice.getAttributeNS(XMLNS_NS, 'x')).toBe(EXTENSION);
    expect(choice.hasAttributeNS(XMLNS_NS, 'xml')).toBe(false);
  });
});

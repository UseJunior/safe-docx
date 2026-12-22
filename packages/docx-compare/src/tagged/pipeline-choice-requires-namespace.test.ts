/**
 * An `mc:Choice` names the namespaces it requires by prefix, and a reader
 * shows the Choice only when it understands every namespace those prefixes are
 * bound to; otherwise it shows the `mc:Fallback`. Two notes, or two body
 * paragraphs, whose Choice requires a prefix bound to another namespace show
 * different content even though every character of `Requires` is the same.
 * Comparison reads the prefixes as the namespaces they name, wherever they are
 * declared: Reject All shows the original's content, Accept All the
 * revised's, and a prefix spelled differently but bound to the same namespace
 * is no change.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.10
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.14
 * @see https://github.com/UseJunior/safe-docx/issues/1980
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { compareDocuments, comparisonErrorInfo, type CompareStats } from '../index.js';
import { isUnselectedAlternateContentDescendant, MC_NAMESPACE } from '../markupCompatibility.js';
import { buildDocxFromBodyXml, buildDocxWithDefaultStoryXml, buildDocxWithNoteXml } from '../testing/ooxml-fixtures.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const W_NS = OOXML.W_NS;
const COMPARE_OPTIONS = { author: 'Comparison', date: new Date('2026-12-21T00:00:00Z') };
const BODY = '<w:p><w:r><w:t>Body text.</w:t></w:r></w:p>';
const UNRECOGNIZED = 'urn:unrecognized-feature';

/** A paragraph that shows "Choice" when the reader understands every namespace `requires` names, else "Fallback". */
function alternate(bindings: Record<string, string>, requires: string): string {
  const declarations = Object.entries(bindings).map(([prefix, uri]) => ` xmlns:${prefix}="${uri}"`).join('');
  return `<w:p><w:r><mc:AlternateContent xmlns:mc="${MC_NAMESPACE}"${declarations}>` +
    `<mc:Choice Requires="${requires}"><w:t>Choice</w:t></mc:Choice>` +
    '<mc:Fallback><w:t>Fallback</w:t></mc:Fallback></mc:AlternateContent></w:r></w:p>';
}

/** A reader that understands w14 and nothing newer, as Word 2010 does. */
const W14_READER = {
  isChoiceSatisfiable: (_choice: Element, requires: readonly { namespaceURI: string | null }[]) =>
    requires.every(({ namespaceURI }) => namespaceURI === OOXML.W14_NS),
};

/** The text `root` shows a reader that understands w14 and nothing newer. */
const shownText = (root: Element): string =>
  Array.from(root.getElementsByTagNameNS(W_NS, 't'))
    .filter((text) => !isUnselectedAlternateContentDescendant(text, W14_READER))
    .map((text) => text.textContent ?? '')
    .join('');

interface Pair {
  name: string;
  original: string;
  revised: string;
  /** Prefixes declared on each notes part root, as Word declares them. */
  roots?: { original: Record<string, string>; revised: Record<string, string> };
}

/** The Choice requires a prefix bound to another namespace: a reader shows other content. */
const ANOTHER_BINDING: Pair = {
  name: 'the Choice requires a prefix bound to another namespace',
  original: alternate({ feat: OOXML.W14_NS }, 'feat'),
  revised: alternate({ feat: UNRECOGNIZED }, 'feat'),
};

/** The same, with `feat` declared on the notes part root rather than in the note. */
const ANOTHER_ROOT_BINDING: Pair = {
  name: 'the Choice requires a prefix the notes part root binds to another namespace',
  original: alternate({}, 'feat'),
  revised: alternate({}, 'feat'),
  roots: { original: { feat: OOXML.W14_NS }, revised: { feat: UNRECOGNIZED } },
};

/**
 * A prefix bound to nothing names no namespace a reader understands, so the
 * Fallback shows; bound to w14 in the revised note, the Choice shows.
 */
const UNBOUND_THEN_BOUND: Pair = {
  name: 'the Choice requires a prefix bound to nothing, then to w14',
  original: alternate({}, 'feat'),
  revised: alternate({ feat: OOXML.W14_NS }, 'feat'),
};

/** The same namespaces under other prefixes or in another order: a reader shows the same content. */
const SAME_BINDING: readonly Pair[] = [
  {
    name: 'the Choice requires the same namespace under another prefix',
    original: alternate({ feat: OOXML.W14_NS }, 'feat'),
    revised: alternate({ wordml: OOXML.W14_NS }, 'wordml'),
  },
  {
    name: 'the Choice requires the same namespaces in another order',
    original: alternate({ a: OOXML.W14_NS, b: OOXML.W15_NS }, 'a b'),
    revised: alternate({ a: OOXML.W14_NS, b: OOXML.W15_NS }, 'b a'),
  },
];

const KINDS = ['footnote', 'endnote'] as const;
type Kind = (typeof KINDS)[number];

const elements = (root: Document | Element, name: string): Element[] =>
  Array.from(root.getElementsByTagNameNS(W_NS, name));

const REVISIONS = ['ins', 'del', 'moveFrom', 'moveTo', 'rPrChange', 'pPrChange'];
const revisions = (xml: string): string[] =>
  REVISIONS.flatMap((name) => elements(parseXml(xml), name).map(() => name));

function nonZeroStatistics(stats: CompareStats): Record<string, number> {
  return Object.fromEntries(Object.entries(stats).filter(([, value]) => typeof value === 'number' && value !== 0));
}

/** What the note a package's single reference cites shows. */
async function citedNoteText(archive: DocxArchive, kind: Kind, project: (xml: string) => string = (xml) => xml): Promise<string> {
  const references = elements(parseXml(project(await archive.getDocumentXml())), `${kind}Reference`);
  expect(references).toHaveLength(1);
  const id = references[0]!.getAttributeNS(W_NS, 'id');
  const notes = elements(parseXml(project((await archive.getFile(`word/${kind}s.xml`))!)), kind)
    .filter((note) => note.getAttributeNS(W_NS, 'id') === id);
  expect(notes).toHaveLength(1);
  return shownText(notes[0]!);
}

async function compareNotes(kind: Kind, pair: Pair) {
  const original = await buildDocxWithNoteXml(BODY, kind, pair.original, [], pair.roots?.original);
  const revised = await buildDocxWithNoteXml(BODY, kind, pair.revised, [], pair.roots?.revised);
  const result = await compareDocuments(original, revised, COMPARE_OPTIONS);
  return { original, revised, result, archive: await DocxArchive.load(result.document) };
}

async function compareBodies(pair: Pair) {
  const original = await buildDocxFromBodyXml(pair.original);
  const revised = await buildDocxFromBodyXml(pair.revised);
  const result = await compareDocuments(original, revised, COMPARE_OPTIONS);
  return { result, documentXml: await (await DocxArchive.load(result.document)).getDocumentXml() };
}

const bodyText = (xml: string): string => shownText(parseXml(xml).documentElement as Element);

describe('a note whose Choice requires a prefix bound to another namespace is another note', () => {
  for (const kind of KINDS) {
    for (const pair of [ANOTHER_BINDING, ANOTHER_ROOT_BINDING, UNBOUND_THEN_BOUND]) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
      // @conformance ECMA-376 edition 5, Part 1 § 17.11.14
      test(`${kind}: ${pair.name}`, async () => {
        const { original, revised, result, archive } = await compareNotes(kind, pair);
        const notesXml = (await archive.getFile(`word/${kind}s.xml`))!;
        expect([...revisions(await archive.getDocumentXml()), ...revisions(notesXml)]).not.toEqual([]);
        expect(nonZeroStatistics(result.stats)).not.toEqual({});
        const originalText = await citedNoteText(await DocxArchive.load(original), kind);
        const revisedText = await citedNoteText(await DocxArchive.load(revised), kind);
        expect(originalText).not.toBe(revisedText);
        expect(await citedNoteText(archive, kind, rejectAllChanges)).toBe(originalText);
        expect(await citedNoteText(archive, kind, acceptAllChanges)).toBe(revisedText);
      });
    }
  }
});

describe('a note whose Choice requires the same namespaces is the same note', () => {
  for (const kind of KINDS) {
    for (const pair of SAME_BINDING) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
      // @conformance ECMA-376 edition 5, Part 1 § 17.11.14
      test(`${kind}: ${pair.name}`, async () => {
        const { result, archive } = await compareNotes(kind, pair);
        const notesXml = (await archive.getFile(`word/${kind}s.xml`))!;
        expect({
          statistics: nonZeroStatistics(result.stats),
          revisions: [...revisions(await archive.getDocumentXml()), ...revisions(notesXml)],
          listed: result.unrepresentedChanges ?? [],
          references: elements(parseXml(await archive.getDocumentXml()), `${kind}Reference`)
            .map((reference) => reference.getAttributeNS(W_NS, 'id')),
        }).toEqual({ statistics: {}, revisions: [], listed: [], references: ['1'] });
      });
    }
  }
});

describe('a body paragraph whose Choice requires a prefix bound to another namespace', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
  test(ANOTHER_BINDING.name, async () => {
    const { result, documentXml } = await compareBodies(ANOTHER_BINDING);
    expect(nonZeroStatistics(result.stats)).not.toEqual({});
    expect(bodyText(rejectAllChanges(documentXml))).toBe('Choice');
    expect(bodyText(acceptAllChanges(documentXml))).toBe('Fallback');
  });

  for (const pair of SAME_BINDING) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
    test(pair.name, async () => {
      const { result, documentXml } = await compareBodies(pair);
      expect({
        statistics: nonZeroStatistics(result.stats),
        revisions: revisions(documentXml),
        listed: result.unrepresentedChanges ?? [],
      }).toEqual({ statistics: {}, revisions: [], listed: [] });
    });
  }
});

/** A package whose default header or footer holds `content` under a root that binds `bindings`. */
async function storyPackage(
  kind: 'header' | 'footer',
  content: string,
  bindings: Record<string, string>,
  documentNamespaces: Record<string, string> = {},
): Promise<Buffer> {
  const declarations = Object.entries(bindings).map(([prefix, uri]) => ` xmlns:${prefix}="${uri}"`).join('');
  const archive = await DocxArchive.load(
    await buildDocxWithDefaultStoryXml(BODY, kind, content, declarations, { namespaces: documentNamespaces }));
  // Name the part's content type, as Word does.
  const contentTypes = (await archive.getFile('[Content_Types].xml'))!;
  archive.setFile('[Content_Types].xml', contentTypes.replace('</Types>',
    `<Override PartName="/word/${kind}1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml"/></Types>`));
  return archive.save();
}

describe('a header or footer whose root rebinds the prefix its Choice requires', () => {
  for (const kind of ['header', 'footer'] as const) {
    // A header or footer that reads differently is tracked where its story
    // can be compared and listed where it cannot. These parts differ only in
    // their root's declarations, so they are listed: the redline carries the
    // revised part, and Reject All cannot show the original's Choice.
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    test(`${kind}: the ${kind} is listed`, async () => {
      const content = alternate({}, 'a');
      const original = await storyPackage(kind, content, { a: OOXML.W14_NS });
      const revised = await storyPackage(kind, content, { a: UNRECOGNIZED });
      const result = await compareDocuments(original, revised, COMPARE_OPTIONS);
      expect(result.unrepresentedChanges ?? []).toEqual([{ scope: kind, kind: 'changed', sectionIndex: 0, role: 'default' }]);
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    test(`${kind}: the same namespace under another prefix is no change`, async () => {
      const original = await storyPackage(kind, alternate({}, 'a'), { a: OOXML.W14_NS });
      const revised = await storyPackage(kind, alternate({}, 'b'), { b: OOXML.W14_NS });
      const result = await compareDocuments(original, revised, COMPARE_OPTIONS);
      const storyXml = (await (await DocxArchive.load(result.document)).getFile(`word/${kind}1.xml`))!;
      expect({ revisions: revisions(storyXml), listed: result.unrepresentedChanges ?? [] }).toEqual({ revisions: [], listed: [] });
    });
  }
});

describe('an original prefix bound to nothing that the revised document binds', () => {
  // XML cannot unbind a prefix inside its scope, so the original's reading
  // (the Fallback) cannot be carried into the revised part. The input breaks
  // Part 3 §7.6, and the comparison refuses it as malformed.
  const refusal = (promise: Promise<unknown>) => promise.then(
    () => undefined,
    (error: unknown) => comparisonErrorInfo(error),
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
  test('body: the comparison is refused', async () => {
    const original = await buildDocxFromBodyXml(alternate({}, 'a'));
    const revised = await buildDocxFromBodyXml(alternate({}, 'a'), [], { namespaces: { a: OOXML.W14_NS } });
    expect(await refusal(compareDocuments(original, revised, COMPARE_OPTIONS)))
      .toEqual({ code: 'MARKUP_COMPATIBILITY_PREFIX_UNBOUND', family: 'ComparisonInputError' });
  });

  for (const kind of KINDS) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
    test(`${kind}: the comparison is refused`, async () => {
      const original = await buildDocxWithNoteXml(BODY, kind, alternate({}, 'a'));
      const revised = await buildDocxWithNoteXml(BODY, kind, alternate({}, 'a'), [], { a: OOXML.W14_NS });
      expect(await refusal(compareDocuments(original, revised, COMPARE_OPTIONS)))
        .toEqual({ code: 'MARKUP_COMPATIBILITY_PREFIX_UNBOUND', family: 'ComparisonInputError' });
    });
  }

  // Bound in the revised Choice itself, not in a scope the original content
  // is written into, the prefix stays unbound in the deleted original.
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
  test('body: a binding local to the revised Choice is carried', async () => {
    const { result, documentXml } = await compareBodies(UNBOUND_THEN_BOUND);
    expect(nonZeroStatistics(result.stats)).not.toEqual({});
    expect(bodyText(rejectAllChanges(documentXml))).toBe('Fallback');
    expect(bodyText(acceptAllChanges(documentXml))).toBe('Choice');
  });
});

describe('the predefined xml prefix in a prefix list', () => {
  // Namespaces in XML §3 binds `xml` whether or not a document declares it.
  const withMustUnderstand = async (declared: boolean): Promise<Buffer> => {
    const archive = await DocxArchive.load(await buildDocxFromBodyXml(BODY));
    archive.setDocumentXml((await archive.getDocumentXml()).replace('<w:document ',
      `<w:document mc:MustUnderstand="xml" ${declared ? 'xmlns:xml="http://www.w3.org/XML/1998/namespace" ' : ''}`));
    return archive.save();
  };

  for (const [original, revised] of [[false, true], [true, false], [false, false]] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
    test(`is bound ${original ? 'with' : 'without'} its declaration in the original and ${revised ? 'with' : 'without'} it in the revised`, async () => {
      const result = await compareDocuments(await withMustUnderstand(original), await withMustUnderstand(revised), COMPARE_OPTIONS);
      expect({ statistics: nonZeroStatistics(result.stats), listed: result.unrepresentedChanges ?? [] })
        .toEqual({ statistics: {}, listed: [] });
    });
  }
});

describe('a prefix list read where the comparison works on a copy (#1980)', () => {
  // A pending section revision whose snapshot lists a namespace the document
  // root binds: the serializer compares a detached copy of the record with
  // the original's, so both must read as written.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test('an unchanged document keeps a prior section revision whose snapshot lists a root-bound namespace', async () => {
    const archive = await DocxArchive.load(await buildDocxFromBodyXml('<w:p><w:r><w:t>Test</w:t></w:r></w:p>'));
    archive.setDocumentXml((await archive.getDocumentXml()).replace('<w:sectPr/>',
      '<w:sectPr><w:pgSz w:w="1500" w:h="2000"/><w:sectPrChange w:id="8" w:author="Prior">' +
      '<w:sectPr mc:Ignorable="w14"><w:pgSz w:w="1000" w:h="2000"/></w:sectPr></w:sectPrChange></w:sectPr>'));
    const input = await archive.save();
    const result = await compareDocuments(input, input, COMPARE_OPTIONS);
    const xml = await (await DocxArchive.load(result.document)).getDocumentXml();
    expect({
      records: elements(parseXml(xml), 'sectPrChange').map((record) => record.getAttributeNS(W_NS, 'author')),
      rejectWidth: elements(parseXml(rejectAllChanges(xml)), 'pgSz')[0]!.getAttributeNS(W_NS, 'w'),
      listed: result.unrepresentedChanges ?? [],
    }).toEqual({ records: ['Prior'], rejectWidth: '1000', listed: [] });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.34
  test('an unchanged table keeps a prior table revision beside a property that lists a root-bound namespace', async () => {
    const cell = (text: string): string =>
      `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
    const input = await buildDocxFromBodyXml(
      '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa" mc:Ignorable="w14"/>' +
      '<w:tblPrChange w:id="9" w:author="Prior"><w:tblPr><w:tblW w:w="5000" w:type="dxa"/></w:tblPr></w:tblPrChange></w:tblPr>' +
      `<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>${cell('A')}${cell('B')}</w:tr></w:tbl><w:p/>`);
    const result = await compareDocuments(input, input, COMPARE_OPTIONS);
    const xml = await (await DocxArchive.load(result.document)).getDocumentXml();
    expect({
      records: elements(parseXml(xml), 'tblPrChange').map((record) => record.getAttributeNS(W_NS, 'author')),
      listed: result.unrepresentedChanges ?? [],
    }).toEqual({ records: ['Prior'], listed: [] });
  });

  const DRAWING = {
    mc: MC_NAMESPACE,
    v: 'urn:schemas-microsoft-com:vml',
    o: 'urn:schemas-microsoft-com:office:office',
    wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
    a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
    wps: 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape',
  };
  /** Word's text box holding `word` and a Choice that requires `feat`; `declarations` go on its own mc:AlternateContent. */
  const textBox = (word: string, declarations = ''): string => {
    const story = `<w:txbxContent><w:p><w:r><w:t>${word}</w:t></w:r></w:p>${alternate({}, 'feat')}</w:txbxContent>`;
    return `<w:p><w:r><mc:AlternateContent${declarations}><mc:Choice Requires="wps"><w:drawing><wp:inline>` +
      '<wp:extent cx="1905000" cy="635000"/><wp:docPr id="1" name="Text Box 1"/>' +
      `<a:graphic><a:graphicData uri="${DRAWING.wps}"><wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr/>` +
      `<wps:txbx>${story}</wps:txbx><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice>` +
      '<mc:Fallback><w:pict><v:shape id="box1" o:spid="_x0000_s1026" type="#_x0000_t202" style="width:150pt;height:50pt">' +
      `<v:textbox>${story}</v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>`;
  };
  // What a reader that understands w14 shows: the VML box, and in it the Choice.
  const shown = (xml: string): string => shownText(parseXml(xml).documentElement as Element);
  const headerOutcome = async (original: Buffer, revised: Buffer) => {
    const result = await compareDocuments(original, revised, COMPARE_OPTIONS);
    const headerXml = (await (await DocxArchive.load(result.document)).getFile('word/header1.xml'))!;
    return { listed: result.unrepresentedChanges ?? [], reject: shown(rejectAllChanges(headerXml)), accept: shown(acceptAllChanges(headerXml)) };
  };
  const headerRoot = { ...DRAWING, feat: OOXML.W14_NS };

  // A header's text box is compared as a story of its own, inside the main
  // document's frame; it must still read by its header's bindings.
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  test('a header text box reads by its header root, not by the main document root', async () => {
    // Only the revised main document binds `feat`; both headers bind it alike.
    const original = await storyPackage('header', textBox('One'), headerRoot);
    const revised = await storyPackage('header', textBox('Two'), headerRoot, { feat: OOXML.W14_NS });
    expect(await headerOutcome(original, revised)).toEqual({ listed: [], reject: 'OneChoice', accept: 'TwoChoice' });
  });

  // The header's own story is compared inside the main document's frame too.
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  test('a header story reads by its header root where the main document root binds the prefix elsewhere', async () => {
    const story = (word: string): string => `<w:p><w:r><w:t>${word}</w:t></w:r></w:p>${alternate({}, 'feat')}`;
    const original = await storyPackage('header', story('One'), headerRoot, { feat: UNRECOGNIZED });
    const revised = await storyPackage('header', story('Two'), headerRoot);
    expect(await headerOutcome(original, revised)).toEqual({ listed: [], reject: 'OneChoice', accept: 'TwoChoice' });
  });

  // A body text box is compared inside a frame of its own document; the
  // bindings declared on its ancestors in the paragraph still apply.
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
  test('a body text box reads by the bindings its ancestors declare', async () => {
    const body = (word: string): string => textBox(word, ` xmlns:feat="${OOXML.W14_NS}"`);
    const original = await buildDocxFromBodyXml(body('One'), [], { namespaces: DRAWING });
    const revised = await buildDocxFromBodyXml(body('Two'), [], { namespaces: { ...DRAWING, feat: UNRECOGNIZED } });
    const result = await compareDocuments(original, revised, COMPARE_OPTIONS);
    const xml = await (await DocxArchive.load(result.document)).getDocumentXml();
    expect({ listed: result.unrepresentedChanges ?? [], reject: shown(rejectAllChanges(xml)), accept: shown(acceptAllChanges(xml)) })
      .toEqual({ listed: [], reject: 'OneChoice', accept: 'TwoChoice' });
  });
});

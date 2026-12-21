/**
 * Word's spelling and grammar markers (`w:proofErr`) and its record of where
 * pages last ended (`w:lastRenderedPageBreak`) show nothing a reader sees,
 * and Word adds and drops them on every save. Two documents that differ only
 * in them, or in the run splits Word leaves around them, are the same document
 * to a reader: no revision, and every statistic at zero.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.3.13
 * @see https://github.com/UseJunior/safe-docx/issues/1976
 * @see https://github.com/UseJunior/safe-docx/issues/1977
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { compareDocuments, type CompareStats } from '../index.js';
import {
  buildDocxFromBodyXml,
  buildDocxWithDefaultStoryXml,
  buildDocxWithNoteXml,
  COMPLETE_PAGE_FIELD,
} from '../testing/ooxml-fixtures.js';
import { redlineReading, withoutWordSaveMarkers, type RedlineReading } from '../testing/wordSaveMarkerOracle.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import { alignmentKey } from './taggedTreeConstruction.js';
import { isBlankStoryPart } from './effectiveStoryBindings.js';
import { isMarkedFinalMarkMerge, projectWithSurvivingMarkProperties } from './paragraphPropertyParity.js';
import { isWordSaveMarker, placeSetAsideMarkers, setAsideMarkers } from './wordSaveMarkers.js';

const W_NS = OOXML.W_NS;
const COMPARE_OPTIONS = { author: 'Comparison', date: new Date('2026-12-20T00:00:00Z') };

type MarkerType = 'spellStart' | 'spellEnd' | 'gramStart' | 'gramEnd';
const run = (text: string): string => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const marker = (type: MarkerType): string => `<w:proofErr w:type="${type}"/>`;
const PAGE = '<w:lastRenderedPageBreak/>';
const pageRun = (text: string): string => `<w:r>${PAGE}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (...content: string[]): string => `<w:p>${content.join('')}</w:p>`;
const UNCHANGED_PARAGRAPH = paragraph(run('The second paragraph is the same in every file.'));
const TAB_RUN = '<w:r><w:tab/><w:t>Claims resulting from gross negligence</w:t></w:r>';

interface Pair { name: string; original: string; revised: string }

/**
 * The minimal pair of #1977, the two failing rows of #1976's table, and a marker
 * between words where the other document holds the whole text in one run.
 */
const MARKER_ONLY_PAIRS: readonly Pair[] = [
  {
    name: 'a grammar marker inside a run of spaces, before a tab',
    original: paragraph(run('[  '), marker('gramStart'), run('  ]'), marker('gramEnd'), TAB_RUN),
    revised: paragraph(run('[    ]'), TAB_RUN),
  },
  {
    name: 'a grammar marker inside a run of spaces',
    original: paragraph(run('[  '), marker('gramStart'), run('  ]'), marker('gramEnd'), run(' Box one.')),
    revised: paragraph(run('[    ]'), run(' Box one.')),
  },
  {
    name: 'a spelling marker inside a word',
    original: paragraph(run('The qui'), marker('spellStart'), run('ck brown'), marker('spellEnd'), run(' fox.')),
    revised: paragraph(run('The quick brown'), run(' fox.')),
  },
  {
    name: 'a spelling marker around a whole word, its runs joined',
    original: paragraph(run('The '), marker('spellStart'), run('quick'), marker('spellEnd'), run(' fox.')),
    revised: paragraph(run('The quick fox.')),
  },
  {
    name: 'a page ending inside a word',
    original: paragraph(run('The qui'), pageRun('ck brown fox.')),
    revised: paragraph(run('The quick brown fox.')),
  },
  {
    name: 'a page ending between the texts of one run',
    original: paragraph(`<w:r><w:t xml:space="preserve">The quick </w:t>${PAGE}<w:t>brown fox.</w:t></w:r>`),
    revised: paragraph('<w:r><w:t xml:space="preserve">The quick </w:t><w:t>brown fox.</w:t></w:r>'),
  },
  {
    name: 'a page ending in a run of its own, at the start of a paragraph',
    original: paragraph(`<w:r>${PAGE}</w:r>`, run('The quick brown fox.')),
    revised: paragraph(run('The quick brown fox.')),
  },
  {
    name: 'a page ending at the end of a paragraph',
    original: paragraph(run('The quick brown fox.'), `<w:r>${PAGE}</w:r>`),
    revised: paragraph(run('The quick brown fox.')),
  },
  {
    name: 'a page ending before a tab',
    original: paragraph(run('Item'), `<w:r>${PAGE}<w:tab/><w:t>Claims</w:t></w:r>`),
    revised: paragraph(run('Item'), '<w:r><w:tab/><w:t>Claims</w:t></w:r>'),
  },
  {
    name: 'markers at both ends of a paragraph',
    original: paragraph(marker('spellStart'), pageRun('Quik brown fox.'), marker('spellEnd')),
    revised: paragraph(run('Quik brown fox.')),
  },
  {
    name: 'a paragraph holding only markers',
    original: paragraph(marker('spellStart'), `<w:r>${PAGE}</w:r>`, marker('spellEnd')),
    revised: paragraph(),
  },
];

const MARKER_BETWEEN_TOKENS: Pair = {
  name: 'a grammar marker between words',
  original: paragraph(run('The quick '), marker('gramStart'), run('brown fox.'), marker('gramEnd')),
  revised: paragraph(run('The quick '), run('brown fox.')),
};

/** The same splits without a marker: #1976's two controls. */
const SPLIT_RUN_WITHOUT_MARKER: readonly Pair[] = [
  {
    name: 'a word split across two runs, no marker',
    original: paragraph(run('The qui'), run('ck brown fox.')),
    revised: paragraph(run('The quick brown fox.')),
  },
  {
    name: 'a run of spaces split across two runs, no marker',
    original: paragraph(run('[  '), run('  ] Box')),
    revised: paragraph(run('[    ] Box')),
  },
];

const bothDirections = (pairs: readonly Pair[]): Pair[] => pairs.flatMap(({ name, original, revised }) => [
  { name: `${name} (as listed)`, original, revised },
  { name: `${name} (reversed)`, original: revised, revised: original },
]);

async function compareBodies({ original, revised }: Pair): Promise<{ xml: string; stats: CompareStats }> {
  const result = await compareDocuments(
    await buildDocxFromBodyXml(original + UNCHANGED_PARAGRAPH),
    await buildDocxFromBodyXml(revised + UNCHANGED_PARAGRAPH),
    COMPARE_OPTIONS,
  );
  const xml = await (await DocxArchive.load(result.document)).getDocumentXml();
  // A w:proofErr belongs between runs, never inside one.
  expect(elements(parseXml(xml), 'proofErr').filter((element) => (element.parentNode as Element).localName === 'r')).toEqual([]);
  return { xml, stats: result.stats };
}

/** Every statistic that is not zero, by name. */
function nonZeroStatistics(stats: CompareStats): Record<string, number> {
  return Object.fromEntries(Object.entries(stats)
    .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] !== 0));
}

const elements = (root: Document | Element, name: string): Element[] =>
  Array.from(root.getElementsByTagNameNS(W_NS, name));

/** Each tracked insertion or deletion with the text it holds, in document order. */
function revisions(xml: string): string[] {
  return Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, '*'))
    .filter((element) => element.localName === 'ins' || element.localName === 'del')
    .map((element) => `${element.localName}:${element.textContent ?? ''}`);
}

const MARKER_NAMES = ['proofErr', 'lastRenderedPageBreak'];
const TRACKED = ['ins', 'del', 'moveFrom', 'moveTo'];

/** Each marker as `name@offset`, by paragraph: where in the paragraph's text it stands. */
function markerPositions(xml: string): string[][] {
  return elements(parseXml(xml), 'p').map((element) => {
    let offset = 0;
    return elements(element, '*').flatMap((child) => {
      if (['t', 'delText'].includes(child.localName)) offset += (child.textContent ?? '').length;
      return MARKER_NAMES.includes(child.localName) ? [`${child.localName}@${offset}`] : [];
    });
  });
}

/**
 * Each paragraph as one line: its text, with markers, tabs and field
 * characters where they stand. `<`, `=` and `>` are a field's begin, separate
 * and end; `~` is a `w:proofErr` and `#` a `w:lastRenderedPageBreak`.
 */
function readingOrder(xml: string): string[] {
  const signs: Record<string, string> = { proofErr: '~', lastRenderedPageBreak: '#', tab: '|', begin: '<', separate: '=', end: '>' };
  return elements(parseXml(xml), 'p').map((element) => elements(element, '*').map((child) =>
    child.localName === 't' ? child.textContent ?? ''
      : signs[child.localName === 'fldChar' ? child.getAttributeNS(W_NS, 'fldCharType') ?? '' : child.localName] ?? '').join(''));
}

/** The tracked changes around each marker, by kind. */
function trackedMarkers(xml: string): string[] {
  const document = parseXml(xml);
  return MARKER_NAMES.flatMap((name) => elements(document, name)).flatMap((element) => {
    for (let node = element.parentNode; node; node = node.parentNode) {
      if (TRACKED.includes((node as Element).localName)) return [`${(node as Element).localName}:${element.localName}`];
    }
    return [];
  });
}

/** Tracked changes that hold nothing but markers. */
const markerOnlyRevisions = (xml: string): string[] => TRACKED
  .flatMap((name) => elements(parseXml(xml), name))
  .filter((element) => (element.parentNode as Element).localName !== 'rPr')
  .filter((element) => elements(element, '*').every((child) => ['r', 'rPr', ...MARKER_NAMES].includes(child.localName)))
  .map((element) => element.localName);

const paragraphTexts = (xml: string): string[] => elements(parseXml(xml), 'p').map((element) => element.textContent ?? '');
const asBody = (body: string): string => `<w:body xmlns:w="${W_NS}">${body}${UNCHANGED_PARAGRAPH}</w:body>`;
const bodyTexts = (body: string): string[] => paragraphTexts(asBody(body));

describe('Word save markers are not content (#1976, #1977)', () => {
  for (const pair of bothDirections(MARKER_ONLY_PAIRS)) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
    test(`no revision and no count for ${pair.name}`, async () => {
      const { xml, stats } = await compareBodies(pair);
      expect({ revisions: revisions(xml), statistics: nonZeroStatistics(stats) }).toEqual({ revisions: [], statistics: {} });
    });
  }

  for (const pair of bothDirections([MARKER_BETWEEN_TOKENS, ...SPLIT_RUN_WITHOUT_MARKER])) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
    test(`no count for ${pair.name}`, async () => {
      const { stats } = await compareBodies(pair);
      expect(nonZeroStatistics(stats)).toEqual({});
    });
  }

  for (const pair of bothDirections([MARKER_BETWEEN_TOKENS])) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
    test(`never a tracked change of its own: ${pair.name}`, async () => {
      const { xml } = await compareBodies(pair);
      expect(trackedMarkers(xml)).toEqual([]);
    });
  }

  for (const pair of bothDirections([...MARKER_ONLY_PAIRS, MARKER_BETWEEN_TOKENS])) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.13
    test(`the revised document's markers stay where they were and the original's go: ${pair.name}`, async () => {
      const { xml } = await compareBodies(pair);
      expect(markerPositions(xml)).toEqual(markerPositions(asBody(pair.revised)));
    });
  }
});

const MARKED_PARAGRAPH = paragraph(
  marker('spellStart'), run('Quik brown foxes '), marker('spellEnd'), pageRun('jump over every lazy dog here.'), marker('gramStart'),
);
const MARKERS_ALONE = paragraph(marker('spellStart'), `<w:r>${PAGE}</w:r>`, marker('spellEnd'));
const OTHER_PARAGRAPHS = paragraph(run('Another paragraph that both documents hold.')) + UNCHANGED_PARAGRAPH;

describe('a paragraph made from two', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.13
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('keeps the page end the revised document has', async () => {
    const revised = paragraph(pageRun('The quick brown foxes jump over every lazy dog here.'));
    const { xml } = await compareBodies({
      name: 'merge',
      original: paragraph(run('The quick brown foxes ')) + paragraph(run('jump over every lazy dog here.')),
      revised,
    });
    expect(markerPositions(acceptAllChanges(xml))).toEqual(markerPositions(asBody(revised)));
  });
});

describe('a marker does not stand in the way of other content', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('a spelling error that ends where two merged paragraphs meet ends in the first', async () => {
    const [first, second] = ['The quick brown foxes ', 'jump over every lazy dog here.'];
    const { xml } = await compareBodies({
      name: 'merge',
      original: paragraph(run(first)) + paragraph(run(second)),
      revised: paragraph(run('The quick brown '), marker('spellStart'), run('foxes '), marker('spellEnd'), run(second)),
    });
    expect(readingOrder(xml).slice(0, 2)).toEqual(['The quick brown ~foxes ~', second]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
  test('a new header with a marker between its paragraphs is tracked as inserted', async () => {
    const header = paragraph(run('Draft')) + marker('gramStart') + paragraph(run('Confidential')) + marker('gramEnd');
    const result = await compareDocuments(
      await buildDocxFromBodyXml(UNCHANGED_PARAGRAPH),
      await buildDocxWithDefaultStoryXml(UNCHANGED_PARAGRAPH, 'header', header),
      COMPARE_OPTIONS,
    );
    const xml = (await (await DocxArchive.load(result.document)).getFile('word/header1.xml'))!;
    expect(revisions(xml).filter((entry) => entry !== 'ins:')).toEqual(['ins:Draft', 'ins:Confidential']);
    expect(result.unrepresentedChanges ?? []).toEqual([]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.13
  test('a run holding a page end keeps both of its layers of format changes', async () => {
    // In an earlier author's insertion the page end stays in its run.
    const prior = '<w:rPrChange w:id="71" w:author="Earlier" w:date="2024-06-01T00:00:00Z"><w:rPr><w:i/></w:rPr></w:rPrChange>';
    const body = (properties: string): string => paragraph(run('Agreed: '),
      '<w:ins w:id="70" w:author="Earlier" w:date="2024-06-01T00:00:00Z"><w:sdt><w:sdtContent>' +
      `<w:r><w:rPr>${properties}</w:rPr>${PAGE}<w:t>added words</w:t></w:r></w:sdtContent></w:sdt></w:ins>`);
    const { xml } = await compareBodies({ name: 'layers', original: body(prior), revised: body('<w:b/>') });
    expect(revisions(xml).filter((entry) => entry.startsWith('del'))).toEqual(['del:added words']);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('a last paragraph holding a marker and deleted text still merges into the one before', () => {
    const revision = 'w:id="70" w:author="Earlier" w:date="2024-06-01T00:00:00Z"';
    const xml = `<w:document xmlns:w="${W_NS}"><w:body>` +
      paragraph(`<w:pPr><w:rPr><w:del ${revision}/></w:rPr></w:pPr>`, run('Kept')) +
      paragraph(marker('gramStart'), `<w:del ${revision}><w:r><w:delText>gone</w:delText></w:r></w:del>`, marker('gramEnd')) +
      '</w:body></w:document>';
    const merged = elements(parseXml(projectWithSurvivingMarkProperties(xml, 'accept', { markFinalMarkMerges: true })), 'p');
    expect(merged.map((element) => [element.textContent, isMarkedFinalMarkMerge(element)])).toEqual([['Kept', true]]);
  });
});

describe('a marker beside a field or a tab stays on its side of it', () => {
  const fieldCharacter = (type: 'begin' | 'separate' | 'end'): string => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
  const field = (...result: string[]): string => [
    fieldCharacter('begin'), '<w:r><w:instrText xml:space="preserve"> REF _Ref1 \\h </w:instrText></w:r>',
    fieldCharacter('separate'), ...result, fieldCharacter('end'),
  ].join('');
  const plain = paragraph(run('Hello '), field(run('Sec 1')), run(' world'));
  for (const [kind, sign, mark] of [
    ['a spelling marker', '~', marker('spellStart')],
    ['a page end', '#', `<w:r>${PAGE}</w:r>`],
  ] as const) {
    for (const [place, expected, revised] of [
      ['before the field', `Hello ${sign}<=Sec 1> wurld`, paragraph(run('Hello '), mark, field(run('Sec 1')), run(' wurld'))],
      ['first in the result', `Hello <=${sign}Sec 1> wurld`, paragraph(run('Hello '), field(mark, run('Sec 1')), run(' wurld'))],
      ['last in the result', `Hello <=Sec 1${sign}> wurld`, paragraph(run('Hello '), field(run('Sec 1'), mark), run(' wurld'))],
      ['after the field', `Hello <=Sec 1>${sign} wurld`, paragraph(run('Hello '), field(run('Sec 1')), mark, run(' wurld'))],
      ['between two fields', `Hello <=Sec 1>${sign}<=Sec 1> wurld`, paragraph(run('Hello '), field(run('Sec 1')), mark, field(run('Sec 1')), run(' wurld'))],
      ['before a field with no result', `Hello ${sign}<=> wurld`, paragraph(run('Hello '), mark, field(), run(' wurld'))],
    ] as const) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
      // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.13
      // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
      test(`${kind} ${place}`, async () => {
        const { xml } = await compareBodies({ name: place, original: plain, revised });
        expect(readingOrder(acceptAllChanges(xml))[0]).toBe(expected);
      });
    }
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
  test('spelling markers before and after a tab', async () => {
    const { xml } = await compareBodies({
      name: 'tab',
      original: paragraph(run('Iten'), '<w:r><w:tab/></w:r>', run('Clams')),
      revised: paragraph(
        marker('spellStart'), run('Item'), marker('spellEnd'), '<w:r><w:tab/></w:r>',
        marker('spellStart'), run('Claims'), marker('spellEnd'),
      ),
    });
    expect(readingOrder(acceptAllChanges(xml))[0]).toBe('~Item~|~Claims~');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
  test('a text divided beside a space keeps the space', () => {
    const written = elements(parseXml(asBody('<w:p><w:r><w:t>The quick fox</w:t></w:r></w:p>')), 'p')[0]!;
    const source = elements(parseXml(asBody(paragraph(run('The'), marker('spellStart'), run(' quick fox')))), 'p')[0]!;
    placeSetAsideMarkers(written, setAsideMarkers(source));
    expect(elements(written, 't').map((text) => [text.textContent, text.getAttribute('xml:space')]))
      .toEqual([['The', null], [' quick fox', 'preserve']]);
  });
});

describe('a header holding only markers', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.13
  test('is a blank one', () => {
    const header = (content: string): string => `<w:hdr xmlns:w="${W_NS}">${content}</w:hdr>`;
    expect([MARKERS_ALONE, paragraph(run('Draft'))].map((content) => isBlankStoryPart(header(content)))).toEqual([true, false]);
  });
});

describe('sequence matching pairs siblings by a key that steps over markers', () => {
  // Refinement repairs a wrong pair in a small gap, but not in one past its size limit.
  const key = (xml: string, name: string): string => alignmentKey(elements(parseXml(asBody(xml)), name)[0]!, new Map());

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.13
  test('a run with a line break, with and without a page end', () => {
    expect(key(paragraph(LINE_BREAK_RUN.replace('<w:r>', `<w:r>${PAGE}`)), 'r')).toBe(key(paragraph(LINE_BREAK_RUN), 'r'));
    expect(key(paragraph(LINE_BREAK_RUN.replace('<w:br/>', '')), 'r')).not.toBe(key(paragraph(LINE_BREAK_RUN), 'r'));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
  test('an empty paragraph with other formatting, with and without markers', () => {
    expect(key(aligned('center', marker('spellStart'), marker('spellEnd')), 'p')).toBe(key(aligned('right'), 'p'));
  });
});

describe('an element of another vocabulary with the same name', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
  test('is content, not a marker', () => {
    const named = (namespace: string): Element => parseXml(`<x:proofErr xmlns:x="${namespace}"/>`).documentElement!;
    expect([isWordSaveMarker(named(W_NS)), isWordSaveMarker(named('urn:example:other'))]).toEqual([true, false]);
  });
});

describe('a paragraph only one document holds keeps its markers inside its own revision', () => {
  for (const [name, original, revised, wrappers] of [
    ['deleted', OTHER_PARAGRAPHS + MARKED_PARAGRAPH, OTHER_PARAGRAPHS, ['del']],
    ['inserted', OTHER_PARAGRAPHS, OTHER_PARAGRAPHS + MARKED_PARAGRAPH, ['ins']],
    ['moved', OTHER_PARAGRAPHS + MARKED_PARAGRAPH, MARKED_PARAGRAPH + OTHER_PARAGRAPHS, ['moveFrom', 'moveTo']],
    ['deleted, holding only markers', OTHER_PARAGRAPHS + MARKERS_ALONE, OTHER_PARAGRAPHS, ['del']],
    ['inserted, holding only markers', OTHER_PARAGRAPHS, OTHER_PARAGRAPHS + MARKERS_ALONE, ['ins']],
  ] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
    test(`${name}: Accept All and Reject All give both documents' markers back`, async () => {
      const { xml, stats } = await compareBodies({ name, original, revised });
      expect([...new Set(trackedMarkers(xml).map((entry) => entry.split(':')[0]))].sort()).toEqual([...wrappers].sort());
      if (name.endsWith('holding only markers')) {
        // The paragraph mark is the one range; the wrapper around the markers shows nothing.
        expect(stats.insertedRanges + stats.deletedRanges).toBe(1);
      }
      expect(markerPositions(acceptAllChanges(xml))).toEqual(markerPositions(asBody(revised)));
      expect(markerPositions(rejectAllChanges(xml))).toEqual(markerPositions(asBody(original)));
    });
  }
});

describe("a marker inside an input's own tracked change", () => {
  const earlier = (kind: 'ins' | 'del', content: string): string =>
    `<w:${kind} w:id="70" w:author="Earlier" w:date="2024-06-01T00:00:00Z">${content}</w:${kind}>`;
  const deleted = `<w:r><w:delText xml:space="preserve">old </w:delText></w:r>${marker('spellStart')}<w:r><w:delText>wrod</w:delText></w:r>${marker('spellEnd')}`;
  for (const [kind, content] of [
    ['ins', `${run('added ')}${marker('spellStart')}${run('wrod')}${marker('spellEnd')}`],
    ['del', deleted],
  ] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
    test(`keeps the author, date and content of an earlier w:${kind}`, async () => {
      const body = (end: string): string => paragraph(run('The parties agree '), earlier(kind, content), run(end));
      const { xml } = await compareBodies({ name: kind, original: body(' on closing.'), revised: body(' at signing.') });
      const read = (source: string): unknown[] => elements(parseXml(source), kind)
        .filter((element) => element.getAttributeNS(W_NS, 'author') === 'Earlier')
        .map((element) => [
          element.getAttributeNS(W_NS, 'date'),
          elements(element, '*').filter((child) => ['t', 'delText', 'proofErr'].includes(child.localName))
            .map((child) => child.getAttributeNS(W_NS, 'type') || child.textContent),
        ]);
      expect(read(xml)).toEqual(read(asBody(body(''))));
      expect(revisions(xml).filter((entry) => /closing|signing|on|at/u.test(entry)).length).toBeGreaterThan(0);
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
    test(`drops the markers only the original's copy of an earlier w:${kind} holds`, async () => {
      const unmarked = content.replaceAll(marker('spellStart'), '').replaceAll(marker('spellEnd'), '');
      const body = (held: string): string => paragraph(run('The parties agree '), earlier(kind, held), run(' on closing.'));
      const { xml, stats } = await compareBodies({ name: kind, original: body(content), revised: body(unmarked) });
      expect(elements(parseXml(xml), 'proofErr')).toEqual([]);
      expect({ revisions: revisions(xml), statistics: nonZeroStatistics(stats) })
        .toEqual({ revisions: revisions(asBody(body(unmarked))), statistics: {} });
    });
  }
});

/** One word really changes; the markers around it, or in the next word, do not. */
const REAL_EDITS: ReadonlyArray<Pair & { expected: string[] }> = [
  {
    name: 'the marked word itself is corrected',
    original: paragraph(run('The '), marker('spellStart'), run('quik'), marker('spellEnd'), run(' brown fox jumps.')),
    revised: paragraph(run('The quick brown fox jumps.')),
    expected: ['del:quik', 'ins:quick'],
  },
  {
    name: 'a word after a marker inside a token changes',
    original: paragraph(run('The qui'), marker('spellStart'), run('ck brown'), marker('spellEnd'), run(' fox jumps.')),
    revised: paragraph(run('The quick brown'), run(' fox leaps.')),
    expected: ['del:jumps', 'ins:leaps'],
  },
  {
    name: 'the revised document adds a marker beside the edit',
    original: paragraph(run('The quick brown fox jumps.')),
    revised: paragraph(run('The quick '), marker('gramStart'), run('bro'), marker('gramEnd'), run('wn fox leaps.')),
    expected: ['del:jumps', 'ins:leaps'],
  },
  {
    name: 'a page ends inside the edited word',
    original: paragraph(run('The qui'), pageRun('k brown fox jumps.')),
    revised: paragraph(run('The quick brown fox jumps.')),
    expected: ['del:quik', 'ins:quick'],
  },
  {
    name: 'text is inserted across markers',
    original: paragraph(run('The fox jumps.')),
    revised: paragraph(run('The '), run('quick '), marker('spellStart'), run('brwn '), marker('spellEnd'), pageRun('and red '), run('fox jumps.')),
    expected: ['ins:quick brwn and red '],
  },
  {
    name: 'text is deleted across markers',
    original: paragraph(run('The '), run('quick '), marker('spellStart'), run('brwn '), marker('spellEnd'), pageRun('and red '), run('fox jumps.')),
    revised: paragraph(run('The fox jumps.')),
    expected: ['del:quick brwn and red '],
  },
  {
    name: 'the first and last words change beside markers',
    original: paragraph(marker('gramStart'), pageRun('A quick brown fox jumps'), marker('gramEnd')),
    revised: paragraph(run('The quick brown fox leaps')),
    expected: ['del:A', 'ins:The', 'del:jumps', 'ins:leaps'],
  },
];

describe('a real edit beside a proofing-error marker', () => {
  for (const edit of REAL_EDITS) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
    test(`only the edited word is tracked: ${edit.name}`, async () => {
      const { xml } = await compareBodies(edit);
      expect(revisions(xml)).toEqual(edit.expected);
    });
  }

  for (const edit of bothDirections(REAL_EDITS)) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.13
    test(`no revision holds only markers, and every revised marker keeps its place: ${edit.name}`, async () => {
      const { xml } = await compareBodies(edit);
      expect(markerOnlyRevisions(xml)).toEqual([]);
      expect(markerPositions(acceptAllChanges(xml))).toEqual(markerPositions(asBody(edit.revised)));
    });
  }
});

describe('projections of a redline whose inputs hold proofing-error markers', () => {
  for (const pair of bothDirections([...MARKER_ONLY_PAIRS, MARKER_BETWEEN_TOKENS, ...REAL_EDITS])) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
    test(`Accept All reads as the revised text and Reject All as the original: ${pair.name}`, async () => {
      const { xml } = await compareBodies(pair);
      expect(paragraphTexts(acceptAllChanges(xml))).toEqual(bodyTexts(pair.revised));
      expect(paragraphTexts(rejectAllChanges(xml))).toEqual(bodyTexts(pair.original));
    });
  }
});

describe('statistics agree with each other when a marker is present', () => {
  for (const pair of bothDirections([...MARKER_ONLY_PAIRS, MARKER_BETWEEN_TOKENS, ...REAL_EDITS])) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
    test(`ranges, atoms and modified paragraphs are zero together: ${pair.name}`, async () => {
      const { stats } = await compareBodies(pair);
      const counted = {
        inserted: stats.insertedRanges > 0,
        deleted: stats.deletedRanges > 0,
        modified: stats.modifiedParagraphs > 0,
      };
      expect(counted).toEqual({
        inserted: stats.insertedAtoms > 0,
        deleted: stats.deletedAtoms > 0,
        modified: stats.insertedAtoms + stats.deletedAtoms > 0,
      });
    });
  }
});

/** Both redlines of a pair: as given, and with every marker taken out of both inputs first. */
async function readingsWithAndWithoutMarkers(original: Buffer, revised: Buffer): Promise<[RedlineReading, RedlineReading]> {
  const plain = await compareDocuments(
    await withoutWordSaveMarkers(original), await withoutWordSaveMarkers(revised), COMPARE_OPTIONS,
  );
  return [await redlineReading(await compareDocuments(original, revised, COMPARE_OPTIONS)), await redlineReading(plain)];
}

const whole = (name: string, original: string, revised: string): Pair => ({ name, original, revised });
const boldRun = (text: string, before = ''): string =>
  `<w:r><w:rPr><w:b/></w:rPr>${before}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const aligned = (value: string, ...content: string[]): string =>
  paragraph(`<w:pPr><w:jc w:val="${value}"/></w:pPr>`, ...content);
const LINE_BREAK_RUN = '<w:r><w:t>first line</w:t><w:br/><w:t>second line</w:t></w:r>';
const STRUCTURE_AND_FORMATTING: readonly Pair[] = [
  whole('a marked paragraph is split', MARKED_PARAGRAPH,
    paragraph(run('Quik brown foxes ')) + paragraph(pageRun('jump over every lazy dog here.'))),
  whole('one run holding a page end is split into two paragraphs', paragraph(pageRun('The quick brown foxes jump over every lazy dog here.')),
    paragraph(run('The quick brown foxes ')) + paragraph(run('jump over every lazy dog here.'))),
  whole('a short paragraph moves and loses its markers',
    paragraph(marker('spellStart'), run('Definitons'), marker('spellEnd')) + OTHER_PARAGRAPHS,
    OTHER_PARAGRAPHS + paragraph(run('Definitons'))),
  whole('formatting changes across a marker',
    paragraph(run('The quick brown fox jumps.')),
    paragraph(boldRun('The qu'), marker('spellStart'), boldRun('ick brown'), marker('spellEnd'), boldRun(' fox jumps.', PAGE))),
  whole('formatting changes on marked runs in both documents',
    paragraph(run('The '), marker('spellStart'), run('quick'), marker('spellEnd'), run(' fox jumps.')),
    paragraph(boldRun('The '), marker('spellStart'), boldRun('quick'), marker('spellEnd'), boldRun(' fox jumps.'))),
  whole('an empty paragraph changes alignment and loses its markers',
    aligned('center', marker('spellStart'), marker('spellEnd')), aligned('right')),
  whole('an empty paragraph with markers changes alignment behind an added paragraph',
    paragraph(run('Heading')) + aligned('center', marker('spellStart'), marker('spellEnd')) + OTHER_PARAGRAPHS,
    paragraph(run('Heading')) + paragraph(run('An added clause.')) + aligned('right') + OTHER_PARAGRAPHS),
  whole('a run with a line break is added before one that also holds a page end',
    paragraph(LINE_BREAK_RUN.replace('<w:r>', `<w:r>${PAGE}`)),
    paragraph('<w:r><w:t>another line</w:t><w:br/></w:r>', LINE_BREAK_RUN)),
  whole('a page ends in a run with a line break, beside an edit',
    paragraph(run('Drft: '), LINE_BREAK_RUN.replace('<w:r>', `<w:r>${PAGE}`), run(' and one more.')),
    paragraph(run('Draft: '), LINE_BREAK_RUN, run(' and two more.'))),
];

describe('the redline is the one the same documents give without their markers', () => {
  for (const pair of bothDirections([
    ...MARKER_ONLY_PAIRS, MARKER_BETWEEN_TOKENS, ...REAL_EDITS,
    whole('a marked paragraph is inserted', OTHER_PARAGRAPHS, OTHER_PARAGRAPHS + MARKED_PARAGRAPH),
    whole('a marked paragraph is moved', OTHER_PARAGRAPHS + MARKED_PARAGRAPH, MARKED_PARAGRAPH + OTHER_PARAGRAPHS),
    ...STRUCTURE_AND_FORMATTING,
  ])) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.13
    test(pair.name, async () => {
      const [marked, plain] = await readingsWithAndWithoutMarkers(
        await buildDocxFromBodyXml(pair.original + UNCHANGED_PARAGRAPH),
        await buildDocxFromBodyXml(pair.revised + UNCHANGED_PARAGRAPH),
      );
      expect(marked).toEqual(plain);
    });
  }

  for (const kind of ['footnote', 'endnote'] as const) {
    for (const pair of bothDirections([
      ...MARKER_ONLY_PAIRS, MARKER_BETWEEN_TOKENS, ...REAL_EDITS,
      whole('a marked paragraph is inserted', OTHER_PARAGRAPHS, OTHER_PARAGRAPHS + MARKED_PARAGRAPH),
      ...STRUCTURE_AND_FORMATTING,
    ])) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
      // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
      test(`${kind}: ${pair.name}`, async () => {
        const [marked, plain] = await readingsWithAndWithoutMarkers(
          await buildDocxWithNoteXml(UNCHANGED_PARAGRAPH, kind, pair.original),
          await buildDocxWithNoteXml(UNCHANGED_PARAGRAPH, kind, pair.revised),
        );
        expect(marked).toEqual(plain);
      });
    }
  }

  const box = (content: string): string =>
    `<w:r><w:pict><v:shape style="width:120pt;height:30pt"><v:textbox><w:txbxContent>${content}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`;
  const textBox = (content: string): string => paragraph(
    run('Beside the box. '), box(content),
  );
  const vml = { namespaces: { v: 'urn:schemas-microsoft-com:vml' } };
  for (const pair of bothDirections([...MARKER_ONLY_PAIRS, MARKER_BETWEEN_TOKENS, ...REAL_EDITS])) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
    // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
    test(`text box: ${pair.name}`, async () => {
      const [marked, plain] = await readingsWithAndWithoutMarkers(
        await buildDocxFromBodyXml(textBox(pair.original) + UNCHANGED_PARAGRAPH, [], vml),
        await buildDocxFromBodyXml(textBox(pair.revised) + UNCHANGED_PARAGRAPH, [], vml),
      );
      expect(marked).toEqual(plain);
    });
  }

  // Such boxes pair on equal content, and the box that lost its markers is what
  // tells the added box from the edited one.
  for (const pair of bothDirections([whole('one is added, one loses its markers and one is edited',
    paragraph(run('Beside. '), box(MARKER_BETWEEN_TOKENS.original), box(paragraph(run('A box of nine words that stays where it is.')))),
    paragraph(run('Beside. '), box(paragraph(run('An added box.'))), box(paragraph(run('The quick '), run('brown fox.'))),
      box(paragraph(run('A box of ten words that stays where it is.')))))])) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
    // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
    test(`text boxes without an id: ${pair.name}`, async () => {
      const [marked, plain] = await readingsWithAndWithoutMarkers(
        await buildDocxFromBodyXml(pair.original + UNCHANGED_PARAGRAPH, [], vml),
        await buildDocxFromBodyXml(pair.revised + UNCHANGED_PARAGRAPH, [], vml),
      );
      expect(marked).toEqual(plain);
    });
  }

  // Word stores a text box twice: DrawingML, and VML for an older reader.
  const twiceStored = (drawing: string, fallback: string): string => paragraph(
    '<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:inline><wp:extent cx="2540000" cy="635000"/>' +
    '<wp:docPr id="1" name="Text Box 1"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
    `<wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr/><wps:txbx><w:txbxContent>${drawing}</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp>` +
    '</a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice><mc:Fallback><w:pict>' +
    `<v:shape id="box1" style="width:200pt;height:50pt"><v:textbox><w:txbxContent>${fallback}</w:txbxContent></v:textbox></v:shape>` +
    '</w:pict></mc:Fallback></mc:AlternateContent></w:r>',
    run('Beside the box.'),
  );
  const boxNamespaces = {
    namespaces: {
      v: 'urn:schemas-microsoft-com:vml',
      mc: 'http://schemas.openxmlformats.org/markup-compatibility/2006',
      wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
      a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
      wps: 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape',
    },
    ignorablePrefixes: ['wps'],
  };
  const words = [run('The quick '), run('brown fox.')] as const;
  const drawingOnly = twiceStored(MARKER_BETWEEN_TOKENS.original, paragraph(...words));
  for (const pair of bothDirections([
    whole('only the drawing copy has markers', drawingOnly, twiceStored(paragraph(...words), paragraph(...words))),
    whole('only the drawing copy has markers, beside an edit', drawingOnly,
      twiceStored(paragraph(run('The slow '), words[1]), paragraph(run('The slow '), words[1]))),
  ])) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
    // @conformance ECMA-376 edition 5, Part 1 § 20.4.2.38
    test(`text box stored twice: ${pair.name}`, async () => {
      const [marked, plain] = await readingsWithAndWithoutMarkers(
        await buildDocxFromBodyXml(pair.original + UNCHANGED_PARAGRAPH, [], boxNamespaces),
        await buildDocxFromBodyXml(pair.revised + UNCHANGED_PARAGRAPH, [], boxNamespaces),
      );
      expect(marked).toEqual(plain);
    });
  }

  // The markers stand among runs a field keeps out of plain-text matching.
  const beforeField: Pair = {
    name: 'an edit in a paragraph with a page number',
    original: paragraph(run('Drft '), marker('spellStart'), run('one'), marker('spellEnd'), run(' page '), COMPLETE_PAGE_FIELD),
    revised: paragraph(run('Drft two page '), COMPLETE_PAGE_FIELD),
  };
  for (const kind of ['header', 'footer'] as const) {
    for (const pair of bothDirections([beforeField, ...REAL_EDITS])) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
      test(`${kind}: ${pair.name}`, async () => {
        const [marked, plain] = await readingsWithAndWithoutMarkers(
          await buildDocxWithDefaultStoryXml(UNCHANGED_PARAGRAPH, kind, pair.original),
          await buildDocxWithDefaultStoryXml(UNCHANGED_PARAGRAPH, kind, pair.revised),
        );
        expect(marked).toEqual(plain);
        expect((marked.stats as CompareStats).insertedRanges + (marked.stats as CompareStats).deletedRanges).toBeGreaterThan(0);
      });
    }
  }
});

describe('a note renumbered by another note added before it', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.14
  test('keeps its reference when only a marker differs in its text', async () => {
    const note = (id: number, content: string): string => `<w:footnote w:id="${id}">${content}</w:footnote>`;
    const reference = (id: number): string => `<w:r><w:footnoteReference w:id="${id}"/></w:r>`;
    const withNotes = async (body: string, notes: string): Promise<Buffer> => {
      const archive = await DocxArchive.load(await buildDocxWithNoteXml(UNCHANGED_PARAGRAPH, 'footnote', paragraph(run('Unused.'))));
      const document = await archive.getDocumentXml();
      archive.setDocumentXml(document.replace(/<w:body>.*<w:sectPr\/>/su, `<w:body>${body}<w:sectPr/>`));
      const part = (await archive.getFile('word/footnotes.xml'))!;
      archive.setFile('word/footnotes.xml', part.replace(/<w:footnote w:id="1">.*(?=<\/w:footnotes>)/su, notes));
      return archive.save();
    };
    const kept = paragraph(run('The quick '), run('brown fox.'));
    const result = await compareDocuments(
      await withNotes(paragraph(run('First clause.')) + paragraph(run('Second clause.'), reference(1)), note(1, MARKER_BETWEEN_TOKENS.original)),
      await withNotes(
        paragraph(run('First clause.'), reference(1)) + paragraph(run('Second clause.'), reference(2)),
        note(1, paragraph(run('An added note.'))) + note(2, kept.replace('</w:p>', `${marker('gramEnd')}</w:p>`)),
      ),
      COMPARE_OPTIONS,
    );
    expect({ inserted: result.stats.insertedRanges, deleted: result.stats.deletedRanges }).toEqual({ inserted: 1, deleted: 0 });
  });
});

/** A `w:proofErr` belongs between runs, never inside one. */
describe('markers in a note', () => {
  const added = { name: 'a marked paragraph is added', original: OTHER_PARAGRAPHS, revised: OTHER_PARAGRAPHS + MARKED_PARAGRAPH };
  for (const pair of bothDirections([MARKER_BETWEEN_TOKENS, ...REAL_EDITS, added])) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
    // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
    test(`stand where the revised note has them: ${pair.name}`, async () => {
      const { document } = await compareDocuments(
        await buildDocxWithNoteXml(UNCHANGED_PARAGRAPH, 'footnote', pair.original),
        await buildDocxWithNoteXml(UNCHANGED_PARAGRAPH, 'footnote', pair.revised),
        COMPARE_OPTIONS,
      );
      const xml = (await (await DocxArchive.load(document)).getFile('word/footnotes.xml'))!;
      expect(elements(parseXml(xml), 'proofErr').map((element) => (element.parentNode as Element).localName))
        .not.toContain('r');
      const notes = markerPositions(acceptAllChanges(xml)).filter((positions) => positions.length > 0);
      expect(notes).toEqual(markerPositions(asBody(pair.revised)).filter((positions) => positions.length > 0));
    });
  }
});

describe('proofing-error markers in a header or footer', () => {
  for (const kind of ['header', 'footer'] as const) {
    for (const pair of bothDirections(MARKER_ONLY_PAIRS.slice(1, 3))) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
      test(`${kind}: no revision, no count and no listed change for ${pair.name}`, async () => {
        const result = await compareDocuments(
          await buildDocxWithDefaultStoryXml(UNCHANGED_PARAGRAPH, kind, pair.original),
          await buildDocxWithDefaultStoryXml(UNCHANGED_PARAGRAPH, kind, pair.revised),
          COMPARE_OPTIONS,
        );
        const xml = (await (await DocxArchive.load(result.document)).getFile(`word/${kind}1.xml`))!;
        expect({
          revisions: revisions(xml),
          statistics: nonZeroStatistics(result.stats),
          listed: result.unrepresentedChanges ?? [],
        }).toEqual({ revisions: [], statistics: {}, listed: [] });
      });
    }
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test('a later header with markers is not listed when an earlier section break is deleted', async () => {
    const headers = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const page = '<w:pgSz w:w="12240" w:h="15840"/>';
    const section = (id: string): string => `<w:sectPr><w:headerReference w:type="default" r:id="${id}"/>${page}</w:sectPr>`;
    const withSections = async (keepBreak: boolean, last: string): Promise<Buffer> => {
      const stories = { rIdA: paragraph(run('First header')), rIdB: paragraph(run('Second header')), rIdC: last };
      const archive = await DocxArchive.load(await buildDocxFromBodyXml(
        paragraph(`<w:pPr>${section('rIdA')}</w:pPr>`, run('First section.')) +
        paragraph(keepBreak ? `<w:pPr>${section('rIdB')}</w:pPr>` : '', run('Second section.')) +
        paragraph(run('Third section.')),
        [], { namespaces: { r: headers } },
      ));
      archive.setDocumentXml((await archive.getDocumentXml()).replace('<w:sectPr/>', section('rIdC')));
      archive.setFile('word/_rels/document.xml.rels',
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        Object.keys(stories).map((id) => `<Relationship Id="${id}" Type="${headers}/header" Target="${id}.xml"/>`).join('') +
        '</Relationships>');
      for (const [id, content] of Object.entries(stories)) archive.setFile(`word/${id}.xml`, `<w:hdr xmlns:w="${W_NS}">${content}</w:hdr>`);
      return archive.save();
    };
    const plain = paragraph(run('The quick '), run('brown fox.'));
    for (const [before, after] of [[MARKER_BETWEEN_TOKENS.original, plain], [plain, MARKER_BETWEEN_TOKENS.original]] as const) {
      const result = await compareDocuments(await withSections(true, before), await withSections(false, after), COMPARE_OPTIONS);
      expect(result.unrepresentedChanges ?? []).toEqual([]);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  test('a marker alone does not list a header as changed when the documents have different styles', async () => {
    const withStyle = async (header: string, size: number): Promise<Buffer> => {
      const archive = await DocxArchive.load(await buildDocxWithDefaultStoryXml(UNCHANGED_PARAGRAPH, 'header', header));
      archive.setFile('word/styles.xml', `<w:styles xmlns:w="${W_NS}"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="${size}"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`);
      return archive.save();
    };
    const result = await compareDocuments(
      await withStyle(MARKER_BETWEEN_TOKENS.original, 20), await withStyle(MARKER_BETWEEN_TOKENS.revised, 24), COMPARE_OPTIONS,
    );
    expect((result.unrepresentedChanges ?? []).filter((change) => change.scope === 'header')).toEqual([]);
  });
});

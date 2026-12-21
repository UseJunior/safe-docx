/**
 * Word's spelling and grammar markers (`w:proofErr`) show nothing a reader
 * sees, and Word adds and drops them on every save. Two documents that differ
 * only in them, or in the run splits Word leaves around them, are the same
 * document to a reader: no revision, and every statistic at zero.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
 * @see https://github.com/UseJunior/safe-docx/issues/1976
 * @see https://github.com/UseJunior/safe-docx/issues/1977
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { compareDocuments, type CompareStats } from '../index.js';
import { buildDocxFromBodyXml, buildDocxWithDefaultStoryXml } from '../testing/ooxml-fixtures.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const W_NS = OOXML.W_NS;
const COMPARE_OPTIONS = { author: 'Comparison', date: new Date('2026-12-20T00:00:00Z') };

type MarkerType = 'spellStart' | 'spellEnd' | 'gramStart' | 'gramEnd';
const run = (text: string): string => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const marker = (type: MarkerType): string => `<w:proofErr w:type="${type}"/>`;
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
  { name: `${name} (original only)`, original, revised },
  { name: `${name} (revised only)`, original: revised, revised: original },
]);

async function compareBodies({ original, revised }: Pair): Promise<{ xml: string; stats: CompareStats }> {
  const result = await compareDocuments(
    await buildDocxFromBodyXml(original + UNCHANGED_PARAGRAPH),
    await buildDocxFromBodyXml(revised + UNCHANGED_PARAGRAPH),
    COMPARE_OPTIONS,
  );
  return { xml: await (await DocxArchive.load(result.document)).getDocumentXml(), stats: result.stats };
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

/** The types of the proofing markers that sit inside a tracked insertion or deletion. */
function trackedMarkers(xml: string): string[] {
  const tracked = (element: Element): boolean => {
    for (let node = element.parentNode; node; node = node.parentNode) {
      const ancestor = node as Element;
      if (ancestor.namespaceURI === W_NS && ['ins', 'del'].includes(ancestor.localName)) return true;
    }
    return false;
  };
  return elements(parseXml(xml), 'proofErr').filter(tracked)
    .map((element) => element.getAttributeNS(W_NS, 'type') ?? '');
}

const paragraphTexts = (xml: string): string[] => elements(parseXml(xml), 'p').map((element) => element.textContent ?? '');
const bodyTexts = (body: string): string[] =>
  paragraphTexts(`<w:body xmlns:w="${W_NS}">${body}${UNCHANGED_PARAGRAPH}</w:body>`);

describe('proofing-error markers are not content (#1976, #1977)', () => {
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

  for (const [name, original, revised] of [
    ['deleted', UNCHANGED_PARAGRAPH + MARKER_BETWEEN_TOKENS.original, UNCHANGED_PARAGRAPH],
    ['inserted', UNCHANGED_PARAGRAPH, UNCHANGED_PARAGRAPH + MARKER_BETWEEN_TOKENS.original],
  ] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
    test(`never inside the revision of a wholly ${name} paragraph`, async () => {
      const { xml, stats } = await compareBodies({ name, original, revised });
      expect(name === 'deleted' ? stats.deletedRanges : stats.insertedRanges).toBeGreaterThan(0);
      expect(trackedMarkers(xml)).toEqual([]);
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
});

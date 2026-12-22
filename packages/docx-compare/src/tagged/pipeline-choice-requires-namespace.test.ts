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
import { compareDocuments, type CompareStats } from '../index.js';
import { isUnselectedAlternateContentDescendant, MC_NAMESPACE } from '../markupCompatibility.js';
import { buildDocxFromBodyXml, buildDocxWithNoteXml } from '../testing/ooxml-fixtures.js';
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

/**
 * A footnote or endnote that differs only in what Word rewrites on save is the
 * same note: its reference keeps its id, the redline shows nothing and every
 * statistic is zero. That save data is the `w:rsid*` ids, `w14:paraId` and
 * `w14:textId`, `w:proofErr`, `w:lastRenderedPageBreak`, and where runs of one
 * formatting are divided.
 *
 * A note whose text, formatting, shown white space or link target differs is
 * still another note: its reference is tracked as replaced, and Accept All and
 * Reject All each bind it to the right note.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.10
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.14
 * @see https://github.com/UseJunior/safe-docx/issues/1980
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { compareDocuments, type CompareStats } from '../index.js';
import { buildDocxWithNoteXml, type HyperlinkRelFixture } from '../testing/ooxml-fixtures.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const W_NS = OOXML.W_NS;
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const COMPARE_OPTIONS = { author: 'Comparison', date: new Date('2026-12-21T00:00:00Z') };
const BODY = '<w:p><w:r><w:t>Body text.</w:t></w:r></w:p>';
const W14 = ` xmlns:w14="${OOXML.W14_NS}"`;
const ITALIC = '<w:rPr><w:i/></w:rPr>';

const run = (text: string, properties = '', attributes = ''): string =>
  `<w:r${attributes}>${properties}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const plainRun = (text: string): string => `<w:r><w:t>${text}</w:t></w:r>`;
const paragraph = (content: string, attributes = ''): string => `<w:p${attributes}>${content}</w:p>`;
const link = (content: string): string => `<w:hyperlink r:id="rIdLink">${content}</w:hyperlink>`;

interface NoteSide { content: string; links?: readonly HyperlinkRelFixture[] }
interface Pair { name: string; original: NoteSide; revised: NoteSide }
const side = (content: string, links?: readonly HyperlinkRelFixture[]): NoteSide => ({ content, links });

/** Notes that differ only in what Word rewrites on save. */
const SAME_NOTE: readonly Pair[] = [
  {
    name: 'only w:rsidR differs (#1980)',
    original: side(paragraph(plainRun('Alpha beta'))),
    revised: side(paragraph(plainRun('Alpha beta'), ' w:rsidR="00AA0001"')),
  },
  {
    name: 'only w14:paraId and w14:textId differ',
    original: side(paragraph(plainRun('Alpha beta'), `${W14} w14:paraId="1A2B3C4D" w14:textId="77777777"`)),
    revised: side(paragraph(plainRun('Alpha beta'), `${W14} w14:paraId="5E6F7A8B" w14:textId="12345678"`)),
  },
  {
    // Word divides the runs where it puts its spelling marks.
    name: 'only w:proofErr marks and the run division around them differ',
    original: side(paragraph(run('Alpha beta gamma'))),
    revised: side(paragraph(
      run('Alpha ') + '<w:proofErr w:type="spellStart"/>' + run('beta') + '<w:proofErr w:type="spellEnd"/>' + run(' gamma'),
    )),
  },
  {
    // Word starts a run where a page last ended.
    name: 'only a w:lastRenderedPageBreak and the run division before it differ',
    original: side(paragraph(run('Alpha beta'))),
    revised: side(paragraph(run('Alpha ') + '<w:r><w:lastRenderedPageBreak/><w:t>beta</w:t></w:r>')),
  },
  {
    name: 'only the division of runs of one formatting differs',
    original: side(paragraph(run('Alpha beta', ITALIC))),
    revised: side(paragraph(run('Alpha ', ITALIC, ' w:rsidR="00AA0001"') + run('beta', ITALIC, ' w:rsidR="00AA0002"'))),
  },
];

const LINK_A: readonly HyperlinkRelFixture[] = [{ id: 'rIdLink', target: 'https://a.example/' }];
const LINK_B: readonly HyperlinkRelFixture[] = [{ id: 'rIdLink', target: 'https://b.example/' }];

/** Notes a reader tells apart. */
const ANOTHER_NOTE: readonly Pair[] = [
  {
    name: 'one word differs',
    original: side(paragraph(run('Alpha beta'))),
    revised: side(paragraph(run('Alpha gamma'))),
  },
  {
    name: 'the formatting differs',
    original: side(paragraph(run('Alpha beta'))),
    revised: side(paragraph(run('Alpha beta', ITALIC))),
  },
  {
    name: 'a link with the same text has another target',
    original: side(paragraph(link(run('Alpha beta'))), LINK_A),
    revised: side(paragraph(link(run('Alpha beta'))), LINK_B),
  },
  {
    // Without xml:space="preserve" the leading space of " beta" does not show.
    name: 'a space comes to show',
    original: side(paragraph(plainRun('Alpha') + plainRun(' beta'))),
    revised: side(paragraph(plainRun('Alpha') + '<w:r><w:t xml:space="preserve"> beta</w:t></w:r>')),
  },
];

const KINDS = ['footnote', 'endnote'] as const;
type Kind = (typeof KINDS)[number];

const build = (kind: Kind, note: NoteSide): Promise<Buffer> =>
  buildDocxWithNoteXml(BODY, kind, note.content, note.links ?? []);

async function compareNotes(kind: Kind, pair: Pair) {
  const original = await build(kind, pair.original);
  const revised = await build(kind, pair.revised);
  const result = await compareDocuments(original, revised, COMPARE_OPTIONS);
  return { original, revised, result, archive: await DocxArchive.load(result.document) };
}

const elements = (root: Document | Element, name: string): Element[] =>
  Array.from(root.getElementsByTagNameNS(W_NS, name));

const REVISIONS = ['ins', 'del', 'moveFrom', 'moveTo', 'rPrChange', 'pPrChange'];
const revisions = (xml: string): string[] =>
  REVISIONS.flatMap((name) => elements(parseXml(xml), name).map(() => name));

function nonZeroStatistics(stats: CompareStats): Record<string, number> {
  return Object.fromEntries(Object.entries(stats).filter(([, value]) => typeof value === 'number' && value !== 0));
}

function relationshipTargets(relsXml: string | null): Map<string, string> {
  const targets = new Map<string, string>();
  if (!relsXml) return targets;
  for (const relationship of Array.from(parseXml(relsXml).getElementsByTagNameNS(PKG_NS, 'Relationship'))) {
    targets.set(relationship.getAttribute('Id') ?? '', relationship.getAttribute('Target') ?? '');
  }
  return targets;
}

/**
 * What the note a package's single reference cites shows: its text as a
 * reader sees it (white space at either end of an unpreserved `w:t` is
 * dropped), each stretch with its run formatting and link target.
 */
async function citedNoteReading(
  archive: DocxArchive,
  kind: Kind,
  project: (xml: string) => string = (xml) => xml,
): Promise<string[]> {
  const references = elements(parseXml(project(await archive.getDocumentXml())), `${kind}Reference`);
  expect(references).toHaveLength(1);
  const id = references[0]!.getAttributeNS(W_NS, 'id');
  const part = parseXml(project((await archive.getFile(`word/${kind}s.xml`))!));
  const notes = elements(part, kind).filter((note) => note.getAttributeNS(W_NS, 'id') === id);
  expect(notes).toHaveLength(1);
  const targets = relationshipTargets(await archive.getFile(`word/_rels/${kind}s.xml.rels`));
  const reading: string[] = [];
  let last = '';
  for (const text of elements(notes[0]!, 't')) {
    const shown = text.getAttribute('xml:space') === 'preserve'
      ? text.textContent ?? ''
      : (text.textContent ?? '').replace(/^[ \t\r\n]+|[ \t\r\n]+$/gu, '');
    if (shown === '') continue;
    const runElement = text.parentNode as Element;
    const properties = elements(runElement, 'rPr')[0];
    const formatting = properties
      ? Array.from(properties.childNodes).filter((child) => child.nodeType === 1).map((child) => (child as Element).localName).sort().join(',')
      : '';
    let target = '';
    for (let node = runElement.parentNode; node && node.nodeType === 1; node = node.parentNode) {
      const element = node as Element;
      if (element.namespaceURI === W_NS && element.localName === 'hyperlink') {
        target = targets.get(element.getAttributeNS(R_NS, 'id') ?? '') ?? '<unresolved>';
      }
    }
    const key = `[${formatting}|${target}]`;
    if (key === last) reading[reading.length - 1] += shown;
    else reading.push(key, shown);
    last = key;
  }
  return reading;
}

describe('a note that differs only in what Word rewrites on save is the same note', () => {
  for (const kind of KINDS) {
    for (const pair of SAME_NOTE) {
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
          notes: elements(parseXml(notesXml), kind).map((note) => note.getAttributeNS(W_NS, 'id')),
        }).toEqual({ statistics: {}, revisions: [], listed: [], references: ['1'], notes: ['-1', '0', '1'] });
      });
    }
  }
});

describe('a note a reader tells apart is still another note', () => {
  for (const kind of KINDS) {
    for (const pair of ANOTHER_NOTE) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
      // @conformance ECMA-376 edition 5, Part 1 § 17.11.14
      test(`${kind}: ${pair.name}`, async () => {
        const { original, revised, result, archive } = await compareNotes(kind, pair);
        const notesXml = (await archive.getFile(`word/${kind}s.xml`))!;
        expect([...revisions(await archive.getDocumentXml()), ...revisions(notesXml)]).not.toEqual([]);
        expect(nonZeroStatistics(result.stats)).not.toEqual({});

        const originalReading = await citedNoteReading(await DocxArchive.load(original), kind);
        const revisedReading = await citedNoteReading(await DocxArchive.load(revised), kind);
        expect(originalReading).not.toEqual(revisedReading);
        expect(await citedNoteReading(archive, kind, acceptAllChanges)).toEqual(revisedReading);
        expect(await citedNoteReading(archive, kind, rejectAllChanges)).toEqual(originalReading);
      });
    }
  }
});

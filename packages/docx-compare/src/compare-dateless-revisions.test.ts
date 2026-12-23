/**
 * `CompareOptions.date: null` omits `w:date` from the revisions a comparison
 * creates (#1495). ECMA-376 Part 1 §17.13.5.14 / §17.13.5.18: "If this
 * attribute is omitted, then no date information shall be associated with the
 * parent annotation type." Revisions already present in an input keep their
 * own dates. The comparison builds its revisions through a dateless docx-core
 * revision context, which leaves `w:date` out and gives move-range start
 * markers the epoch date their schema type requires.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1495
 */

import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { buildSyntheticDocx } from '@usejunior/docx-core/testing';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
import { describe, expect, test } from 'vitest';
import { compareDocuments, type CompareOptions } from './index.js';
import { acceptAllChanges, rejectAllChanges } from './tagged/trackChangesAcceptorAst.js';
import { buildDocxWithDefaultFooter } from './testing/footer-story-fixture.js';
import { buildDocxFromBodyXml } from './testing/ooxml-fixtures.js';

/** The date docx-core's builders give a dateless move-range start marker (CT_MoveBookmark requires one). */
const MOVE_RANGE_NEUTRAL_DATE = '1970-01-01T00:00:00Z';
const FIXED_DATE = new Date('2026-03-04T05:06:07Z');
const FIXED_STAMP = '2026-03-04T05:06:07Z';
const PRIOR_STAMP = '2019-08-01T10:00:00Z';
const SCHEMA_SCRIPT = fileURLToPath(new URL('../../../scripts/check_emitted_document_schema.mjs', import.meta.url));
const REDLINE_DIR = new URL('../../../tests/test_documents/redline/', import.meta.url);
const MOVE_RANGE_START = /<w:(moveFromRangeStart|moveToRangeStart)\b[^>]*>/g;
const STORY_PART = /^word\/(document|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/;
const REVISION_ELEMENT =
  /<w:(ins|del|moveFrom|moveTo|moveFromRangeStart|moveToRangeStart|rPrChange|pPrChange|sectPrChange|tblPrChange|trPrChange|tcPrChange|tblGridChange|numberingChange|cellIns|cellDel|cellMerge)\b/g;

async function storyParts(docx: Buffer): Promise<Map<string, string>> {
  const archive = await DocxArchive.load(docx);
  const parts = new Map<string, string>();
  for (const path of archive.listFiles().filter((name) => STORY_PART.test(name)).sort()) {
    parts.set(path, (await archive.getFile(path)) ?? '');
  }
  return parts;
}

function count(xml: string, pattern: RegExp): number {
  return xml.match(pattern)?.length ?? 0;
}

/** Neutral dates on move-range start markers, which the schema requires (#1528). */
function neutralMoveDates(xml: string): number {
  return count(xml, new RegExp(`w:date="${MOVE_RANGE_NEUTRAL_DATE}"`, 'g'));
}

function stripDates(xml: string): string {
  return xml.replace(/\s+w:date="[^"]*"/g, '');
}

/** A body edit, a footnote and an endnote edit, a moved paragraph, and a pre-dated insertion kept from the revised input. */
async function notesPair(): Promise<{ original: Buffer; revised: Buffer }> {
  const moved = 'The Seller shall deliver all closing certificates and consents to the Buyer at the Closing.';
  const other = 'Each party shall bear its own legal, accounting and advisory expenses in connection herewith.';
  const original = await buildSyntheticDocx({
    paragraphs: ['The purchase price is ten dollars.', moved, other, 'Governing law is Delaware.'],
    footnoteOnParagraph: 0,
    footnoteText: 'Original footnote text.',
    endnoteOnParagraph: 3,
    endnoteText: 'Original endnote text.',
  });
  const revisedBase = await buildSyntheticDocx({
    paragraphs: ['The purchase price is twenty dollars.', other, moved, 'Governing law is Delaware.'],
    footnoteOnParagraph: 0,
    footnoteText: 'Revised footnote text.',
    endnoteOnParagraph: 3,
    endnoteText: 'Revised endnote text.',
  });
  const archive = await DocxArchive.load(revisedBase);
  const documentXml = await archive.getDocumentXml();
  const withPrior = documentXml.replace(
    '<w:r><w:t>Governing law is Delaware.</w:t></w:r>',
    '<w:r><w:t>Governing law is Delaware.</w:t></w:r>' +
      `<w:ins w:id="900" w:author="Prior Reviewer" w:date="${PRIOR_STAMP}"><w:r><w:t xml:space="preserve"> Venue is Wilmington.</w:t></w:r></w:ins>`,
  );
  expect(withPrior).not.toBe(documentXml);
  archive.setDocumentXml(withPrior);
  return { original, revised: await archive.save() };
}

async function footerPair(): Promise<{ original: Buffer; revised: Buffer }> {
  return {
    original: await buildDocxWithDefaultFooter('Body text stays the same here.', 'Confidential draft footer'),
    revised: await buildDocxWithDefaultFooter('Body text changes here.', 'Final executed footer'),
  };
}

const VML_NS = 'urn:schemas-microsoft-com:vml';
const MOVE_RANGE_START_NAMES: ReadonlySet<string> = new Set(['moveFromRangeStart', 'moveToRangeStart']);
const plainParagraph = (text: string): string => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

/** A VML text box added after an unchanged paragraph; its anchor paragraph keeps its text. */
async function insertedTextBoxPair(): Promise<{ original: Buffer; revised: Buffer }> {
  const lead = plainParagraph('The parties agree to the terms below.');
  const box = '<w:p><w:r><w:t xml:space="preserve">Box: </w:t></w:r><w:r><w:pict>' +
    '<v:shape id="tb1" style="width:200pt;height:50pt"><v:textbox><w:txbxContent>' +
    plainParagraph('A brand new text box.') +
    '</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>';
  const namespaces = { namespaces: { v: VML_NS } };
  return {
    original: await buildDocxFromBodyXml(lead + plainParagraph('Box: '), [], namespaces),
    revised: await buildDocxFromBodyXml(lead + box, [], namespaces),
  };
}

/** A footnote added to an unchanged paragraph. */
async function insertedFootnotePair(): Promise<{ original: Buffer; revised: Buffer }> {
  const paragraphs = ['The purchase price is ten dollars.', 'Governing law is Delaware.'];
  return {
    original: await buildSyntheticDocx({ paragraphs }),
    revised: await buildSyntheticDocx({ paragraphs, footnoteOnParagraph: 0, footnoteText: 'A brand new footnote.' }),
  };
}

/** The `w:ins` elements inside the main story's text-box content. */
async function textBoxStoryInsertions(docx: Buffer): Promise<Element[]> {
  const doc = parseXml(await (await DocxArchive.load(docx)).getDocumentXml());
  return Array.from(doc.getElementsByTagNameNS(W_NS, 'txbxContent'))
    .flatMap((content) => Array.from(content.getElementsByTagNameNS(W_NS, 'ins')));
}

/** The `w:ins` elements in the footnotes part. */
async function footnoteInsertions(docx: Buffer): Promise<Element[]> {
  const xml = await (await DocxArchive.load(docx)).getFile('word/footnotes.xml');
  return xml === null ? [] : Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, 'ins'));
}

/** Every element of every XML part that carries `w:date`. */
async function datedElements(docx: Buffer): Promise<{ part: string; name: string; date: string }[]> {
  const archive = await DocxArchive.load(docx);
  const found: { part: string; name: string; date: string }[] = [];
  for (const part of archive.listFiles().filter((name) => name.endsWith('.xml')).sort()) {
    const xml = await archive.getFile(part);
    if (xml === null) continue;
    for (const element of Array.from(parseXml(xml).getElementsByTagName('*'))) {
      if (element.hasAttributeNS(W_NS, 'date')) {
        found.push({ part, name: element.localName ?? element.nodeName, date: element.getAttributeNS(W_NS, 'date') ?? '' });
      }
    }
  }
  return found;
}

async function runBoth(pair: { original: Buffer; revised: Buffer }, extra: CompareOptions = {}) {
  const dated = await compareDocuments(pair.original, pair.revised, { ...extra, date: FIXED_DATE });
  const dateless = await compareDocuments(pair.original, pair.revised, { ...extra, date: null });
  return { dated, dateless, datedParts: await storyParts(dated.document), datelessParts: await storyParts(dateless.document) };
}

describe('compareDocuments date: null', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'date: null leaves no generated w:date in body, notes or footer and keeps the revision count',
    async () => {
      const notes = await notesPair();
      const footer = await footerPair();

      const notesRun = await runBoth(notes);
      const footerRun = await runBoth(footer);

      for (const [, run, expectedParts] of [
        ['notes', notesRun, ['word/document.xml', 'word/endnotes.xml', 'word/footnotes.xml']],
        ['footer', footerRun, ['word/document.xml', 'word/footer1.xml']],
      ] as const) {
        {
          for (const path of expectedParts) {
            expect(count(run.datedParts.get(path) ?? '', REVISION_ELEMENT), path).toBeGreaterThan(0);
            expect(run.datedParts.get(path), path).toContain(`w:date="${FIXED_STAMP}"`);
          }
        }
        {
          expect([...run.datelessParts.keys()]).toEqual([...run.datedParts.keys()]);
          for (const [path, xml] of run.datelessParts) {
            const datedXml = run.datedParts.get(path)!;
            const generated = count(xml, /w:date="/g)
              - count(xml, new RegExp(`w:date="${PRIOR_STAMP}"`, 'g'))
              - count(xml, new RegExp(`w:date="${MOVE_RANGE_NEUTRAL_DATE}"`, 'g'));
            expect(generated, path).toBe(0);
            expect(count(xml, REVISION_ELEMENT), path).toBe(count(datedXml, REVISION_ELEMENT));
            expect(stripDates(xml), path).toBe(stripDates(datedXml));
          }
          expect(run.dateless.stats).toEqual(run.dated.stats);
        }
      }

      expect(notesRun.datelessParts.get('word/document.xml')).toMatch(/<w:moveFrom\b/);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'date: null gives move-range start markers the neutral date and the ILPA output passes the schema check',
    async () => {
      const pairs = await ({
        notes: await notesPair(),
        ilpa: {
          original: await readFile(new URL('ILPA-Model-Limited-Parnership-Agreement-Deal-By-Deal_v1.docx', REDLINE_DIR)),
          revised: await readFile(new URL('ILPA-Model-Limited-Partnership-Agreement-WOF_v2.docx', REDLINE_DIR)),
        },
      });
      const outputs = await ({
        notes: (await compareDocuments(pairs.notes.original, pairs.notes.revised, { date: null })).document,
        ilpa: (await compareDocuments(pairs.ilpa.original, pairs.ilpa.revised, { date: null })).document,
      });
      for (const label of ['notes', 'ilpa'] as const) {
        {
          const xml = (await storyParts(outputs[label])).get('word/document.xml')!;
          const markers = xml.match(MOVE_RANGE_START) ?? [];
          // The moved paragraph gives a source and a destination; the ILPA pair
          // holds no move once runs divided differently are no change (#1979).
          expect(markers.length).toBe(label === 'notes' ? 2 : 0);
          for (const marker of markers) expect(marker).toContain(`w:date="${MOVE_RANGE_NEUTRAL_DATE}"`);
          expect(count(xml, new RegExp(`w:date="${MOVE_RANGE_NEUTRAL_DATE}"`, 'g'))).toBe(markers.length);
        }
        {
          const dir = await mkdtemp(join(tmpdir(), 'dateless-moves-'));
          try {
            const path = join(dir, `${label}.docx`);
            await writeFile(path, outputs[label]);
            const check = spawnSync(process.execPath, [SCHEMA_SCRIPT, path], { encoding: 'utf8' });
            expect(check.status, `${check.stdout}\n${check.stderr}`).toBe(0);
          } finally {
            await rm(dir, { recursive: true, force: true });
          }
        }
      }
    },
    400_000, // ~60 s locally; over 120 s under CI coverage instrumentation
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test(
    'date: null leaves no w:date in any part for an inserted text box or an inserted footnote',
    async () => {
      // The text-box story and the note body are marked by their own
      // lifecycle passes, apart from the main comparison; each must pass the
      // caller's date on rather than the current time.
      for (const [label, pair, storyRevisions] of [
        ['text box', await insertedTextBoxPair(), textBoxStoryInsertions],
        ['footnote', await insertedFootnotePair(), footnoteInsertions],
      ] as const) {
        {
          const dateless = (await compareDocuments(pair.original, pair.revised, { date: null })).document;
          expect((await storyRevisions(dateless)).length, label).toBeGreaterThan(0);
          const unexpected = (await datedElements(dateless)).filter(({ name, date }) =>
            !(MOVE_RANGE_START_NAMES.has(name) && date === MOVE_RANGE_NEUTRAL_DATE));
          expect(unexpected, label).toEqual([]);
        }
        {
          const dated = (await compareDocuments(pair.original, pair.revised, { date: FIXED_DATE })).document;
          const marked = await storyRevisions(dated);
          expect(marked.length, label).toBeGreaterThan(0);
          for (const revision of marked) expect(revision.getAttributeNS(W_NS, 'date'), label).toBe(FIXED_STAMP);
        }
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'a pre-dated insertion in the revised input keeps its w:date under date: null',
    async () => {
      const pair = await notesPair();
      const result = await compareDocuments(pair.original, pair.revised, { date: null });
      {
        const xml = (await storyParts(result.document)).get('word/document.xml')!;
        expect(xml).toMatch(new RegExp(`w:author="Prior Reviewer"[^>]*w:date="${PRIOR_STAMP}"|w:date="${PRIOR_STAMP}"[^>]*w:author="Prior Reviewer"`));
        expect(count(xml, /w:date="/g) - neutralMoveDates(xml)).toBe(count(xml, new RegExp(`w:date="${PRIOR_STAMP}"`, 'g')));
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'a pre-existing date written with a character reference is kept under date: null',
    async () => {
      const pair = await (async () => {
        const base = await notesPair();
        const archive = await DocxArchive.load(base.revised);
        const xml = await archive.getDocumentXml();
        archive.setDocumentXml(xml.replace(`w:date="${PRIOR_STAMP}"`, 'w:date="1901-01-01T00:00:00&#90;"'));
        return { original: base.original, revised: await archive.save() };
      })();
      const result = await compareDocuments(pair.original, pair.revised, { date: null });
      {
        const xml = (await storyParts(result.document)).get('word/document.xml')!;
        expect(xml).toMatch(/w:date="1901-01-01T00:00:00(Z|&#90;)"/);
        expect(count(xml, /w:date="/g) - neutralMoveDates(xml)).toBe(1);
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'an out-of-range character reference inside an XML comment does not break a dateless comparison',
    async () => {
      const pair = await (async () => {
        const base = await footerPair();
        const archive = await DocxArchive.load(base.revised);
        const xml = await archive.getDocumentXml();
        archive.setDocumentXml(xml.replace('<w:body>', '<w:body><!-- literal &#x110000; -->'));
        return { original: base.original, revised: await archive.save() };
      })();
      const result = await compareDocuments(pair.original, pair.revised, { date: null });
      expect(count((await storyParts(result.document)).get('word/document.xml')!, /w:date="/g)).toBe(0);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'an author whose name spells a date attribute is kept intact',
    async () => {
      const pair = await footerPair();
      const author = "Reviewer w:date='1901-01-01T00:00:00Z'";
      const result = await compareDocuments(pair.original, pair.revised, { date: null, author });
      {
        const archive = await DocxArchive.load(result.document);
        const doc = parseXml((await archive.getDocumentXml()));
        const revisions = Array.from(doc.getElementsByTagNameNS(W_NS, 'ins')).concat(Array.from(doc.getElementsByTagNameNS(W_NS, 'del')));
        expect(revisions.length).toBeGreaterThan(0);
        for (const revision of revisions) {
          expect(revision.getAttributeNS(W_NS, 'author')).toBe(author);
          expect(revision.hasAttributeNS(W_NS, 'date')).toBe(false);
        }
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'Accept All and Reject All of the dateless output equal the dated output',
    async () => {
      const pair = await notesPair();
      const run = await runBoth(pair);
      {
        const dated = run.datedParts.get('word/document.xml')!;
        const dateless = run.datelessParts.get('word/document.xml')!;
        expect(acceptAllChanges(dateless)).toBe(stripDates(acceptAllChanges(dated)));
        expect(rejectAllChanges(dateless)).toBe(rejectAllChanges(stripDates(dated)));
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'undefined dates revisions now and an explicit Date uses that Date',
    async () => {
      const pair = await footerPair();
      const before = Date.now();
      const implicit = await compareDocuments(pair.original, pair.revised);
      const explicit = await compareDocuments(pair.original, pair.revised, { date: FIXED_DATE });
      {
        const xml = (await storyParts(implicit.document)).get('word/document.xml')!;
        const stamps = [...xml.matchAll(/w:date="([^"]+)"/g)].map((match) => Date.parse(match[1]!));
        expect(stamps.length).toBeGreaterThan(0);
        for (const stamp of stamps) {
          expect(stamp).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000);
          expect(stamp).toBeLessThanOrEqual(Date.now());
        }
      }
      {
        const xml = (await storyParts(explicit.document)).get('word/document.xml')!;
        expect(count(xml, /w:date="/g)).toBe(count(xml, new RegExp(`w:date="${FIXED_STAMP}"`, 'g')));
        expect(count(xml, /w:date="/g)).toBeGreaterThan(0);
      }
      await expect(compareDocuments(pair.original, pair.revised, { date: new Date('nope') })).rejects.toThrow(TypeError);
    },
  );
});

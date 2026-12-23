/**
 * A footnote part's continuationNotice entry is a reserved note, like the
 * separator and continuation separator: no citation points at it, and
 * settings.xml (w:footnotePr) names it by id. When the two inputs' entries
 * differ only in revision-session markup (rsid, paraId), the id-collision pass
 * used to treat it as a colliding user note and give the original's copy a
 * fresh id. The redline then held two continuation notices, one under an id
 * settings.xml does not list, and LibreOffice paired every later footnote
 * citation with the wrong note text (nvca-coi-2024-to-2025, found by the
 * corpus reader oracle).
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { buildSyntheticDocx } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';
import { moveNotesOffReservedIds } from './noteRenumberAlignment.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** One cited footnote (id 2) after a continuationNotice entry (id 1) whose markup carries `rsid`. */
async function withContinuationNotice(noteText: string, rsid: string): Promise<Buffer> {
  const archive = await DocxArchive.load(await buildSyntheticDocx({
    paragraphs: ['Alpha anchor paragraph', 'Beta anchor paragraph'],
    footnoteOnParagraph: 0,
    footnoteText: noteText,
  }));
  const document = (await archive.getDocumentXml()).replace(/(footnoteReference\b[^>]*w:id=")1"/u, '$12"');
  const notes = (await archive.getFile('word/footnotes.xml'))!.replace(
    '<w:footnote w:id="1">',
    `<w:footnote w:type="continuationNotice" w:id="1"><w:p w:rsidR="${rsid}" w:rsidRDefault="${rsid}"/></w:footnote>` +
      '<w:footnote w:id="2">',
  );
  archive.setDocumentXml(document);
  archive.setFile('word/footnotes.xml', notes);
  return archive.save();
}

const FOOTNOTE_NS = `xmlns:w="${W}"`;

/** A package whose body cites `citations` in order and whose footnote part holds `notes` (id → text) plus a continuationNotice at id 3. */
async function withNotes(citations: string[], notes: Record<string, string>): Promise<Buffer> {
  const archive = await DocxArchive.load(await buildSyntheticDocx({
    paragraphs: ['Alpha anchor paragraph', 'Beta anchor paragraph'],
    footnoteOnParagraph: 0,
    footnoteText: 'placeholder',
  }));
  const body = citations.map((id, i) =>
    `<w:p><w:r><w:t xml:space="preserve">Clause ${i + 1} text </w:t></w:r><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="${id}"/></w:r></w:p>`).join('');
  archive.setDocumentXml(`<w:document ${FOOTNOTE_NS}><w:body>${body}<w:sectPr/></w:body></w:document>`);
  archive.setFile('word/footnotes.xml', `<w:footnotes ${FOOTNOTE_NS}>`
    + '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>'
    + '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>'
    + '<w:footnote w:type="continuationNotice" w:id="3"><w:p/></w:footnote>'
    + Object.entries(notes).map(([id, text]) => `<w:footnote w:id="${id}"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:footnote>`).join('')
    + '</w:footnotes>');
  return archive.save();
}

type NoteKind = 'footnote' | 'endnote';

/** A package whose clauses may cite a note, with a continuationNotice at `notice` when given. */
async function withClauses(
  kind: NoteKind, clauses: Array<{ text: string; note?: string }>, notes: Record<string, string>, notice?: string,
): Promise<Buffer> {
  const archive = await DocxArchive.load(await buildSyntheticDocx({
    paragraphs: ['Alpha anchor paragraph', 'Beta anchor paragraph'],
    ...(kind === 'footnote' ? { footnoteOnParagraph: 0, footnoteText: 'placeholder' } : { endnoteOnParagraph: 0, endnoteText: 'placeholder' }),
  }));
  const body = clauses.map(({ text, note }) =>
    `<w:p><w:r><w:t>${text}</w:t></w:r>${note === undefined ? '' : `<w:r><w:${kind}Reference w:id="${note}"/></w:r>`}</w:p>`).join('');
  archive.setDocumentXml(`<w:document ${FOOTNOTE_NS}><w:body>${body}<w:sectPr/></w:body></w:document>`);
  archive.setFile(`word/${kind}s.xml`, `<w:${kind}s ${FOOTNOTE_NS}>`
    + `<w:${kind} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${kind}>`
    + `<w:${kind} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${kind}>`
    + (notice === undefined ? '' : `<w:${kind} w:type="continuationNotice" w:id="${notice}"><w:p/></w:${kind}>`)
    + Object.entries(notes).map(([id, text]) => `<w:${kind} w:id="${id}"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:${kind}>`).join('')
    + `</w:${kind}s>`);
  return archive.save();
}

/** What each citation left by Accept All or Reject All leads to: the text of a note, or the type of a reserved entry. */
async function citedNotes(redline: Buffer, kind: NoteKind, project: (xml: string) => string): Promise<string[]> {
  const archive = await DocxArchive.load(redline);
  const notes = parseXml(project((await archive.getFile(`word/${kind}s.xml`))!));
  const byId = new Map(Array.from(notes.getElementsByTagNameNS(W, kind)).map((note) => [
    note.getAttributeNS(W, 'id'), note.getAttributeNS(W, 'type') || (note.textContent ?? ''),
  ]));
  expect(byId.size).toBe(notes.getElementsByTagNameNS(W, kind).length);
  return Array.from(parseXml(project(await archive.getDocumentXml())).getElementsByTagNameNS(W, `${kind}Reference`))
    .map((reference) => byId.get(reference.getAttributeNS(W, 'id')) ?? 'missing');
}

describe('reserved footnote entries in a comparison', () => {
  test('renumbering an unchanged note never reuses the continuationNotice id', async () => {
    // Original cites A (1) then B (2); revised deletes B and cites A as 2.
    // Aligning A to 2 frees B for a fresh id, which must skip the reserved 3.
    const original = await withNotes(['1', '2'], { 1: 'Note A stays the same', 2: 'Note B is deleted later' });
    const revised = await withNotes(['2'], { 2: 'Note A stays the same' });
    const { document } = await compareDocuments(original, revised, { author: 'Comparator', date: null });
    const archive = await DocxArchive.load(document);
    const notes = parseXml((await archive.getFile('word/footnotes.xml'))!);
    const ids = Array.from(notes.getElementsByTagNameNS(W, 'footnote')).map((note) => note.getAttributeNS(W, 'id'));
    expect(new Set(ids).size).toBe(ids.length);
    const cited = Array.from(parseXml(await archive.getDocumentXml()).getElementsByTagNameNS(W, 'footnoteReference'))
      .map((reference) => reference.getAttributeNS(W, 'id'));
    expect(cited).not.toContain('3');
    expect(cited.length).toBe(2);
  });

  test('keeps one continuationNotice under its own id when the two sides differ only in rsid', async () => {
    const original = await withContinuationNotice('The original note says one thing entirely', '00AA0001');
    const revised = await withContinuationNotice('A rewritten note now says something quite different', '00BB0002');
    const { document } = await compareDocuments(original, revised, { author: 'Comparator', date: null });
    const notes = parseXml((await (await DocxArchive.load(document)).getFile('word/footnotes.xml'))!);
    const reserved = Array.from(notes.getElementsByTagNameNS(W, 'footnote'))
      .filter((note) => note.getAttributeNS(W, 'type') === 'continuationNotice')
      .map((note) => note.getAttributeNS(W, 'id'));
    expect(reserved).toEqual(['1']);
  });

  // Word may give the continuation notice an id the other document uses for a
  // cited note. On nvca-spa-2024-to-2025 the deleted citation then led to the
  // notice, the note's text was in the redline nowhere, and Word reported
  // unreadable content. An edited note kept its text, but the redline lost the
  // notice, which settings.xml still named.
  describe.each(['footnote', 'endnote'] as const)('a cited %s whose id the other document reserves', (kind) => {
    const opening = { text: 'The opening clause is the same in both documents' };
    const closing = { text: 'The closing clause is the same in both documents' };
    const cited = { text: 'The seller shall deliver every certificate', note: '1' };

    test.each<{
      name: string; clauses: Array<{ text: string; note?: string }>; notes: Record<string, string>;
      accepted: string[]; originalTail?: Array<{ text: string; note?: string }>;
    }>([
      { name: 'is deleted', clauses: [opening, closing], notes: {}, accepted: [] },
      {
        name: 'is deleted beside a new note',
        clauses: [opening, { text: 'Governing law wording that is not related at all', note: '2' }, closing],
        notes: { 2: 'Another subject altogether' }, accepted: ['Another subject altogether'],
      },
      {
        name: 'is kept beside a new note',
        clauses: [opening, { text: 'Governing law wording that is not related at all', note: '2' }, { ...cited, note: '3' }, closing],
        notes: { 2: 'Another subject altogether', 3: 'Advice for counsel' }, accepted: ['Another subject altogether', 'Advice for counsel'],
      },
      {
        name: 'is cited twice and deleted once',
        clauses: [opening, { ...cited, note: '2' }, closing],
        notes: { 2: 'Advice for counsel' }, originalTail: [{ text: 'A second clause relies on the same advice', note: '1' }],
        accepted: ['Advice for counsel'],
      },
    ])('$name', async ({ clauses, notes, accepted, originalTail = [] }) => {
      // @conformance ECMA-376 edition 5, Part 1 § 17.11.14
      // @conformance ECMA-376 edition 5, Part 1 § 17.18.33
      const original = await withClauses(kind, [opening, cited, closing, ...originalTail], { 1: 'Advice for counsel' });
      const revised = await withClauses(kind, clauses, notes, '1');
      const { document } = await compareDocuments(original, revised, { author: 'Comparator', date: null });
      expect(await citedNotes(document, kind, rejectAllChanges)).toEqual(['Advice for counsel', ...originalTail.map(() => 'Advice for counsel')]);
      expect(await citedNotes(document, kind, acceptAllChanges)).toEqual(accepted);
      const entries = parseXml((await (await DocxArchive.load(document)).getFile(`word/${kind}s.xml`))!).getElementsByTagNameNS(W, kind);
      expect(Array.from(entries).filter((note) => note.getAttributeNS(W, 'type') === 'continuationNotice')
        .map((note) => note.getAttributeNS(W, 'id'))).toEqual(['1']);
    });

    test('is inserted', async () => {
      // @conformance ECMA-376 edition 5, Part 1 § 17.11.14
      const original = await withClauses(kind, [opening, closing], {}, '1');
      const revised = await withClauses(kind, [opening, cited, closing], { 1: 'Advice for counsel' });
      const { document } = await compareDocuments(original, revised, { author: 'Comparator', date: null });
      expect(await citedNotes(document, kind, acceptAllChanges)).toEqual(['Advice for counsel']);
      expect(await citedNotes(document, kind, rejectAllChanges)).toEqual([]);
    });

    test('is deleted when the other document reserves it for a continuation separator', async () => {
      // @conformance ECMA-376 edition 5, Part 1 § 17.18.33
      const original = await withClauses(kind, [opening, cited, closing], { 1: 'Advice for counsel' });
      const archive = await DocxArchive.load(await withClauses(kind, [opening, closing], {}));
      // LibreOffice numbers the separators 0 and 1.
      archive.setFile(`word/${kind}s.xml`, (await archive.getFile(`word/${kind}s.xml`))!
        .replace('w:id="0"', 'w:id="1"').replace('w:id="-1"', 'w:id="0"'));
      const { document } = await compareDocuments(original, await archive.save(), { author: 'Comparator', date: null });
      expect(await citedNotes(document, kind, rejectAllChanges)).toEqual(['Advice for counsel']);
    });

    // A notes part that cannot be read keeps its ids, so the text of the note
    // cannot be recovered. The comparison published without it.
    test('is refused when its notes part is malformed', async () => {
      const archive = await DocxArchive.load(await withClauses(kind, [opening, cited, closing], { 1: 'Advice for counsel' }));
      archive.setFile(`word/${kind}s.xml`, (await archive.getFile(`word/${kind}s.xml`))!.replace(`</w:${kind}s>`, `<w:broken></w:${kind}s>`));
      const revised = await withClauses(kind, [opening, closing], {}, '1');
      await expect(compareDocuments(await archive.save(), revised, { author: 'Comparator', date: null, errorDetail: 'full' })).rejects.toMatchObject({
        code: 'ANCILLARY_STORY_UNSAFE',
        issues: [expect.objectContaining({ code: 'NOTE_REFERENCE_IDENTITY_UNSAFE', locator: expect.objectContaining({ entryId: '1' }) })],
      });
    });

    test('does not refuse a citation whose note the original never defined', async () => {
      const original = await withClauses(kind, [opening, cited, closing], {});
      const revised = await withClauses(kind, [opening, closing], {}, '1');
      const { document } = await compareDocuments(original, revised, { author: 'Comparator', date: null });
      expect(await citedNotes(document, kind, acceptAllChanges)).toEqual([]);
    });

    test('does not refuse a document that already cites its own reserved entry', async () => {
      const citing = await withClauses(kind, [opening, cited, closing], {}, '1');
      const plain = await withClauses(kind, [opening, closing], {}, '1');
      const inserted = await compareDocuments(plain, citing, { author: 'Comparator', date: null });
      expect(await citedNotes(inserted.document, kind, acceptAllChanges)).toEqual(['continuationNotice']);
      const deleted = await compareDocuments(citing, plain, { author: 'Comparator', date: null });
      expect(await citedNotes(deleted.document, kind, rejectAllChanges)).toEqual(['continuationNotice']);
    });
  });

  describe('an endnote cited from a footnote', () => {
    const texts = ['The opening clause is the same in both documents', 'The seller shall deliver every certificate'];

    /** The second clause cites footnote 2, whose body cites endnote 1. */
    async function withEndnoteInFootnote(): Promise<DocxArchive> {
      const archive = await DocxArchive.load(await withClauses('endnote', texts.map((text) => ({ text })), { 1: 'Endnote advice' }));
      const withFootnote = await DocxArchive.load(await withClauses('footnote', [{ text: 'x', note: '2' }], { 2: 'Footnote advice' }));
      archive.setDocumentXml((await archive.getDocumentXml()).replace(`${texts[1]}</w:t></w:r>`, `${texts[1]}</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r>`));
      archive.setFile('word/footnotes.xml', (await withFootnote.getFile('word/footnotes.xml'))!
        .replace('Footnote advice</w:t></w:r>', 'Footnote advice</w:t></w:r><w:r><w:endnoteReference w:id="1"/></w:r>'));
      return archive;
    }

    test('moves with its citation', async () => {
      // @conformance ECMA-376 edition 5, Part 1 § 17.11.7
      const archive = await withEndnoteInFootnote();
      const revised = await DocxArchive.load(await withClauses('endnote', [{ text: texts[0]! }], {}, '1'));
      await moveNotesOffReservedIds(archive, revised);
      const endnotes = parseXml((await archive.getFile('word/endnotes.xml'))!).getElementsByTagNameNS(W, 'endnote');
      const citation = parseXml((await archive.getFile('word/footnotes.xml'))!).getElementsByTagNameNS(W, 'endnoteReference')[0]!;
      const id = citation.getAttributeNS(W, 'id');
      expect(id).toBe('2');
      expect(Array.from(endnotes).find((note) => note.getAttributeNS(W, 'id') === id)?.textContent).toBe('Endnote advice');
    });

    test('is refused when the endnotes part is malformed', async () => {
      const archive = await withEndnoteInFootnote();
      archive.setFile('word/endnotes.xml', (await archive.getFile('word/endnotes.xml'))!.replace('</w:endnotes>', '<w:broken></w:endnotes>'));
      const revised = await withClauses('endnote', [{ text: texts[0]! }], {}, '1');
      await expect(compareDocuments(await archive.save(), revised, { author: 'Comparator', date: null, errorDetail: 'full' })).rejects.toMatchObject({
        code: 'ANCILLARY_STORY_UNSAFE',
        issues: [expect.objectContaining({ code: 'NOTE_REFERENCE_IDENTITY_UNSAFE', locator: expect.objectContaining({ entryId: '1' }) })],
      });
    });
  });
});

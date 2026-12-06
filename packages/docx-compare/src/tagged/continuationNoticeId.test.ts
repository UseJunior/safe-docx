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

import { describe, expect } from 'vitest';
import { DocxArchive, buildSyntheticDocx, parseXml } from '@usejunior/docx-core';
import { testAllure } from '../testing/allure-test.js';
import { compareDocuments } from '../index.js';

const TEST_FEATURE = 'Reserved Footnote Entries';
const test = testAllure.epic('Document Comparison').withLabels({ feature: TEST_FEATURE });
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

describe('reserved footnote entries in a comparison', () => {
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
});

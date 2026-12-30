import { describe, expect, test } from 'vitest';
import { parseXml } from './xml.js';
import { DocxDocument } from './document.js';
import { DocxZip } from './zip.js';
import { getParagraphBookmarkId } from './bookmarks.js';
import { getParagraphText } from './text.js';
import { createRevisionContext } from '../revisions/emit.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';

// #1489: package-level accept/reject pruned the continuationNotice footnote as
// an orphan, leaving settings.xml w:footnotePr referencing a missing note.
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const DATE = 'w:author="A" w:date="2026-01-01T00:00:00Z"';
const special = (kind: 'footnote' | 'endnote') =>
  `<w:${kind} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${kind}>` +
  `<w:${kind} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${kind}>` +
  `<w:${kind} w:type="continuationNotice" w:id="1"><w:p><w:r><w:t>continued</w:t></w:r></w:p></w:${kind}>`;
const notesPart = (kind: 'footnote' | 'endnote', extra = '') =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:${kind}s xmlns:w="${W}">${special(kind)}${extra}</w:${kind}s>`;
const settingsXml =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="${W}">` +
  '<w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/><w:footnote w:id="1"/></w:footnotePr>' +
  '<w:endnotePr><w:endnote w:id="-1"/><w:endnote w:id="0"/><w:endnote w:id="1"/></w:endnotePr>' +
  '</w:settings>';

async function buildPackage(bodyXml: string): Promise<Buffer> {
  const zip = await DocxZip.load(await buildDocxFromBodyXml(bodyXml));
  zip.writeText('word/footnotes.xml', notesPart('footnote', '<w:footnote w:id="2"><w:p><w:r><w:t>real note</w:t></w:r></w:p></w:footnote>'));
  zip.writeText('word/endnotes.xml', notesPart('endnote'));
  zip.writeText('word/settings.xml', settingsXml);
  const rels = (await zip.readText('word/_rels/document.xml.rels')).replace('</Relationships>',
    `<Relationship Id="rIdFn" Type="${REL}/footnotes" Target="footnotes.xml"/>` +
    `<Relationship Id="rIdEn" Type="${REL}/endnotes" Target="endnotes.xml"/>` +
    `<Relationship Id="rIdSt" Type="${REL}/settings" Target="settings.xml"/></Relationships>`);
  zip.writeText('word/_rels/document.xml.rels', rels);
  return zip.toBuffer();
}

async function noteIds(buf: Uint8Array, kind: 'footnote' | 'endnote'): Promise<string[]> {
  const zip = await DocxZip.load(Buffer.from(buf));
  const doc = parseXml(await zip.readText(`word/${kind}s.xml`));
  return Array.from(doc.getElementsByTagNameNS(W, kind)).map(n => n.getAttributeNS(W, 'id') ?? '');
}

async function settingsRefsResolve(buf: Uint8Array): Promise<void> {
  const zip = await DocxZip.load(Buffer.from(buf));
  const settings = parseXml(await zip.readText('word/settings.xml'));
  for (const kind of ['footnote', 'endnote'] as const) {
    const live = new Set(await noteIds(buf, kind));
    const pr = settings.getElementsByTagNameNS(W, `${kind}Pr`).item(0)!;
    for (const ref of Array.from(pr.getElementsByTagNameNS(W, kind))) {
      expect(live.has(ref.getAttributeNS(W, 'id') ?? '')).toBe(true);
    }
  }
}

// Body: one deleted and one inserted reference to note 2. Each sweep removes
// one reference (so the orphan-prune pass runs) and keeps the other alive.
const BODY =
  `<w:p><w:r><w:t>Text</w:t></w:r><w:del w:id="10" ${DATE}><w:r><w:footnoteReference w:id="2"/></w:r></w:del></w:p>` +
  `<w:p><w:r><w:t>More</w:t></w:r><w:ins w:id="11" ${DATE}><w:r><w:footnoteReference w:id="2"/></w:r></w:ins></w:p>`;

describe('accept/reject keep settings-referenced special notes (#1489)', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.9
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
  test('acceptChanges keeps separator, continuationSeparator and continuationNotice notes', async () => {
    const doc = await DocxDocument.load(await buildPackage(BODY));
    await doc.acceptChanges();
    const out = (await doc.toBuffer({ cleanBookmarks: false })).buffer;
    expect(await noteIds(out, 'footnote')).toEqual(['-1', '0', '1', '2']);
    expect(await noteIds(out, 'endnote')).toEqual(['-1', '0', '1']);
    await settingsRefsResolve(out);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.11.9
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
  test('rejectChanges keeps separator, continuationSeparator and continuationNotice notes', async () => {
    const doc = await DocxDocument.load(await buildPackage(BODY));
    await doc.rejectChanges();
    const out = (await doc.toBuffer({ cleanBookmarks: false })).buffer;
    expect(await noteIds(out, 'footnote')).toEqual(['-1', '0', '1', '2']);
    expect(await noteIds(out, 'endnote')).toEqual(['-1', '0', '1']);
    await settingsRefsResolve(out);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.11.9
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
  test('an orphaned ordinary note is still pruned', async () => {
    const doc = await DocxDocument.load(await buildPackage(
      `<w:p><w:r><w:t>Text</w:t></w:r><w:del w:id="10" ${DATE}><w:r><w:footnoteReference w:id="2"/></w:r></w:del></w:p>`));
    await doc.acceptChanges();
    const out = (await doc.toBuffer({ cleanBookmarks: false })).buffer;
    expect(await noteIds(out, 'footnote')).toEqual(['-1', '0', '1']);
    await settingsRefsResolve(out);
  });
});

describe.each(['footnote', 'endnote'] as const)('accept/reject remove a %s only with its last reference (#2002, #1918, #2173)', (kind) => {
  // Note 2 is never referenced. The others are referenced only in A's deletion (3), insertion (4),
  // move source (5) or move destination (6). Note 7 moves: it is in the source and the destination.
  const ref = (id: number) => `<w:r><w:${kind}Reference w:id="${id}"/></w:r>`;
  const body =
    `<w:p><w:r><w:t>Text</w:t></w:r><w:del w:id="10" ${DATE}>${ref(3)}</w:del><w:ins w:id="11" ${DATE}>${ref(4)}</w:ins></w:p>` +
    `<w:p><w:moveFromRangeStart w:id="12" w:name="m" ${DATE}/><w:moveFrom w:id="13" ${DATE}><w:r><w:t>x</w:t></w:r>${ref(5)}${ref(7)}</w:moveFrom><w:moveFromRangeEnd w:id="12"/></w:p>` +
    `<w:p><w:moveToRangeStart w:id="14" w:name="m" ${DATE}/><w:moveTo w:id="15" ${DATE}><w:r><w:t>x</w:t></w:r>${ref(6)}${ref(7)}</w:moveTo><w:moveToRangeEnd w:id="14"/></w:p>`;
  const notes = [2, 3, 4, 5, 6, 7]
    .map(id => `<w:${kind} w:id="${id}"><w:p><w:r><w:t>note ${id}</w:t></w:r></w:p></w:${kind}>`).join('');

  // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
  test.each([
    ['acceptChanges', (doc: DocxDocument) => doc.acceptChanges(), ['2', '4', '6', '7']],
    ['rejectChanges', (doc: DocxDocument) => doc.rejectChanges(), ['2', '3', '5', '7']],
    ['acceptAIEdits', (doc: DocxDocument) => doc.acceptAIEdits({ author: 'A' }), ['2', '4', '6', '7']],
    ['rejectAIEdits', (doc: DocxDocument) => doc.rejectAIEdits({ author: 'A' }), ['2', '3', '5', '7']],
  ])('%s removes only the notes whose reference it removed', async (_name, sweep, kept) => {
    const zip = await DocxZip.load(await buildPackage(body));
    zip.writeText(`word/${kind}s.xml`, notesPart(kind, notes));
    const doc = await DocxDocument.load(await zip.toBuffer());
    await sweep(doc);
    const out = (await doc.toBuffer({ cleanBookmarks: false })).buffer;
    expect(await noteIds(out, kind)).toEqual(['-1', '0', '1', ...kept]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
  test.each([
    ['acceptChanges', (doc: DocxDocument) => doc.acceptChanges(), ['2', '3', '4', '6', '7']],
    ['rejectChanges', (doc: DocxDocument) => doc.rejectChanges(), ['2', '3', '4', '5', '7']],
  ])('%s removes the note of a move when nothing is deleted or inserted', async (_name, sweep, kept) => {
    const zip = await DocxZip.load(await buildPackage(body.slice(body.indexOf('<w:p><w:moveFromRangeStart'))));
    zip.writeText(`word/${kind}s.xml`, notesPart(kind, notes));
    const doc = await DocxDocument.load(await zip.toBuffer());
    await sweep(doc);
    const out = (await doc.toBuffer({ cleanBookmarks: false })).buffer;
    expect(await noteIds(out, kind)).toEqual(['-1', '0', '1', ...kept]);
  });

  test.each([
    ['acceptAIEdits', 'del'],
    ['rejectAIEdits', 'ins'],
  ] as const)('%s keeps a note that holds the change of another author', async (sweep, change) => {
    const zip = await DocxZip.load(await buildPackage(`<w:p><w:r><w:t>Text</w:t></w:r><w:${change} w:id="10" ${DATE}>${ref(3)}${ref(4)}</w:${change}></w:p>`));
    const foreign = '<w:ins w:id="20" w:author="B" w:date="2026-01-01T00:00:00Z"><w:r><w:t>by B</w:t></w:r></w:ins>';
    zip.writeText(`word/${kind}s.xml`, notesPart(kind, notes.replace('<w:r><w:t>note 3</w:t></w:r>', foreign)));
    const doc = await DocxDocument.load(await zip.toBuffer());
    await doc[sweep]({ author: 'A' });
    const out = (await doc.toBuffer({ cleanBookmarks: false })).buffer;
    expect(await noteIds(out, kind)).toEqual(['-1', '0', '1', '2', '3', '5', '6', '7']);
  });

  test('a note of the other kind with the same id stays', async () => {
    const other = kind === 'footnote' ? 'endnote' : 'footnote';
    const zip = await DocxZip.load(await buildPackage(`<w:p><w:r><w:t>Text</w:t></w:r><w:del w:id="10" ${DATE}>${ref(3)}</w:del></w:p>`));
    zip.writeText(`word/${kind}s.xml`, notesPart(kind, notes));
    zip.writeText(`word/${other}s.xml`, notesPart(other, notes.replaceAll(`w:${kind}`, `w:${other}`)));
    const doc = await DocxDocument.load(await zip.toBuffer());
    await doc.acceptChanges();
    const out = (await doc.toBuffer({ cleanBookmarks: false })).buffer;
    expect(await noteIds(out, kind)).toEqual(['-1', '0', '1', '2', '4', '5', '6', '7']);
    expect(await noteIds(out, other)).toEqual(['-1', '0', '1', '2', '3', '4', '5', '6', '7']);
  });

  test('the notes part is found through its relationship, not by its usual name', async () => {
    const zip = await DocxZip.load(await buildPackage(`<w:p><w:r><w:t>Text</w:t></w:r><w:del w:id="10" ${DATE}>${ref(3)}</w:del></w:p>`));
    zip.writeText('word/notes/moved.xml', notesPart(kind, notes));
    zip.writeText('word/_rels/document.xml.rels', (await zip.readText('word/_rels/document.xml.rels')).replace(`Target="${kind}s.xml"`, 'Target="notes/moved.xml"'));
    const doc = await DocxDocument.load(await zip.toBuffer());
    await doc.acceptChanges();
    const out = await DocxZip.load((await doc.toBuffer({ cleanBookmarks: false })).buffer);
    const text = await out.readText('word/notes/moved.xml');
    expect(text).not.toContain('note 3');
    expect(text).toContain('note 2');
  });
});

describe.each(['footnote', 'endnote'] as const)('a direct edit removes a %s with its last reference (#2185)', (kind) => {
  const ref = (id: number) => `<w:r><w:${kind}Reference w:id="${id}"/></w:r>`;
  const p = (text: string, more = '') => `<w:p><w:r><w:t>${text}</w:t></w:r>${more}</w:p>`;
  const cell = (content: string) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
  // Note 2 is never referenced, note 3 once, and note 4 in two paragraphs.
  const body = p('First', ref(4)) + p('Doomed', ref(3) + ref(4)) + p('Last');
  const notes = [2, 3, 4].map((id) => `<w:${kind} w:id="${id}"><w:p><w:r><w:t>note ${id}</w:t></w:r></w:p></w:${kind}>`).join('');
  const ctx = () => createRevisionContext({ author: 'A', date: '2026-01-01T00:00:00Z' });

  async function open(bodyXml = body, notesXml = notesPart(kind, notes)): Promise<DocxDocument> {
    const zip = await DocxZip.load(await buildPackage(bodyXml));
    zip.writeText(`word/${kind}s.xml`, notesXml);
    const doc = await DocxDocument.load(await zip.toBuffer());
    doc.insertParagraphBookmarks('t');
    return doc;
  }
  const idOf = (doc: DocxDocument, text: string) => getParagraphBookmarkId(doc.getParagraphs().find((el) => getParagraphText(el).startsWith(text))!)!;
  const left = async (doc: DocxDocument) => (await noteIds((await doc.toBuffer({ cleanBookmarks: false })).buffer, kind)).slice(3);

  // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
  test.each([
    ['deleteParagraph', (doc: DocxDocument) => { doc.deleteParagraph({ targetParagraphId: idOf(doc, 'Doomed') }); }, ['2', '4']],
    ['deleteParagraphs, both references of note 4', (doc: DocxDocument) => { doc.deleteParagraphs({ targetParagraphIds: [idOf(doc, 'First'), idOf(doc, 'Doomed')] }); }, ['2']],
    ['an edit that keeps the references', (doc: DocxDocument) => { doc.deleteParagraph({ targetParagraphId: idOf(doc, 'Last') }); }, ['2', '3', '4']],
  ])('%s', async (_name, edit, kept) => {
    const doc = await open();
    edit(doc);
    expect(await left(doc)).toEqual(kept);
  });

  test('the notes are those of Accept All of the tracked edit, and a tracked edit keeps them all until then', async () => {
    const [untracked, tracked] = [await open(), await open()];
    untracked.deleteParagraph({ targetParagraphId: idOf(untracked, 'Doomed') });
    tracked.deleteParagraph({ targetParagraphId: idOf(tracked, 'Doomed') }, ctx());
    expect(await left(tracked)).toEqual(['2', '3', '4']);
    await tracked.acceptChanges();
    expect(await left(tracked)).toEqual(await left(untracked));
  });

  test('replaceText removes the note when the replaced text spans its reference', async () => {
    const doc = await open(`<w:p><w:r><w:t>Alpha</w:t></w:r>${ref(3)}<w:r><w:t> Bravo</w:t></w:r></w:p>`);
    doc.replaceText({ targetParagraphId: idOf(doc, 'Alpha'), findText: 'Alpha Bravo', replaceText: 'Charlie' });
    expect(await left(doc)).toEqual(['2', '4']);
  });

  test('deleteTableRow removes the note of the row', async () => {
    const row = (text: string, more = '') => `<w:tr>${cell(p(text, more))}${cell(p('x'))}</w:tr>`;
    const doc = await open(`<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${row('Kept', ref(4))}${row('Row', ref(3))}</w:tbl>${p('End')}`);
    doc.deleteTableRow({ targetParagraphId: idOf(doc, 'Row') });
    expect(await left(doc)).toEqual(['2', '4']);
  });

  test.each([
    ['deleteTableColumn', (doc: DocxDocument) => { doc.deleteTableColumn({ anchorParagraphId: idOf(doc, 'Row'), columnIndex: 0 }); }, ['2']],
    ['absorbTableCell', (doc: DocxDocument) => { doc.absorbTableCell({ anchorParagraphId: idOf(doc, 'Row'), absorbSide: 'right' }); }, ['2', '4']],
  ])('%s removes the notes of the cells it removes', async (_name, edit, kept) => {
    const row = (text: string, id: number) => `<w:tr>${cell(p(text, ref(id)))}${cell(p('x'))}</w:tr>`;
    const doc = await open(`<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${row('Kept', 4)}${row('Row', 3)}</w:tbl>${p('End')}`);
    edit(doc);
    expect(await left(doc)).toEqual(kept);
  });

  test('a fork and its original keep their own notes', async () => {
    const doc = await open();
    const fork = doc.fork();
    fork.deleteParagraph({ targetParagraphId: idOf(fork, 'Doomed') });
    expect(await left(doc)).toEqual(['2', '3', '4']);
    expect(await left(fork)).toEqual(['2', '4']);
  });

  test('a note cited again in the same paragraph stays until both references go', async () => {
    const doc = await open(`<w:p><w:r><w:t>Alpha</w:t></w:r>${ref(3)}<w:r><w:t> Bravo</w:t></w:r>${ref(3)}<w:r><w:t> Charlie</w:t></w:r></w:p>`);
    doc.replaceText({ targetParagraphId: idOf(doc, 'Alpha'), findText: 'Alpha Bravo', replaceText: 'X' });
    expect(await left(doc)).toEqual(['2', '3', '4']);
    doc.replaceText({ targetParagraphId: idOf(doc, 'X'), findText: 'X Charlie', replaceText: 'Y' });
    expect(await left(doc)).toEqual(['2', '4']);
  });

  test('a refused edit removes no note', async () => {
    const doc = await open();
    expect(() => doc.deleteParagraphs({ targetParagraphIds: [idOf(doc, 'Doomed'), 'missing'] })).toThrow();
    expect(await left(doc)).toEqual(['2', '3', '4']);
  });
});

test('a damaged endnotes part refuses the edit and leaves the paragraph (#2185)', async () => {
  const zip = await DocxZip.load(await buildPackage('<w:p><w:r><w:t>Doomed</w:t></w:r><w:r><w:endnoteReference w:id="2"/></w:r></w:p><w:p><w:r><w:t>Plain</w:t></w:r></w:p><w:p/>'));
  zip.writeText('word/endnotes.xml', '<w:endnotes');
  const doc = await DocxDocument.load(await zip.toBuffer());
  doc.insertParagraphBookmarks('t');
  const [doomed, plain] = doc.getParagraphs().map((p) => getParagraphBookmarkId(p)!);
  expect(() => doc.deleteParagraph({ targetParagraphId: doomed! })).toThrow(/endnotes\.xml/);
  doc.deleteParagraph({ targetParagraphId: plain! });
  expect(doc.getParagraphs().map((p) => getParagraphText(p))).toEqual(['Doomed', '']);
});

test('an edit of a footnote that was not awaited does not bring back a removed note (#2185)', async () => {
  const doc = await DocxDocument.load(await buildDocxFromBodyXml('<w:p><w:r><w:t>Stays</w:t></w:r></w:p><w:p><w:r><w:t>Doomed</w:t></w:r></w:p>'));
  doc.insertParagraphBookmarks('t');
  const [stays, doomed] = doc.getParagraphs().map((p) => getParagraphBookmarkId(p)!);
  const { noteId } = await doc.addFootnote({ paragraphId: stays!, text: 'first words' });
  await doc.addFootnote({ paragraphId: doomed!, text: 'secret' });
  const part = { kind: 'footnote', noteId } as const;
  await doc.insertParagraphBookmarks('t', part);
  const targetParagraphId = (await doc.getPartParagraphs(part))[0]!.id!;
  for (const wait of [0, 1, 2, 3, 5]) {
    const fork = doc.fork();
    const pending = fork.replaceText({ part, targetParagraphId, findText: 'first', replaceText: 'other' });
    for (let i = 0; i < wait; i += 1) await Promise.resolve();
    fork.deleteParagraph({ targetParagraphId: doomed! });
    await pending;
    const notes = (await fork.getFootnotes()).map((note) => note.text).join();
    expect(notes).toContain('other words');
    expect(notes).not.toContain('secret');
    const saved = await DocxZip.load((await fork.toBuffer()).buffer);
    expect(await saved.readText('word/footnotes.xml')).not.toContain('secret');
  }
});

test('a footnote added in the session goes with its reference, and getFootnotes no longer returns it (#2185)', async () => {
  const doc = await DocxDocument.load(await buildDocxFromBodyXml('<w:p><w:r><w:t>Stays</w:t></w:r></w:p><w:p><w:r><w:t>Doomed</w:t></w:r></w:p>'));
  doc.insertParagraphBookmarks('t');
  const targetParagraphId = getParagraphBookmarkId(doc.getParagraphs()[1]!)!;
  await doc.addFootnote({ paragraphId: targetParagraphId, text: 'secret' });
  expect((await doc.getFootnotes()).map((note) => note.text)).toEqual([expect.stringContaining('secret')]);
  doc.deleteParagraph({ targetParagraphId });
  expect(await doc.getFootnotes()).toEqual([]);
  const zip = await DocxZip.load((await doc.toBuffer()).buffer);
  expect(await zip.readText('word/footnotes.xml')).not.toContain('secret');
});

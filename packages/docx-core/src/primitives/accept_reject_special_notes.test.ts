import { describe, expect, test } from 'vitest';
import { parseXml } from './xml.js';
import { DocxDocument } from './document.js';
import { DocxZip } from './zip.js';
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

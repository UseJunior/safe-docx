import { expect, vi } from 'vitest';
import { testAllure, allureJsonAttachment, type AllureBddContext } from '../testing/allure-test.js';
import { documentXmlFromBodyXml } from '../testing/ooxml-fixtures.js';
import {
  findParagraphByBookmarkId,
  getParagraphBookmarkId,
  insertParagraphBookmarks,
  insertSingleParagraphBookmark,
  type BookmarkReservation,
} from './bookmarks.js';
import { OOXML } from './namespaces.js';
import { getParagraphText } from './text.js';
import { parseXml } from './xml.js';

// Wrap (not replace) getParagraphText so the tests can see which paragraphs the
// bookmark allocator reads text from. The real implementation still runs.
vi.mock('./text.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./text.js')>();
  return { ...actual, getParagraphText: vi.fn(actual.getParagraphText) };
});

const test = testAllure.epic('Document Comparison').withLabels({ feature: 'Paragraph Bookmarks' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.13.6.2' });

const W = OOXML.W_NS;
const textReads = vi.mocked(getParagraphText);

function para(text: string, paraId?: string): string {
  const id = paraId ? ` w14:paraId="${paraId}"` : '';
  const run = text ? `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>` : '';
  return `<w:p${id}>${run}</w:p>`;
}

function parseBody(bodyXml: string): Document {
  return parseXml(documentXmlFromBodyXml(bodyXml));
}

function paragraphsOf(doc: Document): Element[] {
  return Array.from(doc.getElementsByTagNameNS(W, 'p'));
}

function bookmarkStarts(doc: Document): Array<{ id: string | null; name: string | null }> {
  return Array.from(doc.getElementsByTagNameNS(W, 'bookmarkStart')).map((el) => ({
    id: el.getAttributeNS(W, 'id'),
    name: el.getAttributeNS(W, 'name'),
  }));
}

/**
 * Paragraph indexes the allocator may read text from: each fallback
 * paragraph plus its document-order neighbours.
 */
function fallbackReadSet(paragraphCount: number, fallbackIndexes: number[]): number[] {
  const reads = new Set<number>();
  for (const i of fallbackIndexes) {
    reads.add(i);
    if (i > 0) reads.add(i - 1);
    if (i + 1 < paragraphCount) reads.add(i + 1);
  }
  return [...reads].sort((a, b) => a - b);
}

function readIndexes(paragraphs: Element[]): number[] {
  const indexes = textReads.mock.calls.map(([p]) => paragraphs.indexOf(p));
  return [...new Set(indexes)].sort((a, b) => a - b);
}

// Body mixing every naming path. Paragraph indexes in document order:
//  0 intrinsic id                  5 empty fallback (prev ``, next intrinsic text)
//  1 fallback, prev is intrinsic   6 intrinsic id 0000ABCD
//  2 empty fallback                7 same id in lowercase -> intrinsic collision, salted
//  3 empty fallback                8 already carries a _bk_ name -> skipped
//  4 empty fallback, same seed as 3 -> fallback collision, salted
//  9 table-cell fallback (ancestor signature differs from body paragraphs)
// 10 intrinsic id after the table  11 last paragraph, fallback with whitespace/case normalization
const MIXED_BODY = [
  para('Intrinsic heading', '1A2B3C4D'),
  para('Fallback after intrinsic'),
  para(''),
  para(''),
  para(''),
  para(''),
  para('Duplicate paraId', '0000ABCD'),
  para('Duplicate paraId again', '0000abcd'),
  `<w:bookmarkStart w:id="7" w:name="_bk_existing0001"/>${para('Already anchored')}<w:bookmarkEnd w:id="7"/>`,
  `<w:tbl><w:tr><w:tc>${para('Cell text')}</w:tc></w:tr></w:tbl>`,
  para('Cell text', '5E6F7A8B'),
  para('  Mixed   CASE  text '),
].join('');
const MIXED_FALLBACK_INDEXES = [1, 2, 3, 4, 5, 9, 11];

// Captured from the eager-neighbour implementation at 0e0e1191 (before #1617).
// Any change here means bookmark names, ids or collision salting drifted.
// Paragraphs 3/4 share the seed `fallback:text=|prev=|next=|ancestors=body`
// and paragraphs 6/7 share `intrinsic:w14:0000abcd`, so 4 and 7 take `|salt:1`.
const MIXED_EXPECTED: Array<{ id: string; name: string }> = [
  { id: '8', name: '_bk_e7312ec628' },
  { id: '9', name: '_bk_4c47b935a1' },
  { id: '10', name: '_bk_60c586dc1d' },
  { id: '11', name: '_bk_fbdc245170' },
  { id: '12', name: '_bk_04257d577b' },
  { id: '13', name: '_bk_db9b5e90b6' },
  { id: '14', name: '_bk_bd2a4b7e7f' },
  { id: '15', name: '_bk_d5f564ca8d' },
  { id: '7', name: '_bk_existing0001' },
  { id: '16', name: '_bk_e4e76ffacd' },
  { id: '17', name: '_bk_34bbe48215' },
  { id: '18', name: '_bk_15098875c2' },
];

const INTRINSIC_ONLY_EXPECTED: Array<{ id: string; name: string }> = [
  { id: '1', name: '_bk_1b9458ea44' },
  { id: '2', name: '_bk_5605c2859b' },
  { id: '3', name: '_bk_90159e2da4' },
  { id: '4', name: '_bk_b0a2c0119e' },
];

const SINGLE_EXPECTED: Record<string, string> = {
  intrinsic: '_bk_e7312ec628',
  fallback: '_bk_4c47b935a1',
  emptyFirst: '_bk_fbdc245170',
  emptyCollision: '_bk_04257d577b',
  tableCell: '_bk_e4e76ffacd',
  last: '_bk_15098875c2',
  detached: '_bk_4fe084c219',
};

const SINGLE_EXPECTED_STARTS: Array<{ id: string; name: string }> = [
  { id: '8', name: '_bk_e7312ec628' },
  { id: '9', name: '_bk_4c47b935a1' },
  { id: '10', name: '_bk_fbdc245170' },
  { id: '11', name: '_bk_04257d577b' },
  { id: '7', name: '_bk_existing0001' },
  { id: '12', name: '_bk_e4e76ffacd' },
  { id: '13', name: '_bk_15098875c2' },
];

test('canonical lookup returns the first matching element across table boundaries', async ({ given, when, then }: AllureBddContext) => {
  const doc = await given('a table cell and a later body paragraph with the same bookmark name', () =>
    parseBody([
      '<w:tbl><w:tr><w:tc>',
      `<w:bookmarkStart w:id="1" w:name="_bk_shared"/>${para('Cell')}<w:bookmarkEnd w:id="1"/>`,
      '</w:tc></w:tr></w:tbl>',
      `<w:bookmarkStart w:id="2" w:name="_bk_shared"/>${para('Body')}<w:bookmarkEnd w:id="2"/>`,
    ].join('')),
  );
  const match = await when('the shared name is resolved', () => findParagraphByBookmarkId(doc, '_bk_shared'));
  await then('the original cell paragraph wins in document order', () => {
    expect(match).toBe(paragraphsOf(doc)[0]);
  });
});

test('paragraph bookmark names and ids are unchanged on a mixed intrinsic/fallback document', async ({ given, when, then }: AllureBddContext) => {
  let doc!: Document;
  await given('paragraphs with and without w14:paraId, duplicate ids, repeated empty paragraphs and a table cell', () => {
    doc = parseBody(MIXED_BODY);
  });
  await when('paragraph bookmarks are inserted', () => {
    textReads.mockClear();
    expect(insertParagraphBookmarks(doc, 'mixed')).toEqual({ indexedParagraphs: 12 });
  });
  await then('every bookmark matches the pinned name and id, and only fallback seeds read paragraph text', async () => {
    const starts = bookmarkStarts(doc);
    expect(starts).toEqual(MIXED_EXPECTED);
    expect(new Set(starts.map((s) => s.name)).size).toBe(starts.length);
    const paragraphs = paragraphsOf(doc);
    expect(readIndexes(paragraphs)).toEqual(fallbackReadSet(paragraphs.length, MIXED_FALLBACK_INDEXES));
    // One read of each fallback paragraph and of each of its neighbours: six
    // interior fallback paragraphs x 3, plus the last paragraph (no next) x 2.
    expect(textReads).toHaveBeenCalledTimes(20);
    await allureJsonAttachment('Bookmarks', starts);
  });
});

test('paragraphs carrying w14:paraId never read neighbour text', async ({ given, when, then }: AllureBddContext) => {
  let doc!: Document;
  await given('a document where every paragraph has a w14:paraId', () => {
    doc = parseBody([
      para('First', '11111111'),
      para('Second', '22222222'),
      para('', '33333333'),
      para('Fourth', '44444444'),
    ].join(''));
  });
  await when('paragraph bookmarks are inserted', () => {
    textReads.mockClear();
    insertParagraphBookmarks(doc, 'intrinsic-only');
  });
  await then('no paragraph text is extracted and names are the pinned intrinsic-id names', () => {
    expect(textReads).not.toHaveBeenCalled();
    expect(bookmarkStarts(doc)).toEqual(INTRINSIC_ONLY_EXPECTED);
  });
});

test('reservation-backed insertion keeps the pinned names and advances the shared numeric id', async ({ given, when, then }: AllureBddContext) => {
  let doc!: Document;
  let reservation!: BookmarkReservation;
  await given('a reservation that already holds names and a high next id', () => {
    doc = parseBody(MIXED_BODY);
    reservation = { usedNames: new Set(['_bk_existing0001']), nextNumericId: 40 };
  });
  await when('paragraph bookmarks are inserted against the reservation', () => {
    insertParagraphBookmarks(doc, 'reserved', reservation);
  });
  await then('names match the unreserved run, ids continue from the reservation', () => {
    const starts = bookmarkStarts(doc);
    expect(starts.map((s) => s.name)).toEqual(MIXED_EXPECTED.map((s) => s.name));
    expect(starts.filter((s) => s.name !== '_bk_existing0001').map((s) => s.id)).toEqual(
      Array.from({ length: 11 }, (_, k) => String(40 + k)),
    );
    expect(reservation.nextNumericId).toBe(51);
  });
});

test('single-paragraph insertion keeps pinned names for intrinsic, fallback, colliding and detached paragraphs', async ({ given, when, then }: AllureBddContext) => {
  let doc!: Document;
  let paragraphs!: Element[];
  const names: Record<string, string> = {};
  const reads: Record<string, number[]> = {};
  const readCounts: Record<string, number> = {};
  await given('the mixed document before any bookmark insertion', () => {
    doc = parseBody(MIXED_BODY);
    paragraphs = paragraphsOf(doc);
  });
  await when('single bookmarks are inserted one paragraph at a time', () => {
    const insert = (label: string, p: Element) => {
      textReads.mockClear();
      names[label] = insertSingleParagraphBookmark(doc, p);
      reads[label] = readIndexes(paragraphs);
      readCounts[label] = textReads.mock.calls.length;
    };
    insert('intrinsic', paragraphs[0]!);
    insert('fallback', paragraphs[1]!);
    insert('emptyFirst', paragraphs[3]!);
    insert('emptyCollision', paragraphs[4]!);
    insert('tableCell', paragraphs[9]!);
    insert('last', paragraphs[11]!);

    // A paragraph whose parent is not attached to the document: no neighbours.
    const detachedBody = doc.createElementNS(W, 'w:body');
    const detached = doc.createElementNS(W, 'w:p');
    const run = doc.createElementNS(W, 'w:r');
    const t = doc.createElementNS(W, 'w:t');
    t.appendChild(doc.createTextNode('Detached'));
    run.appendChild(t);
    detached.appendChild(run);
    detachedBody.appendChild(detached);
    insert('detached', detached);
  });
  await then('names are pinned, intrinsic ids read no text, and fallback reads only the paragraph and its neighbours', async () => {
    expect(names).toEqual(SINGLE_EXPECTED);
    expect(reads).toEqual({
      intrinsic: [],
      fallback: [0, 1, 2],
      emptyFirst: [2, 3, 4],
      emptyCollision: [3, 4, 5],
      tableCell: [8, 9, 10],
      last: [10, 11],
      detached: [-1],
    });
    expect(readCounts).toEqual({
      intrinsic: 0, fallback: 3, emptyFirst: 3, emptyCollision: 3, tableCell: 3, last: 2, detached: 1,
    });
    expect(getParagraphBookmarkId(paragraphs[4]!)).toBe(SINGLE_EXPECTED.emptyCollision);
    // The detached paragraph's bookmark lands in its detached parent, so only
    // the attached ones are visible from the document.
    expect(bookmarkStarts(doc)).toEqual(SINGLE_EXPECTED_STARTS);
    await allureJsonAttachment('Single-paragraph names', names);
  });
});

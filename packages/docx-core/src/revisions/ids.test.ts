import { describe, expect, test } from 'vitest';
import { OOXML } from '../primitives/namespaces.js';
import { parseXml } from '../primitives/xml.js';
import { DocxDocument } from '../primitives/document.js';
import { DocxZip } from '../primitives/zip.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import {
  allocateRevisionId,
  canonicalRevisionId,
  createRevisionIdState,
  inferStartingRevisionIdState,
  reserveRevisionId,
  reserveRevisionIds,
} from './ids.js';

const W = OOXML.W_NS;
const MAX = Number.MAX_SAFE_INTEGER;

describe('canonicalRevisionId', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.18.10
  test('reads 1, 01, +1 and a padded 1 as one identifier and ignores non-integers', () => {
    for (const spelling of ['1', '01', '+1', ' 1 ', '001']) expect(canonicalRevisionId(spelling), spelling).toBe('1');
    expect(canonicalRevisionId('-0')).toBe('0');
    expect(canonicalRevisionId('9007199254740993')).toBe('9007199254740993');
    for (const value of ['', 'abc', '7x', '1.5', '1e3', '0x10', '+', '--1']) {
      expect(canonicalRevisionId(value), value).toBeNull();
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.18.10
  test('a reserved 01 or +1 keeps allocation off 1; a non-integer reserves nothing', () => {
    for (const spelling of ['01', '+1']) {
      const state = createRevisionIdState();
      reserveRevisionId(state, spelling);
      expect(state.reserved).toEqual(new Set(['1']));
      expect(allocateRevisionId(state)).toBe(2);
    }
    const state = createRevisionIdState();
    reserveRevisionId(state, '7x');
    expect(state.reserved).toBeUndefined();
    expect(allocateRevisionId(state)).toBe(1);
  });
});

describe('reserveRevisionIds', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
  test('reserves every numeric w:id: bookmarks, comments, notes and revisions, the root included', () => {
    const doc = parseXml(
      `<w:body xmlns:w="${W}" w:id="3"><w:p><w:ins w:id="4" w:author="A"><w:r><w:t>x</w:t></w:r></w:ins>`
      + '<w:bookmarkStart w:id="40" w:name="b"/><w:bookmarkEnd w:id="40"/>'
      + '<w:commentRangeStart w:id="30"/><w:commentRangeEnd w:id="30"/>'
      + '<w:r><w:footnoteReference w:id="20"/></w:r></w:p></w:body>',
    );
    const state = createRevisionIdState();
    reserveRevisionIds(state, doc);
    expect(state.reserved).toEqual(new Set(['3', '4', '20', '30', '40']));
    expect(allocateRevisionId(state)).toBe(41);

    const element = createRevisionIdState();
    reserveRevisionIds(element, doc.documentElement);
    expect(element.reserved!.has('3')).toBe(true);
  });

  test('a w:id set without a namespace URI is read by its qualified name', () => {
    const doc = parseXml(`<w:p xmlns:w="${W}"/>`);
    doc.documentElement.setAttribute('w:id', '12');
    const state = createRevisionIdState();
    reserveRevisionIds(state, doc);
    expect(allocateRevisionId(state)).toBe(13);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5
  test('a document whose bookmark id is above every revision id seeds above the bookmark', async () => {
    const zip = await DocxZip.load(await buildDocxFromBodyXml(
      '<w:p><w:ins w:id="2" w:author="Human"><w:r><w:t>Body</w:t></w:r></w:ins>'
      + '<w:bookmarkStart w:id="90" w:name="mark"/><w:bookmarkEnd w:id="90"/></w:p>',
    ));
    zip.writeText('word/comments.xml', `<w:comments xmlns:w="${W}"><w:comment w:id="120" w:author="R"><w:p/></w:comment></w:comments>`);
    zip.writeText('word/footnotes.xml', `<w:footnotes xmlns:w="${W}"><w:footnote w:id="150"><w:p/></w:footnote></w:footnotes>`);
    const document = await DocxDocument.load(await zip.toBuffer());
    expect(inferStartingRevisionIdState(...await document.getRevisionSeedDocuments()).nextId).toBe(151);
  });

  test('always leaves a reserved set, even when nothing is found', () => {
    expect(inferStartingRevisionIdState(parseXml('<root/>')).reserved).toEqual(new Set());
  });
});

describe('allocateRevisionId at the 2^53 ceiling', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.18.10
  test('an identifier at or past 2^53 never moves the counter and is never returned', () => {
    const state = createRevisionIdState();
    reserveRevisionId(state, '9007199254740993');
    reserveRevisionId(state, '9007199254740992');
    expect(state.nextId).toBe(1);
    expect(allocateRevisionId(state)).toBe(1);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5
  test('returns only safe integers and restarts from 1 skipping taken identifiers', () => {
    const doc = parseXml(
      `<root xmlns:w="${W}"><w:ins w:id="${MAX - 1}"/><w:ins w:id="1"/><w:bookmarkStart w:id="3"/><w:del w:id="+2"/></root>`,
    );
    const state = inferStartingRevisionIdState(doc);
    const ids = Array.from({ length: 4 }, () => allocateRevisionId(state));
    expect(ids).toEqual([MAX, 4, 5, 6]);
    for (const id of ids) expect(Number.isSafeInteger(id)).toBe(true);
    // The identifiers handed out before the restart stay taken.
    expect(state.reserved!.has(String(MAX))).toBe(true);
  });

  test('a seeded state whose counter reaches the ceiling restarts instead of throwing', () => {
    const state = inferStartingRevisionIdState(parseXml('<root/>'));
    state.nextId = MAX;
    expect([allocateRevisionId(state), allocateRevisionId(state)]).toEqual([MAX, 1]);
    const reserved = createRevisionIdState();
    reserveRevisionIds(reserved);
    reserved.nextId = MAX + 1;
    expect(allocateRevisionId(reserved)).toBe(1);
  });

  test('a state with no reserved set throws at the ceiling instead of repeating an identifier', () => {
    const state = createRevisionIdState(MAX);
    expect(allocateRevisionId(state)).toBe(MAX);
    expect(() => allocateRevisionId(state)).toThrow(RangeError);
    expect(state.nextId).toBe(MAX + 1);
  });
});

describe('allocateRevisionId below 1', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.18.10
  test.each([0, -1, -MAX, Number.NaN, 0.5, 2.5])(
    'a counter of %s starts at 1, with a reserved set or without',
    (start) => {
      const bare = createRevisionIdState(start);
      expect([allocateRevisionId(bare), allocateRevisionId(bare)]).toEqual([1, 2]);
      const seeded = createRevisionIdState(start);
      reserveRevisionId(seeded, '1');
      seeded.nextId = start;
      expect([allocateRevisionId(seeded), allocateRevisionId(seeded)]).toEqual([2, 3]);
    },
  );
});

/**
 * The revision identifiers a comparison writes, read from the output package.
 *
 * Every revision carries "a unique revision identifier", and the shared
 * `w:id` attribute identifies "an annotation within a WordprocessingML
 * document". Comparison takes every new identifier from docx-core's
 * per-story identifier state, which reserves each numeric `w:id` the inputs
 * hold (revisions, bookmarks and comments alike), allocates only safe
 * integers of at least 1, and is shared from tagged-tree construction (move
 * ranges) through serialization, which also takes the identifiers of the
 * bookmarks it creates there. A range start and its end carry the identifier
 * allocated once for them.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { buildSyntheticDocx } from '@usejunior/docx-core/testing';
import { buildDocxFromBodyXml, buildDocxWithDefaultHeaderXml } from '../testing/ooxml-fixtures.js';
import { duplicateRevisionIdsInPackage, REVISION_ANNOTATION_NAMES } from '../testing/revisionIdUniqueness.js';
import { compareDocuments } from '../index.js';
import { buildTaggedTreePublication } from './taggedTreeShadow.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const OPTIONS = { author: 'Comparator', date: new Date('2026-12-20T00:00:00Z') };
const BOOKMARK_LOCALS = new Set(['bookmarkStart', 'bookmarkEnd']);
const COMMENT_LOCALS = new Set(['commentRangeStart', 'commentRangeEnd', 'commentReference', 'comment']);
const SENTENCES = [
  'The Company shall deliver the audited financial statements within ninety days after each fiscal year.',
  'Each Investor may inspect the books and records of the Company during normal business hours.',
  'The Board shall consist of five directors elected in accordance with the Voting Agreement.',
  'No Party may assign this Agreement without the prior written consent of the other Parties.',
  'This Agreement is governed by the laws of the State of Delaware without regard to conflicts rules.',
];
const edit = (sentence: string): string => sentence.replace('shall', 'must').replace('the', 'each');
const paragraph = (text: string): string => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

interface IdMarker {
  part: string;
  local: string;
  id: string;
  name: string | null;
}

/** Every `w:id`-carrying WordprocessingML element in the package's XML parts, in document order. */
async function idMarkers(buffer: Buffer): Promise<IdMarker[]> {
  const archive = await DocxArchive.load(buffer);
  const markers: IdMarker[] = [];
  for (const part of archive.listFiles().filter((path) => path.startsWith('word/') && path.endsWith('.xml'))) {
    const xml = await archive.getFile(part);
    if (!xml) continue;
    for (const element of Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, '*'))) {
      if (!element.hasAttributeNS(W_NS, 'id')) continue;
      markers.push({
        part,
        local: element.localName,
        id: element.getAttributeNS(W_NS, 'id')!,
        name: element.getAttributeNS(W_NS, 'name') || null,
      });
    }
  }
  return markers;
}

const ofKinds = (markers: readonly IdMarker[], locals: ReadonlySet<string>): IdMarker[] =>
  markers.filter((marker) => locals.has(marker.local));
const revisionIds = (markers: readonly IdMarker[]): string[] =>
  ofKinds(markers, REVISION_ANNOTATION_NAMES).map((marker) => marker.id);

describe('comparison revision identifiers (#1911)', () => {
  // Were bookmarks left unreserved, the first revisions the comparison of
  // these documents writes would take identifiers 5 to 8; were the comment
  // left unreserved (bookmarks 2 and 3 reserved), 8 to 11. Each case puts the
  // annotation under test there.
  const ANNOTATION_CASES = [
    { label: 'bookmarks', commentId: '1', bookmarkIds: [6, 7] },
    { label: 'a comment', commentId: '9', bookmarkIds: [2, 3] },
  ] as const;
  for (const { label, commentId, bookmarkIds } of ANNOTATION_CASES) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
    test(`writes no revision identifier that ${label} in the inputs hold`, async () => {
      const build = async (paragraphs: string[]): Promise<Buffer> => {
        const archive = await DocxArchive.load(await buildSyntheticDocx({
          paragraphs,
          commentOnParagraph: 0,
          bookmarkOnParagraph: { paragraph: 1, name: 'Second', id: bookmarkIds[0] },
          siblingBookmarkBefore: { index: 2, name: 'Third', id: bookmarkIds[1] },
        }));
        // The fixture numbers its comment 1; give it `commentId`.
        for (const part of ['word/document.xml', 'word/comments.xml']) {
          const xml = (await archive.getFile(part))!;
          archive.setFile(part, xml.replace(/(<w:comment(?:RangeStart|RangeEnd|Reference)? w:id=")1"/gu, `$1${commentId}"`));
        }
        return archive.save();
      };
      const original = await build(SENTENCES);
      const revised = await build([...SENTENCES.map(edit), 'A new closing paragraph.']);
      const result = await compareDocuments(original, revised, OPTIONS);
      const markers = await idMarkers(result.document);
      const annotationIds = new Set(
        [...markers, ...await idMarkers(original), ...await idMarkers(revised)]
          .filter((marker) => BOOKMARK_LOCALS.has(marker.local) || COMMENT_LOCALS.has(marker.local))
          .map((marker) => marker.id),
      );
      expect([...annotationIds].sort()).toEqual([commentId, ...bookmarkIds.map(String)].sort());
      expect(ofKinds(markers, COMMENT_LOCALS).map((marker) => marker.id)).toEqual(Array(4).fill(commentId));
      const written = revisionIds(markers);
      expect(written.length).toBeGreaterThan(0);
      expect(written.filter((id) => annotationIds.has(id))).toEqual([]);
      expect(await duplicateRevisionIdsInPackage(result.document)).toEqual([]);
    });
  }

  // A moved paragraph's bookmark is kept at the destination and renamed at
  // the source under a new identifier, from the state the move ranges and
  // revisions use. The moved bookmark holds identifier 1, so a separate
  // allocator that starts at 1 would repeat it, and one that starts above the
  // inputs' highest bookmark identifier would take the first move range's, 2.
  for (const { label, date } of [{ label: 'dated', date: OPTIONS.date }, { label: 'dateless', date: null }]) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
    test(`gives a bookmark it creates no identifier that a ${label} move range or revision holds`, async () => {
      const moved = `<w:p><w:bookmarkStart w:id="1" w:name="Moved"/><w:r><w:t xml:space="preserve">${SENTENCES[1]}</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>`;
      const [first, , third, fourth] = SENTENCES.map(paragraph);
      const original = await buildDocxFromBodyXml(`${moved}${first}${third}${fourth}`);
      const revised = await buildDocxFromBodyXml(`${first}${third}${moved}${paragraph(edit(SENTENCES[3]!))}`);
      const result = await compareDocuments(original, revised, { ...OPTIONS, date, detectMoves: true });
      const markers = await idMarkers(result.document);
      const idsOf = (local: string): string[] =>
        markers.filter((marker) => marker.local === local).map((marker) => marker.id).sort();
      const bookmarkIds = new Set(idsOf('bookmarkStart'));
      expect(idsOf('bookmarkStart')).toHaveLength(2);
      expect(bookmarkIds.size).toBe(2);
      expect(idsOf('bookmarkEnd')).toEqual(idsOf('bookmarkStart'));
      expect(markers.some((marker) => marker.local === 'moveFromRangeStart')).toBe(true);
      expect(revisionIds(markers).filter((id) => bookmarkIds.has(id))).toEqual([]);
    });
  }

  // `1.0` is not an integer, so nothing reserves it and the comparison still
  // allocates 1. Read as the number 1, the earlier reviewer's paragraph
  // deletion would pass for one this comparison wrote, whose mark may move to
  // the paragraph before it, and Accept All or Reject All would then resolve
  // a different paragraph break than the reviewer deleted.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.18.10
  test('leaves an earlier paragraph deletion with identifier 1.0 on its own paragraph', async () => {
    const earlier = 'w:author="Earlier" w:date="2024-06-01T00:00:00Z"';
    const pending = `<w:p><w:pPr><w:rPr><w:del w:id="1.0" ${earlier}/></w:rPr></w:pPr><w:del w:id="2.0" ${earlier}><w:r><w:delText xml:space="preserve">${SENTENCES[1]}</w:delText></w:r></w:del></w:p>`;
    const original = await buildDocxFromBodyXml(`${paragraph(SENTENCES[0]!)}${pending}${paragraph(SENTENCES[2]!)}`);
    const revised = await buildDocxFromBodyXml(`${paragraph(SENTENCES[0]!)}${pending}${paragraph(edit(SENTENCES[2]!))}`);
    const result = await compareDocuments(original, revised, OPTIONS);
    const document = parseXml(await (await DocxArchive.load(result.document)).getDocumentXml());
    const marked = Array.from(document.getElementsByTagNameNS(W_NS, 'p')).filter((candidate) =>
      Array.from(candidate.getElementsByTagNameNS(W_NS, 'del')).some((del) => del.getAttributeNS(W_NS, 'id') === '1.0'));
    expect(marked.map((candidate) => candidate.textContent)).toEqual([SENTENCES[1]]);
  });

  // Read before the story is finalized, where repeated revision identifiers
  // are renumbered: that repair would hide two revisions written with one
  // identifier. A state without the inputs' identifiers would put the move
  // ranges on bookmarks 1 to 3; one that serialization does not share would
  // put them on the first revisions it writes.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  test('writes move ranges, revisions and bookmarks from one identifier state', () => {
    const bookmark = (id: number): string => `<w:bookmarkStart w:id="${id}" w:name="Mark${id}"/><w:bookmarkEnd w:id="${id}"/>`;
    const story = (title: string, sentences: readonly string[]): string =>
      `<w:document xmlns:w="${W_NS}"><w:body>${[title, ...sentences].map(paragraph).join('')}<w:p>${[1, 2, 3].map(bookmark).join('')}</w:p></w:body></w:document>`;
    const publication = buildTaggedTreePublication({
      originalXml: story('Original title', SENTENCES),
      revisedXml: story('Revised title', [...SENTENCES].reverse()),
      ...OPTIONS,
      detectMoves: true,
    });
    const elements = Array.from(parseXml(publication.xml).getElementsByTagNameNS(W_NS, '*'));
    const ids = (locals: ReadonlySet<string>): string[] => elements
      .filter((element) => locals.has(element.localName))
      .map((element) => element.getAttributeNS(W_NS, 'id')!);
    expect(ids(new Set(['moveFromRangeStart', 'moveToRangeStart']))).toHaveLength(8);
    expect(ids(new Set(['ins', 'del'])).length).toBeGreaterThan(0);
    const written = ids(REVISION_ANNOTATION_NAMES);
    expect(new Set(written).size).toBe(written.length);
    const bookmarkIds = new Set(ids(BOOKMARK_LOCALS));
    expect(bookmarkIds).toEqual(new Set(['1', '2', '3']));
    expect(written.filter((id) => bookmarkIds.has(id))).toEqual([]);
  });

  // Word numbers the HTML div records of `word/webSettings.xml` with large
  // random values. Each case reaches one place that reads the whole package
  // for held identifiers: note marking, text-box marking, whole header
  // marking, and the floor of a nested story comparison.
  const textBox = (text: string): string =>
    `<w:r><w:pict><v:shape style="width:200pt;height:60pt"><v:textbox><w:txbxContent>${paragraph(text)}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`;
  const boxed = (box: string): Promise<Buffer> => buildDocxFromBodyXml(
    `<w:p><w:r><w:t>Box: </w:t></w:r>${box}</w:p>${paragraph(SENTENCES[0]!)}`,
    [],
    { namespaces: { v: 'urn:schemas-microsoft-com:vml' } },
  );
  const WEB_SETTINGS_CASES = [
    {
      label: 'an added footnote',
      original: () => buildSyntheticDocx({ paragraphs: SENTENCES }),
      revised: () => buildSyntheticDocx({ paragraphs: SENTENCES, footnoteOnParagraph: 1 }),
    },
    { label: 'a removed text box', original: () => boxed(textBox('Box text.')), revised: () => boxed('') },
    { label: 'an edited text box', original: () => boxed(textBox('Box text.')), revised: () => boxed(textBox('Box text, revised.')) },
    {
      label: 'an added header',
      original: () => buildDocxFromBodyXml(paragraph(SENTENCES[0]!)),
      revised: () => buildDocxWithDefaultHeaderXml(paragraph(SENTENCES[0]!), paragraph('Header text.')),
    },
  ];
  for (const { label, original, revised } of WEB_SETTINGS_CASES) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5
    test(`does not count web settings div identifiers when it marks ${label}`, async () => {
      const withWebSettings = async (document: Buffer): Promise<Buffer> => {
        const archive = await DocxArchive.load(document);
        archive.setFile('word/webSettings.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
          + `<w:webSettings xmlns:w="${W_NS}"><w:divs><w:div w:id="2147483000"><w:bodyDiv w:val="1"/></w:div></w:divs></w:webSettings>`);
        const relationships = (await archive.getFile('word/_rels/document.xml.rels'))
          ?? '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
        archive.setFile('word/_rels/document.xml.rels', relationships
          .replace(/<Relationships([^>]*)\/>/u, '<Relationships$1></Relationships>')
          .replace('</Relationships>', '<Relationship Id="rIdWebSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/webSettings" Target="webSettings.xml"/></Relationships>'));
        archive.setFile('[Content_Types].xml', (await archive.getFile('[Content_Types].xml'))!.replace('</Types>',
          '<Override PartName="/word/webSettings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.webSettings+xml"/></Types>'));
        return archive.save();
      };
      const result = await compareDocuments(
        await withWebSettings(await original()), await withWebSettings(await revised()), OPTIONS,
      );
      const markers = await idMarkers(result.document);
      expect(markers.some(({ local, id }) => local === 'div' && id === '2147483000')).toBe(true);
      const written = revisionIds(markers).map(Number);
      expect(written.length).toBeGreaterThan(0);
      expect(Math.max(...written)).toBeLessThan(1000);
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5
  test('writes only safe identifiers when an input revision holds 2^53 - 1', async () => {
    const maxSafe = String(Number.MAX_SAFE_INTEGER);
    const earlier = `<w:ins w:id="${maxSafe}" w:author="Earlier" w:date="2024-06-01T00:00:00Z"><w:r><w:t xml:space="preserve">Earlier. </w:t></w:r></w:ins>`;
    const bodyOf = (sentences: readonly string[]): string =>
      `<w:p>${earlier}<w:r><w:t xml:space="preserve">${sentences[0]}</w:t></w:r></w:p>${sentences.slice(1).map(paragraph).join('')}`;
    const header = (text: string): string =>
      `<w:p><w:ins w:id="${maxSafe}" w:author="Earlier" w:date="2024-06-01T00:00:00Z"><w:r><w:t xml:space="preserve">Header earlier. </w:t></w:r></w:ins><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
    const original = await buildDocxWithDefaultHeaderXml(bodyOf(SENTENCES), header('Header text here.'));
    const revised = await buildDocxWithDefaultHeaderXml(
      bodyOf([...SENTENCES.map(edit), 'A new closing paragraph.']),
      header('Header text changed here.'),
    );
    const result = await compareDocuments(original, revised, OPTIONS);
    const markers = ofKinds(await idMarkers(result.document), REVISION_ANNOTATION_NAMES);
    const preserved = markers.filter((marker) => marker.id === maxSafe);
    const written = markers.filter((marker) => marker.id !== maxSafe);
    // The earlier revision keeps its identifier in one story; the comparison
    // wrote revisions in both.
    expect(preserved.length).toBeGreaterThan(0);
    expect(new Set(written.map((marker) => marker.part))).toEqual(new Set(['word/document.xml', 'word/header1.xml']));
    for (const { id } of written) {
      expect(id, id).toMatch(/^[1-9]\d*$/u);
      expect(Number.isSafeInteger(Number(id)), id).toBe(true);
    }
    expect(await duplicateRevisionIdsInPackage(result.document)).toEqual([]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.5
  test('pairs every move range and container range start with an end of the same identifier', async () => {
    const control = '<w:sdt><w:sdtPr><w:alias w:val="Clause"/></w:sdtPr><w:sdtContent>'
      + `${paragraph('Inserted control paragraph one.')}${paragraph('Inserted control paragraph two.')}</w:sdtContent></w:sdt>`;
    const custom = `<w:customXml w:uri="urn:example" w:element="clause">${paragraph('Deleted custom XML paragraph.')}</w:customXml>`;
    const inOrder = (order: readonly number[]): string => order.map((index) => paragraph(SENTENCES[index]!)).join('');
    const original = await buildDocxFromBodyXml(inOrder([0, 1, 2, 3, 4]) + custom);
    const revised = await buildDocxFromBodyXml(inOrder([2, 0, 3, 4, 1]) + control);
    const result = await compareDocuments(original, revised, { ...OPTIONS, detectMoves: true });
    const markers = await idMarkers(result.document);
    const ids = (local: string): string[] => markers.filter((marker) => marker.local === local).map((marker) => marker.id);
    for (const range of ['moveFromRange', 'moveToRange', 'customXmlInsRange', 'customXmlDelRange']) {
      const starts = ids(`${range}Start`);
      expect(starts.length, range).toBeGreaterThan(0);
      expect(new Set(starts).size, range).toBe(starts.length);
      expect([...ids(`${range}End`)].sort(), range).toEqual([...starts].sort());
    }
    // A move's source and destination ranges share its name.
    const names = (local: string): string[] =>
      markers.filter((marker) => marker.local === local).map((marker) => marker.name!).sort();
    expect(names('moveToRangeStart')).toEqual(names('moveFromRangeStart'));
    expect(await duplicateRevisionIdsInPackage(result.document)).toEqual([]);
  });
});

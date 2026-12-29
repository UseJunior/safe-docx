/**
 * Document checks (#1907): round trip, accept all and reject all over every
 * Word document in the repository, plus unit tests of the harness's
 * independent revision reader and its outcome mapping.
 *
 * This file asserts that each document yields a well-formed record for all
 * three checks and that the run never throws; document-checks-baseline.test.ts
 * compares the records with the recorded baseline (#1908).
 */
import { readFileSync, statSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import {
  FIELD_INSTRUCTIONS,
  buildDocxFromBodyXml,
  buildDocxWithAncillaryParts,
  completeField,
  delInstrText,
  fldChar,
  paragraphWithField,
} from '../testing/ooxml-fixtures.js';
import { SafeDocxError } from '../primitives/errors.js';
import { DocxDocument } from '../primitives/document.js';
import { flatOpcToZip, looksLikeFlatOpc } from '../testing/document-checks/flat-opc.js';
import {
  CHECK_NAMES,
  CHECK_STATUSES,
  type CheckOutcome,
  outcomeFromThrow,
  stableOutcome,
} from '../testing/document-checks/types.js';
import { VITEST_DOCUMENT_MAX_BYTES, listInRepoDocuments, dedupeDocuments } from '../testing/document-checks/document-set.js';
import { runDocumentChecks } from '../testing/document-checks/run-document-checks.js';
import { loadParts, readPackage, parseXmlStrict } from '../testing/document-checks/package-reader.js';
import { countTableRows, discoverStoryParts, readStories, readStoryPackage, readStoryParagraphs, readStoryReading, type ReadingMode } from '../testing/document-checks/revision-reading.js';
import { comparePackages, runRoundTripCheck } from '../testing/document-checks/round-trip-check.js';
import { compareNoteBindings, compareResolution, compareSectionBindings, compareStoryTexts, countRemainingRevisionMarkup, resolveAllWithProduct } from '../testing/document-checks/resolve-all-check.js';
import { runAcceptAllCheck } from '../testing/document-checks/accept-all-check.js';
import { runRejectAllCheck } from '../testing/document-checks/reject-all-check.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const meta = 'w:author="Reviewer" w:date="2026-01-01T00:00:00Z"';
const r = (text: string): string => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const dr = (text: string): string => `<w:r><w:delText xml:space="preserve">${text}</w:delText></w:r>`;
const ins = (id: number, inner: string): string => `<w:ins w:id="${id}" ${meta}>${inner}</w:ins>`;
const del = (id: number, inner: string): string => `<w:del w:id="${id}" ${meta}>${inner}</w:del>`;
const p = (inner: string, markRevision = ''): string =>
  `<w:p>${markRevision ? `<w:pPr><w:rPr>${markRevision}</w:rPr></w:pPr>` : ''}${inner}</w:p>`;
const cell = (inner: string): string => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(inner)}</w:tc>`;
const row = (inner: string, rowRevision = ''): string =>
  `<w:tr>${rowRevision ? `<w:trPr>${rowRevision}</w:trPr>` : ''}${cell(inner)}</w:tr>`;
const table = (rows: string): string =>
  `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>`;

function readBody(bodyXml: string, mode: ReadingMode): string[] {
  const doc = parseXmlStrict(`<w:document xmlns:w="${W}"><w:body>${bodyXml}</w:body></w:document>`);
  return readStoryParagraphs(doc.documentElement, mode);
}

function expectWellFormed(outcome: CheckOutcome): void {
  expect(CHECK_STATUSES).toContain(outcome.status);
  const stable = stableOutcome(outcome);
  for (const value of Object.values(stable)) expect(typeof value).toBe('string');
  expect(stable).not.toHaveProperty('detail');
  expect(stable).not.toHaveProperty('message');
}

interface ReaderCase {
  body: string; accepted: string[]; rejected: string[]; asIs: string[]; productAgrees?: boolean;
  /**
   * Reader expectations only, no product run. For bodies that are deliberately
   * out of schema order: every document the product saves during the test run
   * is captured and validated against the ECMA-376 schema in CI, so a
   * schema-invalid input must not be saved.
   */
  readerOnly?: boolean;
}

/** Reader expectations in all three modes, plus end-to-end agreement with the product. */
function readerCase(name: string, c: ReaderCase): void {
  it(`reads ${name} in accepted, rejected and as-is modes`, () => {
    expect(readBody(c.body, 'accepted')).toEqual(c.accepted);
    expect(readBody(c.body, 'rejected')).toEqual(c.rejected);
    expect(readBody(c.body, 'as-is')).toEqual(c.asIs);
  });
  if (c.readerOnly) return;
  it(`product accept, reject and round trip agree with the reader on a synthetic ${name}`, async () => {
    const docx = await buildDocxFromBodyXml(c.body);
    expect(await runAcceptAllCheck(docx)).toEqual({ status: 'pass' });
    expect(await runRejectAllCheck(docx)).toEqual({ status: 'pass' });
    expect(await runRoundTripCheck(docx)).toEqual({ status: 'pass' });
  });
}

const moveFromRange = (id: number, inner: string): string =>
  `<w:moveFromRangeStart w:id="${id}" w:name="move${id}" ${meta}/>${inner}<w:moveFromRangeEnd w:id="${id}"/>`;
const moveToRange = (id: number, inner: string): string =>
  `<w:moveToRangeStart w:id="${id}" w:name="move${id}" ${meta}/>${inner}<w:moveToRangeEnd w:id="${id}"/>`;
const moveFrom = (id: number, inner: string): string => `<w:moveFrom w:id="${id}" ${meta}>${inner}</w:moveFrom>`;
const moveTo = (id: number, inner: string): string => `<w:moveTo w:id="${id}" ${meta}>${inner}</w:moveTo>`;

describe('document checks — independent revision reader', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  readerCase('an insertion', {
    body: p(`${r('A ')}${ins(1, r('new '))}${r('B')}`),
    accepted: ['A new B'], rejected: ['A B'], asIs: ['A new B'],
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  readerCase('a deletion', {
    body: p(`${r('A ')}${del(1, dr('old '))}${r('B')}`),
    accepted: ['A B'], rejected: ['A old B'], asIs: ['A old B'],
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  readerCase('a run move with paired range markers', {
    body:
      p(`${r('X')}${moveFromRange(10, moveFrom(1, dr('M')))}`) +
      p(`${r('Y')}${moveToRange(11, moveTo(2, r('M')))}`),
    accepted: ['X', 'YM'], rejected: ['XM', 'Y'], asIs: ['XM', 'YM'],
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
  readerCase('a moved paragraph mark with paired range markers', {
    body:
      moveFromRange(10, p(moveFrom(1, dr('Moved')), `<w:moveFrom w:id="2" ${meta}/>`)) +
      p(r('Stay')) +
      moveToRange(11, p(moveTo(3, r('Moved')), `<w:moveTo w:id="4" ${meta}/>`)) +
      p(r('End')),
    accepted: ['Stay', 'Moved', 'End'], rejected: ['Moved', 'Stay', 'End'], asIs: ['Moved', 'Stay', 'Moved', 'End'],
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  readerCase('a deleted paragraph mark', {
    body: p(r('One'), `<w:del w:id="1" ${meta}/>`) + p(r('Two')),
    accepted: ['OneTwo'], rejected: ['One', 'Two'], asIs: ['One', 'Two'],
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  readerCase('an inserted paragraph mark', {
    body: p(r('One'), `<w:ins w:id="1" ${meta}/>`) + p(r('Two')),
    accepted: ['One', 'Two'], rejected: ['OneTwo'], asIs: ['One', 'Two'],
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  for (const [order, marks] of [['ins then del', `<w:ins w:id="1" ${meta}/><w:del w:id="2" ${meta}/>`], ['del then ins', `<w:del w:id="2" ${meta}/><w:ins w:id="1" ${meta}/>`]] as const) {
    readerCase(`an inserted-then-deleted paragraph mark (${order})`, {
      body: p(ins(3, del(4, dr('One'))), marks) + p(r('Two')),
      accepted: ['Two'], rejected: ['Two'], asIs: ['One', 'Two'],
      // The schema puts w:ins before w:del here; the reversed order is read, not saved.
      readerOnly: order === 'del then ins',
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
  readerCase('tracked table rows', {
    body: table(row(r('kept')) + row(ins(1, r('added')), `<w:ins w:id="2" ${meta}/>`) + row(del(3, dr('gone')), `<w:del w:id="4" ${meta}/>`)) + p(''),
    accepted: ['kept', 'added', ''], rejected: ['kept', 'gone', ''], asIs: ['kept', 'added', 'gone', ''],
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
  for (const [order, marks] of [['ins then del', `<w:ins w:id="2" ${meta}/><w:del w:id="3" ${meta}/>`], ['del then ins', `<w:del w:id="3" ${meta}/><w:ins w:id="2" ${meta}/>`]] as const) {
    readerCase(`an inserted-then-deleted table row (${order})`, {
      body: table(row(r('kept')) + row(ins(4, del(5, dr('transient'))), marks)) + p(''),
      accepted: ['kept', ''], rejected: ['kept', ''], asIs: ['kept', 'transient', ''],
      // The schema puts w:ins before w:del here; the reversed order is read, not saved.
      readerOnly: order === 'del then ins',
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  readerCase('field instructions read as text, inserted and deleted', {
    body:
      paragraphWithField('Page ', completeField(FIELD_INSTRUCTIONS.PAGE, '1'), '.') +
      p(`${r('A')}${ins(1, completeField(FIELD_INSTRUCTIONS.NUMPAGES, '3'))}`) +
      p(`${r('B')}${del(2, fldChar('begin') + delInstrText(FIELD_INSTRUCTIONS.NUMPAGES, { preserve: true }) + fldChar('separate') + dr('3') + fldChar('end'))}`),
    accepted: ['Page  PAGE 1.', 'A NUMPAGES 3', 'B'],
    rejected: ['Page  PAGE 1.', 'A', 'B NUMPAGES 3'],
    asIs: ['Page  PAGE 1.', 'A NUMPAGES 3', 'B NUMPAGES 3'],
  });

  readerCase('tabs, breaks and non-breaking hyphens', {
    body: p(`<w:r><w:t>a</w:t><w:tab/><w:t>b</w:t><w:br/><w:noBreakHyphen/><w:t>c</w:t></w:r>`),
    accepted: ['a\tb\n-c'], rejected: ['a\tb\n-c'], asIs: ['a\tb\n-c'],
  });

  it('reads only the first mc:Choice of alternate content', () => {
    const body = p(
      `<w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">` +
      `<mc:Choice Requires="w14"><w:t>choice</w:t></mc:Choice><mc:Fallback><w:t>fallback</w:t></mc:Fallback>` +
      `</mc:AlternateContent></w:r>${r(' after')}`,
    );
    expect(readBody(body, 'accepted')).toEqual(['choice after']);
  });

  it('reads a text box as its own paragraphs behind a merge barrier', () => {
    const box = `<w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox><w:txbxContent>` +
      `${p(r('Box'), `<w:del w:id="9" ${meta}/>`)}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`;
    const body = p(`${r('A')}${box}${r(' after')}`);
    for (const mode of ['accepted', 'rejected', 'as-is'] as const) expect(readBody(body, mode)).toEqual(['Box', 'A after']);
  });
});

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const delMark = `<w:del w:id="91" ${meta}/>`;
const insMark = `<w:ins w:id="92" ${meta}/>`;
const tcW = '<w:tcW w:w="2000" w:type="dxa"/>';
const cellWith = (inner: string, marker = ''): string => `<w:tc><w:tcPr>${tcW}${marker}</w:tcPr>${p(inner)}</w:tc>`;
const sdtBlock = (inner: string): string => `<w:sdt><w:sdtPr><w:id w:val="7"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
const headerXml = (text: string): string => `<w:hdr xmlns:w="${W}">${p(r(text))}</w:hdr>`;
const HEADER_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml';

/** Run all three checks end to end; every one must pass. */
async function expectAllChecksPass(docx: Uint8Array): Promise<void> {
  expect(await runAcceptAllCheck(docx)).toEqual({ status: 'pass' });
  expect(await runRejectAllCheck(docx)).toEqual({ status: 'pass' });
  expect(await runRoundTripCheck(docx)).toEqual({ status: 'pass' });
}

describe('document checks — reader rules for cells, barriers and empty carries', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.2
  readerCase('a deleted and an inserted table cell', {
    body:
      `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
      `<w:tr>${cellWith(r('A'))}${cellWith(r('B'), `<w:cellDel w:id="5" ${meta}/>`)}${cellWith(r('C'), `<w:cellIns w:id="6" ${meta}/>`)}</w:tr></w:tbl>` +
      p(''),
    accepted: ['A', 'C', ''], rejected: ['A', 'B', ''], asIs: ['A', 'B', 'C', ''],
  });

  // Standard silent (README: rules where the standard is silent).
  readerCase('a paragraph-mark merge stopping at a block-level content control', {
    body: p(r('One'), delMark) + sdtBlock(p(r('In'))) + p(r('After')),
    accepted: ['One', 'In', 'After'], rejected: ['One', 'In', 'After'], asIs: ['One', 'In', 'After'],
  });

  // Standard silent (README: rules where the standard is silent).
  readerCase('an empty carry reaching a table', {
    body: p(r('A')) + p('', delMark) + table(row(r('x'))) + p(''),
    accepted: ['A', 'x', ''], rejected: ['A', '', 'x', ''], asIs: ['A', '', 'x', ''],
  });

  // Standard silent (README: rules where the standard is silent).
  readerCase('an empty carry directly between two tables', {
    body: table(row(r('x'))) + p('', delMark) + table(row(r('y'))) + p(''),
    accepted: ['x', '', 'y', ''], rejected: ['x', '', 'y', ''], asIs: ['x', '', 'y', ''],
  });

  // Standard silent (README: rules where the standard is silent).
  readerCase('an empty carry reaching a block-level content control', {
    body: p(r('A')) + p(ins(1, r('New')), insMark) + sdtBlock(p(r('In'))) + p(''),
    accepted: ['A', 'New', 'In', ''], rejected: ['A', 'In', ''], asIs: ['A', 'New', 'In', ''],
  });

  // Standard silent (README: rules where the standard is silent).
  readerCase('a table whose rows are all dropped, with a range marker beside its rows', {
    body: p(r('One'), delMark) + table(row(del(3, dr('gone')), `<w:del w:id="4" ${meta}/>`) + '<w:bookmarkStart w:id="8" w:name="b"/><w:bookmarkEnd w:id="8"/>') + p(r('Two')),
    accepted: ['OneTwo'], rejected: ['One', 'gone', 'Two'], asIs: ['One', 'gone', 'Two'],
  });

  readerCase('a table whose rows are all dropped', {
    body: p(r('One'), delMark) + table(row(del(3, dr('gone')), `<w:del w:id="4" ${meta}/>`)) + p(r('Two')),
    accepted: ['OneTwo'], rejected: ['One', 'gone', 'Two'], asIs: ['One', 'gone', 'Two'],
  });

  it('keeps the only paragraph of a table cell even when its mark merges', () => {
    const body = table(`<w:tr><w:tc><w:tcPr>${tcW}</w:tcPr>${p('', delMark)}</w:tc></w:tr>`) + p('');
    expect(readBody(body, 'accepted')).toEqual(['', '']);
  });
});

describe('document checks — stories per reading', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  it('drops headers bound only to a section whose paragraph mark merges in the reading', async () => {
    const docx = await buildDocxWithAncillaryParts({
      bodyXml:
        `<w:p><w:pPr><w:rPr>${delMark}</w:rPr><w:sectPr><w:headerReference w:type="default" r:id="rIdH1"/></w:sectPr></w:pPr>${r('One')}</w:p>` +
        p(r('Two')),
      sectPrXml: '<w:sectPr><w:headerReference w:type="default" r:id="rIdH2"/></w:sectPr>',
      relationships: [
        { id: 'rIdH1', type: `${REL}/header`, target: 'header1.xml' },
        { id: 'rIdH2', type: `${REL}/header`, target: 'header2.xml' },
      ],
      parts: [
        { path: 'word/header1.xml', contentType: HEADER_CT, xml: headerXml('First') },
        { path: 'word/header2.xml', contentType: HEADER_CT, xml: headerXml('Second') },
      ],
    });
    const pkg = await readStoryPackage(docx);
    expect((await readStories(pkg, 'accepted')).map((s) => s.part)).toEqual(['word/document.xml', 'word/header2.xml']);
    expect((await readStories(pkg, 'rejected')).map((s) => s.part)).toEqual(['word/document.xml', 'word/header1.xml', 'word/header2.xml']);
    await expectAllChecksPass(docx);
  });

  it('fails with section-bindings-differ when two sections swap headers', async () => {
    const build = (first: string, second: string) => buildDocxWithAncillaryParts({
      bodyXml: `<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="${first}"/></w:sectPr></w:pPr>${r('One')}</w:p>${p(r('Two'))}`,
      sectPrXml: `<w:sectPr><w:headerReference w:type="default" r:id="${second}"/></w:sectPr>`,
      relationships: [
        { id: 'rIdH1', type: `${REL}/header`, target: 'header1.xml' },
        { id: 'rIdH2', type: `${REL}/header`, target: 'header2.xml' },
      ],
      parts: [
        { path: 'word/header1.xml', contentType: HEADER_CT, xml: headerXml('First') },
        { path: 'word/header2.xml', contentType: HEADER_CT, xml: headerXml('Second') },
      ],
    });
    const original = await readStoryReading(await readStoryPackage(await build('rIdH1', 'rIdH2')), 'accepted');
    const swapped = await readStoryReading(await readStoryPackage(await build('rIdH2', 'rIdH1')), 'as-is');
    expect(compareStoryTexts(original.stories, swapped.stories)).toBeNull();
    expect(compareSectionBindings(original.bindings, swapped.bindings)).toMatchObject({ status: 'fail', reason: 'section-bindings-differ' });
    expect(compareSectionBindings(original.bindings, original.bindings)).toBeNull();
  });

  it('reports a main story that is not a w:document with a w:body as NoMainStory', async () => {
    const zip = await JSZip.loadAsync(await buildDocxFromBodyXml(p(r('Hello'))));
    zip.file('word/document.xml', '<anything/>');
    await expect(readStories(await readStoryPackage(await zip.generateAsync({ type: 'uint8array' })), 'accepted'))
      .rejects.toMatchObject({ kind: 'NoMainStory' });
  });

  const FOOTNOTES_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml';
  const COMMENTS_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml';
  const noteRef = (id: number): string => `<w:r><w:footnoteReference w:id="${id}"/></w:r>`;

  it('drops a footnote whose only reference is dropped and keeps unreferenced separators', async () => {
    const docx = await buildDocxWithAncillaryParts({
      bodyXml: p(`${r('A')}${ins(1, noteRef(2) + r('B'))}`) + p(`${r('C')}${noteRef(3)}`),
      sectPrXml: '<w:sectPr/>',
      relationships: [{ id: 'rIdF', type: `${REL}/footnotes`, target: 'footnotes.xml' }],
      parts: [{
        path: 'word/footnotes.xml', contentType: FOOTNOTES_CT,
        xml: `<w:footnotes xmlns:w="${W}">` +
          `<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>` +
          `<w:footnote w:id="2">${p(r('Note two'))}</w:footnote>` +
          `<w:footnote w:id="3">${p(r('Note three'))}</w:footnote></w:footnotes>`,
      }],
    });
    const pkg = await readStoryPackage(docx);
    const notes = (mode: ReadingMode) => readStories(pkg, mode).then((s) => s.find((x) => x.part === 'word/footnotes.xml')!.paragraphs);
    expect(await notes('accepted')).toEqual(['', 'Note two', 'Note three']);
    expect(await notes('rejected')).toEqual(['', 'Note three']);
    await expectAllChecksPass(docx);
  });

  it('drops a comment whose reference is dropped, and keeps one that never had any', async () => {
    const docx = await buildDocxWithAncillaryParts({
      bodyXml: p(r('Keep')) + p(del(5, `<w:r><w:commentReference w:id="0"/></w:r>${dr('gone')}`)),
      sectPrXml: '<w:sectPr/>',
      relationships: [{ id: 'rIdC', type: `${REL}/comments`, target: 'comments.xml' }],
      parts: [{
        path: 'word/comments.xml', contentType: COMMENTS_CT,
        xml: `<w:comments xmlns:w="${W}"><w:comment w:id="0" w:author="A">${p(r('C0'))}</w:comment><w:comment w:id="1" w:author="A">${p(r('C1'))}</w:comment></w:comments>`,
      }],
    });
    const comments = (await readStories(await readStoryPackage(docx), 'accepted')).find((s) => s.part === 'word/comments.xml');
    expect(comments?.paragraphs).toEqual(['C1']);
    await expectAllChecksPass(docx);
  });

  it('drops the replies of a dropped comment, also when the comment stood in a dropped footnote', async () => {
    const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
    const W15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
    const comment = (id: number) =>
      `<w:comment w:id="${id}" w:author="A"><w:p w14:paraId="1000000${id}">${r(`C${id}`)}</w:p></w:comment>`;
    const row = (id: number, parent?: number) =>
      `<w15:commentEx w15:paraId="1000000${id}"${parent === undefined ? '' : ` w15:paraIdParent="1000000${parent}"`}/>`;
    const ref = (id: number) => `<w:r><w:commentReference w:id="${id}"/></w:r>`;
    const docx = await buildDocxWithAncillaryParts({
      bodyXml: p(r('Keep') + del(5, ref(0)) + ref(1) + ref(5)) + p(r('Note') + del(6, '<w:r><w:footnoteReference w:id="2"/></w:r>')),
      sectPrXml: '<w:sectPr/>',
      relationships: [
        { id: 'rIdC', type: `${REL}/comments`, target: 'comments.xml' },
        { id: 'rIdF', type: `${REL}/footnotes`, target: 'footnotes.xml' },
        { id: 'rIdX', type: 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended', target: 'commentsExtended.xml' },
      ],
      parts: [
        {
          path: 'word/comments.xml', contentType: COMMENTS_CT,
          xml: `<w:comments xmlns:w="${W}" xmlns:w14="${W14}">${[0, 1, 2, 3, 4, 5].map(comment).join('')}</w:comments>`,
        },
        {
          path: 'word/footnotes.xml', contentType: FOOTNOTES_CT,
          xml: `<w:footnotes xmlns:w="${W}"><w:footnote w:id="2">${p(r('N') + ref(3))}</w:footnote></w:footnotes>`,
        },
        {
          path: 'word/commentsExtended.xml',
          contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml',
          xml: `<w15:commentsEx xmlns:w15="${W15}">${row(0)}${row(1, 0)}${row(2, 1)}${row(3)}${row(4, 3)}${row(5)}</w15:commentsEx>`,
        },
      ],
    });
    const comments = async (mode: ReadingMode) =>
      (await readStories(await readStoryPackage(docx), mode)).find((s) => s.part === 'word/comments.xml')?.paragraphs;
    expect(await comments('accepted')).toEqual(['C5']);
    expect(await comments('rejected')).toEqual(['C0', 'C1', 'C2', 'C3', 'C4', 'C5']);
    await expectAllChecksPass(docx);
  });
});


describe('document checks — third review regressions', () => {
  // Standard silent (README: rules where the standard is silent).
  readerCase('an empty last cell paragraph whose mark is deleted', {
    body: table(`<w:tr><w:tc><w:tcPr>${tcW}</w:tcPr>${p(r('First'))}${p('', delMark)}</w:tc></w:tr>`) + p(''),
    accepted: ['First', ''], rejected: ['First', '', ''], asIs: ['First', '', ''],
  });

  // Standard silent (README: rules where the standard is silent).
  readerCase('an empty carry leaving a block-level content control', {
    // A content control whose paragraphs all merge away keeps one empty one.
    body: sdtBlock(p('', delMark)) + p(r('After')),
    accepted: ['', 'After'], rejected: ['', 'After'], asIs: ['', 'After'],
  });

  readerCase('an empty carry leaving a block-level content control after a kept paragraph', {
    body: sdtBlock(p(r('In')) + p('', delMark)) + p(r('After')),
    accepted: ['In', 'After'], rejected: ['In', '', 'After'], asIs: ['In', '', 'After'],
  });

  const rowSdt = (inner: string): string => `<w:sdt><w:sdtPr><w:id w:val="8"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;

  // Standard silent (README: rules where the standard is silent).
  readerCase('a table whose only row is deleted inside a row-level content control', {
    body: p(r('One'), delMark) + table(rowSdt(row(del(3, dr('gone')), `<w:del w:id="4" ${meta}/>`))) + p(r('Two')),
    accepted: ['OneTwo'], rejected: ['One', 'gone', 'Two'], asIs: ['One', 'gone', 'Two'],
  });

  // Standard silent (README: rules where the standard is silent).
  readerCase('a table whose only row is inserted inside a row-level content control', {
    body: p(r('One'), insMark) + table(rowSdt(row(ins(3, r('added')), `<w:ins w:id="4" ${meta}/>`))) + p(r('Two')),
    accepted: ['One', 'added', 'Two'], rejected: ['OneTwo'], asIs: ['One', 'added', 'Two'],
  });

  it('section bindings compare paragraph arrays, not joined text', async () => {
    const build = (first: string, second: string) => buildDocxWithAncillaryParts({
      bodyXml: `<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="${first}"/></w:sectPr></w:pPr>${r('One')}</w:p>${p(r('Two'))}`,
      sectPrXml: `<w:sectPr><w:headerReference w:type="default" r:id="${second}"/></w:sectPr>`,
      relationships: [
        { id: 'rIdH1', type: `${REL}/header`, target: 'header1.xml' },
        { id: 'rIdH2', type: `${REL}/header`, target: 'header2.xml' },
      ],
      parts: [
        { path: 'word/header1.xml', contentType: HEADER_CT, xml: `<w:hdr xmlns:w="${W}">${p(r('A'))}${p(r('B'))}</w:hdr>` },
        { path: 'word/header2.xml', contentType: HEADER_CT, xml: `<w:hdr xmlns:w="${W}">${p('<w:r><w:t>A</w:t><w:br/><w:t>B</w:t></w:r>')}</w:hdr>` },
      ],
    });
    const original = await readStoryReading(await readStoryPackage(await build('rIdH1', 'rIdH2')), 'accepted');
    const swapped = await readStoryReading(await readStoryPackage(await build('rIdH2', 'rIdH1')), 'as-is');
    expect(compareSectionBindings(original.bindings, swapped.bindings)).toMatchObject({ reason: 'section-bindings-differ' });
  });

  it('note references compare by the note they point to: a swap fails, a renumbering passes', async () => {
    const FOOTNOTES_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml';
    const build = (a: number, b: number, idA: number, idB: number) => buildDocxWithAncillaryParts({
      bodyXml: p(`${r('X')}<w:r><w:footnoteReference w:id="${a}"/></w:r>`) + p(`${r('Y')}<w:r><w:footnoteReference w:id="${b}"/></w:r>`),
      sectPrXml: '<w:sectPr/>',
      relationships: [{ id: 'rIdF', type: `${REL}/footnotes`, target: 'footnotes.xml' }],
      parts: [{
        path: 'word/footnotes.xml', contentType: FOOTNOTES_CT,
        xml: `<w:footnotes xmlns:w="${W}"><w:footnote w:id="${idA}">${p(r('Note A'))}</w:footnote><w:footnote w:id="${idB}">${p(r('Note B'))}</w:footnote></w:footnotes>`,
      }],
    });
    const original = await readStoryReading(await readStoryPackage(await build(2, 3, 2, 3)), 'accepted');
    const swapped = await readStoryReading(await readStoryPackage(await build(3, 2, 2, 3)), 'as-is');
    const renumbered = await readStoryReading(await readStoryPackage(await build(7, 8, 7, 8)), 'as-is');
    expect(compareStoryTexts(original.stories, swapped.stories)).toBeNull();
    expect(compareNoteBindings(original.noteBindings, swapped.noteBindings)).toMatchObject({ status: 'fail', reason: 'note-bindings-differ' });
    expect(compareNoteBindings(original.noteBindings, renumbered.noteBindings)).toBeNull();
    await expectAllChecksPass(await build(2, 3, 2, 3));
  });

  it('a retained w:tblPrExChange counts as leftover revision markup', async () => {
    const exChange = `<w:tblPrEx><w:tblBorders/><w:tblPrExChange w:id="9" ${meta}><w:tblPrEx/></w:tblPrExChange></w:tblPrEx>`;
    const docx = await buildDocxFromBodyXml(table(`<w:tr>${exChange}${cell(r('x'))}</w:tr>`) + p(''));
    const pkg = await readStoryPackage(docx);
    const parts = await discoverStoryParts(pkg);
    await loadParts(pkg, parts);
    expect(countRemainingRevisionMarkup(pkg, parts)).toMatchObject({ count: 1, first: 'word/document.xml: w:tblPrExChange' });
    await expectAllChecksPass(docx);
  });
});

describe('document checks — fourth review regressions', () => {
  const shell = '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid></w:tbl>';
  const rowSdt4 = (inner: string): string => `<w:sdt><w:sdtPr><w:id w:val="8"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
  const wrappedDeletedRow = p(r('One'), delMark) + table(rowSdt4(row(del(3, dr('gone')), `<w:del w:id="4" ${meta}/>`))) + p(r('Two'));

  it('reports a table shell left without rows as empty-table-remains', async () => {
    const input = await buildDocxFromBodyXml(wrappedDeletedRow);
    const handMade = await buildDocxFromBodyXml(p(r('OneTwo')) + shell);
    expect(await compareResolution(input, handMade, 'accept')).toMatchObject({ status: 'fail', reason: 'empty-table-remains' });
    expect(await compareResolution(input, await resolveAllWithProduct(input, 'accept'), 'accept')).toEqual({ status: 'pass' });
  });

  it('lets a table the input already holds without rows stay', async () => {
    const docx = await buildDocxFromBodyXml(p(r('A')) + shell + p(''));
    await expectAllChecksPass(docx);
  });

  it('counts table rows with the text walk traversal: rows in mc:Fallback inside a dropped wrapper do not count', () => {
    const fallbackRow = `<w:del w:id="5" ${meta}><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">` +
      `<mc:Choice Requires="w14"/><mc:Fallback>${row(r('fb'))}</mc:Fallback></mc:AlternateContent></w:del>`;
    const tbl = `<w:tbl><w:tblPr/><w:tblGrid/>${fallbackRow}</w:tbl>`;
    const doc = parseXmlStrict(`<w:document xmlns:w="${W}"><w:body>${tbl}</w:body></w:document>`);
    expect(countTableRows(doc.getElementsByTagNameNS(W, 'tbl').item(0)!, 'accepted')).toEqual({ rows: 0, surviving: 0 });
    // The table is therefore no dropped table: it stays a barrier.
    expect(readBody(p(r('One'), delMark) + tbl + p(r('Two')), 'accepted')).toEqual(['One', 'Two']);
  });

  it('counts retained w:tblGridChange and w:cellMerge as leftover revision markup', async () => {
    const grid = `<w:tblGrid><w:gridCol w:w="2000"/><w:tblGridChange w:id="9"><w:tblGrid><w:gridCol w:w="1000"/></w:tblGrid></w:tblGridChange></w:tblGrid>`;
    const merge = `<w:tc><w:tcPr>${tcW}<w:cellMerge w:id="10" ${meta} w:vMerge="rest"/></w:tcPr>${p(r('x'))}</w:tc>`;
    const docx = await buildDocxFromBodyXml(`<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>${grid}<w:tr>${merge}</w:tr></w:tbl>` + p(''));
    const pkg = await readStoryPackage(docx);
    const parts = await discoverStoryParts(pkg);
    await loadParts(pkg, parts);
    expect(countRemainingRevisionMarkup(pkg, parts)).toMatchObject({ count: 2 });
    expect(await runAcceptAllCheck(docx)).toEqual({ status: 'pass' });
    expect(await runRejectAllCheck(docx)).toEqual({ status: 'pass' });
  });
});

describe('document checks — outcome mapping', () => {
  it('maps a coded product error to refused and an uncoded throw to error', () => {
    expect(outcomeFromThrow(new SafeDocxError('INVALID_FILE_TYPE', 'nope'))).toMatchObject({ status: 'refused', code: 'INVALID_FILE_TYPE' });
    expect(outcomeFromThrow(new TypeError('boom'))).toMatchObject({ status: 'error', errorName: 'TypeError' });
    expect(stableOutcome({ status: 'fail', reason: 'text-differs', detail: 'x' })).toEqual({ status: 'fail', reason: 'text-differs' });
  });

  it('round trip fails on an added, removed, changed XML and changed binary part', async () => {
    const docx = await buildDocxFromBodyXml(p(r('Hello')));
    const base = await readPackage(docx);
    const mutate = async (fn: (zip: JSZip) => void) => {
      const zip = await JSZip.loadAsync(docx);
      fn(zip);
      return comparePackages(base, await readPackage(await zip.generateAsync({ type: 'uint8array' })));
    };
    expect(await mutate((z) => { z.file('word/media/extra.bin', new Uint8Array([1])); })).toMatchObject({ reason: 'parts-added' });
    expect(await mutate((z) => { z.remove('[Content_Types].xml'); })).toMatchObject({ reason: 'parts-removed' });
    const docXml = new TextDecoder().decode(base.bytes.get('word/document.xml'));
    expect(await mutate((z) => { z.file('word/document.xml', docXml.replace('Hello', 'Hullo')); })).toMatchObject({ status: 'fail', reason: 'xml-part-changed' });
    // Namespace declarations compare like attributes: a prefix rebinding differs.
    const respelled = docXml.replace(/w:/g, 'q:').replace(/xmlns:w=/g, 'xmlns:q=');
    expect(await mutate((z) => { z.file('word/document.xml', respelled.replace(/xmlns:q14=/, 'xmlns:w14=')); })).toMatchObject({ reason: 'xml-part-changed' });
    // Processing-instruction target, document-level nodes and malformed bytes differ.
    expect(await mutate((z) => { z.file('word/document.xml', docXml.replace('<w:body>', '<w:body><?one v?>')); })).toMatchObject({ reason: 'xml-part-changed' });
    expect(await mutate((z) => { z.file('word/document.xml', `${docXml}<!-- trailing -->`); })).toMatchObject({ reason: 'xml-part-changed' });
    const bad = new TextEncoder().encode(docXml.replace('Hello', 'Hel#lo'));
    bad[bad.indexOf(0x23)] = 0xff;
    expect(await mutate((z) => { z.file('word/document.xml', bad); })).toMatchObject({ reason: 'xml-part-changed' });
    // Adjacent text and CDATA are one logical string.
    expect(await mutate((z) => { z.file('word/document.xml', docXml.replace('Hello', 'Hel<![CDATA[lo]]>')); })).toBeNull();
    const withBinary = await JSZip.loadAsync(docx);
    withBinary.file('word/media/a.png', new Uint8Array([1, 2, 3]));
    const binBase = await readPackage(await withBinary.generateAsync({ type: 'uint8array' }));
    withBinary.file('word/media/a.png', new Uint8Array([1, 2, 4]));
    expect(comparePackages(binBase, await readPackage(await withBinary.generateAsync({ type: 'uint8array' })))).toMatchObject({ reason: 'binary-part-changed' });
  });

  it('accept/reject comparison fails with a wrong expectation, in the documented order', () => {
    const actual = [{ part: 'word/document.xml', paragraphs: ['A', 'B'] }];
    expect(compareStoryTexts([{ part: 'word/document.xml', paragraphs: ['A', 'C'] }], actual)).toMatchObject({ reason: 'text-differs' });
    expect(compareStoryTexts([{ part: 'word/document.xml', paragraphs: ['AB'] }], actual)).toMatchObject({ reason: 'paragraph-boundaries-differ' });
    expect(compareStoryTexts([...actual, { part: 'word/footnotes.xml', paragraphs: [] }], actual)).toMatchObject({ reason: 'story-set-differs' });
    expect(compareStoryTexts(actual, actual)).toBeNull();
  });

  it('the reader in the wrong mode disagrees with the product accept (each check can fail)', async () => {
    const docx = await buildDocxFromBodyXml(p(`${r('A ')}${ins(1, r('new '))}${del(2, dr('old '))}${r('B')}`));
    const wrongExpectation = await readStories(await readStoryPackage(docx), 'rejected');
    const productAccepted = await readStories(await readStoryPackage(await resolveAllWithProduct(docx, 'accept')), 'as-is');
    expect(compareStoryTexts(wrongExpectation, productAccepted)).toMatchObject({ status: 'fail', reason: 'text-differs' });
  });

  it('reports a missing or unparseable main story as a harness read error, never a pass', async () => {
    const docx = await buildDocxFromBodyXml(p(r('Hello')));
    const noRel = await JSZip.loadAsync(docx);
    noRel.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>');
    await expect(readStories(await readStoryPackage(await noRel.generateAsync({ type: 'uint8array' })), 'accepted'))
      .rejects.toMatchObject({ kind: 'NoMainStory' });
    const footnoteRel = await JSZip.loadAsync(docx);
    footnoteRel.file('word/_rels/document.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="notes.bin"/></Relationships>');
    footnoteRel.file('word/notes.bin', '<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote');
    await expect(readStories(await readStoryPackage(await footnoteRel.generateAsync({ type: 'uint8array' })), 'accepted'))
      .rejects.toMatchObject({ kind: 'UnparseableStory' });
  });

  it('marks .odt not-applicable and records a non-ZIP .docx without throwing', async () => {
    const na = await runDocumentChecks('0'.repeat(64), new Uint8Array([1, 2, 3]), 'odt');
    expect(na.checks.roundTrip).toEqual({ status: 'not-applicable', reason: 'format-odt' });
    const junk = await runDocumentChecks('1'.repeat(64), new TextEncoder().encode('not a zip'), 'docx');
    for (const name of CHECK_NAMES) expect(['refused', 'error']).toContain(junk.checks[name].status);
  });
});

describe('document checks — flat OPC', () => {
  const pkg = (parts: string): string =>
    `<?xml version="1.0" encoding="UTF-8"?><pkg:package xmlns:pkg="http://schemas.microsoft.com/office/2006/xmlPackage">${parts}</pkg:package>`;
  const RELS_TYPE = 'application/vnd.openxmlformats-package.relationships+xml';
  const FLAT = pkg(
    `<pkg:part pkg:name="/_rels/.rels" pkg:contentType="${RELS_TYPE}"><pkg:xmlData>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
    `</Relationships></pkg:xmlData></pkg:part>` +
    `<pkg:part pkg:name="/word/document.xml" pkg:contentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"><pkg:xmlData>` +
    `<w:document xmlns:w="${W}"><w:body>${p(`${r('Flat ')}${ins(1, r('OPC'))}`)}<w:sectPr/></w:body></w:document>` +
    `</pkg:xmlData></pkg:part>` +
    `<pkg:part pkg:name="/word/media/blob.bin" pkg:contentType="application/octet-stream" pkg:compression="store"><pkg:binaryData>AQID\nBA==</pkg:binaryData></pkg:part>`,
  );

  it('unpacks parts, synthesizes content types and passes all three checks', async () => {
    const bytes = new TextEncoder().encode(FLAT);
    expect(looksLikeFlatOpc(bytes)).toBe(true);
    const zip = await flatOpcToZip(bytes);
    // The same bytes at any time: a ZIP entry's date has a two-second step.
    vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ['Date'] });
    try {
      expect(await flatOpcToZip(bytes)).toEqual(zip);
    } finally {
      vi.useRealTimers();
    }
    const unpacked = await readPackage(zip);
    expect(unpacked.names).toEqual(['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/media/blob.bin']);
    expect([...unpacked.bytes.get('word/media/blob.bin')!]).toEqual([1, 2, 3, 4]);
    await expect(DocxDocument.load(zip)).resolves.toBeDefined();
    const record = await runDocumentChecks('2'.repeat(64), bytes, 'flat-opc');
    expect(record.checks).toEqual({ roundTrip: { status: 'pass' }, acceptAll: { status: 'pass' }, rejectAll: { status: 'pass' } });
  });

  it('reports malformed flat OPC as HarnessRead:FlatOpc for all three checks', async () => {
    for (const bad of [pkg(''), pkg('<pkg:part pkg:name="/a.xml" pkg:contentType="application/xml"/>'), '<pkg:package']) {
      const record = await runDocumentChecks('3'.repeat(64), new TextEncoder().encode(bad), 'flat-opc');
      for (const name of CHECK_NAMES) expect(record.checks[name]).toMatchObject({ status: 'error', errorName: 'HarnessRead:FlatOpc' });
    }
  });
});

describe('document checks — in-repo document set', () => {
  const documents = dedupeDocuments(listInRepoDocuments()).filter((d) => statSync(d.absolutePath).size <= VITEST_DOCUMENT_MAX_BYTES);

  it('finds the in-repo Word documents under the size cap', () => {
    expect(documents.length).toBeGreaterThan(5);
  });

  it('yields a well-formed record for every document and every check', async () => {
    for (const entry of documents) {
      const record = await runDocumentChecks(entry.sha256, readFileSync(entry.absolutePath), entry.format);
      expect(record.sha256).toBe(entry.sha256);
      for (const name of CHECK_NAMES) expectWellFormed(record.checks[name]);
    }
  }, 120_000);
});

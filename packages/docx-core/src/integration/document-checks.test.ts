/**
 * Document checks (#1907): round trip, accept all and reject all over every
 * Word document in the repository, plus unit tests of the harness's
 * independent revision reader and its outcome mapping.
 *
 * This stage asserts only that each document yields a well-formed record for
 * all three checks and that the run never throws. Stage 3 compares the
 * records with recorded results.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { SafeDocxError } from '../primitives/errors.js';
import {
  CHECK_NAMES,
  CHECK_STATUSES,
  type CheckOutcome,
  outcomeFromThrow,
  stableOutcome,
} from '../testing/document-checks/types.js';
import { listInRepoDocuments, dedupeDocuments } from '../testing/document-checks/document-set.js';
import { runDocumentChecks } from '../testing/document-checks/run-document-checks.js';
import { readPackage, parseXmlStrict } from '../testing/document-checks/package-reader.js';
import { readStories, readStoryParagraphs, type ReadingMode } from '../testing/document-checks/revision-reading.js';
import { comparePackages, runRoundTripCheck } from '../testing/document-checks/round-trip-check.js';
import { compareStoryTexts, resolveAllWithProduct } from '../testing/document-checks/resolve-all-check.js';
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

/** Each revision construct the reader must handle, with expected readings. */
const READER_CASES: Array<{ name: string; body: string; accepted: string[]; rejected: string[]; asIs: string[] }> = [
  {
    name: 'insertion',
    body: p(`${r('A ')}${ins(1, r('new '))}${r('B')}`),
    accepted: ['A new B'], rejected: ['A B'], asIs: ['A new B'],
  },
  {
    name: 'deletion',
    body: p(`${r('A ')}${del(1, dr('old '))}${r('B')}`),
    accepted: ['A B'], rejected: ['A old B'], asIs: ['A old B'],
  },
  {
    name: 'move pair',
    body:
      p(`${r('X')}<w:moveFrom w:id="1" ${meta}>${dr('M')}</w:moveFrom>`) +
      p(`${r('Y')}<w:moveTo w:id="2" ${meta}>${r('M')}</w:moveTo>`),
    accepted: ['X', 'YM'], rejected: ['XM', 'Y'], asIs: ['XM', 'YM'],
  },
  {
    name: 'deleted paragraph mark',
    body: p(r('One'), `<w:del w:id="1" ${meta}/>`) + p(r('Two')),
    accepted: ['OneTwo'], rejected: ['One', 'Two'], asIs: ['One', 'Two'],
  },
  {
    name: 'inserted paragraph mark',
    body: p(r('One'), `<w:ins w:id="1" ${meta}/>`) + p(r('Two')),
    accepted: ['One', 'Two'], rejected: ['OneTwo'], asIs: ['One', 'Two'],
  },
  {
    name: 'tracked table rows',
    body: table(row(r('kept')) + row(ins(1, r('added')), `<w:ins w:id="2" ${meta}/>`) + row(del(3, dr('gone')), `<w:del w:id="4" ${meta}/>`)) + p(''),
    accepted: ['kept', 'added', ''], rejected: ['kept', 'gone', ''], asIs: ['kept', 'added', 'gone', ''],
  },
  {
    name: 'tabs, breaks, hyphens and field instructions',
    body: p(`<w:r><w:t>a</w:t><w:tab/><w:t>b</w:t><w:br/><w:noBreakHyphen/><w:instrText> PAGE </w:instrText><w:t>c</w:t></w:r>`),
    accepted: ['a\tb\n-c'], rejected: ['a\tb\n-c'], asIs: ['a\tb\n-c'],
  },
];

describe('document checks — independent revision reader', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
  for (const c of READER_CASES) {
    it(`reads ${c.name} in accepted, rejected and as-is modes`, () => {
      expect(readBody(c.body, 'accepted')).toEqual(c.accepted);
      expect(readBody(c.body, 'rejected')).toEqual(c.rejected);
      expect(readBody(c.body, 'as-is')).toEqual(c.asIs);
    });
  }

  it('reads only the first mc:Choice of alternate content and skips text boxes', () => {
    const body = p(
      `<w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">` +
      `<mc:Choice Requires="w14"><w:t>choice</w:t></mc:Choice><mc:Fallback><w:t>fallback</w:t></mc:Fallback>` +
      `</mc:AlternateContent></w:r>${r(' after')}`,
    );
    expect(readBody(body, 'accepted')).toEqual(['choice after']);
  });

  for (const c of READER_CASES) {
    it(`product accept and reject agree with the reader on a synthetic ${c.name}`, async () => {
      const docx = await buildDocxFromBodyXml(c.body);
      expect(await runAcceptAllCheck(docx)).toEqual({ status: 'pass' });
      expect(await runRejectAllCheck(docx)).toEqual({ status: 'pass' });
      expect(await runRoundTripCheck(docx)).toEqual({ status: 'pass' });
    });
  }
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
    // Prefix spelling alone is not a difference.
    const respelled = docXml.replace(/w:/g, 'q:').replace(/xmlns:w=/g, 'xmlns:q=');
    expect(await mutate((z) => { z.file('word/document.xml', respelled.replace(/xmlns:q14=/, 'xmlns:w14=')); })).toBeNull();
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
    const wrongExpectation = readStories(await readPackage(docx), 'rejected');
    const productAccepted = readStories(await readPackage(await resolveAllWithProduct(docx, 'accept')), 'as-is');
    expect(compareStoryTexts(wrongExpectation, productAccepted)).toMatchObject({ status: 'fail', reason: 'text-differs' });
  });

  it('marks .odt not-applicable and records a non-ZIP .docx without throwing', async () => {
    const na = await runDocumentChecks('0'.repeat(64), new Uint8Array([1, 2, 3]), 'odt');
    expect(na.checks.roundTrip).toEqual({ status: 'not-applicable', reason: 'format-odt' });
    const junk = await runDocumentChecks('1'.repeat(64), new TextEncoder().encode('not a zip'), 'docx');
    for (const name of CHECK_NAMES) expect(['refused', 'error']).toContain(junk.checks[name].status);
  });
});

describe('document checks — in-repo document set', () => {
  const documents = dedupeDocuments(listInRepoDocuments());

  it('finds the tracked Word documents', () => {
    expect(documents.length).toBeGreaterThan(10);
  });

  it('yields a well-formed record for every document and every check', async () => {
    for (const entry of documents) {
      const record = await runDocumentChecks(entry.sha256, readFileSync(entry.absolutePath), entry.format);
      expect(record.sha256).toBe(entry.sha256);
      for (const name of CHECK_NAMES) expectWellFormed(record.checks[name]);
    }
  }, 120_000);
});

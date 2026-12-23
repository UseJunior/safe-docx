/**
 * Word's separators and continuation notices take no revision in the redline,
 * so one that Reject All does not restore has to be listed (#2011). The
 * notice can hold text; in nvca-spa-2024-to-2025 each separator loses an
 * empty paragraph.
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive } from '@usejunior/docx-core';
import { buildSyntheticDocx } from '@usejunior/docx-core/testing';
import { compareDocuments, formatUnrepresentedChangeWarnings } from '../index.js';
import { finalPackageProofFailures } from '../testing/finalPackageProof.js';
import { compareDocumentsAtomizer } from './pipeline.js';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const BLANK_NOTICE = '<w:p><w:pPr><w:spacing w:after="0"/></w:pPr></w:p>';
const text = (value: string, rPr = '') => `<w:p><w:r>${rPr}<w:t>${value}</w:t></w:r></w:p>`;

interface Notes {
  /** Paragraphs after the separator line. */
  afterSeparator?: string;
  /** The continuation notice's content; the part has no notice without it. */
  notice?: string;
  noticeId?: string;
  separatorAttributes?: string;
  cited?: boolean;
  /** Where relationship rId1 of the notes part leads. */
  link?: string;
  /** Leave the notes part out of the package. */
  noPart?: boolean;
  kind?: 'footnote' | 'endnote';
}

/** One paragraph citing note 9, unless `cited` is false. */
async function withNotes(notes: Notes): Promise<Buffer> {
  const kind = notes.kind ?? 'footnote';
  const archive = await DocxArchive.load(await buildSyntheticDocx({
    paragraphs: ['Alpha'],
    ...(notes.noPart ? {} : kind === 'endnote' ? { endnoteOnParagraph: 0 } : { footnoteOnParagraph: 0 }),
  }));
  const citation = notes.cited === false ? '' : `<w:r><w:${kind}Reference w:id="9"/></w:r>`;
  archive.setDocumentXml(`<w:document ${NS}><w:body><w:p><w:r><w:t>Clause</w:t></w:r>${citation}</w:p><w:sectPr/></w:body></w:document>`);
  const notice = notes.notice === undefined ? ''
    : `<w:${kind} w:type="continuationNotice" w:id="${notes.noticeId ?? '1'}">${notes.notice}</w:${kind}>`;
  if (notes.noPart) return archive.save();
  archive.setFile(`word/${kind}s.xml`, `<w:${kind}s ${NS}>` +
    `<w:${kind} w:type="separator" w:id="-1"><w:p${notes.separatorAttributes ?? ''}><w:r><w:separator/></w:r></w:p>${notes.afterSeparator ?? ''}</w:${kind}>` +
    `<w:${kind} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${kind}>` +
    `${notice}<w:${kind} w:id="9">${text('The note')}</w:${kind}></w:${kind}s>`);
  if (notes.link) {
    archive.setFile(`word/_rels/${kind}s.xml.rels`, '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${notes.link}" TargetMode="External"/></Relationships>`);
  }
  return archive.save();
}

async function listed(original: Notes, revised: Notes, options: { detectFormatChanges?: boolean } = {}) {
  const { unrepresentedChanges } = await compareDocumentsAtomizer(
    await withNotes(original), await withNotes(revised),
    { author: 'Comparator', formatDetection: { detectFormatChanges: true, ...options } },
  );
  return unrepresentedChanges ?? [];
}

const entry = (type: string, kind: string, partPath = 'word/footnotes.xml') => ({
  scope: 'noteSeparator', kind, sectionIndex: 0, noteSeparator: { partPath, type },
});

/** @conformance ECMA-376 edition 5, Part 1 § 17.18.33 */
describe('a footnote separator or continuation notice that differs', () => {
  test('changed notice text is listed, with a warning that names it', async () => {
    const changes = await listed({ notice: text('Continued on next page') }, { notice: text('See overleaf') });
    expect(changes).toEqual([entry('continuationNotice', 'changed')]);
    expect(formatUnrepresentedChangeWarnings(changes)).toEqual([
      'Unrepresented change: changed footnote continuation notice in word/footnotes.xml has no tracked-change markup ' +
      "in the redline; the redline carries the revised document's version, which Reject All keeps. Review that part manually.",
    ]);
  });

  test('a notice with text that is added or removed is listed', async () => {
    const notice = text('Continued on next page');
    expect(await listed({}, { notice })).toEqual([entry('continuationNotice', 'added')]);
    expect(await listed({ notice }, {})).toEqual([entry('continuationNotice', 'removed')]);
    expect(await listed({ notice }, { notice: BLANK_NOTICE })).toEqual([entry('continuationNotice', 'removed')]);
  });

  test('the warning for a removed notice says the redline leaves it out', async () => {
    expect(formatUnrepresentedChangeWarnings(await listed({ notice: text('Continued') }, {}))).toEqual([
      'Unrepresented change: removed footnote continuation notice in word/footnotes.xml has no tracked-change markup in ' +
      'the redline; the redline leaves it out, as the revised document does, and Reject All does not restore it. ' +
      'Review that part manually.',
    ]);
  });

  test('an endnote notice is listed under the endnotes part', async () => {
    expect(await listed({ kind: 'endnote', notice: text('Old') }, { kind: 'endnote', notice: text('New') }))
      .toEqual([entry('continuationNotice', 'changed', 'word/endnotes.xml')]);
  });

  test.each([
    ['a border', '<w:pBdr><w:bottom w:val="single" w:sz="24" w:space="1" w:color="FF0000"/></w:pBdr>'],
    ['a list number', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'],
    ['shading', '<w:shd w:val="clear" w:color="auto" w:fill="FFFF00"/>'],
  ])('a notice with no text but %s is listed', async (_name, property) => {
    const notice = `<w:p><w:pPr>${property}</w:pPr></w:p>`;
    expect(await listed({}, { notice })).toEqual([entry('continuationNotice', 'added')]);
    expect(await listed({ notice: '<w:p/>' }, { notice })).toEqual([entry('continuationNotice', 'added')]);
  });

  test('a link in a notice that leads elsewhere is listed', async () => {
    const notice = '<w:p><w:hyperlink r:id="rId1"><w:r><w:t>Terms</w:t></w:r></w:hyperlink></w:p>';
    const [old, same] = [{ notice, link: 'https://example.com/old' }, { notice, link: 'https://example.com/old' }];
    expect(await listed(old, same)).toEqual([]);
    expect(await listed(old, { notice, link: 'https://example.com/new' })).toEqual([entry('continuationNotice', 'changed')]);
  });

  test('changed text in a second notice of the part is listed', async () => {
    const both = (second: string) => ({
      notice: `${text('First')}</w:footnote><w:footnote w:type="continuationNotice" w:id="2">${text(second)}`,
    });
    expect(await listed(both('Old'), both('Old'))).toEqual([]);
    expect(await listed(both('Old'), both('New'))).toEqual([entry('continuationNotice', 'changed')]);
  });

  test('an empty paragraph removed after the separator is listed, and the package proof accepts only the listed entry', async () => {
    const [original, revised] = [await withNotes({ afterSeparator: '<w:p/>' }), await withNotes({ notice: BLANK_NOTICE })];
    const { document, unrepresentedChanges } = await compareDocuments(original, revised, { author: 'Comparator' });
    expect(unrepresentedChanges).toEqual([entry('separator', 'changed')]);
    expect(await finalPackageProofFailures(original, revised, document, { unrepresentedChanges, schema: false })).toEqual([]);
    const unlisted = await finalPackageProofFailures(original, revised, document, { schema: false });
    expect(unlisted.map((failure) => failure.check)).toEqual(['fidelity:comparison', 'fidelity:core']);
    for (const { detail } of unlisted) {
      expect(detail).toContain('#separator');
      expect(detail).not.toContain('#continuationNotice');
    }
    // The listing excuses Reject All only: Accept All must show the revised entry.
    const damaged = await DocxArchive.load(document);
    damaged.setFile('word/footnotes.xml', (await damaged.getFile('word/footnotes.xml'))!
      .replace(/(<w:footnote w:type="separator"[\s\S]*?)<\/w:footnote>/u, `$1${text('Damaged')}</w:footnote>`));
    const failures = await finalPackageProofFailures(original, revised, await damaged.save(), { unrepresentedChanges, schema: false });
    expect(failures.map((failure) => failure.check)).toEqual(['fidelity:comparison', 'fidelity:core']);
    for (const { detail } of failures) expect(detail).toMatch(/^accept word\/footnotes\.xml#separator/u);
    // Nor may Accept All lose a blank notice the revised document has.
    const lost = await DocxArchive.load(document);
    lost.setFile('word/footnotes.xml', (await lost.getFile('word/footnotes.xml'))!
      .replace(/<w:footnote w:type="continuationNotice"[\s\S]*?<\/w:footnote>/u, ''));
    const withoutNotice = await finalPackageProofFailures(original, revised, await lost.save(), { unrepresentedChanges, schema: false });
    expect(withoutNotice.map((failure) => failure.check)).toEqual(['fidelity:comparison', 'fidelity:core']);
    for (const { detail } of withoutNotice) expect(detail).toMatch(/^accept word\/footnotes\.xml#continuationNotice/u);
  });

  test('a formatting-only difference is listed unless format detection is off', async () => {
    const [plain, bold] = [{ notice: text('Continued') }, { notice: text('Continued', '<w:rPr><w:b/></w:rPr>') }];
    expect(await listed(plain, bold)).toEqual([entry('continuationNotice', 'changed')]);
    expect(await listed(plain, bold, { detectFormatChanges: false })).toEqual([]);
  });

  test.each<[string, Notes, Notes]>([
    ['a blank notice added', {}, { notice: BLANK_NOTICE }],
    ['a blank notice removed', { notice: BLANK_NOTICE }, {}],
    ['the same notice under another id', { notice: text('Continued') }, { notice: text('Continued'), noticeId: '4' }],
    ['editing-session ids only', { separatorAttributes: ' w:rsidR="00000001"' }, { separatorAttributes: ' w:rsidR="00000002"' }],
    ['a revised document with no notes part, since the redline then keeps the original\'s', { notice: text('Continued') }, { cited: false, noPart: true }],
    ['an original that cites no footnote', { cited: false, notice: text('Old') }, { notice: text('New') }],
  ])('%s is not listed', async (_name, original, revised) => {
    expect(await listed(original, revised)).toEqual([]);
  });
});

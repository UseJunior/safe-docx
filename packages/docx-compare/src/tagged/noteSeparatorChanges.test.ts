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

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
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
}

/** One paragraph citing footnote 9, unless `cited` is false. */
async function withFootnotes(notes: Notes): Promise<Buffer> {
  const archive = await DocxArchive.load(await buildSyntheticDocx({
    paragraphs: ['Alpha'], footnoteOnParagraph: 0, footnoteText: 'placeholder',
  }));
  const citation = notes.cited === false ? '' : '<w:r><w:footnoteReference w:id="9"/></w:r>';
  archive.setDocumentXml(`<w:document ${NS}><w:body><w:p><w:r><w:t>Clause</w:t></w:r>${citation}</w:p><w:sectPr/></w:body></w:document>`);
  const notice = notes.notice === undefined ? ''
    : `<w:footnote w:type="continuationNotice" w:id="${notes.noticeId ?? '1'}">${notes.notice}</w:footnote>`;
  archive.setFile('word/footnotes.xml', `<w:footnotes ${NS}>` +
    `<w:footnote w:type="separator" w:id="-1"><w:p${notes.separatorAttributes ?? ''}><w:r><w:separator/></w:r></w:p>${notes.afterSeparator ?? ''}</w:footnote>` +
    '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
    `${notice}<w:footnote w:id="9">${text('The note')}</w:footnote></w:footnotes>`);
  return archive.save();
}

async function listed(original: Notes, revised: Notes, options: { detectFormatChanges?: boolean } = {}) {
  const { unrepresentedChanges } = await compareDocumentsAtomizer(
    await withFootnotes(original), await withFootnotes(revised),
    { author: 'Comparator', formatDetection: { detectFormatChanges: true, ...options } },
  );
  return unrepresentedChanges ?? [];
}

const entry = (type: string, kind: string) => ({
  scope: 'noteSeparator', kind, sectionIndex: 0, noteSeparator: { partPath: 'word/footnotes.xml', type },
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

  test('an empty paragraph removed after the separator is listed, and the package proof accepts only the listed entry', async () => {
    const [original, revised] = [await withFootnotes({ afterSeparator: '<w:p/>' }), await withFootnotes({ notice: BLANK_NOTICE })];
    const { document, unrepresentedChanges } = await compareDocuments(original, revised, { author: 'Comparator' });
    expect(unrepresentedChanges).toEqual([entry('separator', 'changed')]);
    expect(await finalPackageProofFailures(original, revised, document, { unrepresentedChanges, schema: false })).toEqual([]);
    const unlisted = await finalPackageProofFailures(original, revised, document, { schema: false });
    expect(unlisted.map((failure) => failure.check)).toEqual(['fidelity:comparison', 'fidelity:core']);
    for (const { detail } of unlisted) {
      expect(detail).toContain('#separator');
      expect(detail).not.toContain('#continuationNotice');
    }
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
    ['an original that cites no footnote', { cited: false, notice: text('Old') }, { notice: text('New') }],
  ])('%s is not listed', async (_name, original, revised) => {
    expect(await listed(original, revised)).toEqual([]);
  });
});

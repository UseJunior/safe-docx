/**
 * Cached PAGEREF results are layout artifacts, not authored TOC edits.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
 * @see https://github.com/UseJunior/safe-docx/issues/716
 */

import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { describe, expect, test } from 'vitest';
import {
  buildDocxFromBodyXml,
  completeField,
  fldChar,
  instrText,
  resultText,
} from '../testing/ooxml-fixtures.js';
import { compareDocumentsAtomizer } from './pipeline.js';
import {
  acceptAllChanges,
  extractTextWithParagraphs,
  rejectAllChanges,
} from './trackChangesAcceptorAst.js';


interface TocEntry {
  title: string;
  target: string;
  page: string;
}

function tocEntry(entry: TocEntry): string {
  return (
    '<w:p>' +
    '<w:pPr><w:pStyle w:val="TOC1"/></w:pPr>' +
    `<w:hyperlink w:anchor="${entry.target}">` +
    resultText(entry.title) +
    '<w:r><w:tab/></w:r>' +
    completeField(` PAGEREF ${entry.target} \\h `, entry.page) +
    '</w:hyperlink>' +
    '</w:p>'
  );
}

function tocBody(entries: TocEntry[]): string {
  const [first, ...rest] = entries;
  if (!first) throw new Error('TOC fixture requires at least one entry');
  return (
    '<w:p>' +
    fldChar('begin') +
    instrText(' TOC \\o "1-3" \\h \\z \\u ', { preserve: true }) +
    fldChar('separate') +
    '</w:p>' +
    tocEntry(first) +
    rest.map(tocEntry).join('') +
    `<w:p>${fldChar('end')}</w:p>`
  );
}

async function documentXml(docx: Buffer): Promise<string> {
  return (await DocxArchive.load(docx)).getDocumentXml();
}

function revisionTexts(xml: string): string[] {
  const document = parseXml(xml);
  return ['ins', 'del'].flatMap((localName) =>
    Array.from(
      document.getElementsByTagNameNS(
        'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
        localName,
      ),
    ).map((element) => element.textContent ?? ''),
  );
}

function cacheInsensitiveText(xml: string): string {
  return extractTextWithParagraphs(xml).replace(/\d+/gu, '{PAGE}');
}

const ORIGINAL: TocEntry[] = [
  { title: 'Alpha Topic', target: '_Toc100', page: '3' },
  { title: 'Beta Topic', target: '_Toc200', page: '5' },
  { title: 'Gamma Topic', target: '_Toc300', page: '8' },
];

describe('cached PAGEREF comparison (#716)', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
  test('does not mark repaginated cached results as authored changes', async () => {
    const original = await buildDocxFromBodyXml(tocBody(ORIGINAL));
    const revised = await buildDocxFromBodyXml(
        tocBody(ORIGINAL.map((entry, index) => ({ ...entry, page: String(10 + index) }))),
      );

    const result = await compareDocumentsAtomizer(original, revised, {
        date: new Date('2026-07-28T12:00:00Z'),
      });
    const outputXml = await documentXml(result.document);

    expect(revisionTexts(outputXml)).toEqual([]);
    expect(result.engine).toBe('tagged-tree');
    expect(cacheInsensitiveText(acceptAllChanges(outputXml))).toBe(
      cacheInsensitiveText(await documentXml(revised)),
    );
    expect(cacheInsensitiveText(rejectAllChanges(outputXml))).toBe(
      cacheInsensitiveText(await documentXml(original)),
    );
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
  test('still represents a renamed and newly added TOC entry without revising page caches', async () => {
    const original = await buildDocxFromBodyXml(tocBody(ORIGINAL));
    const revisedEntries: TocEntry[] = [
      ORIGINAL[0]!,
      { ...ORIGINAL[1]!, title: 'Beta Topic Revised' },
      { title: 'Delta Topic', target: '_Toc250', page: '12' },
      ORIGINAL[2]!,
    ];
    const revised = await buildDocxFromBodyXml(tocBody(revisedEntries));

    const result = await compareDocumentsAtomizer(original, revised, {
        date: new Date('2026-07-28T12:00:00Z'),
      });
    const outputXml = await documentXml(result.document);
    const revisions = revisionTexts(outputXml);

    expect(revisions.join(' ')).toContain('Revised');
    expect(revisions.join(' ')).toContain('Delta Topic');
    expect(revisions).not.toContainEqual(expect.stringMatching(/^\d+$/u));
    expect(cacheInsensitiveText(acceptAllChanges(outputXml))).toBe(
      cacheInsensitiveText(await documentXml(revised)),
    );
    expect(cacheInsensitiveText(rejectAllChanges(outputXml))).toBe(
      cacheInsensitiveText(await documentXml(original)),
    );
  });
});

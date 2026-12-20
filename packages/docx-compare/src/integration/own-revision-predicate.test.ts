/**
 * When identifiers collide across parts, revisions with the comparison's
 * author and date keep theirs and other copies are renumbered
 * (production-hardening plan Step 3.1).
 *
 * The comparison writes its revisions with their final date from the start
 * (no placeholder date that is replaced at the end, #1911), so a redline
 * compared again with the same author and date has preserved revisions that
 * match too. That decides only which of two revisions sharing an identifier
 * keeps it: every identifier in the published package is still unique, and
 * the package reads the same either way.
 */

import JSZip from 'jszip';
import { afterEach, describe, expect, vi, test } from 'vitest';
import { parseXml } from '@usejunior/docx-core';
import { compareDocuments } from '../index.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { duplicateRevisionIdsInPackage } from '../testing/revisionIdUniqueness.js';


const captured = vi.hoisted(() => ({ calls: [] as Array<{ document: Buffer; keep?: (element: Element) => boolean }> }));

vi.mock('../tagged/revisionMarkup.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../tagged/revisionMarkup.js')>();
  return {
    ...actual,
    renumberDuplicateRevisionIdsAcrossParts: (document: Buffer, keep?: (element: Element) => boolean) => {
      captured.calls.push({ document, keep });
      return actual.renumberDuplicateRevisionIdsAcrossParts(document, keep);
    },
  };
});

afterEach(() => {
  captured.calls.length = 0;
});

const AUTHOR = 'Same Reviewer';
const DATE = new Date('2026-03-04T05:06:07Z');
const REVISION_NAMES = new Set(['ins', 'del', 'moveFrom', 'moveTo', 'rPrChange', 'pPrChange']);
const paragraph = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

async function revisionElements(document: Buffer): Promise<Element[]> {
  const xml = await (await JSZip.loadAsync(document)).file('word/document.xml')!.async('string');
  return Array.from(parseXml(xml).getElementsByTagName('*')).filter((element) =>
    REVISION_NAMES.has(element.localName ?? '') && element.getAttribute('w:id') !== null);
}

describe('the comparison keeps the identifiers of revisions with its author and date', () => {
  test('a redline compared again with the same author and date publishes unique identifiers and the real date', async () => {
    const [a, b, c] = await Promise.all([
      buildDocxFromBodyXml(paragraph('Alpha one stays.') + paragraph('Closing text.')),
      buildDocxFromBodyXml(paragraph('Alpha two stays.') + paragraph('Closing text.')),
      buildDocxFromBodyXml(paragraph('Alpha two stays.') + paragraph('Closing text, amended.')),
    ]);
    const first = await compareDocuments(a, b, { author: AUTHOR, date: DATE });
    const preserved = await revisionElements(first.document);
    expect(preserved.length).toBeGreaterThan(0);
    expect(preserved.every((element) => element.getAttribute('w:author') === AUTHOR)).toBe(true);

    captured.calls.length = 0;
    const second = await compareDocuments(first.document, c, { author: AUTHOR, date: DATE });
    const main = captured.calls.at(-1)!;
    expect(main.keep).toBeDefined();
    // The second run's own revisions are kept first; so are the first run's,
    // which carry the same author and date.
    expect((await revisionElements(main.document)).some((element) => main.keep!(element))).toBe(true);
    expect(preserved.every((element) => main.keep!(element))).toBe(true);

    // The published package carries the real date only, and unique identifiers.
    const dates = new Set((await revisionElements(second.document)).map((element) => element.getAttribute('w:date')));
    expect(dates).toEqual(new Set(['2026-03-04T05:06:07Z']));
    expect(await duplicateRevisionIdsInPackage(second.document)).toEqual([]);
  }, 120_000);

  test('under date: null, the revisions with the author and no date are the ones kept first', async () => {
    const [a, b, c] = await Promise.all([
      buildDocxFromBodyXml(paragraph('Alpha one stays.') + paragraph('Closing text.')),
      buildDocxFromBodyXml(paragraph('Alpha two stays.') + paragraph('Closing text.')),
      buildDocxFromBodyXml(paragraph('Alpha two stays.') + paragraph('Closing text, amended.')),
    ]);
    const first = await compareDocuments(a, b, { author: AUTHOR, date: DATE });
    const preserved = await revisionElements(first.document);
    expect(preserved.length).toBeGreaterThan(0);

    captured.calls.length = 0;
    const second = await compareDocuments(first.document, c, { author: AUTHOR, date: null });
    const main = captured.calls.at(-1)!;
    // The first run's revisions carry a date, so they are not taken for the second run's.
    expect(preserved.filter((element) => main.keep!(element))).toEqual([]);
    const published = await revisionElements(second.document);
    expect(published.filter((element) => !element.hasAttribute('w:date')).length).toBeGreaterThan(0);
    expect(published.filter((element) => !element.hasAttribute('w:date')).every((element) => main.keep!(element))).toBe(true);
    expect(new Set(published.map((element) => element.getAttribute('w:date')).filter((date) => date))).toEqual(new Set(['2026-03-04T05:06:07Z']));
    expect(await duplicateRevisionIdsInPackage(second.document)).toEqual([]);
  }, 120_000);
});

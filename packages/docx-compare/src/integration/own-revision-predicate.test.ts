/**
 * A comparison tells its own revisions from preserved ones exactly
 * (production-hardening plan Step 3.1).
 *
 * When identifiers collide across parts, the comparison's own revisions keep
 * theirs and preserved copies are renumbered. It used to recognize its own by
 * author and date, so comparing a redline again with the same author and
 * date took the first run's revisions for its own. Every comparison now
 * stamps a placeholder date that occurs in neither input and replaces it at
 * the end; author and placeholder identify exactly what this run wrote.
 */

import JSZip from 'jszip';
import { afterEach, describe, expect, vi } from 'vitest';
import { parseXml } from '@usejunior/docx-core';
import { compareDocuments } from '../index.js';
import { testAllure } from '../testing/allure-test.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { duplicateRevisionIdsInPackage } from '../testing/revisionIdUniqueness.js';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: 'docx-comparison', story: 'Deterministic Output', severity: 'critical' });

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

describe('the comparison recognizes its own revisions', () => {
  test('a redline compared again with the same author and date: preserved revisions are not taken for new ones', async () => {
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
    // Not one of the first run's revisions, same author and date, counts as the second run's own...
    expect(preserved.filter((element) => main.keep!(element)).map((element) => `${element.localName}#${element.getAttribute('w:id')}`)).toEqual([]);
    // ...while the second run's own revisions do.
    expect((await revisionElements(main.document)).some((element) => main.keep!(element))).toBe(true);

    // The published package carries the real date only, and unique identifiers.
    const dates = new Set((await revisionElements(second.document)).map((element) => element.getAttribute('w:date')));
    expect(dates).toEqual(new Set(['2026-03-04T05:06:07Z']));
    expect(await duplicateRevisionIdsInPackage(second.document)).toEqual([]);
  }, 120_000);
});

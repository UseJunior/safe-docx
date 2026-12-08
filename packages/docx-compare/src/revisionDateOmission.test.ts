/**
 * The final placeholder-date pass (production-hardening plan Step 3.1):
 * exact text replacement of the attribute the comparison writes, with a
 * parser fallback for any other spelling.
 */

import { DocxArchive } from '@usejunior/docx-core';
import { describe, expect } from 'vitest';
import { choosePlaceholderRevisionDate, finalizePlaceholderRevisionDates, MOVE_RANGE_NEUTRAL_DATE } from './revisionDateOmission.js';
import { testAllure } from './testing/allure-test.js';
import { buildDocxFromBodyXml } from './testing/ooxml-fixtures.js';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: 'DOCX Comparison', story: 'Deterministic Output' });

const PLACEHOLDER = new Date('1901-01-01T00:00:00Z');
const STAMP = '1901-01-01T00:00:00Z';

async function documentXmlAfter(body: string, replacement: Date | null): Promise<string> {
  const finalized = await finalizePlaceholderRevisionDates(await buildDocxFromBodyXml(body), PLACEHOLDER, replacement);
  return (await (await DocxArchive.load(finalized)).getDocumentXml())!;
}

describe('choosePlaceholderRevisionDate', () => {
  test('skips every stamp already in an input, in linear time', async () => {
    // 20,000 consecutive stamps from the first candidate on, one of them
    // encoded as character references, then a gap.
    const stamps = Array.from({ length: 20_000 }, (_, offset) => new Date(PLACEHOLDER.getTime() + offset * 1000).toISOString().replace('.000Z', 'Z'));
    stamps[7] = stamps[7]!.replace('T', '&#84;');
    const body = `<w:p><w:r><w:t>${stamps.join(' ')}</w:t></w:r></w:p>`;
    const started = Date.now();
    const chosen = await choosePlaceholderRevisionDate([await buildDocxFromBodyXml(body)]);
    expect(chosen.toISOString()).toBe(new Date(PLACEHOLDER.getTime() + 20_000 * 1000).toISOString());
    // The old per-step rescan took about 1 s for 20,000 stamps on a quiet host.
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});

describe('finalizePlaceholderRevisionDates', () => {
  test('replaces the placeholder with the real date, and leaves preserved dates alone', async () => {
    const xml = await documentXmlAfter(
      `<w:p><w:ins w:id="1" w:author="A" w:date="${STAMP}"><w:r><w:t>new</w:t></w:r></w:ins>`
        + '<w:del w:id="2" w:author="A" w:date="2020-05-06T07:08:09Z"><w:r><w:delText>old</w:delText></w:r></w:del></w:p>',
      new Date('2026-01-02T03:04:05Z'),
    );
    expect(xml).toContain('w:id="1" w:author="A" w:date="2026-01-02T03:04:05Z"');
    expect(xml).toContain('w:date="2020-05-06T07:08:09Z"');
    expect(xml).not.toContain(STAMP);
  });

  test('without a date, removes it, except on a move-range start whose attribute value holds ">"', async () => {
    const xml = await documentXmlAfter(
      `<w:moveFromRangeStart w:id="3" w:author="A &gt; B" w:name="m1" w:date="${STAMP}"/>`
        + `<w:p><w:moveFrom w:id="4" w:author="A > B" w:date="${STAMP}"><w:r><w:t>moved</w:t></w:r></w:moveFrom></w:p>`
        + '<w:moveFromRangeEnd w:id="3"/>',
      null,
    );
    expect(xml).toMatch(new RegExp(`<w:moveFromRangeStart [^]*?w:date="${MOVE_RANGE_NEUTRAL_DATE}"`, 'u'));
    expect(xml).toMatch(/<w:moveFrom w:id="4" w:author="A (>|&gt;) B">/u);
    expect(xml).not.toContain(STAMP);
  });

  test('a stamp spelled another way is rewritten through the parser', async () => {
    // A foreign prefix for the WordprocessingML namespace and single quotes.
    const xml = await documentXmlAfter(
      `<w:p><w:ins w:id="1" w:author="A" xmlns:x="http://schemas.openxmlformats.org/wordprocessingml/2006/main" x:date='${STAMP}'><w:r><w:t>new</w:t></w:r></w:ins></w:p>`,
      null,
    );
    expect(xml).not.toContain(STAMP);
    expect(xml).toContain('<w:ins w:id="1" w:author="A"');
  });
});

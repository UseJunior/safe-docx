/**
 * The final placeholder-date pass (production-hardening plan Step 3.1):
 * exact text replacement of the attribute the comparison writes, with a
 * parser fallback for any other spelling.
 */

import { DocxArchive } from '@usejunior/docx-core';
import { describe, expect } from 'vitest';
import { finalizePlaceholderRevisionDates, MOVE_RANGE_NEUTRAL_DATE } from './revisionDateOmission.js';
import { testAllure } from './testing/allure-test.js';
import { buildDocxFromBodyXml } from './testing/ooxml-fixtures.js';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: 'docx-comparison', story: 'Deterministic Output' });

const PLACEHOLDER = new Date('1901-01-01T00:00:00Z');
const STAMP = '1901-01-01T00:00:00Z';

async function documentXmlAfter(body: string, replacement: Date | null): Promise<string> {
  const finalized = await finalizePlaceholderRevisionDates(await buildDocxFromBodyXml(body), PLACEHOLDER, replacement);
  return (await (await DocxArchive.load(finalized)).getDocumentXml())!;
}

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

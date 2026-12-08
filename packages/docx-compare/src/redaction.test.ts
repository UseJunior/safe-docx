/**
 * With `errorDetail: 'redacted'` an error carries no document text
 * (openspec change add-docx-compare-v1-contract). A failed proof's details
 * quote paragraphs, so a service that logs the error would leak the
 * document.
 */

import { describe, expect } from 'vitest';
import { XmlPartParseError } from '@usejunior/docx-core';
import {
  compareDocuments,
  ComparisonInternalError,
  comparisonErrorInfo,
  TaggedPublicationSafetyError,
} from './index.js';
import { toComparisonError } from './errors.js';
import { compareWithRevisionAttribution } from './markdoc.js';
import { redactComparisonError } from './redaction.js';
import { testAllure } from './testing/allure-test.js';
import { FUZZ_AUTHOR, FUZZ_DATE, renderFuzzDocx } from './testing/structuralFuzz.js';

const TEST_FEATURE = 'add-docx-compare-v1-contract';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: TEST_FEATURE, story: 'Error Redaction', severity: 'critical' });

const SECRET = 'Zanzibarquokka';

/** Every string an error exposes: its own properties (enumerable or not), message, stack and cause. */
function exposedText(error: unknown): string {
  const seen = new Set<unknown>();
  const walk = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (typeof value !== 'object' || value === null || seen.has(value)) return '';
    seen.add(value);
    return Object.getOwnPropertyNames(value).map((key) => walk((value as Record<string, unknown>)[key])).join('\n');
  };
  return [walk(error), (error as Error).message, (error as Error).stack, JSON.stringify(error)].join('\n');
}

/** The #1631 shape, whose proof failure quotes paragraph text. */
async function proofFailure(errorDetail?: 'redacted' | 'full'): Promise<unknown> {
  const paragraph = `<w:p><w:r><w:t>${SECRET}</w:t></w:r></w:p>`;
  const table = '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>'
    + `<w:tr><w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>${SECRET}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
  const shell = (body: string) => renderFuzzDocx({ blocks: [] }, body);
  return compareDocuments(
    await shell(paragraph + table + table + paragraph),
    await shell(table + paragraph + table + paragraph),
    { author: FUZZ_AUTHOR, date: FUZZ_DATE, ...(errorDetail ? { errorDetail } : {}) },
  ).then(() => undefined, (error: unknown) => error);
}

describe('error redaction', () => {
  test.openspec('redacted errors contain no document text')(
    'a redacted proof failure keeps its class, code and failed checks and no paragraph text',
    async () => {
      const full = await proofFailure('full');
      expect(full).toBeInstanceOf(TaggedPublicationSafetyError);
      // The probe can see the text when it is there.
      expect(exposedText(full)).toContain(SECRET);

      const redacted = await proofFailure('redacted');
      expect(redacted).toBeInstanceOf(TaggedPublicationSafetyError);
      expect(comparisonErrorInfo(redacted)).toEqual(comparisonErrorInfo(full));
      expect((redacted as TaggedPublicationSafetyError).failedChecks).toEqual((full as TaggedPublicationSafetyError).failedChecks);
      expect((redacted as Error).message).toContain('rejectParagraphTopology');
      expect(exposedText(redacted)).not.toContain(SECRET);
    },
    60_000,
  );

  test('an internal error drops its cause and keeps only the cause name', () => {
    const redacted = redactComparisonError(new ComparisonInternalError(new RangeError(`bad index near ${SECRET}`)));
    expect(redacted).toBeInstanceOf(ComparisonInternalError);
    expect((redacted as Error).cause).toBeUndefined();
    expect((redacted as { detail?: unknown }).detail).toEqual({ causeName: 'RangeError' });
    expect(exposedText(redacted)).not.toContain(SECRET);
  });

  test('a core parse error keeps its part name and drops its cause', () => {
    const parse = new XmlPartParseError('word/styles.xml', new Error(`unexpected ${SECRET}`), 'revised');
    const redacted = redactComparisonError(parse);
    expect(redacted).toBeInstanceOf(XmlPartParseError);
    expect((redacted as XmlPartParseError).partName).toBe('word/styles.xml');
    expect(exposedText(redacted)).not.toContain(SECRET);
  });

  test('a redacted stack keeps no message line that looks like a frame', () => {
    const inner = new RangeError(`first difference: "Seller shall pay\n    at ${SECRET} closing the sum"`);
    const redacted = redactComparisonError(toComparisonError(inner));
    const leaking = redactComparisonError(Object.assign(new Error(`clause\n    at ${SECRET} text`), { code: 'X', family: 'ComparisonInternalError' }));
    expect(exposedText(redacted)).not.toContain(SECRET);
    expect(exposedText(leaking)).not.toContain(SECRET);
    expect(String((leaking as Error).stack)).toMatch(/^\s+at .*:\d+:\d+\)?$/mu);
  });

  test('a TypeError from a defect is redacted like any internal error', () => {
    const redacted = redactComparisonError(toComparisonError(new TypeError(`Cannot read ${SECRET}`)));
    expect(redacted).toBeInstanceOf(ComparisonInternalError);
    expect(exposedText(redacted)).not.toContain(SECRET);
  });

  test('the markdoc entry refuses an unknown errorDetail too', async () => {
    const docx = await renderFuzzDocx({ blocks: [] }, '<w:p/>');
    await expect(compareWithRevisionAttribution(docx, docx, { revisionAttributionRanges: [], errorDetail: 'Redacted' as 'full' }))
      .rejects.toBeInstanceOf(TypeError);
  });

  test('an unknown errorDetail value is option misuse', async () => {
    const docx = await renderFuzzDocx({ blocks: [] }, '<w:p/>');
    await expect(compareDocuments(docx, docx, { errorDetail: 'partial' as 'full' })).rejects.toBeInstanceOf(TypeError);
  });
});

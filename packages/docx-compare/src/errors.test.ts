/**
 * Comparison errors carry a stable code and family (openspec change
 * add-docx-compare-v1-contract): a caller can tell a supported-content
 * refusal from a proof failure, malformed input and an internal defect
 * without matching message text.
 */

import { describe, expect } from 'vitest';
import { XmlPartParseError } from '@usejunior/docx-core';
import {
  compareDocuments,
  ComparisonError,
  ComparisonInternalError,
  comparisonErrorInfo,
  TaggedPublicationSafetyError,
  UnsupportedTextBoxRevisionError,
} from './index.js';
import { comparisonOptionError, ComparisonTimeoutError, rethrowIfAborting, toComparisonError } from './errors.js';
import { testAllure } from './testing/allure-test.js';
import { buildDocxFromBodyXml } from './testing/ooxml-fixtures.js';
import { FUZZ_AUTHOR, FUZZ_DATE, renderFuzzDocx } from './testing/structuralFuzz.js';

const TEST_FEATURE = 'add-docx-compare-v1-contract';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: TEST_FEATURE, story: 'Comparison Error Families', severity: 'critical' });

async function failureOf(run: Promise<unknown>): Promise<unknown> {
  return run.then(
    () => { throw new Error('expected the comparison to fail'); },
    (error: unknown) => error,
  );
}

describe('comparison error families', () => {
  test.openspec('an unsupported construct is refused with its documented code')(
    'a text box whose storage shape differs is UnsupportedContent with its code',
    async () => {
      const para = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
      const plain = (text: string) =>
        `<w:p><w:r><w:pict><v:shape><v:textbox><w:txbxContent>${para(text)}`
        + '</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>';
      const twin = (text: string) =>
        '<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:inline><a:graphic>'
        + `<a:graphicData><wps:wsp><wps:txbx><w:txbxContent>${para(text)}</w:txbxContent></wps:txbx>`
        + '</wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice>'
        + `<mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent>${para(text)}</w:txbxContent>`
        + '</v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>';
      const namespaces = {
        namespaces: {
          v: 'urn:schemas-microsoft-com:vml',
          wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
          a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
          wps: 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape',
        },
        ignorablePrefixes: ['wps'],
      };
      const failure = await failureOf(compareDocuments(
        await buildDocxFromBodyXml(plain('Charlie') + plain('Echo'), [], namespaces),
        await buildDocxFromBodyXml(twin('Charlie'), [], namespaces),
      ));

      expect(failure).toBeInstanceOf(UnsupportedTextBoxRevisionError);
      expect(failure).toBeInstanceOf(ComparisonError);
      expect(comparisonErrorInfo(failure)).toEqual({ code: 'UNSUPPORTED_TEXT_BOX_REVISION', family: 'UnsupportedContent' });
    },
    60_000,
  );

  /** The #1631 shape: the publication gate refuses its own result. */
  test.openspec('a refused publication proof is a proof failure')(
    'a refused publication is ComparisonProofFailure, never UnsupportedContent',
    async () => {
      const paragraph = '<w:p><w:r><w:t>the</w:t></w:r></w:p>';
      const table = '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>'
        + '<w:tr><w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>the</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
      const shell = (body: string) => renderFuzzDocx({ blocks: [] }, body);
      const failure = await failureOf(compareDocuments(
        await shell(paragraph + table + table + paragraph),
        await shell(table + paragraph + table + paragraph),
        { author: FUZZ_AUTHOR, date: FUZZ_DATE },
      ));

      expect(failure).toBeInstanceOf(TaggedPublicationSafetyError);
      expect(comparisonErrorInfo(failure)).toEqual({ code: 'PUBLICATION_PROOF_FAILED', family: 'ComparisonProofFailure' });
      expect((failure as TaggedPublicationSafetyError).failedChecks).toEqual(['rejectParagraphTopology']);
    },
    60_000,
  );

  test('a document without w:body is a ComparisonInputError', async () => {
    const JSZip = (await import('jszip')).default;
    const valid = await buildDocxFromBodyXml('<w:p/>');
    const zip = await JSZip.loadAsync(valid);
    zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>');
    const bodiless = await zip.generateAsync({ type: 'nodebuffer' });
    const failure = await failureOf(compareDocuments(valid, bodiless));

    expect(comparisonErrorInfo(failure)).toEqual({ code: 'DOCUMENT_BODY_MISSING', family: 'ComparisonInputError' });
  }, 60_000);

  test('option misuse stays a TypeError', async () => {
    const valid = await buildDocxFromBodyXml('<w:p/>');
    const failure = await failureOf(compareDocuments(valid, valid, { date: new Date(Number.NaN) }));
    expect(failure).toBeInstanceOf(TypeError);
    expect(comparisonErrorInfo(failure)).toBeUndefined();
  });
});

describe('toComparisonError at the public boundary', () => {
  test.openspec('an unexpected internal error is wrapped once with its cause')(
    'an unknown error is wrapped once as ComparisonInternalError with its cause',
    () => {
      const original = new RangeError('index out of range');
      const wrapped = toComparisonError(original);

      expect(wrapped).toBeInstanceOf(ComparisonInternalError);
      expect((wrapped as Error).cause).toBe(original);
      expect(comparisonErrorInfo(wrapped)).toEqual({ code: 'COMPARISON_INTERNAL_ERROR', family: 'ComparisonInternalError' });
      expect(toComparisonError(wrapped)).toBe(wrapped);
      expect(toComparisonError('a thrown string')).toBeInstanceOf(ComparisonInternalError);
    },
  );

  test('a known docx-core error keeps its identity and fields and gains a family', () => {
    const parse = new XmlPartParseError('word/styles.xml', new Error('unclosed tag'), 'revised');
    const passed = toComparisonError(parse);

    expect(passed).toBe(parse);
    expect((passed as XmlPartParseError).partName).toBe('word/styles.xml');
    expect(comparisonErrorInfo(passed)).toEqual({ code: 'XML_PART_UNPARSEABLE', family: 'ComparisonInputError' });
    // Non-enumerable, so serializing the error is unchanged.
    expect(Object.keys(passed as object)).not.toContain('family');

    const fidelity = Object.assign(new Error('fidelity'), { code: 'REVISION_FIDELITY_VIOLATION', failures: [] });
    expect(toComparisonError(fidelity)).toBe(fidelity);
    expect(comparisonErrorInfo(fidelity)).toEqual({ code: 'REVISION_FIDELITY_VIOLATION', family: 'ComparisonProofFailure' });
  });

  test('a TypeError from a defect is wrapped as internal; only option misuse passes through', () => {
    const defect = new TypeError("Cannot read properties of undefined (reading 'length')");
    const wrapped = toComparisonError(defect);
    expect(wrapped).toBeInstanceOf(ComparisonInternalError);
    expect((wrapped as Error).cause).toBe(defect);
    const misuse = comparisonOptionError('Unsupported revisionGrouping: x.');
    expect(toComparisonError(misuse)).toBe(misuse);
  });

  test('rethrowIfAborting rethrows a timeout and an XML refusal, nothing else', () => {
    expect(() => rethrowIfAborting(new ComparisonTimeoutError('late'))).toThrow(ComparisonTimeoutError);
    const refusal = Object.assign(new Error('DOCTYPE refused'), { name: 'XmlParseLimitError' });
    expect(() => rethrowIfAborting(refusal)).toThrow(refusal);
    expect(() => rethrowIfAborting(new Error('unclosed tag'))).not.toThrow();
  });

  test('an error with an unrelated code is still wrapped', () => {
    const io = Object.assign(new Error('disk'), { code: 'EIO' });
    const wrapped = toComparisonError(io);
    expect(wrapped).toBeInstanceOf(ComparisonInternalError);
    expect((wrapped as Error).cause).toBe(io);
  });
});

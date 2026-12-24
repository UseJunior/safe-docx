import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML, UnsupportedConformanceClassError } from '@usejunior/docx-core';
import { buildSyntheticDocx, WML_STRICT_NS } from '@usejunior/docx-core/testing';
import { compareDocuments as compareDocumentsRedacted } from '../index.js';

// These tests read refusal details, which the default errorDetail
// ('redacted') removes; ask for them explicitly.
const compareDocuments: typeof compareDocumentsRedacted = (original, revised, options = {}) =>
  compareDocumentsRedacted(original, revised, { errorDetail: 'full', ...options });


async function asStrict(buffer: Buffer): Promise<Buffer> {
  const archive = await DocxArchive.load(buffer);
  const xml = await archive.getDocumentXml();
  expect(xml).toContain(OOXML.W_NS);
  archive.setDocumentXml(xml.split(OOXML.W_NS).join(WML_STRICT_NS));
  return archive.save();
}

async function settle(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(() => undefined, (error: unknown) => error);
}

describe('comparison refuses WML Strict inputs', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 2.1
  test(
    '[SDX-CONF-03] either Strict input fails closed and the error names the side',
    async () => {
      let transitional: Buffer;
      let strict: Buffer;
      let bothStrict: unknown;
      let strictRevised: unknown;
      let strictOriginal: unknown;

      transitional = await buildSyntheticDocx({ paragraphs: ['Alpha bravo charlie.'] });
      strict = await asStrict(transitional);

      bothStrict = await settle(compareDocuments(strict, strict));
      strictRevised = await settle(compareDocuments(transitional, strict));
      strictOriginal = await settle(compareDocuments(strict, transitional));

      expect(bothStrict).toBeInstanceOf(UnsupportedConformanceClassError);
      expect(strictRevised).toBeInstanceOf(UnsupportedConformanceClassError);
      expect(strictOriginal).toBeInstanceOf(UnsupportedConformanceClassError);
      expect((bothStrict as UnsupportedConformanceClassError).code).toBe('UNSUPPORTED_CONFORMANCE_CLASS');

      expect((bothStrict as UnsupportedConformanceClassError).side).toBe('original');
      expect((strictRevised as UnsupportedConformanceClassError).side).toBe('revised');
      expect((strictRevised as UnsupportedConformanceClassError).message).toContain("the revised document's word/document.xml");
      expect((strictOriginal as UnsupportedConformanceClassError).side).toBe('original');
      expect((strictOriginal as UnsupportedConformanceClassError).message).toContain('WML Strict');
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 2.1
  test('a Transitional pair still compares', async () => {
    let original: Buffer;
    let revised: Buffer;
    let result: Awaited<ReturnType<typeof compareDocuments>>;

    original = await buildSyntheticDocx({ paragraphs: ['Alpha bravo charlie.'] });
    revised = await buildSyntheticDocx({ paragraphs: ['Alpha bravo delta.'] });

    result = await compareDocuments(original, revised);

    expect(result.document.length).toBeGreaterThan(0);
    expect(result.stats).toBeDefined();
  });
});

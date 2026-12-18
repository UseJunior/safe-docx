import { describe, expect, test } from 'vitest';
import JSZip from 'jszip';
import { buildSyntheticDocx } from '../src/integration/synthetic-docx-fixture.js';
import {
  UnsupportedConformanceClassError,
  WML_STRICT_NS,
  detectWmlConformanceClass,
} from '../src/primitives/conformance.js';
import { DocxDocument } from '../src/primitives/document.js';
import { OOXML } from '../src/primitives/namespaces.js';
import { parseXml } from '../src/primitives/xml.js';

const BODY_TEXT = 'Alpha bravo charlie.';

/**
 * Rewrite the main document part's WordprocessingML namespace. This is the
 * reproduction from #1025: the same package, with every `w:` element moved
 * from the Transitional namespace to the Strict one.
 */
async function withDocumentNamespace(buffer: Buffer, from: string, to: string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file('word/document.xml')!.async('string');
  expect(xml).toContain(from);
  zip.file('word/document.xml', xml.split(from).join(to));
  return Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
}

describe('WML conformance-class gate at load', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 2.1
  test(
    '[SDX-CONF-01] a Strict-namespace document.xml is refused instead of reading as empty',
    async () => {
      let strict: Buffer;
      let failure: unknown;

      {
        const transitional = await buildSyntheticDocx({ paragraphs: [BODY_TEXT] });
        strict = await withDocumentNamespace(transitional, OOXML.W_NS, WML_STRICT_NS);
      }

      failure = await DocxDocument.load(strict).then(
        () => undefined,
        (error: unknown) => error,
      );

      {
        expect(failure).toBeInstanceOf(UnsupportedConformanceClassError);
        const error = failure as UnsupportedConformanceClassError;
        expect(error.code).toBe('UNSUPPORTED_CONFORMANCE_CLASS');
        expect(error.name).toBe('UnsupportedConformanceClassError');
        expect(error.conformanceClass).toBe('strict');
        expect(error.namespaceUri).toBe(WML_STRICT_NS);
        expect(error.partPath).toBe('word/document.xml');
      }

      {
        const error = failure as UnsupportedConformanceClassError;
        expect(error.message).toContain('WML Strict');
        expect(error.message).toContain('ISO/IEC 29500 Strict');
        expect(error.message).toContain(WML_STRICT_NS);
        expect(error.hint).toMatch(/Transitional/);
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 2.1
  test(
    '[SDX-CONF-02] the unmodified Transitional package still loads and yields its text',
    async () => {
      let transitional: Buffer;
      let declaresStrictPrefix: Buffer;
      let text: string;
      let controlText: string;

      transitional = await buildSyntheticDocx({ paragraphs: [BODY_TEXT] });

      {
        const zip = await JSZip.loadAsync(transitional);
        const xml = await zip.file('word/document.xml')!.async('string');
        zip.file(
          'word/document.xml',
          xml.replace('<w:document ', `<w:document xmlns:strict="${WML_STRICT_NS}" `),
        );
        declaresStrictPrefix = Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
      }

      {
        // toPlainText renders the document view, which is keyed by paragraph
        // bookmarks; index first, as the MCP session path does.
        const doc = await DocxDocument.load(transitional);
        doc.normalize();
        doc.insertParagraphBookmarks('conformance-gate');
        text = await doc.toPlainText();
        const control = await DocxDocument.load(declaresStrictPrefix);
        control.normalize();
        control.insertParagraphBookmarks('conformance-gate');
        controlText = await control.toPlainText();
      }

      expect(text).toContain(BODY_TEXT);

      expect(controlText).toContain(BODY_TEXT);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 2.1
  test('detectWmlConformanceClass classifies by the root element namespace', async () => {
    let strictDoc: Document;
    let transitionalDoc: Document;
    let foreignDoc: Document;

    {
      strictDoc = parseXml(`<w:document xmlns:w="${WML_STRICT_NS}"><w:body/></w:document>`);
      transitionalDoc = parseXml(`<w:document xmlns:w="${OOXML.W_NS}"><w:body/></w:document>`);
      foreignDoc = parseXml('<root xmlns="urn:example:other"/>');
    }


    expect(detectWmlConformanceClass(strictDoc)).toBe('strict');
    expect(detectWmlConformanceClass(transitionalDoc)).toBe('transitional');
    expect(detectWmlConformanceClass(foreignDoc)).toBeNull();
  });
});

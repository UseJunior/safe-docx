import { describe, expect, test } from 'vitest';
import { DocxDocument } from '../primitives/document.js';
import { validateDocument } from '../primitives/validate_document.js';
import { readZipText } from '../primitives/zip.js';
import { parseXml } from '../primitives/xml.js';
import { generateDocx } from './compile.js';
import { GenerationSpecError } from './errors.js';
import type { DocumentSpec } from './types.js';

function minimalSpec(): DocumentSpec {
  return {
    meta: { title: 'Generation Skeleton', author: 'safe-docx tests', createdIso: '2026-06-10T00:00:00Z' },
    sections: [
      {
        blocks: [
          { kind: 'paragraph', runs: [{ kind: 'text', text: 'Hello generated world' }] },
          { kind: 'paragraph', runs: [{ kind: 'text', text: 'Second paragraph' }] },
        ],
      },
    ],
  };
}

describe('Traceability: from-scratch generation skeleton', () => {
  test(
    'Scenario: a minimal spec compiles to a loadable document',
    async () => {
      let spec!: DocumentSpec;
      spec = minimalSpec();

      let buffer!: Buffer;
      buffer = await generateDocx(spec);

      {
        const doc = await DocxDocument.load(buffer);
        doc.insertParagraphBookmarks('sdx-gen-001');
        const texts = doc.readParagraphs().paragraphs.map((p) => p.text);
        expect(texts).toContain('Hello generated world');
        expect(texts).toContain('Second paragraph');
      }

      {
        const doc = await DocxDocument.load(buffer);
        const result = validateDocument(doc.getDocumentXmlClone());
                expect(result.warnings).toEqual([]);
      }
    },
  );

  test(
    'Scenario: the spec is plain JSON-serializable data',
    async () => {
      let spec!: DocumentSpec;
      let cloned!: DocumentSpec;
      spec = minimalSpec();
      cloned = JSON.parse(JSON.stringify(spec)) as DocumentSpec;
      expect(cloned).toEqual(spec);

      let original!: Buffer;
      let fromClone!: Buffer;
      original = await generateDocx(spec);
      fromClone = await generateDocx(cloned);

      expect(fromClone.equals(original)).toBe(true);
    },
  );

  test(
    'Scenario: unimplemented spec features are rejected loudly',
    async () => {
      let unknownBlockSpec!: DocumentSpec;
      let unknownInlineSpec!: DocumentSpec;
      unknownBlockSpec = JSON.parse(
        '{"sections":[{"blocks":[{"kind":"contentControl","runs":[]}]}]}',
      ) as DocumentSpec;
      unknownInlineSpec = JSON.parse(
        '{"sections":[{"blocks":[{"kind":"paragraph","runs":[{"kind":"symbol","char":"F0E0"}]}]}]}',
      ) as DocumentSpec;

      let blockError: unknown;
      let inlineError: unknown;
      blockError = await generateDocx(unknownBlockSpec).then(
        () => null,
        (err: unknown) => err,
      );
      inlineError = await generateDocx(unknownInlineSpec).then(
        () => null,
        (err: unknown) => err,
      );

      expect(blockError).toBeInstanceOf(GenerationSpecError);
      expect((blockError as GenerationSpecError).code).toBe('unsupported_feature');
      expect((blockError as GenerationSpecError).path).toBe('/sections/0/blocks/0');
      expect(inlineError).toBeInstanceOf(GenerationSpecError);
      expect((inlineError as GenerationSpecError).code).toBe('unsupported_feature');
      expect((inlineError as GenerationSpecError).path).toBe('/sections/0/blocks/0/runs/0');
    },
  );

  test(
    'Scenario: generation is deterministic',
    async () => {
      let spec!: DocumentSpec;
      spec = minimalSpec();
      expect(spec.sections).toHaveLength(1);

      let first!: Buffer;
      let second!: Buffer;
      first = await generateDocx(spec);
      second = await generateDocx(spec);

      expect(second.equals(first)).toBe(true);
      expect(first.length).toBeGreaterThan(0);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.6.13
  // @conformance ECMA-376 edition 5, Part 1 § 17.6.11
  test(
    'Scenario: page size and margins are emitted in the section properties',
    async () => {
      let spec!: DocumentSpec;
      spec = minimalSpec();
      spec.sections[0]!.page = {
        sizeTwips: { w: 11906, h: 16838 },
        marginsTwips: { top: 1134, right: 1134, bottom: 1134, left: 1134 },
      };

      let sectPr!: Element;
      {
        const buffer = await generateDocx(spec);
        const documentXml = await readZipText(buffer, 'word/document.xml');
        expect(documentXml).not.toBeNull();
                const doc = parseXml(documentXml!);
        sectPr = doc.getElementsByTagName('w:sectPr').item(0)!;
        expect(sectPr).toBeTruthy();
      }

      {
        const pgSz = sectPr.getElementsByTagName('w:pgSz').item(0)!;
        const pgMar = sectPr.getElementsByTagName('w:pgMar').item(0)!;
        expect(pgSz.getAttribute('w:w')).toBe('11906');
        expect(pgSz.getAttribute('w:h')).toBe('16838');
        expect(pgMar.getAttribute('w:top')).toBe('1134');
        expect(pgMar.getAttribute('w:left')).toBe('1134');
        // Unspecified members fill in from the standard defaults rather than
        // being omitted, because readers diverge in their fallback values.
        expect(pgMar.getAttribute('w:header')).toBe('720');
        expect(pgMar.getAttribute('w:gutter')).toBe('0');
      }
    },
  );
});

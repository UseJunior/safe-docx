import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { collectFieldStructureIssues } from '@usejunior/docx-core/testing';
import { describe, expect, test } from 'vitest';
import { compareDocuments, type CompareOptions } from './index.js';
import { acceptAllChanges, rejectAllChanges } from './tagged/trackChangesAcceptorAst.js';
import {
  buildDocxFromBodyXml,
  paragraphWithText,
} from './testing/ooxml-fixtures.js';

const FIXED_DATE = new Date('2026-07-24T12:00:00Z');
const REAL_FIXTURES_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../tests/test_documents/open-agreements',
);
const MOVED_PARAGRAPH = 'The quick brown fox jumps over the lazy dog today';

async function documentXml(docx: Buffer): Promise<string> {
  return (await DocxArchive.load(docx)).getDocumentXml();
}

describe('compareDocuments options', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test(
    'ignoreFormatting controls run-property revision detection',
    async () => {
      const original = await buildDocxFromBodyXml(
          '<w:p>' +
            '<w:r><w:rPr><w:i/></w:rPr><w:t>Same text</w:t></w:r>' +
            '<w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t> unchanged</w:t></w:r>' +
            '</w:p>',
        );
      const revised = await buildDocxFromBodyXml(
          '<w:p>' +
            '<w:r><w:rPr><w:b/></w:rPr><w:t>Same text</w:t></w:r>' +
            '<w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t> unchanged</w:t></w:r>' +
            '</w:p>',
        );

      const detected = await compareDocuments(original, revised, {
          date: FIXED_DATE,
          ignoreFormatting: false,
        });
      const ignored = await compareDocuments(original, revised, {
          date: FIXED_DATE,
          ignoreFormatting: true,
        });

      expect(await documentXml(detected.document)).toContain('<w:rPrChange');
      {
        const ignoredXml = await documentXml(ignored.document);
        const acceptedXml = acceptAllChanges(ignoredXml);
        const rejectedXml = rejectAllChanges(ignoredXml);
        expect(ignoredXml).not.toContain('<w:rPrChange');
        for (const projection of [acceptedXml, rejectedXml]) {
          expect(projection).toContain('<w:b/>');
          expect(projection).not.toContain('<w:i/>');
          expect(projection).toContain('<w:u w:val="single"');
        }
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  test(
    'detectMoves prevents matching deleted and inserted content from becoming moves',
    async () => {
      const original = await buildDocxFromBodyXml(
          paragraphWithText(MOVED_PARAGRAPH) +
            paragraphWithText('Middle paragraph stays put') +
            paragraphWithText('Final paragraph also stays'),
        );
      const revised = await buildDocxFromBodyXml(
          paragraphWithText('Middle paragraph stays put') +
            paragraphWithText('Final paragraph also stays') +
            paragraphWithText(MOVED_PARAGRAPH),
        );

      const compared = await compareDocuments(original, revised, {
          date: FIXED_DATE,
          detectMoves: true,
        });
      const disabled = await compareDocuments(original, revised, {
          date: FIXED_DATE,
          detectMoves: false,
        });
      const comparedXml = await documentXml(compared.document);
      const disabledXml = await documentXml(disabled.document);

      {
        expect(comparedXml).toContain('<w:moveFrom');
        expect(comparedXml).toContain('<w:moveTo');
        expect(comparedXml).not.toContain('<w:delText');
        expect(collectFieldStructureIssues(comparedXml)).toEqual([]);
        const document = parseXml(comparedXml);
        const paragraphs = (xml: string): string[] => {
          const projected = parseXml(xml);
          const body = projected.getElementsByTagNameNS(
            'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
            'body',
          )[0]!;
          return Array.from(body.childNodes)
            .filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === 'p')
            .map((paragraph) => paragraph.textContent ?? '');
        };
        const rangeIds = new Set([
          ...Array.from(document.getElementsByTagNameNS(
            'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
            'moveFromRangeStart',
          )),
          ...Array.from(document.getElementsByTagNameNS(
            'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
            'moveToRangeStart',
          )),
        ].map((element) => element.getAttributeNS(
          'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
          'id',
        )));
        for (const direction of ['From', 'To']) {
          const start = document.getElementsByTagNameNS(
            'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
            `move${direction}RangeStart`,
          )[0]!;
          const end = document.getElementsByTagNameNS(
            'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
            `move${direction}RangeEnd`,
          )[0]!;
          expect(start.getAttributeNS(
            'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
            'author',
          )).not.toBe('');
          expect(start.getAttributeNS(
            'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
            'date',
          )).not.toBe('');
          expect(end.hasAttributeNS(
            'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
            'name',
          )).toBe(false);
          for (const revision of Array.from(document.getElementsByTagNameNS(
            'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
            `move${direction}`,
          ))) {
            expect(revision.getElementsByTagNameNS(
              'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
              'p',
            )).toHaveLength(0);
            expect(rangeIds.has(revision.getAttributeNS(
              'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
              'id',
            ))).toBe(false);
          }
        }
        expect(paragraphs(rejectAllChanges(comparedXml))).toEqual([
          MOVED_PARAGRAPH,
          'Middle paragraph stays put',
          'Final paragraph also stays',
        ]);
        expect(paragraphs(acceptAllChanges(comparedXml))).toEqual([
          'Middle paragraph stays put',
          'Final paragraph also stays',
          MOVED_PARAGRAPH,
        ]);
        expect(compared.stats).toMatchObject({
          insertions: 0,
          deletions: 0,
          insertedRanges: 0,
          deletedRanges: 0,
        });
      }
      expect(disabledXml).not.toContain('<w:moveFrom');
      expect(disabledXml).not.toContain('<w:moveTo');
      expect(disabledXml).toContain('<w:del');
      expect(disabledXml).toContain('<w:ins');
    },
  );

  test(
    'omitting the options is equivalent to passing the documented defaults (same document.xml)',
    async () => {
      // Assert on document.xml, NOT the full .docx bytes: the ZIP container is not
      // byte-deterministic across independent serializations (entry order / metadata),
      // so a raw Buffer.compare of two packages is flaky even for identical content.
      const fixture = await readFile(join(REAL_FIXTURES_DIR, 'bonterms-mutual-nda.docx'));

      const omitted = await compareDocuments(fixture, fixture, {
          date: FIXED_DATE,
        });
      const explicitDefaults = await compareDocuments(fixture, fixture, {
          date: FIXED_DATE,
          ignoreFormatting: false,
          detectMoves: true,
        });

      expect(await documentXml(omitted.document)).toBe(await documentXml(explicitDefaults.document));
    },
    // Two full real-document comparisons; under the release coverage run this
    // takes ~11s on CI runners (~3.5s locally), so 10s timed out v0.21.1.
    60_000,
  );

  test(
    'omitted options apply the documented defaults on a differing pair (format detection on, move detection on)',
    async () => {
      // A self-compare cannot prove the default *values* (no diff exists to act on).
      // Compare a pair with BOTH a formatting change and a moved paragraph, with the
      // options OMITTED, and assert the output carries the markup those defaults produce.
      const original = await buildDocxFromBodyXml(
          '<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Formatting sample</w:t></w:r></w:p>' +
            paragraphWithText(MOVED_PARAGRAPH) +
            paragraphWithText('Static middle paragraph'),
        );
      const revised = await buildDocxFromBodyXml(
          '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Formatting sample</w:t></w:r></w:p>' +
            paragraphWithText('Static middle paragraph') +
            paragraphWithText(MOVED_PARAGRAPH),
        );

      const omitted = await compareDocuments(original, revised, {
          date: FIXED_DATE,
        });
      const omittedXml = await documentXml(omitted.document);

      expect(omittedXml).toContain('<w:rPrChange');
      expect(omittedXml).toContain('<w:moveFrom');
      expect(omittedXml).toContain('<w:moveTo');
    },
  );

  test(
    'publishes source-exact projections through the sole deterministic package pipeline',
    async () => {
      const original = await buildDocxFromBodyXml('<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Original package text</w:t></w:r></w:p>');
      const revised = await buildDocxFromBodyXml('<w:p><w:pPr><w:pStyle w:val="Heading3"/></w:pPr><w:r><w:t>Revised package text</w:t></w:r></w:p>');
      const result = await compareDocuments(original, revised, { date: FIXED_DATE });
      const output = await documentXml(result.document);
      expect(parseXml(acceptAllChanges(output)).documentElement.textContent).toContain('Revised package text');
      expect(parseXml(rejectAllChanges(output)).documentElement.textContent).toContain('Original package text');
    },
  );

  test(
    'rejects every retired public comparison selector instead of ignoring it',
    async () => {
      const original = await buildDocxFromBodyXml(paragraphWithText('Original library-default text'));
      const revised = await buildDocxFromBodyXml(paragraphWithText('Revised library-default text'));

      const removedOptions = await ([
        { reconstructionMode: 'rebuild' },
        { comparisonStrategy: 'legacy' },
        { engine: 'atomizer' },
        { premergeRuns: false },
        { maxWordRefinementChangeRanges: 2 },
      ] as const);

      {
        for (const removed of removedOptions) {
          await expect(compareDocuments(
            original,
            revised,
            removed as unknown as CompareOptions,
          )).rejects.toThrow(`Unsupported comparison option: ${Object.keys(removed)[0]}`);
        }
      }
    },
  );
});

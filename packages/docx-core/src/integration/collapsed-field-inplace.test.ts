/**
 * Integration Tests — Collapsed Field Inplace Reconstruction
 *
 * Verifies that collapsed field sequences (PAGEREF, REF, etc.) are correctly
 * replayed as multi-run structures inside tracked change wrappers during
 * inplace reconstruction.
 *
 * Bug: insertDeletedRun and insertMoveFromRun packed all field atoms into a
 * single cloned run, breaking multi-run field structure (orphaned fldChar,
 * leaked instrText).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/34
 */

import { describe, expect, test } from 'vitest';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { compareDocuments } from '@usejunior/docx-compare';
import { DocxArchive } from '../shared/docx/DocxArchive.js';
import { acceptAllChanges, rejectAllChanges } from '@usejunior/docx-compare';
import { extractTextWithParagraphs } from '@usejunior/docx-compare/testing';

// Comparisons here pass errorDetail: 'full' because the tests read failure
// details, which the default 'redacted' removes.

// =============================================================================
// Fixture: Dedicated-run PAGEREF field (field chars in separate runs)
// =============================================================================

const DEDICATED_RUN_FIELD_ORIGINAL = `
<w:p>
  <w:r><w:t>See page </w:t></w:r>
  <w:r><w:fldChar w:fldCharType="begin"/></w:r>
  <w:r><w:instrText xml:space="preserve"> PAGEREF _Toc123 \\h </w:instrText></w:r>
  <w:r><w:fldChar w:fldCharType="separate"/></w:r>
  <w:r><w:t>23</w:t></w:r>
  <w:r><w:fldChar w:fldCharType="end"/></w:r>
  <w:r><w:t> for details.</w:t></w:r>
</w:p>`;

const DEDICATED_RUN_FIELD_REVISED = `
<w:p>
  <w:r><w:t>See page </w:t></w:r>
  <w:r><w:fldChar w:fldCharType="begin"/></w:r>
  <w:r><w:instrText xml:space="preserve"> PAGEREF _Toc123 \\h </w:instrText></w:r>
  <w:r><w:fldChar w:fldCharType="separate"/></w:r>
  <w:r><w:t>42</w:t></w:r>
  <w:r><w:fldChar w:fldCharType="end"/></w:r>
  <w:r><w:t> for details.</w:t></w:r>
</w:p>`;

// =============================================================================
// Fixture: Mixed-run REF field (field chars share a run with regular text)
// =============================================================================

const MIXED_RUN_FIELD_ORIGINAL = `
<w:p>
  <w:r>
    <w:t>A notice given in accordance with Section </w:t>
    <w:fldChar w:fldCharType="begin"/>
    <w:instrText xml:space="preserve"> REF _Ref473570720 \\r \\h </w:instrText>
    <w:fldChar w:fldCharType="separate"/>
    <w:t>20.7.2</w:t>
    <w:fldChar w:fldCharType="end"/>
    <w:t xml:space="preserve"> shall be deemed effective.</w:t>
  </w:r>
</w:p>`;

const MIXED_RUN_FIELD_REVISED = `
<w:p>
  <w:r>
    <w:t>A notice given in accordance with Section </w:t>
    <w:fldChar w:fldCharType="begin"/>
    <w:instrText xml:space="preserve"> REF _Ref473570720 \\r \\h </w:instrText>
    <w:fldChar w:fldCharType="separate"/>
    <w:t>20.8.1</w:t>
    <w:fldChar w:fldCharType="end"/>
    <w:t xml:space="preserve"> shall be deemed effective.</w:t>
  </w:r>
</w:p>`;

// =============================================================================
// Helpers
// =============================================================================

function countFieldCharPairs(xml: string): { begins: number; ends: number; balanced: boolean } {
  const begins = (xml.match(/w:fldCharType="begin"/g) || []).length;
  const ends = (xml.match(/w:fldCharType="end"/g) || []).length;
  return { begins, ends, balanced: begins === ends };
}

/**
 * Count the number of `<w:r>` elements inside each tracked change wrapper.
 * A correctly multi-run-replayed collapsed field should have multiple runs.
 */
function countRunsInTrackedChangeWrappers(xml: string, wrapperTag: string): number[] {
  const counts: number[] = [];
  const wrapperRegex = new RegExp(`<${wrapperTag}[^>]*>(.*?)</${wrapperTag}>`, 'gs');
  let match;
  while ((match = wrapperRegex.exec(xml)) !== null) {
    const content = match[1]!;
    const runs = (content.match(/<w:r[ >]/g) || []).length;
    counts.push(runs);
  }
  return counts;
}

function hasLeakedInstrText(xml: string): boolean {
  // instrText should only appear between fldChar[begin] and fldChar[separate].
  // If it appears outside a tracked change wrapper without a preceding begin in the
  // same wrapper, that's a leak. A simpler check: instrText should never be a
  // direct child of a run that has no fldChar[begin] in the same tracked change scope.
  // For simplicity, check that every instrText is preceded by a fldChar[begin]
  // within the same parent wrapper.
  const instrTextRegex = /<w:instrText[^>]*>[^<]*<\/w:instrText>/g;
  const matches = xml.match(instrTextRegex);
  if (!matches) return false;

  // Check that no instrText appears outside of any field structure
  // A leaked instrText would be visible as rendered text in Word
  for (const match of matches) {
    const idx = xml.indexOf(match);
    // Look backwards from this instrText for the nearest fldChar
    const preceding = xml.slice(0, idx);
    const lastBegin = preceding.lastIndexOf('fldCharType="begin"');
    const lastEnd = preceding.lastIndexOf('fldCharType="end"');
    if (lastBegin < 0 || lastEnd > lastBegin) {
      return true; // instrText without a preceding begin, or after an end
    }
  }
  return false;
}

// =============================================================================
// Tests
// =============================================================================


describe('Collapsed field inplace reconstruction', () => {
  describe('Dedicated-run field (PAGEREF)', () => {
    let resultXml: string;

    // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
    test('result-only PAGEREF change preserves the field and redlines only cached text', async () => {

      const [original, revised] = await Promise.all([
        buildDocxFromBodyXml(DEDICATED_RUN_FIELD_ORIGINAL),
        buildDocxFromBodyXml(DEDICATED_RUN_FIELD_REVISED),
      ]);

      let result: Awaited<ReturnType<typeof compareDocuments>>;
      {
        result = await compareDocuments(original, revised, {
        errorDetail: 'full',
        });
        const archive = await DocxArchive.load(result.document);
        resultXml = await archive.getDocumentXml();
              }

      {
        const fieldPairs = countFieldCharPairs(resultXml);
                expect(fieldPairs.balanced, 'fldChar begin/end counts must be balanced').toBe(true);
        expect(hasLeakedInstrText(resultXml), 'instrText must not leak outside field boundaries').toBe(false);
        // Measured 2026-08-14: Word 16.112 and Aspose.Words 25.10 both preserve
        // a PAGEREF field whose instruction is unchanged and redline only 23→42.
        const deletedWrapper = resultXml.match(/<w:del[^>]*>[^]*?<\/w:del>/)?.[0] ?? '';
        expect(deletedWrapper).not.toContain('<w:fldChar');
        const delRunCounts = countRunsInTrackedChangeWrappers(resultXml, 'w:del');
        expect(delRunCounts).toEqual([1]);
      }

      {
        const acceptedText = extractTextWithParagraphs(acceptAllChanges(resultXml));
        expect(acceptedText).toContain('42');
        expect(acceptedText).toContain('See page');
        expect(acceptedText).toContain('for details.');
      }

      {
        const rejectedText = extractTextWithParagraphs(rejectAllChanges(resultXml));
        expect(rejectedText).toContain('23');
        expect(rejectedText).toContain('See page');
        expect(rejectedText).toContain('for details.');
      }
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
    test('field structure is valid: every fldChar[begin] has matching end', async () => {
      let xml: string;
      {
        const [original, revised] = await Promise.all([
          buildDocxFromBodyXml(DEDICATED_RUN_FIELD_ORIGINAL),
          buildDocxFromBodyXml(DEDICATED_RUN_FIELD_REVISED),
        ]);
        const result = await compareDocuments(original, revised, {
        errorDetail: 'full',
        });
        const archive = await DocxArchive.load(result.document);
        xml = await archive.getDocumentXml();
      }
      {
        const pairs = countFieldCharPairs(xml);
        expect(pairs.balanced).toBe(true);
        expect(pairs.begins).toBeGreaterThan(0);
      }
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
    test('no instrText leakage outside field boundaries', async () => {
      let xml: string;
      {
        const [original, revised] = await Promise.all([
          buildDocxFromBodyXml(DEDICATED_RUN_FIELD_ORIGINAL),
          buildDocxFromBodyXml(DEDICATED_RUN_FIELD_REVISED),
        ]);
        const result = await compareDocuments(original, revised, {
        errorDetail: 'full',
        });
        const archive = await DocxArchive.load(result.document);
        xml = await archive.getDocumentXml();
      }
      expect(hasLeakedInstrText(xml)).toBe(false);
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
    test('accept-all recovers revised text', async () => {
      let xml: string;
      {
        const [original, revised] = await Promise.all([
          buildDocxFromBodyXml(DEDICATED_RUN_FIELD_ORIGINAL),
          buildDocxFromBodyXml(DEDICATED_RUN_FIELD_REVISED),
        ]);
        const result = await compareDocuments(original, revised, {
        errorDetail: 'full',
        });
        const archive = await DocxArchive.load(result.document);
        xml = await archive.getDocumentXml();
      }
      {
        const acceptedText = extractTextWithParagraphs(acceptAllChanges(xml));
        expect(acceptedText).toContain('42');
      }
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
    test('reject-all recovers original text', async () => {
      let xml: string;
      {
        const [original, revised] = await Promise.all([
          buildDocxFromBodyXml(DEDICATED_RUN_FIELD_ORIGINAL),
          buildDocxFromBodyXml(DEDICATED_RUN_FIELD_REVISED),
        ]);
        const result = await compareDocuments(original, revised, {
        errorDetail: 'full',
        });
        const archive = await DocxArchive.load(result.document);
        xml = await archive.getDocumentXml();
      }
      {
        const rejectedText = extractTextWithParagraphs(rejectAllChanges(xml));
        expect(rejectedText).toContain('23');
      }
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
    test('tagged publication succeeds without fallback metadata', async () => {
      let result: Awaited<ReturnType<typeof compareDocuments>>;
      {
        const [original, revised] = await Promise.all([
          buildDocxFromBodyXml(DEDICATED_RUN_FIELD_ORIGINAL),
          buildDocxFromBodyXml(DEDICATED_RUN_FIELD_REVISED),
        ]);
        result = await compareDocuments(original, revised, {
        errorDetail: 'full',
        });
      }
      expect(result.engine).toBe('tagged-tree');
    });
  });

  describe('Mixed-run field (REF with surrounding text)', () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
    test('deleted field does not duplicate surrounding text', async () => {
      let xml: string;
      {
        const [original, revised] = await Promise.all([
          buildDocxFromBodyXml(MIXED_RUN_FIELD_ORIGINAL),
          buildDocxFromBodyXml(MIXED_RUN_FIELD_REVISED),
        ]);
        const result = await compareDocuments(original, revised, {
        errorDetail: 'full',
        });
        const archive = await DocxArchive.load(result.document);
        xml = await archive.getDocumentXml();
      }
      {
        const rejectedText = extractTextWithParagraphs(rejectAllChanges(xml));
        const sectionCount = (rejectedText.match(/A notice given in accordance with Section/g) || []).length;
        const effectiveCount = (rejectedText.match(/shall be deemed effective/g) || []).length;
                expect(sectionCount, 'surrounding text "Section" should appear exactly once').toBe(1);
        expect(effectiveCount, 'surrounding text "effective" should appear exactly once').toBe(1);
      }
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
    test('accept-all recovers revised text', async () => {
      let xml: string;
      {
        const [original, revised] = await Promise.all([
          buildDocxFromBodyXml(MIXED_RUN_FIELD_ORIGINAL),
          buildDocxFromBodyXml(MIXED_RUN_FIELD_REVISED),
        ]);
        const result = await compareDocuments(original, revised, {
        errorDetail: 'full',
        });
        const archive = await DocxArchive.load(result.document);
        xml = await archive.getDocumentXml();
      }
      {
        const acceptedText = extractTextWithParagraphs(acceptAllChanges(xml));
        expect(acceptedText).toContain('20.8.1');
      }
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
    test('reject-all recovers original text', async () => {
      let xml: string;
      {
        const [original, revised] = await Promise.all([
          buildDocxFromBodyXml(MIXED_RUN_FIELD_ORIGINAL),
          buildDocxFromBodyXml(MIXED_RUN_FIELD_REVISED),
        ]);
        const result = await compareDocuments(original, revised, {
        errorDetail: 'full',
        });
        const archive = await DocxArchive.load(result.document);
        xml = await archive.getDocumentXml();
      }
      {
        const rejectedText = extractTextWithParagraphs(rejectAllChanges(xml));
        expect(rejectedText).toContain('20.7.2');
      }
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
    test('non-field text appears exactly once', async () => {
      let xml: string;
      {
        const [original, revised] = await Promise.all([
          buildDocxFromBodyXml(MIXED_RUN_FIELD_ORIGINAL),
          buildDocxFromBodyXml(MIXED_RUN_FIELD_REVISED),
        ]);
        const result = await compareDocuments(original, revised, {
        errorDetail: 'full',
        });
        const archive = await DocxArchive.load(result.document);
        xml = await archive.getDocumentXml();
      }
      {
        const rejectedText = extractTextWithParagraphs(rejectAllChanges(xml));
        const acceptedText = extractTextWithParagraphs(acceptAllChanges(xml));

        // In both accept and reject projections, surrounding text should appear once
        expect((rejectedText.match(/shall be deemed effective/g) || []).length).toBe(1);
        expect((acceptedText.match(/shall be deemed effective/g) || []).length).toBe(1);
      }
    });
  });

  describe('instrText conversion', () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
    test('deleted field uses w:delInstrText instead of w:instrText', async () => {
      let xml: string;
      {
        const [original, revised] = await Promise.all([
          buildDocxFromBodyXml(DEDICATED_RUN_FIELD_ORIGINAL),
          buildDocxFromBodyXml(DEDICATED_RUN_FIELD_REVISED),
        ]);
        const result = await compareDocuments(original, revised, {
        errorDetail: 'full',
        });
        const archive = await DocxArchive.load(result.document);
        xml = await archive.getDocumentXml();
      }
      {
        // Check that w:del wrappers use w:delInstrText (not w:instrText)
        const delRegex = /<w:del[^>]*>(.*?)<\/w:del>/gs;
        let match;
        while ((match = delRegex.exec(xml)) !== null) {
          const delContent = match[1]!;
          if (delContent.includes('InstrText') || delContent.includes('instrText')) {
            expect(delContent).toContain('w:delInstrText');
            expect(delContent).not.toMatch(/<w:instrText/);
          }
        }
      }
      {
        const rejectedXml = rejectAllChanges(xml);
        // After rejection, w:del content is unwrapped and w:delInstrText becomes w:instrText
        expect(rejectedXml).not.toContain('w:delInstrText');
      }
    });
  });

  describe('Edge cases', () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
    test('inserted field preserves multi-run structure in w:ins wrapper', async () => {
      let xml: string;
      {
        // Original has no field, revised adds one
        const noFieldOriginal = `
<w:p>
  <w:r><w:t>See page 23 for details.</w:t></w:r>
</w:p>`;

        const [original, revised] = await Promise.all([
          buildDocxFromBodyXml(noFieldOriginal),
          buildDocxFromBodyXml(DEDICATED_RUN_FIELD_REVISED),
        ]);

        const result = await compareDocuments(original, revised, {
        errorDetail: 'full',
        });

        const archive = await DocxArchive.load(result.document);
        xml = await archive.getDocumentXml();
      }
      {
        const fieldPairs = countFieldCharPairs(xml);
        expect(fieldPairs.balanced).toBe(true);
        expect(hasLeakedInstrText(xml)).toBe(false);
      }
    });
  });
});

import { describe, expect, test } from 'vitest';
import { OOXML, parseXml } from '@usejunior/docx-core';
import { extractRoundTripComparisonText } from './fieldComparisonSemantics.js';
import {
  compareTexts,
  extractTextWithParagraphs,
} from './tagged/trackChangesAcceptorAst.js';



/** The private-use codepoint a Wingdings ballot box occupies. */
const BALLOT_BOX = '\uF0A8';
/** A different Wingdings glyph, used as a discriminating control. */
const CHECKED_BOX = '\uF0FE';

/** U+FFFD, as ordinary authored text. */
const REPLACEMENT = '\uFFFD';

const WINGDINGS_RPR = '<w:rPr><w:rFonts w:ascii="Wingdings" w:hAnsi="Wingdings"/></w:rPr>';

function documentXml(body: string): string {
  return (
    `<w:document xmlns:w="${OOXML.W_NS}"><w:body>${body}<w:sectPr/></w:body></w:document>`
  );
}

/** `Alpha <glyph> Bravo`, with the glyph spelled as `w:sym`. */
function withSym(char = 'F0A8', font = 'Wingdings'): string {
  return documentXml(
    '<w:p><w:r><w:t xml:space="preserve">Alpha </w:t></w:r>'
      + `<w:r>${WINGDINGS_RPR}<w:sym w:font="${font}" w:char="${char}"/></w:r>`
      + '<w:r><w:t xml:space="preserve"> Bravo</w:t></w:r></w:p>',
  );
}

/** The same glyph, spelled as a literal private-use character inside `w:t`. */
function withLiteralCodepoint(char = BALLOT_BOX): string {
  return documentXml(
    '<w:p><w:r><w:t xml:space="preserve">Alpha </w:t></w:r>'
      + `<w:r>${WINGDINGS_RPR}<w:t>${char}</w:t></w:r>`
      + '<w:r><w:t xml:space="preserve"> Bravo</w:t></w:r></w:p>',
  );
}

/** The same paragraph with the glyph gone: the loss the gate has to catch. */
function withGlyphLost(): string {
  return documentXml(
    '<w:p><w:r><w:t xml:space="preserve">Alpha </w:t></w:r>'
      + '<w:r><w:t xml:space="preserve"> Bravo</w:t></w:r></w:p>',
  );
}

/**
 * The projection as it stood before this regression existed: `w:t` and
 * `w:delText` character data only. Kept in the test rather than in the library
 * so the assertions below can show *why* the shipped projection had to widen,
 * instead of merely asserting that it did.
 */
function legacyTextOnlyProjection(xml: string): string {
  const document = parseXml(xml);
  const paragraphs = Array.from(document.getElementsByTagNameNS(OOXML.W_NS, 'p'));
  return paragraphs
    .map((paragraph) => {
      const parts: string[] = [];
      for (const localName of ['t', 'delText']) {
        const nodes = paragraph.getElementsByTagNameNS(OOXML.W_NS, localName);
        for (let index = 0; index < nodes.length; index += 1) {
          parts.push(nodes.item(index)?.textContent ?? '');
        }
      }
      return parts.join('');
    })
    .join('\n');
}

describe('round-trip comparison projection of w:sym', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  test(
    'a lost symbol glyph now fails the round-trip text comparison the safety gate runs',
    async () => {
      let kept!: string;
      let lost!: string;
      let gate!: ReturnType<typeof compareTexts>;
      let unchangedGate!: ReturnType<typeof compareTexts>;
      let legacyKept!: string;
      let legacyLost!: string;

      kept = extractRoundTripComparisonText(withSym());
      lost = extractRoundTripComparisonText(withGlyphLost());
      gate = compareTexts(kept, lost);
      // Control in the opposite direction: the same comparison over a pair
      // that really is unchanged must still report a match, so a green run
      // above is a result and not a stuck assertion.
      unchangedGate = compareTexts(kept, extractRoundTripComparisonText(withSym()));
      legacyKept = legacyTextOnlyProjection(withSym());
      legacyLost = legacyTextOnlyProjection(withGlyphLost());
      expect(gate.normalizedIdentical).toBe(false);
      expect(unchangedGate.normalizedIdentical).toBe(true);
      // Negative control: this is exactly what used to let the loss through.
      expect(legacyKept).toBe(legacyLost);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  test(
    'the w:sym and literal-codepoint spellings of one glyph project identically',
    async () => {
      let asSym!: string;
      let asLiteral!: string;
      let asOtherGlyph!: string;
      let legacyAsSym!: string;
      let legacyAsLiteral!: string;

      asSym = extractRoundTripComparisonText(withSym());
      asLiteral = extractRoundTripComparisonText(withLiteralCodepoint());
      asOtherGlyph = extractRoundTripComparisonText(withLiteralCodepoint(CHECKED_BOX));
      legacyAsSym = legacyTextOnlyProjection(withSym());
      legacyAsLiteral = legacyTextOnlyProjection(withLiteralCodepoint());
      expect(asSym).toBe(asLiteral);
      expect(asSym).toContain(BALLOT_BOX);
      expect(asOtherGlyph).not.toBe(asSym);
      // Negative control: the w:t-only projection reported the re-spelling
      // as a mass character loss.
      expect(legacyAsSym).not.toBe(legacyAsLiteral);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  test(
    'w:sym/@w:font is deliberately outside the projected text identity',
    async () => {
      let wingdings!: string;
      let symbolFont!: string;
      let differentChar!: string;

      wingdings = extractRoundTripComparisonText(withSym('F0A8', 'Wingdings'));
      symbolFont = extractRoundTripComparisonText(withSym('F0A8', 'Symbol'));
      differentChar = extractRoundTripComparisonText(withSym('F0FE', 'Wingdings'));
      expect(wingdings).toBe(symbolFont);
      expect(differentChar).not.toBe(wingdings);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  test(
    'empty w:t runs around a w:sym do not perturb either projection',
    async () => {
      let padded!: string;
      let plain!: string;
      let paddedParagraphs!: string;
      let plainParagraphs!: string;

      {
        // Word emits contentless <w:t/> runs routinely -- around bookmarks,
        // after a resolved deletion, in a split run. They carry no characters,
        // so the projection must be identical with and without them.
        padded = extractRoundTripComparisonText(
          documentXml(
            '<w:p><w:r><w:t xml:space="preserve">Alpha </w:t></w:r>'
              + '<w:r><w:t/></w:r>'
              + `<w:r>${WINGDINGS_RPR}<w:sym w:font="Wingdings" w:char="F0A8"/></w:r>`
              + '<w:r><w:t/></w:r>'
              + '<w:r><w:t xml:space="preserve"> Bravo</w:t></w:r></w:p>',
          ),
        );
        plain = extractRoundTripComparisonText(withSym());
        paddedParagraphs = extractTextWithParagraphs(
          documentXml(
            '<w:p><w:r><w:t/></w:r>'
              + '<w:r><w:sym w:font="Wingdings" w:char="F0A8"/></w:r></w:p>',
          ),
        );
        plainParagraphs = extractTextWithParagraphs(
          documentXml('<w:p><w:r><w:sym w:font="Wingdings" w:char="F0A8"/></w:r></w:p>'),
        );
      }
      expect(padded).toBe(plain);
      expect(paddedParagraphs).toBe(plainParagraphs);
      // Control: the glyph is still present, so this is not two empty strings
      // agreeing with each other.
      expect(padded).toContain(BALLOT_BOX);
      expect(paddedParagraphs).toBe(BALLOT_BOX);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  test(
    'an unresolvable w:sym does not compare equal to a document that authored U+FFFD',
    async () => {
      let unresolvedSym!: string;
      let authoredReplacement!: string;
      let resolvedReplacement!: string;

      {
        unresolvedSym = extractRoundTripComparisonText(
          documentXml('<w:p><w:r><w:sym w:font="Wingdings"/></w:r></w:p>'),
        );
        authoredReplacement = extractRoundTripComparisonText(
          documentXml(`<w:p><w:r><w:t>${REPLACEMENT}</w:t></w:r></w:p>`),
        );
        resolvedReplacement = extractRoundTripComparisonText(withSym('FFFD'));
      }
      expect(compareTexts(unresolvedSym, authoredReplacement).normalizedIdentical).toBe(false);
      // Control: a w:sym that genuinely carries U+FFFD still resolves to it.
      expect(resolvedReplacement).toContain(REPLACEMENT);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  test(
    'a symbol inside a suppressed TOC page-number cache stays suppressed',
    async () => {
      let projected!: string;
      let plainParagraph!: string;

      projected = extractRoundTripComparisonText(
        documentXml(
          '<w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr>'
            + '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
            + '<w:r><w:instrText xml:space="preserve"> PAGEREF _Toc1 \\h </w:instrText></w:r>'
            + '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
            + '<w:r><w:sym w:font="Wingdings" w:char="F0A8"/><w:t>19</w:t></w:r>'
            + '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>',
        ),
      );
      plainParagraph = extractRoundTripComparisonText(withSym());
      expect(projected).toBe('__safe_docx_pageref__|PAGEREF _Toc1 \\h');
      expect(projected).not.toContain(BALLOT_BOX);
      // Control: outside a suppressed cache the same glyph does project.
      expect(plainParagraph).toContain(BALLOT_BOX);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  test(
    'extractTextWithParagraphs closes the same hole without moving w:t-only output',
    async () => {
      let kept!: string;
      let lost!: string;
      let asLiteral!: string;
      let symFreeBefore!: string;

      kept = extractTextWithParagraphs(withSym());
      lost = extractTextWithParagraphs(withGlyphLost());
      asLiteral = extractTextWithParagraphs(withLiteralCodepoint());
      symFreeBefore = extractTextWithParagraphs(
        documentXml(
          '<w:p><w:r><w:t xml:space="preserve">Alpha </w:t></w:r>'
            + '<w:del w:id="1" w:author="a" w:date="2026-01-01T00:00:00Z">'
            + '<w:r><w:delText>Charlie</w:delText></w:r></w:del>'
            + '<w:r><w:t xml:space="preserve"> Bravo</w:t></w:r></w:p>',
        ),
      );
      expect(kept).not.toBe(lost);
      expect(kept).toBe(asLiteral);
      // Control: this projection's long-standing "live text first, then
      // deleted text" grouping is untouched for documents without w:sym.
      expect(symFreeBefore).toBe('Alpha  BravoCharlie');
    },
  );
});

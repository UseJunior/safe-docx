/**
 * The publication gate's paragraph-property parity checks (#1493).
 *
 * A redline that deletes the wrong paragraph mark keeps every character in
 * place, so the text and topology checks pass while Accept All loses a page
 * break or an alignment. These cases run real comparisons; the fault cases
 * tamper with the emitted document before the gate reads it, so the failure
 * observed is the gate's own, and the control cases prove legitimate output
 * still publishes.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @see https://github.com/UseJunior/safe-docx/issues/1493
 */

import { describe, expect, test } from 'vitest';
import type { UnrepresentedChange } from '../compare-types.js';
import { formatUnrepresentedChangeWarnings, summarizeUnrepresentedChanges } from '../unrepresented-change-warnings.js';
import { compareSourceProjectedFormattingFidelity } from './formattingFidelity.js';
import { DocxArchive } from '@usejunior/docx-core';
import { buildDocxFromBodyXml, buildDocxWithDefaultHeaderXml } from '../testing/ooxml-fixtures.js';
import {
  compareDocumentsAtomizer as compareDocumentsAtomizerRedacted,
  evaluateSafetyChecks,
  TaggedPublicationSafetyError,
} from './pipeline.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import { compareParagraphProperties, paragraphPropertySignature, stampSurvivingMarkProperties } from './paragraphPropertyParity.js';
import { parseDocumentXml, serializeToXml } from './xmlToWmlElement.js';

// These tests read refusal details, which the default errorDetail
// ('redacted') removes; ask for them explicitly.
const compareDocumentsAtomizer: typeof compareDocumentsAtomizerRedacted = (original, revised, options = {}) =>
  compareDocumentsAtomizerRedacted(original, revised, { errorDetail: 'full', ...options });


const OPTIONS = { author: 'Gate Fault Injection', date: new Date('2026-11-16T00:00:00Z') };


const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const p = (value: string, pPr = ''): string =>
  `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r><w:t xml:space="preserve">${value}</w:t></w:r></w:p>`;
const LEFT = '<w:jc w:val="left"/>';
const HEAD = p('The parties sign below.') + p('SIGNATORY:', `<w:pageBreakBefore/>${LEFT}`);
/** The issue's synthetic repro. */
const ISSUE_BASE = HEAD + p('[NAME OF SIGNATORY]', LEFT) + p('By: ________', LEFT) + p('Name: ________', LEFT);
const ISSUE_REVISED = HEAD + p('ALPHA LP', LEFT) + p('By: Beta LLC, its general partner', LEFT) +
  p('By: ________', LEFT) + p('Name: Jane Roe', LEFT);

interface Outcome {
  changes?: UnrepresentedChange[];
  error?: TaggedPublicationSafetyError;
  documentXml?: string;
  tampered: boolean;
}

async function compare(
  originalBody: string,
  revisedBody: string,
  tamper: (xml: string) => string = (xml) => xml,
  detectFormatChanges = true,
): Promise<Outcome> {
  const original = await buildDocxFromBodyXml(originalBody);
  const revised = await buildDocxFromBodyXml(revisedBody);
  let tampered = false;
  try {
    const result = await compareDocumentsAtomizer(original, revised, {
      ...OPTIONS,
      formatDetection: { detectFormatChanges },
      taggedTreePublicationSafetyEvaluator: (a, b, c, d, candidateXml, sidecars, topology, properties) => {
        const rewritten = tamper(candidateXml);
        tampered = rewritten !== candidateXml;
        return evaluateSafetyChecks(a, b, c, d, rewritten, sidecars, topology, properties);
      },
    });
    const archive = await DocxArchive.load(result.document);
    return { documentXml: await archive.getDocumentXml(), changes: result.unrepresentedChanges, tampered };
  } catch (error) {
    if (error instanceof TaggedPublicationSafetyError) return { error, tampered };
    throw error;
  }
}

/** Move the deleted mark of the paragraph holding `deleted` onto the one holding `kept`: the pre-fix shape. */
function relocateDeletedMark(kept: string, deleted: string) {
  return (xml: string): string => {
    const root = parseDocumentXml(xml);
    const paragraphs = Array.from(root.getElementsByTagNameNS(W, 'p'));
    const holding = (value: string) => paragraphs.find((paragraph) => paragraph.textContent?.includes(value))!;
    const source = holding(deleted);
    const target = holding(kept);
    const marker = Array.from(source.getElementsByTagNameNS(W, 'rPr'))
      .find((rPr) => (rPr.parentNode as Element).localName === 'pPr')
      ?.getElementsByTagNameNS(W, 'del')[0];
    if (!marker) return xml;
    const markRPr = marker.parentNode as Element;
    markRPr.removeChild(marker);
    if (markRPr.childNodes.length === 0) markRPr.parentNode!.removeChild(markRPr);
    const targetPPr = target.getElementsByTagNameNS(W, 'pPr')[0]!;
    const rPr = root.ownerDocument!.createElementNS(W, 'w:rPr');
    rPr.appendChild(marker);
    targetPPr.appendChild(rPr);
    return serializeToXml(root);
  };
}

function paragraphHoldingIn(root: Element, value: string): Element {
  return Array.from(root.getElementsByTagNameNS(W, 'p')).find((paragraph) => paragraph.textContent === value)!;
}

function paragraphHolding(xml: string, value: string): Element {
  return Array.from(parseDocumentXml(xml).getElementsByTagNameNS(W, 'p'))
    .find((paragraph) => paragraph.textContent === value)!;
}

describe('publication gate: paragraph-property parity (#1493)', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('publishes the issue repro with the page break kept on the heading in both projections',
    async () => {

      const outcome = await compare(ISSUE_BASE, ISSUE_REVISED);
      {
        expect(outcome.error).toBeUndefined();
        for (const projected of [acceptAllChanges(outcome.documentXml!), rejectAllChanges(outcome.documentXml!)]) {
          const heading = paragraphHolding(projected, 'SIGNATORY:');
          expect(heading.getElementsByTagNameNS(W, 'pageBreakBefore')).toHaveLength(1);
        }
        // The deleted placeholder's own mark is the one deleted.
        const placeholder = Array.from(parseDocumentXml(outcome.documentXml!).getElementsByTagNameNS(W, 'p'))
          .find((paragraph) => paragraph.textContent === '[NAME OF SIGNATORY]')!;
        expect(placeholder.getElementsByTagNameNS(W, 'pPr')[0]!.getElementsByTagNameNS(W, 'del')).toHaveLength(1);
      }
    });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('fails acceptParagraphProperties when the kept heading carries the deleted mark (the pre-fix shape)',
    async () => {
      const outcome = await compare(ISSUE_BASE, ISSUE_REVISED, relocateDeletedMark('SIGNATORY:', '[NAME OF SIGNATORY]'));
      {
        expect(outcome.tampered).toBe(true);
        expect(outcome.error?.failedChecks).toEqual(['acceptParagraphProperties']);
        const details = outcome.error!.failureDetails?.acceptParagraphProperties;
        expect(details?.paragraphText).toBe('SIGNATORY:');
        expect(details?.expectedProperties).toContain('pageBreakBefore');
        expect(details?.actualProperties).not.toContain('pageBreakBefore');
      }
    });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('measures the same merge target as the acceptor across a block-level bookmark',
    async () => {
      const withGap = (xml: string): string => {
        const relocated = relocateDeletedMark('SIGNATORY:', '[NAME OF SIGNATORY]')(xml);
        const root = parseDocumentXml(relocated);
        const heading = paragraphHoldingIn(root, 'SIGNATORY:');
        const document = root.ownerDocument!;
        const start = document.createElementNS(W, 'w:bookmarkStart');
        start.setAttributeNS(W, 'w:id', '9001');
        start.setAttributeNS(W, 'w:name', 'gap');
        const end = document.createElementNS(W, 'w:bookmarkEnd');
        end.setAttributeNS(W, 'w:id', '9001');
        heading.parentNode!.insertBefore(end, heading.nextSibling);
        heading.parentNode!.insertBefore(start, end);
        return serializeToXml(root);
      };
      const outcome = await compare(ISSUE_BASE, ISSUE_REVISED, withGap);
      expect(outcome.tampered).toBe(true);
      expect(outcome.error?.failedChecks).toContain('acceptParagraphProperties');
    });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('fails both property checks when a kept paragraph loses a property outright',
    async () => {
      const outcome = await compare(ISSUE_BASE, ISSUE_REVISED, (xml) => xml.replace('<w:pageBreakBefore/>', ''));
      expect(outcome.tampered).toBe(true);
      expect(outcome.error?.failedChecks).toEqual(['acceptParagraphProperties', 'rejectParagraphProperties']);
    });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('locates lost formatting on an otherwise blank paragraph', async () => {
    const input = await buildDocxFromBodyXml(p('First') + '<w:p/>' + p('Last'));
    const result = await compareDocumentsAtomizer(input, input, {
      ...OPTIONS,
      taggedTreeFormattingFidelityEvaluator: (original, revised, candidate) =>
        compareSourceProjectedFormattingFidelity(
          original.replace(/<w:p\s*\/>/u, `<w:p><w:pPr>${LEFT}</w:pPr></w:p>`), revised, candidate),
    });
    expect(result.unrepresentedChanges).toMatchObject([{ formatting: { paragraphIndex: 1, properties: ['alignment'] } }]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('refuses revised formatting loss even when original formatting drift is located', async () => {
    const input = await buildDocxFromBodyXml(p('Heading', LEFT));
    await expect(compareDocumentsAtomizer(input, input, {
      ...OPTIONS,
      taggedTreeFormattingFidelityEvaluator: (original, revised, candidate) =>
        compareSourceProjectedFormattingFidelity(original, revised, candidate.replace('w:val="left"', 'w:val="right"')),
    })).rejects.toMatchObject({ failedChecks: ['formattingFidelity'] });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('keeps a Reject All cell span failure blocking even when paragraph text matches', async () => {
    const input = await buildDocxFromBodyXml(p('Cell'));
    await expect(compareDocumentsAtomizer(input, input, {
      ...OPTIONS,
      taggedTreeFormattingFidelityEvaluator: (original, revised, candidate) => {
        const measured = compareSourceProjectedFormattingFidelity(original, revised, candidate);
        measured.score = measured.reject.score = 0;
        measured.reject.tableFormatting = { compared: 1, divergent: 1, score: 0 };
        measured.reject.divergences.push({
          scope: 'table', property: 'w:gridSpan', kind: 'removed', paragraphIndex: 0, textSample: 'Cell',
          expectedValue: '2', actualValue: null,
        });
        return measured;
      },
    })).rejects.toMatchObject({ failedChecks: ['formattingFidelity'] });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('reports every affected original paragraph once, including after blank lines', async () => {
    const count = 101;
    const body = '<w:p/>' + Array.from({ length: count }, (_, index) => p(`Title ${index}`, LEFT)).join('');
    const input = await buildDocxFromBodyXml(body);
    const result = await compareDocumentsAtomizer(input, input, {
      ...OPTIONS,
      taggedTreeFormattingFidelityEvaluator: (original, revised, candidate) =>
        compareSourceProjectedFormattingFidelity(
          original.replaceAll(LEFT, '<w:jc w:val="center"/><w:spacing w:after="100"/>'), revised, candidate),
    });
    const changes = result.unrepresentedChanges;
    expect(changes).toHaveLength(count);
    expect(changes?.[0]?.formatting).toMatchObject({ projection: 'reject', paragraphIndex: 1 });
    expect(changes?.[0]?.formatting?.properties).toHaveLength(2);
    expect(changes?.[count - 1]?.formatting?.paragraphIndex).toBe(count);
    const warnings = formatUnrepresentedChangeWarnings(changes);
    expect(warnings).toHaveLength(count);
    expect(warnings?.[0]).toContain('original paragraph 2');
    expect(summarizeUnrepresentedChanges(changes)).toContain('WARNING');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('refuses missing original text even with a located formatting mismatch', async () => {
    const outcome = await compare(p('Removed', LEFT) + p('Keep', LEFT), p('Keep', '<w:jc w:val="center"/>'),
      (xml) => xml.replace('Removed', 'Lost').replace(/<w:pPrChange\b[\s\S]*?<\/w:pPrChange>/u, ''));
    expect(outcome.tampered).toBe(true);
    expect(outcome.error?.failedChecks).toContain('rejectText');
    expect(outcome.error?.failedChecks).toContain('rejectParagraphProperties');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('warns when a property change loses its w:pPrChange record',
    async () => {
      const outcome = await compare(p('Title', '<w:jc w:val="center"/>') + p('Body'), p('Title', LEFT) + p('Body text'),
          (xml) => xml.replace(/<w:pPrChange\b[\s\S]*?<\/w:pPrChange>/u, ''));
      expect(outcome.tampered).toBe(true);
      expect(outcome.error).toBeUndefined();
      expect(outcome.changes).toMatchObject([{ scope: 'formatting', formatting: {
        projection: 'reject', paragraphIndex: 0, properties: ['w:pPr'],
      } }]);
    });

  // Reject All cannot restore header references, so an added header always
  // leaves a section divergence. The header story accounts for that one, and
  // the paragraph drift needs its own report (nvca-spa-2024-to-2025).
  describe('a section divergence beside paragraph drift', () => {
    type Fidelity = NonNullable<NonNullable<Parameters<typeof compareDocumentsAtomizer>[2]>['taggedTreeFormattingFidelityEvaluator']>;
    const driftTo = (value: string) => (original: string): string => original.replace(LEFT, `<w:jc w:val="${value}"/>`);

    async function withAddedHeader(original: (xml: string) => string, candidate = (xml: string) => xml) {
      const evaluator: Fidelity = (originalXml, revisedXml, candidateXml) =>
        compareSourceProjectedFormattingFidelity(original(originalXml), revisedXml, candidate(candidateXml));
      return compareDocumentsAtomizer(
        await buildDocxFromBodyXml(p('Title', LEFT) + p('Body')),
        await buildDocxWithDefaultHeaderXml(p('Title', LEFT) + p('Body text'), p('A new header')),
        { ...OPTIONS, taggedTreeFormattingFidelityEvaluator: evaluator },
      );
    }

    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
    test('publishes when the header is tracked and the drift is located', async () => {
      const result = await withAddedHeader(driftTo('center'));
      expect(result.unrepresentedChanges).toMatchObject([{ scope: 'formatting', formatting: {
        projection: 'reject', paragraphIndex: 0, properties: ['alignment'],
      } }]);
      const header = (await (await DocxArchive.load(result.document)).getFile('word/header1.xml'))!;
      expect(acceptAllChanges(header)).toContain('A new header');
      expect(rejectAllChanges(header)).not.toContain('A new header');
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
    test('refuses when another section property is not reported', async () => {
      const pageSize = (xml: string): string => xml.replace('</w:sectPr>', '<w:pgSz w:w="9000" w:h="9000"/></w:sectPr>');
      await expect(withAddedHeader((xml) => pageSize(driftTo('center')(xml)))).rejects.toMatchObject({
        failedChecks: ['formattingFidelity'],
        formattingFidelity: { reject: { divergences: expect.arrayContaining([
          expect.objectContaining({ scope: 'section', property: 'w:pgSz' }),
          expect.objectContaining({ scope: 'paragraph', paragraphIndex: 0 }),
        ]) } },
      });
    });

    // The first section's title page is listed; the second section's columns are not.
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
    test('refuses when the only section entry names another section', async () => {
      const body = (title: string, text: string) => p('Title', LEFT) +
        `<w:p><w:pPr><w:sectPr>${title}</w:sectPr></w:pPr></w:p>${p(text)}`;
      const run = async (drift: (xml: string) => string, columns: (xml: string) => string) => compareDocumentsAtomizer(
        await buildDocxFromBodyXml(body('', 'Body')), await buildDocxFromBodyXml(body('<w:titlePg/>', 'Body text')),
        { ...OPTIONS, taggedTreeFormattingFidelityEvaluator: (originalXml, revisedXml, candidateXml) =>
          compareSourceProjectedFormattingFidelity(columns(drift(originalXml)), revisedXml, candidateXml) },
      );
      const same = (xml: string) => xml;
      const columns = (xml: string) => xml.replace(/<w:sectPr\/>(?=<\/w:body>)/u, '<w:sectPr><w:cols w:num="2"/></w:sectPr>');
      expect((await run(driftTo('center'), same)).unrepresentedChanges).toContainEqual({ scope: 'section', kind: 'changed', sectionIndex: 0 });
      await expect(run(driftTo('center'), columns)).rejects.toMatchObject({ failedChecks: ['formattingFidelity'] });
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
    test('refuses when Accept All loses formatting', async () => {
      await expect(withAddedHeader((xml) => xml, (xml) => xml.replace(LEFT, '<w:jc w:val="right"/>')))
        .rejects.toMatchObject({ failedChecks: ['formattingFidelity'] });
    });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('publishes a tracked paragraph-property change and a whole-paragraph deletion between equal properties',
    async () => {
      const formatted = await ([
        await compare(p('Title', '<w:jc w:val="center"/>') + p('Body'), p('Title', LEFT) + p('Body text')),
        await compare(p('Alpha', LEFT) + p('Bravo', LEFT) + p('Charlie', LEFT), p('Alpha', LEFT) + p('Bravo', LEFT)),
      ]);
      {
        for (const outcome of formatted) expect(outcome.error).toBeUndefined();
      }
    });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('holds only Accept All to the revised properties when format detection is off',
    async () => {
      const outcome = await compare(p('Title', '<w:jc w:val="center"/>') + p('Body'), p('Title', LEFT) + p('Body text'), undefined, false);
      await expect(outcome.error).toBeUndefined();
    });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('judges sources with pending mark history by the same reading as the redline',
    async () => {
      const history = '<w:rPr><w:b/><w:rPrChange w:id="91" w:author="Prior" w:date="2026-01-01T00:00:00Z">' +
        '<w:rPr><w:ins w:id="92" w:author="Prior" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:rPrChange></w:rPr>';
      const body = p('Alpha', `<w:jc w:val="center"/>${history}`) + p('Beta', '<w:jc w:val="right"/>');
      const outcome = await compare(body, body.replace('Beta', 'Beta edited'));
      await expect(outcome.error).toBeUndefined();
    });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('normalizes rsid attributes, child order and the mark run properties',
    async () => {
      {
        const signature = (pPr: string) => paragraphPropertySignature(
          parseDocumentXml(`<w:p xmlns:w="${W}"><w:pPr>${pPr}</w:pPr></w:p>`));
        expect(signature('<w:keepNext/><w:jc w:val="left"/>')).toBe(
          signature('<w:jc w:val="left"/><w:keepNext/><w:rPr><w:b/><w:del w:id="1" w:author="a" w:date="2026-01-01T00:00:00Z"/></w:rPr>'));
        expect(signature('<w:ind w:left="720"/>')).toBe(signature('<w:ind w:left="720" w:rsidR="00AB12CD"/>'));
        expect(signature('<w:jc w:val="left"/>')).not.toBe(signature('<w:jc w:val="center"/>'));
        expect(compareParagraphProperties(['a', 'b'], ['a', 'c'], ['x', 'y'])).toMatchObject({
          paragraphIndex: 1, paragraphText: 'y', mismatchedParagraphCount: 1,
        });
      }
    });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('stamps a removed mark with the properties of the mark that survives, through chains',
    async () => {
      {
        const del = '<w:rPr><w:del w:id="1" w:author="a" w:date="2026-01-01T00:00:00Z"/></w:rPr>';
        const root = parseDocumentXml(`<w:document xmlns:w="${W}"><w:body>` +
          p('A', `<w:pageBreakBefore/>${del}`) + p('B', `${LEFT}${del}`) + p('C', '<w:jc w:val="center"/>') +
          '</w:body></w:document>');
        expect(stampSurvivingMarkProperties(root, 'accept')).toBe(true);
        const paragraphs = Array.from(root.getElementsByTagNameNS(W, 'p'));
        const center = paragraphPropertySignature(paragraphs[2]!);
        expect(paragraphs.map((paragraph) => paragraphPropertySignature(paragraph))).toEqual([center, center, center]);
        expect(paragraphs[0]!.getElementsByTagNameNS(W, 'del')).toHaveLength(1);
        expect(stampSurvivingMarkProperties(root, 'reject')).toBe(false);
      }
    });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('stamps a mark whose w:rPrChange snapshot records an insertion on the reject side',
    async () => {
      {
        const history = '<w:rPr><w:b/><w:rPrChange w:id="2" w:author="a" w:date="2026-01-01T00:00:00Z">' +
          '<w:rPr><w:ins w:id="3" w:author="a" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:rPrChange></w:rPr>';
        const root = parseDocumentXml(`<w:document xmlns:w="${W}"><w:body>` +
          p('A', `<w:jc w:val="center"/>${history}`) + p('B', '<w:jc w:val="right"/>') + '</w:body></w:document>');
        expect(stampSurvivingMarkProperties(root, 'accept')).toBe(false);
        expect(stampSurvivingMarkProperties(root, 'reject')).toBe(true);
        const [first, second] = Array.from(root.getElementsByTagNameNS(W, 'p'));
        expect(paragraphPropertySignature(first!)).toBe(paragraphPropertySignature(second!));
      }
    });
});

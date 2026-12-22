/**
 * Fault injection against the tagged publication gate for the two kinds of
 * difference its text normalization used to erase: run-content layout
 * characters (#1026) and empty paragraphs (#1027).
 *
 * Each case runs a real comparison, then tampers with the emitted document
 * before the gate reads it, so the failure observed is the gate's own.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.3.1
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.3.4
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.3.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.3.29
 * @see https://github.com/UseJunior/safe-docx/issues/1026
 * @see https://github.com/UseJunior/safe-docx/issues/1027
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import {
  extractRoundTripComparisonText,
  extractRoundTripParagraphTopology,
  ROUND_TRIP_LAYOUT_CHARACTERS,
} from '../fieldComparisonSemantics.js';
import {
  compareDocumentsAtomizer as compareDocumentsAtomizerRedacted,
  compareParagraphTopology,
  evaluateSafetyChecks,
  finalParagraphMarkResolvesAway,
  TaggedPublicationSafetyError,
} from './pipeline.js';
import {
  acceptAllChanges,
  compareTexts,
  normalizeLayoutPreservingText,
  rejectAllChanges,
} from './trackChangesAcceptorAst.js';

// These tests read refusal details, which the default errorDetail
// ('redacted') removes; ask for them explicitly.
const compareDocumentsAtomizer: typeof compareDocumentsAtomizerRedacted = (original, revised, options = {}) =>
  compareDocumentsAtomizerRedacted(original, revised, { errorDetail: 'full', ...options });


const OPTIONS = { author: 'Gate Fault Injection', date: new Date('2026-11-15T00:00:00Z') };


const run = (inner: string): string => `<w:r>${inner}</w:r>`;
const para = (...runs: string[]): string => `<w:p>${runs.join('')}</w:p>`;
const text = (value: string): string => `<w:t xml:space="preserve">${value}</w:t>`;
const EMPTY_PARAGRAPH = '<w:p><w:pPr><w:spacing w:after="0"/></w:pPr></w:p>';

/** A paragraph whose word changes, so every comparison carries real revisions. */
const EDITED_ORIGINAL = para(run(text('Alpha clause')));
const EDITED_REVISED = para(run(text('Beta clause')));

interface GateOutcome {
  error?: TaggedPublicationSafetyError;
  tampered: boolean;
}

/**
 * Compare `body + edited paragraph` on both sides, rewrite the emitted
 * document with `tamper`, and let the real gate judge the rewritten output.
 */
async function gateOnTamperedOutput(
  originalBody: string,
  revisedBody: string,
  tamper: (xml: string) => string,
): Promise<GateOutcome> {
  const original = await buildDocxFromBodyXml(originalBody + EDITED_ORIGINAL);
  const revised = await buildDocxFromBodyXml(revisedBody + EDITED_REVISED);
  let tampered = false;
  try {
    await compareDocumentsAtomizer(original, revised, {
      ...OPTIONS,
      taggedTreePublicationSafetyEvaluator: (
        originalText, revisedText, originalBookmarks, revisedBookmarks,
        candidateXml, sidecars, topology,
      ) => {
        const rewritten = tamper(candidateXml);
        tampered = rewritten !== candidateXml;
        return evaluateSafetyChecks(
          originalText, revisedText, originalBookmarks, revisedBookmarks,
          rewritten, sidecars, topology,
        );
      },
    });
    return { tampered };
  } catch (error) {
    if (error instanceof TaggedPublicationSafetyError) return { error, tampered };
    throw error;
  }
}

const dropFirst = (needle: string) => (xml: string): string => xml.replace(needle, '');
const insertBeforeFirst = (anchor: string, inserted: string) => (xml: string): string =>
  xml.replace(anchor, `${inserted}${anchor}`);

/** The constructs #1026 names, each with the element spelling the output carries. */
const LAYOUT_CONSTRUCTS: ReadonlyArray<{ name: string; element: string; character: string }> = [
  { name: 'w:tab', element: '<w:tab/>', character: ROUND_TRIP_LAYOUT_CHARACTERS.tab },
  { name: 'w:br', element: '<w:br/>', character: ROUND_TRIP_LAYOUT_CHARACTERS.lineBreak },
  { name: 'w:br page', element: '<w:br w:type="page"/>', character: ROUND_TRIP_LAYOUT_CHARACTERS.pageBreak },
  { name: 'w:br column', element: '<w:br w:type="column"/>', character: ROUND_TRIP_LAYOUT_CHARACTERS.columnBreak },
  { name: 'w:cr', element: '<w:cr/>', character: ROUND_TRIP_LAYOUT_CHARACTERS.lineBreak },
  { name: 'w:noBreakHyphen', element: '<w:noBreakHyphen/>', character: ROUND_TRIP_LAYOUT_CHARACTERS.noBreakHyphen },
  { name: 'w:softHyphen', element: '<w:softHyphen/>', character: ROUND_TRIP_LAYOUT_CHARACTERS.softHyphen },
];

function layoutBody(element: string): string {
  return para(run(text('1.') + element + text('Term')));
}

/** The comparison the gate runs over two source-side documents. */
function gateTextsMatch(expectedXml: string, actualXml: string): boolean {
  return compareTexts(
    extractRoundTripComparisonText(expectedXml, { layoutCharacters: true }),
    extractRoundTripComparisonText(actualXml, { layoutCharacters: true }),
    normalizeLayoutPreservingText,
  ).normalizedIdentical;
}

function documentXml(body: string): string {
  return '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + `<w:body>${body}<w:sectPr/></w:body></w:document>`;
}

describe('publication gate: run-content layout characters (#1026)', () => {
  for (const construct of LAYOUT_CONSTRUCTS) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.1
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.4
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.18
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.29
    test(
      `dropping ${construct.name} from the output fails acceptText and rejectText`,
      async () => {
        const body = layoutBody(construct.element);
        let dropped!: GateOutcome;
        let untouched!: GateOutcome;

        dropped = await gateOnTamperedOutput(body, body, dropFirst(construct.element));
        untouched = await gateOnTamperedOutput(body, body, (xml) => xml);
        expect(dropped.tampered).toBe(true);
        expect(dropped.error).toBeInstanceOf(TaggedPublicationSafetyError);
        expect(dropped.error!.failedChecks).toEqual(expect.arrayContaining(['acceptText', 'rejectText']));
        expect(dropped.error!.checks.acceptText).toBe(false);
        expect(dropped.error!.checks.rejectText).toBe(false);
        expect(dropped.error!.message).toContain('acceptText');
        expect(untouched.error).toBeUndefined();
      },
    );

    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.1
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.4
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.18
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.29
    test(
      `adding ${construct.name} to the output fails acceptText and rejectText`,
      async () => {
        const body = para(run(text('1.') + text('Term')));
        let added!: GateOutcome;

        added = await gateOnTamperedOutput(body, body, insertBeforeFirst('<w:t xml:space="preserve">Term', construct.element));
        expect(added.tampered).toBe(true);
        expect(added.error?.failedChecks).toEqual(expect.arrayContaining(['acceptText', 'rejectText']));
      },
    );

    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.1
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.4
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.18
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.29
    test(`${construct.name} projects to its stable character, which the historical projection omitted`, async () => {
      const xml = documentXml(layoutBody(construct.element));
      expect(extractRoundTripComparisonText(xml, { layoutCharacters: true })).toBe(`1.${construct.character}Term`);
      // Negative control: the default projection still omits it, which is why
      // the gate had to opt in.
      expect(extractRoundTripComparisonText(xml)).toBe('1.Term');
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.29
  test(
    'losing one of two tabs, or a break that ends the story, still fails',
    async () => {
      const twoTabs = documentXml(para(run(text('Name:') + '<w:tab/><w:tab/>' + text('____'))));
      const oneTab = documentXml(para(run(text('Name:') + '<w:tab/>' + text('____'))));
      const tabBesideSpace = documentXml(para(run(text('Name: ') + '<w:tab/>' + text('____'))));
      const spaceOnly = documentXml(para(run(text('Name: ') + text('____'))));
      const endsInBreak = documentXml(para(run(text('Last line') + '<w:br w:type="page"/>')));
      const endsInText = documentXml(para(run(text('Last line'))));
      let results!: boolean[];

      results = [
        gateTextsMatch(twoTabs, oneTab),
        gateTextsMatch(tabBesideSpace, spaceOnly),
        gateTextsMatch(endsInBreak, endsInText),
      ];
      expect(results).toEqual([false, false, false]);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.29
  test(
    'element and literal spellings of one character project alike',
    async () => {
      const pairs: Array<[string, string]> = [
        // A tab in its own run, and the literal character inside w:t.
        [para(run(text('1.')), run('<w:tab/>'), run(text('Term'))), para(run(text('1.\tTerm')))],
        // w:cr is defined as a w:br with no type and no clear.
        [para(run(text('a') + '<w:cr/>' + text('b'))), para(run(text('a') + '<w:br/>' + text('b')))],
        // textWrapping is the default break type; clear is about floating objects.
        [para(run(text('a') + '<w:br w:type="textWrapping" w:clear="all"/>' + text('b'))), para(run(text('a') + '<w:br/>' + text('b')))],
        [para(run(text('non') + '<w:noBreakHyphen/>' + text('exclusive'))), para(run(text('non‑exclusive')))],
        [para(run(text('opt') + '<w:softHyphen/>' + text('ional'))), para(run(text('opt­ional')))],
        // Tab-stop definitions are paragraph formatting, not characters.
        [
          '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr>' + run(text('x')) + '</w:p>',
          para(run(text('x'))),
        ],
      ];
      let respelled!: boolean[];
      let lineVersusPage!: boolean;

      respelled = pairs.map(([left, right]) => gateTextsMatch(documentXml(left), documentXml(right)));
      lineVersusPage = gateTextsMatch(
        documentXml(para(run(text('a') + '<w:br/>' + text('b')))),
        documentXml(para(run(text('a') + '<w:br w:type="page"/>' + text('b')))),
      );
      expect(respelled).toEqual(pairs.map(() => true));
      expect(lineVersusPage).toBe(false);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.29
  test(
    'w:drawing, w:pict, w:object, w:ptab and w:pgNum contribute no characters',
    async () => {
      const outside = [
        '<w:drawing/>', '<w:pict/>', '<w:object/>',
        '<w:ptab w:relativeTo="margin" w:alignment="right" w:leader="none"/>', '<w:pgNum/>',
        '<w:lastRenderedPageBreak/>',
      ];
      let projections!: string[];

      projections = outside.map((element) =>
        extractRoundTripComparisonText(documentXml(para(run(text('a') + element + text('b')))), { layoutCharacters: true }));
      expect(projections).toEqual(outside.map(() => 'ab'));
    },
  );
});

describe('publication gate: paragraph topology (#1027)', () => {
  const head = para(run(text('Head')));
  const tail = para(run(text('Tail')));
  const TERMINAL_LINK = '<w:p><w:hyperlink w:anchor="target">' + run(text('Link text')) + '</w:hyperlink></w:p>';

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.29
  test(
    'dropping an empty paragraph from the output fails both topology checks but not the text checks',
    async () => {
      const body = head + EMPTY_PARAGRAPH + tail;
      let dropped!: GateOutcome;

      dropped = await gateOnTamperedOutput(body, body, dropFirst(EMPTY_PARAGRAPH));
      expect(dropped.tampered).toBe(true);
      expect(dropped.error).toBeInstanceOf(TaggedPublicationSafetyError);
      expect(dropped.error!.failedChecks).toEqual(['acceptParagraphTopology', 'rejectParagraphTopology']);
      expect(dropped.error!.checks.acceptParagraphTopology).toBe(false);
      expect(dropped.error!.checks.rejectParagraphTopology).toBe(false);
      expect(dropped.error!.checks.acceptText).toBe(true);
      expect(dropped.error!.checks.rejectText).toBe(true);
      expect(dropped.error!.failureDetails?.acceptParagraphTopology).toMatchObject({
        expectedEmptyParagraphCount: 1,
        actualEmptyParagraphCount: 0,
        firstDifferingParagraphIndex: 1,
        expectedParagraphEmpty: true,
        actualParagraphEmpty: false,
        precedingExpectedParagraph: 'Head',
      });
      expect(dropped.error!.firstDiffSummary?.rejectParagraphTopology?.precedingExpectedParagraph).toBe('Head');
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.29
  test(
    'adding an empty paragraph to the output fails both topology checks',
    async () => {
      const body = head + tail;
      let added!: GateOutcome;

      added = await gateOnTamperedOutput(body, body, insertBeforeFirst('<w:p><w:r><w:t xml:space="preserve">Tail', EMPTY_PARAGRAPH));
      expect(added.tampered).toBe(true);
      expect(added.error?.failedChecks).toEqual(['acceptParagraphTopology', 'rejectParagraphTopology']);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.29
  test('the topology projection skips text-box paragraphs and counts layout-only paragraphs as content', () => {
    const textBox = '<w:p><w:r><w:pict><w:txbxContent><w:p/><w:p/></w:txbxContent></w:pict></w:r></w:p>';
    expect(extractRoundTripParagraphTopology(documentXml(head + textBox + tail))).toEqual(['Head', '', 'Tail']);
    const pageBreakOnly = documentXml(head + para(run('<w:br w:type="page"/>')) + tail);
    const emptyInstead = documentXml(head + EMPTY_PARAGRAPH + tail);
    expect(compareParagraphTopology(
      extractRoundTripParagraphTopology(pageBreakOnly),
      extractRoundTripParagraphTopology(emptyInstead),
    )).toMatchObject({ firstDifferingParagraphIndex: 1, expectedParagraphEmpty: false, actualParagraphEmpty: true });
    // A paragraph of spaces is empty: the text check already strips them.
    expect(compareParagraphTopology(['A', '  '], ['A', ''])).toBeUndefined();
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.29
  test(
    'real comparisons that add, remove or keep empty and terminal paragraphs publish',
    async () => {
      const pairs: Array<[string, string]> = [
        // An empty paragraph removed and one added.
        [head + EMPTY_PARAGRAPH + tail, head + tail],
        [head + tail, head + EMPTY_PARAGRAPH + tail],
        // Terminal paragraph removed and added (#891/#973 terminal cleanup).
        [head + tail, head],
        [head, head + tail],
        // Empty terminal paragraph removed and added.
        [head + EMPTY_PARAGRAPH, head],
        [head, head + EMPTY_PARAGRAPH],
        // Terminal hyperlink paragraph removed and added: the serializer keeps
        // the revision on the final mark, so Accept or Reject leaves an empty
        // final paragraph (pinned below).
        [head + TERMINAL_LINK, head],
        [head, head + TERMINAL_LINK],
        // Terminal paragraph moved to the front, crossing the terminal mark.
        [head + para(run(text('Middle clause stays where it is.'))) + tail,
          tail + para(run(text('Middle clause stays where it is.'))) + head],
        // A tab and a page break edited alongside text.
        [para(run(text('1.') + '<w:tab/>' + text('Term'))), para(run(text('1.') + text('Term') + '<w:br w:type="page"/>'))],
      ];
      const outcomes: Array<{ accepted: string[]; rejected: string[]; acceptResidue: boolean; rejectResidue: boolean }> = [];

      {
        for (const [originalBody, revisedBody] of pairs) {
          const result = await compareDocumentsAtomizer(
            await buildDocxFromBodyXml(originalBody),
            await buildDocxFromBodyXml(revisedBody),
            OPTIONS,
          );
          const xml = await (await DocxArchive.load(result.document)).getDocumentXml();
          outcomes.push({
            accepted: extractRoundTripParagraphTopology(acceptAllChanges(xml)),
            rejected: extractRoundTripParagraphTopology(rejectAllChanges(xml)),
            acceptResidue: finalParagraphMarkResolvesAway(xml, 'accept'),
            rejectResidue: finalParagraphMarkResolvesAway(xml, 'reject'),
          });
        }
      }
      {
        expect(outcomes).toHaveLength(pairs.length);
        pairs.forEach(([originalBody, revisedBody], index) => {
          expect(compareParagraphTopology(
            extractRoundTripParagraphTopology(documentXml(revisedBody)), outcomes[index]!.accepted,
            outcomes[index]!.acceptResidue)).toBeUndefined();
          expect(compareParagraphTopology(
            extractRoundTripParagraphTopology(documentXml(originalBody)), outcomes[index]!.rejected,
            outcomes[index]!.rejectResidue)).toBeUndefined();
        });
      }
    },
  );
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.29
  test(
    'one empty final paragraph is terminal residue only when the final mark resolves away',
    async () => {
      const body = head + tail;
      const outcomes: Record<string, GateOutcome> = {};
      expect(compareParagraphTopology(['Head'], ['Head', ''], true)).toBeUndefined();
      expect(compareParagraphTopology([], ['', ''], true)).toBeUndefined();
      expect(compareParagraphTopology(['Head'], ['Head', ''])).toMatchObject({ firstDifferingParagraphIndex: 1, expectedParagraphEmpty: null });
      expect(compareParagraphTopology(['Head'], ['Head', '', ''], true)).toBeDefined();
      expect(compareParagraphTopology(['Head', 'Tail'], ['Head', '', 'Tail'], true)).toMatchObject({ firstDifferingParagraphIndex: 1 });
      expect(compareParagraphTopology(['Head', ''], ['Head'], true)).toMatchObject({ actualParagraphEmpty: null });
      expect(compareParagraphTopology(['Head', 'Tail'], ['Head', 'Tail', 'Extra'], true)).toBeDefined();
      {
        const appendAtEnd = (inserted: string) => (xml: string) => {
          const at = xml.lastIndexOf('<w:sectPr');
          return xml.slice(0, at) + inserted + xml.slice(at);
        };
        outcomes.one = await gateOnTamperedOutput(body, body, appendAtEnd(EMPTY_PARAGRAPH));
        outcomes.three = await gateOnTamperedOutput(body, body, appendAtEnd(EMPTY_PARAGRAPH.repeat(3)));
        outcomes.cell = await gateOnTamperedOutput(body, body, appendAtEnd('<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>'));
      }
      {
        for (const outcome of Object.values(outcomes)) {
          expect(outcome.tampered).toBe(true);
          expect(outcome.error?.failedChecks).toEqual(expect.arrayContaining(['acceptParagraphTopology', 'rejectParagraphTopology']));
        }
      }
      {
        const xml = documentXml(head + '<w:p><w:pPr><w:rPr><w:del w:id="1" w:author="A"/></w:rPr></w:pPr></w:p>');
        expect(finalParagraphMarkResolvesAway(xml, 'accept')).toBe(true);
        expect(finalParagraphMarkResolvesAway(xml, 'reject')).toBe(false);
        const snapshot = documentXml(head + '<w:p><w:pPr><w:rPr><w:rPrChange w:id="2" w:author="A"><w:rPr><w:ins w:id="3" w:author="S"/></w:rPr></w:rPrChange></w:rPr></w:pPr></w:p>');
        expect(finalParagraphMarkResolvesAway(snapshot, 'reject')).toBe(true);
        expect(finalParagraphMarkResolvesAway(documentXml(head + tail), 'accept')).toBe(false);
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.29
  test('characterization: a deleted terminal hyperlink paragraph leaves an empty final paragraph on Accept', async () => {
    // The #891 relocation does not move a terminal mark revision whose
    // paragraph content sits in a hyperlink, so the final paragraph survives
    // Accept empty. LibreOffice Accept All does the same. Follow-up, not
    // fixed here; the topology check reads it as terminal residue.
    const result = await compareDocumentsAtomizer(
      await buildDocxFromBodyXml(head + TERMINAL_LINK), await buildDocxFromBodyXml(head), OPTIONS);
    const xml = await (await DocxArchive.load(result.document)).getDocumentXml();
    expect(extractRoundTripParagraphTopology(acceptAllChanges(xml))).toEqual(['Head', '']);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.29
  test(
    'the emptied shell of a whole inserted or deleted block container is not an extra paragraph',
    async () => {
      const control = '<w:sdt><w:sdtPr><w:id w:val="7"/></w:sdtPr><w:sdtContent>'
        + para(run(text('Optional rider'))) + '</w:sdtContent></w:sdt>';
      const errors: unknown[] = [];

      {
        for (const [originalBody, revisedBody] of [[head + tail, head + control + tail], [head + control + tail, head + tail]]) {
          try {
            await compareDocumentsAtomizer(
              await buildDocxFromBodyXml(originalBody!), await buildDocxFromBodyXml(revisedBody!), OPTIONS);
          } catch (error) {
            errors.push(error);
          }
        }
      }
      expect(errors).toEqual([]);
    },
  );
});

describe('a tab added or removed at a run edge is redlined, and one only re-segmented is not', () => {
  /**
   * The gate's first real catch. With unchanged `w:t` text, the equal-text
   * run refinement cut fragments from the revised runs and so carried the
   * revised tabs into both projections: a tab added or removed at a run edge
   * vanished from Reject All, and a tab moved between re-segmented runs (the
   * ILPA TOC entries) was duplicated or lost. The refinement now places
   * tabs by text offset: tabs both sides share stay live, and the extra tabs
   * of either side become a tracked deletion or insertion. A tab that only
   * changed runs is the same tab, so nothing is tracked (#1979).
   */
  const cases: ReadonlyArray<[string, string, string, number]> = [
    ['added before the text', run(text('Hello world')), run('<w:tab/>' + text('Hello world')), 1],
    ['added after the text', run(text('Hello world')), run(text('Hello world') + '<w:tab/>'), 1],
    ['removed before the text', run('<w:tab/>' + text('Hello world')), run(text('Hello world')), 1],
    ['joined to the following text', run(text('18.')) + run('<w:tab/>') + run(text('Term of the Fund')),
      run(text('18.')) + run('<w:tab/>' + text('Term of the Fund')), 0],
    ['split from the following text', run(text('18.')) + run('<w:tab/>' + text('Term of the Fund')),
      run(text('18.')) + run('<w:tab/>') + run(text('Term of the Fund')), 0],
  ];
  for (const [name, originalRuns, revisedRuns, tracked] of cases) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.32
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.1
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.4
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.18
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.29
    test(`a tab ${name} publishes with both projections exact`, async () => {
      const result = await compareDocumentsAtomizer(
        await buildDocxFromBodyXml(para(originalRuns)),
        await buildDocxFromBodyXml(para(revisedRuns)),
        OPTIONS,
      );
      const xml = await (await DocxArchive.load(result.document)).getDocumentXml();
      expect(gateTextsMatch(documentXml(para(revisedRuns)), acceptAllChanges(xml))).toBe(true);
      expect(gateTextsMatch(documentXml(para(originalRuns)), rejectAllChanges(xml))).toBe(true);
      const trackedTabs = ['ins', 'del'].flatMap((kind) =>
        Array.from(parseXml(xml).getElementsByTagNameNS(OOXML.W_NS, kind))
          .filter((wrapper) => wrapper.getElementsByTagNameNS(OOXML.W_NS, 'tab').length > 0));
      expect(trackedTabs).toHaveLength(tracked);
    });
  }
});

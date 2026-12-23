/**
 * Author->compare round-trip guarantee (issue #483).
 *
 * docx-core owns both halves of the contract lifecycle: it authors documents
 * from scratch (`generateDocx`) and compares/redlines them (`compareDocuments`).
 * The strategic value of owning both is that an authored document and a
 * comparable document share one AST/OOXML model, so a freshly generated
 * contract should be a first-class citizen of the redline workflow with no
 * impedance mismatch. The generation skeleton suite proves determinism and
 * clone-stability; this suite proves the synergy: authored output flows cleanly
 * through compare + accept/reject, and a deliberately malformed authored field
 * is caught by the reconstruction safety checks rather than passing silently.
 *
 * No mocks: every assertion runs against the real `generateDocx` and
 * `compareDocuments`.
 */

import { describe, expect, test } from 'vitest';
import { generateDocx } from './compile.js';
import { compareDocuments as compareDocumentsRedacted } from '@usejunior/docx-compare';
import type { CompareResult } from '@usejunior/docx-compare';
import { DocxArchive } from '../shared/docx/DocxArchive.js';
import { acceptAllChanges, rejectAllChanges } from '@usejunior/docx-compare';
import { extractTextWithParagraphs, compareTexts } from '@usejunior/docx-compare/testing';
import type { BlockSpec, BorderSpec, DocumentSpec, HeaderFooterSpec, TableSpec } from './types.js';

// These tests read refusal details, which the default errorDetail
// ('redacted') removes; ask for them explicitly.
const compareDocuments: typeof compareDocumentsRedacted = (original, revised, options = {}) =>
  compareDocumentsRedacted(original, revised, { errorDetail: 'full', ...options });


/** Plain two-column label/value table (no agreement-domain recipe). */
function labelValueTable(rows: Array<{ label: string; value: string }>): TableSpec {
  const rule: BorderSpec = { style: 'single' };
  const none: BorderSpec = { style: 'none' };
  return {
    kind: 'table',
    layout: 'fixed',
    columnWidthsTwips: [3600, 6000],
    borders: { top: rule, bottom: rule, insideH: rule, left: none, right: none, insideV: none },
    rows: rows.map((r) => ({
      cells: [
        { blocks: [{ kind: 'paragraph', runs: [{ kind: 'text', text: r.label }] }] },
        { blocks: [{ kind: 'paragraph', runs: [{ kind: 'text', text: r.value }] }] },
      ],
    })),
  };
}

/** Plain signature lines: a party header paragraph plus a bottom-bordered signing-line cell
 *  and name/title/date rows — table-and-border richness without any signature recipe. */
function signatureLines(parties: Array<{ party: string; name: string; title: string; dateLabel?: string }>): BlockSpec[] {
  const line: BorderSpec = { style: 'single' };
  const blocks: BlockSpec[] = [];
  for (const p of parties) {
    blocks.push({ kind: 'paragraph', runs: [{ kind: 'text', text: p.party, bold: true }] });
    blocks.push({
      kind: 'table',
      layout: 'fixed',
      columnWidthsTwips: [5760],
      rows: [
        { cells: [{ borders: { bottom: line }, blocks: [{ kind: 'paragraph', runs: [{ kind: 'text', text: '' }] }] }] },
      ],
    });
    blocks.push({ kind: 'paragraph', runs: [{ kind: 'text', text: `Name: ${p.name}` }] });
    blocks.push({ kind: 'paragraph', runs: [{ kind: 'text', text: `Title: ${p.title}` }] });
    blocks.push({ kind: 'paragraph', runs: [{ kind: 'text', text: p.dateLabel ?? 'Date:' }] });
  }
  return blocks;
}

const PUBLICATION_PATHS = ['tagged-tree'] as const;

// --- Spec builders ----------------------------------------------------------

/** A two-paragraph contract body whose first paragraph names a date we can edit. */
function datedSpec(month: string): DocumentSpec {
  return {
    meta: { title: 'Round-trip', author: 'safe-docx tests', createdIso: '2026-06-13T00:00:00Z' },
    sections: [
      {
        blocks: [
          { kind: 'paragraph', runs: [{ kind: 'text', text: `The Effective Date is ${month} 1, 2026.` }] },
          { kind: 'paragraph', runs: [{ kind: 'text', text: 'This Agreement is governed by the laws of Delaware.' }] },
        ],
      },
    ],
  };
}

/** Same text in both, but one run's bold differs — a format-only edit. */
function emphasisSpec(bold: boolean): DocumentSpec {
  return {
    meta: { title: 'Round-trip format', author: 'safe-docx tests', createdIso: '2026-06-13T00:00:00Z' },
    sections: [
      {
        blocks: [
          {
            kind: 'paragraph',
            runs: [
              { kind: 'text', text: 'Status: ' },
              { kind: 'text', text: 'Confidential', ...(bold ? { bold: true } : {}) },
            ],
          },
        ],
      },
    ],
  };
}

function pageXofYFooter(): HeaderFooterSpec {
  return {
    blocks: [
      {
        kind: 'paragraph',
        alignment: 'center',
        runs: [
          { kind: 'text', text: 'Page ' },
          { kind: 'field', field: 'PAGE', cachedResult: '1' },
          { kind: 'text', text: ' of ' },
          { kind: 'field', field: 'NUMPAGES', cachedResult: '1' },
        ],
      },
    ],
  };
}

/**
 * A feature-rich contract: a cover-terms table, a body "Page X of Y" line
 * (so the field-structure safety path is exercised through compare — the check
 * runs over document.xml, not headers/footers), a Page-X-of-Y footer, and a
 * signature block. `effectiveDate` is the one value we edit between revisions.
 */
function fieldsAndTablesSpec(effectiveDate: string): DocumentSpec {
  const blocks: BlockSpec[] = [
    labelValueTable([
      { label: 'Disclosing Party', value: 'Acme Manufacturing, Inc.' },
      { label: 'Receiving Party', value: 'Northeast Logistics LLC' },
      { label: 'Effective Date', value: effectiveDate },
    ]),
    {
      kind: 'paragraph',
      runs: [
        { kind: 'text', text: 'Page ' },
        { kind: 'field', field: 'PAGE', cachedResult: '1' },
        { kind: 'text', text: ' of ' },
        { kind: 'field', field: 'NUMPAGES', cachedResult: '1' },
      ],
    },
    { kind: 'paragraph', runs: [{ kind: 'text', text: 'IN WITNESS WHEREOF, the parties execute this Agreement.' }] },
    ...signatureLines([
      { party: 'Acme Manufacturing, Inc.', name: 'Jane Doe', title: 'CEO' },
      { party: 'Northeast Logistics LLC', name: 'John Smith', title: 'Managing Member', dateLabel: 'Dated:' },
    ]),
  ];
  return {
    meta: { title: 'Round-trip fields+tables', author: 'safe-docx tests', createdIso: '2026-06-13T00:00:00Z' },
    sections: [{
      headers: {
        default: {
          blocks: [{
            kind: 'paragraph',
            borders: { bottom: { style: 'single', sizeEighthPt: 8, colorHex: '2F75B5' } },
            runs: [{ kind: 'text', text: 'CONFIDENTIAL' }],
          }],
        },
      },
      footers: { default: pageXofYFooter() },
      blocks,
    }],
  };
}

/** A single body PAGE field — the subject of the negative-control mutation. */
function bodyFieldSpec(): DocumentSpec {
  return {
    meta: { title: 'Round-trip field guard', author: 'safe-docx tests', createdIso: '2026-06-13T00:00:00Z' },
    sections: [
      {
        blocks: [
          {
            kind: 'paragraph',
            runs: [
              { kind: 'text', text: 'Page ' },
              { kind: 'field', field: 'PAGE', cachedResult: '1' },
            ],
          },
          { kind: 'paragraph', runs: [{ kind: 'text', text: 'Body follows the field.' }] },
        ],
      },
    ],
  };
}

// --- Round-trip harness -----------------------------------------------------

interface RoundTripArtifacts {
  result: CompareResult;
  originalArchive: DocxArchive;
  revisedArchive: DocxArchive;
  resultArchive: DocxArchive;
  acceptedArchive: DocxArchive;
  rejectedArchive: DocxArchive;
}

/**
 * Mirror of the file-local helper in
 * integration/roundtrip-structural-invariants.test.ts, extended to also return
 * the CompareResult so callers can assert public statistics and metadata.
 */
async function buildRoundTripArtifacts(
  originalBuffer: Buffer,
  revisedBuffer: Buffer,
): Promise<RoundTripArtifacts> {
  const result = await compareDocuments(originalBuffer, revisedBuffer, {
  });

  const originalArchive = await DocxArchive.load(originalBuffer);
  const revisedArchive = await DocxArchive.load(revisedBuffer);
  const resultArchive = await DocxArchive.load(result.document);

  const resultDocumentXml = await resultArchive.getDocumentXml();
  const acceptedArchive = await resultArchive.clone();
  acceptedArchive.setDocumentXml(acceptAllChanges(resultDocumentXml));
  const rejectedArchive = await resultArchive.clone();
  rejectedArchive.setDocumentXml(rejectAllChanges(resultDocumentXml));

  return { result, originalArchive, revisedArchive, resultArchive, acceptedArchive, rejectedArchive };
}

async function readText(archive: DocxArchive): Promise<string> {
  return extractTextWithParagraphs(await archive.getDocumentXml());
}

async function assertAcceptRejectParity(artifacts: RoundTripArtifacts, context: string): Promise<void> {
  const [revisedText, originalText, acceptedText, rejectedText] = await Promise.all([
    readText(artifacts.revisedArchive),
    readText(artifacts.originalArchive),
    readText(artifacts.acceptedArchive),
    readText(artifacts.rejectedArchive),
  ]);
  expect(compareTexts(revisedText, acceptedText).normalizedIdentical, `${context}: accept-all should equal revised`).toBe(true);
  expect(compareTexts(originalText, rejectedText).normalizedIdentical, `${context}: reject-all should equal original`).toBe(true);
}

// --- Scenarios --------------------------------------------------------------

describe('Author->compare round-trip guarantee', () => {
  test(
    'Scenario: self-compare of an authored document is empty',
    async () => {
      let original!: Buffer;
      let copy!: Buffer;
      {
        const spec = datedSpec('January');
        original = await generateDocx(spec);
        copy = await generateDocx(spec);
        expect(copy.equals(original)).toBe(true);
      }

      let result!: CompareResult;
      result = await compareDocuments(original, copy, {});

      expect(result.stats.insertions).toBe(0);
      expect(result.stats.deletions).toBe(0);
      expect(result.stats.modifications).toBe(0);
      expect(result.stats.formatChanges).toBe(0);
      expect(result.stats.insertedAtoms).toBe(0);
      expect(result.stats.deletedAtoms).toBe(0);
    },
  );

  test(
    'Scenario: a known single-paragraph edit produces exactly that redline',
    async () => {
      let original!: Buffer;
      let revised!: Buffer;
      original = await generateDocx(datedSpec('January'));
      revised = await generateDocx(datedSpec('February'));

      let result!: CompareResult;
      let artifacts!: RoundTripArtifacts;
      artifacts = await buildRoundTripArtifacts(original, revised);
      result = artifacts.result;

      expect(result.stats.modifiedParagraphs).toBe(1);
      expect(result.stats.insertions).toBe(1);
      expect(result.stats.deletions).toBe(1);

      await assertAcceptRejectParity(artifacts, 'SDX-GEN-101');

      {
        const formatOriginal = await generateDocx(emphasisSpec(false));
        const formatRevised = await generateDocx(emphasisSpec(true));
        const formatResult = await compareDocuments(formatOriginal, formatRevised, {});
                expect(formatResult.stats.formatChanges).toBeGreaterThanOrEqual(1);
        expect(formatResult.stats.insertedAtoms).toBe(0);
        expect(formatResult.stats.deletedAtoms).toBe(0);
      }
    },
  );

  for (const mode of PUBLICATION_PATHS) {
    test(
      `Scenario: accept-all equals revised and reject-all equals original (${mode})`,
      async () => {
        let original!: Buffer;
        let revised!: Buffer;
        original = await generateDocx(datedSpec('January'));
        revised = await generateDocx(datedSpec('February'));

        let artifacts!: RoundTripArtifacts;
        artifacts = await buildRoundTripArtifacts(original, revised);

        {
          await assertAcceptRejectParity(artifacts, `SDX-GEN-102/${mode}`);
        }
      },
    );
  }

  for (const mode of PUBLICATION_PATHS) {
    test(
      `Scenario: authored fields and tables survive the compare round-trip (${mode})`,
      async () => {
        let original!: Buffer;
        let revised!: Buffer;
        original = await generateDocx(fieldsAndTablesSpec('June 11, 2026'));
        revised = await generateDocx(fieldsAndTablesSpec('July 11, 2026'));

        let artifacts!: RoundTripArtifacts;
        artifacts = await buildRoundTripArtifacts(original, revised);

        {
          await assertAcceptRejectParity(artifacts, `SDX-GEN-103/${mode}`);
          expect(artifacts.result.engine).toBe('tagged-tree');
          for (const archive of [artifacts.resultArchive, artifacts.acceptedArchive, artifacts.rejectedArchive]) {
            const headerXml = await archive.getFile('word/header1.xml');
            expect(headerXml).toContain(
              '<w:pBdr><w:bottom w:val="single" w:sz="8" w:space="0" w:color="2F75B5"/></w:pBdr>',
            );
          }
        }
      },
    );
  }

  for (const mode of PUBLICATION_PATHS) {
    test(
      `Scenario: a malformed authored field is caught by the round-trip guard (${mode})`,
      async () => {
        let original!: Buffer;
        let malformed!: Buffer;
        {
          original = await generateDocx(bodyFieldSpec());
          const archive = await DocxArchive.load(original);
          const documentXml = await archive.getDocumentXml();
          const broken = documentXml.replace(/<w:fldChar w:fldCharType="end"\s*\/>/, '');
          expect(broken, 'mutation should remove a fldChar end marker').not.toBe(documentXml);
          archive.setDocumentXml(broken);
          malformed = await archive.save();
        }

        let result: CompareResult | undefined;
        let rejectionMessage: string | undefined;
        {
          try {
            result = await compareDocuments(original, malformed, {
            });
          } catch (error) {
            rejectionMessage = error instanceof Error ? error.message : String(error);
          }
                  }

        expect(result).toBeUndefined();
        expect(rejectionMessage).toMatch(
          /Tagged publication failed safety checks: fieldStructure/,
        );

        {
          const goodRevised = await generateDocx(bodyFieldSpec());
          const goodResult = await compareDocuments(original, goodRevised);
          expect(goodResult.engine).toBe('tagged-tree');
        }
      },
    );
  }
});

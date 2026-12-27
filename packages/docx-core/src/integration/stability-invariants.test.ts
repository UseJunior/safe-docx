/**
 * Stability invariants for comparator correctness.
 *
 * Focus:
 * 1) Idempotence of semantic accept/reject transforms.
 * 2) Deterministic semantic output across repeated runs.
 * 3) No-op behavior when comparing a document to itself.
 */

import { describe, expect, test } from 'vitest';
import { readFile } from 'fs/promises';
import { join, dirname } from 'path';
import { compareDocuments } from '@usejunior/docx-compare';
import { DocxArchive } from '../shared/docx/DocxArchive.js';
import { acceptAllChanges, rejectAllChanges } from '@usejunior/docx-compare';
import { compareTexts, extractTextWithParagraphs } from '@usejunior/docx-compare/testing';


interface SemanticView {
  raw: string;
  accepted: string;
  rejected: string;
}

interface RunSnapshot {
  semantic: SemanticView;
  engine: 'tagged-tree';
}

const PUBLICATION_PATHS = ['tagged-tree'] as const;
const FIXTURES = ['simple-word-change', 'split-run-boundary-change'] as const;

const integrationDir = dirname(import.meta.url.replace('file://', ''));
const fixturesPath = join(integrationDir, '../../../docx-compare/src/testing/fixtures');
const projectRoot = join(integrationDir, '../../../..');

const SYNTHETIC_INPLACE_ORIGINAL_DOC = join(
  fixturesPath,
  'split-run-boundary-change/original.docx'
);
const SYNTHETIC_INPLACE_REVISED_DOC = join(
  fixturesPath,
  'split-run-boundary-change/revised.docx'
);
const ILPA_ORIGINAL_DOC = join(
  projectRoot,
  'tests/test_documents/redline/ILPA-Model-Limited-Partnership-Agreement-WOF_v2.docx'
);
const ILPA_REVISED_DOC = join(
  projectRoot,
  'tests/test_documents/redline/ILPA-Model-Limited-Parnership-Agreement-Deal-By-Deal_v1.docx'
);

async function loadFixturePair(name: (typeof FIXTURES)[number]): Promise<{ original: Buffer; revised: Buffer }> {
  const [original, revised] = await Promise.all([
    readFile(join(fixturesPath, name, 'original.docx')),
    readFile(join(fixturesPath, name, 'revised.docx')),
  ]);
  return { original, revised };
}

async function getDocXml(document: Buffer): Promise<string> {
  const archive = await DocxArchive.load(document);
  return archive.getDocumentXml();
}

function assertNormalizedEqual(expected: string, actual: string, context: string): void {
  const comparison = compareTexts(expected, actual);
  const debug = comparison.differences.slice(0, 3).join('\n');
  const message =
    `${context}: read_text mismatch\n` +
    `expectedLength=${comparison.expectedLength} actualLength=${comparison.actualLength}\n${debug}`;
  expect(comparison.normalizedIdentical, message).toBe(true);
}

function semanticViewFromXml(documentXml: string): SemanticView {
  return {
    raw: extractTextWithParagraphs(documentXml),
    accepted: extractTextWithParagraphs(acceptAllChanges(documentXml)),
    rejected: extractTextWithParagraphs(rejectAllChanges(documentXml)),
  };
}

async function runAndSnapshot(
  original: Buffer,
  revised: Buffer,
): Promise<RunSnapshot> {
  const result = await compareDocuments(original, revised);
  const documentXml = await getDocXml(result.document);

  return {
    semantic: semanticViewFromXml(documentXml),
    engine: result.engine,
  };
}

describe('Stability invariants', () => {
  for (const fixtureName of FIXTURES) {
    for (const mode of PUBLICATION_PATHS) {
      test(`${fixtureName}/${mode}: accept/reject transforms are idempotent`, async () => {
        let original: Buffer;
        let revised: Buffer;
        let resultXml: string;
        let acceptOnce: string;
        let acceptTwice: string;
        let rejectOnce: string;
        let rejectTwice: string;

        ({ original, revised } = await loadFixturePair(fixtureName));

        {
          const result = await compareDocuments(original, revised, {
          });

          resultXml = await getDocXml(result.document);
          acceptOnce = extractTextWithParagraphs(acceptAllChanges(resultXml));
          acceptTwice = extractTextWithParagraphs(acceptAllChanges(acceptAllChanges(resultXml)));
          rejectOnce = extractTextWithParagraphs(rejectAllChanges(resultXml));
          rejectTwice = extractTextWithParagraphs(rejectAllChanges(rejectAllChanges(resultXml)));
        }

        {
          assertNormalizedEqual(acceptOnce, acceptTwice, `${fixtureName}/${mode}/accept-idempotence`);
        }

        {
          assertNormalizedEqual(rejectOnce, rejectTwice, `${fixtureName}/${mode}/reject-idempotence`);
        }
      });
    }
  }

  test('determinism: same small fixture inputs produce same semantic output across runs', async () => {
    let original: Buffer;
    let revised: Buffer;
    let runs: RunSnapshot[];

    ({ original, revised } = await loadFixturePair('split-run-boundary-change'));

    runs = await Promise.all([
      runAndSnapshot(original, revised),
      runAndSnapshot(original, revised),
      runAndSnapshot(original, revised),
    ]);

    {
      const first = runs[0]!;
      const rest = runs.slice(1);
      for (const [index, current] of rest.entries()) {
        assertNormalizedEqual(first.semantic.raw, current.semantic.raw, `determinism/small/raw/run${index + 2}`);
        assertNormalizedEqual(
          first.semantic.accepted,
          current.semantic.accepted,
          `determinism/small/accepted/run${index + 2}`
        );
        assertNormalizedEqual(
          first.semantic.rejected,
          current.semantic.rejected,
          `determinism/small/rejected/run${index + 2}`
        );

        expect(current.engine).toBe(first.engine);
      }
    }
  });

  test(
    'determinism: synthetic core corpus stays inplace without fallback',
    async () => {
      let original: Buffer;
      let revised: Buffer;
      let runs: RunSnapshot[];

      [original, revised] = await Promise.all([
        readFile(SYNTHETIC_INPLACE_ORIGINAL_DOC),
        readFile(SYNTHETIC_INPLACE_REVISED_DOC),
      ]);

      runs = await Promise.all([
        runAndSnapshot(original, revised),
        runAndSnapshot(original, revised),
      ]);

      {
        const first = runs[0]!;
        const second = runs[1]!;
        assertNormalizedEqual(first.semantic.raw, second.semantic.raw, 'determinism/synthetic/raw');
        assertNormalizedEqual(first.semantic.accepted, second.semantic.accepted, 'determinism/synthetic/accepted');
        assertNormalizedEqual(first.semantic.rejected, second.semantic.rejected, 'determinism/synthetic/rejected');

        expect(first.engine).toBe('tagged-tree');
        expect(second.engine).toBe('tagged-tree');
      }
    },
    180000
  );

  test(
    'determinism: ILPA corpus inplace results are stable across runs',
    async () => {
      let original: Buffer;
      let revised: Buffer;
      let runs: RunSnapshot[];

      [original, revised] = await Promise.all([
        readFile(ILPA_ORIGINAL_DOC),
        readFile(ILPA_REVISED_DOC),
      ]);

      runs = await Promise.all([
        runAndSnapshot(original, revised),
        runAndSnapshot(original, revised),
      ]);

      {
        const first = runs[0]!;
        const second = runs[1]!;
        assertNormalizedEqual(first.semantic.raw, second.semantic.raw, 'determinism/ilpa/raw');
        assertNormalizedEqual(first.semantic.accepted, second.semantic.accepted, 'determinism/ilpa/accepted');
        assertNormalizedEqual(first.semantic.rejected, second.semantic.rejected, 'determinism/ilpa/rejected');

        expect(first.engine).toBe('tagged-tree');
        expect(second.engine).toBe('tagged-tree');
      }
    },
    // V8 coverage plus bookmark-collision repair compounds across these two
    // intentionally independent ILPA comparisons. Keep the determinism
    // assertion strict without racing a CI-class instrumented runner.
    600000
  );

  for (const mode of PUBLICATION_PATHS) {
    test(`no-op/${mode}: compare(original, original) yields zero semantic change`, async () => {
      let original: Buffer;
      let result: Awaited<ReturnType<typeof compareDocuments>>;
      let originalReadText: string;
      let resultSemantic: SemanticView;

      ({ original } = await loadFixturePair('simple-word-change'));

      {
        result = await compareDocuments(original, original, {
        });

        const originalXml = await getDocXml(original);
        const resultXml = await getDocXml(result.document);

        originalReadText = extractTextWithParagraphs(originalXml);
        resultSemantic = semanticViewFromXml(resultXml);
      }

      {
        expect(result.stats.insertions).toBe(0);
        expect(result.stats.deletions).toBe(0);
        expect(result.stats.modifications).toBe(0);
        expect(result.engine).toBe('tagged-tree');

        assertNormalizedEqual(originalReadText, resultSemantic.raw, `no-op/${mode}/raw`);
        assertNormalizedEqual(originalReadText, resultSemantic.accepted, `no-op/${mode}/accept`);
        assertNormalizedEqual(originalReadText, resultSemantic.rejected, `no-op/${mode}/reject`);
      }
    });
  }
});

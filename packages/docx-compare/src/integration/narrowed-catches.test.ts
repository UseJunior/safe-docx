/**
 * Fault injection for the catches narrowed by the 1.0 contract
 * (production-hardening plan Gate 2). Each used to swallow every error: an
 * internal defect in the in-place note comparison silently produced a
 * coarser redline, one in story-slot normalization silently skipped it, and
 * one in the note-part merge or the ancillary field-safety evaluation was
 * reported as an ANCILLARY_STORY_UNSAFE proof failure. Now each falls back
 * only for the failures it was written for, and anything else propagates as
 * a ComparisonInternalError carrying the original.
 */

import { afterEach, describe, expect, vi } from 'vitest';
import { buildSyntheticDocx, DocxArchive, XmlPartParseError } from '@usejunior/docx-core';
import { compareDocuments as compareDocumentsRedacted, ComparisonInternalError, NoteDefinitionComparisonDeclinedError } from '../index.js';
import { AncillaryStorySafetyError, evaluateAncillaryFieldSafety } from '../tagged/ancillaryFieldSafety.js';
import { normalizeExplicitStorySlots } from '../tagged/storySlotNormalization.js';
import { testAllure } from '../testing/allure-test.js';

// These tests read refusal details, which the default errorDetail
// ('redacted') removes; ask for them explicitly.
const compareDocuments: typeof compareDocumentsRedacted = (original, revised, options = {}) =>
  compareDocumentsRedacted(original, revised, { errorDetail: 'full', ...options });


const TEST_FEATURE = 'add-docx-compare-v1-contract';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: TEST_FEATURE, story: 'Narrowed Catches', severity: 'critical' });

const injected = vi.hoisted(() => ({ error: undefined as unknown }));

vi.mock('../tagged/ancillaryNoteComparison.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../tagged/ancillaryNoteComparison.js')>();
  return {
    ...actual,
    compareNoteDefinitions: (...args: Parameters<typeof actual.compareNoteDefinitions>) => {
      if (injected.error !== undefined) throw injected.error;
      return actual.compareNoteDefinitions(...args);
    },
  };
});

afterEach(() => {
  injected.error = undefined;
  vi.restoreAllMocks();
});

const footnotePair = async () => Promise.all([
  buildSyntheticDocx({ paragraphs: ['Body text.', 'Second paragraph.'], footnoteOnParagraph: 0, footnoteText: 'The original footnote text.' }),
  buildSyntheticDocx({ paragraphs: ['Body text.', 'Second paragraph.'], footnoteOnParagraph: 0, footnoteText: 'The revised footnote text.' }),
]);

describe('the note-definition fallback', () => {
  test('a declined in-place comparison falls back and is reported', async () => {
    const [original, revised] = await footnotePair();
    injected.error = new NoteDefinitionComparisonDeclinedError('injected');
    const result = await compareDocuments(original, revised, { date: null });
    expect(result.diagnostics?.degradations).toContainEqual(
      expect.objectContaining({ kind: 'noteDefinitionFallback', story: 'word/footnotes.xml' }),
    );
  }, 60_000);

  test('an unexpected error propagates as ComparisonInternalError with its cause', async () => {
    const [original, revised] = await footnotePair();
    const defect = new RangeError('injected defect');
    injected.error = defect;
    const failure = await compareDocuments(original, revised, { date: null }).then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(ComparisonInternalError);
    expect((failure as Error).cause).toBe(defect);
  }, 60_000);
});

describe('story-slot normalization', () => {
  test('an unparseable part leaves the inputs unchanged', async () => {
    const [original, revised] = await footnotePair();
    vi.spyOn(DocxArchive, 'load').mockRejectedValueOnce(new XmlPartParseError('word/header1.xml', new Error('injected')));
    await expect(normalizeExplicitStorySlots(original, revised)).resolves.toEqual({ original, revised, slots: [] });
  });

  test('an unexpected error propagates', async () => {
    const [original, revised] = await footnotePair();
    const defect = new RangeError('injected defect');
    vi.spyOn(DocxArchive, 'load').mockRejectedValueOnce(defect);
    await expect(normalizeExplicitStorySlots(original, revised)).rejects.toBe(defect);
  });
});

describe('the note-part merge', () => {
  /** Make `getFile` throw `error` for the footnotes part, only when the note-part merge reads it. */
  const failNoteMerge = (error: unknown) => {
    const getFile = DocxArchive.prototype.getFile;
    vi.spyOn(DocxArchive.prototype, 'getFile').mockImplementation(function (this: DocxArchive, path: string) {
      if (path === 'word/footnotes.xml' && new Error().stack?.includes('mergeAuxiliaryPartDefinitions')) throw error;
      return getFile.call(this, path);
    });
  };

  test('an unparseable note part is an ANCILLARY_STORY_UNSAFE refusal', async () => {
    const [original, revised] = await footnotePair();
    failNoteMerge(new XmlPartParseError('word/footnotes.xml', new Error('injected')));
    const failure = await compareDocuments(original, revised, { date: null }).then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(AncillaryStorySafetyError);
  }, 60_000);

  test('an unexpected error propagates as ComparisonInternalError with its cause', async () => {
    const [original, revised] = await footnotePair();
    const defect = new RangeError('injected defect');
    failNoteMerge(defect);
    const failure = await compareDocuments(original, revised, { date: null }).then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(ComparisonInternalError);
    expect((failure as Error).cause).toBe(defect);
  }, 60_000);
});

describe('the ancillary field-safety evaluation', () => {
  const failingArchive = (error: unknown) => {
    const fail = async () => { throw error; };
    return { getFile: fail, getDocumentXml: fail, listFiles: () => ['word/document.xml'], hasFile: () => true } as unknown as DocxArchive;
  };
  const input = (error: unknown) => ({
    resultArchive: failingArchive(error),
    baseArchive: failingArchive(error),
    mergeSourceArchive: failingArchive(error),
    baseSide: 'original' as const,
    mergeSourceSide: 'revised' as const,
    noteMergeResults: new Map(),
  });

  test('XML that does not parse is an ANCILLARY_STORY_UNSAFE refusal', async () => {
    await expect(evaluateAncillaryFieldSafety(input(new XmlPartParseError('word/document.xml', new Error('injected')))))
      .rejects.toBeInstanceOf(AncillaryStorySafetyError);
  });

  test('an unexpected error propagates unchanged', async () => {
    const defect = new RangeError('injected defect');
    await expect(evaluateAncillaryFieldSafety(input(defect))).rejects.toBe(defect);
  });
});
